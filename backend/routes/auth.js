const express = require("express");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { body } = require("express-validator");
const User = require("../models/User");
const License = require("../models/License");
const Subscription = require("../models/Subscription");
const SubscriptionPlan = require("../models/SubscriptionPlan");
const AuditLog = require("../models/AuditLog");
const Worker = require("../models/Worker");
const { getUserEntitlements } = require("../services/entitlementService");
const { protect } = require("../middleware/auth");
const { requireEntitlement } = require("../middleware/subscriptionAuth");
const { validate } = require("../middleware/validate");
const sendEmail = require("../utils/sendEmail");

const router = express.Router();

// Public demo key: grants a one-time Pro trial per account (not a full license)
const DEMO_LICENSE_KEY = "DUKA-DEMO-2024-FREE";
const DEMO_TRIAL_DAYS = 14;

// Claim a key for one account in a single atomic update. Checking "is it free?"
// and then saving let two accounts that redeem the same key at the same moment
// both get it.
const claimLicenseFor = (license, userId, deviceId) =>
  License.findOneAndUpdate(
    {
      _id: license._id,
      status: { $in: ["active", "used"] },
      $or: [{ assignedTo: null }, { assignedTo: { $exists: false } }],
    },
    {
      $set: {
        status: "used",
        assignedTo: userId,
        activatedAt: license.activatedAt || new Date(),
        ...(deviceId ? { deviceId } : {}),
      },
    },
    { new: true },
  );

const generateToken = (id, extra = {}) =>
  jwt.sign({ id, ...extra }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || "30d",
  });

// The signed-in account with its plan, as the app stores it
async function accountFor(user) {
  const entitlementsData = await getUserEntitlements(user._id);
  const userObj = user.toJSON();
  userObj.subscription = entitlementsData;
  userObj.entitlements = entitlementsData.entitlements;
  userObj.subscriptionStatus = entitlementsData.status;
  return userObj;
}

// The same for a device in worker mode: only what selling needs, without the
// owner's email, phone or license key
const WORKER_ACCOUNT_FIELDS = [
  "_id", "id", "name", "storeName", "receiptHeader", "receiptFooter", "language", "role",
  "licenseStatus", "subscription", "entitlements", "subscriptionStatus",
];
const workerAccount = (account) => ({
  ...Object.fromEntries(WORKER_ACCOUNT_FIELDS.filter((f) => f in account).map((f) => [f, account[f]])),
  workerMode: true,
});

