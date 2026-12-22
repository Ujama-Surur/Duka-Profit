// Saves a full copy of the database, and uploaded payment receipts, to a folder.
//   node scripts/backup.js                     make a backup and remove old ones
//   node scripts/backup.js --check <folder>    check that a backup is undamaged
// Settings (backend/.env): BACKUP_DIR (default backend/backups), BACKUP_KEEP (default 14).
// It needs no MongoDB tools, so it also works on managed hosting.
// Backups contain customer data: keep them private, and keep a copy on another machine.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const readline = require('readline');
const { once } = require('events');
const { finished } = require('stream/promises');
const { MongoClient, BSON } = require('mongoose').mongo;

const { EJSON } = BSON;
const BACKUP_NAME = /^duka-backup-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z$/;
const DEFAULT_UPLOADS = path.join(__dirname, '../uploads');

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function exportCollection(collection, file, session) {
  const gzip = zlib.createGzip();
  const out = fs.createWriteStream(file, { mode: 0o600 });
  gzip.on('error', (err) => out.destroy(err));
  gzip.pipe(out);
  const done = finished(out);
  done.catch(() => {}); // reported by the await below
  let count = 0;
  // Raw Extended JSON (relaxed: false) keeps every type: dates, decimals, ids
  for await (const doc of collection.find({}, { session, promoteValues: false })) {
    if (!gzip.write(`${EJSON.stringify(doc, { relaxed: false })}\n`)) await Promise.race([once(gzip, 'drain'), done]);
    count += 1;
  }
  gzip.end();
  await done;
  return count;
}

async function backup({ uri, dir, keep = 14, uploads = DEFAULT_UPLOADS, now = new Date() }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = `duka-backup-${now.toISOString().slice(0, 19).replace(/:/g, '-')}Z`;
  const target = path.join(dir, name);
  const partial = `${target}.partial`; // renamed only when complete
  fs.mkdirSync(partial, { mode: 0o700 });

  const client = new MongoClient(uri);
  try {
    await client.connect();
    const db = client.db();
    // One point in time for all collections, so a sale and its stock change match
    const session = client.startSession({ snapshot: true });
    const collections = {};
    try {
      const list = await db.listCollections({ type: 'collection' }).toArray();
      for (const { name: coll } of list.filter((c) => !c.name.startsWith('system.'))) {
        const file = `${encodeURIComponent(coll)}.jsonl.gz`;
        const count = await exportCollection(db.collection(coll), path.join(partial, file), session);
        collections[coll] = { file, count, sha256: await sha256(path.join(partial, file)) };
      }
    } finally {
      await session.endSession();
    }
    if (Object.keys(collections).length === 0) {
      throw new Error(`Database "${db.databaseName}" is empty. Check MONGODB_URI.`);
    }
    if (uploads && fs.existsSync(uploads)) {
      fs.cpSync(uploads, path.join(partial, 'uploads'), { recursive: true });
    }
    fs.writeFileSync(
      path.join(partial, 'manifest.json'),
      JSON.stringify({ version: 1, database: db.databaseName, createdAt: now.toISOString(), collections }, null, 2),
      { mode: 0o600 }
    );
    fs.renameSync(partial, target);
  } catch (err) {
    fs.rmSync(partial, { recursive: true, force: true });
    throw err;
  } finally {
    await client.close();
  }

  await check(target);
  // Only after a good new backup, and only folders this script made
  const old = fs.readdirSync(dir).filter((f) => BACKUP_NAME.test(f)).sort().reverse().slice(Math.max(1, keep));
  for (const f of old) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
  return target;
}

function readManifest(folder) {
  const manifest = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8'));
  if (manifest.version !== 1) throw new Error(`Unknown backup version: ${manifest.version}`);
  return manifest;
}

async function* readDocs(file) {
  const input = fs.createReadStream(file).pipe(zlib.createGunzip());
  for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
    if (line) yield EJSON.parse(line, { relaxed: false });
  }
}

async function check(folder) {
  const manifest = readManifest(folder);
  for (const [name, info] of Object.entries(manifest.collections)) {
    const file = path.join(folder, path.basename(info.file));
    if ((await sha256(file)) !== info.sha256) throw new Error(`Backup file for "${name}" is damaged.`);
  }
  return manifest;
}

module.exports = { backup, check, readDocs };

if (require.main === module) {
  require('dotenv').config({ path: path.join(__dirname, '../.env') });
  const run = async () => {
    if (process.argv[2] === '--check') {
      if (!process.argv[3]) throw new Error('Usage: node scripts/backup.js --check <folder>');
      const m = await check(path.resolve(process.argv[3]));
      console.log(`Backup of "${m.database}" from ${m.createdAt} is undamaged.`);
      return;
    }
    if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set.');
    const keep = parseInt(process.env.BACKUP_KEEP, 10) || 14;
    const folder = await backup({
      uri: process.env.MONGODB_URI,
      dir: path.resolve(process.env.BACKUP_DIR || path.join(__dirname, '../backups')),
      keep,
    });
    console.log(`Backup saved: ${folder}`);
  };
  run().catch((err) => {
    console.error('BACKUP FAILED:', err.message);
    process.exitCode = 1;
  });
}
