import { TrendingUp, PackageCheck, WifiOff, ShoppingCart } from 'lucide-react';
import styles from '../pages/Auth.module.css';

// Right-hand panel on the sign-in / sign-up pages: what the product does,
// with a small illustrative profit card.
const POINTS = [
  { icon: TrendingUp, title: 'Real profit, every day', text: 'Cost and selling price on every sale, so you see what you actually earned.' },
  { icon: PackageCheck, title: 'Stock that counts itself', text: 'Sales update stock instantly, with alerts before you run out.' },
  { icon: WifiOff, title: 'Works when the network doesn’t', text: 'Keep selling offline; sales sync when you reconnect.' },
];

export default function AuthShowcase({ headline = 'Know your profit, not just your sales.' }) {
  return (
    <aside className={styles.authDecor} aria-label="About Duka Profit">
      <div className={styles.decorBg} aria-hidden="true" />
      <div className={styles.showcase}>
        <p className={styles.eyebrow}>Built for East African shops</p>
        <h2 className={styles.showcaseTitle}>{headline}</h2>

        <div className={styles.previewCard} aria-hidden="true">
          <div className={styles.previewTop}>
            <span className={styles.previewLabel}>Today’s profit</span>
            <span className={styles.previewChange}>▲ 12%</span>
          </div>
          <div className={styles.previewValue}>
            48,500<span>RWF</span>
          </div>
          <div className={styles.previewBars}>
            {[38, 52, 44, 61, 57, 72, 86].map((h, i) => (
              <span key={i} style={{ height: `${h}%` }} />
            ))}
          </div>
          <div className={styles.previewSale}>
            <span className={styles.previewSaleIcon}><ShoppingCart size={14} /></span>
            <span>Sugar 1kg × 3</span>
            <strong>+900 RWF</strong>
          </div>
        </div>

        <ul className={styles.points}>
          {POINTS.map(({ icon: Icon, title, text }) => (
            <li key={title}>
              <span className={styles.pointIcon}><Icon size={17} /></span>
              <div>
                <strong>{title}</strong>
                <p>{text}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}
