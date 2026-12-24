import { formatCurrency, formatDate, formatTime } from './api';
import { escapeHtml } from './escapeHtml';

// The text of a payment receipt, the same on screen, on paper and in the PDF.
// Rows are [label, value, strong].
export function receiptText(payment, user, t) {
  const known = payment.owedAfter !== undefined && payment.owedAfter !== null;
  return {
    shop: user?.storeName || 'Duka Profit',
    header: user?.receiptHeader || '',
    title: t('debtReceipt'),
    number: t('debtReceiptNo', { no: payment.key.slice(-8).toUpperCase() }),
    date: `${formatDate(payment.at)} ${formatTime(payment.at)}`,
    rows: [
      [t('debtCustomer'), `${payment.customerName || ''}${payment.customerPhone ? ` (${payment.customerPhone})` : ''}`],
      payment.workerName && [t('debtTakenBy'), payment.workerName],
      [t('debtMethod'), t(`workerPay_${payment.method}`)],
      known && [t('debtBefore'), formatCurrency(Math.round((payment.owedAfter + payment.amount) * 100) / 100)],
      [t('debtAmount'), formatCurrency(payment.amount), true],
      known && [t('debtLeft'), formatCurrency(payment.owedAfter), true],
    ].filter(Boolean),
    footer: user?.receiptFooter || t('debtReceiptThanks'),
  };
}

// false when the browser blocked the window
export function printPaymentReceipt(r) {
  const win = window.open('', '_blank');
  if (!win) return false;
  // The print page can't reach back into the app (and its stored login)
  win.opener = null;
  win.document.write(`<!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8">
        <title>${escapeHtml(r.number)}</title>
        <style>
          body { font-family: Arial, sans-serif; padding: 20px; max-width: 400px; margin: 0 auto; overflow-wrap: anywhere; }
          h1, h2, p { text-align: center; margin: 0 0 6px; }
          h1 { color: #103B3A; }
          h2 { font-size: 16px; }
          p { color: #666; font-size: 12px; white-space: pre-line; }
          table { width: 100%; border-collapse: collapse; margin: 16px 0 24px; }
          td { padding: 8px 0; border-bottom: 1px solid #ddd; vertical-align: top; font-size: 14px; }
          td:first-child { white-space: nowrap; }
          td + td { text-align: right; padding-left: 12px; }
          .strong td { font-weight: bold; font-size: 16px; }
        </style>
      </head>
      <body>
        <h1>${escapeHtml(r.shop)}</h1>
        ${r.header ? `<p>${escapeHtml(r.header)}</p>` : ''}
        <h2>${escapeHtml(r.title)}</h2>
        <p>${escapeHtml(r.number)}<br>${escapeHtml(r.date)}</p>
        <table>${r.rows.map(([label, value, strong]) => `<tr${strong ? ' class="strong"' : ''}><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`).join('')}</table>
        <p>${escapeHtml(r.footer)}</p>
      </body>
    </html>`);
  win.document.close();
  win.print();
  return true;
}

export async function savePaymentReceipt(r, key) {
  const { jsPDF } = await import('jspdf');
  const doc = new jsPDF();
  let y = 20;
  const centre = (text, size, color, bold) => {
    doc.setFontSize(size);
    doc.setTextColor(...color);
    doc.setFont(undefined, bold ? 'bold' : 'normal');
    const lines = doc.splitTextToSize(text, 160);
    doc.text(lines, 105, y, { align: 'center' });
    y += lines.length * size * 0.42 + 3;
  };
  const grey = [100, 100, 100];
  centre(r.shop, 20, [16, 59, 58]);
  if (r.header) centre(r.header, 10, grey);
  centre(r.title, 14, [0, 0, 0], true);
  centre(r.number, 10, grey);
  centre(r.date, 10, grey);
  y += 6;
  doc.setDrawColor(200);
  for (const [label, value, strong] of r.rows) {
    doc.setFontSize(strong ? 13 : 11);
    doc.setTextColor(0);
    doc.setFont(undefined, strong ? 'bold' : 'normal');
    const lines = doc.splitTextToSize(value, 90);
    doc.text(label, 35, y);
    doc.text(lines, 175, y, { align: 'right' });
    y += lines.length * 5.5;
    doc.line(35, y - 2, 175, y - 2);
    y += 5;
  }
  y += 8;
  centre(r.footer, 10, grey);
  doc.save(`payment_${key.slice(-8)}.pdf`);
}
