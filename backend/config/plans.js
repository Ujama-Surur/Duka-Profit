/**
 * DukaProfit Subscription Plans & Manual Payment Configuration
 * All prices in Rwandan Francs (RWF).
 * You can edit plans, prices, durations, and features here directly.
 */

const plans = [
  {
    id: 'monthly',
    slug: 'monthly',
    name: 'Monthly Pro',
    price: 5000,
    currency: 'RWF',
    durationDays: 30,
    description: 'Full point-of-sale checkout, barcode scanning, and instant profit calculations.',
    popular: true,
    features: [
      'Unlimited products & categories',
      'High-speed POS Checkout & receipt printing',
      'Barcode scanner & mobile pairing',
      'Real-time gross profit & margin reports',
      'Daily/Monthly financial analytics',
      'PDF & CSV report exports',
    ],
  },
  {
    id: 'quarterly',
    slug: 'quarterly',
    name: 'Quarterly Pro',
    price: 12000,
    currency: 'RWF',
    durationDays: 90,
    description: '3 months of complete Pro access with 20% discount for growing businesses.',
    popular: false,
    badge: 'Save 3,000 RWF',
    features: [
      'All Monthly Pro features included',
      'Save 3,000 RWF (20% discount)',
      '3 months uninterrupted access',
      'Priority customer support',
    ],
  },
  {
    id: 'yearly',
    slug: 'yearly',
    name: 'Annual VIP',
    price: 35000,
    currency: 'RWF',
    durationDays: 365,
    description: 'Full year of unlimited Duka Profit features at the lowest price per month.',
    popular: false,
    badge: 'Best Value (40% OFF)',
    features: [
      'All Monthly Pro features for 1 full year',
      'Save over 40% compared with paying monthly',
      '12 months uninterrupted access',
      'Priority customer support',
    ],
  },
];

/**
 * Payment instructions for manual Mobile Money transfer.
 *
 * The placeholder numbers are only used outside production. In production a
 * network whose env vars are missing is returned as null (shown to customers
 * as unavailable), so nobody is ever told to send money to a placeholder code
 * that may belong to a stranger.
 */
const DEV_PLACEHOLDERS = {
  MOMO_PAY_CODE: '055123',
  MOMO_RECIPIENT_NAME: 'DUKA PROFIT LTD',
  AIRTEL_MONEY_PHONE: '+250730000000',
  AIRTEL_RECIPIENT_NAME: 'DUKA PROFIT LTD',
};

const setting = (name) => {
  const value = (process.env[name] || '').trim();
  if (value) return value;
  return process.env.NODE_ENV === 'production' ? '' : DEV_PLACEHOLDERS[name];
};

const getPaymentInstructions = () => {
  // A merchant Pay Code, or a personal MoMo number (they are dialled differently).
  // The Pay Code wins if both are set.
  const momoPhone = process.env.MOMO_PAY_CODE?.trim() ? '' : (process.env.MOMO_PHONE || '').trim();
  const momoCode = momoPhone ? '' : setting('MOMO_PAY_CODE');
  const airtelPhone = setting('AIRTEL_MONEY_PHONE');
  return {
    currency: 'RWF',
    momo: momoCode
      ? {
          network: 'MTN Mobile Money',
          codeType: 'MoMo Pay Code',
          code: momoCode,
          accountName: setting('MOMO_RECIPIENT_NAME') || 'DUKA PROFIT',
          ussdGuide: '*182*8*1*CODE*AMOUNT#',
        }
      : momoPhone
      ? {
          network: 'MTN Mobile Money',
          codeType: 'MoMo Number',
          phone: momoPhone,
          accountName: setting('MOMO_RECIPIENT_NAME') || 'DUKA PROFIT',
          ussdGuide: '*182*1*1*PHONE*AMOUNT#',
        }
      : null,
    airtel: airtelPhone
      ? {
          network: 'Airtel Money',
          codeType: 'Airtel Money Number',
          phone: airtelPhone,
          accountName: setting('AIRTEL_RECIPIENT_NAME') || 'DUKA PROFIT',
          ussdGuide: '*182*1*1*PHONE*AMOUNT#',
        }
      : null,
  };
};

if (process.env.NODE_ENV === 'production') {
  const { momo, airtel } = getPaymentInstructions();
  if (!momo && !airtel) {
    console.warn('Manual payments are disabled: set MOMO_PAY_CODE or MOMO_PHONE, and/or AIRTEL_MONEY_PHONE, in backend/.env.');
  }
}

module.exports = {
  plans,
  getPaymentInstructions,
};
