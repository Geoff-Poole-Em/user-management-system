# Nimbus — User Management & Shared Login Service

Node.js/Express backend, plus a static frontend, with:
- A public marketing home page — no login required to view it
- Full user CRUD (create, read, update, delete)
- Local email/password auth (JWT access + refresh tokens)
- Federated login via Google and GitHub (Passport.js, OAuth2)
- Two-factor authentication (TOTP, compatible with Google Authenticator / Authy) with backup codes
- Role-based access control (`user` / `admin`)
- A plain HTML/CSS/JS frontend (`/public`) for registering, signing in, completing 2FA, and
  managing your session — no build step required, served directly by Express
- **Built to be shared**: a redirect-based login flow and a token-verification endpoint so
  *other applications* — regardless of language or framework — can use this as their login
  screen instead of building their own (see §9)

**Four docs, four purposes:**
- **This file** — what the system does and how to configure it
- **`USAGE.md`** — copy-paste instructions for running it and wiring it into another app
- **`TECHNICAL_DOCUMENTATION.md`** — how every part of the code works internally, with
  architecture and sequence diagrams, written as training material for rebuilding the
  system from scratch
- **`ARCHITECTURE_COMPARISON.md`** — embedded package vs. standalone service: pros,
  cons, and how to implement either one, if you're deciding how to reuse this across
  multiple applications

## 1. Setup

```bash
npm install
cp .env.example .env
```

Edit `.env`:
- Set `MONGO_URI` to your MongoDB connection string.
- Set `JWT_SECRET`, `JWT_REFRESH_SECRET`, and `SESSION_SECRET` to long random strings
  (e.g. `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`).
- To enable Google login: create OAuth credentials at
  https://console.cloud.google.com/apis/credentials and fill in `GOOGLE_CLIENT_ID` /
  `GOOGLE_CLIENT_SECRET` / `GOOGLE_CALLBACK_URL`.
- To enable GitHub login: create an OAuth app at
  https://github.com/settings/developers and fill in `GITHUB_CLIENT_ID` /
  `GITHUB_CLIENT_SECRET` / `GITHUB_CALLBACK_URL`.
- If other applications will call this API directly from a browser, add their origins to
  `ALLOWED_ORIGINS` (comma-separated). If other applications will redirect users here to
  log in, add their callback URLs to `ALLOWED_REDIRECT_URIS` (see §8).

Run it:

```bash
npm run dev   # nodemon, auto-restarts
# or
npm start
```

Then open **http://localhost:3000** for the public home page, or go straight to
**http://localhost:3000/app** to sign in or register. No separate dev server or build
step needed — Express serves the frontend directly.

## 2. Pages

| Route | Requires login? | What it is |
|---|---|---|
| `/` | No | Public marketing home page — explains the product, links to `/app` |
| `/app` | No (shows sign-in/register) | The login/register/2FA screens |
| `/app` *(after logging in)* | Yes | The dashboard shell (profile, security, users) |

`/public/home.html` and `/public/app.html` are both static files served by Express;
`style.css` and `app.js` are shared between them.

## 3. Frontend

**Logged out, at `/app`:** a sign-in / create-account card, with the two-factor challenge
step shown automatically when a login requires a code, plus Google / GitHub buttons that
hit `/api/auth/google` and `/api/auth/github` directly.

**Logged in:** a dashboard shell with a sidebar (My profile / Security / Users) and:
- **My profile** — edit your own name, email, and password
- **Security** — set up two-factor authentication (QR code, confirmation, one-time
  backup codes), or turn it off
- **Users** *(visible to admins only)* — a searchable, paginated table of every
  account, with:
  - **+ New user** — create an account directly with a chosen role (`user` or `admin`),
    skipping self-registration
  - **Edit** — change a user's name, email, password, role, or active/disabled status
  - **Delete** — remove an account, with a confirmation step

Non-admin users only see "My profile" and "Security"; the "Users" nav item and its
routes are gated both in the UI and on the backend (`requireRole('admin')`).

On successful OAuth login, the backend redirects back to `/app` with tokens in the query
string, which `app.js` picks up and stores automatically.

Tokens are kept in `localStorage` for simplicity. If you swap this out for a framework
(React, Vue, etc.), keep the same API calls in `app.js` as a reference and consider
moving refresh tokens to an httpOnly cookie instead for better security.

## 4. Auth flow

### Local register / login

```
POST /api/auth/register   { name, email, password }
POST /api/auth/login      { email, password }
```

