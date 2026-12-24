const dns = require("dns");
dns.setServers(["8.8.8.8", "1.1.1.1"]);
require("dotenv").config();
const express = require("express");
const mongoose = require("mongoose");
const helmet = require("helmet");
const cors = require("cors");
const morgan = require("morgan");
const rateLimit = require("express-rate-limit");
const path = require("path");
const http = require("http");
const { Server } = require("socket.io");

// Browser origins allowed to call the API in production:
//  - app://duka: the desktop app (electron/main.js serves it from this origin)
//  - the hosted web app (APP_URL) and any extra CORS_ORIGINS (comma-separated)
//  - localhost on any port, for local tools; anchored, so that
//    "http://localhost.attacker.com" does not match
function buildAllowedOrigins() {
  if (process.env.NODE_ENV !== "production") return "*";
  const origins = ["app://duka", /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/];
  const extra = [process.env.APP_URL, ...(process.env.CORS_ORIGINS || "").split(",")];
  for (const value of extra) {
    try {
      if (value && value.trim()) origins.push(new URL(value.trim()).origin);
    } catch {
      console.warn(`Ignoring invalid origin in APP_URL/CORS_ORIGINS: ${value}`);
    }
  }
  return origins;
}
const allowedOrigins = buildAllowedOrigins();

const app = express();
const server = http.createServer(app);

// WebSocket server for remote scanner with authentication
const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    credentials: true,
  },
  transports: ["websocket", "polling"],
});

// Lets routes push updates to a shop's open screens
app.set("io", io);

// Store connected scanner devices
const connectedScanners = new Map();

// Socket.IO authentication. The shop (userId) always comes from a verified
// token, never from what the client claims:
//  - phone scanners present the short-lived pairing token from the QR code
//  - the desktop app presents the user's normal login token
const jwt = require("jsonwebtoken");
io.use((socket, next) => {
  const { deviceId, deviceName, type, pairingToken, token } = socket.handshake.auth || {};
  try {
    if (type === "scanner") {
      if (!deviceId) return next(new Error("Device ID is required"));
      const decoded = jwt.verify(String(pairingToken || ""), process.env.JWT_SECRET);
      if (decoded.typ !== "scanner_pairing" || !decoded.sub) {
        return next(new Error("Invalid pairing code"));
      }
      socket.userId = String(decoded.sub);
      socket.deviceId = String(deviceId).slice(0, 100);
      socket.deviceName = String(deviceName || "Unknown Device").slice(0, 100);
      socket.isScannerDevice = true;
    } else {
      const decoded = jwt.verify(String(token || ""), process.env.JWT_SECRET);
      if (!decoded.id) return next(new Error("Authentication required"));
      socket.userId = String(decoded.id);
    }
  } catch {
    return next(new Error(type === "scanner"
      ? "Pairing code expired or invalid. Scan a new QR code."
      : "Authentication required"));
  }
  socket.clientType = type || "client";
  next();
});

io.on("connection", (socket) => {
  // Every socket is authenticated, so it always belongs to one merchant room
  const userRoom = `merchant_${socket.userId}`;
  socket.join(userRoom);

  // Get list of connected scanners (scoped to merchant room if userId is present)
  socket.on("scanner:list", () => {
    const scanners = Array.from(connectedScanners.values())
      .filter((s) => s.userId === socket.userId)
      .map((s) => ({
        deviceId: s.deviceId,
        deviceName: s.deviceName,
        connectedAt: s.connectedAt,
        scanCount: s.scanCount,
        lastScan: s.lastScan,
      }));
    socket.emit("scanner:list", scanners);
  });

  if (socket.isScannerDevice) {
    // Scanner device connects
    socket.on("scanner:connect", (data) => {
      const { deviceId, deviceName, timestamp } = data || {};
      const scannerInfo = {
        deviceId: socket.deviceId,
        deviceName: socket.deviceName,
        userId: socket.userId,
        connectedAt: new Date(timestamp || Date.now()),
        socketId: socket.id,
        lastScan: null,
        scanCount: 0,
      };

      connectedScanners.set(socket.id, scannerInfo);

      // Notify clients in the merchant room that scanner is ready
      io.to(userRoom).emit("scanner:connected", scannerInfo);
      socket.emit("scanner:ready", {
        message: "Scanner device connected and ready",
      });
    });

    // Scanner sends barcode
    socket.on("scanner:barcode", (data) => {
      const { barcode, deviceId, timestamp } = data || {};
      const scanner = connectedScanners.get(socket.id);

      if (scanner) {
        scanner.lastScan = barcode;
        scanner.scanCount++;
      }

      const scanPayload = {
        barcode,
        deviceId: socket.deviceId,
        deviceName: socket.deviceName,
        timestamp: new Date(timestamp || Date.now()),
      };

      // Broadcast to clients in merchant room
      io.to(userRoom).emit("barcode:scanned", scanPayload);
    });

    // Scanner disconnects
    socket.on("disconnect", () => {
      const scanner = connectedScanners.get(socket.id);
      if (scanner) {
        const discPayload = {
          deviceId: scanner.deviceId,
          socketId: socket.id,
        };
        io.to(userRoom).emit("scanner:disconnected", discPayload);
        connectedScanners.delete(socket.id);
      }
    });

    // Handle errors for scanner devices
    socket.on("error", (error) => {
      const scanner = connectedScanners.get(socket.id);
      if (scanner) {
        const errPayload = {
          deviceId: scanner.deviceId,
          error: error?.message || "Unknown error",
          timestamp: new Date(),
        };
        io.to(userRoom).emit("scanner:error", errPayload);
      }
    });
  }
});

