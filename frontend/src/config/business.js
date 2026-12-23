// Details shown on the Privacy Policy and Terms pages.
// FILL THESE IN BEFORE LAUNCH. While any value is null, both pages show a
// "draft" notice so nobody mistakes them for the final version.
export const business = {
  legalName: 'Ireme store Ltd', // must match the registration certificate exactly
  address: 'Musanze, Rwanda',
  effectiveDate: null,   // set to the launch date once the text is legally reviewed, e.g. '1 February 2027'
  refundPolicy:
    'You can ask for a full refund within 7 days of paying, as long as you have not used any paid feature since your plan started. ' +
    'Email us with your transaction ID. After 7 days, or once you have used a paid feature, payments are not refundable unless the law says otherwise.',
  supportEmail: 'support@dukaprofit.com', // must be a mailbox someone reads
};

export const legalDetailsMissing = Object.values(business).some((value) => !value);
