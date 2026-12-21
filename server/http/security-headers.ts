/**
 * The security headers every response carries, unless it set the header itself.
 *
 * The seven static headers and the page's content security policy are the ones
 * `next.config.js` `headers()` sent until the 5.0 port's V3, byte for byte;
 * `__tests__/unit/server/http/security-headers.test.ts` pins them. API answers
 * get them from `handleRequest` (`server/app.ts`), pages from
 * `server/http/pages.ts`. The policy keeps `'unsafe-eval'` until the 5.0 port's
 * cutover (spec 4 C3), because Next's pages still need it.
 *
 * **A response's own header wins.** That one rule replaced the path regex
 * `next.config.js` needed (a Next config header overrode a route's header of
 * the same name): `serveStoredBytes` sets its own sandbox policy and keeps it.
 *
 * Design: docs/developer/features/v5-0-server.md §5.5.
 */

/** The page's content security policy. */
export const PAGE_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://api.openai.com https://api.anthropic.com https://openrouter.ai",
  "frame-src 'self'",
  "frame-ancestors 'self'",
].join('; ');

/** Every default header, as `[name, value]`, in the order they are set. */
export const SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['X-DNS-Prefetch-Control', 'on'],
  ['Strict-Transport-Security', 'max-age=31536000; includeSubDomains'],
  ['X-Frame-Options', 'SAMEORIGIN'],
  ['X-Content-Type-Options', 'nosniff'],
  ['X-XSS-Protection', '1; mode=block'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Permissions-Policy', 'geolocation=(), microphone=(), camera=()'],
  ['Content-Security-Policy', PAGE_CONTENT_SECURITY_POLICY],
];

/**
 * `response` with every default header it does not already carry. The
 * headers are set in place when the response allows it; a response whose
 * headers are immutable (from `fetch`, `Response.redirect`) is copied first.
 */
export function withSecurityHeaders(response: Response): Response {
  const missing = SECURITY_HEADERS.filter(([name]) => !response.headers.has(name));
  if (missing.length === 0) return response;
  try {
    for (const [name, value] of missing) response.headers.set(name, value);
    return response;
  } catch {
    const headers = new Headers(response.headers);
    for (const [name, value] of missing) headers.set(name, value);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}
