const { contextBridge, ipcRenderer } = require('electron');

// Kept deliberately small. The page can ask the main process to activate a
// license key and read the startup license state; it can't write the license
// file or open arbitrary URLs.
contextBridge.exposeInMainWorld('electronAPI', {
  getStartupLicenseStatus: () => ipcRenderer.invoke('get-startup-license-status'),
  activateLicense: (key) => ipcRenderer.invoke('activate-license', key),
  platform: process.platform,
});
