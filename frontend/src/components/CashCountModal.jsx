import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';

// Asks for the cash counted in the drawer. `onSave(amount, note)` may throw.
export default function CashCountModal({ title, hint, withNote, onSave, onClose }) {
  const { t } = useTranslation();
  const [cash, setCash] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave(Number(cash), note.trim());
      onClose();
    } catch (err) {
      toast.error(err.response?.data?.message || t('shiftFailed'));
      setSaving(false);
    }
  };

  return createPortal(
    <div className="modal-overlay" onClick={onClose}>
      <form
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cash-count-title"
        style={{ maxWidth: 420, display: 'grid', gap: 16 }}
        onClick={(e) => e.stopPropagation()}
        onSubmit={submit}
      >
        <h2 id="cash-count-title" style={{ fontSize: 18, fontWeight: 800, overflowWrap: 'anywhere' }}>{title}</h2>
        {hint && <p style={{ fontSize: 14, color: 'var(--text-muted)' }}>{hint}</p>}
        <div className="form-group">
          <label className="form-label" htmlFor="cash-count">{t('shiftCashInDrawer')}</label>
          <input
            id="cash-count"
            className="form-input"
            type="number"
            inputMode="decimal"
            min="0"
            step="any"
            required
            autoFocus
            value={cash}
            onChange={(e) => setCash(e.target.value)}
          />
        </div>
        {withNote && (
          <div className="form-group">
            <label className="form-label" htmlFor="cash-note">{t('shiftNote')}</label>
            <input id="cash-note" className="form-input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
            <span className="form-hint">{t('shiftNoteHint')}</span>
          </div>
        )}
        <div style={{ display: 'flex', gap: 12 }}>
          <button type="button" className="btn btn-outline btn-full" onClick={onClose}>{t('cancel')}</button>
          <button type="submit" className="btn btn-primary btn-full" disabled={saving}>{saving ? t('loading') : t('save')}</button>
        </div>
      </form>
    </div>,
    document.body
  );
}
