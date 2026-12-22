// Restores a backup made by scripts/backup.js into an EMPTY database.
//   RESTORE_MONGODB_URI="mongodb+srv://.../duka-profit-restored" node scripts/restore.js <folder>
// It never uses MONGODB_URI and refuses a database that already has data, so it
// can't overwrite the live shop records. Check the restored copy, then point
// MONGODB_URI at it. Indexes are rebuilt when the server starts.
const path = require('path');
const { check, readDocs } = require('./backup');
const { MongoClient } = require('mongoose').mongo;

async function restore({ uri, folder }) {
  const manifest = await check(folder);
  const client = new MongoClient(uri);
  try {
    await client.connect();
    const db = client.db();
    for (const { name } of await db.listCollections({ type: 'collection' }).toArray()) {
      if (!name.startsWith('system.') && (await db.collection(name).findOne({}))) {
        throw new Error(`Database "${db.databaseName}" already has data. Restore into an empty one.`);
      }
    }
    for (const [name, info] of Object.entries(manifest.collections)) {
      let batch = [];
      const flush = async () => {
        if (batch.length) await db.collection(name).insertMany(batch);
        batch = [];
      };
      for await (const doc of readDocs(path.join(folder, path.basename(info.file)))) {
        batch.push(doc);
        if (batch.length === 500) await flush();
      }
      await flush();
      const restored = await db.collection(name).countDocuments();
      if (restored !== info.count) {
        throw new Error(`"${name}": expected ${info.count} records but restored ${restored}.`);
      }
    }
    return { database: db.databaseName, collections: manifest.collections };
  } finally {
    await client.close();
  }
}

module.exports = { restore };

if (require.main === module) {
  const uri = process.env.RESTORE_MONGODB_URI;
  const folder = process.argv[2] && path.resolve(process.argv[2]);
  if (!uri || !folder) {
    console.error('Usage: RESTORE_MONGODB_URI=<empty database> node scripts/restore.js <backup folder>');
    process.exitCode = 1;
  } else {
    restore({ uri, folder })
      .then(({ database, collections }) => {
        for (const [name, { count }] of Object.entries(collections)) console.log(`  ${name}: ${count}`);
        console.log(`Restored into "${database}". Copy ${path.join(folder, 'uploads')} to backend/uploads if it exists.`);
      })
      .catch((err) => {
        console.error('RESTORE FAILED:', err.message);
        process.exitCode = 1;
      });
  }
}
