import { useEffect, useState } from 'react';
import api from '../utils/api';

// Receipts are private: the server only returns them to the payer or an admin,
// so the image is fetched with the auth header and shown from a blob URL.
export default function ReceiptImage({ requestId, alt = 'Receipt', style }) {
  const [src, setSrc] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!requestId) return undefined;
    let objectUrl = null;
    let cancelled = false;
    setSrc(null);
    setError('');

    api
      .get(`/payments/${requestId}/receipt`, { responseType: 'blob' })
      .then(({ data }) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(data);
        setSrc(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setError('Could not load the receipt.');
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [requestId]);

  if (error) return <p style={{ color: 'var(--danger-600, #dc2626)', margin: '24px 0' }}>{error}</p>;
  if (!src) return <p style={{ color: 'var(--text-muted)', margin: '24px 0' }} aria-live="polite">Loading receipt…</p>;
  return <img src={src} alt={alt} style={style} />;
}
