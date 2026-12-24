const csv = require('csv-parser');
const { Readable } = require('stream');
const Product = require('../models/Product');
const UnitType = require('../models/UnitType');
const { toQty, partProblem } = require('../utils/quantity');
const { getRemainingProductSlots, FREE_PRODUCT_LIMIT } = require('../services/entitlementService');

const parseCsvBuffer = (buffer) =>
  new Promise((resolve, reject) => {
    const rows = [];
    Readable.from(buffer)
      .pipe(csv())
      .on('data', (row) => rows.push(row))
      .on('end', () => resolve(rows))
      .on('error', reject);
  });

// "KG" or "kg" in a file becomes the shop's own "Kilogram" when the shop has a
// unit with that name or short name. Other names are kept as written.
const DEFAULT_UNITS = ['pieces', 'box', 'kg', 'whole sack', 'liter', 'meter', 'pack'];
const unitFinder = async (userId) => {
  const own = await UnitType.find({ userId }).select('name abbreviation').lean();
  const known = new Map(DEFAULT_UNITS.map((name) => [name, name]));
  for (const u of own) if (u.abbreviation) known.set(u.abbreviation.trim().toLowerCase(), u.name);
  for (const u of own) known.set(u.name.trim().toLowerCase(), u.name);
  return (value) => {
    const text = String(value || '').trim().replace(/\s+/g, ' ');
    return known.get(text.toLowerCase()) || text;
  };
};

