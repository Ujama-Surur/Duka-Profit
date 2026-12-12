import { useState } from 'react';
import api from '../utils/api';

export default function ActivationScreen({ onActivated, notice = '' }) {
  const [licenseKey, setLicenseKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleActivate = async (e) => {
    e.preventDefault();
    setError('');

    const key = licenseKey.trim();
    if (!key) {
      setError('Please enter a license key.');
      return;
    }

    setLoading(true);
    try {
      // Desktop app: the main process checks the key with the server and
      // saves it; the page never writes the license file itself.
      if (window.electronAPI?.activateLicense) {
        const result = await window.electronAPI.activateLicense(key);
        if (!result?.success) {
          setError(result?.message || 'Activation failed. Please try again.');
          return;
        }
      } else {
        await api.post('/license/activate', {
          key,
          machineId: `web-${navigator.platform || 'unknown'}-${navigator.userAgent.length}`,
        });
        localStorage.setItem('duka_license', JSON.stringify({ key: key.toUpperCase(), activatedAt: new Date().toISOString() }));
      }

      if (onActivated) onActivated({ key: key.toUpperCase() });
    } catch (err) {
      setError(err?.response?.data?.message || 'Activation failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: 'var(--bg)',
      }}
    >
      <div
        className="card"
        style={{
          width: '100%',
          maxWidth: 420,
          padding: 24,
          borderRadius: 12,
        }}
      >
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 700 }}>Activate Duka Profit</h1>
        <p style={{ marginTop: 8, color: 'var(--text-muted)', fontSize: 14 }}>
          Enter your license key to continue.
        </p>
        {notice && (
          <p role="status" style={{ marginTop: 8, fontSize: 13, color: '#92400E', background: '#FFFBEB', border: '1px solid #FDE68A', padding: '8px 10px', borderRadius: 8 }}>
            {notice}
          </p>
        )}

        <form onSubmit={handleActivate} style={{ marginTop: 20, display: 'grid', gap: 12 }}>
          <div className="form-group">
            <label className="form-label" htmlFor="activation-license-key">License Key</label>
            <input
              id="activation-license-key"
              className="form-input form-input-lg"
              type="text"
              value={licenseKey}
              onChange={(e) => setLicenseKey(e.target.value)}
              placeholder="DUKA-XXXX-XXXX-XXXX"
              autoComplete="off"
              disabled={loading}
            />
          </div>

          {error && (
            <div
              style={{
                fontSize: 13,
                color: 'var(--red)',
                background: '#FEF2F2',
                border: '1px solid #FECACA',
                padding: '10px 12px',
                borderRadius: 8,
              }}
            >
              {error}
            </div>
          )}

          <button type="submit" className="btn btn-primary btn-lg" disabled={loading}>
            {loading ? 'Activating...' : 'Activate'}
          </button>
        </form>
      </div>
    </div>
  );
}
