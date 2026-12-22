import axios from "axios";
import localforage from "localforage";
import toast from "react-hot-toast";

// UUID v4 (crypto-strength where the browser supports it)
function generateUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

// One key per sale, reused on every retry of that sale (online or offline).
// The server records a sale once per key, so a retry after a lost response
// or a repeated offline sync never records it twice.
export const newSaleKey = () => generateUUID();

// Configure localforage
const offlineStore = localforage.createInstance({ name: "duka-offline" });
const pendingStore = localforage.createInstance({ name: "duka-pending" });

// In Vite dev, `/api` is proxied by `vite.config.js`.
// In Electron production (`file://.../dist/index.html`), that proxy does not exist,
// so `/api` would point to a non-existent local path and fail.
// Every backend router is mounted under `/api`, so make sure the production
// base URL ends with it whether VITE_API_URL is "/api", "http://host:5000" or
// "http://host:5000/api".
const withApiSuffix = (url) => {
  const trimmed = url.replace(/\/+$/, "");
  return trimmed.endsWith("/api") ? trimmed : `${trimmed}/api`;
};
const apiBaseURL = import.meta.env.PROD
  ? withApiSuffix(import.meta.env.VITE_API_URL || "http://localhost:5000")
  : "/api";

const api = axios.create({
  baseURL: apiBaseURL,
  timeout: 10000,
});

// Request interceptor - add auth token
api.interceptors.request.use((config) => {
  const token = localStorage.getItem("duka_token");
  if (token) config.headers.Authorization = `Bearer ${token}`;
  // Lets the server compute "today", weeks and months on the shop's clock
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) config.headers['X-Timezone'] = tz;
  } catch { /* older browsers: server falls back to SHOP_TIMEZONE */ }
  return config;
});

// Response interceptor - handle errors and retries
api.interceptors.response.use(
  (response) => response,
  async (error) => {
    // No automatic retries here: retrying a POST could repeat a change.
    // Sales carry an idempotency key and are retried by their pages and the
    // offline queue instead.
    // Handle 401 unauthorized
    if (error.response?.status === 401) {
      localStorage.removeItem("duka_token");
      localStorage.removeItem("duka_user");
      // Let AuthContext clear its in-memory user too; otherwise PublicRoute
      // bounces /login -> /dashboard -> 401 -> /login forever.
      window.dispatchEvent(new Event("duka:unauthorized"));
      const hash = window.location.hash;
      if (!hash.includes("#/login") && !hash.includes("#/register")) {
        window.location.hash = "#/login";
      }
    }

    return Promise.reject(error);
  },
);

export default api;

// Format currency
export const formatCurrency = (amount, currency = null) => {
  const activeCurrency = currency || localStorage.getItem('duka_selling_currency') || "RWF";
  if (amount === undefined || amount === null) return `0 ${activeCurrency}`;
  return `${Number(amount).toLocaleString("en-US")} ${activeCurrency}`;
};

// Format date
export const formatDate = (date) => {
  if (!date) return "—";
  const d = new Date(date);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-RW", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
};

