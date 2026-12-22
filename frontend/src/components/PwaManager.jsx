import { useEffect, useState } from 'react';
import { useRegisterSW } from 'virtual:pwa-register/react';
import toast from 'react-hot-toast';
import { Download, RefreshCw, Share, X } from 'lucide-react';
import { useInstallPrompt, pwaSupported } from '../utils/pwaInstall';
import styles from './PwaManager.module.css';

const INSTALL_DISMISSED_KEY = 'duka_install_dismissed_at';
const DISMISS_DAYS = 14;
const UPDATE_CHECK_MS = 60 * 60 * 1000; // look for a new version hourly

const recentlyDismissed = () => {
  const at = Number(localStorage.getItem(INSTALL_DISMISSED_KEY) || 0);
  return Date.now() - at < DISMISS_DAYS * 24 * 60 * 60 * 1000;
};

function ServiceWorkerUpdates() {
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    offlineReady: [offlineReady, setOfflineReady],
    updateServiceWorker,
  } = useRegisterSW({
    onRegisteredSW(_url, registration) {
      if (!registration) return;
      setInterval(() => {
        if (navigator.onLine) registration.update().catch(() => {});
      }, UPDATE_CHECK_MS);
    },
  });

  useEffect(() => {
    if (offlineReady) {
      toast.success('Duka Profit is ready to work offline.', { id: 'pwa-offline-ready' });
      setOfflineReady(false);
    }
  }, [offlineReady, setOfflineReady]);

  if (!needRefresh) return null;

  // The new version waits for the user, so a sale in progress is never interrupted
  return (
    <div className={styles.card} role="status" aria-live="polite">
      <div className={styles.icon} aria-hidden="true"><RefreshCw size={18} /></div>
      <div className={styles.body}>
        <strong>New version available</strong>
        <span>Update when you're between sales. It takes a second.</span>
      </div>
      <div className={styles.actions}>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => updateServiceWorker(true)}>
          Update
        </button>
        <button type="button" className={styles.close} onClick={() => setNeedRefresh(false)} aria-label="Remind me later">
          <X size={16} />
        </button>
      </div>
    </div>
  );
}

function InstallBanner() {
  const { canInstall, showIosHint, install } = useInstallPrompt();
  const [hidden, setHidden] = useState(recentlyDismissed);

  if (hidden || (!canInstall && !showIosHint)) return null;

  const dismiss = () => {
    localStorage.setItem(INSTALL_DISMISSED_KEY, String(Date.now()));
    setHidden(true);
  };

  return (
    <div className={styles.card} role="dialog" aria-label="Install Duka Profit">
      <img src="./pwa-192x192.png" alt="" className={styles.appIcon} width="40" height="40" />
      <div className={styles.body}>
        <strong>Install Duka Profit</strong>
        {canInstall ? (
          <span>Open it from your home screen or desktop, full screen, even without internet.</span>
        ) : (
          <span>
            Tap <Share size={13} aria-label="Share" className={styles.inlineIcon} /> then <b>Add to Home Screen</b>.
          </span>
        )}
      </div>
      <div className={styles.actions}>
        {canInstall && (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={async () => {
              const outcome = await install();
              if (outcome !== 'accepted') dismiss();
            }}
          >
            <Download size={14} /> Install
          </button>
        )}
        <button type="button" className={styles.close} onClick={dismiss} aria-label="Not now">
          <X size={16} />
        </button>
      </div>
    </div>
  );
}

export default function PwaManager() {
  if (!pwaSupported()) return null;
  return (
    <div className={styles.stack}>
      <ServiceWorkerUpdates />
      <InstallBanner />
    </div>
  );
}
