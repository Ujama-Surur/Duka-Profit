import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import { 
  RefreshCw, 
  ArrowLeft, 
  TrendingUp, 
  TrendingDown, 
  Plus, 
  Calendar, 
  User, 
  Info, 
  Clock, 
  WifiOff, 
  CheckCircle2,
  DollarSign
} from 'lucide-react';
import api, { formatDate, formatTime, offlineData } from '../utils/api';
import DualPrice from '../components/DualPrice';
import { announcePricesUpdated, useExchangeRate, useOnPricesUpdated } from '../utils/livePrices';

export default function ExchangeRates() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState(null);
  const [currentRate, setCurrentRate] = useState(null);
  const [history, setHistory] = useState([]);
  const [showModal, setShowModal] = useState(false);
  const [newRateInput, setNewRateInput] = useState('');
  const [sourceInput, setSourceInput] = useState('manual');
  const [notesInput, setNotesInput] = useState('');
  const [savingRate, setSavingRate] = useState(false);
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [products, setProducts] = useState([]);
  const [productSearch, setProductSearch] = useState('');
  const rateInfo = useExchangeRate();

  useEffect(() => {
    loadData();
    loadProducts();
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  useOnPricesUpdated(() => {
    loadData();
    loadProducts();
  });

  const loadProducts = async () => {
    try {
      const { data } = await api.get('/products');
      setProducts(data);
      await offlineData.set('products', data);
    } catch {
      const cached = await offlineData.get('products');
      if (cached) setProducts(cached);
    }
  };

  const loadData = async () => {
    setLoading(true);
    try {
      const [settingsRes, rateRes, historyRes] = await Promise.all([
        api.get('/currency/settings'),
        api.get('/currency/rate/current'),
        api.get('/currency/rate/history'),
      ]);

      setSettings(settingsRes.data);
      setCurrentRate(rateRes.data);
      setHistory(historyRes.data || []);

      // Cache offline
      await offlineData.set('currency_settings', settingsRes.data);
      if (rateRes.data) await offlineData.set('current_exchange_rate', rateRes.data);
      await offlineData.set('currency_rate_history', historyRes.data || []);
    } catch (err) {
      console.error('Failed to load exchange rates data:', err);
      const cachedSettings = await offlineData.get('currency_settings');
      const cachedRate = await offlineData.get('current_exchange_rate');
      const cachedHistory = await offlineData.get('currency_rate_history');

      if (cachedSettings) setSettings(cachedSettings);
      if (cachedRate) setCurrentRate(cachedRate);
      if (cachedHistory) setHistory(cachedHistory);

      toast('Using offline cached exchange rates', { icon: <WifiOff size={16} /> });
    } finally {
      setLoading(false);
    }
  };

  const baseCurrency = settings?.baseCurrency || 'USD';
  const sellingCurrency = settings?.sellingCurrency || 'SSP';

  const pricedProducts = products.filter(p => p.sellingPrice > 0);
  const query = productSearch.trim().toLowerCase();
  const visibleProducts = pricedProducts.filter(p =>
    !query || p.productName.toLowerCase().includes(query) || (p.barcode || '').toLowerCase().includes(query));

  // What saving the typed rate would do, shown before it is saved
  const typedRate = Number(newRateInput);
  const savedRate = Number(currentRate?.rate) || 0;
  const typedChange = savedRate > 0 && typedRate > 0 ? ((typedRate - savedRate) / savedRate) * 100 : null;

  const handleSaveNewRate = async (e) => {
    e.preventDefault();
    const rateVal = Number(newRateInput);
    if (!Number.isFinite(rateVal) || rateVal <= 0) {
      toast.error('Please enter a valid positive exchange rate');
      return;
    }

    setSavingRate(true);
    try {
      if (isOffline) {
        // Queue offline operation
        await offlineData.queueOperation({
          method: 'post',
          url: '/currency/rate',
          data: {
            rate: rateVal,
            baseCurrency,
            targetCurrency: sellingCurrency,
            source: 'offline_sync',
            notes: notesInput,
          },
        });

        // Update local state optimistically
        const optimisticRate = {
          rate: rateVal,
          previousRate: currentRate?.rate || null,
          changePercent: currentRate?.rate ? parseFloat((((rateVal - currentRate.rate) / currentRate.rate) * 100).toFixed(2)) : 0,
          source: 'offline_sync',
          effectiveDate: new Date().toISOString(),
          status: 'active',
        };
        setCurrentRate(optimisticRate);
        setHistory([optimisticRate, ...history]);
        await offlineData.set('current_exchange_rate', optimisticRate);

        toast.success(`Exchange rate saved offline. Product prices will update when you reconnect.`);
        setShowModal(false);
        setNewRateInput('');
        setNotesInput('');
      } else {
        const { data } = await api.post('/currency/rate', {
          rate: rateVal,
          baseCurrency,
          targetCurrency: sellingCurrency,
          source: sourceInput,
          notes: notesInput,
        }, { timeout: 60000 }); // a big catalogue on a slow line takes longer than the default 10s

        const updated = data.pricesUpdatedCount || 0;
        toast.success(`Exchange rate saved. ${updated} product ${updated === 1 ? 'price' : 'prices'} updated.`);
        if (data.pricesHeldCount > 0) {
          toast(`${data.pricesHeldCount} price(s) kept: the new price would not cover the cost. See Price Review.`, { duration: 7000 });
        }
        setShowModal(false);
        setNewRateInput('');
        setNotesInput('');
        announcePricesUpdated();
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Failed to update exchange rate');
    } finally {
      setSavingRate(false);
    }
  };

  return (
    <div style={{ maxWidth: '1100px', margin: '0 auto', paddingBottom: '60px' }}>
      
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '24px', flexWrap: 'wrap', gap: '16px' }}>
        <div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => navigate('/products')}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', paddingLeft: 0, marginBottom: '6px' }}
          >
            <ArrowLeft size={16} />
            <span>Back to Products</span>
          </button>
          <h1 style={{ fontSize: '24px', fontWeight: 800, fontFamily: 'var(--font-display)', margin: 0 }}>
            Exchange Rate Management
          </h1>
          <p style={{ fontSize: '13.5px', color: 'var(--text-muted)', margin: '4px 0 0' }}>
            Changing the rate updates the selling price of every product at once. Past rates are kept in the history below.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '10px' }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              setNewRateInput(currentRate?.rate ? String(currentRate.rate) : '');
              setShowModal(true);
            }}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}
          >
            <Plus size={18} />
            <span>Update Exchange Rate</span>
          </button>
        </div>
      </div>

      {/* Offline Alert Banner */}
      {isOffline && (
        <div
          className="card"
          style={{
            background: '#FEF3C7',
            borderColor: '#FDE68A',
            padding: '14px 18px',
            marginBottom: '20px',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
          }}
        >
          <WifiOff size={20} color="#D97706" />
          <div style={{ fontSize: '13px', color: '#92400E' }}>
            <strong>Offline Mode Active:</strong> You are viewing cached exchange rates. Any rate updates entered will be queued securely and synced when internet connection is restored.
          </div>
        </div>
      )}

      {/* Current Active Rate Hero Card */}
      <div
        className="card"
        style={{
          padding: '24px',
          marginBottom: '24px',
          background: 'linear-gradient(135deg, #F0FDF4 0%, #FFFFFF 100%)',
          border: '1.5px solid #86EFAC',
          boxShadow: 'var(--shadow-sm)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '20px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span className="badge badge-green" style={{ fontSize: '11px', textTransform: 'uppercase' }}>
                Active Market Rate
              </span>
              <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
                Source: <strong>{currentRate?.source || 'Manual'}</strong>
              </span>
            </div>

            <div style={{ fontSize: '32px', fontWeight: 900, fontFamily: 'var(--font-display)', color: 'var(--text-main)', marginTop: '8px' }}>
              1 {baseCurrency} = {currentRate?.rate != null && !isNaN(Number(currentRate.rate)) ? Number(currentRate.rate).toLocaleString() : 'Not set'} {sellingCurrency}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '16px', marginTop: '6px', fontSize: '13px', color: 'var(--text-muted)' }}>
              {currentRate?.previousRate != null && !isNaN(Number(currentRate.previousRate)) && (
                <span>Previous rate: <strong>{Number(currentRate.previousRate).toLocaleString()} {sellingCurrency}</strong></span>
              )}
              {currentRate?.effectiveDate && (
                <span>Last updated: <strong>{formatDate(currentRate.effectiveDate)} {formatTime(currentRate.effectiveDate)}</strong></span>
              )}
            </div>
          </div>

          {/* Change Pill */}
          {currentRate?.changePercent !== undefined && currentRate.changePercent !== 0 && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-end',
              }}
            >
              <span style={{ fontSize: '12px', color: 'var(--text-muted)', marginBottom: '4px' }}>Rate Change</span>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  padding: '8px 16px',
                  borderRadius: '30px',
                  background: currentRate.changePercent > 0 ? '#FEE2E2' : '#DCFCE7',
                  color: currentRate.changePercent > 0 ? '#DC2626' : '#16A34A',
                  fontSize: '18px',
                  fontWeight: 800,
                }}
              >
                {currentRate.changePercent > 0 ? <TrendingUp size={20} /> : <TrendingDown size={20} />}
                {currentRate.changePercent > 0 ? `+${currentRate.changePercent}%` : `${currentRate.changePercent}%`}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Every product price, in both currencies */}
      <div className="card" style={{ padding: 0, overflow: 'hidden', boxShadow: 'var(--shadow-sm)', marginBottom: '24px' }}>
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '12px' }}>
          <div>
            <h2 style={{ fontSize: '16px', fontWeight: 700, margin: 0 }}>Product Prices ({pricedProducts.length})</h2>
            <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>
              {rateInfo
                ? `Local (${rateInfo.local}) and foreign (${rateInfo.foreign}) price at the current rate`
                : loading ? '' : `Set an exchange rate to see prices in ${baseCurrency} too`}
            </span>
          </div>
          <input
            type="search"
            className="form-input"
            placeholder="Search products"
            aria-label="Search product prices"
            value={productSearch}
            onChange={(e) => setProductSearch(e.target.value)}
            style={{ maxWidth: '240px' }}
          />
        </div>
        {visibleProducts.length === 0 ? (
          <div style={{ padding: '32px 20px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '13px' }}>
            {pricedProducts.length === 0 ? 'No products with a selling price yet.' : 'No product matches your search.'}
          </div>
        ) : (
          <div style={{ overflow: 'auto', maxHeight: '420px' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
              <thead>
                <tr>
                  {['Product', 'Cost Price', 'Selling Price'].map((label, i) => (
                    <th
                      key={label}
                      style={{ padding: '12px 16px', fontWeight: 700, textAlign: i ? 'right' : 'left', position: 'sticky', top: 0, background: 'var(--bg-subtle)' }}
                    >
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {visibleProducts.map(p => (
                  <tr key={p._id} style={{ borderTop: '1px solid var(--border)' }}>
                    <td style={{ padding: '10px 16px', fontWeight: 600 }}>{p.productName}</td>
                    <td style={{ padding: '10px 16px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                      {p.costPrice > 0 ? <DualPrice amount={p.costPrice} rateInfo={rateInfo} /> : '—'}
                    </td>
                    <td style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 700, color: 'var(--brand-700)', fontVariantNumeric: 'tabular-nums' }}>
                      <DualPrice amount={p.sellingPrice} rateInfo={rateInfo} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Rate History Table */}
      <div className="card" style={{ padding: 0, overflow: 'hidden', boxShadow: 'var(--shadow-sm)' }}>
        <div style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <h2 style={{ fontSize: '16px', fontWeight: 700, margin: 0 }}>
            Exchange Rate History ({baseCurrency}/{sellingCurrency})
          </h2>
          <span style={{ fontSize: '12px', color: 'var(--text-muted)' }}>Immutable Audit Trail</span>
        </div>

        {loading ? (
          <div style={{ padding: '40px 0', textAlign: 'center' }}>
            <div className="spinner" />
          </div>
        ) : history.length === 0 ? (
          <div style={{ padding: '40px 20px', textAlign: 'center', color: 'var(--text-muted)' }}>
            No historical rates recorded yet. Click "Update Exchange Rate" above to record the initial rate.
          </div>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '13px' }}>
              <thead>
                <tr style={{ background: 'var(--bg-subtle)', borderBottom: '1px solid var(--border)' }}>
                  <th style={{ padding: '12px 16px', fontWeight: 700 }}>Date & Time</th>
                  <th style={{ padding: '12px 16px', fontWeight: 700 }}>Exchange Rate</th>
                  <th style={{ padding: '12px 16px', fontWeight: 700 }}>Previous Rate</th>
                  <th style={{ padding: '12px 16px', fontWeight: 700 }}>Change</th>
                  <th style={{ padding: '12px 16px', fontWeight: 700 }}>Source</th>
                  <th style={{ padding: '12px 16px', fontWeight: 700 }}>Status</th>
                  <th style={{ padding: '12px 16px', fontWeight: 700 }}>Notes</th>
                </tr>
              </thead>
              <tbody>
                {history.map((record, index) => {
                  const isCurrent = record.status === 'active' || index === 0;
                  return (
                    <tr
                      key={record._id || index}
                      style={{
                        borderBottom: '1px solid var(--border)',
                        background: isCurrent ? '#F0FDF4' : 'transparent',
                      }}
                    >
                      <td style={{ padding: '14px 16px' }}>
                        <div style={{ fontWeight: 600 }}>{formatDate(record.effectiveDate)}</div>
                        <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>{formatTime(record.effectiveDate)}</div>
                      </td>

                      <td style={{ padding: '14px 16px', fontWeight: 800, fontFamily: 'var(--font-mono)' }}>
                        1 {record.baseCurrency || baseCurrency} = {record.rate != null && !isNaN(Number(record.rate)) ? Number(record.rate).toLocaleString() : '—'} {record.targetCurrency || sellingCurrency}
                      </td>

                      <td style={{ padding: '14px 16px', color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                        {record.previousRate != null && !isNaN(Number(record.previousRate)) ? Number(record.previousRate).toLocaleString() : '—'}
                      </td>

                      <td style={{ padding: '14px 16px' }}>
                        {record.changePercent ? (
                          <span
                            style={{
                              fontWeight: 700,
                              color: record.changePercent > 0 ? '#DC2626' : '#16A34A',
                            }}
                          >
                            {record.changePercent > 0 ? `+${record.changePercent}%` : `${record.changePercent}%`}
                          </span>
                        ) : (
                          <span style={{ color: 'var(--text-muted)' }}>0%</span>
                        )}
                      </td>

                      <td style={{ padding: '14px 16px' }}>
                        <span className="badge badge-gray" style={{ textTransform: 'capitalize' }}>
                          {record.source || 'manual'}
                        </span>
                      </td>

                      <td style={{ padding: '14px 16px' }}>
                        {isCurrent ? (
                          <span className="badge badge-green">Active</span>
                        ) : (
                          <span className="badge badge-gray">Superseded</span>
                        )}
                      </td>

                      <td style={{ padding: '14px 16px', color: 'var(--text-muted)', maxWidth: '200px' }}>
                        {record.notes || '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Update Rate Modal */}
      {showModal && (
        <div className="modal-overlay" onClick={() => setShowModal(false)}>
          <div
            className="card"
            style={{ maxWidth: '480px', width: '100%', margin: '40px auto' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '16px' }}>
              <h2 style={{ fontSize: '18px', fontWeight: 800, margin: 0 }}>Update Exchange Rate</h2>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setShowModal(false)}>✕</button>
            </div>

            <form onSubmit={handleSaveNewRate}>
              <div className="form-group" style={{ marginBottom: '14px' }}>
                <label className="form-label">Currency Pair</label>
                <input
                  type="text"
                  className="form-input"
                  disabled
                  value={`${baseCurrency} → ${sellingCurrency}`}
                  style={{ background: 'var(--bg-subtle)' }}
                />
              </div>

              <div className="form-group" style={{ marginBottom: '14px' }}>
                <label className="form-label">
                  New Exchange Rate <span style={{ color: '#EF4444' }}>*</span>
                </label>
                <div style={{ position: 'relative' }}>
                  <input
                    type="number"
                    step="any"
                    min="0.000001"
                    className="form-input"
                    placeholder={`e.g. 4200`}
                    value={newRateInput}
                    onChange={(e) => setNewRateInput(e.target.value)}
                    required
                    autoFocus
                    style={{ fontSize: '16px', fontWeight: 700 }}
                  />
                  <span style={{ position: 'absolute', right: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', fontSize: '13px' }}>
                    {sellingCurrency}
                  </span>
                </div>
              </div>

              <div className="form-group" style={{ marginBottom: '14px' }}>
                <label className="form-label">Rate Source</label>
                <select
                  className="form-input"
                  value={sourceInput}
                  onChange={(e) => setSourceInput(e.target.value)}
                >
                  <option value="manual">Manual Entry / Bureau</option>
                  <option value="supplier">Supplier Invoiced Rate</option>
                  <option value="api">Reference / Bank Rate</option>
                </select>
              </div>

              <div className="form-group" style={{ marginBottom: '20px' }}>
                <label className="form-label">Notes / Reference (Optional)</label>
                <input
                  type="text"
                  className="form-input"
                  placeholder="e.g. Rate provided by supplier or bureau"
                  value={notesInput}
                  onChange={(e) => setNotesInput(e.target.value)}
                  maxLength={500}
                />
              </div>

              <div style={{ padding: '12px', background: '#F8FAFC', borderRadius: '8px', marginBottom: '20px', fontSize: '12.5px', color: 'var(--text-muted)' }}>
                {savedRate <= 0 && !loading ? (
                  <>This is your first rate, so prices stay as they are. From the next change on, every price moves with the rate.</>
                ) : typedChange === null || typedRate === savedRate ? (
                  <>Saving a new rate moves the selling price of every product by the same percentage, straight away.</>
                ) : (
                  <>
                    <strong style={{ color: 'var(--text-main)' }}>
                      {pricedProducts.length} product {pricedProducts.length === 1 ? 'price' : 'prices'} will go {typedChange > 0 ? 'up' : 'down'} by about {Math.abs(typedChange).toFixed(1)}%
                    </strong>{' '}
                    {isOffline ? 'when you reconnect.' : 'as soon as you save.'}
                    {typedChange < 0 && ' Prices that would reach their cost stay as they are.'}
                    {Math.abs(typedChange) >= 25 && (
                      <div role="alert" style={{ marginTop: '6px', color: '#B45309', fontWeight: 700 }}>
                        This is a big change. Check the rate is typed correctly.
                      </div>
                    )}
                  </>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button type="button" className="btn btn-outline" onClick={() => setShowModal(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-primary" disabled={savingRate}>
                  {savingRate ? 'Updating...' : 'Save Exchange Rate'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}