`login` returns `{ accessToken, refreshToken }` normally. If the account has 2FA
enabled, it instead returns `{ twoFactorRequired: true, pendingToken }` — no
tokens are issued until the code is verified:

```
POST /api/auth/login/2fa  { pendingToken, code }
```

`code` can be a 6-digit authenticator app code or one of the user's backup codes.

### Refreshing / revoking tokens

```
POST /api/auth/refresh      { refreshToken }   -> new { accessToken, refreshToken }
POST /api/auth/logout-all   (requires Authorization header) -> revokes all outstanding refresh tokens
```

Access tokens are short-lived (default 15m); refresh tokens are long-lived (default 7d).
All protected routes expect `Authorization: Bearer <accessToken>`.

### Federated login

```
GET /api/auth/google            -> redirects to Google's consent screen
GET /api/auth/google/callback   -> Google redirects back here, then we redirect to
                                    CLIENT_URL/oauth/callback?accessToken=...&refreshToken=...

GET /api/auth/github            -> redirects to GitHub's consent screen
GET /api/auth/github/callback   -> same pattern as above
```

Your frontend should have a route at `/oauth/callback` that reads the tokens
from the query string and stores them (e.g. in memory / secure storage), then
discards them from the URL. In production, prefer exchanging a short-lived
one-time code for tokens via a POST request rather than passing tokens
directly in the URL.

If a user logs in with Google/GitHub using the same email as an existing local
account, the provider is linked to that existing account automatically.

## 5. Two-factor authentication (TOTP)

All 2FA routes require a valid access token.

```
POST /api/2fa/setup     -> { qrCodeDataUrl, manualEntryKey }
                            Scan qrCodeDataUrl with Google Authenticator/Authy,
                            or manually enter manualEntryKey. 2FA is NOT yet
                            active at this point.

POST /api/2fa/verify    { code }  -> confirms setup, turns 2FA on, and returns
                                      a one-time list of backup codes. Store
                                      these — they won't be shown again.

POST /api/2fa/disable   { password } -> turns 2FA off (requires password
                                         re-confirmation for local accounts)
```

Once enabled, every subsequent `/api/auth/login` will short-circuit into the
`twoFactorRequired` flow described above.

## 6. User management (CRUD)

All routes require `Authorization: Bearer <accessToken>`.

```
GET    /api/users/me       -> current user's own profile
GET    /api/users          -> list users (admin only, paginated: ?page=&limit=&search=)
POST   /api/users          -> create a user directly with a chosen role (admin only)
GET    /api/users/:id      -> get a user (self or admin)
PATCH  /api/users/:id      -> update a user (self or admin)
                               - self can change: name, email, password
                               - only admin can change: role, isActive
DELETE /api/users/:id      -> delete a user (self or admin)
```

## 7. Data model notes

- Passwords are hashed with bcrypt (12 rounds) and never returned in API responses.
- OAuth-only users have no local `password`; they can still add one later via
  `PATCH /api/users/:id`, at which point they can also log in with email/password.
- `refreshTokenVersion` is bumped on `logout-all` to invalidate every previously
  issued refresh token without needing a token blacklist/store.
- 2FA secrets and backup codes are stored with `select: false` and are only
  pulled into memory when explicitly requested (`.select('+twoFactor.secret')`).

## 8. Testing

Two test suites live under `/tests`, both run with Jest:

### System tests — `tests/system/`

API-level integration tests using **Supertest** against the real Express app
(`app.js`), backed by an in-memory MongoDB (**mongodb-memory-server**) so nothing
touches a real database and every run starts from a clean slate.

Covers:
- `auth.test.js` — register, login (correct/incorrect credentials), token refresh,
  revoking all sessions
- `users.test.js` — CRUD, pagination, search, and role-based access rules (a
  regular user can't list/create users, can't escalate their own role, can't
  edit/delete other accounts; an admin can do all of the above)
- `twoFactor.test.js` — 2FA setup/verify, login with 2FA required, valid/invalid
  TOTP codes, backup codes (including single-use enforcement), disabling 2FA
- `sso.test.js` — the `/api/auth/verify` token-introspection endpoint, and
  redirect validation (trusted redirects are echoed back, untrusted ones are
  silently dropped without blocking login)

Run them:

```bash
npm test
```

### Selenium tests — `tests/selenium/`

Full browser tests using **selenium-webdriver** with headless Chrome, driving the
actual UI against a real running instance of the server (also backed by an
in-memory MongoDB, on a random free port).

