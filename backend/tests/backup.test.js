const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { MongoClient, ObjectId, Decimal128 } = require('mongoose').mongo;
const { backup, check } = require('../scripts/backup');
const { restore } = require('../scripts/restore');

// Needs a server where throwaway databases may be created: set TEST_MONGODB_URI.
describe('Backup and restore', { skip: !process.env.TEST_MONGODB_URI }, () => {
  const tag = `duka-bk-${Date.now().toString(36)}`;
  const uriFor = (name) => {
    const u = new URL(process.env.TEST_MONGODB_URI);
    u.pathname = `/${name}`;
    return u.toString();
  };
  const source = uriFor(`${tag}-src`);
  const target = uriFor(`${tag}-dst`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duka-backup-'));
  const uploads = path.join(dir, 'uploads-src');
  const client = new MongoClient(source);
  const sale = {
    _id: new ObjectId(), at: new Date('2026-12-22T09:00:00.123Z'), whole: 3, price: 1200.5,
    exact: Decimal128.fromString('0.10'), none: null, items: [{ name: 'Isukari “1kg”', qty: 2 }],
  };
  let folder;

  before(async () => {
    fs.mkdirSync(uploads);
    fs.writeFileSync(path.join(uploads, 'receipt.txt'), 'proof');
    await client.connect();
    await client.db().collection('sales').insertOne(sale);
    await client.db().collection('products').insertMany(Array.from({ length: 1203 }, (_, n) => ({ n })));
  });
  after(async () => {
    await client.db(`${tag}-src`).dropDatabase();
    await client.db(`${tag}-dst`).dropDatabase();
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('a backup restores to identical records', async () => {
    folder = await backup({ uri: source, dir, uploads });
    assert.equal(fs.readFileSync(path.join(folder, 'uploads/receipt.txt'), 'utf8'), 'proof');
    await restore({ uri: target, folder });
    const db = client.db(`${tag}-dst`);
    assert.deepEqual(await db.collection('sales').findOne({}), sale);
    assert.equal(await db.collection('products').countDocuments(), 1203);
  });

  test('refuses to restore over existing data', async () => {
    await assert.rejects(restore({ uri: source, folder }), /already has data/);
  });

  test('keeps only the newest backups and leaves other files alone', async () => {
    const newest = await backup({ uri: source, dir, uploads: null, keep: 1, now: new Date(Date.now() + 5000) });
    assert.equal(fs.existsSync(folder), false);
    assert.equal(fs.existsSync(newest), true);
    assert.equal(fs.existsSync(uploads), true);
    folder = newest;
  });

  test('detects a damaged backup', async () => {
    fs.appendFileSync(path.join(folder, 'sales.jsonl.gz'), 'x');
    await assert.rejects(check(folder), /damaged/);
  });
});
