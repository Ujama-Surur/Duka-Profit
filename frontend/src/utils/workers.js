import { useEffect, useState } from 'react';
import api, { offlineData } from './api';

// The worker selling on this device. Workers share the shop's login and
// identify themselves with a PIN; each sale carries the chosen worker's id.

const CURRENT = 'duka_worker';
const ATTEMPTS = 'duka_worker_attempts';
const ROSTER = 'workers_roster';
const ACTIVE = 'duka_worker_active'; // when the device was last used

// Same limits as the server (backend/services/workerService.js)
const MAX_ATTEMPTS = 5;
const LOCK_MS = 5 * 60 * 1000;

// Worker mode locks the screen after this long without use
const IDLE_MS = 5 * 60 * 1000;

const readJson = (key) => {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null');
  } catch {
    return null;
  }
};

const shopId = () => {
  const user = readJson('duka_user');
  return user?._id || user?.id || null;
};

const announce = () => window.dispatchEvent(new Event('duka:worker-changed'));
// Changed in another tab of this device
window.addEventListener('storage', (e) => e.key === CURRENT && announce());

// Only for the shop the worker was chosen in
export const getCurrentWorker = () => {
  const saved = readJson(CURRENT);
  return saved && saved.shop === shopId() ? saved : null;
};

export const setCurrentWorker = (worker) => {
  if (worker) {
    localStorage.setItem(ACTIVE, String(Date.now()));
    localStorage.setItem(CURRENT, JSON.stringify({ _id: worker._id, name: worker.name, shop: shopId() }));
  } else {
    localStorage.removeItem(CURRENT);
  }
  announce();
};

export function useCurrentWorker() {
  const [worker, setWorker] = useState(getCurrentWorker);
  useEffect(() => {
    const onChange = () => setWorker(getCurrentWorker());
    onChange();
    window.addEventListener('duka:worker-changed', onChange);
    return () => window.removeEventListener('duka:worker-changed', onChange);
  }, []);
  return worker;
}

// Worker mode: nobody is selling any more once the device is left alone. The
// time is saved, so closing and reopening the app doesn't skip the lock.
// Returns a stop function.
export const lockWhenIdle = () => {
  const check = () => {
    const idle = Date.now() - Number(localStorage.getItem(ACTIVE) || 0);
    if (idle > IDLE_MS && getCurrentWorker()) setCurrentWorker(null);
  };
  let saved = 0;
  const used = () => {
    if (Date.now() - saved < 5000) return;
    check(); // a phone waking up: lock first, this touch must not keep it open
    saved = Date.now();
    localStorage.setItem(ACTIVE, String(saved));
  };
  check();
  const timer = setInterval(check, 10 * 1000);
  const events = ['pointerdown', 'keydown'];
  events.forEach((name) => window.addEventListener(name, used, true));
  document.addEventListener('visibilitychange', check);
  return () => {
    clearInterval(timer);
    events.forEach((name) => window.removeEventListener(name, used, true));
    document.removeEventListener('visibilitychange', check);
  };
};

// Added to the data of every sale
export const saleWorker = () => {
  const worker = getCurrentWorker();
  return worker ? { workerId: worker._id, workerName: worker.name } : {};
};

export const cachedRoster = async () => {
  const saved = await offlineData.get(ROSTER);
  return saved?.shop === shopId() ? saved.workers : [];
};

// Loads the active workers and keeps them for offline PIN checks. Someone
// switched off or renamed by the owner is updated on this device too.
export const refreshRoster = async () => {
  const shop = shopId();
  let workers;
  try {
    ({ data: workers } = await api.get('/workers/roster'));
  } catch (err) {
    if (err.response?.status !== 403) return cachedRoster(); // no internet
    workers = []; // the plan no longer includes workers
  }
  if (shop !== shopId()) return []; // signed out while loading
  await offlineData.set(ROSTER, { shop, workers });

  const current = getCurrentWorker();
  if (current) {
    const match = workers.find((w) => w._id === current._id);
    if (!match) setCurrentWorker(null);
    else if (match.name !== current.name) setCurrentWorker(match);
  }
  return workers;
};

const bytes = (base64) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

const checkOnDevice = async (workerId, pin) => {
  const worker = (await cachedRoster()).find((w) => w._id === workerId);
  // Browsers only offer crypto.subtle on https and localhost
  if (!worker?.pin || !globalThis.crypto?.subtle) return { status: 'needs_internet' };

  const all = readJson(ATTEMPTS) || {};
  const now = Date.now();
  let mine = all[workerId] || { count: 0, until: 0 };
  if (mine.until > now) return { status: 'locked', minutes: Math.ceil((mine.until - now) / 60000) };
  if (mine.until) mine = { count: 0, until: 0 };

  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const expected = bytes(worker.pin.hash);
  const actual = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: bytes(worker.pin.salt), iterations: worker.pin.iterations },
    key,
    expected.length * 8,
  ));
  const ok = actual.every((b, i) => b === expected[i]);

  if (ok) {
    delete all[workerId];
  } else {
    const count = mine.count + 1;
    all[workerId] = { count, until: count >= MAX_ATTEMPTS ? now + LOCK_MS : 0 };
  }
  localStorage.setItem(ATTEMPTS, JSON.stringify(all));

  if (ok) return { status: 'ok' };
  return all[workerId].until
    ? { status: 'locked', minutes: LOCK_MS / 60000 }
    : { status: 'wrong', attemptsLeft: MAX_ATTEMPTS - all[workerId].count };
};

// Checks with the server, or on this device when the server can't be reached
export const checkPin = async (workerId, pin) => {
  if (navigator.onLine) {
    try {
      await api.post(`/workers/${workerId}/verify`, { pin });
      return { status: 'ok' };
    } catch (err) {
      const reply = err.response;
      if (reply) {
        const { code, minutes, attemptsLeft } = reply.data || {};
        if (code === 'PIN_LOCKED') return { status: 'locked', minutes };
        if (code === 'WRONG_PIN') return { status: 'wrong', attemptsLeft };
        if (code === 'WORKER_NOT_FOUND') return { status: 'not_found' };
        if (reply.status < 500) return { status: 'error' };
        // A gateway error means the server itself can't be reached
      }
    }
  }
  return checkOnDevice(workerId, pin);
};
