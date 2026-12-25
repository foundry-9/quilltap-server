/**
 * The security headers every response carries, unless it set the header itself.
 *
 * `__tests__/unit/server/http/security-headers.test.ts` pins them.
 * `handleRequest` (`server/app.ts`) adds them to every answer, pages and API
 * alike.
 *
 * **A response's own header wins**: `serveStoredBytes` sets its own sandbox
 * policy and keeps it.
 *
 * Design: docs/developer/features/v5-0-server.md §5.5.
 */

/**
 * The page's content security policy.
 *
 * - `script-src` has no `'unsafe-eval'` and no `'unsafe-inline'`: the Angular
 *   build is compiled ahead of time and its `index.html` loads scripts by
 *   `src` only (`inlineCritical` is off in `angular.json`, so no inline
 *   `onload` handler is written);
 * - `'wasm-unsafe-eval'`: Graphviz (`@hpcc-js/wasm-graphviz`) compiles
 *   WebAssembly, which `script-src` otherwise refuses. It allows WebAssembly
 *   compilation and nothing else `eval` does;
 * - `style-src` keeps `'unsafe-inline'`: KaTeX and Mermaid write `style`
 *   attributes into what they draw, and themes are applied as `<style>`
 *   elements.
 *
 * Measured in Chromium against Mermaid, KaTeX, Graphviz and the PDF worker
 * (v5-0-angular.md §9, A1): only Graphviz needs the WebAssembly allowance.
 */
export const PAGE_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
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
