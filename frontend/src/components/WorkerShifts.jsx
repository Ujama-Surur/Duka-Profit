import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import api, { formatCurrency, formatDate, formatTime } from '../utils/api';
import CashCountModal from './CashCountModal';
import Figure from './Figure';

const when = (date) => `${formatDate(date)}, ${formatTime(date)}`;

// The owner's view of the shifts in a period: what should have been in the
// drawer, what was counted, and the difference. `params` is the period.
export default function WorkerShifts({ params }) {
  const { t } = useTranslation();
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);
  const [ending, setEnding] = useState(null);
  const close = useCallback(() => setEnding(null), []);

  useEffect(() => {
    let stale = false;
    setFailed(false);
    api.get('/shifts', { params })
      .then((res) => !stale && setData(res.data))
      .catch(() => !stale && setFailed(true));
    return () => { stale = true; };
  }, [params, reload]);

  const end = async (closingCash, note) => {
    const { data: saved } = await api.put(`/shifts/${ending.key}`, {
      workerId: ending.workerId, openingCash: ending.openingCash, closingCash, note: note || undefined, byOwner: true,
    });
    if (saved.alreadyEnded) toast(t('shiftAlreadyEnded'));
    setReload((n) => n + 1);
  };

  const result = (s) => {
    if (s.difference === 0) return { text: t('shiftExact'), color: 'var(--green-primary)' };
    const amount = formatCurrency(Math.abs(s.difference));
    return s.difference < 0
      ? { text: t('shiftShort', { amount }), color: 'var(--danger-700)' }
      : { text: t('shiftOver', { amount }), color: 'var(--amber-700)' };
  };

  return (
    <section aria-label={t('shifts')} style={{ display: 'grid', gap: 12, marginTop: 16 }}>
      <h2 style={{ fontSize: 18, fontWeight: 700 }}>{t('shifts')}</h2>
      {failed ? (
        <div className="card" style={{ padding: 24, textAlign: 'center' }}>
          <p style={{ marginBottom: 12 }}>{t('workerResultsFailed')}</p>
          <button type="button" className="btn btn-outline" onClick={() => setReload((n) => n + 1)}>{t('workerRetry')}</button>
        </div>
      ) : !data ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '24px 0' }}><div className="spinner" /></div>
      ) : data.shifts.length === 0 ? (
        <p style={{ color: 'var(--text-muted)' }}>{t('shiftsNone')}</p>
      ) : (
        <>
          {data.shifts.map((s) => (
            <article key={s.key} className="card" style={{ padding: '16px 18px' }}>
              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 12 }}>
                <h3 style={{ fontSize: 16, fontWeight: 700, overflowWrap: 'anywhere' }}>{s.workerName}</h3>
                {s.isOpen && <span className="badge badge-green">{t('shiftOpen')}</span>}
                {s.closedByOwner && <span className="badge badge-gray">{t('shiftEndedByOwner')}</span>}
                <span style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                  {when(s.openedAt)}{s.closedAt && ` – ${when(s.closedAt)}`}
                </span>
                {s.isOpen && (
                  <button type="button" className="btn btn-outline btn-sm" style={{ marginLeft: 'auto' }} onClick={() => setEnding(s)}>
                    {t('shiftEnd')}
                  </button>
                )}
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12 }}>
                <Figure label={t('shiftOpeningCash')} value={formatCurrency(s.openingCash)} />
                <Figure label={t('shiftCashSales')} value={formatCurrency(s.cashSales)} />
                {s.cashDebts > 0 && <Figure label={t('shiftDebts')} value={formatCurrency(s.cashDebts)} />}
                <Figure label={t('shiftExpected')} value={formatCurrency(s.expectedCash)} />
                {!s.isOpen && <Figure label={t('shiftCounted')} value={formatCurrency(s.closingCash)} />}
                {!s.isOpen && <Figure label={t('shiftDifference')} value={result(s).text} color={result(s).color} />}
              </div>
              {s.note && <p style={{ marginTop: 12, fontSize: 14, overflowWrap: 'anywhere' }}>{t('shiftNoteLabel')}: {s.note}</p>}
            </article>
          ))}
          {data.more && <p className="form-hint">{t('shiftsMore')}</p>}
          {data.cashOutsideShifts > 0 && (
            <p style={{ fontWeight: 600, color: 'var(--amber-700)' }}>{t('shiftOutside', { amount: formatCurrency(data.cashOutsideShifts) })}</p>
          )}
          <p className="form-hint">{t('shiftsHint')}</p>
        </>
      )}

      {ending && (
        <CashCountModal title={`${t('shiftEnd')}: ${ending.workerName}`} withNote onSave={end} onClose={close} />
      )}
    </section>
  );
}
