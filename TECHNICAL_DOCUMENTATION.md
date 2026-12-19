# Nimbus — Technical Documentation & Build-From-Scratch Guide

This document explains how every part of Nimbus works, in enough depth that someone
who has never seen the codebase could rebuild it themselves. It's organized the way
you'd actually *build* the system — bottom-up, from data model to server to frontend —
rather than alphabetically by file.

If you just want to run or integrate the app, see `README.md` and `USAGE.md`. This
document is for understanding *why* the code is shaped the way it is.

## Table of contents

1. [System overview](#1-system-overview)
2. [Project structure](#2-project-structure)
3. [Data model](#3-data-model)
4. [Backend build order](#4-backend-build-order)
5. [Authentication & security flows](#5-authentication--security-flows)
6. [Frontend architecture](#6-frontend-architecture)
7. [Shared login service (SSO) architecture](#7-shared-login-service-sso-architecture)
8. [Testing architecture](#8-testing-architecture)
9. [Production considerations](#9-production-considerations)
10. [Build-from-scratch checklist](#10-build-from-scratch-checklist)

---

## 1. System overview

Nimbus is a **standalone identity and session service**. It has its own frontend, but
it's designed so other applications can outsource their login screen to it entirely —
see §7. At a glance:

```mermaid
graph TB
    subgraph "Browsers"
        HomeUser["Visitor<br/>(public home page)"]
        AppUser["User<br/>(login / dashboard)"]
    end

    subgraph "Other applications"
        AppA["Consuming App A<br/>(any language)"]
        AppB["Consuming App B<br/>(any language)"]
    end

    subgraph "Nimbus server (Express)"
        Static["Static frontend<br/>home.html / app.html / style.css / app.js"]
        API["REST API<br/>/api/auth, /api/users, /api/2fa"]
    end

    DB[("MongoDB<br/>users collection")]
    Google["Google OAuth"]
    GitHub["GitHub OAuth"]

    HomeUser -->|"GET /"| Static
    AppUser -->|"GET /app"| Static
    AppUser -->|"fetch()"| API
    AppA -->|"redirect user to<br/>/app?redirect=..."| Static
    AppB -->|"GET /api/auth/verify"| API
    API --> DB
    API <--> Google
    API <--> GitHub
```

**Key idea:** the API and the frontend are two independently useful things bundled in
one server. The frontend is a convenience (a working login UI out of the box); the API
— particularly `/api/auth/verify` and the redirect-based login flow — is what makes
Nimbus reusable across multiple applications instead of a one-off auth module.

### 1.1 Technology stack, and why

| Layer | Choice | Why this, not something else |
|---|---|---|
| Runtime | Node.js + Express | Minimal, unopinionated HTTP framework; easy to reason about middleware order, which matters a lot in an auth system |
| Database | MongoDB + Mongoose | Schema is simple (one main collection); Mongoose gives validation, hooks (password hashing), and a `select: false` mechanism for keeping secrets out of normal queries |
| Passwords | bcrypt (`bcryptjs`) | Industry-standard adaptive hashing; pure-JS variant avoids native build dependencies |
| Sessions between requests | JWT (access + refresh pair), **not** server-side sessions | Stateless tokens are what let *other applications* verify a user without querying Nimbus's database directly — see `/api/auth/verify` in §7 |
| OAuth | Passport.js (`passport-google-oauth20`, `passport-github2`) | Passport is the de facto standard for Express OAuth; strategies are swappable/extendable without touching route logic |
| 2FA | `speakeasy` (TOTP) + `qrcode` | TOTP is the standard behind every major authenticator app; no SMS costs or delivery reliability issues |
| Frontend | Plain HTML/CSS/JS, no framework, no build step | The whole point of Nimbus is to be a drop-in service — zero build tooling means `npm start` is the entire setup |
| Tests | Jest + Supertest (API) and Selenium (browser) | Supertest exercises the real Express app in-process (fast, no network); Selenium drives an actual browser against a real running server, which is the only way to catch UI-wiring bugs Supertest can't see |

---

## 2. Project structure

```
user-management-system/
├── app.js                  # Builds and configures the Express app (no listen, no DB connect)
├── server.js               # Thin entry point: connects DB, then app.listen()
├── config/
│   ├── db.js                # Mongoose connection
│   └── passport.js          # Google/GitHub OAuth strategies + account-linking logic
├── models/
│   └── User.js               # The one collection this whole system revolves around
├── middleware/
│   ├── auth.js                # requireAuth, requireRole, requireSelfOrAdmin
│   └── validate.js            # express-validator error handler
├── controllers/
│   ├── authController.js      # register, login, 2FA challenge, refresh, logout, verify
│   ├── userController.js      # user CRUD
│   └── twoFactorController.js # 2FA setup/verify/disable
├── routes/
│   ├── authRoutes.js
│   ├── userRoutes.js
│   └── twoFactorRoutes.js
├── utils/
│   ├── tokens.js               # JWT signing/verification helpers
│   └── redirect.js             # Allow-list validation for the SSO redirect flow
├── public/                   # Static frontend, served directly by Express
│   ├── home.html               # Public marketing page ("/")
│   ├── app.html                 # Login/register/2FA/dashboard SPA ("/app")
│   ├── style.css
│   └── app.js
├── integration-examples/     # Copy-paste starting points for OTHER apps
│   ├── requireNimbusAuth.js
│   └── example-consuming-app.html
└── tests/
    ├── system/                 # API tests: Jest + Supertest + in-memory MongoDB
    └── selenium/                # Browser tests: Jest + selenium-webdriver + headless Chrome
```

### 2.1 Module dependency graph

This is the order dependencies actually flow in — useful for knowing what you can
build/test in isolation:

```mermaid
graph LR
    serverJs["server.js"] --> appJs["app.js"]
    serverJs --> configDb["config/db.js"]
    appJs --> routesAuth["routes/authRoutes.js"]
    appJs --> routesUsers["routes/userRoutes.js"]
    appJs --> routes2fa["routes/twoFactorRoutes.js"]
    appJs --> configPassport["config/passport.js"]

    routesAuth --> ctrlAuth["controllers/authController.js"]
    routesUsers --> ctrlUsers["controllers/userController.js"]
    routes2fa --> ctrl2fa["controllers/twoFactorController.js"]

    routesAuth --> mwAuth["middleware/auth.js"]
    routesUsers --> mwAuth
    routes2fa --> mwAuth
    routesAuth --> mwValidate["middleware/validate.js"]
    routesUsers --> mwValidate

    ctrlAuth --> utilTokens["utils/tokens.js"]
    ctrlAuth --> utilRedirect["utils/redirect.js"]
    ctrlAuth --> model["models/User.js"]
    ctrlUsers --> model
    ctrl2fa --> model
    mwAuth --> utilTokens
    mwAuth --> model
    configPassport --> model
```

Notice everything terminates at `models/User.js` — it's the single source of truth
every other module reads from or writes to. This is why it's the first thing built in
§4.

---

## 3. Data model

There's exactly one collection: `users`. Everything else in the system — sessions,
roles, federated identities, 2FA — is modeled as fields or sub-documents on a user,
not separate collections. That's a deliberate simplicity choice: it keeps every read
in the system a single-document lookup.

```mermaid
classDiagram
    class User {
        String name
        String email
        String password
        String role
        Boolean isEmailVerified
        Boolean isActive
        Date lastLoginAt
        Number refreshTokenVersion
        String passwordResetToken
        Date passwordResetExpires
    }
    class providers {
        String google
        String github
    }
    class twoFactor {
        Boolean enabled
        String secret
        String[] backupCodes
    }
    User "1" *-- "1" providers : embedded
    User "1" *-- "1" twoFactor : embedded
```

`email` is unique-indexed. `password`, `twoFactor.secret`, `twoFactor.backupCodes`,
`passwordResetToken`, and `passwordResetExpires` are all declared `select: false` in
the schema — invisible on a normal query, explained in §3.1 below.

### 3.1 Field-by-field reasoning

- **`password` is optional.** A user who signs up via Google/GitHub never sets one.
  `comparePassword()` returns `false` if there's no password on the account, so
  OAuth-only accounts simply can't log in with a password until they set one later
  (via `PATCH /api/users/:id`) — at which point local login lights up automatically.

- **`select: false` on `password`, `twoFactor.secret`, `twoFactor.backupCodes`,
  `passwordResetToken`.** These fields are invisible to any normal `User.find()` /
  `User.findById()` call — you have to explicitly opt in with
  `.select('+password')`. This means it's structurally hard to accidentally leak a
  password hash or 2FA secret in an API response; you'd have to deliberately request
  it. `toSafeObject()` (see below) strips them again anyway, as a second layer.

- **`providers.google` / `providers.github`** hold the OAuth provider's own user ID
  (not a token). This is what account-linking checks against: if a Google login comes
  in with a `providers.google` value we've seen before, it's the same account, full
  stop — no email comparison needed.

- **`refreshTokenVersion`** is a single integer, not a token blacklist table. Every
  refresh token embeds the version that was current when it was issued
  (`utils/tokens.js`); bumping this number on the user document invalidates every
  refresh token ever issued to them in one write, with no list of revoked tokens to
  store, grow, or clean up. This is what powers "sign out of all sessions."

- **`isActive`** is checked on every authenticated request (`middleware/auth.js`) —
  disabling a user takes effect immediately, not just on next login, since the access
  token itself doesn't encode active/inactive status and gets re-checked against the
  database each time.

### 3.2 `toSafeObject()`

```js
UserSchema.methods.toSafeObject = function () {
  const obj = this.toObject();
  delete obj.password;
  delete obj.twoFactor?.secret;
  delete obj.twoFactor?.backupCodes;
  delete obj.passwordResetToken;
  delete obj.passwordResetExpires;
  delete obj.__v;
  return obj;
};
```

Every controller that returns a user to the client calls this instead of sending the
Mongoose document directly. It's a deliberate single choke point: even if a future
change to a controller accidentally does `.select('+password')` for some internal
check, `toSafeObject()` still strips it before it reaches JSON.

---

## 4. Backend build order

This is the order you'd actually write these files in, and why that order matters —
each step only depends on steps before it.

### Step 1 — `package.json`

Start by deciding the dependency set (see the stack table in §1.1), then
`npm install` them. Nothing to build yet, but it fixes the shape of everything after:
picking Mongoose means the next step is a schema; picking JWTs means there's no
session store to configure.

### Step 2 — Environment config (`.env` / `.env.example`)

Every secret and per-environment value (DB connection string, JWT secrets, OAuth
credentials, CORS/redirect allow-lists) lives in environment variables, never in code.
`.env.example` documents every variable the app reads, with no real values, so it
doubles as a checklist for anyone deploying it. `server.js` is the only file that calls
`require('dotenv').config()` — everything else just reads `process.env.*`, which keeps
`app.js` loadable in tests without a `.env` file existing at all (tests set the
variables they need directly, see §8).

### Step 3 — Database connection (`config/db.js`)

```js
async function connectDB() {
  await mongoose.connect(process.env.MONGO_URI);
}
```

Deliberately tiny and separate from `app.js`. Connecting to the database is an
*application startup* concern, not part of what makes the Express app itself — that
distinction is what lets tests build an `app` instance and point it at a different
(in-memory) database without touching this file at all.

### Step 4 — The `User` model (`models/User.js`)

Built first among the "real" code because everything else reads or writes it. Two
Mongoose features do the heavy lifting:

1. **A `pre('save')` hook hashes the password automatically:**
   ```js
   UserSchema.pre('save', async function (next) {
     if (!this.isModified('password') || !this.password) return next();
     const salt = await bcrypt.genSalt(12);
     this.password = await bcrypt.hash(this.password, salt);
     next();
   });
   ```
   This means no controller ever calls `bcrypt.hash()` directly — you just assign
   `user.password = 'newPlaintextPassword'` and `.save()`, and hashing happens
   automatically, only when the password actually changed (`isModified` guards against
   re-hashing an already-hashed password on unrelated updates).

2. **`select: false`** on sensitive fields, and **`comparePassword()`** /
   **`toSafeObject()`** as instance methods (see §3).

### Step 5 — Token utilities (`utils/tokens.js`)

Five small functions, each producing or checking one specific kind of JWT:

| Function | Produces/checks | Expiry | Used for |
|---|---|---|---|
| `signAccessToken` | Access token | 15 min (default) | Every authenticated API call |
| `signRefreshToken` | Refresh token | 7 days (default) | Getting a new access token without re-logging-in |
| `signPending2FAToken` | "2FA pending" token | 5 min | The gap between password-correct and code-correct during a 2FA login |
| `verifyAccessToken` / `verifyRefreshToken` / `verifyPending2FAToken` | — | — | Inverse of the above |

Splitting these into their own module (rather than inlining `jwt.sign()` calls in
controllers) means the token *shape* — what claims go in, what secret and expiry each
type uses — is defined in exactly one place. `signPending2FAToken` embeds a
`stage: '2fa_pending'` claim specifically so it can never be mistaken for a real access
token even if someone tried to use it as one — `verifyAccessToken` doesn't check for
that claim, but nothing in the codebase accepts a pending-2FA token anywhere an access
token is expected, and `verifyPending2FAToken` explicitly rejects tokens missing it.

### Step 6 — Redirect allow-list (`utils/redirect.js`)

A single exported function, `isAllowedRedirect(url)`, checking a candidate URL against
`ALLOWED_REDIRECT_URIS` (comma-separated env var) via prefix match. Built early and
kept tiny on purpose — it's a security boundary (preventing Nimbus from being used as
an open redirect), and small, single-purpose functions are the easiest kind to audit
and unit test in isolation. See §7 for how it's used.

### Step 7 — Middleware (`middleware/auth.js`, `middleware/validate.js`)

`middleware/auth.js` exports three composable pieces:

```mermaid
graph TD
    Request --> requireAuth["requireAuth<br/>(valid JWT? user exists & active?)"]
    requireAuth -->|attaches req.user| requireRole["requireRole('admin')<br/>(optional)"]
    requireAuth --> requireSelfOrAdmin["requireSelfOrAdmin('id')<br/>(optional)"]
    requireRole --> Controller
    requireSelfOrAdmin --> Controller
```

`requireAuth` is the foundation: it verifies the access token, loads the user fresh
from the database (so a since-disabled account is rejected even with a
still-technically-valid token), and attaches `req.user`. `requireRole` and
`requireSelfOrAdmin` both assume `req.user` already exists — they're always chained
*after* `requireAuth` in a route, never instead of it.

`middleware/validate.js` is a one-function adapter for `express-validator`: routes
declare validation rules inline (`body('email').isEmail()...`), and
`handleValidation` is the shared middleware that turns any failures into a consistent
`422` response, so every route doesn't reimplement that error-formatting.

### Step 8 — OAuth strategy config (`config/passport.js`)

Two Passport strategies (Google, GitHub) that both funnel into one shared function:

```js
async function findOrCreateFederatedUser({ provider, providerId, email, name, avatarUrl }) {
  // 1. Already linked to this provider? -> that's the account.
  // 2. An account with this email exists locally? -> link this provider to it.
  // 3. Otherwise -> create a brand new user.
}
```

This three-step lookup is the entire account-linking model in the system: it's what
lets someone register with a password, then later click "Sign in with Google" using
the same email, and land on the *same* account instead of a duplicate. Passport itself
only handles the OAuth handshake (redirecting to Google/GitHub, exchanging the
authorization code for a profile) — `findOrCreateFederatedUser` is regular
application code that decides what a "user" means once that handshake is done.

Passport is configured with `session: false` at the route level (see Step 10) — the
built-in `serializeUser`/`deserializeUser` here exist only to satisfy Passport's
internal API during the brief OAuth redirect handshake itself; Nimbus's real
authentication is entirely stateless JWTs afterward.

### Step 9 — Controllers

Controllers are where request handling logic actually lives; routes (Step 10) are just
wiring. Three files, one per resource:

**`controllers/authController.js`** — `register`, `login`, `loginVerify2FA`,
`refresh`, `logoutAll`, `verifyToken`. This is the biggest file because it owns the
most state transitions (see the sequence diagrams in §5). One helper worth calling
out:
```js
function resolveRedirect(redirect) {
  return isAllowedRedirect(redirect) ? redirect : undefined;
}
```
used identically in `register`, `login`, and `loginVerify2FA` so all three entry points
into "the user is now authenticated" handle the SSO redirect the same way.

**`controllers/userController.js`** — `createUser`, `listUsers` (with pagination +
search), `getUser`, `updateUser`, `deleteUser`, `getMe`. The one piece of business
logic worth noting is in `updateUser`:
```js
if (req.user.role === 'admin') {
  if (role !== undefined) user.role = role;
  if (isActive !== undefined) user.isActive = isActive;
}
```
— `role` and `isActive` are only ever applied if the *requester* is an admin, silently
ignored otherwise. This is enforced in the controller, not just the route middleware,
so a regular user editing their own profile can never smuggle a role change through
even though they're allowed to hit this endpoint for their own `name`/`email`/`password`.

**`controllers/twoFactorController.js`** — `setup2FA`, `verify2FA`, `disable2FA`.
Notice `setup2FA` generates and saves a secret but does **not** set
`twoFactor.enabled = true` — that only happens in `verify2FA`, once the user proves
they actually scanned the QR code correctly by submitting a valid code. This two-step
design prevents someone from locking themselves out by generating a secret they never
successfully paired with an app.

### Step 10 — Routes

Routes are declarative: for each endpoint, a list of middleware to run (validation,
auth, role checks) followed by the controller function. For example:

```js
router.patch(
  '/:id',
  requireSelfOrAdmin('id'),
  [ body('email').optional().isEmail()... ],
  handleValidation,
  userController.updateUser
);
```

reads top-to-bottom as: *check the requester is either this user or an admin, validate
the request body shape, then run the actual update logic.* Each route file also does
`router.use(requireAuth)` once at the top, rather than repeating it on every route —
so `userRoutes.js` and `twoFactorRoutes.js` both start with "everything below this line
requires a valid token," stated once.

### Step 11 — Assembling the app (`app.js`)

`app.js` exports a `createApp()` **function**, not an already-built `app` — this
matters for testing (§8): every test file gets a fresh instance instead of sharing
global state.

Middleware order here is deliberate and matters:

```mermaid
graph TD
    A["cors()"] --> B["express.json()"]
    B --> C["cookieParser()"]
    C --> D["session() — OAuth handshake only"]
    D --> E["passport.initialize() + passport.session()"]
    E --> F["/api/auth, /api/users, /api/2fa routes"]
    F --> G["/health"]
    G --> H["home.html at '/'"]
    H --> I["app.html at '/app' + '/app/*'"]
    I --> J["express.static(public/)"]
    J --> K["404 handlers"]
    K --> L["error-handling middleware (4 args)"]
```

Why this order:
- **CORS before everything** — a rejected cross-origin request should never reach
  business logic.
- **`express.json()` before routes** — controllers assume `req.body` is already
  parsed.
- **Session/Passport before routes, but only actually used by the OAuth routes** —
  Express middleware runs for every request regardless, but only
  `/api/auth/google(/callback)` and `/api/auth/github(/callback)` touch
  `req.session`/`req.user` in the Passport sense.
- **API routes before the frontend fallback routes** — otherwise `GET /api/whatever`
  for a route that doesn't exist would fall through to serving `app.html` instead of a
  clean `404 { error: ... }`.
- **`/` and `/app` explicit routes before `express.static`** — so those two paths are
  never accidentally shadowed if a file named `home.html`/`app.html` also gets matched
  by static's directory-index behavior.
- **Error-handling middleware last, and with 4 arguments** — Express identifies
  error-handling middleware specifically by its arity (`(err, req, res, next)`); it
  has to be registered after every route so errors thrown anywhere earlier bubble down
  to it.

### Step 12 — The entry point (`server.js`)

```js
require('dotenv').config();
const createApp = require('./app');
const connectDB = require('./config/db');

const app = createApp();
connectDB().then(() => app.listen(PORT, ...));
```

Four lines, on purpose. This file's only job is "load env vars, connect the database,
start listening" — every other line of behavior lives in `app.js`, which is what makes
`app.js` importable directly by Supertest without ever binding a real port (§8).

---

## 5. Authentication & security flows

### 5.1 Registration

```mermaid
sequenceDiagram
    participant B as Browser
    participant R as authRoutes
    participant C as authController.register
    participant M as User model

    B->>R: POST /api/auth/register {name, email, password}
    R->>R: validate body (express-validator)
    R->>C: handleValidation passes
    C->>M: findOne({email})
    M-->>C: null (no existing user)
    C->>M: User.create({name, email, password})
    Note over M: pre('save') hook hashes password
    C->>C: signAccessToken(user), signRefreshToken(user)
    C-->>B: 201 {user (safe), accessToken, refreshToken, redirectTo?}
```

### 5.2 Local login (no 2FA)

```mermaid
sequenceDiagram
    participant B as Browser
    participant C as authController.login
    participant M as User model

    B->>C: POST /api/auth/login {email, password}
    C->>M: findOne({email}).select('+password +twoFactor.secret')
    M-->>C: user document
    C->>C: user.comparePassword(password)
    alt password wrong or no local password
        C-->>B: 401 Invalid email or password
    else account disabled
        C-->>B: 403 Account is disabled
    else 2FA enabled
        C->>C: signPending2FAToken(user)
        C-->>B: 200 {twoFactorRequired: true, pendingToken}
        Note over B: see 5.3 — flow continues at /login/2fa
    else success
        C->>M: user.lastLoginAt = now(); save()
        C->>C: signAccessToken + signRefreshToken
        C-->>B: 200 {user, accessToken, refreshToken, redirectTo?}
    end
```

### 5.3 Local login with 2FA — the two-step handshake

This is the trickiest flow in the system because it's genuinely two separate requests
with a short-lived token bridging them, so the account is never left in a state where
password-only is sufficient:

```mermaid
sequenceDiagram
    participant B as Browser
    participant C as authController

    B->>C: POST /auth/login {email, password}
    Note over C: password correct, 2FA enabled
    C-->>B: 200 {twoFactorRequired: true, pendingToken (5 min expiry)}
    Note over B: UI shows the 2FA challenge screen

    B->>C: POST /auth/login/2fa {pendingToken, code}
    C->>C: verifyPendingToken(pendingToken)
    alt code is a valid TOTP (speakeasy, ±1 time step)
        C->>C: issue real accessToken + refreshToken
    else code matches a bcrypt-hashed backup code
        C->>C: remove that backup code (single use), issue tokens
    else neither matches
        C-->>B: 401 Invalid authentication code
    end
    C-->>B: 200 {user, accessToken, refreshToken, usedBackupCode, redirectTo?}
```

Why a separate `pendingToken` instead of, say, a flag in the session: it keeps the
whole system stateless. The token itself *is* the proof that step 1 (password) already
succeeded — nothing needs to be stored server-side between the two requests, which
means it works identically whether the two requests hit the same server process or, in
a horizontally-scaled deployment, two different ones.

### 5.4 Setting up 2FA (from an already-authenticated session)

```mermaid
sequenceDiagram
    participant B as Browser
    participant C as twoFactorController

    B->>C: POST /2fa/setup (authenticated)
    C->>C: speakeasy.generateSecret()
    C->>C: save secret to user, enabled still false
    C->>C: qrcode.toDataURL(otpauth_url)
    C-->>B: {qrCodeDataUrl, manualEntryKey}
    Note over B: user scans QR with an authenticator app

    B->>C: POST /2fa/verify {code}
    C->>C: speakeasy.totp.verify(secret, code)
    alt valid
        C->>C: generate 10 backup codes, bcrypt-hash each
        C->>C: twoFactor.enabled = true; save()
        C-->>B: {backupCodes} (shown once, never again)
    else invalid
        C-->>B: 400 Invalid code
    end
```

`enabled` only flips to `true` in the second call — see the reasoning in §4, Step 9.

### 5.5 Federated login (Google / GitHub)

```mermaid
sequenceDiagram
    participant B as Browser
    participant N as Nimbus (authRoutes)
    participant P as Passport strategy
    participant G as Google/GitHub
    participant M as User model

    B->>N: GET /api/auth/google
    N->>G: redirect to consent screen
    G-->>B: user approves
    B->>N: GET /api/auth/google/callback?code=...
    N->>P: passport.authenticate('google')
    P->>G: exchange code for profile
    G-->>P: profile {id, email, name, photo}
    P->>M: findOrCreateFederatedUser(...)
    Note over M: match by providers.google,<br/>else by email,<br/>else create new
    M-->>P: user
    P-->>N: req.user = user
    N->>N: signAccessToken + signRefreshToken
    N-->>B: 302 redirect to /app?accessToken=...&refreshToken=...
```

### 5.6 Refreshing an expired access token

```mermaid
sequenceDiagram
    participant B as Browser
    participant C as authController.refresh
    participant M as User model

    B->>C: POST /auth/refresh {refreshToken}
    C->>C: verifyRefreshToken(refreshToken)
    C->>M: findById(payload.sub)
    alt user.refreshTokenVersion !== payload.v
        C-->>B: 401 Refresh token has been revoked
    else
        C->>C: sign new accessToken + refreshToken
        C-->>B: 200 {accessToken, refreshToken}
    end
```

"Sign out of all sessions" (`POST /auth/logout-all`) works by incrementing
`refreshTokenVersion` on the user document — every refresh token issued before that
moment now carries a stale `v` and fails this comparison, in one write, with no token
blacklist to maintain.

### 5.7 Role-based access control, end to end

```mermaid
sequenceDiagram
    participant B as Browser
    participant Auth as requireAuth
    participant Role as requireRole('admin')
    participant Ctrl as Controller

    B->>Auth: request with Authorization: Bearer <token>
    Auth->>Auth: verifyAccessToken(token)
    Auth->>Auth: User.findById(payload.sub)
    alt token invalid/expired, or user missing/inactive
        Auth-->>B: 401
    else
        Auth->>Role: req.user attached
        alt req.user.role !== 'admin'
            Role-->>B: 403 Insufficient permissions
        else
            Role->>Ctrl: next()
            Ctrl-->>B: 200 { ... }
        end
    end
```

`requireSelfOrAdmin('id')` follows the identical shape, just comparing
`req.user._id === req.params.id` instead of checking a role.

---

## 6. Frontend architecture

No framework, no bundler, no build step — one `app.js` file managing all UI state with
plain DOM APIs. This is a deliberate constraint: because Nimbus is meant to be dropped
into other people's projects, `npm start` needing to be the *entire* setup was more
important than any framework convenience.

### 6.1 Two HTML entry points, one shared script

- **`home.html`** (`/`) — static marketing content, no JavaScript state beyond page
  chrome. Its "Sign in" / "Get started" links just point at `/app` (optionally
  `/app?view=register`).
- **`app.html`** (`/app`) — one page containing *every* view (login, register, 2FA
  challenge, profile, security, users table, all four modals) as sibling `<section>`
  elements, most `hidden` by default. `app.js` toggles the `hidden` attribute to
  "navigate" — there's no router, no page reloads once you're on `/app`.

### 6.2 View state machine

```mermaid
stateDiagram-v2
    [*] --> CheckToken: page load

    CheckToken --> LoggedOut: no token / token invalid
    CheckToken --> Profile: valid token

    state LoggedOut {
        Login --> Register: tab click
        Register --> Login: tab click
        Login --> TwoFactorChallenge: twoFactorRequired
        TwoFactorChallenge --> Login: cancel
    }

    LoggedOut --> Profile: login/register/2FA success
    LoggedOut --> [*]: SSO redirect (external app)

    state Profile {
        [*] --> MyProfile
        MyProfile --> Security: nav click
        Security --> Users: nav click (admin only)
        Users --> MyProfile: nav click
    }

    Profile --> LoggedOut: sign out of all sessions
```

### 6.3 The `api()` / `apiAuth()` pair

Every network call in `app.js` funnels through one of two functions:

```js
async function api(path, { method, body, auth }) { /* fetch + JSON, throws on !res.ok */ }

async function apiAuth(path, opts) {
  try {
    return await api(path, { ...opts, auth: true });
  } catch (err) {
    // access token probably expired — try one silent refresh, then retry once
  }
}
```

`apiAuth` is what every authenticated view (profile, security, users table) calls. If
the access token has expired, it transparently exchanges the refresh token for a new
pair and retries the original request *once* — the user never sees a failed request
just because 15 minutes passed. If the refresh token has also expired or been revoked,
it clears storage and drops the user back to the login screen. This single retry
wrapper is what lets every other function in the file pretend tokens never expire.

### 6.4 Rendering the users table without a framework

`userRowHtml(u)` returns an HTML string for one row (with `escapeHtml()` applied to
every user-controlled field, since there's no framework auto-escaping here);
`loadUsersTable()` fetches a page of users and does one `tbody.innerHTML = ...join('')`
call. This is simple enough to be safe at this scale (tens to low hundreds of rows per
page, paginated server-side) without needing virtual-DOM diffing — if the Users view
ever needed to handle thousands of live-updating rows, that'd be the point to reach for
a framework.

---

## 7. Shared login service (SSO) architecture

This is the piece that turns Nimbus from "an app with a login page" into "a login page
for apps." Two independent mechanisms, usually used together:

### 7.1 Redirect-based login

```mermaid
sequenceDiagram
    participant U as User's browser
    participant App as Consuming App
    participant N as Nimbus

    U->>App: clicks "Log in"
    App->>U: redirect to {NIMBUS}/app?redirect={APP_CALLBACK_URL}
    U->>N: GET /app?redirect=...
    N-->>U: login/register UI (ssoRedirect stored in app.js state)
    U->>N: submits login (or completes OAuth)
    N->>N: isAllowedRedirect(redirect)? (utils/redirect.js)
    alt redirect is trusted
        N-->>U: redirect to {APP_CALLBACK_URL}?accessToken=...&refreshToken=...
        U->>App: lands back on APP_CALLBACK_URL with tokens
    else redirect missing/untrusted
        N-->>U: shows Nimbus's own dashboard instead
    end
```

The validation (`utils/redirect.js`) is enforced **server-side**, independently for
every entry point that can complete a login — `register`, `login`, `loginVerify2FA`
all call the same `resolveRedirect()` helper, and the OAuth callbacks re-check
`req.query.state` (see below) the same way. The frontend never decides where to send
tokens; it only ever acts on a `redirectTo` value the server already validated.

### 7.2 Carrying the redirect through OAuth

Google/GitHub logins leave Nimbus's page entirely (the browser is on Google's or
GitHub's domain during consent), so the `redirect` query param can't just be read off
`window.location` when the callback fires — it has to travel through the OAuth
handshake itself. Nimbus uses the OAuth2 `state` parameter for exactly this, since
providers are required by spec to echo it back verbatim:

```js
router.get('/google', (req, res, next) => {
  const redirect = isAllowedRedirect(req.query.redirect) ? req.query.redirect : '';
  passport.authenticate('google', { scope: [...], session: false, state: redirect })(req, res, next);
});

router.get('/google/callback', passport.authenticate('google', { session: false }), (req, res) => {
  const target = isAllowedRedirect(req.query.state) ? req.query.state : `${CLIENT_URL}/app`;
  res.redirect(`${target}?accessToken=${accessToken}&refreshToken=${refreshToken}`);
});
```

Notice the allow-list check happens **twice** — once before sending the user to
Google/GitHub (so we never even ask them to carry an untrusted value), and again on
the way back (so Nimbus never trusts a `state` value blindly, in case it was tampered
with in transit).

### 7.3 Token verification — the piece that makes it framework/language-agnostic

Redirect-based login gets tokens *to* another application. `GET /api/auth/verify` is
how that application checks those tokens are still good, on every request, without
needing Nimbus's JWT secret:

```mermaid
sequenceDiagram
    participant App as Consuming App's backend
    participant N as Nimbus

    App->>N: GET /api/auth/verify<br/>Authorization: Bearer <token>
    N->>N: requireAuth middleware (same one every Nimbus route uses)
    alt token valid, user active
        N-->>App: 200 {valid: true, user: {...}}
    else
        N-->>App: 401
    end
```

This is deliberately just `requireAuth` + a one-line controller
(`controllers/authController.js: verifyToken`) — it reuses the exact same
verification path every other Nimbus endpoint already trusts, rather than a parallel
implementation that could drift out of sync. Because it's a plain HTTP call, the
consuming application can be written in anything — `integration-examples/` includes a
Node/Express example (`requireNimbusAuth.js`, with a small in-memory cache so it's not
called on literally every request) and shows the equivalent as a two-line Python
snippet in `USAGE.md`.

---

## 8. Testing architecture

```mermaid
graph TB
    subgraph "System tests (tests/system/)"
        Jest1["Jest"] --> Supertest
        Supertest -->|"in-process, no network"| AppInstance["app.js: createApp()"]
        AppInstance --> MemMongo1[("mongodb-memory-server")]
    end

    subgraph "Selenium tests (tests/selenium/)"
        Jest2["Jest"] --> WebDriver["selenium-webdriver<br/>(headless Chrome)"]
        WebDriver -->|"real HTTP, real DOM"| RealServer["app.listen(0) on a free port"]
        RealServer --> MemMongo2[("mongodb-memory-server")]
    end
```

**Why two suites instead of one.** Supertest calls `app` directly as a function — it
never opens a real socket, so it's fast (a full run is seconds) and perfect for
checking response codes, JSON shapes, and business rules (can a regular user escalate
their own role? no). But it can't tell you the "Edit" button is actually wired to the
right modal, or that a role `<select>` correctly updates the table after saving —
that's DOM/JS wiring, which only a real browser exercises. Selenium is slower and
needs more infrastructure (a real Chrome binary) but is the only way to test what a
user actually experiences.

**Why `mongodb-memory-server` in both.** Every test run gets a throwaway, real MongoDB
instance (not a mock) that's wiped between tests (`clearDatabase()`) and torn down
after. This means tests exercise the actual Mongoose schema, hooks, and validation —
not a simplified stand-in that could behave differently — while never touching a
developer's real database.

**Why `app.js` had to be split from `server.js` (§4, Step 12) for this to work at
all.** Supertest needs a bare Express app object to wrap; if `server.js` had connected
to a hardcoded database and called `app.listen()` as a side effect of merely being
`require()`'d, there'd be no way to point it at the test database instead, or to avoid
binding a real port during a test run.

**Isolation pattern**, used identically by every test file:
```js
beforeAll(async () => { app = await setupTestEnvironment(); });  // once per file
afterEach(async () => { await clearDatabase(); });                // between every test
afterAll(async () => { await teardownTestEnvironment(); });       // once per file
```
Every individual `test()` starts from zero users — nothing about one test can leak
into another.

---

## 9. Production considerations

A few of the choices above are intentionally left for whoever deploys this to
tighten, rather than baked in, because they trade complexity for security in ways
that depend on the deployment:

- **Tokens are delivered via redirect query strings** (both the OAuth callback and the
  cross-app SSO flow). This is the simplest thing that works and is fine for
  development, but query strings end up in browser history and server access logs.
  Production deployments should swap this for a short-lived one-time code that's
  exchanged for the real tokens via a follow-up POST request.
- **Sessions use in-memory storage** (`express-session`'s default `MemoryStore`),
  which only exists for the brief OAuth handshake and is fine for a single process —
  but won't share state across multiple server instances behind a load balancer.
  Swap in `connect-mongo` or `connect-redis` if you scale horizontally.
- **`ALLOWED_ORIGINS` and `ALLOWED_REDIRECT_URIS`** should be kept as short as
  possible in production — every entry is a destination this service will hand live
  session tokens to.
- **No email verification or password-reset-via-email flow ships by default** — the
  `isEmailVerified` and `passwordResetToken` fields exist on the model specifically so
  these can be added without a schema migration.

---

## 10. Build-from-scratch checklist

A condensed, ordered version of §4–§7, if you're rebuilding this system yourself and
want a checklist to follow rather than prose:

1. `npm init`, install the stack from §1.1.
2. Write `.env.example` first — deciding what configuration your app needs before
   writing code that reads it keeps the two in sync.
3. `config/db.js` — one function, connect to Mongo.
4. `models/User.js` — schema, `select: false` on secrets, password-hashing hook,
   `comparePassword`, `toSafeObject`.
5. `utils/tokens.js` — sign/verify functions for access, refresh, and pending-2FA
   tokens.
6. `utils/redirect.js` — the SSO allow-list check (build this even before you need
   it; it's a security primitive, not a feature).
7. `middleware/auth.js` + `middleware/validate.js`.
8. `config/passport.js` — OAuth strategies, and the account-linking
   `findOrCreateFederatedUser` function.
9. Controllers, one resource at a time: auth, then users, then 2FA. Write the
   sequence diagram for each flow (§5) *before* the code — it's the same design step,
   just on paper first.
10. Routes: wire validation → auth middleware → controller, for each endpoint.
11. `app.js`: assemble middleware in the order from §4 Step 11, mount routes, serve
    the frontend last.
12. `server.js`: four lines — load env, connect DB, listen.
13. Frontend: `home.html` (public), `app.html` (the SPA), `app.js` with the
    `api()`/`apiAuth()` pattern from §6.3 as the very first thing you write, since
    every view depends on it.
14. Tests: system tests alongside each controller as you write it; Selenium tests
    once the frontend views they exercise exist.
15. Add the SSO layer (§7) last, once the core login/CRUD/2FA system works standalone
    — it's additive on top of endpoints that already work, not a prerequisite for them.
