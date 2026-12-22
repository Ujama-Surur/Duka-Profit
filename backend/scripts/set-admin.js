// Grant or revoke admin rights for an existing account.
// Admin access is checked by role only, so this is the way to make an admin.
//
//   node scripts/set-admin.js user@example.com          -> make admin
//   node scripts/set-admin.js user@example.com --revoke -> back to normal user
//
// Uses MONGODB_URI from backend/.env.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const User = require('../models/User');

async function main() {
  const email = (process.argv[2] || '').trim().toLowerCase();
  const revoke = process.argv.includes('--revoke');
  if (!email || !email.includes('@')) {
    console.error('Usage: node scripts/set-admin.js <email> [--revoke]');
    process.exit(1);
  }
  if (!process.env.MONGODB_URI) {
    console.error('MONGODB_URI is not set in backend/.env');
    process.exit(1);
  }

  await mongoose.connect(process.env.MONGODB_URI);
  try {
    const user = await User.findOne({ email });
    if (!user) {
      console.error(`No account found for ${email}. Register it in the app first, then run this again.`);
      process.exitCode = 2;
      return;
    }

    const newRole = revoke ? 'user' : 'admin';
    if (user.role === newRole) {
      console.log(`${email} is already role "${newRole}". Nothing changed.`);
      return;
    }

    await User.updateOne({ _id: user._id }, { $set: { role: newRole } });
    console.log(`${email}: role "${user.role}" -> "${newRole}" (database: ${mongoose.connection.name}).`);
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error('Failed:', err.message);
  process.exit(1);
});
