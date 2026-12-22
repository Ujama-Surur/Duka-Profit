import { formatCurrency } from '../utils/api';
import { formatForeign } from '../utils/currencyUtils';

// A local price with its foreign equivalent, e.g. "88,000 SSP" and "≈ 20.00 USD".
// `rateInfo` comes from useExchangeRate(); without it only the local price shows.
export default function DualPrice({ amount, rateInfo, inline = false }) {
  const foreign = rateInfo && Number(amount) > 0
    ? formatForeign(Number(amount) / rateInfo.rate, rateInfo.foreign)
    : null;
  return (
    <>
      {formatCurrency(amount, rateInfo?.local)}
      {foreign && (
        <span
          title={`At 1 ${rateInfo.foreign} = ${rateInfo.rate.toLocaleString('en-US')} ${rateInfo.local}`}
          style={{
            display: inline ? 'inline' : 'block',
            marginLeft: inline ? 6 : 0,
            fontSize: '11.5px',
            fontWeight: 600,
            color: 'var(--text-muted)',
            whiteSpace: 'nowrap',
          }}
        >
          ≈ {foreign}
        </span>
      )}
    </>
  );
}
