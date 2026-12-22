// Where the Socket.IO server lives.
// - VITE_SOCKET_URL wins if set.
// - In production with an absolute VITE_API_URL (e.g. Electron pointing at a
//   server), use that host without the /api suffix. A relative "/api" must NOT
//   be passed to io(): socket.io would treat it as a namespace.
// - Otherwise use the page's own origin (Vite proxies /socket.io in dev; the
//   hosted build is served by the backend itself).
export function getSocketUrl() {
  const explicit = import.meta.env.VITE_SOCKET_URL;
  if (explicit) return explicit;

  const apiUrl = import.meta.env.VITE_API_URL;
  if (import.meta.env.PROD && apiUrl && /^https?:\/\//.test(apiUrl)) {
    return apiUrl.replace(/\/api\/?$/, '');
  }

  if (window.location.protocol.startsWith('http')) return window.location.origin;
  return 'http://localhost:5000';
}
