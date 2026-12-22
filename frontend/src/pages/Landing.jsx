import { Link } from 'react-router-dom';
import { business } from '../config/business';
import Logo from '../components/common/Logo';
import styles from './Landing.module.css';
import { BarChart3, Package, DollarSign, Smartphone, Lock, Zap } from 'lucide-react';

export default function Landing() {
  const features = [
    {
      icon: <BarChart3 size={40} color="var(--green-primary)" />,
      title: 'Sales Tracking',
      description: 'Track your daily sales and monitor business performance with real-time analytics.'
    },
    {
      icon: <Package size={40} color="var(--green-primary)" />,
      title: 'Inventory Management',
      description: 'Manage your products, track stock levels, and get alerts when items run low.'
    },
    {
      icon: <DollarSign size={40} color="var(--green-primary)" />,
      title: 'Profit Analytics',
      description: 'Understand your profit margins and identify your most profitable products.'
    },
    {
      icon: <Smartphone size={40} color="var(--green-primary)" />,
      title: 'Mobile Friendly',
      description: 'Access your business data from anywhere with our responsive mobile design.'
    },
    {
      icon: <Lock size={40} color="var(--green-primary)" />,
      title: 'Secure Data',
      description: 'Each shop sees only its own records, and passwords are never stored as plain text.'
    },
    {
      icon: <Zap size={40} color="var(--green-primary)" />,
      title: 'Works Offline',
      description: 'Keep selling when the internet drops. Sales sync when you reconnect.'
    }
  ];

  return (
    <div className={styles.landingContainer}>
      {/* Header */}
      <header className={styles.header}>
        <nav className={styles.nav}>
          <div className={styles.navBrand}>
            <Logo size="medium" tone="dark" />
          </div>
          <div className={styles.navActions}>
            <Link to="/login" className={styles.btnSecondary}>
              Sign In
            </Link>
            <Link to="/register" className={styles.btnPrimary}>
              Get Started Free
            </Link>
          </div>
        </nav>
      </header>

      {/* Hero Section */}
      <section className={styles.hero}>
        <div className={styles.heroContent}>
          <h1 className={styles.heroTitle}>
            Manage Your Small Business with Confidence
          </h1>
          <p className={styles.heroSubtitle}>
            The simplest way to track sales, manage inventory, and grow your profit. 
            Designed specifically for small businesses in East Africa.
          </p>
          <div className={styles.heroActions}>
            <Link to="/register" className={styles.btnPrimaryLarge}>
              Get Started Free
            </Link>
            <Link to="/login" className={styles.btnSecondaryLarge}>
              Sign In to Account
            </Link>
          </div>
        </div>
        <div className={styles.heroImage}>
          <div className={styles.dashboardPreview}>
            <div className={styles.previewHeader}>
              <div className={styles.previewStats}>
                <div className={styles.stat}>
                  <span className={styles.statNumber}>12,450</span>
                  <span className={styles.statLabel}>Today's Sales</span>
                </div>
                <div className={styles.stat}>
                  <span className={styles.statNumber}>89</span>
                  <span className={styles.statLabel}>Products</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Features Section */}
      <section className={styles.features}>
        <div className={styles.container}>
          <h2 className={styles.sectionTitle}>Everything You Need to Grow</h2>
          <p className={styles.sectionSubtitle}>
            Powerful features designed for small business success
          </p>
          <div className={styles.featuresGrid}>
            {features.map((feature, index) => (
              <div key={index} className={styles.featureCard}>
                <div className={styles.featureIcon}>{feature.icon}</div>
                <h3 className={styles.featureTitle}>{feature.title}</h3>
                <p className={styles.featureDescription}>{feature.description}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* CTA Section */}
      <section className={styles.cta}>
        <div className={styles.container}>
          <h2 className={styles.ctaTitle}>Ready to Transform Your Business?</h2>
          <p className={styles.ctaSubtitle}>
            Start free with up to 30 products. No card required.
          </p>
          <div className={styles.ctaActions}>
            <Link to="/register" className={styles.btnPrimaryLarge}>
              Get Started Free
            </Link>
            <Link to="/login" className={styles.btnSecondaryLarge}>
              Sign In
            </Link>
          </div>
        </div>
      </section>

      {/* Footer */}
      <footer className={styles.footer}>
        <div className={styles.container}>
          <div className={styles.footerContent}>
            <div className={styles.footerBrand}>
              <Logo size="medium" tone="dark" />
              <p className={styles.footerDescription}>
                Empowering small businesses across East Africa with simple, powerful tools.
              </p>
            </div>
            <div className={styles.footerLinks}>
              <div className={styles.linkGroup}>
                <h4>Product</h4>
                <Link to="/pricing">Pricing</Link>
                <Link to="/register">Create account</Link>
              </div>
              <div className={styles.linkGroup}>
                <h4>Support</h4>
                <a href={`mailto:${business.supportEmail}`}>Contact us</a>
              </div>
              <div className={styles.linkGroup}>
                <h4>Legal</h4>
                <Link to="/privacy">Privacy Policy</Link>
                <Link to="/terms">Terms of Service</Link>
              </div>
            </div>
          </div>
          <div className={styles.footerBottom}>
            <p>&copy; {new Date().getFullYear()} Duka Profit. All rights reserved.</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
