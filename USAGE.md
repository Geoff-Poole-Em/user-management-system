# Usage Guide

A practical, copy-paste-oriented guide to running Nimbus and wiring it into other
applications. For architecture and endpoint-by-endpoint detail, see `README.md` —
this file is the "how do I actually use this" version.

---

## 1. Run it

```bash
npm install
cp .env.example .env
```

Open `.env` and fill in at minimum:

| Variable | Required? | Notes |
|---|---|---|
| `MONGO_URI` | Yes | A running MongoDB instance |
| `JWT_SECRET`, `JWT_REFRESH_SECRET`, `SESSION_SECRET` | Yes | Long random strings — generate with `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_CALLBACK_URL` | Only for Google login | From https://console.cloud.google.com/apis/credentials |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` / `GITHUB_CALLBACK_URL` | Only for GitHub login | From https://github.com/settings/developers |
| `ALLOWED_ORIGINS` | Only if another app calls this API from the browser | Comma-separated |
| `ALLOWED_REDIRECT_URIS` | Only if using this as a shared login service | Comma-separated, see §3 below |

Start it:

```bash
npm run dev     # auto-restarts on change
# or
npm start
```

- **http://localhost:3000** — public home page, no login needed
- **http://localhost:3000/app** — sign in, register, or (once logged in) manage your account

## 2. Run the tests

```bash
npm test              # API/system tests (Jest + Supertest + in-memory MongoDB)
npm run test:selenium # browser tests (Selenium + headless Chrome)
npm run test:all      # both
```

First run of either suite downloads a one-time binary (a MongoDB server for the system
tests, a matching ChromeDriver for the Selenium tests) — needs internet access once,
then it's cached. You'll also need Google Chrome installed for the Selenium suite.

## 3. Use it as the login for another application

This is the part that makes Nimbus reusable rather than single-app: any other
application — a separate Node service, a Python backend, a mobile app, anything that
can make an HTTP request — can send its users here to log in and get a token back.

### Step 1 — Trust the other app's callback URL

In Nimbus's `.env`:

```
ALLOWED_REDIRECT_URIS=https://myotherapp.com/auth/callback
```

Nimbus will only ever hand tokens back to URLs on this list. Anything else is silently
ignored (the user still logs in — they just land on Nimbus's own dashboard instead of
being sent back out).

### Step 2 — Send users to Nimbus to log in

From the other application, link (or redirect) to:

```
https://your-nimbus-instance.com/app?redirect=https://myotherapp.com/auth/callback
```

The user registers or signs in — locally, with Google, or with GitHub, whichever you've
enabled — entirely on Nimbus's UI. You don't build any of this screen yourself.

### Step 3 — Handle the callback in your app

Nimbus redirects the browser to:

```
https://myotherapp.com/auth/callback?accessToken=...&refreshToken=...
```

Grab those two values off the query string and store them however your app normally
stores auth state (localStorage, a cookie you set yourself, secure device storage on
mobile, etc.), then strip them from the URL. See
`integration-examples/example-consuming-app.html` for a minimal working version of
this whole round trip.

### Step 4 — Verify the token on your own backend

Every protected route in your own app should check the token with Nimbus before
trusting it. One HTTP call, no shared secrets:

**cURL / any language:**
```bash
curl https://your-nimbus-instance.com/api/auth/verify \
  -H "Authorization: Bearer <accessToken>"
```
```json
{ "valid": true, "user": { "_id": "...", "name": "Ada Lovelace", "email": "ada@example.com", "role": "user" } }
```
A `401` means the token is missing, invalid, expired, or belongs to a disabled/deleted user.

**Python (requests):**
```python
import requests

def verify_nimbus_token(token):
    res = requests.get(
        "https://your-nimbus-instance.com/api/auth/verify",
        headers={"Authorization": f"Bearer {token}"}
    )
    if res.status_code != 200:
        return None
    return res.json()["user"]
```

**Node/Express** — copy `integration-examples/requireNimbusAuth.js` directly into your
project:
```js
const requireNimbusAuth = require('./requireNimbusAuth');

app.get('/dashboard', requireNimbusAuth, (req, res) => {
  res.json({ message: `Hello ${req.nimbusUser.name}` });
});
```
It caches successful verifications for 30 seconds in memory so you're not calling
Nimbus on every request — swap that for Redis if you run more than one instance of
your app.

### Step 5 — Refreshing tokens

Access tokens expire quickly (15 minutes by default). When one expires, have your app
call:

```bash
curl -X POST https://your-nimbus-instance.com/api/auth/refresh \
  -H "Content-Type: application/json" \
  -d '{"refreshToken": "<refreshToken>"}'
```

which returns a new `accessToken` + `refreshToken` pair, or a `401` if the refresh
token itself has expired or been revoked (e.g. the user signed out of all sessions) —
at which point send the user back through Step 2.

### If your app's frontend calls Nimbus directly from the browser

Add its origin to `ALLOWED_ORIGINS` in Nimbus's `.env` as well:

```
ALLOWED_ORIGINS=https://myotherapp.com
```

This is separate from `ALLOWED_REDIRECT_URIS` — origins control CORS (can your app's
JS call the API at all), redirect URIs control where login can hand tokens back to.

## 4. Common setups at a glance

| You want... | Do this |
|---|---|
| Just this app's own login | Nothing extra — `/app` works out of the box |
| A second app to log in via Nimbus | Add its callback to `ALLOWED_REDIRECT_URIS` |
| That second app's frontend to call Nimbus's API directly | Also add its origin to `ALLOWED_ORIGINS` |
| Multiple apps sharing one Nimbus instance | Add each app's callback/origin as its own comma-separated entry |
| An admin to manage everyone's accounts across all apps | Give that user the `admin` role in the Users tab — one user store, shared by every app that trusts this Nimbus instance |

## 5. Troubleshooting

- **"Not allowed by CORS"** — the calling origin isn't in `ALLOWED_ORIGINS`.
- **Redirect after login lands on Nimbus's own dashboard instead of my app** — the
  `redirect` URL isn't an exact-prefix match for anything in `ALLOWED_REDIRECT_URIS`.
  Check for trailing slashes and http vs https mismatches.
- **`/api/auth/verify` always returns 401** — check the token isn't expired (access
  tokens are short-lived by design; use `/api/auth/refresh`), and that you're sending
  `Authorization: Bearer <token>`, not just the raw token.
- **Google/GitHub login redirects to the wrong place** — double-check
  `GOOGLE_CALLBACK_URL` / `GITHUB_CALLBACK_URL` match exactly what's registered in
  the Google/GitHub developer console, including protocol and trailing slashes.
