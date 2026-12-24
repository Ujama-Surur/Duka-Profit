// A labelled number on a card
export default function Figure({ label, value, color }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{label}</div>
      <div style={{ fontWeight: 700, fontSize: 16, color, overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>{value}</div>
    </div>
  );
}
