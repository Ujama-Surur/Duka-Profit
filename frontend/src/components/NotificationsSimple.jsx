import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import api, { formatCurrency } from '../utils/api';
import { Bell, AlertTriangle, Zap, Package, Clock, Ban, Megaphone, PartyPopper, Hourglass, TrendingDown, TrendingUp, HandCoins, Archive } from 'lucide-react';

// Text and target page of each alert type. A type this version doesn't know
// falls back to the server's English message.
const ALERT_TYPES = {
  low_stock: { text: 'alertLowStock', page: '/products' },
  expiring: { text: 'alertExpiring', page: '/products' },
  expired: { text: 'alertExpired', page: '/products' },
  running_out: { text: 'alertRunningOut', page: '/products' },
  profit_down: { text: 'alertProfitDown', page: '/dashboard' },
  profit_up: { text: 'alertProfitUp', page: '/dashboard' },
  credit_overdue: { text: 'alertCreditOverdue', page: '/finance' },
  slow_moving: { text: 'alertSlowMoving', page: '/products' },
};

// Only these pop up as a toast; the other alerts wait in the bell
const TOAST_TYPES = ['low_stock', 'expiring', 'expired'];

const SEVERITY = {
  critical: { label: 'alertCritical', border: 'var(--red)', background: 'rgba(239, 68, 68, 0.1)' },
  warning: { label: 'alertWarning', border: 'var(--yellow-primary)', background: 'rgba(250, 204, 21, 0.1)' },
  info: { label: 'alertInfo', border: 'var(--green-primary)', background: 'rgba(16, 185, 129, 0.1)' },
};

const alertText = (t, alert) => {
  const known = ALERT_TYPES[alert.type];
  return known ? t(known.text, { n: alert.count, ...alert.params }) : alert.message;
};

const alertDetail = (t, { type, params }) => {
  if (type === 'profit_down' || type === 'profit_up') {
    return t('alertProfitDetail', {
      current: formatCurrency(Math.round(params.current)),
      previous: formatCurrency(Math.round(params.previous)),
    });
  }
  if (type === 'credit_overdue') {
    return t('alertCreditDetail', { amount: formatCurrency(Math.round(params.amount)) });
  }
  return null;
};

const rowDetail = (t, type, row) => {
  switch (type) {
    case 'low_stock': return t('alertStockOf', { stock: row.currentStock, threshold: row.threshold });
    case 'expiring': return t('alertDaysLeft', { days: row.daysUntil });
    case 'expired': return t('expired');
    case 'running_out': return row.daysLeft < 1 ? t('alertUnderOneDay') : t('alertDaysLeft', { days: row.daysLeft });
    case 'slow_moving': return t('alertStockLeft', { stock: row.stock });
    default: return '';
  }
};

// Alert messages already shown as a toast during this session
const shownAlertToasts = new Set();

