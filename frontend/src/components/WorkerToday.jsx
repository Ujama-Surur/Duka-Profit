import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import api, { formatCurrency } from '../utils/api';
import { useCurrentWorker } from '../utils/workers';

// What the worker who is selling sold today. `refresh` changes after a sale.
export default function WorkerToday({ refresh }) {
  const { t } = useTranslation();
  const worker = useCurrentWorker();
  const [today, setToday] = useState(null);

  useEffect(() => {
    setToday((prev) => (prev?.workerId === worker?._id ? prev : null));
    if (!worker) return undefined;
    let stale = false;
    api.get(`/workers/today/${worker._id}`)
      .then(({ data }) => !stale && setToday({ ...data, workerId: worker._id }))
      .catch(() => {}); // offline: keep the last figures
    return () => { stale = true; };
  }, [worker?._id, refresh]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!today) return null;
  return (
    <p className="page-subtitle" style={{ fontWeight: 700, color: 'var(--text)' }}>
      {t('workerToday', { n: today.sales, amount: formatCurrency(today.revenue) })}
    </p>
  );
}
