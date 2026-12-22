const nodemailer = require('nodemailer');

const sendEmail = async (options) => {
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    // Never print messages in production: they carry password-reset links
    // and license keys, and anyone who can read the logs could use them.
    if (process.env.NODE_ENV === 'production') {
      console.error('Email not sent: SMTP is not configured (set SMTP_HOST, SMTP_USER, SMTP_PASS).');
      throw new Error('Email service is not configured.');
    }
    // Local development: print the message instead of sending it
    console.log('===========================================================');
    console.log('📬 MOCK EMAIL SENT (SMTP NOT CONFIGURED)');
    console.log(`To: ${options.email}`);
    console.log(`Subject: ${options.subject}`);
    console.log(`Message:\n${options.message}`);
    console.log('===========================================================');
    return;
  }

  // Create transporter using SMTP credentials
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: process.env.SMTP_PORT || 587,
    secure: process.env.SMTP_PORT === '465', // true for 465, false for other ports
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
    // Don't hold a request open for minutes if the mail server is unreachable
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
  });

  const message = {
    from: `${process.env.FROM_NAME || 'Duka Profit'} <${process.env.FROM_EMAIL || process.env.SMTP_USER}>`,
    to: options.email,
    subject: options.subject,
    text: options.message,
    html: options.html || options.message.replace(/\n/g, '<br>'),
  };

  const info = await transporter.sendMail(message);
  console.log('Message sent: %s', info.messageId);
};

module.exports = sendEmail;
