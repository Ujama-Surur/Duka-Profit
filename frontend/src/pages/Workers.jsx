import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { Lock, Pencil, Plus, Users, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import api from '../utils/api';
import WorkerResults from '../components/WorkerResults';

export default function Workers() {
  const { t } = useTranslation();
  const { enterWorkerMode } = useAuth();
  const [workers, setWorkers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(null); // null | {} for a new worker | worker
  const [name, setName] = useState('');
  const [pin, setPin] = useState('');
  const [saving, setSaving] = useState(false);
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/workers');
      setWorkers(data);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!editing) return undefined;
    const onKey = (e) => e.key === 'Escape' && setEditing(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing]);

  const edit = (worker) => {
    setEditing(worker);
    setName(worker.name || '');
    setPin('');
  };

  // Reload the list, and the names and PINs kept on this device
  const changed = async () => {
    window.dispatchEvent(new Event('duka:workers-updated'));
    setVersion((n) => n + 1);
    await load();
  };

  const save = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const data = { name: name.trim(), ...(pin ? { pin } : {}) };
      if (editing._id) await api.put(`/workers/${editing._id}`, data);
      else await api.post('/workers', data);
      toast.success(t('workerSaved'));
      setEditing(null);
      await changed();
    } catch (err) {
      toast.error(err.response?.data?.message || t('workerSaveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const lockDevice = async () => {
    if (!window.confirm(t('workerModeConfirm'))) return;
    try {
      await enterWorkerMode(); // restarts the app
    } catch (err) {
      toast.error(err.response?.data?.message || t('ownerUnlockOffline'));
    }
  };

  const toggle = async (worker) => {
    if (worker.isActive && !window.confirm(t('workerOffConfirm', { name: worker.name }))) return;
    try {
      await api.put(`/workers/${worker._id}`, { isActive: !worker.isActive });
      await changed();
    } catch (err) {
      toast.error(err.response?.data?.message || t('workerSaveFailed'));
    }
  };

  return (
    <div style={{ maxWidth: 800, margin: '0 auto' }}>
      <div className="page-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Users size={24} /> {t('workers')}
          </h1>
          <p className="page-subtitle">{t('workersDesc')}</p>
        </div>
        <button type="button" className="btn btn-primary" onClick={() => edit({})}>
          <Plus size={18} /> {t('workerAdd')}
        </button>
      </div>

      {loading ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '60px 0' }}><div className="spinner" /></div>
      ) : failed ? (
        <div className="card" style={{ padding: 40, textAlign: 'center' }}>
          <p style={{ marginBottom: 16 }}>{t('workersLoadFailed')}</p>
          <button type="button" className="btn btn-outline" onClick={load}>{t('workerRetry')}</button>
        </div>
      ) : workers.length === 0 ? (
        <div className="card" style={{ padding: '48px 20px', textAlign: 'center' }}>
          <Users size={44} style={{ color: 'var(--text-muted)', marginBottom: 12 }} />
          <h3 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>{t('workersNone')}</h3>
          <p style={{ color: 'var(--text-muted)' }}>{t('workersNoneDesc')}</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {workers.some((w) => w.isActive) && (
            <div className="card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, padding: '14px 18px' }}>
              <div style={{ flex: '1 1 260px' }}>
                <p style={{ fontWeight: 700 }}>{t('workerMode')}</p>
                <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>{t('workerModeDesc')}</p>
              </div>
              <button type="button" className="btn btn-secondary" onClick={lockDevice}>
                <Lock size={16} /> {t('workerModeStart')}
              </button>
            </div>
          )}
          <WorkerResults version={version} />
          <h2 style={{ fontSize: 18, fontWeight: 700, marginTop: 16 }}>{t('workersManage')}</h2>
          {workers.map((w) => (
            <div key={w._id} className="card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, padding: '14px 18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                <span style={{ fontWeight: 700, overflowWrap: 'anywhere', color: w.isActive ? 'var(--text)' : 'var(--text-muted)' }}>{w.name}</span>
                <span className={`badge ${w.isActive ? 'badge-green' : 'badge-gray'}`}>{t(w.isActive ? 'workerOn' : 'workerOff')}</span>
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => edit(w)}>
                  <Pencil size={14} /> {t('workerEdit')}
                </button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => toggle(w)}>
                  {t(w.isActive ? 'workerSwitchOff' : 'workerSwitchOn')}
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {editing && (
        <div className="modal-overlay" onClick={() => setEditing(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="worker-modal-title" style={{ maxWidth: 450 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 }}>
              <h2 id="worker-modal-title" style={{ fontSize: 18, fontWeight: 800 }}>{t(editing._id ? 'workerEdit' : 'workerAdd')}</h2>
              <button type="button" className="btn btn-ghost btn-icon" onClick={() => setEditing(null)} aria-label={t('cancel')}><X size={18} /></button>
            </div>
            <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div className="form-group">
                <label className="form-label" htmlFor="worker-name">{t('workerName')}</label>
                <input id="worker-name" className="form-input" value={name} maxLength={60} autoFocus required onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="worker-new-pin">{t(editing._id ? 'workerNewPin' : 'workerPin')}</label>
                <input
                  id="worker-new-pin"
                  className="form-input"
                  inputMode="numeric"
                  autoComplete="off"
                  pattern="\d{6}"
                  title={t('workerPinHint')}
                  maxLength={6}
                  value={pin}
                  required={!editing._id}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
                />
                <span className="form-hint">{t(editing._id ? 'workerNewPinHint' : 'workerPinHint')}</span>
              </div>
              <div style={{ display: 'flex', gap: 12 }}>
                <button type="button" className="btn btn-outline btn-full" onClick={() => setEditing(null)}>{t('cancel')}</button>
                <button type="submit" className="btn btn-primary btn-full" disabled={saving}>{saving ? t('loading') : t('save')}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