// POST /api/auth/register
router.post(
  "/register",
  [
    body("name")
      .trim()
      .notEmpty()
      .withMessage("Name is required")
      .isLength({ min: 2, max: 100 }),
    body("email")
      .isEmail()
      .withMessage("Valid email required")
      .normalizeEmail(),
    body("password")
      .isLength({ min: 6 })
      .withMessage("Password must be at least 6 characters"),
    body("licenseKey").optional({ checkFalsy: true }).trim(),
    validate,
  ],
  async (req, res) => {
    try {
      const { name, email, password, licenseKey, deviceId } = req.body;

      // Check existing user
      const existingUser = await User.findOne({ email });
      if (existingUser) {
        return res
          .status(400)
          .json({ message: "An account with this email already exists." });
      }

      let finalLicenseKey = null;
      let finalLicenseStatus = "unlicensed";
      let license = null;

      if (licenseKey) {
        // Validate license
        license = await License.findOne({ key: licenseKey.toUpperCase() });
        if (!license) {
          return res
            .status(400)
            .json({
              message: "Invalid license key. Please check and try again.",
            });
        }
        if (license.status === "expired") {
          return res
            .status(400)
            .json({ message: "This license key has expired." });
        }
        if (license.status === "suspended") {
          return res
            .status(400)
            .json({ message: "This license key has been suspended." });
        }
        // A new account can only claim a key nobody has claimed yet.
        if (license.status === "used" || license.assignedTo) {
          return res
            .status(400)
            .json({ message: "This license key is already in use." });
        }
        finalLicenseKey = licenseKey.toUpperCase();
        // The public demo key only grants a time-limited trial subscription,
        // never the permanent legacy "active license" flag.
        if (finalLicenseKey !== DEMO_LICENSE_KEY) {
          finalLicenseStatus = "active";
        }
      }

      // Create user
      const user = await User.create({
        name,
        email,
        password,
        licenseKey: finalLicenseKey,
        licenseStatus: finalLicenseStatus,
        deviceId,
      });

      // Ensure default plans exist
      let proPlan = await SubscriptionPlan.findOne({ slug: 'monthly' });
      let freePlan = await SubscriptionPlan.findOne({ slug: 'free' });
      if (!proPlan || !freePlan) {
        await SubscriptionPlan.seedDefaultPlans();
        proPlan = await SubscriptionPlan.findOne({ slug: 'monthly' });
        freePlan = await SubscriptionPlan.findOne({ slug: 'free' });
      }

      if (license) {
        // Mark license as used ONLY if it's not the demo license
        if (finalLicenseKey !== DEMO_LICENSE_KEY) {
          const claimed = await claimLicenseFor(license, user._id, license.deviceId ? null : deviceId);
          if (!claimed) {
            // Another account redeemed the key a moment ago: undo this sign-up
            await User.deleteOne({ _id: user._id });
            return res
              .status(400)
              .json({ message: "This license key is already in use." });
          }
        } else {
          license.activatedAt = new Date();
          license.timesUsed = (license.timesUsed || 0) + 1;
          license.lastUsedBy = user._id;
          license.lastUsedAt = new Date();
          await license.save();
        }

        // Create Pro subscription mapped from the license (demo key = short trial)
        const targetPlan = proPlan || freePlan;
        const isDemo = finalLicenseKey === DEMO_LICENSE_KEY;
        const sub = await Subscription.create({
          userId: user._id,
          planId: targetPlan._id,
          status: isDemo ? 'TRIAL' : 'ACTIVE',
          startDate: new Date(),
          endDate: isDemo
            ? new Date(Date.now() + DEMO_TRIAL_DAYS * 24 * 60 * 60 * 1000)
            : license.expiresAt || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000),
          source: isDemo ? 'TRIAL' : 'LEGACY_LICENSE',
          provider: 'legacy_license',
        });
        user.currentSubscription = sub._id;
        user.subscriptionStatus = 'ACTIVE';
        await user.save();

        await AuditLog.create({
          userId: user._id,
          action: 'LEGACY_LICENSE_MIGRATED',
          subscriptionId: sub._id,
          metadata: { licenseKey: finalLicenseKey, reason: 'Registered with legacy key' },
        });
      } else if (freePlan) {
        // Assign default Free Starter subscription
        const sub = await Subscription.create({
          userId: user._id,
          planId: freePlan._id,
          status: 'ACTIVE',
          startDate: new Date(),
          endDate: new Date(Date.now() + 3650 * 24 * 60 * 60 * 1000),
          source: 'DEFAULT_FREE',
          provider: 'free_tier',
        });
        user.currentSubscription = sub._id;
        user.subscriptionStatus = 'ACTIVE';
        await user.save();
      }

      const entitlementsData = await getUserEntitlements(user._id);
      const userObj = user.toJSON();
      userObj.subscription = entitlementsData;
      userObj.entitlements = entitlementsData.entitlements;
      userObj.subscriptionStatus = entitlementsData.status;

      const token = generateToken(user._id);
      res.status(201).json({ token, user: userObj });
    } catch (err) {
      console.error("Register error:", err);
      res
        .status(500)
        .json({ message: "Registration failed. Please try again." });
    }
  },
);

