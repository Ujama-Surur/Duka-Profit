import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// Progressive Web App: installable, opens offline, updates on the user's terms.
// Data is not cached by the service worker: the app keeps its own offline copy
// (localforage) and queues sales, so /api, /socket.io and /uploads always go
// to the network.
const pwa = VitePWA({
  registerType: 'prompt',
  injectRegister: false, // registered from src/components/PwaManager.jsx
  includeAssets: ['favicon.svg', 'favicon-32x32.png', 'favicon-64x64.png', 'apple-touch-icon.png'],
  manifest: {
    id: './',
    name: 'Duka Profit',
    short_name: 'Duka Profit',
    description: 'Point of sale, stock and profit tracking for small shops',
    lang: 'en',
    start_url: './',
    scope: './',
    display: 'standalone',
    display_override: ['standalone', 'minimal-ui'],
    orientation: 'any',
    background_color: '#f7f8f7',
    theme_color: '#103B3A',
    categories: ['business', 'finance', 'productivity'],
    icons: [
      { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    // HashRouter: deep links live after "#/"
    shortcuts: [
      { name: 'New sale', short_name: 'Sell', url: './#/checkout', icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }] },
      { name: 'Products', short_name: 'Products', url: './#/products', icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }] },
      { name: 'Dashboard', short_name: 'Dashboard', url: './#/dashboard', icons: [{ src: 'pwa-192x192.png', sizes: '192x192' }] },
    ],
  },
  workbox: {
    // Precache the whole built app (all lazy-loaded pages too) so it opens offline
    globPatterns: ['**/*.{js,css,html,png,jpg,jpeg,svg,ico,woff2,webmanifest}'],
    // The app's languages (en, rw, sw, fr) only need the Latin font subsets
    globIgnores: ['**/sample-products.csv', '**/*-{cyrillic,cyrillic-ext,greek,greek-ext,vietnamese}-*.woff2'],
    maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
    navigateFallback: 'index.html',
    navigateFallbackDenylist: [/^\/api\//, /^\/socket\.io\//, /^\/uploads\//],
    cleanupOutdatedCaches: true,
    // A new version waits until the user clicks "Update" (no reload mid-sale)
    skipWaiting: false,
    clientsClaim: false,
  },
  devOptions: {
    enabled: false,
  },
});

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiProxyTarget = env.VITE_API_PROXY_TARGET || env.VITE_API_URL || 'http://127.0.0.1:5000';

  return {
    // Electron loads the built app via `file://.../dist/index.html`,
    // so we need relative asset URLs (not `/assets/...`) to avoid white screens.
    base: './',
    plugins: [react(), pwa],
    // Always resolve a single React instance. Two copies (e.g. after the dev
    // dependency cache is re-optimized mid-session) crash with
    // "Cannot read properties of null (reading 'useState')".
    resolve: {
      dedupe: ['react', 'react-dom'],
    },
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'react-router-dom'],
    },
    server: {
      host: true,
      port: 5173,
      proxy: {
        '/api': {
          target: apiProxyTarget,
          changeOrigin: true,
        },
        '/socket.io': {
          target: apiProxyTarget,
          changeOrigin: true,
          ws: true,
        },
      },
    },
    build: {
      outDir: 'dist',
      emptyOutDir: true,
    },
  };
});
