import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { HandCoins, X } from 'lucide-react';
import api, { formatCurrency, formatDate, formatTime, newSaleKey } from '../utils/api';
import PaymentReceipt from '../components/PaymentReceipt';
import { DEBT_METHODS, loadDebts } from '../utils/debts';
import { qtyText } from '../utils/quantity';
import { saleWorker } from '../utils/workers';

const itemText = (i) => `${i.productName || 'Item'} × ${qtyText(i.quantity, i.unitType)}`;

export default function Debts() {
  const { t } = useTranslation();
  const [data, setData] = useState(null);
  const [search, setSearch] = useState('');
  const [paying, setPaying] = useState(null); // the customer
  const load = useCallback(async () => setData(await loadDebts()), []);
  const [receipt, setReceipt] = useState(null); // a payment
  const close = useCallback(() => setPaying(null), []);
  const closeReceipt = useCallback(() => setReceipt(null), []);

  useEffect(() => {
    load();
    window.addEventListener('online', load);
    return () => window.removeEventListener('online', load);
  }, [load]);

  const cancel = async (p) => {
    if (!window.confirm(t('debtCancelConfirm', { amount: formatCurrency(p.amount), name: p.customerName }))) return;
    try {
      await api.delete(`/debts/payments/${p.key}`);
      toast.success(t('debtCancelled'));
    } catch (err) {
      toast.error(err.response?.data?.message || t('debtSaveFailed'));
    }
    load();
  };

  const wanted = search.trim().toLowerCase();
  const shown = data?.customers.filter((c) => !wanted || c.name.toLowerCase().includes(wanted) || c.phone.includes(wanted)) || [];

  return (
    <div style={{ maxWidth: 800, margin: '0 auto' }}>
      <div className="page-header">
        <h1 className="page-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}><HandCoins size={24} /> {t('debts')}</h1>
        <p className="page-subtitle">{t('debtsDesc')}</p>
      </div>

      {!data ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '60px 0' }}><div className="spinner" /></div>
      ) : data.failed ? (
        <div className="card" style={{ padding: 40, textAlign: 'center' }}>
          <p style={{ marginBottom: 16 }}>{t('debtsLoadFailed')}</p>
          <button type="button" className="btn btn-outline" onClick={load}>{t('workerRetry')}</button>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 12 }}>
          {data.old && <p role="status" style={{ fontWeight: 600, color: 'var(--amber-700)' }}>{t('debtOffline')}</p>}
          {data.customers.length === 0 ? (
            <div className="card" style={{ padding: '48px 20px', textAlign: 'center' }}>
              <HandCoins size={44} style={{ color: 'var(--text-muted)', marginBottom: 12 }} />
              <h2 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8 }}>{t('debtsNone')}</h2>
              <p style={{ color: 'var(--text-muted)' }}>{t('debtsNoneDesc')}</p>
            </div>
          ) : (
            <>
              <div className="card" style={{ padding: '16px 18px' }}>
                <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>{t('debtsTotal')}</div>
                <div style={{ fontSize: 26, fontWeight: 800, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(data.totalOwed)}</div>
              </div>
              {data.customers.length > 5 && (
                <input type="search" className="form-input" placeholder={t('debtsSearch')} aria-label={t('debtsSearch')} value={search} onChange={(e) => setSearch(e.target.value)} />
              )}
              {shown.map((c) => (
                <article key={c.key} className="card" style={{ padding: '16px 18px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
                    <div style={{ minWidth: 0, flex: '1 1 180px' }}>
                      <h2 style={{ fontSize: 16, fontWeight: 700, overflowWrap: 'anywhere' }}>{c.name}</h2>
                      <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                        {c.phone && <><a href={`tel:${c.phone.replace(/[^\d+]/g, '')}`}>{c.phone}</a> · </>}
                        {t('debtSince', { date: formatDate(c.since) })}
                      </p>
                    </div>
                    <strong style={{ fontSize: 18, fontVariantNumeric: 'tabular-nums' }}>{formatCurrency(c.owed)}</strong>
                    <button type="button" className="btn btn-primary btn-sm" disabled={data.old} aria-label={`${t('debtPay')}: ${c.name}`} onClick={() => setPaying(c)}>{t('debtPay')}</button>
                  </div>
                  <ul style={{ listStyle: 'none', margin: '12px 0 0', padding: 0, borderTop: '1px solid var(--border)' }}>
                    {c.sales.map((s) => (
                      <li key={s._id} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, padding: '8px 0 0', fontSize: 13.5 }}>
                        <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                          {formatDate(s.createdAt)}: {s.items.map(itemText).join(', ')}
                          {s.paid > 0 && <span style={{ color: 'var(--text-muted)' }}> ({t('debtPaid', { paid: formatCurrency(s.paid), total: formatCurrency(s.total) })})</span>}
                        </span>
                        <span style={{ whiteSpace: 'nowrap', fontWeight: 600 }}>{formatCurrency(s.owed)}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </>
          )}

          {data.payments?.length > 0 && (
            <section aria-label={t('debtPayments')} style={{ display: 'grid', gap: 8, marginTop: 16 }}>
              <h2 style={{ fontSize: 18, fontWeight: 700 }}>{t('debtPayments')}</h2>
              {data.payments.map((p) => (
                <div key={p.key} className="card" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, padding: '12px 18px' }}>
                  <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                    <p style={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{p.customerName}: <span style={p.cancelledAt ? { textDecoration: 'line-through' } : undefined}>{formatCurrency(p.amount)}</span></p>
                    <p style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                      {formatDate(p.at)}, {formatTime(p.at)} · {t(`workerPay_${p.method}`)}{p.workerName && ` · ${p.workerName}`}
                    </p>
                  </div>
                  {p.cancelledAt
                    ? <span className="badge badge-gray">{t('debtCancelled')}</span>
                    : (
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                        <button type="button" className="btn btn-outline btn-sm" aria-label={`${t('debtReceiptShow')}: ${p.customerName}, ${formatCurrency(p.amount)}`} onClick={() => setReceipt(p)}>{t('debtReceiptShow')}</button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => cancel(p)}>{t('debtCancel')}</button>
                      </div>
                    )}
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      {paying && <PaymentModal customer={paying} onClose={close} onSaved={load} onReceipt={setReceipt} />}
      {receipt && <PaymentReceipt payment={receipt} onClose={closeReceipt} />}
    </div>
  );
}

function PaymentModal({ customer, onClose, onSaved, onReceipt }) {
  const { t } = useTranslation();
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState('cash');
  const [saving, setSaving] = useState(false);
  // One key while this window is open: pressing Save again after a timeout
  // can't record the payment twice
  const [key] = useState(newSaleKey);
  const tooMuch = Number(amount) > customer.owed;

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const save = async (e) => {
    e.preventDefault();
    if (!(Number(amount) > 0) || tooMuch) return;
    setSaving(true);
    try {
      const { data } = await api.post('/debts/payments', { customerKey: customer.key, amount: Number(amount), method, key, ...saleWorker() });
      toast.success(t('debtSaved', { paid: formatCurrency(data.paid), owed: formatCurrency(data.owed) }));
      onSaved();
      onClose();
      if (data.payment && !data.payment.cancelledAt) onReceipt(data.payment);
    } catch (err) {
      const { code, owed, message } = err.response?.data || {};
      toast.error(code === 'TOO_MUCH' ? t('debtTooMuch', { amount: formatCurrency(owed) }) : message || t('debtSaveFailed'));
      if (code) { onSaved(); onClose(); } // the debt changed meanwhile: show the new one
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="debt-modal-title" style={{ maxWidth: 450 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 20 }}>
          <h2 id="debt-modal-title" style={{ fontSize: 18, fontWeight: 800, overflowWrap: 'anywhere' }}>{t('debtPay')}: {customer.name}</h2>
          <button type="button" className="btn btn-ghost btn-icon" onClick={onClose} aria-label={t('cancel')}><X size={18} /></button>
        </div>
        <form onSubmit={save} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="form-group">
            <label className="form-label" htmlFor="debt-amount">{t('debtAmount')}</label>
            <input
              id="debt-amount"
              className={`form-input ${tooMuch ? 'error' : ''}`}
              inputMode="decimal"
              autoComplete="off"
              autoFocus
              required
              value={amount}
              aria-invalid={tooMuch || undefined}
              onChange={(e) => {
                const next = e.target.value.replace(',', '.');
                if (/^\d*(\.\d{0,2})?$/.test(next)) setAmount(next);
              }}
            />
            {tooMuch && <span className="form-error" role="alert">{t('debtTooMuch', { amount: formatCurrency(customer.owed) })}</span>}
            <button type="button" className="btn btn-outline btn-sm" style={{ alignSelf: 'flex-start', marginTop: 8 }} onClick={() => setAmount(String(customer.owed))}>
              {t('debtFull', { amount: formatCurrency(customer.owed) })}
            </button>
          </div>
          <div className="form-group">
            <label className="form-label" htmlFor="debt-method">{t('debtMethod')}</label>
            <select id="debt-method" className="form-input" value={method} onChange={(e) => setMethod(e.target.value)}>
              {DEBT_METHODS.map((m) => <option key={m} value={m}>{t(`workerPay_${m}`)}</option>)}
            </select>
          </div>
          <div style={{ display: 'flex', gap: 12 }}>
            <button type="button" className="btn btn-outline btn-full" onClick={onClose}>{t('cancel')}</button>
            <button type="submit" className="btn btn-primary btn-full" disabled={saving || tooMuch || !(Number(amount) > 0)}>{saving ? t('loading') : t('save')}</button>
          </div>
        </form>
      </div>
    </div>
  );
}