// POST /api/auth/login
router.post(
  "/login",
  [
    body("email")
      .isEmail()
      .withMessage("Valid email required")
      .normalizeEmail(),
    body("password").notEmpty().withMessage("Password is required"),
    validate,
  ],
  async (req, res) => {
    try {
      const { email, password } = req.body;

      const user = await User.findOne({ email }).select("+password");
      if (!user || !(await user.comparePassword(password))) {
        return res
          .status(401)
          .json({ message: "Incorrect email or password." });
      }

      if (!user.isActive) {
        return res
          .status(401)
          .json({ message: "Account deactivated. Please contact support." });
      }

      const token = generateToken(user._id);
      const userObj = user.toJSON();
      res.json({ token, user: userObj });
    } catch (err) {
      console.error("Login error:", err);
      res.status(500).json({ message: "Login failed. Please try again." });
    }
  },
);

// POST /api/auth/forgot-password
router.post(
  "/forgot-password",
  [
    body("email")
      .isEmail()
      .withMessage("Valid email required")
      .normalizeEmail(),
    validate,
  ],
  async (req, res) => {
    try {
      // Same response whether or not the account exists, so this endpoint
      // can't be used to discover which emails are registered.
      const genericOk = {
        message: "If an account exists for that email, a reset link has been sent.",
      };

      const user = await User.findOne({ email: req.body.email });
      if (!user) {
        return res.status(200).json(genericOk);
      }

      // Build the reset link from trusted config only. Never trust the
      // request's Origin/Host headers: an attacker could point the emailed
      // link (with a valid token) at their own site.
      const requestOrigin = req.get("origin") || "";
      const isLocalOrigin = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(requestOrigin);
      const appUrl =
        process.env.APP_URL ||
        (process.env.NODE_ENV !== "production" && isLocalOrigin
          ? requestOrigin
          : null);
      if (!appUrl) {
        console.error("APP_URL is not set; cannot build a password reset link.");
        return res.status(500).json({ message: "Password reset is not configured." });
      }

      // Get reset token
      const resetToken = user.getResetPasswordToken();
      await user.save({ validateBeforeSave: false });

      const resetUrl = `${appUrl.replace(/\/$/, "")}/#/reset-password/${resetToken}`;

      const message = `You are receiving this email because you (or someone else) has requested the reset of a password. Please make a PUT request or visit the following link:\n\n${resetUrl}`;

      try {
        await sendEmail({
          email: user.email,
          subject: "Duka Profit - Password Reset Request",
          message,
          html: `
          <h3>Password Reset Request</h3>
          <p>You requested a password reset. Click the link below to set a new password:</p>
          <a href="${resetUrl}" style="display:inline-block;padding:10px 20px;background:#16A34A;color:white;text-decoration:none;border-radius:5px;">Reset Password</a>
          <p>If you didn't request this, please ignore this email.</p>
        `,
        });

        res.status(200).json(genericOk);
      } catch (err) {
        console.error(err);
        user.resetPasswordToken = undefined;
        user.resetPasswordExpire = undefined;
        await user.save({ validateBeforeSave: false });

        return res.status(500).json({ message: "Email could not be sent" });
      }
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Server error" });
    }
  },
);

// PUT /api/auth/reset-password/:token
router.put(
  "/reset-password/:token",
  [
    body("password")
      .isLength({ min: 6 })
      .withMessage("Password must be at least 6 characters"),
    validate,
  ],
  async (req, res) => {
    try {
      // Get hashed token
      const resetPasswordToken = crypto
        .createHash("sha256")
        .update(req.params.token)
        .digest("hex");

      const user = await User.findOne({
        resetPasswordToken,
        resetPasswordExpire: { $gt: Date.now() },
      });

      if (!user) {
        return res.status(400).json({ message: "Invalid or expired token" });
      }

      // Set new password
      user.password = req.body.password;
      user.resetPasswordToken = undefined;
      user.resetPasswordExpire = undefined;
      await user.save();

      const token = generateToken(user._id);
      const userObj = user.toJSON();
      res.json({ token, user: userObj });
    } catch (err) {
      console.error(err);
      res.status(500).json({ message: "Server error" });
    }
  },
);

// GET /api/auth/me
router.get("/me", protect, async (req, res) => {
  const reply = (account) => res.json(req.workerMode ? workerAccount(account) : account);
  try {
    reply(await accountFor(req.user));
  } catch (err) {
    reply(req.user.toJSON());
  }
});

