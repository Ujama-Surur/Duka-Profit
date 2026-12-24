const crypto = require('crypto');
const { promisify } = require('util');
const mongoose = require('mongoose');
const Worker = require('../models/Worker');

const pbkdf2 = promisify(crypto.pbkdf2);

const MAX_ACTIVE_WORKERS = 10;
const MAX_ATTEMPTS = 5;
const LOCK_MS = 5 * 60 * 1000;

// PBKDF2-SHA256 because browsers have it built in: the app checks the same
// hash on the device when there is no internet (frontend/src/utils/workers.js).
const ITERATIONS = 210000;
const KEY_BYTES = 32;

async function hashPin(pin) {
  const salt = crypto.randomBytes(16);
  const hash = await pbkdf2(pin, salt, ITERATIONS, KEY_BYTES, 'sha256');
  return { salt: salt.toString('base64'), hash: hash.toString('base64'), iterations: ITERATIONS };
}

async function pinMatches(pin, stored) {
  const expected = Buffer.from(stored.hash, 'base64');
  const actual = await pbkdf2(pin, Buffer.from(stored.salt, 'base64'), stored.iterations, expected.length, 'sha256');
  return crypto.timingSafeEqual(actual, expected);
}

// Six digits, and not one of the first few anybody would guess
function pinProblem(pin) {
  if (typeof pin !== 'string' || !/^\d{6}$/.test(pin)) return 'The PIN must be 6 digits.';
  if (/^(\d)\1{5}$/.test(pin) || ['123456', '654321', '012345'].includes(pin)) {
    return 'This PIN is too easy to guess. Choose another one.';
  }
  return null;
}

// Checks a PIN. The attempt is counted in the same database step that checks
// the lock, before the PIN is compared, so many requests sent at once get no
// more than MAX_ATTEMPTS guesses.
async function verifyPin(userId, workerId, pin, now = new Date()) {
  const filter = { _id: workerId, userId, isActive: true };
  const worker = await Worker.findOneAndUpdate(
    { ...filter, $or: [{ lockUntil: null }, { lockUntil: { $lte: now } }] },
    [
      { $set: { failedAttempts: { $cond: [{ $ifNull: ['$lockUntil', false] }, 1, { $add: ['$failedAttempts', 1] }] } } },
      { $set: { lockUntil: { $cond: [{ $gte: ['$failedAttempts', MAX_ATTEMPTS] }, new Date(now.getTime() + LOCK_MS), null] } } },
    ],
    { new: true, updatePipeline: true }
  );

  if (!worker) {
    const locked = await Worker.findOne(filter).select('lockUntil').lean();
    return locked ? { status: 'locked', until: locked.lockUntil } : { status: 'not_found' };
  }
  if (await pinMatches(pin, worker.pin)) {
    await Worker.updateOne({ _id: worker._id }, { $set: { failedAttempts: 0, lockUntil: null } });
    return { status: 'ok', worker };
  }
  return worker.lockUntil
    ? { status: 'locked', until: worker.lockUntil }
    : { status: 'wrong', attemptsLeft: MAX_ATTEMPTS - worker.failedAttempts };
}

// Fields to store on a sale. The name is copied so the sale stays readable.
// An unknown worker never blocks a sale: it is recorded without a name. A
// switched-off worker is accepted, as an offline sale can arrive days later.
async function saleWorkerFields(userId, { workerId, shiftKey }) {
  if (typeof workerId !== 'string' || !mongoose.isObjectIdOrHexString(workerId)) return {};
  const worker = await Worker.findOne({ _id: workerId, userId }).select('name').lean();
  if (!worker) return {};
  const inShift = typeof shiftKey === 'string' && /^[\w-]{8,100}$/.test(shiftKey);
  return { workerId: worker._id, workerName: worker.name, ...(inShift ? { shiftKey } : {}) };
}

module.exports = { hashPin, pinMatches, pinProblem, verifyPin, saleWorkerFields, MAX_ACTIVE_WORKERS, MAX_ATTEMPTS, LOCK_MS };
