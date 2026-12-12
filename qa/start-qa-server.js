// Starts the real backend against an isolated QA database on the same cluster.
// Usage: node start-qa-server.js <path-to-backend>
const path = require('path');
const fs = require('fs');
const backend = path.resolve(process.argv[2]);
const env = Object.fromEntries(
  fs.readFileSync(path.join(backend, '.env'), 'utf8')
    .split(/\r?\n/).filter(l => /^[A-Z_]+=/.test(l))
    .map(l => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)])
);
const u = new URL(env.MONGODB_URI);
u.pathname = '/duka-profit-qa';
process.env.MONGODB_URI = u.toString();
process.env.PORT = '5055';
process.env.NODE_ENV = 'development';
process.env.RATE_LIMIT_MAX = '100000';
process.chdir(backend);
require(path.join(backend, 'server.js'));
