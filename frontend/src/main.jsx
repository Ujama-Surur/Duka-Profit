import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App.jsx';
// Capture the install prompt as early as possible (it can fire before React mounts)
import './utils/pwaInstall';
import '@fontsource-variable/inter';
import '@fontsource-variable/plus-jakarta-sans';

// Development only: surface uncaught errors on screen to debug white screens.
// Built with textContent (never innerHTML, so error text can't inject markup)
// and dismissible. In production errors go to the console only: a permanent
// red box over the till for a harmless network error helped nobody.
const showError = (title, err) => {
  let box = document.getElementById('error-container');
  if (!box) {
    box = document.createElement('div');
    box.id = 'error-container';
    box.setAttribute('role', 'alert');
    box.style.cssText =
      'padding:20px;background:#FEF2F2;color:#991B1B;font-family:sans-serif;border:2px solid #FECACA;' +
      'border-radius:8px;margin:20px;position:relative;z-index:9999;';
    document.body.prepend(box);
  }
  box.replaceChildren();
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Dismiss';
  close.style.cssText = 'position:absolute;top:12px;right:12px;';
  close.onclick = () => box.remove();
  const heading = document.createElement('h2');
  heading.style.marginTop = '0';
  heading.textContent = title;
  const details = document.createElement('pre');
  details.style.cssText = 'white-space:pre-wrap;font-size:14px;';
  details.textContent = String(err?.stack || err?.message || err);
  box.append(close, heading, details);
};

window.addEventListener('error', (event) => {
  console.error('Uncaught error:', event.error);
  if (import.meta.env.DEV) showError('Critical Runtime Error', event.error);
});

window.addEventListener('unhandledrejection', (event) => {
  console.error('Unhandled rejection:', event.reason);
  if (import.meta.env.DEV) showError('Unhandled Promise Rejection', event.reason);
});

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

// Service worker: registered by <PwaManager /> in production builds only.
// In development, remove any worker left over from an older build: a cached
// worker serving stale Vite files can load React twice and crash the app.
if (import.meta.env.DEV && 'serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((regs) => {
    if (!regs.length) return;
    Promise.all(regs.map((r) => r.unregister()))
      .then(() => (window.caches ? caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))) : null))
      .then(() => window.location.reload());
  });
}