const NotificationsSimple = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [alerts, setAlerts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showDetails, setShowDetails] = useState(false);

  useEffect(() => {
    console.log('🔔 Simple Notifications component mounted');
    loadNotifications();
    // Check notifications every 5 minutes
    const interval = setInterval(loadNotifications, 5 * 60 * 1000);
    return () => clearInterval(interval);
  }, []);

  const loadNotifications = async () => {
    try {
      console.log('🔔 Loading notifications...');
      const { data } = await api.get('/notifications/alerts');
      console.log('🔔 Notifications data:', data);
      setAlerts(data.alerts || []);
      
      // Show toast notifications for critical alerts
      if (data.alerts) {
        data.alerts.forEach(alert => {
          if (!TOAST_TYPES.includes(alert.type)) return;
          // Toast each distinct alert once per session, not on every poll
          if (shownAlertToasts.has(alert.message)) return;
          shownAlertToasts.add(alert.message);
          if (alert.severity === 'critical') {
            toast.error(alertText(t, alert), {
              duration: 5000,
              icon: <AlertTriangle size={18} color="#EF4444" />
            });
          } else if (alert.severity === 'warning') {
            toast(alertText(t, alert), {
              duration: 4000,
              icon: <Zap size={18} color="#FACC15" />
            });
          }
        });
      }
    } catch (error) {
      console.error('Failed to load notifications:', error);
      setAlerts([]);
    } finally {
      setLoading(false);
    }
  };

  const getSeverityIcon = (type) => {
    switch (type) {
      case 'low_stock': return <Package size={18} />;
      case 'expiring': return <Clock size={18} />;
      case 'expired': return <Ban size={18} style={{ color: 'var(--red)' }} />;
      case 'running_out': return <Hourglass size={18} />;
      case 'profit_down': return <TrendingDown size={18} style={{ color: 'var(--red)' }} />;
      case 'profit_up': return <TrendingUp size={18} style={{ color: 'var(--green-primary)' }} />;
      case 'credit_overdue': return <HandCoins size={18} />;
      case 'slow_moving': return <Archive size={18} />;
      default: return <Megaphone size={18} />;
    }
  };

  const handleBellClick = () => {
    console.log('🔔 Bell clicked, current state:', showDetails);
    setShowDetails(!showDetails);
  };

  const handleBackdropClick = (e) => {
    if (e.target === e.currentTarget) {
      setShowDetails(false);
    }
  };

  return (
    <>
      <div style={{ position: 'relative', display: 'inline-block' }}>
        <button
          type="button"
          aria-label={`${t('notifications')}${alerts.length ? ` (${alerts.length})` : ""}`}
          aria-expanded={showDetails}
          style={{
            position: 'relative',
            cursor: 'pointer',
            padding: '8px',
            borderRadius: '8px',
            transition: 'all 0.2s',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: showDetails ? 'var(--bg)' : 'transparent',
            border: showDetails ? '1px solid var(--border)' : 'none'
          }}
          onClick={handleBellClick}
          title={t('notifications')}
        >
          <span style={{ display: 'flex', alignItems: 'center', color: 'var(--text-muted)' }}><Bell size={20} /></span>
          {alerts.length > 0 && (
            <span style={{
              position: 'absolute',
              top: '4px',
              right: '4px',
              background: 'var(--red)',
              color: 'white',
              fontSize: '10px',
              fontWeight: '600',
              padding: '2px 5px',
              borderRadius: '50%',
              minWidth: '16px',
              height: '16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              lineHeight: '1'
            }}>
              {alerts.length}
            </span>
          )}
        </button>
      </div>

      {/* In <body>: the header's blur would otherwise position the panel
          against the header and cut off its top */}
      {showDetails && createPortal(
        <>
          <div 
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              background: 'rgba(0, 0, 0, 0.3)',
              zIndex: 999
            }}
            onClick={handleBackdropClick}
          />
          <div style={{
            position: 'fixed',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            background: 'var(--bg-card)',
            border: '1px solid var(--border)',
            borderRadius: '12px',
            boxShadow: '0 10px 40px rgba(0,0,0,0.15)',
            width: '90%',
            maxWidth: '400px',
            maxHeight: '70vh',
            overflow: 'hidden',
            zIndex: 1000
          }}>
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              padding: '16px 20px',
              borderBottom: '1px solid var(--border)',
              background: 'var(--bg)'
            }}>
              <h3 style={{ fontSize: '16px', fontWeight: '700', color: 'var(--text)', margin: 0 }}>
                {t('notifications')}
              </h3>
              <button 
                onClick={() => setShowDetails(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  fontSize: '20px',
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                  padding: '4px',
                  borderRadius: '4px',
                  transition: 'all 0.2s'
                }}
                onMouseOver={(e) => e.target.style.background = 'var(--border)'}
                onMouseOut={(e) => e.target.style.background = 'transparent'}
              >
                ×
              </button>
            </div>

            <div style={{ maxHeight: '50vh', overflowY: 'auto' }}>
              {alerts.length === 0 ? (
                <div style={{ 
                  padding: '40px 20px', 
                  textAlign: 'center',
                  color: 'var(--text-muted)'
                }}>
                  <div style={{ color: 'var(--green-primary)', marginBottom: '16px', display: 'flex', justifyContent: 'center' }}><PartyPopper size={48} /></div>
                  <p style={{ margin: 0, fontSize: '14px' }}>{t('noNotifications')}</p>
                </div>
              ) : (
                alerts.map((alert, index) => {
                  const severity = SEVERITY[alert.severity] || SEVERITY.warning;
                  const detail = alertDetail(t, alert);
                  const rows = alert.products || alert.items || [];
                  const page = ALERT_TYPES[alert.type]?.page;
                  return (
                  <div 
                    key={index} 
                    style={{
                      padding: '16px 20px',
                      borderBottom: '1px solid var(--border)',
                      transition: 'all 0.2s',
                      borderLeft: `4px solid ${severity.border}`,
                      backgroundColor: index % 2 === 0 ? 'var(--bg)' : 'transparent'
                    }}
                  >
                    <div style={{ width: '100%' }}>
                      <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', marginBottom: '8px' }}>
                        <span style={{ fontSize: '20px', flexShrink: 0, marginTop: '2px' }}>
                          {getSeverityIcon(alert.type)}
                        </span>
                        <div style={{ flex: 1 }}>
                          <p style={{ 
                            fontSize: '14px', 
                            fontWeight: '600', 
                            color: 'var(--text)', 
                            lineHeight: '1.4',
                            margin: '0 0 8px 0'
                          }}>
                            {alertText(t, alert)}
                          </p>
                          {detail && (
                            <p style={{ fontSize: '13px', color: 'var(--text-muted)', lineHeight: '1.4', margin: '0 0 8px 0' }}>
                              {detail}
                            </p>
                          )}
                          <span style={{
                            fontSize: '12px',
                            color: 'var(--text-muted)',
                            fontWeight: '500',
                            padding: '4px 8px',
                            background: severity.background,
                            borderRadius: '4px',
                            display: 'inline-block'
                          }}>
                            {t(severity.label)}
                          </span>
                        </div>
                        {page && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            style={{ flexShrink: 0 }}
                            onClick={() => {
                              navigate(page);
                              setShowDetails(false);
                            }}
                          >
                            {t('alertView')}
                          </button>
                        )}
                      </div>
                      
                      {rows.length > 0 && (
                        <div style={{ marginTop: '12px', paddingLeft: '32px' }}>
                          {rows.slice(0, 3).map((product, pIndex) => (
                            <div key={pIndex} style={{ 
                              display: 'flex', 
                              justifyContent: 'space-between', 
                              alignItems: 'center', 
                              padding: '6px 0', 
                              fontSize: '12px',
                              borderBottom: pIndex < Math.min(2, rows.length - 1) ? '1px solid var(--border)' : 'none'
                            }}>
                              <span style={{ 
                                color: 'var(--text)', 
                                fontWeight: '500', 
                                flex: 1, 
                                whiteSpace: 'nowrap', 
                                overflow: 'hidden', 
                                textOverflow: 'ellipsis' 
                              }}>
                                {product.name}
                              </span>
                              <span style={{ 
                                color: 'var(--text-muted)', 
                                fontWeight: '600', 
                                flexShrink: 0,
                                marginLeft: '8px'
                              }}>
                                {rowDetail(t, alert.type, product)}
                              </span>
                            </div>
                          ))}
                          {rows.length > 3 && (
                            <div style={{ 
                              fontSize: '12px', 
                              color: 'var(--text-muted)', 
                              fontStyle: 'italic', 
                              padding: '8px 0 0 0',
                              textAlign: 'center'
                            }}>
                              {t('alertMore', { n: rows.length - 3 })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                  );
                })
              )}
            </div>
          </div>
        </>,
        document.body
      )}
    </>
  );
};

export default NotificationsSimple;
