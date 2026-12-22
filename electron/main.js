const { app, BrowserWindow, ipcMain, shell, protocol, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { getMachineId, getLegacyMachineId } = require('../utils/machineId');
const { loadLicense, saveLicense, clearLicense } = require('./utils/licenseStorage');

const isDev = process.env.NODE_ENV === 'development';

// The app is served from one fixed origin, app://duka. A random localhost
// port gave the page a new origin on every launch, so the saved login and the
// offline sales queue (both stored per origin) were lost at each restart.
const APP_SCHEME = 'app';
const APP_HOST = 'duka';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;
const DEV_ORIGIN = 'http://localhost:5173';

// How long the app keeps working when it can't reach the server to confirm
// the license (shops with unreliable internet).
const OFFLINE_GRACE_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

// The license server. It comes from the build (package.json "dukaDesktop.apiUrl")
// or the DUKA_API_URL environment variable, never from the web page, so a
// compromised page can't point license checks at a fake server.
function getApiBase() {
  let configured = process.env.DUKA_API_URL;
  // Running from source uses the local server, never the live one
  if (!configured && app.isPackaged) {
    try {
      configured = require('../package.json').dukaDesktop?.apiUrl;
    } catch {
      // no config
    }
  }
  const trimmed = String(configured || 'http://localhost:5000').replace(/\/+$/, '');
  return trimmed.endsWith('/api') ? trimmed : `${trimmed}/api`;
}

let mainWindow;
let startupLicenseStatus = { valid: false, requiresActivation: true, reason: 'missing', message: '' };

process.on('uncaughtException', (err) => console.error('Main process uncaughtException:', err));
process.on('unhandledRejection', (reason) => console.error('Main process unhandledRejection:', reason));

// ---------------------------------------------------------------- licensing

async function postJson(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    // non-JSON reply
  }
  return { status: res.status, data };
}

const isServerAnswer = (status) => status >= 400 && status < 500 && status !== 429;

async function activateOnServer(key, previousMachineId) {
  const machineId = getMachineId();
  const { status, data } = await postJson(`${getApiBase()}/license/activate`, {
    key,
    machineId,
    ...(previousMachineId && previousMachineId !== machineId ? { previousMachineId } : {}),
  });
  if (status === 200 && data?.success) {
    const saved = saveLicense({
      key,
      machineId,
      lastVerifiedAt: new Date().toISOString(),
      expiresAt: data.data?.expiresAt || null,
    });
    return { success: true, license: saved, message: data.message };
  }
  return { success: false, status, message: data?.message || 'Activation failed. Please try again.' };
}

function needsActivation(reason, message) {
  startupLicenseStatus = { valid: false, requiresActivation: true, reason, message };
  return startupLicenseStatus;
}

function licensed(reason, message = '') {
  startupLicenseStatus = { valid: true, requiresActivation: false, reason, message };
  return startupLicenseStatus;
}

function withinGrace(license) {
  const last = Date.parse(license.lastVerifiedAt || '');
  return Number.isFinite(last) && Date.now() - last < OFFLINE_GRACE_DAYS * DAY_MS && last <= Date.now() + DAY_MS;
}

/**
 * Confirms the saved license with the server at every start. Revoked,
 * expired or moved keys stop working; without internet the app keeps
 * working for OFFLINE_GRACE_DAYS after the last successful check.
 */
async function checkLicenseAtStartup() {
  const license = loadLicense();
  if (!license) return needsActivation('missing', '');

  const machineId = getMachineId();
  try {
    // Activation saved under another ID (the old hostname-based ID, or a
    // reinstalled OS): move the binding to this machine's current ID.
    if (license.machineId !== machineId) {
      const moved = await activateOnServer(license.key, license.machineId || getLegacyMachineId());
      if (moved.success) return licensed('rebound');
      if (moved.status && isServerAnswer(moved.status)) {
        return needsActivation('machine_mismatch', moved.message);
      }
      return withinGrace(license)
        ? licensed('offline_grace')
        : needsActivation('offline_too_long', 'Connect to the internet to confirm your license.');
    }

    const { status, data } = await postJson(`${getApiBase()}/license/verify`, {
      key: license.key,
      deviceId: machineId,
    });
    if (status === 200 && data?.valid) {
      saveLicense({ ...license, lastVerifiedAt: new Date().toISOString(), expiresAt: data.expiresAt || license.expiresAt });
      return licensed('valid');
    }
    if (isServerAnswer(status)) {
      clearLicense();
      return needsActivation('rejected', data?.message || 'This license is no longer valid.');
    }
  } catch (err) {
    console.warn('License check could not reach the server:', err.message);
  }

  // Server unreachable or failing: allow a limited offline period
  return withinGrace(license)
    ? licensed('offline_grace')
    : needsActivation('offline_too_long', 'Connect to the internet to confirm your license.');
}

