const os = require('os');
const crypto = require('crypto');

/**
 * The old identifier: a hash of hostname, platform and architecture.
 * Renaming the PC changed it, which locked the license out, and anyone could
 * compute it. Kept only so existing activations can be moved to the new ID.
 */
function getLegacyMachineId() {
  const source = [os.hostname() || '', os.platform() || '', os.arch() || '']
    .map((part) => String(part).trim().toLowerCase())
    .join('|');
  return crypto.createHash('sha256').update(source).digest('hex');
}

/**
 * Stable machine identifier for license binding: the OS installation ID
 * (Windows MachineGuid, /etc/machine-id, IOPlatformUUID), hashed. It does
 * not change when the computer is renamed.
 */
function getMachineId() {
  try {
    const { machineIdSync } = require('node-machine-id');
    const id = machineIdSync(); // sha256 of the OS machine ID
    if (id) return id;
  } catch {
    // fall through
  }
  return getLegacyMachineId();
}

module.exports = { getMachineId, getLegacyMachineId };
