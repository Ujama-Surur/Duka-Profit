import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Lock, UserRound, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { setCurrentWorker, useCurrentWorker } from '../utils/workers';
import WorkerPicker, { useRoster } from './WorkerPicker';

// Top bar button showing who is selling; opens the list to switch worker.
// Hidden until the shop has added a worker. On a device in worker mode it
// locks the screen instead, and the lock screen asks who is next.
export default function WorkerSwitcher() {
  const { t } = useTranslation();
  const { workerMode } = useAuth();
  const { workers, reload } = useRoster();
  const current = useCurrentWorker();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, close]);

  if (!workers.length && !current) return null;

  const label = workerMode ? t('workerLock') : t('workerSwitch');

  return (
    <>
      <button
        type="button"
        className={`btn btn-sm ${current ? 'btn-outline' : 'btn-secondary'}`}
        onClick={() => (workerMode ? setCurrentWorker(null) : setOpen(true))}
        title={label}
        aria-label={`${label}: ${current?.name || t('workerNone')}`}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0 }}
      >
        {workerMode
          ? <Lock size={15} aria-hidden="true" style={{ flexShrink: 0 }} />
          : <UserRound size={15} aria-hidden="true" style={{ flexShrink: 0 }} />}
        <span style={{ maxWidth: 90, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {current?.name || t('workerChoose')}
        </span>
      </button>

      {/* In <body>: the header's blur would position it against the header */}
      {open && createPortal(
        <div className="modal-overlay" onClick={close}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="worker-switch-title" style={{ maxWidth: 420, position: 'relative' }} onClick={(e) => e.stopPropagation()}>
            <button type="button" className="btn btn-ghost btn-icon" onClick={close} aria-label={t('cancel')} style={{ position: 'absolute', top: 16, right: 16 }}>
              <X size={18} />
            </button>
            <WorkerPicker workers={workers} reload={reload} onDone={close} titleId="worker-switch-title" />
            {current && (
              <button type="button" className="btn btn-ghost btn-full" style={{ marginTop: 8 }} onClick={() => { setCurrentWorker(null); close(); }}>
                {t('workerStop', { name: current.name })}
              </button>
            )}
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