export const formatTime = (date) => {
  if (!date) return "—";
  const d = new Date(date);
  if (isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("en-RW", {
    hour: "2-digit",
    minute: "2-digit",
  });
};

// Offline data management
// Id of the signed-in account, used to tag queued offline operations so they
// are only ever synced under the account that created them.
const currentUserId = () => {
  try {
    const u = JSON.parse(localStorage.getItem("duka_user") || "null");
    return u?._id || u?.id || null;
  } catch {
    return null;
  }
};

export const offlineData = {
  async get(key) {
    try {
      return await offlineStore.getItem(key);
    } catch {
      return null;
    }
  },
  async set(key, value) {
    try {
      await offlineStore.setItem(key, value);
    } catch (e) {
      console.error("Offline store error:", e);
    }
  },
  async remove(key) {
    try {
      await offlineStore.removeItem(key);
    } catch {}
  },
  async queueOperation(operation) {
    try {
      const pending = (await pendingStore.getItem("queue")) || [];
      pending.push({
        ...operation,
        ownerId: currentUserId(),
        // Keep the sale's own key so every replay is deduplicated by it
        id: operation.data?.offlineSyncId || generateUUID(),
        timestamp: new Date().toISOString(),
      });
      await pendingStore.setItem("queue", pending);
    } catch (e) {
      console.error("Queue error:", e);
    }
  },
  async getPendingQueue() {
    try {
      return (await pendingStore.getItem("queue")) || [];
    } catch {
      return [];
    }
  },
  // Queued operations that belong to this user (untagged legacy ones count too)
  async countPendingFor(userId) {
    const queue = await this.getPendingQueue();
    return queue.filter(op => !op.ownerId || op.ownerId === userId).length;
  },
  // Cached data only; the pending queue is kept so unsynced sales survive logout
  async clearCache() {
    try {
      await offlineStore.clear();
    } catch (e) {
      console.error("Error clearing offline cache:", e);
    }
  },
  // Queued operations the server refused (e.g. product deleted, out of
  // stock). They are kept apart so they are not retried every few minutes
  // forever, and the user can retry or discard each one.
  async getFailed(userId) {
    try {
      const failed = (await pendingStore.getItem("failed")) || [];
      return userId ? failed.filter(op => !op.ownerId || op.ownerId === userId) : failed;
    } catch {
      return [];
    }
  },
  async retryFailed(id) {
    const failed = (await pendingStore.getItem("failed")) || [];
    const op = failed.find(f => f.id === id);
    if (!op) return;
    const { rejectedReason, rejectedAt, ...clean } = op;
    void rejectedReason; void rejectedAt;
    const queue = (await pendingStore.getItem("queue")) || [];
    if (!queue.some(q => q.id === id)) queue.push(clean);
    await pendingStore.setItem("queue", queue);
    await pendingStore.setItem("failed", failed.filter(f => f.id !== id));
  },
  async discardFailed(id) {
    const failed = (await pendingStore.getItem("failed")) || [];
    await pendingStore.setItem("failed", failed.filter(f => f.id !== id));
    notifySyncProblems();
  },
  async clearQueue() {
    try {
      await pendingStore.removeItem("queue");
    } catch {}
  },
  async clearAll() {
    try {
      await offlineStore.clear();
      await pendingStore.clear();
      console.log("Offline cache cleared successfully.");
    } catch (e) {
      console.error("Error clearing offline cache:", e);
    }
  },
};

// A refusal from the server: retrying the same request won't change it.
// Not: sign-in (401), plan/permission (403, fixed by renewing), timeouts and
// rate limits, or no answer at all; those stay queued and are retried.
const isServerRejection = (err) => {
  const status = err?.response?.status;
  return status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status);
};

const notifySyncProblems = () => window.dispatchEvent(new Event("duka:sync-problems"));

// Sync pending operations when online. Single-flight: the online event,
// logout and other callers share one running sync, so the same queued sale is
// never sent by two syncs at once.
let syncInFlight = null;
export const syncPendingOperations = () => {
  if (!syncInFlight) {
    syncInFlight = runSync().finally(() => {
      syncInFlight = null;
    });
  }
  return syncInFlight;
};

