// Builds the desktop installer. The app window and the license check both use
// the one server address in package.json ("dukaDesktop.apiUrl").
const { spawnSync } = require('child_process');
const path = require('path');

const root = path.join(__dirname, '..');
const apiUrl = process.env.DUKA_API_URL || require('../package.json').dukaDesktop?.apiUrl;

let url;
try {
  url = new URL(apiUrl);
} catch {
  url = null;
}
if (!url || url.protocol !== 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
  console.error(`"${apiUrl}" can't be used in an installer: customers' computers need your public https:// address.`);
  console.error('Set dukaDesktop.apiUrl in package.json.');
  process.exit(1);
}
if (process.env.DUKA_API_URL && process.env.DUKA_API_URL !== require('../package.json').dukaDesktop?.apiUrl) {
  console.error('DUKA_API_URL differs from dukaDesktop.apiUrl in package.json; the installed app would use two servers.');
  process.exit(1);
}

const run = (command, cwd, env = {}) => {
  const { status } = spawnSync(command, { cwd, shell: true, stdio: 'inherit', env: { ...process.env, ...env } });
  if (status !== 0) process.exit(status || 1);
};

console.log(`Building the desktop app for ${url.origin}`);
run('npm run build', path.join(root, 'frontend'), { VITE_API_URL: apiUrl });
if (!process.argv.includes('--no-installer')) run('npx electron-builder', root);
