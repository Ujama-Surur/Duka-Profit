import React from 'react';
import styles from './Logo.module.css';

const D_PATH =
  'M92 151h70c64 0 104 42 104 105s-40 105-104 105H92V151zm42 39v132h27c40 0 62-25 62-66s-22-66-62-66h-27z';
const P_PATH =
  'M280 151h65c49 0 76 27 76 69s-27 69-76 69h-23v72h-42V151zm42 38v62h22c23 0 34-11 34-31s-11-31-34-31h-22z';

/**
 * Duka Profit logo: the DP mark, with the name next to it unless showText is false.
 * tone="dark" is for dark backgrounds: no tile behind the mark, white name.
 * The same artwork is in public/favicon.svg; keep the two in step.
 */
const Logo = ({ size = 'medium', tone = 'light', className = '', showText = true }) => {
  const onDark = tone === 'dark';
  const letters = (
    <>
      <path fill="#FFFFFF" fillRule="evenodd" d={D_PATH} />
      <path fill="#65E5B5" fillRule="evenodd" d={P_PATH} />
    </>
  );

  return (
    <div
      className={`${styles.logo} ${styles[size]} ${onDark ? styles.onDark : ''} ${className}`}
      role="img"
      aria-label="Duka Profit"
    >
      {onDark ? (
        <svg className={styles.mark} viewBox="86 86 341 341" aria-hidden="true">{letters}</svg>
      ) : (
        <svg className={styles.mark} viewBox="0 0 512 512" aria-hidden="true">
          <rect width="512" height="512" rx="108" fill="#103B3A" />
          <g transform="translate(-41.54 -40.96) scale(1.16)">{letters}</g>
        </svg>
      )}
      {showText && <span className={styles.logoText} aria-hidden="true">Duka Profit</span>}
    </div>
  );
};

export default Logo;