const runSync = async () => {
  const me = currentUserId();
  if (!me || !localStorage.getItem("duka_token")) return;

  const fullQueue = await offlineData.getPendingQueue();
  // Never send another account's offline sales with this account's token
  const queue = fullQueue.filter(op => !op.ownerId || op.ownerId === me);
  const otherAccounts = fullQueue.filter(op => op.ownerId && op.ownerId !== me);
  if (!queue.length) return;

  // Group operations by type
  const salesOps = queue.filter(op => op.url === '/sales' && op.method === 'post');
  const rateOps = queue.filter(op => op.url === '/currency/rate' && op.method === 'post');
  const otherOps = queue.filter(op => !(op.url === '/sales' && op.method === 'post') && !(op.url === '/currency/rate' && op.method === 'post'));

  let synced = 0;
  const remaining = [...otherAccounts];
  const rejected = [];
  const reject = (op, reason) =>
    rejected.push({ ...op, rejectedReason: String(reason || 'Refused by the server'), rejectedAt: new Date().toISOString() });

  // Batch sync exchange rate operations
  if (rateOps.length > 0) {
    try {
      const ratePayloads = rateOps.map(op => ({
        ...op.data,
        offlineSyncId: op.id,
        timestamp: op.timestamp,
      }));
      const res = await api.post('/currency/batch-sync-rates', { rates: ratePayloads });
      if (res.data.synced > 0) {
        // Prices moved with the rate: have open screens reload them
        window.dispatchEvent(new Event('duka:prices-updated'));
        synced += res.data.synced;
        toast.success(`Synced ${res.data.synced} offline exchange rate(s)`);
      }
      if (res.data.conflicts && res.data.conflicts.length > 0) {
        toast.error(`Warning: ${res.data.conflicts.length} exchange rate conflict(s) detected during offline sync. Please review Rate History.`);
      }
    } catch (err) {
      console.error('Rate sync error:', err);
      rateOps.forEach(op => remaining.push(op));
    }
  }

  // Batch sync sales operations
  if (salesOps.length > 0) {
    try {
      const salesData = salesOps.map(op => ({
        ...op.data,
        offlineSyncId: op.data?.offlineSyncId || op.id || generateUUID(),
        // Sales queued before soldAt existed: the queue time is when they were made
        soldAt: op.data?.soldAt || op.timestamp,
      }));
      const response = await api.post('/sales/batch-sync', { sales: salesData });
      
      if (response.data.success > 0) {
        synced += response.data.success;
        toast.success(`Synced ${response.data.success} offline sale(s)`);
      }
      
      if (response.data.errors.length > 0) {
        // Refused sales (matched by their offlineSyncId, which the server
        // echoes back) go to the "needs attention" list with the reason.
        const reasons = new Map(response.data.errors.map(e => [e.sale?.offlineSyncId, e.error]));
        salesData.forEach((payload, i) => {
          if (reasons.has(payload.offlineSyncId)) {
            reject({ ...salesOps[i], id: payload.offlineSyncId }, reasons.get(payload.offlineSyncId));
          }
        });
      }
    } catch (err) {
      console.error('Batch sync error:', err);
      // Keep everything queued and retry later. Batch sync is idempotent via
      // offlineSyncId; re-sending one by one through POST /sales is not, and
      // could record the same sale twice if the batch partly succeeded.
      salesOps.forEach(op => remaining.push(op));
    }
  }

  // Sync other operations individually
  for (const op of otherOps) {
    try {
      const data = op.url === '/sales/checkout'
        ? { ...op.data, soldAt: op.data?.soldAt || op.timestamp, offlineSyncId: op.data?.offlineSyncId || op.id }
        : op.data;
      await api[op.method](op.url, data);
      synced++;
    } catch (err) {
      if (isServerRejection(err)) reject(op, err.response?.data?.message);
      else remaining.push(op);
    }
  }

  if (rejected.length) {
    const failed = (await pendingStore.getItem("failed")) || [];
    const ids = new Set(rejected.map(op => op.id));
    await pendingStore.setItem("failed", [...failed.filter(f => !ids.has(f.id)), ...rejected]);
    toast.error(`${rejected.length} offline sale(s) could not be recorded. Open "Not synced" at the top to review them.`, { duration: 7000 });
    notifySyncProblems();
  }

  // Keep anything queued while this sync was running
  const latest = await offlineData.getPendingQueue();
  const seen = new Set(fullQueue.map(op => op.id));
  const final = [...remaining, ...latest.filter(op => !seen.has(op.id))];

  if (final.length === 0) {
    await offlineData.clearQueue();
  } else {
    await pendingStore.setItem("queue", final);
  }
};
