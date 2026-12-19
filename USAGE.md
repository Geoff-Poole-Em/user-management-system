# Use Nimbus as the login service for another application

This guide can be copied into a consuming application's project. It explains how to run Nimbus, configure it for that application, and delegate sign-in to Nimbus instead of building a separate login and user management system.

Nimbus is a standalone identity service with a hosted login page, shared user directory, local password login, optional Google/GitHub login, TOTP two-factor authentication, and token APIs. The consuming application sends the browser to Nimbus to sign in, receives Nimbus tokens at a registered callback, and verifies them with Nimbus. The consuming app still owns its product-specific authorization, such as which projects a user can access.

> **Protocol and security note:** Nimbus implements a custom redirect-and-token integration. It is not an OpenID Connect or SAML provider and does not provide a standard authorization-code/PKCE flow. The current callback puts bearer tokens in the URL. For production, use a reviewed OIDC provider or first add a one-time code exchange and secure, server-managed sessions. See [Security and limitations](#7-security-and-limitations).

## 1. Run Nimbus

Run Nimbus as a separate service reachable by the user's browser and the consuming application's backend:

```bash
npm install
cp .env.example .env
npm start
```

Configure `.env` in the Nimbus deployment:

| Variable | Required | Purpose |
|---|---|---|
| `MONGO_URI` | Yes | MongoDB connection string for the shared user directory. |
| `JWT_SECRET` | Yes | Long, random secret for access and pending-2FA tokens. |
| `JWT_REFRESH_SECRET` | Yes | A separate long, random secret for refresh tokens. |
| `SESSION_SECRET` | Yes | Secret for the OAuth handshake session. |
| `CLIENT_URL` | Yes for OAuth fallback | Public Nimbus URL, such as `https://login.example.com`; fallback destination is `${CLIENT_URL}/app`. |
| `ALLOWED_REDIRECT_URIS` | For consuming apps | Comma-separated callback URLs Nimbus may redirect back to. |
| `ALLOWED_ORIGINS` | Only for browser API calls | Comma-separated origins permitted to call Nimbus APIs from JavaScript. Defaults to `CLIENT_URL`. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL` | Optional | Google OAuth credentials and Nimbus callback URL. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_CALLBACK_URL` | Optional | GitHub OAuth credentials and Nimbus callback URL. |
| `JWT_EXPIRES_IN`, `JWT_REFRESH_EXPIRES_IN` | Optional | Token lifetimes; defaults are `15m` and `7d`. |

Generate secrets instead of using sample placeholders:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Register OAuth provider callback URLs on the Nimbus domain, such as `https://login.example.com/api/auth/google/callback` and `https://login.example.com/api/auth/github/callback`. Provider sign-in only works when its credentials are configured on Nimbus; the consuming app does not need provider secrets.

## 2. Register the consuming application's callback

Choose a fixed HTTPS callback route in the consuming app, for example:

```text
https://app.example.com/auth/nimbus/callback
```

Add it to Nimbus's `.env`:

```dotenv
ALLOWED_REDIRECT_URIS=https://app.example.com/auth/nimbus/callback
```

Keep entries narrow. The current implementation parses the URL but checks the allow-list with a string prefix match, not strict origin/path equality. Harden this validation before relying on it for a public production service.

`ALLOWED_ORIGINS` is a separate CORS setting. It is generally unnecessary when the browser only navigates to Nimbus and the consuming app's backend calls Nimbus. Add the consuming app's origin only if its browser JavaScript calls Nimbus APIs directly:

```dotenv
ALLOWED_ORIGINS=https://login.example.com,https://app.example.com
```

## 3. Send users to Nimbus

Build a sign-in link in the consuming application and URL-encode the callback:

```js
const NIMBUS_URL = 'https://login.example.com';
const CALLBACK_URL = 'https://app.example.com/auth/nimbus/callback';

const signInUrl = new URL('/app', NIMBUS_URL);
signInUrl.searchParams.set('redirect', CALLBACK_URL);
// Navigate the browser to signInUrl.toString() when the user chooses Sign in.
```

Nimbus hosts registration and sign-in. Users can use local credentials or a configured social provider. After successful login, including any 2FA challenge, Nimbus returns the browser to the callback with `accessToken` and `refreshToken` query parameters. If the redirect is absent or rejected, login still succeeds but the user stays on Nimbus.

## 4. Receive the callback and establish an app session

The callback should read the tokens immediately and remove them from browser history. Prefer sending them to the consuming app's backend over HTTPS, verifying them there, then setting an `HttpOnly`, `Secure`, `SameSite` session cookie. Do not leave tokens in analytics, logs, referrer headers, browser history, or error reports.

Illustrative browser parsing (this does **not** make URL token delivery safe):

```js
const params = new URLSearchParams(window.location.search);
const accessToken = params.get('accessToken');
const refreshToken = params.get('refreshToken');
window.history.replaceState({}, '', window.location.pathname);

if (!accessToken || !refreshToken) {
  // Show a failed sign-in state and a retry link.
} else {
  // Send the tokens to your own backend for verification and session setup.
}
```

Do not treat the presence of callback parameters as proof of authentication. Verify the access token with Nimbus before creating a local app session. Do not accept a callback destination from arbitrary user input.

## 5. Verify tokens and protect the consuming app

The consuming backend calls Nimbus server-to-server:

```http
GET https://login.example.com/api/auth/verify
Authorization: Bearer <accessToken>
```

On success Nimbus returns `valid: true` and a safe user profile. A `401` means the token is missing, invalid, expired, or belongs to a deleted or inactive user. Treat network failures as an authentication-service failure; do not accept a token you could not verify.

Python example:

```python
import requests

def verify_nimbus_token(token):
    response = requests.get(
        "https://login.example.com/api/auth/verify",
        headers={"Authorization": f"Bearer {token}"},
        timeout=5,
    )
    if response.status_code != 200:
        return None
    return response.json()["user"]
```

For Express, save the following as `requireNimbusAuth.js` and set `NIMBUS_URL` to the Nimbus base URL. It attaches the verified profile as `req.nimbusUser`:

```js
const NIMBUS_URL = process.env.NIMBUS_URL || 'https://login.example.com';
const cache = new Map();
const CACHE_TTL_MS = 30_000;

async function requireNimbusAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing Authorization header' });

  const cached = cache.get(token);
  if (cached && cached.expiresAt > Date.now()) {
    req.nimbusUser = cached.user;
    return next();
  }

  try {
    const response = await fetch(`${NIMBUS_URL}/api/auth/verify`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return res.status(401).json({ error: 'Invalid or expired token' });

    const { user } = await response.json();
    cache.set(token, { user, expiresAt: Date.now() + CACHE_TTL_MS });
    req.nimbusUser = user;
    return next();
  } catch {
    return res.status(502).json({ error: 'Could not reach the login service' });
  }
}

module.exports = requireNimbusAuth;
```

Use it on protected routes:

```js
const requireNimbusAuth = require('./requireNimbusAuth');

app.get('/account', requireNimbusAuth, (req, res) => {
  res.json({ name: req.nimbusUser.name, email: req.nimbusUser.email });
});
```

This example requires Node 18+ and caches verifications for 30 seconds in a per-process, unbounded map. A cache can delay recognition of a disabled/deleted account until expiry. For production, use a bounded/shared cache with a deliberate revocation window, or verify each request. Do not rely on Nimbus's global `role` for product permissions unless that shared role model is what your app needs.

## 6. Refresh and sign out

Access tokens expire after 15 minutes by default. Exchange a refresh token:

```http
POST https://login.example.com/api/auth/refresh
Content-Type: application/json

{"refreshToken":"<refreshToken>"}
```

The response contains a new access and refresh token. If refresh fails, clear the consuming app's session and send the user through Nimbus sign-in again. Refresh tokens remain valid until expiry or until the user uses Nimbus's “Sign out of all sessions” action. The endpoint does not implement per-token rotation/reuse detection, and refresh does not itself reject inactive accounts; verify every newly issued access token before granting access.

For local sign-out, destroy the consuming app's own session and discard its tokens. To revoke all of a user's Nimbus refresh tokens, call `POST /api/auth/logout-all` with their Nimbus access token. Access tokens otherwise expire naturally unless the user is disabled or deleted.

## 7. Security and limitations

- **Tokens in query strings:** callback URLs can be recorded in browser history, proxy/server logs, monitoring, and referrer data. A short-lived, single-use authorization code exchanged server-to-server is the preferred production design, but is not implemented here.
- **Not standard OIDC/SAML:** Nimbus does not expose discovery metadata, ID tokens, standard scopes, PKCE, or standard protocol libraries. Integrations use the custom endpoints described in this guide.
- **Redirect matching:** the current redirect allow-list uses string-prefix matching after URL parsing, not strict URL equality. Keep entries narrow and harden validation before broad public use.
- **Shared identity, separate permissions:** all apps share Nimbus user accounts. A Nimbus `admin` role is global; each consuming app should enforce its own resource access rules.
- **Browser storage:** the Nimbus sample frontend uses `localStorage`. Prefer a backend session in an `HttpOnly`, `Secure`, `SameSite` cookie for consuming apps. XSS can expose tokens held by browser code.
- **HTTPS and secrets:** use HTTPS, unique production secrets, server-side OAuth credentials, restricted database access, and tight redirect/origin allow-lists.
- **OAuth account linking:** Nimbus links a provider identity to an existing Nimbus account with a matching email. Account policy should account for this behavior.

## 8. Useful endpoints

| Endpoint | Use |
|---|---|
| `GET /app?redirect=<callback>` | Hosted login/register UI for a consuming app. |
| `GET /api/auth/verify` | Validate an access token and retrieve the user's safe profile. |
| `POST /api/auth/refresh` | Exchange a refresh token for a new token pair. |
| `POST /api/auth/logout-all` | Revoke all refresh tokens for the authenticated user. |
| `GET /api/users/me` | Fetch the current user's profile (authenticated). |

This guide and the middleware above are self-contained. In the Nimbus source project, `README.md` has local setup and full API details, `TECHNICAL_DOCUMENTATION.md` explains internals, and `integration-examples/example-consuming-app.html` shows a minimal browser redirect example.

## 9. Troubleshooting

- **User returns to Nimbus instead of the consuming app:** check that the callback is allowed in `ALLOWED_REDIRECT_URIS`; verify protocol, host, path, and trailing slash.
- **`/api/auth/verify` returns 401:** send `Authorization: Bearer <accessToken>`; access tokens expire quickly, so refresh or start a new login.
- **Browser API calls fail CORS:** add the exact frontend origin (scheme, host, port) to `ALLOWED_ORIGINS`. Server-to-server calls do not use browser CORS.
- **Google/GitHub login fails:** configure credentials on Nimbus and ensure the provider callback exactly matches Nimbus's `*_CALLBACK_URL`.
- **OAuth returns to the wrong base URL:** set `CLIENT_URL` to Nimbus's public URL and add the consuming callback to `ALLOWED_REDIRECT_URIS`.
