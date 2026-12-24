import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readQty, sellsInParts } from '../utils/quantity';

// Quantity field. Takes 0.5 or 0,5 for products sold by weight, volume or
// length, and whole numbers for the rest. `onChange` gets a valid number, or
// null while the text can't be used, so nothing wrong is sold by accident.
export default function QtyInput({ value, unitType, onChange, className = 'form-input', invalid, ...props }) {
  const { t } = useTranslation();
  const parts = sellsInParts(unitType);
  const [text, setText] = useState(String(value ?? ''));

  // Follow changes made elsewhere (+ and − buttons), not our own typing
  useEffect(() => {
    if (value !== null && value !== undefined) setText((old) => (readQty(old, unitType) === value ? old : String(value)));
  }, [value, unitType]);

  const wrong = invalid || readQty(text, unitType) === null;
  return (
    <input
      {...props}
      type="text"
      inputMode={parts ? 'decimal' : 'numeric'}
      autoComplete="off"
      className={`${className} ${wrong ? 'error' : ''}`}
      aria-invalid={wrong || undefined}
      title={wrong ? t(parts ? 'qtyInvalid' : 'qtyWholeOnly') : undefined}
      value={text}
      onFocus={(e) => e.target.select()}
      onChange={(e) => {
        const next = e.target.value.replace(',', '.');
        if (!/^\d*(\.\d{0,3})?$/.test(next)) return; // at most 3 decimals
        setText(next);
        onChange(readQty(next, unitType));
      }}
    />
  );
}
