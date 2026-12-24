import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { lockWhenIdle } from '../utils/workers';
import WorkerPicker, { useRoster } from './WorkerPicker';

// Covers the app on a device in worker mode until a worker enters their PIN,
// or the owner unlocks the device with the account password. The page under
// it stays as it was, so a cart is not lost when the screen locks.
function LockScreen() {
  const { t } = useTranslation();
  const { user, exitWorkerMode } = useAuth();
  const { workers, reload } = useRoster();
  const [owner, setOwner] = useState(false);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const unlock = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await exitWorkerMode(password); // reloads the app
    } catch (err) {
      setPassword('');
      setBusy(false);
      const { status, data } = err.response || {};
      if (!status) setError(t('ownerUnlockOffline'));
      else setError(data?.code === 'WRONG_PASSWORD' ? t('ownerWrongPassword') : data?.message || t('workerPinError'));
    }
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('workerLocked')}
      style={{ position: 'fixed', inset: 0, zIndex: 5000, background: 'var(--bg)', overflowY: 'auto', display: 'grid', placeItems: 'center', padding: 16 }}
    >
      <div className="card" style={{ width: '100%', maxWidth: 420, padding: 24 }}>
        <div style={{ textAlign: 'center', marginBottom: 20, color: 'var(--text-muted)' }}>
          <Lock size={28} aria-hidden="true" style={{ color: 'var(--green-primary)' }} />
          <p style={{ fontWeight: 700, color: 'var(--text)', marginTop: 6 }}>{user?.storeName || user?.name}</p>
        </div>

        {owner ? (
          <form onSubmit={unlock} style={{ display: 'grid', gap: 14 }}>
            <h2 style={{ fontSize: 18, fontWeight: 800 }}>{t('ownerUnlock')}</h2>
            <div className="form-group">
              <label className="form-label" htmlFor="owner-password">{t('ownerPassword')}</label>
              <input
                id="owner-password"
                className="form-input"
                type="password"
                autoComplete="off"
                autoFocus
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-describedby="owner-password-message"
              />
              <span id="owner-password-message" role="alert" className="form-error" style={{ minHeight: 20 }}>{error}</span>
              <span className="form-hint">{t('ownerForgot')}</span>
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              <button type="button" className="btn btn-outline btn-full" onClick={() => { setOwner(false); setPassword(''); setError(''); }}>{t('back')}</button>
              <button type="submit" className="btn btn-primary btn-full" disabled={busy}>{busy ? t('loading') : t('ownerUnlockButton')}</button>
            </div>
          </form>
        ) : (
          <>
            <WorkerPicker workers={workers} reload={reload} />
            <button type="button" className="btn btn-ghost btn-full" style={{ marginTop: 16 }} onClick={() => setOwner(true)}>
              {t('ownerUnlock')}
            </button>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}

export default function WorkerLock({ locked }) {
  useEffect(() => lockWhenIdle(), []);
  return locked ? <LockScreen /> : null;
}