// POST /api/auth/worker-mode - lock this device for workers. Gives a limited
// token that replaces the owner's on the device (see middleware/workerMode.js).
router.post("/worker-mode", protect, requireEntitlement("CHECKOUT"), async (req, res) => {
  try {
    if (!(await Worker.exists({ userId: req.user._id, isActive: true }))) {
      return res.status(400).json({ message: "Add a worker first." });
    }
    res.json({
      token: generateToken(req.user._id, { mode: "worker" }),
      user: workerAccount(await accountFor(req.user)),
    });
  } catch (err) {
    console.error("Worker mode error:", err);
    res.status(500).json({ message: "Failed to start worker mode." });
  }
});

// POST /api/auth/worker-mode/exit - the owner unlocks the device.
// A wrong password is 400: on a 401 the app would sign the device out.
router.post(
  "/worker-mode/exit",
  protect,
  [body("password").isString().notEmpty().withMessage("Password is required"), validate],
  async (req, res) => {
    try {
      const user = await User.findById(req.user._id).select("+password");
      if (!(await user.comparePassword(req.body.password))) {
        return res.status(400).json({ code: "WRONG_PASSWORD", message: "Wrong password." });
      }
      res.json({ token: generateToken(user._id), user: await accountFor(user) });
    } catch (err) {
      console.error("Worker mode exit error:", err);
      res.status(500).json({ message: "Failed to unlock. Please try again." });
    }
  },
);

// PUT /api/auth/profile
router.put(
  "/profile",
  protect,
  [
    body("name").optional().trim().isLength({ min: 2, max: 100 }),
    body("email").optional().isEmail().normalizeEmail(),
    body("storeName").optional().trim().isLength({ max: 100 }),
    body("receiptHeader").optional().trim().isLength({ max: 500 }),
    body("receiptFooter").optional().trim().isLength({ max: 500 }),
    body("maxDiscountPercent").optional().isFloat({ min: 0, max: 90 }).withMessage("The discount limit must be from 0 to 90 percent."),
    validate,
  ],
  async (req, res) => {
    try {
      const { name, email, storeName, receiptHeader, receiptFooter, maxDiscountPercent } = req.body;
      const updates = {};
      if (name) updates.name = name;
      if (email && email !== req.user.email) {
        const exists = await User.findOne({
          email,
          _id: { $ne: req.user._id },
        });
        if (exists)
          return res.status(400).json({ message: "Email already in use." });
        updates.email = email;
      }
      if (storeName !== undefined) updates.storeName = storeName;
      if (receiptHeader !== undefined) updates.receiptHeader = receiptHeader;
      if (receiptFooter !== undefined) updates.receiptFooter = receiptFooter;
      if (maxDiscountPercent !== undefined) updates.maxDiscountPercent = Number(maxDiscountPercent);
      const user = await User.findByIdAndUpdate(req.user._id, updates, {
        new: true,
        runValidators: true,
      });
      res.json({ user });
    } catch (err) {
      res.status(500).json({ message: "Failed to update profile." });
    }
  },
);

// PUT /api/auth/change-password
router.put(
  "/change-password",
  protect,
  [
    body("currentPassword")
      .notEmpty()
      .withMessage("Current password is required"),
    body("newPassword")
      .isLength({ min: 6 })
      .withMessage("New password must be at least 6 characters"),
    validate,
  ],
  async (req, res) => {
    try {
      const { currentPassword, newPassword } = req.body;
      const user = await User.findById(req.user._id).select("+password");
      if (!(await user.comparePassword(currentPassword))) {
        return res
          .status(400)
          .json({ message: "Current password is incorrect." });
      }
      user.password = newPassword;
      await user.save();
      // Other devices are signed out; this one gets a fresh token
      res.json({ message: "Password changed successfully.", token: generateToken(user._id) });
    } catch (err) {
      res.status(500).json({ message: "Failed to change password." });
    }
  },
);