Covers:
- `auth.selenium.test.js` — register through the UI, client-side validation on a
  short password, sign out + log back in, error message on wrong password
- `users.selenium.test.js` — the "Users" nav item is hidden for non-admins;
  an admin creating, editing (role + active status), deleting, and searching
  for users, all through the actual table and modals
- `home.selenium.test.js` — the public home page loads with no authentication,
  and its "Sign in" / "Get started" links correctly lead into `/app`

Run them:

```bash
npm run test:selenium
```

Both suites at once:

```bash
npm run test:all
```

**First-time setup:** the first time you run either suite, two tools download a
one-time binary over the network:
- `mongodb-memory-server` downloads a MongoDB server binary (cached afterwards
  in `~/.cache/mongodb-binaries`)
- `chromedriver` downloads a matching ChromeDriver binary during `npm install`

Both need a normal internet connection the first time; after that they're cached
and tests run offline. You'll also need Google Chrome installed locally for the
Selenium suite. To watch the browser instead of running headless, set
`HEADLESS=false npm run test:selenium`.

## 9. Using this as a shared login service for multiple applications

Nimbus doesn't have to be tied to just its own frontend. Two building blocks let any
number of other applications — web, mobile, or backend-only, in any language — use
this as their login screen instead of building their own auth from scratch.

### 9.1 Token verification: `GET /api/auth/verify`

Any app that receives a Nimbus access token can check it's valid and find out who it
belongs to with a single call:

```bash
curl http://localhost:3000/api/auth/verify \
  -H "Authorization: Bearer <accessToken>"
```

```json
{ "valid": true, "user": { "_id": "...", "name": "...", "email": "...", "role": "user" } }
```

A 401 means the token is missing, malformed, expired, or belongs to a user who's since
been deleted or disabled. This means a consuming app never needs to share `JWT_SECRET`
or reimplement JWT verification — it just calls this endpoint. See
`integration-examples/requireNimbusAuth.js` for a ready-to-copy Express middleware
that wraps this call (with a small in-memory cache so it's not hit on every request).

### 9.2 Redirect-based login: sending users here from another app

An app can send its users to:

```
{NIMBUS_URL}/app?redirect={THAT_APP_CALLBACK_URL}
```

Once the user logs in — locally, with Google, or with GitHub — Nimbus sends the browser
back to `{THAT_APP_CALLBACK_URL}?accessToken=...&refreshToken=...`. From there, the
other app stores the tokens however it likes (localStorage, a cookie it sets itself,
etc.) and uses `/api/auth/verify` (§9.1) to authenticate subsequent requests.

**This only works for callback URLs you've explicitly trusted**, via
`ALLOWED_REDIRECT_URIS` in `.env`:

```
ALLOWED_REDIRECT_URIS=https://app-one.example.com/auth/callback,https://app-two.example.com/callback
```

A `redirect` that isn't an exact prefix match against this list is silently ignored —
login still succeeds, the user just lands on Nimbus's own dashboard instead of being
sent back out. This is enforced server-side (`utils/redirect.js`) independently of
whatever the frontend does, including for the OAuth flows (where the redirect target
is carried through Google/GitHub's `state` parameter and re-validated when they call
back).

See `integration-examples/example-consuming-app.html` for a minimal working example of
the "Log in" button → Nimbus → back again round trip.

### 9.3 CORS for multiple frontends

If another application's *browser-side* code will call this API directly (rather than
only its backend calling `/api/auth/verify`), add its origin to `ALLOWED_ORIGINS`:

```
ALLOWED_ORIGINS=https://app-one.example.com,https://app-two.example.com
```

## 10. Security notes for production

- Put this behind HTTPS; set `cookie.secure = true` (already conditional on `NODE_ENV`).
- Move the OAuth callback's token delivery to a short-lived one-time code
  exchanged server-side, rather than tokens in a redirect URL. This applies doubly to
  the cross-app redirect flow in §9 — tokens in a URL can end up in browser history and
  server logs.
- Swap the in-memory session store for `connect-mongo` or `connect-redis` if
  you run more than one server instance.
- Add email verification and password-reset-via-email flows if you need them —
  the `isEmailVerified` and `passwordResetToken` fields are already on the model
  to support this.
- Consider adding audit logging for admin actions (role changes, deletions).
- Keep `ALLOWED_REDIRECT_URIS` and `ALLOWED_ORIGINS` as tight as possible — every
  entry is a destination this service will hand live session tokens to.
