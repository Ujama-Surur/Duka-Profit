import { useEffect, useState } from 'react';
import api from './api';

// Used until the shop makes its own list on the Categories & Units page
const DEFAULT_UNITS = ['pieces', 'box', 'kg', 'whole sack', 'liter', 'meter', 'pack'];

// Unit names to choose from. `current` is always one of them, so a form shows
// the unit it will really save.
export function useUnitNames(current) {
  const [own, setOwn] = useState([]);
  useEffect(() => {
    let stale = false;
    api.get('/unit-types').then(({ data }) => !stale && setOwn(data.map((u) => u.name))).catch(() => {});
    return () => { stale = true; };
  }, []);
  const names = own.length ? own : DEFAULT_UNITS;
  return names.includes(current) || !current ? names : [current, ...names];
}