// Security middleware
app.use(
  helmet({
    contentSecurityPolicy: false, // Relax for Electron
  }),
);

app.use(
  cors({
    origin: allowedOrigins,
    credentials: true,
  }),
);

// Behind a reverse proxy / load balancer every request would otherwise share
// the proxy's IP and one busy shop could lock everyone out. Set TRUST_PROXY to
// the number of proxy hops (usually 1) when deployed behind one.
if (process.env.TRUST_PROXY) {
  const tp = process.env.TRUST_PROXY;
  app.set("trust proxy", /^\d+$/.test(tp) ? parseInt(tp, 10) : tp === "true" ? true : tp);
}

// Signed-in requests are limited per account, anonymous ones per IP, so shops
// behind the same NAT or proxy don't share one budget.
const keyByUserOrIp = (req) => {
  const header = req.headers.authorization;
  if (header && header.startsWith("Bearer ")) {
    try {
      const decoded = jwt.verify(header.slice(7), process.env.JWT_SECRET);
      if (decoded && decoded.id) return `user:${decoded.id}`;
    } catch {
      // invalid/expired token: fall back to IP
    }
  }
  return `ip:${req.ip}`;
};

// Rate limiting
const limiter = rateLimit({
  windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS) || 15 * 60 * 1000,
  // A busy till (sales, stock lookups, dashboard refreshes, offline sync)
  // easily makes more than 100 calls in 15 minutes.
  max: parseInt(process.env.RATE_LIMIT_MAX) || 600,
  keyGenerator: keyByUserOrIp,
  message: { message: "Too many requests, please try again later." },
  standardHeaders: true,
  legacyHeaders: false,
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10,
  message: {
    message: "Too many login attempts, please try again in 15 minutes.",
  },
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 10,
  message: {
    message: "Too many registration attempts, please try again later.",
  },
});

// Unlocking a device in worker mode takes the account password: count wrong
// tries per account, so a worker can't keep guessing it
const unlockLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: keyByUserOrIp,
  skipSuccessfulRequests: true,
  message: {
    message: "Too many wrong passwords, please try again in 15 minutes.",
  },
});

app.use("/api/", limiter);
app.use("/api/auth/worker-mode/exit", unlockLimiter);
app.use("/api/auth/login", authLimiter);
app.use("/api/auth/register", registerLimiter);

// Body parsing
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ extended: true }));

// Logging
if (process.env.NODE_ENV !== "test") {
  app.use(morgan("dev"));
}

// Routes
app.use("/api", require("./routes/manualPayments"));
app.use("/api/auth", require("./routes/auth"));
app.use("/api/admin", require("./routes/admin"));
app.use("/api/admin-manage", require("./routes/admin-manage"));
app.use("/api/products", require("./routes/products"));
app.use("/api/sales", require("./routes/sales"));
app.use("/api/workers", require("./routes/workers"));
app.use("/api/shifts", require("./routes/shifts"));
app.use("/api/debts", require("./routes/debts"));
app.use("/api/dashboard", require("./routes/dashboard"));
app.use("/api/reports", require("./routes/reports"));
app.use("/api/license", require("./routes/license"));
app.use("/api/users", require("./routes/users"));
app.use("/api/notifications", require("./routes/notifications"));
app.use("/api/scanner", require("./routes/scanner"));
app.use("/api/orders", require("./routes/orders"));
app.use("/api/categories", require("./routes/categories"));
app.use("/api/unit-types", require("./routes/unit-types"));
app.use("/api/transactions", require("./routes/transactions"));
app.use("/api/plans", require("./routes/plans"));
app.use("/api/subscriptions", require("./routes/subscriptions"));
app.use("/api/payments", require("./routes/payments"));
// Payment receipts are served only via GET /api/payments/:id/receipt (owner or admin)
app.use("/api/daily-reports", require("./routes/daily-reports"));
app.use("/api/currency", require("./routes/currency"));

// Health check
app.get("/api/health", (req, res) => {
  res.json({
    status: "ok",
    version: "1.0.0",
    timestamp: new Date().toISOString(),
  });
});

