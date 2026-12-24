import { useEffect, useState } from 'react';
import api, { newSaleKey, offlineData } from './api';
import { readJson, shopId } from './shopId';

// The open shift of each worker on this device: { key, openedAt, openingCash,
// synced }. Sales carry the key. `synced: false` means it was started offline
// and the server doesn't know it yet.

const storeKey = () => `duka_shifts_${shopId()}`;
const readAll = () => readJson(storeKey()) || {};

const save = (workerId, shift) => {
  const all = readAll();
  if (shift) all[workerId] = shift;
  else delete all[workerId];
  localStorage.setItem(storeKey(), JSON.stringify(all));
  window.dispatchEvent(new Event('duka:shift-changed'));
};

export const openShift = (workerId) => readAll()[workerId] || null;

const fromServer = (s) => ({ key: s.key, openedAt: s.openedAt, openingCash: s.openingCash, synced: true });

// No answer, or a proxy saying the server is down
const unreachable = (err) => !err.response || [502, 503, 504].includes(err.response.status);

// Returns 'started', or 'already' when the worker has a shift open elsewhere
export const startShift = async (workerId, openingCash) => {
  const shift = { key: newSaleKey(), openedAt: new Date().toISOString(), openingCash, synced: false };
  try {
    const { data } = await api.put(`/shifts/${shift.key}`, { workerId, openingCash });
    save(workerId, fromServer(data));
  } catch (err) {
    const { status, data } = err.response || {};
    if (status === 409 && data?.shift) {
      save(workerId, fromServer(data.shift));
      return 'already';
    }
    if (!unreachable(err)) throw err;
    save(workerId, shift);
  }
  return 'started';
};

// Returns true when someone else (the owner) had already ended it
export const endShift = async (workerId, closingCash, note) => {
  const shift = openShift(workerId);
  const url = `/shifts/${shift.key}`;
  const data = { workerId, openedAt: shift.openedAt, openingCash: shift.openingCash, closingCash, note: note || undefined };
  let already = false;
  try {
    already = Boolean((await api.put(url, data)).data.alreadyEnded);
  } catch (err) {
    if (!unreachable(err)) throw err;
    await offlineData.queueOperation({ method: 'put', url, data: { ...data, closedAt: new Date().toISOString() } });
  }
  save(workerId, null);
  return already;
};

// Brings this device and the server in line. Returns the names of other
// workers with an open shift.
const syncShift = async (workerId) => {
  const shop = shopId();
  const mine = openShift(workerId);
  if (mine && !mine.synced) {
    try {
      const { data } = await api.put(`/shifts/${mine.key}`, { workerId, openedAt: mine.openedAt, openingCash: mine.openingCash });
      if (openShift(workerId)?.key === mine.key) save(workerId, data.isOpen ? fromServer(data) : null);
    } catch { /* still offline; it is sent again, at the latest when it ends */ }
  }
  const { data } = await api.get(`/shifts/current/${workerId}`);
  if (shop !== shopId()) return [];

  const waiting = [...await offlineData.getPendingQueue(), ...await offlineData.getFailed()];
  const endedHere = data.shift && waiting.some((op) => op.url === `/shifts/${data.shift.key}`);
  const now = openShift(workerId);
  // Unchanged since we asked, and known to the server: the server decides
  if (now?.key === mine?.key && (!now || now.synced)) {
    const next = data.shift && !endedHere ? fromServer(data.shift) : null;
    if (next?.key !== now?.key) save(workerId, next);
  }
  return data.othersOpen;
};

export function useShift(workerId) {
  const [shift, setShift] = useState(() => (workerId ? openShift(workerId) : null));
  const [othersOpen, setOthersOpen] = useState([]);

  useEffect(() => {
    const read = () => setShift(workerId ? openShift(workerId) : null);
    read();
    setOthersOpen([]);
    if (!workerId) return undefined;
    let stopped = false;
    const sync = () => syncShift(workerId).then((names) => !stopped && setOthersOpen(names)).catch(() => {});
    sync();
    const timer = setInterval(sync, 5 * 60 * 1000);
    window.addEventListener('duka:shift-changed', read);
    window.addEventListener('storage', read);
    window.addEventListener('online', sync);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('duka:shift-changed', read);
      window.removeEventListener('storage', read);
      window.removeEventListener('online', sync);
    };
  }, [workerId]);

  return { shift, othersOpen };
}
