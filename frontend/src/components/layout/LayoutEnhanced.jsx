import { useState, useEffect, useCallback } from 'react';
import { NavLink, useNavigate, useLocation, Outlet } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from '../../context/AuthContext';
import { syncPendingOperations } from '../../utils/api';
import { startLivePrices } from '../../utils/livePrices';
import Logo from '../common/Logo';
import NotificationsSimple from '../NotificationsSimple';
import SyncProblems from '../SyncProblems';
import WorkerSwitcher from '../WorkerSwitcher';
import WorkerLock from '../WorkerLock';
import ShiftBar from '../ShiftBar';
import { useCurrentWorker } from '../../utils/workers';
import { useInstallPrompt } from '../../utils/pwaInstall';
import styles from './LayoutEnhanced.module.css';
import {
  TrendingUp,
  ShoppingCart,
  Package,
  Download,
  BarChart2,
  Lock,
  Settings,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PlusSquare,
  Receipt,
  FileText,
  Layers,
  Archive,
  DollarSign,
  ClipboardList,
  Crown,
  ShieldAlert,
  RefreshCw,
  WifiOff,
  CreditCard,
  LayoutGrid,
  Users,
  HandCoins,
} from 'lucide-react';

const ICON = 18;

const NAV_SECTIONS = [
  {
    title: 'Point of Sale',
    key: 'pos',
    items: [
      { path: '/checkout', icon: ShoppingCart, key: 'checkout', premiumOnly: true, badge: 'POS' },
      { path: '/stock-in', icon: PlusSquare, key: 'stockIn', premiumOnly: true },
      { path: '/sales', icon: Receipt, key: 'sales' },
      { path: '/debts', icon: HandCoins, key: 'debts', premiumOnly: true },
    ],
  },
  {
    title: 'Inventory',
    key: 'inventory',
    items: [
      { path: '/products', icon: Package, key: 'products' },
      { path: '/stock', icon: Archive, key: 'stock' },
      { path: '/inventory-orders', icon: FileText, key: 'inventoryOrders', feature: 'STOCK_IN' },
      { path: '/categories-units', icon: Layers, key: 'categoriesUnits' },
      { path: '/import-products', icon: Download, key: 'importProducts' },
    ],
  },
  {
    title: 'Financials & Reports',
    key: 'analytics',
    items: [
      { path: '/dashboard', icon: TrendingUp, key: 'dashboard' },
      { path: '/finance', icon: DollarSign, key: 'finance', feature: 'FINANCE' },
      { path: '/pricing/review', icon: ShieldAlert, key: 'priceReview', currencyOnly: true, badge: 'FX' },
      { path: '/pricing/rates', icon: RefreshCw, key: 'exchangeRates', currencyOnly: true },
      { path: '/reports', icon: BarChart2, key: 'reports', feature: 'PROFIT_REPORTS' },
      { path: '/daily-report', icon: ClipboardList, key: 'dailyCashReport' },
    ],
  },
  {
    title: 'Settings & Admin',
    key: 'management',
    items: [
      { path: '/workers', icon: Users, key: 'workers', premiumOnly: true },
      { path: '/subscription', icon: Crown, key: 'subscription', badge: 'PRO' },
      { path: '/my-payments', icon: CreditCard, key: 'myPayments' },
      { path: '/admin', icon: Lock, key: 'admin', adminOnly: true },
      { path: '/settings', icon: Settings, key: 'settings' },
    ],
  },
];

const ALL_ITEMS = NAV_SECTIONS.flatMap((s) => s.items);

// Worker mode: selling only
const WORKER_SECTIONS = [
  { ...NAV_SECTIONS[0], items: NAV_SECTIONS[0].items.filter((i) => ['/checkout', '/sales', '/debts'].includes(i.path)) },
];

const isTypingTarget = (el) =>
  el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);

