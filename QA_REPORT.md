# Duka Profit: QA, system design and UI review

**Date:** 12 December 2026 · **Scope:** backend API, frontend app, system design, visual design

## Results at a glance

| Check | Result |
|---|---|
| Backend unit tests (`backend/tests`, 56 tests) | 56 / 56 pass, before and after the fixes |
| Live end-to-end API tests (`qa/e2e.mjs`, 109 checks) | 109 / 109 pass. The first pass had 68 checks, and its first run found 2 real defects. |
| Frontend production build (`vite build`) | Passes |
| Browser run (desktop 1440px, mobile 390px), real login | No console errors and no failed API calls on Dashboard, Products, Sales, Stock, Reports, Settings or Checkout |

The E2E suite runs against the real server and an isolated database. It covers:
- auth and validation
- isolation between users
- NoSQL injection and mass assignment
- overselling under concurrent load (12 parallel sales against 8 in stock)
- voiding sales, offline batch sync, reports and admin protection

## Fixed in this pass

### Security
1. **Payments could be faked.** Any transaction ID starting with `SIM-` counted as a successful payment, even with live keys. Webhooks were accepted when no secret was set. One real transaction could also be replayed, or extended twice, against other payments.
   - Simulation now runs only on non-production servers with no real key.
   - The provider's `tx_ref` must match the payment.
   - The payment is claimed atomically before the subscription is extended.
   - Files: `services/payment/FlutterwaveProvider.js`, `paymentService.js`.
2. **A licence key could be reused by unlimited accounts.** The "already used" check was inverted (`routes/auth.js`).
3. **Password-reset links could be poisoned.** The link was built from the attacker-controlled `Origin` header. It now uses `APP_URL` (localhost only, in development).
   - **Set `APP_URL` in production.**
4. **Forgot-password revealed which emails are registered.** Known and unknown emails now get the same response.
5. **User input went straight into regular expressions** in categories, unit types and transactions. A name like `Drinks (` caused a 500 error, and some patterns could freeze the server. Input is now escaped.
6. **Printed receipts were open to XSS.** Product, store and customer names are now escaped in Checkout receipts.

### Data integrity (stock and money)
7. **Offline batch sync could oversell and drive stock negative** when two devices synced at once. It now uses an atomic check-and-decrement and is capped at 500 items per batch.
8. **Voiding a sale twice (double-click or retry) restored stock twice.** Voiding is now atomic.
9. **Failed offline sales were silently deleted from the device queue.** The client now matches failures by `offlineSyncId`. It also no longer resends a failed batch one sale at a time, which could record a sale twice.
10. **Creating a product with `stock` (not `quantity`) silently saved stock as 0.**
11. **The monthly report chart dropped sales from the 7th, 14th, 21st and 28th** of every month.

### Functional
12. **Production builds called the API without the `/api` prefix.** The Electron and default builds were affected.
13. **An expired login caused an endless `/login` ↔ `/dashboard` redirect loop.**
14. **Free-plan users could open Checkout, then fail at payment with a 403.** The UI treated the free plan as paid. Quick Sale and F2 now open the Sales page for free users.
15. **POS sales history showed 0 RWF totals and crashed on reprint.**
16. **The onboarding overlay appeared on every dashboard visit and its last button didn't close it.** It now shows once per user.
17. **Untranslated keys showed in the UI** ("checkout", "stockIn", "subscription", onboarding text). They're added in EN, RW, SW and FR.
18. **Stray "0" characters** appeared on every product card.
19. **The low-stock toast repeated on every notification poll.**
20. **A previous user's currency carried over** after logout on a shared device.

## Open issues from the first pass: now fixed

All 12 open issues from the first pass are fixed. The end-to-end suite grew from 68 to 101 checks to cover them, and all 101 pass.

