// Worker mode: the owner locks a device so workers can only sell on it. The
// device then holds a limited sign-in token ({ mode: 'worker' }). `protect`
// runs these rules for it on every request, so they hold no matter what the
// app on the device shows.

// Everything not listed here is refused, including routes added later.
const ALLOWED = [
  ['GET', /^\/api\/auth\/me$/],
  ['POST', /^\/api\/auth\/worker-mode\/exit$/], // needs the account password
  ['GET', /^\/api\/products$/],
  ['GET', /^\/api\/products\/barcode\/[^/]+$/],
  ['GET', /^\/api\/sales$/], // limited to one worker's sales of today
  ['POST', /^\/api\/sales$/],
  ['POST', /^\/api\/sales\/checkout$/],
  ['POST', /^\/api\/sales\/batch-sync$/],
  ['GET', /^\/api\/workers\/roster$/],
  ['GET', /^\/api\/workers\/today\/[^/]+$/],
  ['POST', /^\/api\/workers\/[^/]+\/verify$/],
  ['GET', /^\/api\/shifts\/current\/[^/]+$/],
  ['PUT', /^\/api\/shifts\/[^/]+$/], // start or end a shift
  ['GET', /^\/api\/debts$/],
  ['POST', /^\/api\/debts\/payments$/], // take a payment, not cancel one
  ['GET', /^\/api\/currency\/settings$/],
  ['GET', /^\/api\/currency\/rate\/current$/],
  ['GET', /^\/api\/scanner\/pairing-qr$/],
];

const workerModeAllows = (method, path) => {
  const clean = path.replace(/\/+$/, '');
  return ALLOWED.some(([m, pattern]) => m === method && pattern.test(clean));
};

// What things cost the shop, and anything it could be worked out from
const SECRET = /cost|profit|margin|replacement|rateAnchor|purchaseExchangeRate|suggestedSellingPrice/i;

function withoutSecrets(value) {
  if (Array.isArray(value)) return value.map(withoutSecrets);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !SECRET.test(key)).map(([key, v]) => [key, withoutSecrets(v)])
  );
}

function workerModeGuard(req, res, next) {
  if (!workerModeAllows(req.method, req.baseUrl + req.path)) {
    return res.status(403).json({ code: 'WORKER_MODE', message: 'Only the shop owner can do this. Unlock with the account password.' });
  }
  req.workerMode = true;
  const send = res.json.bind(res);
  // To plain JSON first, so model fields and computed ones are both checked
  res.json = (body) => send(body === undefined ? body : withoutSecrets(JSON.parse(JSON.stringify(body))));
  next();
}

module.exports = { workerModeGuard, workerModeAllows, withoutSecrets };
