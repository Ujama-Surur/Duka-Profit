import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import toast from 'react-hot-toast';
import { Banknote } from 'lucide-react';
import { formatDate, formatTime } from '../utils/api';
import { endShift, startShift, useShift } from '../utils/shifts';
import { setCurrentWorker, useCurrentWorker } from '../utils/workers';
import CashCountModal from './CashCountModal';

// Above the selling pages: start or end the shift of whoever is selling.
// Shifts are optional; selling works without one.
export default function ShiftBar() {
  const { t } = useTranslation();
  const worker = useCurrentWorker();
  const { shift, othersOpen } = useShift(worker?._id);
  const [counting, setCounting] = useState(false);
  const close = useCallback(() => setCounting(false), []);

  if (!worker) return null;

  const start = async (cash) => {
    const result = await startShift(worker._id, cash);
    toast.success(t(result === 'already' ? 'shiftAlreadyOpen' : 'shiftStarted'));
  };
  const end = async (cash, note) => {
    const already = await endShift(worker._id, cash, note);
    if (already) toast(t('shiftAlreadyEnded'));
    else toast.success(t('shiftEnded'));
    setCurrentWorker(null); // in worker mode this locks the screen
  };

  return (
    <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 14px', marginBottom: 16 }}>
      <Banknote size={18} aria-hidden="true" style={{ color: shift ? 'var(--green-primary)' : 'var(--text-muted)' }} />
      <span style={{ flex: '1 1 160px', fontSize: 14, fontWeight: 600 }}>
        {shift
          ? t('shiftSince', { time: `${formatDate(shift.openedAt)}, ${formatTime(shift.openedAt)}` })
          : t('shiftNone')}
      </span>
      <button type="button" className={`btn btn-sm ${shift ? 'btn-outline' : 'btn-primary'}`} onClick={() => setCounting(true)}>
        {t(shift ? 'shiftEnd' : 'shiftStart')}
      </button>

      {counting && (shift ? (
        <CashCountModal title={t('shiftEnd')} hint={t('shiftEndHint')} withNote onSave={end} onClose={close} />
      ) : (
        <CashCountModal
          title={t('shiftStart')}
          hint={othersOpen.length ? t('shiftOthersOpen', { names: othersOpen.join(', ') }) : t('shiftStartHint')}
          onSave={start}
          onClose={close}
        />
      ))}
    </div>
  );
}
