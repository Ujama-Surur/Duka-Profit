const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const LICENSE_FILE_NAME = 'license.json';

function getLicenseFilePath() {
  return path.join(app.getPath('userData'), LICENSE_FILE_NAME);
}

/**
 * Written only by the main process after the server accepted the key.
 * lastVerifiedAt is the last time the server confirmed the key for this
 * machine; it bounds how long the app keeps working without reaching it.
 */
function saveLicense(data) {
  if (!data || typeof data !== 'object') {
    throw new Error('License data must be an object.');
  }

  const payload = {
    key: String(data.key || '').trim().toUpperCase(),
    machineId: String(data.machineId || '').trim(),
    lastVerifiedAt: data.lastVerifiedAt || new Date().toISOString(),
    expiresAt: data.expiresAt || null,
  };

  if (!payload.key) throw new Error('License key is required.');
  if (!payload.machineId) throw new Error('machineId is required.');

  const file = getLicenseFilePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  return payload;
}

function loadLicense() {
  const licensePath = getLicenseFilePath();
  if (!fs.existsSync(licensePath)) return null;

  try {
    const parsed = JSON.parse(fs.readFileSync(licensePath, 'utf8'));
    if (!parsed?.key || !parsed?.machineId) return null;
    return {
      key: String(parsed.key).trim().toUpperCase(),
      machineId: String(parsed.machineId).trim(),
      lastVerifiedAt: parsed.lastVerifiedAt || null,
      expiresAt: parsed.expiresAt || null,
    };
  } catch {
    return null; // corrupt file: ask for activation again
  }
}

function clearLicense() {
  try {
    fs.unlinkSync(getLicenseFilePath());
  } catch {
    // already gone
  }
}

module.exports = {
  saveLicense,
  loadLicense,
  clearLicense,
  getLicenseFilePath,
};
