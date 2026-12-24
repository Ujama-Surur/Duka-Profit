import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { format } from 'date-fns';
import api, { formatCurrency } from '../utils/api';
import tabs from '../pages/Reports.module.css';

const PERIODS = ['today', 'week', 'month', 'custom'];
const METHODS = ['cash', 'momo', 'card', 'bank', 'credit'];
const isoToday = () => format(new Date(), 'yyyy-MM-dd');

const Figure = ({ label, value, color }) => (
  <div style={{ minWidth: 0 }}>
    <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{label}</div>
    <div style={{ fontWeight: 700, fontSize: 16, color, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>{value}</div>
  </div>
);

// What each worker sold in a period. `version` changes when the list of
// workers was edited, so names are loaded again.
export default function WorkerResults({ version }) {
  const { t } = useTranslation();
  const [period, setPeriod] = useState('today');
  const [from, setFrom] = useState(isoToday);
  const [to, setTo] = useState(isoToday);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState({ status: 'loading' });

  const badDates = period === 'custom' && (!from || !to || from > to);

  useEffect(() => {
    if (badDates) return undefined;
    let stale = false; // a slow answer for an earlier period must not win
    setState({ status: 'loading' });
    api.get('/workers/results', { params: period === 'custom' ? { period, from, to } : { period } })
      .then(({ data }) => !stale && setState({ status: 'ready', rows: data.rows }))
      .catch((err) => !stale && setState({
        status: 'failed',
        message: err.response?.status === 400 ? err.response.data?.message : null,
      }));
    return () => { stale = true; };
  }, [period, from, to, badDates, version, attempt]);

  return (
    <section aria-label={t('workerResults')} style={{ display: 'grid', gap: 12 }}>
      <div className={tabs.periodTabs}>
        {PERIODS.map((p) => (
          <button
            key={p}
            type="button"
            className={`${tabs.periodTab} ${period === p ? tabs.periodTabActive : ''}`}
            aria-pressed={period === p}
            onClick={() => setPeriod(p)}
          >
            {t(`workerPeriod_${p}`)}
          </button>
        ))}
      </div>

      {period === 'custom' && (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {[['from', from, setFrom], ['to', to, setTo]].map(([key, value, set]) => (
            <div key={key} className="form-group" style={{ flex: '1 1 140px' }}>
              <label className="form-label" htmlFor={`worker-${key}`}>{t(`workerDate_${key}`)}</label>
              <input id={`worker-${key}`} type="date" className="form-input" value={value} max={isoToday()} onChange={(e) => set(e.target.value)} />
            </div>
          ))}
        </div>
      )}

      {badDates ? (
        <p role="alert" className="form-error">{t('workerBadDates')}</p>
      ) : state.status === 'loading' ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '40px 0' }}><div className="spinner" /></div>
      ) : state.status === 'failed' ? (
        <div className="card" style={{ padding: 24, textAlign: 'center' }}>
          <p style={{ marginBottom: 12 }}>{state.message || t('workerResultsFailed')}</p>
          <button type="button" className="btn btn-outline" onClick={() => setAttempt((n) => n + 1)}>{t('workerRetry')}</button>
        </div>
      ) : (
        <>
          {state.rows.map((r) => {
            const methods = METHODS.filter((m) => r.byMethod[m]);
            return (
              <article key={r.workerId || 'none'} className="card" style={{ padding: '16px 18px' }}>
                <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 12, overflowWrap: 'anywhere', color: r.workerId ? 'var(--text)' : 'var(--text-muted)' }}>
                  {r.workerId ? r.name : t('workerNotAssigned')}
                  {r.isActive === false && <span className="badge badge-gray" style={{ marginLeft: 8 }}>{t('workerOff')}</span>}
                </h3>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 12 }}>
                  <Figure label={t('workerSales')} value={r.sales.toLocaleString('en-US')} />
                  <Figure label={t('workerRevenue')} value={formatCurrency(r.revenue)} />
                  <Figure label={t('profit')} value={formatCurrency(r.profit)} color={r.profit < 0 ? 'var(--danger-700)' : 'var(--green-primary)'} />
                  <Figure
                    label={t('workerCancelled')}
                    value={r.cancelled ? `${r.cancelled} (${formatCurrency(r.cancelledAmount)})` : '0'}
                    color={r.cancelled ? 'var(--danger-700)' : undefined}
                  />
                  <Figure label={t('workerUnpaidCredit')} value={formatCurrency(r.unpaidCredit)} color={r.unpaidCredit ? 'var(--amber-700)' : undefined} />
                </div>
                {methods.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
                    {methods.map((m) => (
                      <span key={m} className="badge badge-gray">{t(`workerPay_${m}`)}: {formatCurrency(r.byMethod[m])}</span>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
          <p className="form-hint">{t('workerResultsHint')}</p>
        </>
      )}
    </section>
  );
}
