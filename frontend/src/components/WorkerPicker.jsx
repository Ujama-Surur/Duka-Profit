import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { ArrowLeft, ChevronRight } from 'lucide-react';
import { cachedRoster, checkPin, refreshRoster, setCurrentWorker, useCurrentWorker } from '../utils/workers';

// The shop's active workers, kept up to date
export function useRoster() {
  const [workers, setWorkers] = useState([]);
  const load = useCallback(async () => setWorkers(await refreshRoster()), []);

  useEffect(() => {
    cachedRoster().then((saved) => saved.length && setWorkers(saved)).finally(load);
    window.addEventListener('duka:workers-updated', load);
    window.addEventListener('online', load);
    const timer = setInterval(load, 10 * 60 * 1000);
    return () => {
      window.removeEventListener('duka:workers-updated', load);
      window.removeEventListener('online', load);
      clearInterval(timer);
    };
  }, [load]);

  return { workers, reload: load };
}

// Choose a worker and enter their PIN. `onDone` runs once they are selling.
export default function WorkerPicker({ workers, reload, onDone, titleId }) {
  const { t } = useTranslation();
  const current = useCurrentWorker();
  const [chosen, setChosen] = useState(null);
  const [pin, setPin] = useState('');
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const pinRef = useRef(null);

  const choose = (worker) => {
    setChosen(worker);
    setPin('');
    setError('');
  };

  useEffect(() => {
    if (chosen && !checking) pinRef.current?.focus();
  }, [chosen, checking]);

  const submit = async (value) => {
    if (checking || value.length !== 6) return;
    setChecking(true);
    setError('');
    const result = await checkPin(chosen._id, value).catch(() => ({ status: 'error' }));
    setChecking(false);
    if (result.status === 'ok') {
      setCurrentWorker(chosen);
      toast.success(t('workerNowSelling', { name: chosen.name }));
      onDone?.();
      return;
    }
    setPin('');
    const messages = {
      wrong: () => t('workerWrongPin', { n: result.attemptsLeft }),
      locked: () => t('workerPinLocked', { n: result.minutes }),
      needs_internet: () => t('workerPinNeedsInternet'),
      not_found: () => t('workerNotFound'),
    };
    setError((messages[result.status] || (() => t('workerPinError')))());
    if (result.status === 'not_found') reload();
  };

  const onPin = (e) => {
    const value = e.target.value.replace(/\D/g, '').slice(0, 6);
    setPin(value);
    submit(value);
  };

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, minHeight: 36 }}>
        {chosen && (
          <button type="button" className="btn btn-ghost btn-icon" onClick={() => choose(null)} aria-label={t('back')}>
            <ArrowLeft size={18} />
          </button>
        )}
        <h2 id={titleId} style={{ fontSize: 18, fontWeight: 800, flex: 1, overflowWrap: 'anywhere' }}>
          {chosen ? chosen.name : t('workerWho')}
        </h2>
      </div>

      {!chosen ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {workers.map((w) => (
            <button
              key={w._id}
              type="button"
              className="btn btn-outline btn-full"
              style={{ justifyContent: 'space-between' }}
              onClick={() => choose(w)}
            >
              <span style={{ overflowWrap: 'anywhere', textAlign: 'left' }}>{w.name}</span>
              {current?._id === w._id
                ? <span className="badge badge-green">{t('workerSelling')}</span>
                : <ChevronRight size={16} aria-hidden="true" />}
            </button>
          ))}
        </div>
      ) : (
        <div className="form-group">
          <label className="form-label" htmlFor="worker-pin">{t('workerEnterPin')}</label>
          <input
            id="worker-pin"
            ref={pinRef}
            className="form-input"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={pin}
            onChange={onPin}
            disabled={checking}
            aria-invalid={Boolean(error)}
            aria-describedby="worker-pin-message"
            style={{ fontSize: 24, letterSpacing: 8, textAlign: 'center' }}
          />
          <span id="worker-pin-message" role="alert" className="form-error" style={{ minHeight: 20 }}>{error}</span>
        </div>
      )}
    </>
  );
}
