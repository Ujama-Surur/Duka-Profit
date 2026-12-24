const { test, describe, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-import';

// Needs a throwaway database: set TEST_MONGODB_URI to run these.
describe('CSV import: units (database)', { skip: !process.env.TEST_MONGODB_URI }, () => {
  const jwt = require('jsonwebtoken');
  const express = require('express');
  const User = require('../models/User');
  const Product = require('../models/Product');
  const UnitType = require('../models/UnitType');
  let server, base, shop;
  const send = async (csv, extra = {}) => {
    const form = new FormData();
    form.append('file', new Blob([csv], { type: 'text/csv' }), 'p.csv');
    for (const [k, v] of Object.entries(extra)) form.append(k, typeof v === 'string' ? v : JSON.stringify(v));
    const res = await fetch(`${base}/products/import`, { method: 'POST', headers: { authorization: `Bearer ${jwt.sign({ id: shop._id }, process.env.JWT_SECRET)}` }, body: form });
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    return data;
  };
  const saved = async () => Object.fromEntries((await Product.find({ userId: shop._id }).lean()).map((p) => [p.productName, [p.unitType, p.stock, p.quantity]]));

  before(async () => {
    await mongoose.connect(process.env.TEST_MONGODB_URI);
    await Promise.all([Product.init(), UnitType.init()]);
    const app = express();
    app.use(express.json());
    app.use('/products', require('../routes/products'));
    server = app.listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
    shop = await User.create({ name: 'Import Shop', email: `import${Date.now()}@example.com`, password: 'QaTest!2345', licenseStatus: 'active' });
  });
  const clear = () => Promise.all([Product, UnitType].map((m) => m.deleteMany({ userId: shop._id })));
  beforeEach(clear);
  after(async () => {
    if (shop) { await clear(); await User.deleteOne({ _id: shop._id }); }
    server?.close();
    await mongoose.disconnect();
  });

  test('the unit comes from the file, a chosen default, or pieces', async () => {
    const r = await send('name,price,quantity,unit\nRice,1000,2.5, KG \nOil,900,1.25,Liter\nSoap,500,3,\nCloth,700,4,bolt\n');
    assert.equal(r.createdCount, 4, JSON.stringify(r));
    assert.deepEqual(await saved(), { Rice: ['kg', 2.5, 2.5], Oil: ['liter', 1.25, 1.25], Soap: ['pieces', 3, 3], Cloth: ['bolt', 4, 4] });
    await clear();
    await send('name,price,quantity\nBeans,800,0.5\n', { defaultUnit: 'kg' });
    assert.deepEqual(await saved(), { Beans: ['kg', 0.5, 0.5] });
  });

  test("the shop's own unit names win, by name or short name", async () => {
    await UnitType.create([{ userId: shop._id, name: 'Kilogram', abbreviation: 'kg' }, { userId: shop._id, name: 'Box' }]);
    await send('name,price,quantity,unit\nRice,1000,2.5,KG\nTea,500,2,box\n');
    assert.deepEqual(await saved(), { Rice: ['Kilogram', 2.5, 2.5], Tea: ['Box', 2, 2] });
  });

  test('a part of something counted whole is reported, not cut down', async () => {
    const r = await send('name,price,quantity,unit\nPhone,1000,2.5,pieces\nPen,100,1.5,\nBag,100,2.0,\n');
    assert.deepEqual([r.createdCount, r.failedRecords.map((f) => f.row)], [1, [2, 3]]);
    assert.match(r.failedRecords[0].error, /whole pieces/);
    assert.deepEqual(await saved(), { Bag: ['pieces', 2, 2] });
  });

  test('replacing keeps the unit unless the file has one', async () => {
    const make = (productName, barcode, unitType) => Product.create({ userId: shop._id, productName, barcode, unitType, costPrice: 1, sellingPrice: 10, stock: 1, quantity: 1 });
    await make('Rice', 'A1', 'kg');
    await make('Flour', 'A2', 'pieces');
    await make('Phone', 'A3', 'pieces');
    const replaceExisting = 'true';
    const r = await send('name,price,quantity,barcode,measure\nRice,20,7.5,A1,\nFlour,20,3.5,A2,kg\nPhone,20,1.5,A3,\n', { replaceExisting, defaultUnit: 'kg', mapping: { unit: 'measure' } });
    assert.deepEqual([r.updatedCount, r.failedRecords.map((f) => f.name)], [2, ['Phone']]);
    assert.deepEqual(await saved(), { Rice: ['kg', 7.5, 7.5], Flour: ['kg', 3.5, 3.5], Phone: ['pieces', 1, 1] });
  });
});
