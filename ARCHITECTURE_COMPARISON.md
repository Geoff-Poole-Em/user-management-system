# Embedded Package vs. Standalone Service — Architecture Comparison

This document compares two ways to make Nimbus's user-management code reusable across
multiple applications, and gives a recommendation. It assumes you've already read
`TECHNICAL_DOCUMENTATION.md` for how the system currently works.

**The two options:**

- **Option A — Embedded package.** Turn the auth/user-management code into an npm
  package (`@yourorg/auth-kit`). Each application installs it as a dependency, mounts
  it into its own Express app, and runs it in its own process against its own
  database. There is no separately-running Nimbus service — the code lives inside
  every consuming application.

- **Option B — Standalone service.** Keep Nimbus as one independently deployed
  application (what's already built). Other applications never import its code; they
  integrate over the network — redirecting users to it to log in, and calling
  `/api/auth/verify` to check tokens — exactly as described in `USAGE.md` §3.

## Executive summary

**Recommendation: Option B (standalone service), with one addition — publish a thin,
non-sensitive client SDK as a small npm package to make *integration* convenient,
without embedding the user-management system itself.**

The deciding factor is what "reusable across multiple applications" is actually for.
If the goal is genuinely shared identity — one person, one account, one login, usable
across every app you build — that's single sign-on by definition, and single sign-on
requires a single source of truth for who's logged in. An embedded package gives you
shared *code*, but each installation still owns its own database, its own JWT secret,
and its own user records — so logging into App A does not log you into App B. You'd
have duplicated user-management, not shared user-management, and you'd have signed up
for keeping N copies of security-sensitive code (password hashing, token signing,
OAuth credential handling) patched in lockstep across every app that depends on it.

The full reasoning, and how to build either option, follows below.

---

## Table of contents

1. [Option A — Embedded package](#1-option-a--embedded-package)
2. [Option B — Standalone service](#2-option-b--standalone-service)
3. [Side-by-side comparison](#3-side-by-side-comparison)
4. [Recommendation, in full](#4-recommendation-in-full)
5. [Implementing Option A](#5-implementing-option-a)
6. [Implementing Option B](#6-implementing-option-b)
7. [The hybrid approach (what's actually recommended)](#7-the-hybrid-approach-whats-actually-recommended)
8. [Migration path between the two](#8-migration-path-between-the-two)

---

## 1. Option A — Embedded package

```mermaid
graph TB
    subgraph "App One (own process)"
        A1["App One's own code"] --> PKG1["@yourorg/auth-kit"]
        PKG1 --> DB1[("App One's own MongoDB")]
    end
    subgraph "App Two (own process)"
        A2["App Two's own code"] --> PKG2["@yourorg/auth-kit"]
        PKG2 --> DB2[("App Two's own MongoDB")]
    end
    NPM[("npm registry")] -.->|"npm install"| PKG1
    NPM -.->|"npm install"| PKG2
```

The auth/user-management logic — models, controllers, routes, middleware, the
password hashing, JWT signing, OAuth strategies, everything — is packaged and
published like any other library. Each application `npm install`s it, configures it
with its own environment variables, and mounts it into its own Express app. There is
no network hop between "the app" and "the auth system" — they're the same process.

### Pros

- **No network dependency at request time.** Auth checks are in-process function
  calls, not HTTP calls to another service — no latency, no "what if the auth service
  is down" failure mode.
- **No separate infrastructure to run.** Nothing new to deploy, monitor, or scale
  independently — it rides along with whatever's already hosting the consuming app.
- **Full customization per app.** One app can add fields to the user schema, change
  password rules, or swap in different OAuth providers without affecting any other
  app, since each installation is an independent copy.
- **Data stays local.** An app that has strict data-residency requirements keeps its
  users' data in its own database, under its own control, by default.
- **Works offline / in air-gapped environments**, since there's no external service to
  reach.

### Cons

- **Not actually single sign-on.** Because each app has its own database (usually —
  see below), a user has to register separately with every app. You get shared code,
  not shared identity. (You *can* point every app at the same database and share a
  `JWT_SECRET`, which recovers SSO — but at that point you've recreated a shared
  service without the benefits of one: a central place to patch, monitor, and enforce
  security policy. See "the worst of both worlds" note in §3.)
- **Security patches don't propagate automatically.** A vulnerability found in the
  password-reset logic, a JWT library CVE, a bcrypt rounds recommendation change —
  every one of these requires every consuming app to bump the dependency version and
  redeploy. In practice, some of them lag, and now you have several different security
  postures running in production simultaneously.
- **Every app carries the full dependency weight.** `mongoose`, `passport`,
  `bcryptjs`, `speakeasy`, `qrcode`, `jsonwebtoken`, `express-session` and friends
  become dependencies of *every single application*, whether or not that app needs
  federated login or 2FA.
- **Language lock-in.** This only works for other Node.js/Express applications. A
  Python, Go, or mobile-native app gets nothing from this package.
- **Duplicated operational surface.** Every app needs its own Mongo instance (or its
  own database within a shared cluster) provisioned, backed up, and secured for user
  data — N times instead of once.
- **No central place to see "who are all our users."** An admin dashboard for one
  app's users tells you nothing about any other app's users, because they're
  different databases.

### Technical implications

- **Versioning discipline becomes load-bearing.** You need real semver practice and a
  changelog, because a breaking change to the package's API (e.g. a new required
  config option) breaks every consuming app's build until they update.
- **Shared secrets across apps become optional, not structural.** Whether two
  installations of this package can accept each other's tokens depends entirely on
  whether their operators chose to configure the same `JWT_SECRET` — nothing in the
  architecture enforces or assumes that.
- **Testing burden multiplies.** Each consuming app's CI needs to exercise the
  package's auth flows in the context of that app's own setup, since bugs can emerge
  from how it's mounted/configured, not just from the package's own logic.

---

## 2. Option B — Standalone service

```mermaid
graph TB
    subgraph "Nimbus (one deployment)"
        Nimbus["Auth logic + user data"]
        DB[("One MongoDB — the source of truth")]
        Nimbus --> DB
    end
    App1["App One<br/>(any language)"] -->|"redirect to log in<br/>+ /api/auth/verify"| Nimbus
    App2["App Two<br/>(any language)"] -->|"redirect to log in<br/>+ /api/auth/verify"| Nimbus
    App3["App Three<br/>(any language)"] -->|"redirect to log in<br/>+ /api/auth/verify"| Nimbus
```

This is what's already built in this project. Nimbus runs once, as its own deployed
application with its own database. Other applications never see its source code —
they integrate purely over HTTP: redirecting users to Nimbus to log in (§7 of
`TECHNICAL_DOCUMENTATION.md`), and calling `GET /api/auth/verify` to check tokens
(also §7). See `USAGE.md` §3 for the integration steps from a consuming app's point of
view.

### Pros

- **Real single sign-on.** One account, one database, usable by every application that
  trusts this Nimbus instance. Log in once, and `/api/auth/verify` recognizes you
  everywhere.
- **One place to patch.** A security fix — a dependency CVE, a rate-limiting change, a
  stronger password policy — is deployed once and every consuming application benefits
  immediately, with no coordination required from other teams.
- **Language- and framework-agnostic.** Because integration is plain HTTP
  (`/api/auth/verify`, the redirect flow), a Python, Go, Java, or mobile-native app
  gets the exact same benefit as a Node.js one. Nothing about the *integration* is
  Node-specific — only the reference example client happens to be.
- **One admin surface.** The Users tab shows every user across every app that uses
  this Nimbus instance — one place to disable a compromised account, audit who has
  admin access, or see login activity, instead of N disconnected places.
- **Independent scaling.** The auth service can be scaled, cached, and optimized
  separately from the applications that use it, based on its own traffic patterns.
- **Smaller consuming applications.** Other apps carry zero auth-specific
  dependencies — no `passport`, no `bcryptjs`, no `speakeasy` — just an HTTP call.

### Cons

- **A network dependency now sits on the critical path of every consuming app's
  authentication.** If Nimbus is down, no app that depends on it can authenticate new
  requests (this needs to be actively mitigated — see below).
- **Added latency per verification** compared to an in-process function call — usually
  low single-digit milliseconds on a local network, but real, and something to design
  around (caching, see below).
- **Separate operational responsibility.** Someone has to run this: monitoring,
  uptime, backups, scaling, on-call. It's one more service in the fleet, not zero.
- **A blast radius for outages/incidents.** Because it's shared infrastructure, an
  incident (outage, breach, bug) affects every consuming application simultaneously,
  rather than being contained to one app.
- **Less per-app customization.** All consuming apps share the same user schema, same
  password rules, same set of OAuth providers, unless the service is deliberately
  built to be configurable per tenant.

### Technical implications

- **The two "cons" above with the biggest real-world impact — availability and
  latency — both have standard, well-understood mitigations, already applied in this
  codebase:**
  - `integration-examples/requireNimbusAuth.js` caches successful verifications for
    30 seconds in memory, so a consuming app isn't calling Nimbus on literally every
    request.
  - Running more than one Nimbus instance behind a load balancer, with a shared
    session store (`connect-mongo`/`connect-redis` — already flagged as a production
    consideration in `TECHNICAL_DOCUMENTATION.md` §9), removes the single point of
    failure.
  - Because auth is JWT-based rather than server-session-based, a consuming app can
    keep functioning for already-authenticated users for the lifetime of their access
    token (15 minutes by default) even during a brief Nimbus outage — only *new*
    logins and token refreshes are blocked.
- **The redirect-based login flow and `ALLOWED_REDIRECT_URIS`/`ALLOWED_ORIGINS`
  allow-lists (§7 of `TECHNICAL_DOCUMENTATION.md`) are the security boundary that
  makes "any app can integrate" safe** — without them, this would be an open
  redirect / arbitrary-origin CORS hole.
- **API versioning matters here too, just at the HTTP layer instead of npm's.** A
  breaking change to `/api/auth/verify`'s response shape breaks every consuming app at
  once; this argues for careful, additive-only evolution of the public API surface
  (or a versioned URL prefix, e.g. `/api/v2/auth/verify`, once real changes are
  needed).

---

## 3. Side-by-side comparison

| Dimension | Option A — Embedded package | Option B — Standalone service |
|---|---|---|
| **True SSO (one login, many apps)** | No, unless you share a DB + secret across every installation (see note below) | Yes, by design |
| **Security patch propagation** | Manual — every app updates its dependency and redeploys | Automatic — one deploy fixes it everywhere |
| **Network dependency at auth time** | None | Yes — mitigated with caching + redundancy |
| **Cross-language support** | Node.js/Express only | Any language, via plain HTTP |
| **Per-app customization** | Full — each installation is independent | Limited, unless the service supports multi-tenant config |
| **Operational surface** | Duplicated N times (N databases, N deployments) | Centralized (one service, one database) — but one more thing to run |
| **Dependency weight on consuming apps** | High (auth libraries in every app) | Near zero (one HTTP call) |
| **Central visibility into all users** | No — every app's users are in a separate database | Yes — one admin dashboard |
| **Blast radius of an incident** | Contained to one app | Shared across every consuming app |
| **Works offline / air-gapped** | Yes | No (needs network access to the service) |
| **Best fit** | A single team, single language, genuinely wants independent user bases per app | Multiple apps/teams/languages that should share one identity system |

**A note on "just share the database":** it's tempting to think Option A can get SSO
too, by pointing every installation at the same MongoDB and giving them the same
`JWT_SECRET`. At that point, though, you've built a *distributed monolith* — the
worst combination of both approaches. You still have all of Option A's cons (patches
must be redeployed everywhere, in lockstep this time because they all touch the same
data) plus most of Option B's cons (a shared dependency every app now needs to be up
for, a shared blast radius) — without Option B's benefit of a single, independently
deployable, independently patchable service. If you're going to share data and
secrets across apps, you want one process owning that data, which is Option B.

---

## 4. Recommendation, in full

**Use Option B — the standalone service — as the source of truth for identity, for
any situation involving more than one application.** The core argument: "user
management system reusable across multiple applications" and "single sign-on" are, in
practice, the same requirement, and single sign-on requires a single owner of user
data. A package can distribute *code*; it cannot distribute *state*. Whatever owns the
`users` collection is the real authority, and there can meaningfully only be one of
those per identity domain.

Reach for **Option A instead** only when the applications in question deliberately
should **not** share a login — e.g. a vendor building a product they'll white-label
and hand to separate customers, each needing fully isolated user data and the ability
to run without any dependency on your infrastructure. That's a real and valid case; it
just isn't "reuse across multiple applications I'm building," it's "distribute a
building block to parties who need independence from each other and from you."

Given this project's own README and `USAGE.md` already frame Nimbus explicitly as "one
login system, every app you build" and build in the redirect flow + `/api/auth/verify`
specifically to support that, Option B is also simply the option this codebase is
already built for — §5–7 below cover implementing both regardless, for completeness
and for the white-label case.

---

## 5. Implementing Option A

This restructures the existing code (models, controllers, routes, middleware, config)
into an installable package that exports a **factory function**, rather than a
ready-built Express app — this is what lets each consuming app mount it at whatever
path it wants, alongside its own routes, in its own process.

### 5.1 Package structure

```
@yourorg/auth-kit/
├── package.json
├── index.js                # public entry point — exports createAuthKit()
├── src/
│   ├── models/User.js       # same schema as this project's models/User.js
│   ├── controllers/          # same controllers, unchanged
│   ├── routes/                # same routes, unchanged
│   ├── middleware/
│   └── config/passport.js
└── README.md
```

Everything under `src/` is copied nearly verbatim from this project's
`models/`, `controllers/`, `routes/`, `middleware/`, `config/` — the *logic* doesn't
change moving to Option A, only how it's packaged and mounted.

### 5.2 The factory function (`index.js`)

```js
const express = require('express');
const mongoose = require('mongoose');
const createUserModel = require('./src/models/User');
const buildAuthRoutes = require('./src/routes/authRoutes');
const buildUserRoutes = require('./src/routes/userRoutes');
const buildTwoFactorRoutes = require('./src/routes/twoFactorRoutes');

function createAuthKit(options = {}) {
  const {
    mongooseConnection = mongoose, // let the host app share its own connection
    jwtSecret,
    jwtRefreshSecret,
    sessionSecret,
    googleOAuth,                    // { clientId, clientSecret, callbackUrl } or undefined
    githubOAuth
  } = options;

  if (!jwtSecret || !jwtRefreshSecret) {
    throw new Error('auth-kit requires jwtSecret and jwtRefreshSecret');
  }

  const User = createUserModel(mongooseConnection);
  const router = express.Router();

  router.use('/auth', buildAuthRoutes({ User, jwtSecret, jwtRefreshSecret, googleOAuth, githubOAuth }));
  router.use('/users', buildUserRoutes({ User, jwtSecret }));
  router.use('/2fa', buildTwoFactorRoutes({ User, jwtSecret }));

  return { router, User };
}

module.exports = createAuthKit;
```

The key structural difference from this project's current code: `jwtSecret`,
`googleOAuth`, etc. are **passed in as configuration**, not read from
`process.env` directly inside the package. Reading `process.env` from inside a
published package is a common source of confusing bugs — the host app's environment
variable naming might differ from the package's expectations. Passing config
explicitly makes the contract obvious and testable.

### 5.3 Using it from a consuming application

```js
// In the consuming app's own server.js
const express = require('express');
const createAuthKit = require('@yourorg/auth-kit');

const app = express();
app.use(express.json());

const authKit = createAuthKit({
  jwtSecret: process.env.AUTH_JWT_SECRET,
  jwtRefreshSecret: process.env.AUTH_JWT_REFRESH_SECRET,
  googleOAuth: {
    clientId: process.env.GOOGLE_CLIENT_ID,
    clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    callbackUrl: process.env.GOOGLE_CALLBACK_URL
  }
});

app.use('/api', authKit.router);   // now this app has /api/auth/*, /api/users/*, /api/2fa/*

// ...the rest of this app's own routes, completely independent
app.get('/api/orders', requireAuthFromKit, (req, res) => { /* this app's own logic */ });

app.listen(3000);
```

### 5.4 What you're signing up for operationally

- **Publishing**: a private npm registry (GitHub Packages, a self-hosted Verdaccio, or
  a paid private npm org) — auth code shouldn't go on the public npm registry.
- **Versioning discipline**: semver, a changelog, and ideally automated tests that run
  against multiple versions of the package to catch breaking changes before they ship.
- **A deprecation policy**: when you fix a security issue, how long do older versions
  stay supported, and how do you notify every consuming team to upgrade?
- **Frontend included or not**: this project's `/public` frontend would need its own
  decision — either published as static assets the host app serves itself, or left out
  entirely and each consuming app builds its own login UI against the package's API
  (in which case you've lost the "working login screen out of the box" benefit).

---

## 6. Implementing Option B

This is what's already built in this repository — the condensed version:

1. **Deploy Nimbus once**, with its own MongoDB, its own `JWT_SECRET`/`JWT_REFRESH_SECRET`,
   and TLS in front of it (see `TECHNICAL_DOCUMENTATION.md` §9 for production
   hardening).
2. **For each application that should use it for login:**
   - Add that application's callback URL to `ALLOWED_REDIRECT_URIS`.
   - If that application's *frontend* will call Nimbus's API directly (rather than
     only its backend), also add its origin to `ALLOWED_ORIGINS`.
   - Send users to `{NIMBUS_URL}/app?redirect={that app's callback URL}` to log in —
     full flow in `USAGE.md` §3, Steps 2–3.
   - On that application's backend, verify incoming tokens against
     `GET /api/auth/verify` — either with a raw HTTP call (any language, see the
     Python example in `USAGE.md` §3, Step 4) or by copying
     `integration-examples/requireNimbusAuth.js` directly into a Node.js app.
3. **Nothing about Nimbus's own code changes per consuming app** — every application
   configuration lives in Nimbus's environment variables (the allow-lists), not in
   forked or modified code.

The full sequence diagrams for this flow are in `TECHNICAL_DOCUMENTATION.md` §7.

---

## 7. The hybrid approach (what's actually recommended)

Option B for identity and data ownership, plus a **thin client SDK** published as an
npm package — not a re-packaging of the auth system itself, just a small convenience
wrapper around calling it. This gets Option A's "easy to install and use" developer
experience without reintroducing any of its cons, because the package contains no
user data, no secrets, and no security-sensitive logic — it's a typed HTTP client.

```mermaid
graph LR
    subgraph "Consuming app (Node.js)"
        AppCode["App's own code"] --> SDK["@yourorg/nimbus-client<br/>(thin npm package)"]
    end
    SDK -->|"HTTPS: /api/auth/verify,<br/>/api/auth/refresh"| Nimbus["Nimbus<br/>(standalone service, Option B)"]
```

### 7.1 What the SDK package contains

Essentially `integration-examples/requireNimbusAuth.js` from this project, generalized
and published properly:

```
@yourorg/nimbus-client/
├── package.json
├── index.js            # exports requireNimbusAuth(options), verifyToken(), refreshToken()
└── README.md
```

```js
// index.js — the entire package, roughly
function createNimbusClient({ nimbusUrl, cacheTtlMs = 30000 }) {
  const cache = new Map();

  async function verifyToken(token) {
    const cached = cache.get(token);
    if (cached && cached.expiresAt > Date.now()) return cached.user;

    const res = await fetch(`${nimbusUrl}/api/auth/verify`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    if (!res.ok) return null;

    const { user } = await res.json();
    cache.set(token, { user, expiresAt: Date.now() + cacheTtlMs });
    return user;
  }

  function requireAuth() {
    return async (req, res, next) => {
      const token = (req.headers.authorization || '').replace('Bearer ', '');
      const user = token && (await verifyToken(token));
      if (!user) return res.status(401).json({ error: 'Not authenticated' });
      req.user = user;
      next();
    };
  }

  return { verifyToken, requireAuth };
}

module.exports = createNimbusClient;
```

```js
// Usage in any Node.js app
const createNimbusClient = require('@yourorg/nimbus-client');
const nimbus = createNimbusClient({ nimbusUrl: 'https://login.yourorg.com' });

app.get('/dashboard', nimbus.requireAuth(), (req, res) => {
  res.json({ message: `Hello ${req.user.name}` });
});
```

### 7.2 Why this specific split works

- The package is safe to publish **publicly** on npm (or share freely across teams) —
  it holds no secrets, no user data, and a compromise of the package itself can't leak
  credentials, because it never has any.
- Non-Node applications aren't left out — they use the same `/api/auth/verify` call
  directly (§3 of `USAGE.md`), just without a published client for their language yet.
  Writing an equivalent thin client for Python/Go/etc. is now a small, low-risk task,
  since it's just an HTTP wrapper, not a reimplementation of auth logic.
- Every security-sensitive change (password hashing, token signing, OAuth handling)
  still lives in exactly one place — Nimbus itself — so the "patch once, fixed
  everywhere" property from Option B is fully preserved.
- Teams get a genuinely nice `npm install`-and-go experience for the *integration*
  part, which is the actual developer-experience win people usually want from
  "embeddable package" in the first place.

---

## 8. Migration path between the two

**Starting with Option B and later needing Option A's isolation** (e.g. you're
white-labeling the product): export the package described in §5 from the same
`models/`/`controllers/`/`routes/` source — they don't need to diverge, since the
underlying logic is identical either way. The Nimbus service can keep running for
your own applications while the packaged version ships separately to third parties.

**Starting with Option A and later needing Option B's SSO** (the more common
direction — teams often start with "just copy the auth code into each app" for
speed, then feel the pain once there are 3+ apps and users are asking why they have to
log in separately everywhere): stand up one deployment of the existing package's
Express app as its own service, pick one installation's database as the canonical one
(or migrate all of them into a fresh one), and switch every consuming app from
mounting the package locally to calling the now-standalone service instead — which is
exactly the integration pattern in §6. The controller/route/model code barely changes;
what changes is which process it runs in and who's allowed to call it over the network
instead of importing it directly.