| # | Issue | What changed |
|---|---|---|
| 1 | Paid features were only enforced on checkout | The server now blocks the free plan from `/reports`, `/transactions`, `/orders`, barcode lookup and currency protection, not just the UI. The free plan is capped at 30 products, including CSV import (`PRODUCT_LIMIT_REACHED`). The Finance, Stock In and Reports pages show the upgrade screen. |
| 2 | Public demo key gave 10 years of Pro | **Decision taken:** `DUKA-DEMO-2024-FREE` now starts a 14-day trial, once per account. It no longer sets the permanent "active license" flag. |
| 3 | Approving a MoMo payment didn't upgrade the customer | Approval is claimed atomically, so a double click can't approve twice. It creates or extends a paid subscription (extending a current paid one rather than the free record) and issues a used license tied to the customer. My Payments activates through `/auth/activate-license`. |
| 4 | Scanner socket had no authentication | Every socket must authenticate. Desktop clients send their login token. Phone scanners send a signed 12-hour pairing token from the QR code, and the QR no longer contains the user ID. Events go only to the shop's own room; the global broadcasts are gone. |
| 5 | Admin by email match | Admin is checked by `role` only, through one guard (`middleware/auth.js`); `adminAuth.js` delegates to it. |
| 6 | Absolute stock writes | New `PATCH /products/:id/adjust-stock {delta}` applies an atomic `$inc` and can't go below zero. The Stock and Stock In pages use it. Order approval validates all lines, claims the order atomically, applies `$inc` to stock, and rolls back if a line fails. Reject is also atomic. New orders must reference the shop's own products. |
| 7 | Order numbers collided between shops | The unique index is now `{ userId, orderNumber }`. Numbers are `ORD-YYYYMMDD-XXXXX` with a random code, so they are never reused after a delete. |
| 8 | Server time zone used for "today" | The app sends the browser's time zone (`X-Timezone`). Without it the server uses `SHOP_TIMEZONE`, then its own zone. Dashboard, reports, daily reports and the "void only today's sales" rule all use the shop's day. Daily reports match the whole shop day, so a time-zone change doesn't create duplicates. |
| 9 | Rate limit per IP, no `trust proxy` | Signed-in requests are now limited per account (default 600 per 15 min) and anonymous ones per IP. `TRUST_PROXY` sets the proxy hop count. Login and registration limits stay per IP. |
| 10 | Logout cleared the offline queue | Queued operations are tagged with the account that made them and only sync under it. Logout tries to sync first; if sales are still pending, it asks before signing out. Logout never deletes them; they upload the next time that account signs in. |
| 11 | Receipt screenshots were public | The `/uploads/receipts` static folder is removed. `GET /api/payments/:id/receipt` serves a receipt only to the payer or an admin, and the Admin and My Payments pages load it through that route. |
| 12 | Accessibility | Clickable tiles and cards are keyboard-operable (role, tabIndex, Enter/Space). About 20 icon-only buttons have labels. About 50 labels are linked to their inputs, and about 27 controls without a visible label got `aria-label`. Seven modals close on Escape and carry dialog roles. Not done yet: focus trapping in modals and the tab pattern on tab bars. |

### Deployment notes for these changes

- **Existing databases:** they still have the old global unique index `orderNumber_1` on `orders`. It's harmless now that numbers are random, but drop it to finish the change: `db.orders.dropIndex("orderNumber_1")`.
- **New optional settings** (documented in `.env.example`): `TRUST_PROXY`, `SHOP_TIMEZONE`. `RATE_LIMIT_MAX` now defaults to 600.
- **Paired phone scanners** must re-scan the QR code once. Old QR codes carried a user ID and no longer work.
- **Follow-up fixes (third pass):**
  - **Product edit form:** it now sends the stock value it loaded (`stockBefore`). The server applies only the difference, atomically, so a price edit no longer undoes sales made while the form was open. If more is removed than is left, the server returns 409 `STOCK_CHANGED`: the other edits are saved and the form shows the current stock. Clients that don't send `stockBefore` behave as before.
  - **`POST /license/activate`:** it stays public, because the desktop app activates before sign-in. Four fixes:
    - The shared demo key is accepted without being claimed. Before, one activation broke demo sign-up for everyone.
    - Keys issued by an approved MoMo payment can now be activated on their first device. Before, they got a 409.
    - Binding a key to a machine is atomic, so two machines can't both claim it.
    - `/activate` and `/verify` are limited to 20 attempts per 15 minutes per IP (`LICENSE_RATE_LIMIT_MAX`).
  - **Dev-only `POST /license/seed`:** now requires an admin.
  - The end-to-end suite has 109 checks, and all pass.

Dead code that can be deleted: `components/layout/Layout.jsx`, `components/Notifications.jsx`, `AccessibleModal.jsx`, `LoadingSkeleton.jsx`, `pages/AdminManage.jsx` and `utils/api-enhanced.js`.

## Design update

**Design system (`frontend/src/index.css`)**
- A complete token set: brand and accent scales, danger and info colours, neutrals, spacing, type scale, z-index and mono font.
- 20 CSS variables were used across the app but never defined, so the Admin page lost its theming and the notification badge was invisible. All are now defined.
- Solid buttons replace glowing gradients, with 44px touch targets on mobile.
- Restyled inputs, tables and modals. Modals open as bottom sheets on phones.
- The UI respects the system's reduced-motion setting.
- Fonts are self-hosted (Inter and Plus Jakarta Sans), so the offline desktop app matches the web app.

**App shell (`components/layout/LayoutEnhanced.*`)**
- Rebuilt with a CSS module, replacing about 40 inline-style blocks.
- A dark sidebar with a clear active state. It can collapse to icons, remembers that setting, and shows tooltips when collapsed.
- The top bar shows the current page title.
- On phones, a bottom tab bar gives one-tap access to the main pages, with the sale action in the centre.

**Pages**
- **Dashboard:** compact stat cards. Currency codes are smaller so amounts don't wrap, and the best-seller banner is calmer.
- **Login and Register:** the empty green panel is replaced by a product showcase.
- **Products:** compact stats on mobile.

## How to rerun

- **Backend unit tests:** `cd backend && npm test`
- **End-to-end tests:** these need `backend/.env` with a `MONGODB_URI`. The tests use a separate `duka-profit-qa` database; drop it afterwards.
  1. `node qa/start-qa-server.js backend`. This starts a server on port 5055 against the QA database.
  2. `node qa/e2e.mjs`.
  3. Restart the QA server between runs, or the login rate limit (10 per 15 minutes) will block it.
