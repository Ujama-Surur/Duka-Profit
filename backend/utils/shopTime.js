const { TZDate } = require('@date-fns/tz');

// Day/week/month boundaries must follow the shop's clock, not the server's.
// A hosted server usually runs in UTC; a shop in Kigali or Juba would see
// "today" start two or three hours late.
//
// Order of preference:
//   1. X-Timezone header sent by the app (the browser's IANA zone)
//   2. SHOP_TIMEZONE env var
//   3. the server's own zone (correct for the local desktop install)

const SERVER_TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string' || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function getShopTimeZone(req) {
  const fromHeader = req?.get ? req.get('X-Timezone') : undefined;
  if (isValidTimeZone(fromHeader)) return fromHeader;
  if (isValidTimeZone(process.env.SHOP_TIMEZONE)) return process.env.SHOP_TIMEZONE;
  return SERVER_TZ;
}

// "now" (or any instant) as a date that date-fns functions treat in `tz`
function inZone(tz, value = Date.now()) {
  return new TZDate(value instanceof Date ? value.getTime() : value, tz);
}

// Midnight of a calendar day "YYYY-MM-DD" in the shop's zone
function zonedDay(tz, y, m, d) {
  return new TZDate(y, m - 1, d, tz);
}

// Calendar key ("YYYY-MM-DD") of an instant in the shop's zone
function dayKey(tz, value) {
  const d = inZone(tz, new Date(value));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

module.exports = { getShopTimeZone, inZone, zonedDay, dayKey, isValidTimeZone };
