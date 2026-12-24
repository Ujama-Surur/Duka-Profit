import { Suspense, lazy, useEffect, useState } from "react";
import { Toaster } from "react-hot-toast";
import { Coins } from "lucide-react";
import {
  HashRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";
import { AuthProvider, useAuth } from "./context/AuthContext";
import "./i18n/index.js";
import "./index.css";

import ActivationScreen from "./components/ActivationScreen";
import PwaManager from "./components/PwaManager";
import ErrorBoundary from "./components/ErrorBoundary";
import Layout from "./components/layout/LayoutEnhanced";
import Landing from "./pages/Landing";
import Login from "./pages/Login";
import Register from "./pages/Register";
import ResetPassword from "./pages/ResetPassword";
import UpgradePremiumScreen from "./components/UpgradePremiumScreen";

const Dashboard = lazy(() => import("./pages/Dashboard"));
const Products = lazy(() => import("./pages/Products"));
const ImportProducts = lazy(() => import("./pages/ImportProducts"));
const Sales = lazy(() => import("./pages/Sales"));
const StockIn = lazy(() => import("./pages/StockIn"));
const Checkout = lazy(() => import("./pages/Checkout"));
const RemoteScanner = lazy(() => import("./pages/RemoteScanner"));
const Reports = lazy(() => import("./pages/Reports"));
const DailyReport = lazy(() => import("./pages/DailyReport"));
const Settings = lazy(() => import("./pages/Settings"));
const Workers = lazy(() => import("./pages/Workers"));
const Debts = lazy(() => import("./pages/Debts"));
const Admin = lazy(() => import("./pages/Admin"));
const InventoryOrders = lazy(() => import("./pages/InventoryOrders"));
const CategoriesUnits = lazy(() => import("./pages/CategoriesUnits"));
const Stock = lazy(() => import("./pages/Stock"));
const Finance = lazy(() => import("./pages/Finance"));
const Privacy = lazy(() => import("./pages/Legal").then((m) => ({ default: m.Privacy })));
const Terms = lazy(() => import("./pages/Legal").then((m) => ({ default: m.Terms })));
const Pricing = lazy(() => import("./pages/Pricing"));
const Subscription = lazy(() => import("./pages/Subscription"));
const MyPayments = lazy(() => import("./pages/MyPayments"));
const PaymentVerify = lazy(() => import("./pages/PaymentVerify"));
const PriceReview = lazy(() => import("./pages/PriceReview"));
const ExchangeRates = lazy(() => import("./pages/ExchangeRates"));

// The only pages of a device in worker mode (the API refuses the rest too)
const WORKER_PAGES = ["/checkout", "/sales", "/debts"];

function ProtectedRoute({ children }) {
  const { user, loading, workerMode } = useAuth();
  const { pathname } = useLocation();
  if (loading) return <LoadingScreen />;
  if (!user) return <Navigate to="/login" replace />;
  if (workerMode && !WORKER_PAGES.includes(pathname)) return <Navigate to="/checkout" replace />;
  return children;
}

function PublicRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingScreen />;
  if (user) return <Navigate to="/dashboard" replace />;
  return children;
}

function AdminRoute({ children }) {
  const { user, loading } = useAuth();
  if (loading) return <LoadingScreen />;
  if (!user || user.role !== "admin") {
    return <Navigate to="/dashboard" replace />;
  }
  return children;
}

function PremiumRoute({ children }) {
  const { user, loading, isSubscriptionActive, hasEntitlement } = useAuth();
  if (loading) return <LoadingScreen />;
  if (!user) return <Navigate to="/login" replace />;
  // Allow if user is admin, has active legacy license, or has active SaaS subscription / checkout entitlement
  if (user.role !== "admin" && !isSubscriptionActive && !hasEntitlement("CHECKOUT")) {
    return <UpgradePremiumScreen />;
  }
  return children;
}

// Pro-only page guarded by one entitlement (the API enforces the same rule)
function FeatureRoute({ feature, title, description, children }) {
  const { user, loading, isSubscriptionActive, hasEntitlement } = useAuth();
  if (loading) return <LoadingScreen />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== "admin" && !isSubscriptionActive && !hasEntitlement(feature)) {
    return <UpgradePremiumScreen title={title} description={description} />;
  }
  return children;
}

function CurrencyProtectionRoute({ children }) {
  const { user, loading, isSubscriptionActive, hasEntitlement } = useAuth();
  if (loading) return <LoadingScreen />;
  if (!user) return <Navigate to="/login" replace />;
  if (user.role !== "admin" && !isSubscriptionActive && !hasEntitlement("CURRENCY_PROTECTION") && !hasEntitlement("CHECKOUT")) {
    return <UpgradePremiumScreen />;
  }
  return children;
}

function LoadingScreen() {
  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        background: "var(--bg)",
      }}
    >
      <div style={{ color: 'var(--green-primary)' }}><Coins size={56} /></div>
      <div className="spinner" />
      <p
        style={{
          color: "var(--text-muted)",
          fontFamily: "var(--font-display)",
          fontWeight: 600,
        }}
      >
        Loading Duka Profit...
      </p>
    </div>
  );
}

