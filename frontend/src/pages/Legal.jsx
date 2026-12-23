import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import Logo from '../components/common/Logo';
import { business, legalDetailsMissing } from '../config/business';
import styles from './Legal.module.css';

const company = business.legalName || 'Duka Profit';
const contact = <a href={`mailto:${business.supportEmail}`}>{business.supportEmail}</a>;

function LegalPage({ title, children }) {
  useEffect(() => { window.scrollTo(0, 0); }, [title]);

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <Link to="/landing" aria-label="Duka Profit home"><Logo size="small" /></Link>
        <nav className={styles.nav} aria-label="Legal pages">
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
        </nav>
      </header>
      <main className={styles.content}>
        {legalDetailsMissing && (
          <p className={styles.draft} role="note">
            <strong>Draft.</strong> This page is not final and is not in force yet.
          </p>
        )}
        <h1>{title}</h1>
        {business.effectiveDate && <p className={styles.date}>In effect from {business.effectiveDate}</p>}
        {children}
        <h2>Contact</h2>
        <p>
          {company}{business.address ? `, ${business.address}` : ''}. Email: {contact}
        </p>
      </main>
    </div>
  );
}

export function Privacy() {
  return (
    <LegalPage title="Privacy Policy">
      <p>
        This policy explains what information {company} collects when you use the Duka Profit
        app, why we need it and the choices you have.
      </p>

      <h2>What we collect</h2>
      <ul>
        <li><strong>Your account:</strong> name, email address, phone number if you give it, and your password. The password is stored only as a one-way hash, so we cannot read it.</li>
        <li><strong>Your shop records:</strong> products, prices, stock, sales, expenses, orders and settings.</li>
        <li><strong>Your customers:</strong> the names and phone numbers you choose to record, for example on credit sales.</li>
        <li><strong>Subscription payments:</strong> the payer's name and phone number, amount, network, transaction ID and any payment screenshot you upload. We never ask for your Mobile Money PIN.</li>
        <li><strong>Technical information:</strong> IP address, a device identifier for licence checks, and records of important account and payment actions.</li>
      </ul>
      <p>When you scan barcodes, the camera picture is read on your device. We receive only the barcode number.</p>

      <h2>How we use it</h2>
      <ul>
        <li>To run the app and keep your shop records available on your devices.</li>
        <li>To check payments and manage your subscription.</li>
        <li>To send password resets and messages about your account.</li>
        <li>To prevent fraud, fix problems and answer support requests.</li>
      </ul>
      <p>We do not sell your information or your customers' information.</p>

      <h2>Your customers' information</h2>
      <p>
        You decide which customer details to record, and we store them for you. Record only what
        you need, tell your customers why, and correct or remove their details when they ask.
      </p>

      <h2>Who else handles it</h2>
      <p>
        We use service providers for hosting, database storage, email and payment processing. They
        handle information only to provide those services, and some may store it outside Rwanda.
        We may also share information when the law requires it.
      </p>

      <h2>Information on your device</h2>
      <p>
        The app keeps your sign-in and a copy of your shop records in your browser or desktop app,
        so you can keep selling offline. Sign out on shared devices.
      </p>

      <h2>How long we keep it</h2>
      <p>
        We keep your information while your account is open. If you ask us to delete your account,
        we remove your account and shop records. Copies in backups are removed as old backups
        expire. We may keep payment records for longer where the law requires it.
      </p>

      <h2>Your choices</h2>
      <p>
        You can ask to see, correct, receive a copy of or delete your information, or object to how
        we use it. Email {contact}. You can also complain to the data protection authority in your
        country.
      </p>

      <h2>Changes</h2>
      <p>If we make an important change to this policy, we will tell you in the app or by email before it takes effect.</p>
    </LegalPage>
  );
}

export function Terms() {
  return (
    <LegalPage title="Terms of Service">
      <p>
        These terms are an agreement between you and {company} for the use of the Duka Profit app.
        By creating an account, you accept them.
      </p>

      <h2>Your account</h2>
      <ul>
        <li>Give correct details and keep your password private.</li>
        <li>You are responsible for what is done through your account, including by your staff.</li>
        <li>Tell us quickly if you think someone else has used it.</li>
      </ul>

      <h2>Plans and payment</h2>
      <ul>
        <li>The free plan has limits, including the number of products. Current plans and prices are on the <Link to="/pricing">Pricing page</Link>.</li>
        <li>Paid plans last for the period you buy. They do not renew or charge you automatically.</li>
        <li>For manual Mobile Money payments, your plan starts after we confirm the payment. Pay only the number or code shown in the app.</li>
        <li>When a paid plan ends, your account keeps your records and moves back to the free plan's limits.</li>
      </ul>

      <h2>Refunds</h2>
      <p>{business.refundPolicy}</p>

      <h2>Your records</h2>
      <p>
        Your shop records belong to you. You allow us to store and process them so the app can work.
        You are responsible for entering correct prices, stock and exchange rates, and for checking
        results before you rely on them.
      </p>

      <h2>Taxes and receipts</h2>
      <p>
        Duka Profit helps you keep records, but it is not tax or accounting advice. Its receipts are
        not official tax invoices. You must meet your own tax duties, including using an approved
        electronic invoicing system where the law requires one.
      </p>

      <h2>Fair use</h2>
      <p>
        Do not use the app for anything illegal, try to reach another shop's records, disrupt the
        service, share licence keys or submit false payment details. We may suspend an account that
        does.
      </p>

      <h2>Availability</h2>
      <p>
        We work to keep the app running, but we cannot promise it will never stop or have errors.
        Sales made offline are saved only on that device until it reconnects, so do not clear its
        data before they sync.
      </p>

      <h2>Our responsibility</h2>
      <p>
        As far as the law allows, we are not responsible for lost profit or indirect losses from
        using the app. Nothing here removes rights that the law says you must have.
      </p>

      <h2>Ending your account</h2>
      <p>You can stop using the app at any time and ask us to delete your account by emailing {contact}.</p>

      <h2>Changes and law</h2>
      <p>
        If we make an important change to these terms, we will tell you before it takes effect.
        These terms follow the laws of Rwanda.
      </p>
    </LegalPage>
  );
}
