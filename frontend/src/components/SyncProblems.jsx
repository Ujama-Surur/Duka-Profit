import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import toast from 'react-hot-toast';
import { AlertTriangle, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { offlineData, syncPendingOperations, formatCurrency } from '../utils/api';

// Offline sales the server refused (product deleted, not enough stock, ...).
// Shown as a button in the top bar while there are any; the dialog lists
// each one with the reason so it can be retried (after fixing the cause) or
// discarded. Nothing is dropped without the user choosing to.
export default function SyncProblems() {
  const { user, workerMode } = useAuth();
  const userId = user?._id || user?.id;
  const [items, setItems] = useState([]);
  const [names, setNames] = useState({});
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(null);

  const load = useCallback(async () => {
    if (!userId) return setItems([]);
    setItems(await offlineData.getFailed(userId));
  }, [userId]);

  useEffect(() => {
    load();
    window.addEventListener('duka:sync-problems', load);
    return () => window.removeEventListener('duka:sync-problems', load);
  }, [load]);

  // Product names come from the product list saved on this device
  useEffect(() => {
    if (!open) return;
    offlineData.get('products').then((products) => {
      const map = {};
      (Array.isArray(products) ? products : []).forEach((p) => {
        map[p._id] = p.productName;
      });
      setNames(map);
    });
  }, [open]);

  useEffect(() => {
    if (open && items.length === 0) setOpen(false);
  }, [open, items.length]);

  if (!items.length) return null;

  const describe = (op) => {
    const d = op.data || {};
    if (op.url?.startsWith('/shifts/')) return `End of shift: ${formatCurrency(d.closingCash)} counted`;
    if (Array.isArray(d.items)) {
      return d.items
        .map((it) => `${it.productName || names[it.productId] || 'Product'} × ${it.quantity}`)
        .join(', ');
    }
    return `${d.productName || names[d.productId] || 'Product'} × ${d.quantity ?? 1}`;
  };

  const amount = (op) => {
    const d = op.data || {};
    if (Array.isArray(d.items)) {
      const total = d.items.reduce((sum, it) => sum + (Number(it.unitPrice ?? it.sellingPrice) || 0) * (Number(it.quantity) || 0), 0);
      return total > 0 ? formatCurrency(total) : '';
    }
    const unit = Number(d.unitPrice);
    return unit > 0 ? formatCurrency(unit * (Number(d.quantity) || 1)) : '';
  };

  const retry = async (op) => {
    setBusy(op.id);
    try {
      await offlineData.retryFailed(op.id);
      await syncPendingOperations();
      await load();
      const stillFailed = (await offlineData.getFailed(userId)).some((f) => f.id === op.id);
      if (!stillFailed) {
        const queued = (await offlineData.getPendingQueue()).some((q) => q.id === op.id);
        toast.success(queued ? 'Queued: it will be sent when the server is reachable.' : 'Sale recorded.');
      }
    } finally {
      setBusy(null);
    }
  };

  const discard = async (op) => {
    if (!window.confirm('Discard this sale? It will not be recorded and its stock will not change.')) return;
    setBusy(op.id);
    try {
      await offlineData.discardFailed(op.id);
      await load();
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        onClick={() => setOpen(true)}
        title="Offline sales the server could not record"
        style={{ color: '#B45309', borderColor: '#FCD34D', gap: 6 }}
      >
        <AlertTriangle size={15} aria-hidden="true" />
        {items.length} not synced
      </button>

      {/* Portal: the top bar would otherwise clip the fixed overlay */}
      {open && createPortal(
        <div className="modal-overlay" onClick={() => setOpen(false)}>
          <div
            className="modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sync-problems-title"
            onClick={(e) => e.stopPropagation()}
            style={{ maxWidth: 560 }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <h2 id="sync-problems-title" style={{ margin: 0, fontSize: 18 }}>Sales not recorded</h2>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(false)} aria-label="Close">
                <X size={16} />
              </button>
            </div>
            <p style={{ color: 'var(--text-secondary, #6b7280)', fontSize: 14 }}>
              These sales were made offline, and the server refused them. Fix the cause (for example, add stock),
              then retry. Discarding removes the sale from this device.
            </p>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 10 }}>
              {items.map((op) => (
                <li key={op.id} style={{ border: '1px solid var(--border, #e5e7eb)', borderRadius: 10, padding: 12 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontWeight: 600 }}>
                    <span>{describe(op)}</span>
                    <span>{amount(op)}</span>
                  </div>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary, #6b7280)', marginTop: 4 }}>
                    {new Date(op.data?.soldAt || op.timestamp).toLocaleString()}
                  </div>
                  <div style={{ fontSize: 13, color: '#B91C1C', marginTop: 4 }}>{op.rejectedReason}</div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <button type="button" className="btn btn-primary btn-sm" disabled={busy === op.id} onClick={() => retry(op)}>
                      Retry
                    </button>
                    {/* Only the owner may drop a sale that was made */}
                    {!workerMode && (
                      <button type="button" className="btn btn-secondary btn-sm" disabled={busy === op.id} onClick={() => discard(op)}>
                        Discard
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
