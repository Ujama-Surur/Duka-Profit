import { useEffect, useState, useCallback } from 'react';

// Chrome/Edge/Android fire `beforeinstallprompt` once, often before React has
// mounted, so it is captured at module load (imported from main.jsx) and kept.
let deferredPrompt = null;
const listeners = new Set();
const notify = () => listeners.forEach((fn) => fn());

export const isStandalone = () =>
  typeof window !== 'undefined' &&
  (window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true);

export const isElectron = () => typeof window !== 'undefined' && Boolean(window.electronAPI);

// The PWA only applies to the web build served over http(s), not the desktop app
export const pwaSupported = () =>
  typeof window !== 'undefined' &&
  window.location.protocol.startsWith('http') &&
  'serviceWorker' in navigator &&
  !isElectron();

// iPhone/iPad Safari has no install prompt: users add it from the Share menu
export const isIosSafari = () => {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return ios && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua);
};

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // show our own button instead of the mini-infobar
    deferredPrompt = e;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    notify();
  });
}

export function useInstallPrompt() {
  const [, force] = useState(0);
  useEffect(() => {
    const fn = () => force((n) => n + 1);
    listeners.add(fn);
    return () => listeners.delete(fn);
  }, []);

  const install = useCallback(async () => {
    if (!deferredPrompt) return 'unavailable';
    const prompt = deferredPrompt;
    deferredPrompt = null;
    prompt.prompt();
    const { outcome } = await prompt.userChoice;
    notify();
    return outcome; // 'accepted' | 'dismissed'
  }, []);

  return {
    canInstall: Boolean(deferredPrompt) && !isStandalone(),
    showIosHint: pwaSupported() && isIosSafari() && !isStandalone(),
    install,
  };
}
