const License = require('../models/License');

// The public trial key must never be bound to one machine: that would mark it
// "used" and break sign-up with the demo key for everyone else.
const DEMO_LICENSE_KEY = 'DUKA-DEMO-2024-FREE';

const activationPayload = (license, deviceId) => ({
  key: license.key,
  status: license.status,
  deviceId,
  activatedAt: license.activatedAt,
  expiresAt: license.expiresAt,
});

// POST /api/license/activate  { key, machineId }
// Public on purpose: the desktop app calls it before anyone has signed in.
// It only binds a key to a machine; features still come from the account's
// subscription after sign-in.
const activateLicense = async (req, res) => {
  try {
    const { key, machineId, previousMachineId } = req.body;

    if (!key || !String(key).trim()) {
      return res.status(400).json({ success: false, message: 'License key is required.' });
    }
    if (!machineId || !String(machineId).trim()) {
      return res.status(400).json({ success: false, message: 'machineId is required.' });
    }

    const normalizedKey = String(key).trim().toUpperCase();
    const normalizedMachineId = String(machineId).trim().slice(0, 200);

    const license = await License.findOne({ key: normalizedKey });

    if (!license) {
      return res.status(404).json({ success: false, message: 'License key not found.' });
    }

    if (license.status === 'expired' || (license.expiresAt && new Date() > license.expiresAt)) {
      return res.status(400).json({ success: false, message: 'License has expired.' });
    }

    if (license.status === 'suspended') {
      return res.status(400).json({ success: false, message: 'License has been suspended.' });
    }

    // Demo key: let the device in without claiming the shared key
    if (normalizedKey === DEMO_LICENSE_KEY) {
      return res.status(200).json({
        success: true,
        message: 'Trial key accepted. Create an account to start your 14-day trial.',
        data: { key: license.key, status: 'trial', deviceId: normalizedMachineId, activatedAt: new Date(), expiresAt: license.expiresAt },
      });
    }

    // The desktop app moved to a new machine ID (the old one changed when the
    // PC was renamed). It proves it held the binding by sending the ID the key
    // is bound to; move the binding atomically.
    const previous = previousMachineId ? String(previousMachineId).trim().slice(0, 200) : '';
    if (previous && license.deviceId && license.deviceId === previous && previous !== normalizedMachineId) {
      const moved = await License.findOneAndUpdate(
        { _id: license._id, deviceId: previous },
        { $set: { deviceId: normalizedMachineId } },
        { new: true }
      );
      if (moved) {
        return res.status(200).json({
          success: true,
          message: 'License moved to this machine.',
          data: activationPayload(moved, moved.deviceId),
        });
      }
    }

    if (license.deviceId) {
      if (license.deviceId === normalizedMachineId) {
        return res.status(200).json({
          success: true,
          message: 'License already activated on this machine.',
          data: activationPayload(license, license.deviceId),
        });
      }
      return res.status(409).json({
        success: false,
        message: 'License is already used on a different machine.',
      });
    }

    // Bind atomically to the first machine. This also covers keys that were
    // issued to a customer (status "used", assigned to an account) but not yet
    // activated on any device, e.g. keys from an approved MoMo payment.
    const now = new Date();
    const bound = await License.findOneAndUpdate(
      {
        _id: license._id,
        status: { $in: ['active', 'used'] },
        $or: [{ deviceId: null }, { deviceId: { $exists: false } }, { deviceId: '' }],
      },
      {
        $set: {
          status: 'used',
          deviceId: normalizedMachineId,
          activatedAt: license.activatedAt || now,
        },
      },
      { new: true }
    );

    if (!bound) {
      // Lost a race with another machine, or the status changed meanwhile
      const fresh = await License.findById(license._id).select('deviceId status');
      if (fresh?.deviceId === normalizedMachineId) {
        return res.status(200).json({
          success: true,
          message: 'License already activated on this machine.',
          data: activationPayload(license, fresh.deviceId),
        });
      }
      return res.status(409).json({
        success: false,
        message: 'License is already used on a different machine.',
      });
    }

    return res.status(200).json({
      success: true,
      message: 'License activated successfully.',
      data: activationPayload(bound, bound.deviceId),
    });
  } catch (error) {
    console.error('License activation error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to activate license.',
    });
  }
};

module.exports = { activateLicense, DEMO_LICENSE_KEY };