// ---------------------------------------------------------------- app files

const distDir = path.join(__dirname, '../frontend/dist');

function registerAppProtocol() {
  protocol.handle(APP_SCHEME, (request) => {
    const url = new URL(request.url);
    if (url.host !== APP_HOST) return new Response('Not found', { status: 404 });

    let rel;
    try {
      rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
    } catch {
      return new Response('Bad request', { status: 400 });
    }
    const absPath = path.resolve(distDir, rel || 'index.html');
    if (absPath !== distDir && !absPath.startsWith(distDir + path.sep)) {
      return new Response('Forbidden', { status: 403 });
    }
    const file = fs.existsSync(absPath) && fs.statSync(absPath).isFile()
      ? absPath
      : path.join(distDir, 'index.html'); // client-side routes
    return net.fetch(pathToFileURL(file).toString());
  });
}

// ---------------------------------------------------------------- window

const isAppUrl = (url) => url.startsWith(`${APP_ORIGIN}/`) || (isDev && url.startsWith(`${DEV_ORIGIN}/`));

// Only web and mail links may leave the app. file:, ms-msdt:, search-ms: and
// other OS handlers are a known route to running code on Windows.
function openExternalSafely(url) {
  try {
    const { protocol: scheme } = new URL(url);
    if (scheme === 'https:' || scheme === 'http:' || scheme === 'mailto:') {
      shell.openExternal(url);
    }
  } catch {
    // not a URL
  }
}

function createWindow(startRoute) {
  const iconPath = path.join(distDir, 'icon.png');
  // DevTools only in unpackaged builds: in a shipped app they would let anyone
  // run code in the page with the user's session.
  const wantsDevTools = !app.isPackaged && (isDev || process.env.ELECTRON_DEVTOOLS === '1');

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    show: false,
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      devTools: wantsDevTools,
      preload: path.join(__dirname, 'preload.js'),
    },
  });

  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    console.error('Electron renderer process gone:', details);
  });

  // Receipts print through window.open('') + document.write: allow blank
  // windows (no preload, sandboxed). Everything else opens in the browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (!url || url === 'about:blank') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        },
      };
    }
    openExternalSafely(url);
    return { action: 'deny' };
  });

  // The app window itself never navigates away from the app
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      openExternalSafely(url);
    }
  });

  const base = isDev ? `${DEV_ORIGIN}/` : `${APP_ORIGIN}/index.html`;
  mainWindow.loadURL(`${base}#${startRoute}`);
  if (wantsDevTools) mainWindow.webContents.openDevTools();

  mainWindow.once('ready-to-show', () => mainWindow.show());
}

async function start() {
  const status = await checkLicenseAtStartup();
  createWindow(status.requiresActivation ? '/activate' : '/dashboard');
}

app.whenReady().then(() => {
  registerAppProtocol();
  start();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) start();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------------------------------------------------------------- IPC
// The page can ask for activation and read the result, but can't write the
// license file: only the main process saves it, after the server accepts it.

const fromAppWindow = (event) => isAppUrl(event.senderFrame?.url || '');

ipcMain.handle('get-startup-license-status', (event) => {
  if (!fromAppWindow(event)) return null;
  return startupLicenseStatus;
});

ipcMain.handle('activate-license', async (event, rawKey) => {
  if (!fromAppWindow(event)) return { success: false, message: 'Not allowed.' };
  const key = String(rawKey || '').trim().toUpperCase();
  if (!key || key.length > 100) return { success: false, message: 'Please enter a license key.' };
  try {
    const result = await activateOnServer(key);
    if (result.success) licensed('valid');
    return { success: result.success, message: result.message };
  } catch {
    return { success: false, message: 'Could not reach the server. Check your internet connection and try again.' };
  }
});
