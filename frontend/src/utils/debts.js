import api, { offlineData } from './api';

export const DEBT_METHODS = ['cash', 'momo', 'card', 'bank'];
const CACHE = 'customer_debts';

// What a credit sale still has open (same rule as backend/services/debtService.js)
export const owedOn = (sale) => (sale.paymentMethod === 'credit' && sale.paymentStatus !== 'paid'
  ? Math.max(0, Math.round(((sale.totalAmount || 0) - (sale.paidAmount || 0)) * 100) / 100)
  : 0);

// The list from the server, or the last one seen on this device ({ old: true })
export async function loadDebts() {
  try {
    const { data } = await api.get('/debts');
    await offlineData.set(CACHE, { totalOwed: data.totalOwed, customers: data.customers });
    return data;
  } catch (err) {
    const saved = err.response ? null : await offlineData.get(CACHE);
    return saved ? { ...saved, old: true } : { totalOwed: 0, customers: [], failed: true };
  }
}