const importProductsCsv = async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'CSV file is required.' });
    }

    const mapping = req.body.mapping ? JSON.parse(req.body.mapping) : {};
    const replaceExisting = req.body.replaceExisting === 'true';
    const skipDuplicates = req.body.skipDuplicates === 'true';

    const getMappedValue = (row, key) => {
      const mappedHeader = mapping[key];
      if (mappedHeader && row[mappedHeader] !== undefined) return row[mappedHeader];
      return row[key];
    };

    const rows = await parseCsvBuffer(req.file.buffer);
    if (!rows.length) {
      return res.status(400).json({ message: 'No records found in CSV file.' });
    }

    const userId = req.user._id;
    const findUnit = await unitFinder(userId);
    const defaultUnit = findUnit(req.body.defaultUnit).slice(0, 50) || 'pieces';
    const failedRecords = [];
    const validRecords = [];

    rows.forEach((row, index) => {
      const rowNumber = index + 2;
      const nameRaw = getMappedValue(row, 'name');
      const priceRaw = getMappedValue(row, 'price');
      const barcodeRaw = getMappedValue(row, 'barcode');
      const quantityRaw = getMappedValue(row, 'quantity');
      const expiryRaw = getMappedValue(row, 'expiryDate');
      const costRaw = getMappedValue(row, 'cost');
      const unit = findUnit(getMappedValue(row, 'unit'));

      const name = String(nameRaw || '').trim();
      const price = Number(priceRaw);
      const barcode = String(barcodeRaw || '').trim();
      const quantity = quantityRaw === undefined || quantityRaw === '' ? 0 : Number(quantityRaw);
      // Optional. Without a cost, profit on the product can't be known.
      const cost = costRaw === undefined || String(costRaw).trim() === '' ? null : Number(costRaw);

      let expiryDate;
      if (expiryRaw !== undefined && String(expiryRaw).trim() !== '') {
        const parsedDate = new Date(expiryRaw);
        if (Number.isNaN(parsedDate.getTime())) {
          failedRecords.push({ row: rowNumber, name, barcode, error: 'Invalid expiryDate format' });
          return;
        }
        expiryDate = parsedDate;
      }

      if (!name) {
        failedRecords.push({ row: rowNumber, name, barcode, error: 'name is required' });
        return;
      }
      if (!Number.isFinite(price) || price <= 0) {
        failedRecords.push({ row: rowNumber, name, barcode, error: 'price must be a positive number' });
        return;
      }
      if (!Number.isFinite(quantity) || quantity < 0) {
        failedRecords.push({ row: rowNumber, name, barcode, error: 'quantity must be a non-negative number' });
        return;
      }
      if (cost !== null && (!Number.isFinite(cost) || cost < 0)) {
        failedRecords.push({ row: rowNumber, name, barcode, error: 'cost must be a non-negative number' });
        return;
      }
      if (cost !== null && cost >= price) {
        failedRecords.push({ row: rowNumber, name, barcode, error: 'cost must be lower than price' });
        return;
      }

      if (unit.length > 50) {
        failedRecords.push({ row: rowNumber, name, barcode, error: 'unit is too long' });
        return;
      }

      validRecords.push({
        row: rowNumber,
        name,
        price,
        barcode: barcode || undefined,
        quantity: toQty(quantity),
        expiryDate,
        cost,
        unit,
      });
    });

    const barcodes = [...new Set(validRecords.filter((r) => r.barcode).map((r) => r.barcode))];
    const existingByBarcode = new Map();
    if (barcodes.length) {
      const existing = await Product.find({
        userId,
        barcode: { $in: barcodes },
        isActive: true,
      }).select('_id barcode unitType');
      existing.forEach((p) => existingByBarcode.set(p.barcode, p));
    }

    const createDocs = [];
    const updateOps = [];
    let skippedCount = 0;

    for (const record of validRecords) {
      const existing = record.barcode ? existingByBarcode.get(record.barcode) : null;

      const unitType = record.unit || existing?.unitType || defaultUnit;
      const problem = partProblem({ productName: record.name, unitType }, record.quantity);

      if (existing) {
        if (skipDuplicates && !replaceExisting) {
          skippedCount += 1;
          failedRecords.push({ row: record.row, name: record.name, barcode: record.barcode, error: 'Duplicate barcode skipped' });
          continue;
        }
        if (replaceExisting) {
          if (problem) {
            failedRecords.push({ row: record.row, name: record.name, barcode: record.barcode, error: problem });
            continue;
          }
          // Only overwrite what the CSV actually provides. Without a cost or
          // unit column, and as there is no category column, keep the product's existing cost price
          // (resetting it to 0 made every later sale look like 100% profit),
          // category and expiry date.
          const setPayload = {
            productName: record.name,
            sellingPrice: record.price,
            ...(record.cost !== null ? { costPrice: record.cost } : {}),
            ...(record.unit ? { unitType: record.unit } : {}),
            quantity: record.quantity,
            stock: record.quantity,
            ...(record.expiryDate ? { expirationDate: record.expiryDate, category: 'food' } : {}),
          };
          updateOps.push({
            updateOne: {
              filter: { _id: existing._id, userId },
              update: {
                $set: setPayload,
              },
            },
          });
          continue;
        }

        failedRecords.push({ row: record.row, name: record.name, barcode: record.barcode, error: 'Duplicate barcode exists' });
        continue;
      }

      if (problem) {
        failedRecords.push({ row: record.row, name: record.name, barcode: record.barcode, error: problem });
        continue;
      }
      createDocs.push({
        userId,
        unitType,
        productName: record.name,
        sellingPrice: record.price,
        // Without a cost column the product starts at cost 0; the import
        // result tells the user to set costs so profit reports are right
        costPrice: record.cost !== null ? record.cost : 0,
        quantity: record.quantity,
        stock: record.quantity,
        category: record.expiryDate ? 'food' : 'other',
        ...(record.barcode ? { barcode: record.barcode } : {}),
        ...(record.expiryDate ? { expirationDate: record.expiryDate } : {}),
      });
    }

    // Free plan product limit: create only as many new products as slots allow
    const remainingSlots = await getRemainingProductSlots(req.user);
    if (createDocs.length > remainingSlots) {
      const overflow = createDocs.splice(remainingSlots);
      overflow.forEach((doc) => {
        failedRecords.push({
          row: validRecords.find((r) => r.name === doc.productName && r.barcode === doc.barcode)?.row || null,
          name: doc.productName,
          barcode: doc.barcode,
          error: `Free plan limit of ${FREE_PRODUCT_LIMIT} products reached. Upgrade to import more.`,
        });
      });
    }

    let createdCount = 0;
    let updatedCount = 0;

    if (createDocs.length) {
      try {
        const inserted = await Product.insertMany(createDocs, { ordered: false });
        createdCount = inserted.length;
      } catch (error) {
        createdCount = error.insertedDocs?.length || 0;
        (error.writeErrors || []).forEach((writeError) => {
          const doc = createDocs[writeError.index];
          failedRecords.push({
            row: validRecords.find((r) => r.name === doc.productName && r.barcode === doc.barcode)?.row || null,
            name: doc.productName,
            barcode: doc.barcode,
            error: writeError.errmsg || 'Failed to insert product',
          });
        });
      }
    }

    if (updateOps.length) {
      const result = await Product.bulkWrite(updateOps, { ordered: false });
      updatedCount = result.modifiedCount || 0;
    }

    const successfullyImported = createdCount + updatedCount;
    res.json({
      success: true,
      totalRecords: rows.length,
      validRecords: validRecords.length,
      successfullyImported,
      createdCount,
      updatedCount,
      skippedCount,
      failedCount: failedRecords.length,
      failedRecords,
      missingCostCount: createDocs.filter((d) => !d.costPrice).length,
      options: { replaceExisting, skipDuplicates },
    });
  } catch (err) {
    console.error('Import error:', err);
    if (err instanceof SyntaxError) {
      return res.status(400).json({ message: 'Invalid column mapping payload.' });
    }
    res.status(500).json({
      success: false,
      message: 'Failed to import products',
    });
  }
};

module.exports = { importProductsCsv };