export default function App() {
  const [licenseLoading, setLicenseLoading] = useState(true);
  const [requiresActivation, setRequiresActivation] = useState(false);
  const [activationNotice, setActivationNotice] = useState('');

  useEffect(() => {
    let mounted = true;
    const checkStartupLicense = async () => {
      try {
        if (window.electronAPI?.getStartupLicenseStatus) {
          const status = await window.electronAPI.getStartupLicenseStatus();
          if (!mounted) return;
          setRequiresActivation(Boolean(status?.requiresActivation));
          setActivationNotice(status?.message || '');
        }
      } catch (error) {
        // Failed to check license - continue anyway
      } finally {
        if (mounted) setLicenseLoading(false);
      }
    };
    checkStartupLicense();
    return () => {
      mounted = false;
    };
  }, []);

  if (licenseLoading) return <LoadingScreen />;

  if (requiresActivation) {
    return (
      <ActivationScreen
        notice={activationNotice}
        onActivated={() => {
          window.location.hash = '#/login';
          setRequiresActivation(false);
        }}
      />
    );
  }

  return (
    <ErrorBoundary>
      <AuthProvider>
        <HashRouter>
          <Suspense fallback={<LoadingScreen />}>
            <Routes>
              <Route path="/landing" element={<Landing />} />
              <Route path="/pricing" element={<Pricing />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/terms" element={<Terms />} />
              <Route
                path="/login"
                element={
                  <PublicRoute>
                    <Login />
                  </PublicRoute>
                }
              />
              <Route
                path="/register"
                element={
                  <PublicRoute>
                    <Register />
                  </PublicRoute>
                }
              />
              <Route
                path="/reset-password/:token"
                element={
                  <PublicRoute>
                    <ResetPassword />
                  </PublicRoute>
                }
              />
              <Route path="/remote-scanner" element={<RemoteScanner />} />
              <Route
                path="/payment-verify"
                element={
                  <ProtectedRoute>
                    <PaymentVerify />
                  </ProtectedRoute>
                }
              />

              {/* Authenticated Layout */}
              <Route
                element={
                  <ProtectedRoute>
                    <Layout />
                  </ProtectedRoute>
                }
              >
                <Route path="/dashboard" element={<Dashboard />} />
                <Route path="/products" element={<Products />} />
                <Route path="/stock" element={<Stock />} />
                <Route path="/finance" element={
                  <FeatureRoute feature="FINANCE" title="Unlock the Financial Ledger" description="Track expenses, credit sales and cash flow in one ledger with our Pro subscription.">
                    <Finance />
                  </FeatureRoute>
                } />
                <Route path="/inventory-orders" element={
                  <FeatureRoute feature="STOCK_IN" title="Unlock Inventory Orders" description="Create purchase orders and receive stock straight into inventory with our Pro subscription.">
                    <InventoryOrders />
                  </FeatureRoute>
                } />
                <Route path="/categories-units" element={<CategoriesUnits />} />
                <Route path="/import-products" element={<ImportProducts />} />
                <Route path="/sales" element={<Sales />} />
                <Route path="/stock-in" element={
                  <PremiumRoute>
                    <StockIn />
                  </PremiumRoute>
                } />
                <Route path="/checkout" element={
                  <PremiumRoute>
                    <Checkout />
                  </PremiumRoute>
                } />
                <Route path="/reports" element={
                  <FeatureRoute feature="PROFIT_REPORTS" title="Unlock Profit Reports" description="See revenue, cost and profit by day, week, month and year, with CSV and PDF export, on our Pro subscription.">
                    <Reports />
                  </FeatureRoute>
                } />
                <Route path="/daily-report" element={<DailyReport />} />
                <Route path="/pricing/review" element={
                  <CurrencyProtectionRoute>
                    <PriceReview />
                  </CurrencyProtectionRoute>
                } />
                <Route path="/pricing/rates" element={
                  <CurrencyProtectionRoute>
                    <ExchangeRates />
                  </CurrencyProtectionRoute>
                } />
                <Route path="/subscription" element={<Subscription />} />
                <Route path="/my-payments" element={<MyPayments />} />
                <Route path="/settings" element={<Settings />} />
                <Route path="/debts" element={
                  <FeatureRoute feature="CHECKOUT" title="Unlock Customer Debts" description="See what each customer still owes and record part payments with our Pro subscription.">
                    <Debts />
                  </FeatureRoute>
                } />
                <Route path="/workers" element={
                  <FeatureRoute feature="CHECKOUT" title="Unlock Workers" description="Give each worker a PIN and see who made every sale with our Pro subscription.">
                    <Workers />
                  </FeatureRoute>
                } />
                <Route
                  path="/admin"
                  element={
                    <AdminRoute>
                      <Admin />
                    </AdminRoute>
                  }
                />
                <Route index element={<Navigate to="/dashboard" replace />} />
              </Route>

              {/* Fallback to landing */}
              <Route path="/" element={<Landing />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </HashRouter>

        {/* Install prompt + "new version" notice (web build only) */}
        <PwaManager />

        <Toaster
          position="top-right"
          toastOptions={{
            duration: 3500,
            style: {
              background: "#fff",
              color: "var(--text)",
              fontFamily: "var(--font-display)",
              fontWeight: 600,
              fontSize: "14px",
              borderRadius: "12px",
              boxShadow: "var(--shadow-lg)",
              border: "1px solid var(--border)",
              padding: "12px 16px",
            },
            success: {
              iconTheme: { primary: "#059669", secondary: "#fff" },
            },
            error: {
              iconTheme: { primary: "#EF4444", secondary: "#fff" },
            },
          }}
        />
      </AuthProvider>
    </ErrorBoundary>
  );
}
