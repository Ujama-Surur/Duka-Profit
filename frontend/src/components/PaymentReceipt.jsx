import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { Download, Printer, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { printPaymentReceipt, receiptText, savePaymentReceipt } from '../utils/paymentReceipt';

// Receipt for money a customer paid back
export default function PaymentReceipt({ payment, onClose }) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [saving, setSaving] = useState(false);
  const r = receiptText(payment, user, t);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async () => {
    setSaving(true);
    try {
      await savePaymentReceipt(r, payment.key);
    } catch (err) {
      console.error('Receipt PDF error:', err);
      toast.error(t('debtReceiptFailed'));
    } finally {
      setSaving(false);
    }
  };

  const small = { fontSize: 12, color: '#666', whiteSpace: 'pre-line' };
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="payment-receipt-title" style={{ maxWidth: 450 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 12 }}>
          <h2 id="payment-receipt-title" style={{ fontSize: 18, fontWeight: 800 }}>{r.title}</h2>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label={t('debtReceiptClose')}><X size={18} /></button>
        </div>
        <div style={{ padding: 16, background: 'white', color: '#222', borderRadius: 8, marginBottom: 20, overflowWrap: 'anywhere' }}>
          <div style={{ textAlign: 'center' }}>
            <h3 style={{ fontSize: 22, color: '#103B3A', marginBottom: 6 }}>{r.shop}</h3>
            {r.header && <p style={{ ...small, marginBottom: 6 }}>{r.header}</p>}
            <p style={small}>{r.number}</p>
            <p style={small}>{r.date}</p>
          </div>
          <dl style={{ margin: '16px 0' }}>
            {r.rows.map(([label, value, strong]) => (
              <div key={label} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0', borderBottom: '1px solid #ddd', fontSize: strong ? 16 : 14, fontWeight: strong ? 700 : 400 }}>
                <dt style={{ flexShrink: 0 }}>{label}</dt>
                <dd style={{ margin: 0, minWidth: 0, textAlign: 'right' }}>{value}</dd>
              </div>
            ))}
          </dl>
          <p style={{ ...small, textAlign: 'center' }}>{r.footer}</p>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
          <button type="button" className="btn btn-secondary" style={{ flex: '1 1 140px' }} onClick={() => printPaymentReceipt(r) || toast.error(t('debtReceiptBlocked'))}>
            <Printer size={16} style={{ marginRight: 6 }} /> {t('debtReceiptPrint')}
          </button>
          <button type="button" className="btn btn-secondary" style={{ flex: '1 1 140px' }} disabled={saving} onClick={save}>
            <Download size={16} style={{ marginRight: 6 }} /> {t('debtReceiptSave')}
          </button>
        </div>
      </div>
    </div>
  );
}