// Serve frontend in production (exclude /api routes so API 404s work properly)
if (process.env.NODE_ENV === "production") {
  // PWA: the service worker, its manifest and index.html must always be
  // re-checked, or installed apps never see a new version. Hashed build
  // assets (assets/*) never change and can be cached for a year.
  const NO_CACHE = /(^|\/)(sw\.js|workbox-[^/]*\.js|registerSW\.js|manifest\.webmanifest|index\.html)$/;
  app.use(
    express.static(path.join(__dirname, "../frontend/dist"), {
      setHeaders(res, filePath) {
        const p = filePath.replace(/\\/g, "/");
        if (NO_CACHE.test(p)) {
          res.setHeader("Cache-Control", "no-cache");
        } else if (p.includes("/assets/")) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        }
        if (p.endsWith(".webmanifest")) {
          res.setHeader("Content-Type", "application/manifest+json");
        }
      },
    }),
  );
  app.get(/^\/(?!api|socket\.io).*/, (req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(__dirname, "../frontend/dist/index.html"));
  });
}

// 404
app.use((req, res) => {
  res.status(404).json({ message: "Route not found" });
});

// Error handler
app.use((err, req, res, next) => {
  console.error(err.stack);
  res.status(err.status || 500).json({
    message: err.message || "Internal server error",
    ...(process.env.NODE_ENV === "development" && { stack: err.stack }),
  });
});

// Connect to MongoDB and start server
const PORT = process.env.PORT || 5000;
const MAX_PORT_RETRIES = 10;
// Only when explicitly allowed (e.g. shared hosting that assigns ports).
// Behind nginx/pm2 the port must be fixed: silently moving to 5001 while
// nginx still proxies to 5000 takes the site down.
const shouldRetryPorts = process.env.ALLOW_PORT_RETRY === "true";

function startServerWithPortRetry(startPort, retriesLeft) {
  server.listen(startPort, () => {
    console.log(`Server running on http://localhost:${startPort}`);
    console.log(`WebSocket server ready for remote scanners`);
    console.log(`Duka Profit API v1.0.0`);
  });

  server.once("error", (err) => {
    if (err.code === "EADDRINUSE" && !shouldRetryPorts) {
      console.error(
        `Port ${startPort} is already in use. Set a different PORT in backend/.env (and update frontend proxy target) or stop the process using this port.`,
      );
      process.exit(1);
    }

    if (err.code === "EADDRINUSE" && retriesLeft > 0) {
      const nextPort = Number(startPort) + 1;
      console.warn(
        `Port ${startPort} is in use. Retrying on port ${nextPort}...`,
      );
      startServerWithPortRetry(nextPort, retriesLeft - 1);
      return;
    }

    if (err.code === "EADDRINUSE") {
      console.error(
        `No open port found after ${MAX_PORT_RETRIES + 1} attempts starting from ${PORT}.`,
      );
    } else {
      console.error("Server failed to start:", err.message);
    }
    process.exit(1);
  });
}

// Graceful shutdown
const handleShutdown = async (signal) => {
  console.log(`Received ${signal}, closing server gracefully...`);
  server.close(() => {
    console.log("HTTP server closed.");
    mongoose.connection.close(false).then(() => {
      console.log("MongoDB connection closed.");
      process.exit(0);
    });
  });
};

process.on("SIGTERM", () => handleShutdown("SIGTERM"));
process.on("SIGINT", () => handleShutdown("SIGINT"));

if (process.env.NODE_ENV !== "test") {
  mongoose
    .connect(process.env.MONGODB_URI || "mongodb://localhost:27017/duka-profit")
    .then(async () => {
      console.log("MongoDB connected");
      try {
        const SubscriptionPlan = require("./models/SubscriptionPlan");
        await SubscriptionPlan.seedDefaultPlans();
      } catch (seedErr) {
        console.warn("Could not seed default plans:", seedErr.message);
      }

      // Ensure demo license exists
      try {
        const License = require("./models/License");
        const demoLicense = await License.findOne({ key: "DUKA-DEMO-2024-FREE" });
        if (!demoLicense) {
          await License.create({
            key: "DUKA-DEMO-2024-FREE",
            type: "trial",
            status: "active",
            expiresAt: new Date(Date.now() + 3650 * 24 * 60 * 60 * 1000),
          });
          console.log("Seeded default demo license DUKA-DEMO-2024-FREE.");
        }
      } catch (licErr) {
        console.warn("Demo license seed notice:", licErr.message);
      }

      try {
        await require("./models/SubscriptionPlan").removeUnkeptPromises();
      } catch (planErr) {
        console.warn("Plan text update notice:", planErr.message);
      }

      // Ensure Product index migration for sparse barcode
      try {
        const Product = require("./models/Product");
        const indexes = await Product.collection.indexes();
        const barcodeIndex = indexes.find(idx => idx.name === "userId_1_barcode_1");
        if (barcodeIndex && !barcodeIndex.partialFilterExpression) {
          console.log("Dropping legacy sparse userId_1_barcode_1 index...");
          await Product.collection.dropIndex("userId_1_barcode_1");
          await Product.syncIndexes();
          console.log("Rebuilt partialFilterExpression userId_1_barcode_1 index successfully.");
        }
      } catch (idxErr) {
        console.warn("Index check notice:", idxErr.message);
      }

      startServerWithPortRetry(PORT, MAX_PORT_RETRIES);
    })
    .catch((err) => {
      console.error("MongoDB connection error:", err.message);
      process.exit(1);
    });
}

module.exports = app;
