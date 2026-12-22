import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import api, { offlineData } from './api';
import { getSocketUrl } from './socketUrl';

// Fired in this window whenever the shop's prices or exchange rate changed,
// here or on another device. Screens showing prices reload on it.
const PRICES_EVENT = 'duka:prices-updated';
const DISPLAY_RATE_KEY = 'display_exchange_rate';

export const announcePricesUpdated = () => window.dispatchEvent(new Event(PRICES_EVENT));

// Run `callback` when prices change. The latest callback is always used.
export function useOnPricesUpdated(callback) {
  const ref = useRef(callback);
  useEffect(() => { ref.current = callback; });
  useEffect(() => {
    const handler = () => ref.current();
    window.addEventListener(PRICES_EVENT, handler);
    return () => window.removeEventListener(PRICES_EVENT, handler);
  }, []);
}

// Listen for price changes made on other tabs and devices. Returns a stop function.
export function startLivePrices() {
  const token = localStorage.getItem('duka_token');
  if (!token) return () => {};
  const socket = io(getSocketUrl(), { auth: { token, type: 'prices' } });
  let connectedBefore = false;
  socket.on('connect', () => {
    // A change may have been missed while disconnected
    if (connectedBefore) announcePricesUpdated();
    connectedBefore = true;
  });
  socket.on('prices:updated', announcePricesUpdated);
  return () => socket.disconnect();
}

// The shop's saved rate, for showing local prices in the foreign currency.
// Null when no rate is set or the plan has no currency features. A rate typed
// offline is not used until it syncs, because prices only move then.
export function useExchangeRate() {
  const [info, setInfo] = useState(null);

  const load = async () => {
    try {
      const { data } = await api.get('/currency/rate/current');
      const next = Number(data?.rate) > 0 && data.baseCurrency !== data.targetCurrency
        ? { rate: Number(data.rate), foreign: data.baseCurrency, local: data.targetCurrency }
        : null;
      setInfo(next);
      await offlineData.set(DISPLAY_RATE_KEY, next);
    } catch (err) {
      setInfo(err.response ? null : await offlineData.get(DISPLAY_RATE_KEY));
    }
  };

  useEffect(() => { load(); }, []);
  useOnPricesUpdated(load);
  return info;
}