// PUT /api/auth/activate-license
router.put(
  "/activate-license",
  protect,
  [
    body("licenseKey").trim().notEmpty().withMessage("License key is required"),
    validate,
  ],
  async (req, res) => {
    try {
      const { licenseKey } = req.body;
      const key = licenseKey.toUpperCase();

      // Find the license
      const license = await License.findOne({ key });
      if (!license) {
        return res
          .status(404)
          .json({ message: "Invalid license key. Please check and try again." });
      }

      if (license.status === "expired" || new Date() > license.expiresAt) {
        return res
          .status(400)
          .json({ message: "This license key has expired." });
      }

      if (license.status === "suspended") {
        return res
          .status(400)
          .json({ message: "This license key has been suspended." });
      }

      if (license.status === "used" && license.assignedTo && license.assignedTo.toString() !== req.user._id.toString()) {
        return res
          .status(400)
          .json({ message: "This license key is already in use by another account." });
      }

      // Ensure default plans exist
      let proPlan = await SubscriptionPlan.findOne({ slug: 'monthly' });
      if (!proPlan) {
        await SubscriptionPlan.seedDefaultPlans();
        proPlan = await SubscriptionPlan.findOne({ slug: 'monthly' });
      }

      // Key already redeemed by this same account (e.g. issued on payment
      // approval, which grants the plan directly): nothing more to do.
      if (license.status === "used" && license.assignedTo && license.assignedTo.toString() === req.user._id.toString()) {
        const entitlementsData = await getUserEntitlements(req.user._id);
        const userObj = req.user.toJSON();
        userObj.subscription = entitlementsData;
        userObj.entitlements = entitlementsData.entitlements;
        userObj.subscriptionStatus = entitlementsData.status;
        return res.json({ message: "This license is already active on your account.", user: userObj });
      }

      const isDemo = key === DEMO_LICENSE_KEY;
      // The demo key is a one-time trial per account
      if (isDemo && (await Subscription.exists({ userId: req.user._id, source: 'TRIAL' }))) {
        return res
          .status(400)
          .json({ message: "You have already used your free trial. Please choose a plan to continue." });
      }

      // Update user status
      const user = await User.findById(req.user._id);
      user.licenseKey = key;
      if (!isDemo) user.licenseStatus = "active";
      user.subscriptionStatus = "ACTIVE";

      // Claim the key for this account (atomically) unless it's the demo key
      if (key !== DEMO_LICENSE_KEY) {
        const claimed = await claimLicenseFor(license, user._id);
        if (!claimed) {
          return res
            .status(400)
            .json({ message: "This license key is already in use by another account." });
        }
      } else {
        license.activatedAt = new Date();
        license.timesUsed = (license.timesUsed || 0) + 1;
        license.lastUsedBy = user._id;
        license.lastUsedAt = new Date();
        await license.save();
      }

      // Create / link active subscription for the user
      const expiryDate = isDemo
        ? new Date(Date.now() + DEMO_TRIAL_DAYS * 24 * 60 * 60 * 1000)
        : license.expiresAt || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000);
      const sub = await Subscription.create({
        userId: user._id,
        planId: proPlan ? proPlan._id : null,
        status: isDemo ? 'TRIAL' : 'ACTIVE',
        startDate: new Date(),
        endDate: expiryDate,
        source: isDemo ? 'TRIAL' : 'LEGACY_LICENSE',
        provider: 'legacy_license',
      });

      user.currentSubscription = sub._id;
      await user.save();

      await AuditLog.create({
        userId: user._id,
        action: 'LEGACY_LICENSE_MIGRATED',
        subscriptionId: sub._id,
        metadata: { licenseKey: key, activatedAt: new Date() },
      });

      const entitlementsData = await getUserEntitlements(user._id);
      const userObj = user.toJSON();
      userObj.subscription = entitlementsData;
      userObj.entitlements = entitlementsData.entitlements;
      userObj.subscriptionStatus = entitlementsData.status;

      res.json({ message: "License activated successfully! Your Pro subscription is active.", user: userObj });
    } catch (err) {
      console.error("License activation error:", err);
      res.status(500).json({ message: "Failed to activate license." });
    }
  }
);

module.exports = router;