const LayoutEnhanced = () => {
  const { t } = useTranslation();
  const { user, logout, hasEntitlement, isSubscriptionActive, workerMode } = useAuth();
  const currentWorker = useCurrentWorker();
  const locked = workerMode && !currentWorker;
  const navigate = useNavigate();
  const location = useLocation();

  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('duka_sidebar_collapsed') === '1');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const { canInstall, install } = useInstallPrompt();

  // Lets floating UI (install/update cards) clear the mobile bottom tab bar
  useEffect(() => {
    document.body.dataset.tabbar = '1';
    return () => { delete document.body.dataset.tabbar; };
  }, []);

  const isAdmin = user?.role === 'admin';
  const hasPremiumAccess = isAdmin || isSubscriptionActive || hasEntitlement('CHECKOUT');
  // Same rule as CurrencyProtectionRoute in App.jsx, so the lock icon matches access
  const hasCurrencyAccess =
    isAdmin || isSubscriptionActive || hasEntitlement('CURRENCY_PROTECTION') || hasEntitlement('CHECKOUT');

  // Where "Quick Sale" / F2 go: the POS for paid plans, the simple sales page otherwise
  const saleRoute = hasPremiumAccess ? '/checkout' : '/sales';

  const planLabel = workerMode
    ? t('workerMode')
    : isAdmin
    ? 'Administrator'
    : user?.subscription?.plan?.name || (isSubscriptionActive ? 'Pro plan' : 'Free plan');

  const current = ALL_ITEMS.find((i) => location.pathname.startsWith(i.path));
  const pageTitle = current ? t(current.key) : 'Duka Profit';

  // F2 opens the POS from anywhere; Esc closes the mobile drawer
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'F2') {
        e.preventDefault();
        navigate(saleRoute);
      } else if (e.key === 'Escape') {
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, saleRoute]);

  // Close the drawer whenever the route changes
  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const handleOnline = async () => {
      setIsOnline(true);
      await syncPendingOperations();
    };
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Reload prices on open screens when a rate changes on any device
  useEffect(() => startLivePrices(), []);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((c) => {
      localStorage.setItem('duka_sidebar_collapsed', c ? '0' : '1');
      return !c;
    });
  }, []);

  const handleLogout = async () => {
    let result = await logout();
    if (!result.loggedOut) {
      const ok = window.confirm(
        `${result.pending} sale(s) made offline have not reached the server yet.\n\n` +
        'They stay saved on this device and upload the next time you sign in here. Log out anyway?'
      );
      if (!ok) return;
      result = await logout({ force: true });
    }
    navigate('/login');
  };

  const initials = (user?.name || 'U')
    .split(' ')
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const tabs = workerMode ? [
    { path: saleRoute, icon: ShoppingCart, label: t(saleRoute === '/sales' ? 'sales' : 'checkout'), primary: true },
    ...(saleRoute === '/sales' ? [] : [{ path: '/sales', icon: Receipt, label: t('sales') }]),
    { path: '/debts', icon: HandCoins, label: t('debts') },
  ] : [
    { path: '/dashboard', icon: TrendingUp, label: t('dashboard') },
    hasPremiumAccess
      ? { path: '/sales', icon: Receipt, label: t('sales') }
      : { path: '/stock', icon: Archive, label: 'Stock' },
    { path: saleRoute, icon: ShoppingCart, label: hasPremiumAccess ? t('checkout') : t('sales'), primary: true },
    { path: '/products', icon: Package, label: t('products') },
  ];

  return (
    <>
    {workerMode && <WorkerLock locked={locked} />}
    {/* Locked: nothing under the lock screen can be clicked or typed in */}
    <div className={styles.shell} inert={locked ? '' : undefined}>
      <aside
        className={`${styles.sidebar} ${collapsed ? styles.collapsed : ''} ${drawerOpen ? styles.open : ''}`}
        aria-label="Main navigation"
      >
        <NavLink to={workerMode ? '/checkout' : '/dashboard'} className={styles.brand} aria-label="Duka Profit home">
          <span className={styles.brandMark}>
            <Logo size="small" tone="dark" showText={false} />
          </span>
          {!collapsed || drawerOpen ? (
            <span>
              <div className={styles.brandName}>Duka Profit</div>
              <div className={styles.brandTag}>Smart Retail POS</div>
            </span>
          ) : null}
        </NavLink>

        <nav className={styles.nav}>
          {(workerMode ? WORKER_SECTIONS : NAV_SECTIONS).map((section) => {
            const items = section.items.filter((item) => !item.adminOnly || isAdmin);
            if (!items.length) return null;
            return (
              <div key={section.key} className={styles.section}>
                <div className={styles.sectionRule} aria-hidden="true" />
                <p className={styles.sectionTitle}>{section.title}</p>
                {items.map((item) => {
                  const Icon = item.icon;
                  const label = t(item.key);
                  const locked =
                    (item.premiumOnly && !hasPremiumAccess) ||
                    (item.currencyOnly && !hasCurrencyAccess) ||
                    (item.feature && !isAdmin && !isSubscriptionActive && !hasEntitlement(item.feature));
                  return (
                    <NavLink
                      key={item.path}
                      to={item.path}
                      data-label={label}
                      aria-label={collapsed ? `${label}${locked ? ' (upgrade required)' : ''}` : undefined}
                      className={({ isActive }) => `${styles.navItem} ${isActive ? styles.active : ''}`}
                    >
                      <span className={styles.navIcon}>
                        <Icon size={ICON} strokeWidth={2} />
                        {locked && <Lock size={10} className={styles.lockDot} aria-hidden="true" />}
                      </span>
                      <span className={styles.navLabel}>{label}</span>
                      {item.badge && !locked && <span className={styles.navBadge}>{item.badge}</span>}
                      {locked && <Lock size={13} className={styles.navLock} aria-label="Upgrade required" />}
                    </NavLink>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className={styles.sidebarFooter}>
          <div className={styles.avatar} aria-hidden="true">{initials}</div>
          <div className={styles.userMeta}>
            <div className={styles.userName}>{user?.name || 'Store owner'}</div>
            <div className={styles.userPlan}>{planLabel}</div>
          </div>
          {/* Signing back in takes the owner's password, so a worker can't log out */}
          {!workerMode && (
            <button
              type="button"
              className={styles.iconBtnDark}
              onClick={handleLogout}
              aria-label={t('logout')}
              title={t('logout')}
            >
              <LogOut size={16} />
            </button>
          )}
        </div>
      </aside>

      {drawerOpen && <div className={styles.backdrop} onClick={() => setDrawerOpen(false)} aria-hidden="true" />}

      <main className={styles.main}>
        <header className={styles.topbar}>
          <div className={styles.topLeft}>
            {/* Mobile: open drawer. Desktop: collapse sidebar. */}
            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => (window.matchMedia('(max-width: 768px)').matches ? setDrawerOpen(true) : toggleCollapsed())}
              aria-label="Toggle navigation menu"
              aria-expanded={drawerOpen}
            >
              <span className={styles.hideMobile} style={{ display: 'grid' }}>
                {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
              </span>
              <span className={styles.showMobileIcon}>
                <Menu size={18} />
              </span>
            </button>
            <div className={styles.titleBlock}>
              <div className={styles.pageTitle}>{pageTitle}</div>
              <div className={styles.storeName}>{user?.storeName || user?.name || 'Duka Store'}</div>
            </div>
          </div>

          <div className={styles.topRight}>
            {isOnline ? (
              <span className={`${styles.status} ${styles.hideMobile}`} role="status">
                <span className="pulse-green" aria-hidden="true" />
                Online
              </span>
            ) : (
              <span className={`${styles.status} ${styles.statusOffline}`} role="status">
                <WifiOff size={13} aria-hidden="true" />
                Offline
              </span>
            )}

            {canInstall && (
              <button
                type="button"
                className={`btn btn-secondary btn-sm ${styles.installBtn}`}
                onClick={install}
                title="Install Duka Profit on this device"
                aria-label="Install app"
              >
                <Download size={15} aria-hidden="true" />
                <span className={styles.hideMobile}>Install app</span>
              </button>
            )}

            {(hasPremiumAccess || workerMode) && <WorkerSwitcher />}

            <SyncProblems />

            {!workerMode && <NotificationsSimple />}

            <button
              type="button"
              onClick={() => navigate(saleRoute)}
              className={`btn btn-primary btn-sm ${styles.quickSale} ${styles.hideMobile}`}
              title="Quick Sale (F2)"
            >
              <ShoppingCart size={15} />
              Quick Sale
              <kbd>F2</kbd>
            </button>
          </div>
        </header>

        <div className={styles.content}>
          <div className={styles.contentInner}>
            {(hasPremiumAccess || workerMode) && ['/checkout', '/sales', '/debts'].includes(location.pathname) && <ShiftBar />}
            <Outlet />
          </div>
        </div>
      </main>

      <nav className={styles.tabbar} aria-label="Quick navigation" style={workerMode ? { gridTemplateColumns: `repeat(${tabs.length}, 1fr)` } : undefined}>
        {tabs.map(({ path, icon: Icon, label, primary }) => (
          <NavLink
            key={path}
            to={path}
            className={({ isActive }) => `${styles.tab} ${isActive ? styles.tabActive : ''}`}
          >
            {primary ? (
              <span className={styles.tabPrimary}>
                <Icon size={21} />
              </span>
            ) : (
              <Icon size={20} />
            )}
            <span>{label}</span>
          </NavLink>
        ))}
        {!workerMode && (
          <button type="button" className={styles.tab} onClick={() => setDrawerOpen(true)} aria-label="More pages">
            <LayoutGrid size={20} />
            <span>More</span>
          </button>
        )}
      </nav>
    </div>
    </>
  );
};

export default LayoutEnhanced;
