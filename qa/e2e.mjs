// End-to-end API tests against the live QA backend (port 5055, isolated QA DB).
const BASE = process.env.QA_BASE || 'http://127.0.0.1:5055/api';
const results = [];
let pass = 0, fail = 0;

function check(name, cond, detail = '') {
  if (cond) { pass++; results.push(`PASS  ${name}`); }
  else { fail++; results.push(`FAIL  ${name}${detail ? '  -> ' + detail : ''}`); }
}

async function api(method, path, { token, body, raw, headers: extra } = {}) {
  const headers = { ...(extra || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined && !raw) headers['Content-Type'] = 'application/json';
  const t0 = performance.now();
  const res = await fetch(BASE + path, { method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  const ms = Math.round(performance.now() - t0);
  let data = null;
  const text = await res.text();
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data, ms };
}
const brief = r => `${r.status} ${JSON.stringify(r.data).slice(0, 180)}`;

const stamp = Date.now();
const pw = 'QaTest!2345';

// ---------- Health ----------
{
  const r = await api('GET', '/health');
  check('health endpoint returns ok', r.status === 200 && r.data.status === 'ok', brief(r));
}

// ---------- Auth ----------
const emailA = `qa.a.${stamp}@example.com`;
const emailB = `qa.b.${stamp}@example.com`;
let tokA, tokB, userA;
{
  const r = await api('POST', '/auth/register', { body: { name: 'QA User A', email: emailA, password: pw } });
  check('register user A -> 201 with token', r.status === 201 && r.data.token, brief(r));
  tokA = r.data.token; userA = r.data.user;
  check('register response does not leak password hash', userA && !('password' in userA), JSON.stringify(userA || {}).slice(0, 200));

  const rb = await api('POST', '/auth/register', { body: { name: 'QA User B', email: emailB, password: pw } });
  tokB = rb.data.token;
  check('register user B', rb.status === 201 && tokB, brief(rb));

  const dup = await api('POST', '/auth/register', { body: { name: 'Dup', email: emailA, password: pw } });
  check('duplicate email rejected (4xx)', dup.status >= 400 && dup.status < 500, brief(dup));

  const weak = await api('POST', '/auth/register', { body: { name: 'Weak', email: `w.${stamp}@example.com`, password: '1' } });
  check('weak password rejected', weak.status === 400, brief(weak));

  const badEmail = await api('POST', '/auth/register', { body: { name: 'Bad', email: 'not-an-email', password: pw } });
  check('invalid email rejected', badEmail.status === 400, brief(badEmail));

  const priv = await api('POST', '/auth/register', { body: { name: 'Priv', email: `p.${stamp}@example.com`, password: pw, role: 'admin', isAdmin: true } });
  check('mass-assignment: role/isAdmin ignored on register', priv.status === 201 && priv.data.user?.role !== 'admin' && !priv.data.user?.isAdmin, brief(priv));

  const login = await api('POST', '/auth/login', { body: { email: emailA, password: pw } });
  check('login with correct password', login.status === 200 && login.data.token, brief(login));

  const wrong = await api('POST', '/auth/login', { body: { email: emailA, password: 'wrong-password' } });
  check('login with wrong password -> 401', wrong.status === 401, brief(wrong));

  const nosql = await api('POST', '/auth/login', { body: { email: { $ne: null }, password: { $ne: null } } });
  check('NoSQL injection on login rejected', nosql.status === 400 || nosql.status === 401, brief(nosql));

  const me = await api('GET', '/auth/me', { token: tokA });
  check('GET /auth/me with token', me.status === 200, brief(me));

  const noTok = await api('GET', '/auth/me');
  check('GET /auth/me without token -> 401', noTok.status === 401, brief(noTok));

  const badTok = await api('GET', '/products', { token: 'abc.def.ghi' });
  check('forged/garbage JWT -> 401', badTok.status === 401, brief(badTok));

  const forgot = await api('POST', '/auth/forgot-password', { body: { email: `nobody.${stamp}@example.com` } });
  check('forgot-password does not reveal unknown accounts (no 404)', forgot.status !== 404, brief(forgot));
}

// ---------- Products ----------
let pA;
{
  const c = await api('POST', '/products', { token: tokA, body: { productName: 'QA Sugar 1kg', costPrice: 1200, sellingPrice: 1500, stock: 10, lowStockThreshold: 3, category: 'Food', expirationDate: '2027-12-31' } });
  check('create product -> 201', c.status === 201 || c.status === 200, brief(c));
  pA = c.data.product || c.data;

  const neg = await api('POST', '/products', { token: tokA, body: { productName: 'Neg', costPrice: -5, sellingPrice: 10, stock: 1 } });
  check('negative cost price rejected', neg.status === 400, brief(neg));

  const noName = await api('POST', '/products', { token: tokA, body: { costPrice: 1, sellingPrice: 2 } });
  check('missing product name rejected', noName.status === 400, brief(noName));

  const xss = await api('POST', '/products', { token: tokA, body: { productName: '<img src=x onerror=alert(1)>', costPrice: 1, sellingPrice: 2, stock: 1 } });
  check('XSS payload stored as plain text (no crash)', xss.status < 500, brief(xss));

  const list = await api('GET', '/products', { token: tokA });
  const arr = Array.isArray(list.data) ? list.data : (list.data.products || []);
  check('list products returns created product', list.status === 200 && arr.some(p => p._id === pA._id), brief(list));
  check(`list products latency < 1500ms (${list.ms}ms)`, list.ms < 1500);

  const upd = await api('PUT', `/products/${pA._id}`, { token: tokA, body: { sellingPrice: 1600 } });
  check('update product price', upd.status === 200, brief(upd));

  const listB = await api('GET', '/products', { token: tokB });
  const arrB = Array.isArray(listB.data) ? listB.data : (listB.data.products || []);
  check('ISOLATION: user B cannot list user A products', !arrB.some(p => p._id === pA._id));

  const updB = await api('PUT', `/products/${pA._id}`, { token: tokB, body: { sellingPrice: 1 } });
  check('ISOLATION: user B cannot update user A product', updB.status === 404 || updB.status === 403, brief(updB));

  const delB = await api('DELETE', `/products/${pA._id}`, { token: tokB });
  check('ISOLATION: user B cannot delete user A product', delB.status === 404 || delB.status === 403, brief(delB));

  const badId = await api('PUT', `/products/not-an-id`, { token: tokA, body: { sellingPrice: 1 } });
  check('malformed product id -> 400 (not 500)', badId.status === 400, brief(badId));

  const low = await api('GET', '/products/low-stock', { token: tokA });
  check('low-stock endpoint responds', low.status === 200, brief(low));
}

// ---------- Sales & stock integrity ----------
let saleId;
{
  const s = await api('POST', '/sales', { token: tokA, body: { productId: pA._id, quantity: 2, paymentMethod: 'cash' } });
  check('record sale -> 201', s.status === 201, brief(s));
  saleId = s.data._id;
  check('sale revenue = 2 x 1600 = 3200', s.data.revenue === 3200, `revenue=${s.data.revenue}`);
  check('sale profit = 2 x (1600-1200) = 800', s.data.profit === 800, `profit=${s.data.profit}`);
  check('stock decremented to 8', s.data.remainingStock === 8, `remaining=${s.data.remainingStock}`);

  const over = await api('POST', '/sales', { token: tokA, body: { productId: pA._id, quantity: 999 } });
  check('overselling rejected (insufficient stock)', over.status === 400, brief(over));

  const zero = await api('POST', '/sales', { token: tokA, body: { productId: pA._id, quantity: 0 } });
  check('zero quantity rejected', zero.status === 400, brief(zero));

  const frac = await api('POST', '/sales', { token: tokA, body: { productId: pA._id, quantity: 1.5 } });
  check('fractional quantity rejected', frac.status === 400, brief(frac));

  const credNoName = await api('POST', '/sales', { token: tokA, body: { productId: pA._id, quantity: 1, paymentMethod: 'credit' } });
  check('credit sale without customer name rejected', credNoName.status === 400, brief(credNoName));

  const badPm = await api('POST', '/sales', { token: tokA, body: { productId: pA._id, quantity: 1, paymentMethod: 'bitcoin' } });
  check('unknown payment method rejected', badPm.status === 400, brief(badPm));

  const crossSale = await api('POST', '/sales', { token: tokB, body: { productId: pA._id, quantity: 1 } });
  check('ISOLATION: user B cannot sell user A product', crossSale.status === 404, brief(crossSale));

  // Concurrency: 8 stock left, fire 12 parallel sales of 1
  const burst = await Promise.all(Array.from({ length: 12 }, () => api('POST', '/sales', { token: tokA, body: { productId: pA._id, quantity: 1 } })));
  const ok = burst.filter(r => r.status === 201).length;
  check(`CONCURRENCY: 12 parallel sales on 8 stock -> exactly 8 succeed (got ${ok})`, ok === 8);
  const after = await api('GET', '/products', { token: tokA });
  const prod = (Array.isArray(after.data) ? after.data : after.data.products).find(p => p._id === pA._id);
  check('CONCURRENCY: stock never negative (is 0)', prod && prod.stock === 0, `stock=${prod?.stock}`);

  const voidB = await api('DELETE', `/sales/${saleId}`, { token: tokB });
  check('ISOLATION: user B cannot void user A sale', voidB.status === 404, brief(voidB));

  const v = await api('DELETE', `/sales/${saleId}`, { token: tokA });
  check('void today\'s sale', v.status === 200, brief(v));
  const after2 = await api('GET', '/products', { token: tokA });
  const prod2 = (Array.isArray(after2.data) ? after2.data : after2.data.products).find(p => p._id === pA._id);
  check('void restores stock (0 -> 2)', prod2 && prod2.stock === 2, `stock=${prod2?.stock}`);

  const v2 = await api('DELETE', `/sales/${saleId}`, { token: tokA });
  check('voiding twice -> 404 (no double stock restore)', v2.status === 404, brief(v2));

  const sales = await api('GET', '/sales', { token: tokA });
  check('list sales', sales.status === 200, brief(sales));

  const checkout = await api('POST', '/sales/checkout', { token: tokA, body: { items: [{ productId: pA._id, quantity: 1 }] } });
  check('free plan blocked from multi-item checkout (403)', checkout.status === 403, brief(checkout));
}

// ---------- Dashboard / reports ----------
{
  const d = await api('GET', '/dashboard', { token: tokA });
  check('dashboard loads', d.status === 200, brief(d));
  check(`dashboard latency < 2000ms (${d.ms}ms)`, d.ms < 2000);
  const freeRep = await api('GET', '/reports?period=week', { token: tokA });
  check('GATING: free plan gets 403 on profit reports', freeRep.status === 403, brief(freeRep));
  const dB = await api('GET', '/dashboard', { token: tokB });
  check('ISOLATION: user B dashboard shows no revenue from A', dB.status === 200 && !JSON.stringify(dB.data).includes('QA Sugar'), brief(dB));
}

// ---------- Categories ----------
{
  const c = await api('POST', '/categories', { token: tokA, body: { name: `QA Cat ${stamp}` } });
  check('create category', c.status === 201 || c.status === 200, brief(c));
  const id = c.data._id || c.data.category?._id;
  if (id) {
    const delB = await api('DELETE', `/categories/${id}`, { token: tokB });
    check('ISOLATION: user B cannot delete user A category', delB.status === 404 || delB.status === 403, brief(delB));
  }
}

// ---------- Admin protection ----------
{
  for (const p of ['/admin/users', '/admin-manage/users', '/admin/payments']) {
    const r = await api('GET', p, { token: tokA });
    check(`non-admin blocked from ${p}`, r.status === 401 || r.status === 403 || r.status === 404, brief(r));
  }
}

// ---------- Profile ----------
{
  const r = await api('PUT', '/auth/profile', { token: tokA, body: { name: 'QA A2', role: 'admin', isAdmin: true } });
  const me = await api('GET', '/auth/me', { token: tokA });
  const u = me.data.user || me.data;
  check('mass-assignment: role not escalated via profile update', u.role !== 'admin' && !u.isAdmin, `${r.status} role=${u.role}`);
}

// ---------- Regression tests for fixes ----------
{
  const c = await api('POST', '/products', { token: tokA, body: { productName: `QA Soap ${stamp}`, costPrice: 400, sellingPrice: 600, quantity: 6, category: 'household' } });
  const p = c.data;
  check('REGRESSION: create with quantity sets stock', p.stock === 6, `stock=${p.stock}`);

  // Concurrent voids must restore stock only once
  const s = await api('POST', '/sales', { token: tokA, body: { productId: p._id, quantity: 2 } });
  const voids = await Promise.all([1, 2, 3].map(() => api('DELETE', `/sales/${s.data._id}`, { token: tokA })));
  const prods = await api('GET', '/products', { token: tokA });
  const after = prods.data.find(x => x._id === p._id);
  check(`REGRESSION: 3 concurrent voids -> 1 success (got ${voids.filter(v => v.status === 200).length}), stock back to 6`, voids.filter(v => v.status === 200).length === 1 && after.stock === 6, `stock=${after?.stock}`);

  // Concurrent batch syncs can't oversell (stock 6, two devices each sync 5)
  const mk = (id) => ({ sales: [{ productId: p._id, quantity: 5, offlineSyncId: `${id}-${stamp}` }] });
  const [b1, b2] = await Promise.all([api('POST', '/sales/batch-sync', { token: tokA, body: mk('dev1') }), api('POST', '/sales/batch-sync', { token: tokA, body: mk('dev2') })]);
  const prods2 = await api('GET', '/products', { token: tokA });
  const after2 = prods2.data.find(x => x._id === p._id);
  check(`REGRESSION: concurrent batch-sync can't oversell (successes ${b1.data.success + b2.data.success}, stock ${after2.stock})`, b1.data.success + b2.data.success === 1 && after2.stock === 1);
  const failed = [...b1.data.errors, ...b2.data.errors][0];
  check('REGRESSION: batch-sync error echoes offlineSyncId (offline queue keeps it)', !!failed?.sale?.offlineSyncId, JSON.stringify(failed));
  const replay = await api('POST', '/sales/batch-sync', { token: tokA, body: mk(b1.data.success ? 'dev1' : 'dev2') });
  check('REGRESSION: batch-sync replay is idempotent', replay.data.results?.[0]?.alreadySynced === true, brief(replay));

  // Regex special chars in category names no longer 500
  const cat = await api('POST', '/categories', { token: tokA, body: { name: `Drinks ( ${stamp}` } });
  check('REGRESSION: category name with "(" -> no 500', cat.status < 500, brief(cat));
  const tx = await api('GET', '/transactions?search=(a%2B)%2B%24', { token: tokA });
  check('REGRESSION: regex-like search -> no 500', tx.status < 500, brief(tx));

  // Forgot-password: same response for known and unknown emails
  const known = await api('POST', '/auth/forgot-password', { body: { email: emailA } });
  const unknown = await api('POST', '/auth/forgot-password', { body: { email: `nobody2.${stamp}@example.com` } });
  check(`REGRESSION: forgot-password indistinguishable for unknown email (unknown=${unknown.status})`, unknown.status === 200 && unknown.data.message === (known.status === 200 ? known.data.message : unknown.data.message), `known=${brief(known)}`);

  // Dashboard exposes counts for onboarding
  const d = await api('GET', '/dashboard', { token: tokA });
  check('REGRESSION: dashboard returns totalProducts/totalSales', typeof d.data.stats?.totalProducts === 'number' && typeof d.data.stats?.totalSales === 'number', JSON.stringify(d.data.stats).slice(0, 150));
}

// ---------- Open-issue fixes (round 2) ----------
const emailC = `qa.trial.${stamp}@example.com`;
let tokC, userC;
{
  // #1 demo key = one 14-day trial per account
  const r = await api('POST', '/auth/register', { body: { name: 'QA Trial', email: emailC, password: pw, licenseKey: 'DUKA-DEMO-2024-FREE' } });
  tokC = r.data.token; userC = r.data.user;
  check('TRIAL: register with demo key -> 201', r.status === 201 && tokC, brief(r));
  check('TRIAL: demo key does not set permanent licenseStatus=active', userC?.licenseStatus !== 'active', `licenseStatus=${userC?.licenseStatus}`);
  const me = await api('GET', '/auth/me', { token: tokC });
  const sub = me.data.subscription || me.data.user?.subscription;
  check('TRIAL: account is entitled to CHECKOUT during trial', JSON.stringify(me.data).includes('CHECKOUT'), brief(me));
  const again = await api('PUT', '/auth/activate-license', { token: tokB, body: { licenseKey: 'DUKA-DEMO-2024-FREE' } });
  check('TRIAL: another free account can start its own trial once', again.status === 200, brief(again));
  const twice = await api('PUT', '/auth/activate-license', { token: tokB, body: { licenseKey: 'DUKA-DEMO-2024-FREE' } });
  check('TRIAL: same account cannot restart the trial', twice.status >= 400 || /already/i.test(twice.data?.message || ''), brief(twice));

  for (const period of ['day', 'week', 'month', 'year']) {
    const rr = await api('GET', `/reports?period=${period}`, { token: tokC });
    check(`report period=${period} (trial user)`, rr.status === 200, brief(rr));
  }
  const bad = await api('GET', '/reports?period=decade', { token: tokC });
  check('invalid report period rejected', bad.status === 400, brief(bad));
  const tx = await api('GET', '/transactions?search=(a%2B)%2B%24', { token: tokC });
  check('regex-like finance search -> 200 for Pro user', tx.status === 200, brief(tx));
}

// #2/#3 server-side gating for free plan
{
  for (const [p, label] of [['/transactions', 'finance'], ['/orders', 'stock-in orders'], ['/products/barcode/123456', 'barcode lookup']]) {
    const r = await api('GET', p, { token: tokA });
    check(`GATING: free plan gets 403 on ${label}`, r.status === 403, brief(r));
  }
  const cur = await api('GET', '/currency/supported', { token: tokA });
  check('GATING: currency list stays open for free plan', cur.status === 200, brief(cur));
}

// #6 atomic stock adjustment
let pC;
{
  const c = await api('POST', '/products', { token: tokC, body: { productName: `QA Rice ${stamp}`, costPrice: 1000, sellingPrice: 1300, quantity: 10, category: 'household' } });
  pC = c.data;
  const adds = await Promise.all([1, 2, 3, 4, 5].map(() => api('PATCH', `/products/${pC._id}/adjust-stock`, { token: tokC, body: { delta: 2 } })));
  const list = await api('GET', '/products', { token: tokC });
  const now = list.data.find(p => p._id === pC._id);
  check(`STOCK: 5 parallel +2 adjustments -> 20 (got ${now?.stock})`, adds.every(a => a.status === 200) && now?.stock === 20);
  const tooMany = await api('PATCH', `/products/${pC._id}/adjust-stock`, { token: tokC, body: { delta: -999 } });
  check('STOCK: removing more than in stock -> 400, stock unchanged', tooMany.status === 400 && tooMany.data.stock === 20, brief(tooMany));
  const zero = await api('PATCH', `/products/${pC._id}/adjust-stock`, { token: tokC, body: { delta: 0 } });
  check('STOCK: zero adjustment rejected', zero.status === 400, brief(zero));
  const cross = await api('PATCH', `/products/${pC._id}/adjust-stock`, { token: tokB, body: { delta: 5 } });
  check('ISOLATION: user B cannot adjust user C stock', cross.status === 404, brief(cross));
}

// #6/#7 orders: ownership, atomic approval, per-shop numbering
{
  const foreign = await api('POST', '/orders', { token: tokC, body: { items: [{ product: pA._id, productName: 'x', quantity: 1, buyingPrice: 1, sellingPrice: 2 }] } });
  check('ORDERS: cannot order another shop\'s product', foreign.status === 400, brief(foreign));
  const item = { product: pC._id, productName: pC.productName, quantity: 7, buyingPrice: 1000, sellingPrice: 1300 };
  const o1 = await api('POST', '/orders', { token: tokC, body: { items: [item] } });
  const o2 = await api('POST', '/orders', { token: tokC, body: { items: [item] } });
  check('ORDERS: create -> 201 with ORD- number', o1.status === 201 && /^ORD-\d{8}-[A-Z0-9]{5}$/.test(o1.data.orderNumber), brief(o1));
  check('ORDERS: numbers differ', o1.data.orderNumber !== o2.data.orderNumber);
  await api('DELETE', `/orders/${o2.data._id}`, { token: tokC });
  const o3 = await api('POST', '/orders', { token: tokC, body: { items: [item] } });
  check('ORDERS: number not reused after delete', o3.data.orderNumber !== o2.data.orderNumber);
  const approvals = await Promise.all([1, 2, 3].map(() => api('PUT', `/orders/${o1.data._id}/approve`, { token: tokC })));
  const okCount = approvals.filter(a => a.status === 200).length;
  const list = await api('GET', '/products', { token: tokC });
  const now = list.data.find(p => p._id === pC._id);
  check(`ORDERS: 3 parallel approvals -> 1 success, stock 20+7=27 (ok=${okCount}, stock=${now?.stock})`, okCount === 1 && now?.stock === 27);
  const rej = await api('PUT', `/orders/${o1.data._id}/reject`, { token: tokC, body: { rejectionReason: 'late' } });
  check('ORDERS: cannot reject an approved order', rej.status === 400, brief(rej));
}

// #8 time zone header
{
  const tz = await api('GET', '/dashboard', { token: tokC, headers: { 'X-Timezone': 'Africa/Kigali' } });
  const badTz = await api('GET', '/dashboard', { token: tokC, headers: { 'X-Timezone': 'Not/AZone' } });
  check('TZ: dashboard accepts shop time zone header', tz.status === 200, brief(tz));
  check('TZ: invalid time zone header ignored (no 500)', badTz.status === 200, brief(badTz));
}

// #11 receipts are not public
{
  const pub = await fetch(BASE.replace(/\/api$/, '') + '/uploads/receipts/anything.jpg');
  const body = await pub.text();
  check('RECEIPTS: public /uploads/receipts no longer serves files', !(pub.status === 200 && /image\//.test(pub.headers.get('content-type') || '')), `${pub.status} ${pub.headers.get('content-type')}`);
  const r = await api('GET', '/payments/000000000000000000000000/receipt', { token: tokA });
  check('RECEIPTS: unknown receipt -> 404', r.status === 404, brief(r));
  const anon = await api('GET', '/payments/000000000000000000000000/receipt');
  check('RECEIPTS: anonymous -> 401', anon.status === 401, brief(anon));
}

// #4 socket authentication
{
  const { createRequire } = await import('node:module');
  const req = createRequire(new URL('../frontend/package.json', import.meta.url));
  const { io } = req('socket.io-client');
  const origin = BASE.replace(/\/api$/, '');
  const tryConnect = (auth) => new Promise((resolve) => {
    const s = io(origin, { auth, transports: ['websocket'], reconnection: false, timeout: 5000 });
    const done = (v) => { s.close(); resolve(v); };
    s.on('connect', () => done('connected'));
    s.on('connect_error', (e) => done('rejected:' + e.message));
    setTimeout(() => done('timeout'), 6000);
  });
  const anon = await tryConnect({ type: 'desktop', userId: userC?._id || userC?.id });
  check('SOCKET: raw userId without token is rejected', anon.startsWith('rejected'), anon);
  const desk = await tryConnect({ type: 'desktop', token: tokC });
  check('SOCKET: desktop with login token connects', desk === 'connected', desk);
  const fake = await tryConnect({ type: 'scanner', deviceId: 'qa', pairingToken: tokC });
  check('SOCKET: scanner with a login token (not a pairing token) is rejected', fake.startsWith('rejected'), fake);
  const qr = await api('GET', '/scanner/pairing-qr', { token: tokC });
  const pairing = qr.data.pairingUrl ? JSON.parse(decodeURIComponent(qr.data.pairingUrl.split('data=')[1])) : {};
  check('SOCKET: pairing QR carries a token, not the user id', !!pairing.token && !JSON.stringify(pairing).includes(userC?._id || userC?.id || '__'), JSON.stringify(pairing).slice(0, 80));
  const scan = await tryConnect({ type: 'scanner', deviceId: 'qa', pairingToken: pairing.token });
  check('SOCKET: scanner with pairing token connects', scan === 'connected', scan);
}

// #5 free-plan product cap (30)
{
  let created = 0, blocked = null;
  for (let i = 0; i < 35 && !blocked; i++) {
    const r = await api('POST', '/products', { token: tokB, body: { productName: `Cap ${i} ${stamp}`, costPrice: 1, sellingPrice: 2, quantity: 1, category: 'household' } });
    if (r.status === 201 || r.status === 200) created++;
    else blocked = r;
  }
  // user B activated a trial above, so use a fresh free account for the cap
  const fr = await api('POST', '/auth/register', { body: { name: 'QA Free', email: `qa.free.${stamp}@example.com`, password: pw } });
  let n = 0, stop = null;
  for (let i = 0; i < 35 && !stop; i++) {
    const r = await api('POST', '/products', { token: fr.data.token, body: { productName: `Free ${i} ${stamp}`, costPrice: 1, sellingPrice: 2, quantity: 1, category: 'household' } });
    if (r.status === 201 || r.status === 200) n++; else stop = r;
  }
  check(`LIMIT: free plan capped at 30 products (created ${n})`, n === 30 && stop?.status === 403 && stop.data.code === 'PRODUCT_LIMIT_REACHED', stop ? brief(stop) : 'no block');
  check(`LIMIT: trial account is not capped (created ${created})`, created === 35, blocked ? brief(blocked) : '');
}

// ---------- Round 3: product edit stock + public license activation ----------
{
  const c = await api('POST', '/products', { token: tokC, body: { productName: `QA Oil ${stamp}`, costPrice: 100, sellingPrice: 150, quantity: 10, category: 'household' } });
  const p = c.data;
  await api('POST', '/sales', { token: tokC, body: { productId: p._id, quantity: 3 } }); // stock 7, form still shows 10
  const edit = await api('PUT', `/products/${p._id}`, { token: tokC, body: { sellingPrice: 160, quantity: 10, stock: 10, stockBefore: 10 } });
  check('EDIT: price-only edit keeps sales made while the form was open (stock 7)', edit.status === 200 && edit.data.stock === 7 && edit.data.sellingPrice === 160, brief(edit));
  const up = await api('PUT', `/products/${p._id}`, { token: tokC, body: { stock: 12, stockBefore: 7 } });
  check('EDIT: stock change applied as a difference (7 -> 12)', up.status === 200 && up.data.stock === 12, brief(up));
  await api('POST', '/sales', { token: tokC, body: { productId: p._id, quantity: 5 } }); // stock 7, form shows 12
  const down = await api('PUT', `/products/${p._id}`, { token: tokC, body: { sellingPrice: 170, stock: 2, stockBefore: 12 } });
  check('EDIT: removing more than is left -> 409 STOCK_CHANGED, stock 7 kept, price saved', down.status === 409 && down.data.code === 'STOCK_CHANGED' && down.data.product?.stock === 7 && down.data.product?.sellingPrice === 170, brief(down));
  const legacy = await api('PUT', `/products/${p._id}`, { token: tokC, body: { stock: 9 } });
  check('EDIT: clients without stockBefore still set stock directly', legacy.status === 200 && legacy.data.stock === 9, brief(legacy));
}
{
  const a1 = await api('POST', '/license/activate', { body: { key: 'DUKA-DEMO-2024-FREE', machineId: `qa-m1-${stamp}` } });
  const a2 = await api('POST', '/license/activate', { body: { key: 'duka-demo-2024-free', machineId: `qa-m2-${stamp}` } });
  check('LICENSE: demo key accepted on two machines without being claimed', a1.status === 200 && a2.status === 200, `${brief(a1)} | ${brief(a2)}`);
  const reg = await api('POST', '/auth/register', { body: { name: 'QA After', email: `qa.after.${stamp}@example.com`, password: pw, licenseKey: 'DUKA-DEMO-2024-FREE' } });
  check('LICENSE: sign-up with the demo key still works after device activations', reg.status === 201, brief(reg));
  const bad = await api('POST', '/license/activate', { body: { key: 'NOPE-0000-0000', machineId: 'qa' } });
  check('LICENSE: unknown key -> 404', bad.status === 404, brief(bad));
  const seed = await api('POST', '/license/seed', { body: { key: `QA-SEED-${stamp}` } });
  check('LICENSE: dev seed route requires admin', seed.status === 401 || seed.status === 403 || seed.status === 404, brief(seed));
}

// ---------- Idempotent sales (retry after a lost response) ----------
{
  const stockOf = async (tok, id) => (await api('GET', '/products', { token: tok })).data.find(x => x._id === id)?.stock;
  const mkProd = async (tok, name) => (await api('POST', '/products', { token: tok, body: { productName: name, costPrice: 500, sellingPrice: 1000, stock: 10, category: 'household' } })).data;
  const pb = await mkProd(tokB, `QA Idem ${stamp}`);

  const k1 = `sale-${stamp}-1`;
  const s1 = await api('POST', '/sales', { token: tokB, body: { productId: pb._id, quantity: 2, offlineSyncId: k1 } });
  const s2 = await api('POST', '/sales', { token: tokB, body: { productId: pb._id, quantity: 2, offlineSyncId: k1 } });
  check('IDEMPOTENCY: POST /sales retried with same key returns the same sale', s1.status === 201 && s2.status === 200 && s1.data._id === s2.data._id, `${brief(s1)} | ${brief(s2)}`);
  check('IDEMPOTENCY: retry does not take stock twice (10 -> 8)', (await stockOf(tokB, pb._id)) === 8);

  const k2 = `sale-${stamp}-2`;
  const par = await Promise.all([1, 2, 3].map(() => api('POST', '/sales', { token: tokB, body: { productId: pb._id, quantity: 1, offlineSyncId: k2 } })));
  const ids = new Set(par.filter(r => r.status < 300).map(r => r.data._id));
  check(`IDEMPOTENCY: 3 concurrent POST /sales with one key -> one sale (${par.map(r => r.status)})`, par.every(r => r.status < 300) && ids.size === 1, par.map(brief).join(' | '));
  check('IDEMPOTENCY: concurrent retries take stock once (8 -> 7)', (await stockOf(tokB, pb._id)) === 7);

  const k3 = `sale-${stamp}-3`;
  const c1 = await api('POST', '/sales/checkout', { token: tokB, body: { items: [{ productId: pb._id, quantity: 2 }], offlineSyncId: k3 } });
  const c2 = await api('POST', '/sales/checkout', { token: tokB, body: { items: [{ productId: pb._id, quantity: 2 }], offlineSyncId: k3 } });
  check('IDEMPOTENCY: checkout retried with same key returns the same sale', c1.status === 201 && c2.status === 200 && c1.data._id === c2.data._id, `${brief(c1)} | ${brief(c2)}`);
  check('IDEMPOTENCY: checkout retry does not take stock twice (7 -> 5)', (await stockOf(tokB, pb._id)) === 5);

  const k4 = `sale-${stamp}-4`;
  const cpar = await Promise.all([1, 2, 3].map(() => api('POST', '/sales/checkout', { token: tokB, body: { items: [{ productId: pb._id, quantity: 1 }], offlineSyncId: k4 } })));
  const cids = new Set(cpar.filter(r => r.status < 300).map(r => r.data._id));
  check(`IDEMPOTENCY: 3 concurrent checkouts with one key -> one sale (${cpar.map(r => r.status)})`, cpar.every(r => r.status < 300) && cids.size === 1, cpar.map(brief).join(' | '));
  check('IDEMPOTENCY: concurrent checkouts take stock once (5 -> 4)', (await stockOf(tokB, pb._id)) === 4);

  const tx = await api('GET', '/transactions', { token: tokB });
  const txList = Array.isArray(tx.data) ? tx.data : (tx.data?.transactions || []);
  const refs = txList.filter(t => t.source === 'sale').map(t => String(t.referenceId));
  check('IDEMPOTENCY: one finance entry per sale (no duplicates)', tx.status !== 200 || refs.length === new Set(refs).size, brief(tx));

  const noKey1 = await api('POST', '/sales', { token: tokB, body: { productId: pb._id, quantity: 1 } });
  const noKey2 = await api('POST', '/sales', { token: tokB, body: { productId: pb._id, quantity: 1 } });
  check('IDEMPOTENCY: sales without a key still record separately', noKey1.status === 201 && noKey2.status === 201 && noKey1.data._id !== noKey2.data._id);

  const badKey = await api('POST', '/sales', { token: tokB, body: { productId: pb._id, quantity: 1, offlineSyncId: { $gt: '' } } });
  check('IDEMPOTENCY: non-string key rejected (400)', badKey.status === 400, brief(badKey));

  const pa = await mkProd(tokA, `QA Idem A ${stamp}`);
  const other = await api('POST', '/sales', { token: tokA, body: { productId: pa._id, quantity: 1, offlineSyncId: k1 } });
  check('ISOLATION: another shop reusing a key gets its own sale', other.status === 201 && other.data._id !== s1.data._id, brief(other));
}

// ---------- Offline sales keep their time and charged price ----------
{
  const pb = (await api('POST', '/products', { token: tokB, body: { productName: `QA SoldAt ${stamp}`, costPrice: 500, sellingPrice: 1000, stock: 20, category: 'household' } })).data;
  const twoDaysAgo = new Date(Date.now() - 2 * 86400000).toISOString();
  const b = await api('POST', '/sales/batch-sync', { token: tokB, body: { sales: [{ productId: pb._id, quantity: 2, offlineSyncId: `soldat-${stamp}-1`, soldAt: twoDaysAgo, unitPrice: 900 }] } });
  const r = b.data.results?.[0];
  check('OFFLINE: batch-synced sale keeps the time it was made', r && new Date(r.createdAt).toISOString() === twoDaysAgo, brief(b));
  check('OFFLINE: batch-synced sale uses the price charged (2 x 900 = 1800, profit 800)', r?.revenue === 1800 && r?.profit === 800, `revenue=${r?.revenue} profit=${r?.profit}`);

  const future = new Date(Date.now() + 3 * 86400000).toISOString();
  const f = await api('POST', '/sales/batch-sync', { token: tokB, body: { sales: [{ productId: pb._id, quantity: 1, offlineSyncId: `soldat-${stamp}-2`, soldAt: future }] } });
  const fr = f.data.results?.[0];
  check('OFFLINE: a sale time in the future (clock ahead) becomes now', fr && Math.abs(new Date(fr.createdAt) - Date.now()) < 60000, brief(f));

  const c = await api('POST', '/sales/checkout', { token: tokB, body: { items: [{ productId: pb._id, quantity: 1, unitPrice: 950 }], soldAt: twoDaysAgo, offlineSyncId: `soldat-${stamp}-3` } });
  check('OFFLINE: uploaded checkout keeps its time and charged price (950)', c.status === 201 && new Date(c.data.createdAt).toISOString() === twoDaysAgo && c.data.totalAmount === 950, brief(c));

  const live = await api('POST', '/sales/checkout', { token: tokB, body: { items: [{ productId: pb._id, quantity: 1, unitPrice: 1 }] } });
  check('SECURITY: a live checkout ignores a client-sent price (charged 1000, not 1)', live.status === 201 && live.data.totalAmount === 1000, brief(live));

  const bad = await api('POST', '/sales/batch-sync', { token: tokB, body: { sales: [{ productId: pb._id, quantity: 1, soldAt: 'yesterday' }] } });
  check('OFFLINE: invalid sale time rejected (400)', bad.status === 400, brief(bad));
}

// ---------- Void audit trail and reports for multi-item sales ----------
{
  const mk = async (name, cost, price, category) => (await api('POST', '/products', { token: tokB, body: { productName: name, costPrice: cost, sellingPrice: price, stock: 20, category } })).data;
  const pv = await mk(`QA Void ${stamp}`, 500, 1000, 'household');
  const sale = await api('POST', '/sales', { token: tokB, body: { productId: pv._id, quantity: 3 } });
  const v = await api('DELETE', `/sales/${sale.data._id}`, { token: tokB, body: { reason: 'customer returned it' } });
  check('VOID: void with a reason succeeds', v.status === 200, brief(v));
  const voided = await api('GET', '/sales/voided', { token: tokB });
  const entry = Array.isArray(voided.data) && voided.data.find((x) => x._id === sale.data._id);
  check('VOID: voided sale is kept with reason, time and who voided it', !!entry && entry.voidReason === 'customer returned it' && !!entry.voidedAt && !!entry.voidedBy, brief(voided));
  const list = await api('GET', '/sales', { token: tokB });
  check('VOID: voided sale no longer listed with sales', list.status === 200 && !list.data.some((x) => x._id === sale.data._id), brief(list));
  const prods = await api('GET', '/products', { token: tokB });
  check('VOID: stock restored (20 -> 17 -> 20)', prods.data.find((x) => x._id === pv._id)?.stock === 20);
  const again = await api('DELETE', `/sales/${sale.data._id}`, { token: tokB });
  check('VOID: voiding twice -> 404', again.status === 404, brief(again));
  const isoVoid = await api('GET', '/sales/voided', { token: tokA });
  check('ISOLATION: another shop cannot see voided sales', Array.isArray(isoVoid.data) && !isoVoid.data.some((x) => x._id === sale.data._id), brief(isoVoid));

  const pBest = await mk(`QA Best ${stamp}`, 1000, 100000, 'electronics');
  const co = await api('POST', '/sales/checkout', { token: tokB, body: { items: [{ productId: pBest._id, quantity: 5 }] } });
  check('REPORTS: checkout with a high-profit product', co.status === 201, brief(co));
  const dash = await api('GET', '/dashboard', { token: tokB });
  check('REPORTS: dashboard best product counts multi-item checkout sales', dash.data?.stats?.bestProduct?.name === pBest.productName, JSON.stringify(dash.data?.stats?.bestProduct));
  const rep = await api('GET', '/reports?period=month', { token: tokB });
  const line = JSON.stringify(rep.data).includes(pBest.productName) && (rep.data?.sales || []).find((x) => (x.productName || x.product?.productName) === pBest.productName);
  check('REPORTS: checkout lines keep their category (electronics, not other)', !!line && (line.category || line.product?.category) === 'electronics', brief(rep));
}

// ---------- Password change ends other sessions ----------
{
  const email = `qa.pw.${stamp}@example.com`;
  const reg = await api('POST', '/auth/register', { body: { name: 'QA PW', email, password: pw } });
  const oldTok = reg.data.token;
  await new Promise((r) => setTimeout(r, 1100)); // tokens carry whole seconds
  const chg = await api('PUT', '/auth/change-password', { token: oldTok, body: { currentPassword: pw, newPassword: pw + 'x' } });
  check('SESSIONS: password change returns a fresh token', chg.status === 200 && !!chg.data.token, brief(chg));
  const oldUse = await api('GET', '/auth/me', { token: oldTok });
  check('SESSIONS: token issued before the change is rejected (401)', oldUse.status === 401, brief(oldUse));
  const newUse = await api('GET', '/auth/me', { token: chg.data.token });
  check('SESSIONS: the fresh token works', newUse.status === 200, brief(newUse));
}

// ---------- Stock orders validate their lines ----------
{
  const bad = await api('POST', '/orders', { token: tokC, body: { items: [{ product: pC._id, productName: 'x', quantity: -5, buyingPrice: 1, sellingPrice: 2 }] } });
  check('ORDERS: negative quantity rejected (would subtract stock on approval)', bad.status === 400, brief(bad));
  const frac = await api('POST', '/orders', { token: tokC, body: { items: [{ product: pC._id, productName: 'x', quantity: 1.5, buyingPrice: 1, sellingPrice: 2 }] } });
  check('ORDERS: fractional quantity rejected', frac.status === 400, brief(frac));
  const negPrice = await api('POST', '/orders', { token: tokC, body: { items: [{ product: pC._id, productName: 'x', quantity: 1, buyingPrice: -1, sellingPrice: 2 }] } });
  check('ORDERS: negative price rejected', negPrice.status === 400, brief(negPrice));
  const inj = await api('GET', '/orders?status[$ne]=zzz', { token: tokC });
  check('ORDERS: status filter is not a query operator', inj.status === 200 && Array.isArray(inj.data) && inj.data.length === 0, brief(inj));
  const badId = await api('GET', '/orders/not-an-id', { token: tokC });
  check('ORDERS: invalid id -> 404', badId.status === 404, brief(badId));
}

// ---------- Finance: totals and paying a credit sale ----------
{
  const pf = (await api('POST', '/products', { token: tokC, body: { productName: `QA Credit ${stamp}`, costPrice: 100, sellingPrice: 150, stock: 50, category: 'other' } })).data;
  const credit = await api('POST', '/sales/checkout', { token: tokC, body: { items: [{ productId: pf._id, quantity: 2 }], paymentMethod: 'credit', customerName: 'QA Customer' } });
  check('FINANCE: credit checkout -> 201', credit.status === 201, brief(credit));
  const views = await Promise.all([1, 2, 3].map(() => api('GET', '/transactions?limit=200', { token: tokC })));
  const sums = views.map((v) => JSON.stringify(v.data?.summary));
  check('FINANCE: parallel page loads agree on totals', views.every((v) => v.status === 200) && new Set(sums).size === 1, sums.join(' | '));
  const list = views[0].data.transactions;
  const byType = (t) => list.filter((x) => x.type === t).reduce((a, x) => a + x.amount, 0);
  const sm = views[0].data.summary;
  check('FINANCE: totals summed in the database match the records', sm.totalIncome === byType('income') && sm.totalReceivables === byType('debit_waiting') && sm.totalExpense === byType('expense'), JSON.stringify(sm));
  const tx = list.find((x) => x.type === 'debit_waiting' && String(x.referenceId) === String(credit.data?._id));
  const pays = await Promise.all([1, 2, 3].map(() => api('PATCH', `/transactions/${tx?._id}/pay`, { token: tokC })));
  const paidOk = pays.filter((r) => r.status === 200);
  check(`FINANCE: 3 parallel "mark paid" -> 1 success (got ${paidOk.length})`, paidOk.length === 1, pays.map((r) => r.status).join(','));
  const after = (await api('GET', '/transactions?limit=200', { token: tokC })).data.transactions.filter((x) => String(x.referenceId) === String(credit.data?._id));
  check('FINANCE: the paid credit sale is income once, nothing waiting', after.length === 1 && after[0].type === 'income' && after[0].amount === tx?.amount, JSON.stringify(after));
}

// ---------- CSV import with a cost column ----------
{
  const csv = `name,price,cost,barcode,quantity\nQA Csv Rice ${stamp},1800,1200,99${String(stamp).slice(-10)},5\nQA Csv Bad ${stamp},1000,1500,,1\nQA Csv NoCost ${stamp},700,,,2\n`;
  const fd = new FormData();
  fd.append('file', new Blob([csv], { type: 'text/csv' }), 'p.csv');
  fd.append('mapping', JSON.stringify({ name: 'name', price: 'price', cost: 'cost', barcode: 'barcode', quantity: 'quantity' }));
  const res = await fetch(BASE + '/products/import', { method: 'POST', headers: { Authorization: `Bearer ${tokC}` }, body: fd });
  const data = await res.json().catch(() => null);
  check('CSV: import with cost column -> 2 created, 1 rejected (cost above price)', res.status === 200 && data?.createdCount === 2 && data?.failedRecords?.some((f) => /cost/.test(f.error)), JSON.stringify(data).slice(0, 200));
  check('CSV: reports products imported without a cost', data?.missingCostCount === 1, `missingCostCount=${data?.missingCostCount}`);
  const prods = (await api('GET', '/products', { token: tokC })).data;
  const rice = (Array.isArray(prods) ? prods : prods.products || []).find((p) => p.productName === `QA Csv Rice ${stamp}`);
  check('CSV: cost price stored from the file', rice?.costPrice === 1200, `costPrice=${rice?.costPrice}`);
}

// ---------- Exchange rates: a stale offline rate does not replace today's ----------
{
  const cur = { baseCurrency: 'USD', targetCurrency: 'SSP' };
  const set = await api('POST', '/currency/rate', { token: tokC, body: { ...cur, rate: 4000 } });
  check('RATES: set current rate', set.status === 200 || set.status === 201, brief(set));
  const old = new Date(Date.now() - 3 * 86400000).toISOString();
  const sync = await api('POST', '/currency/batch-sync-rates', { token: tokC, body: { rates: [{ ...cur, rate: 1500, timestamp: old, offlineSyncId: `qa-rate-${stamp}` }] } });
  const now = await api('GET', '/currency/rate/current?base=USD&target=SSP', { token: tokC });
  check('RATES: older offline rate kept as history, current stays 4000', sync.status === 200 && now.data?.rate === 4000, `${brief(sync)} current=${now.data?.rate}`);
  const fresh = await api('POST', '/currency/batch-sync-rates', { token: tokC, body: { rates: [{ ...cur, rate: 4100, timestamp: new Date().toISOString(), offlineSyncId: `qa-rate2-${stamp}` }] } });
  const now2 = await api('GET', '/currency/rate/current?base=USD&target=SSP', { token: tokC });
  check('RATES: a newer offline rate becomes current', fresh.status === 200 && now2.data?.rate === 4100, `current=${now2.data?.rate}`);
}

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
console.log(`QA_EMAILS ${emailA} ${emailB}`);
