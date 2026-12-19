// Validates that a `redirect` URL supplied by a caller (another application
// sending its users here to log in) is one of the URLs an operator has
// explicitly trusted, via the ALLOWED_REDIRECT_URIS env var. This prevents
// this service from being used as an open redirect.
//
// ALLOWED_REDIRECT_URIS is a comma-separated list of trusted prefixes, e.g.:
//   ALLOWED_REDIRECT_URIS=https://app-one.example.com/auth/callback,https://app-two.example.com/callback

function getAllowedRedirects() {
  return (process.env.ALLOWED_REDIRECT_URIS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function isAllowedRedirect(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    // Must be a well-formed absolute URL.
    // eslint-disable-next-line no-new
    new URL(url);
  } catch {
    return false;
  }
  return getAllowedRedirects().some((allowed) => url.startsWith(allowed));
}

module.exports = { isAllowedRedirect, getAllowedRedirects };
