import { createContext, useContext, useState, useEffect, useCallback } from 'react';
import api from '../utils/api';
import { offlineData, syncPendingOperations } from '../utils/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);

  // Synchronize authoritative user data, subscription, and entitlements from backend
  const refreshUser = useCallback(async () => {
    const token = localStorage.getItem('duka_token');
    if (!token) return null;

    try {
      const { data } = await api.get('/auth/me');
      if (data) {
        localStorage.setItem('duka_user', JSON.stringify(data));
        setUser(data);
        return data;
      }
    } catch (err) {
      console.warn('Failed to refresh user profile from server:', err?.response?.data?.message || err.message);
    }
    return null;
  }, []);

  useEffect(() => {
    const initAuth = async () => {
      const savedUser = localStorage.getItem('duka_user');
      const token = localStorage.getItem('duka_token');

      if (savedUser && token) {
        try {
          setUser(JSON.parse(savedUser));
        } catch {
          // ignore json parse error
        }
      }

      if (token) {
        await refreshUser();
      }

      setLoading(false);
    };

    initAuth();
  }, [refreshUser]);

  // Upload offline sales whenever someone is signed in: at app start, right
  // after sign-in, and every 2 minutes while online. Waiting only for the
  // browser's "online" event left sales stuck on the device after a restart.
  // syncPendingOperations is single-flight, so overlapping calls are safe.
  const userId = user?._id || user?.id || null;
  useEffect(() => {
    if (!userId) return undefined;
    const trySync = () => {
      if (navigator.onLine) syncPendingOperations().catch(() => {});
    };
    trySync();
    const timer = setInterval(trySync, 2 * 60 * 1000);

    // Amounts are labelled with the shop's selling currency. It used to be
    // restored only when the Settings page opened, so after signing in again
    // every amount showed RWF.
    api.get('/currency/settings')
      .then(({ data }) => {
        if (data?.sellingCurrency) localStorage.setItem('duka_selling_currency', data.sellingCurrency);
      })
      .catch(() => {});
    return () => clearInterval(timer);
  }, [userId]);

  // The API layer signals an expired/invalid token; drop the in-memory user
  // so route guards send the user to /login instead of looping.
  useEffect(() => {
    const onUnauthorized = () => setUser(null);
    window.addEventListener('duka:unauthorized', onUnauthorized);
    return () => window.removeEventListener('duka:unauthorized', onUnauthorized);
  }, []);

  const login = useCallback(async (email, password) => {
    const { data } = await api.post('/auth/login', { email, password });
    localStorage.setItem('duka_token', data.token);
    localStorage.setItem('duka_user', JSON.stringify(data.user));
    setUser(data.user);
    // Fetch latest subscription & entitlements
    try {
      const meRes = await api.get('/auth/me');
      if (meRes.data) {
        localStorage.setItem('duka_user', JSON.stringify(meRes.data));
        setUser(meRes.data);
      }
    } catch {}
    return data;
  }, []);

  const register = useCallback(async (name, email, password, licenseKey) => {
    const { data } = await api.post('/auth/register', { name, email, password, licenseKey });
    localStorage.setItem('duka_token', data.token);
    localStorage.setItem('duka_user', JSON.stringify(data.user));
    setUser(data.user);
    return data;
  }, []);

  // Returns { loggedOut, pending }. With sales still waiting to sync it does
  // not log out unless called with { force: true }; the caller asks the user.
  // Unsynced sales are never deleted: they stay queued under this account and
  // upload the next time it signs in on this device.
  const logout = useCallback(async ({ force = false } = {}) => {
    let userId = null;
    try {
      const stored = JSON.parse(localStorage.getItem('duka_user') || 'null');
      userId = stored?._id || stored?.id || null;
    } catch { /* ignore */ }

    if (userId && navigator.onLine) {
      try { await syncPendingOperations(); } catch { /* keep queue */ }
    }
    const pending = userId ? await offlineData.countPendingFor(userId) : 0;
    if (pending > 0 && !force) return { loggedOut: false, pending };

    localStorage.removeItem('duka_token');
    localStorage.removeItem('duka_user');
    // Don't leak the previous user's currency to the next user on this device
    localStorage.removeItem('duka_selling_currency');
    localStorage.removeItem('duka_worker');
    await offlineData.clearCache();
    setUser(null);
    return { loggedOut: true, pending };
  }, []);

  // Worker mode: the device swaps the owner's sign-in for a limited one that
  // the server only lets sell. Everything saved on the device (costs, reports)
  // is wiped and the app restarts, so nothing of the owner's stays in memory.
  const restartAs = useCallback(async ({ token, user: account }, page) => {
    localStorage.setItem('duka_token', token);
    localStorage.setItem('duka_user', JSON.stringify(account));
    localStorage.removeItem('duka_worker');
    await offlineData.clearCache();
    window.location.hash = page;
    window.location.reload();
  }, []);

  const enterWorkerMode = useCallback(async () => {
    try { await syncPendingOperations(); } catch { /* keep queue */ }
    const { data } = await api.post('/auth/worker-mode');
    await restartAs(data, '#/checkout');
  }, [restartAs]);

  const exitWorkerMode = useCallback(async (password) => {
    const { data } = await api.post('/auth/worker-mode/exit', { password });
    await restartAs(data, '#/workers');
  }, [restartAs]);

  // Locked or unlocked in another tab: this one must follow
  const workerMode = Boolean(user?.workerMode);
  useEffect(() => {
    if (!user) return undefined;
    const onStorage = (e) => {
      if (e.key !== 'duka_user' || !e.newValue) return;
      try {
        if (Boolean(JSON.parse(e.newValue).workerMode) !== workerMode) window.location.reload();
      } catch { /* ignore */ }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [user, workerMode]);

  const updateUser = useCallback((updates) => {
    setUser((prev) => {
      const updated = { ...prev, ...updates };
      localStorage.setItem('duka_user', JSON.stringify(updated));
      return updated;
    });
  }, []);

  // Helper: check if authenticated user possesses a given entitlement
  const hasEntitlement = useCallback(
    (featureName) => {
      if (!user) return false;
      if (user.role === 'admin') return true;
      if (user.licenseStatus === 'active') return true; // legacy compatibility
      if (user.subscription?.entitlements) {
        return user.subscription.entitlements.includes(featureName);
      }
      if (user.entitlements) {
        return user.entitlements.includes(featureName);
      }
      return false;
    },
    [user]
  );

  // "Active subscription" means a PAID plan. The free plan is also reported as
  // isEntitled/ACTIVE by the API, so key off the premium CHECKOUT entitlement
  // (the same check the backend enforces) rather than the status.
  const paidEntitlements = user?.subscription?.entitlements || user?.entitlements || [];
  const isSubscriptionActive = Boolean(
    user?.role === 'admin' ||
      user?.licenseStatus === 'active' ||
      (user?.subscription?.isEntitled !== false && paidEntitlements.includes('CHECKOUT'))
  );

  return (
    <AuthContext.Provider
      value={{
        user,
        login,
        register,
        logout,
        updateUser,
        refreshUser,
        hasEntitlement,
        isSubscriptionActive,
        workerMode,
        enterWorkerMode,
        exitWorkerMode,
        loading,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
