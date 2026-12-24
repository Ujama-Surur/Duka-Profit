import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Tag, X } from 'lucide-react';
import { formatCurrency } from '../utils/api';
import { bargainOk, canBargain } from '../utils/discount';

// "Change price" on a cart line. `onChange` gets the agreed price per unit,
// null while the text can't be used, or undefined to go back to the normal price.
export default function BargainPrice({ item, onChange }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  if (item.bargain === undefined) {
    if (!canBargain(item)) return null;
    return (
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        aria-label={t('bargainFor', { name: item.productName })}
        onClick={() => { setText(String(item.sellingPrice)); onChange(item.sellingPrice); }}
        style={{ padding: '2px 6px', marginTop: 4, fontSize: 12, minHeight: 28 }}
      >
        <Tag size={12} style={{ marginRight: 4 }} /> {t('bargainChange')}
      </button>
    );
  }
  const wrong = !bargainOk(item);
  return (
    <div style={{ marginTop: 6 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          autoFocus
          className={`form-input ${wrong ? 'error' : ''}`}
          aria-label={t('bargainFor', { name: item.productName })}
          aria-invalid={wrong || undefined}
          value={text}
          onFocus={(e) => e.target.select()}
          onChange={(e) => {
            const next = e.target.value.replace(',', '.');
            if (!/^\d*(\.\d{0,2})?$/.test(next)) return;
            setText(next);
            onChange(Number(next) > 0 ? Number(next) : null);
          }}
          style={{ width: 100, height: 30, minHeight: 0, padding: '2px 6px', fontWeight: 700, fontSize: 13 }}
        />
        <button type="button" className="btn btn-ghost btn-sm" aria-label={t('bargainCancel')} title={t('bargainCancel')} onClick={() => onChange(undefined)} style={{ padding: '4px 6px', height: 28 }}>
          <X size={14} />
        </button>
      </div>
      <p role={wrong ? 'alert' : undefined} style={{ fontSize: 12, margin: '4px 0 0', color: wrong ? 'var(--danger-700)' : 'var(--text-muted)' }}>
        {t('bargainRange', { lowest: formatCurrency(item.lowestPrice ?? item.sellingPrice), normal: formatCurrency(item.sellingPrice) })}
      </p>
    </div>
  );
}
