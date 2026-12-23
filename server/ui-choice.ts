/**
 * Which UI the server answers pages with, and where the Angular dev server
 * is, read from the environment (`QUILLTAP_UI`, `QUILLTAP_NG_DEV_URL`).
 *
 * Imports nothing, so that both readers can load it: `server/http/pages.ts`,
 * in the server, and `server/dev-supervisor.ts`, which must decide the same
 * thing before the server exists and may not load `lib/`.
 */

/** The two UIs one server can serve until React is deleted (5.0 port, spec 4 C3). */
export type QuilltapUi = 'react' | 'angular';

/** The UI `QUILLTAP_UI` names: `angular` when unset or empty; throws on any value but `react` and `angular`. */
export function resolveUi(value: string | undefined): QuilltapUi {
  const ui = value?.trim().toLowerCase() ?? '';
  if (ui === '' || ui === 'angular') return 'angular';
  if (ui === 'react') return 'react';
  throw new Error(`QUILLTAP_UI must be "react" or "angular", not "${value}"`);
}

/** Where `ng serve` listens unless `QUILLTAP_NG_DEV_URL` says otherwise. */
export const DEFAULT_NG_DEV_URL = 'http://127.0.0.1:4200';

/** The dev server's address from `QUILLTAP_NG_DEV_URL`; throws when it is not an `http:` or `https:` URL. */
export function resolveNgDevUrl(value: string | undefined): URL {
  const raw = value?.trim() || DEFAULT_NG_DEV_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error(`QUILLTAP_NG_DEV_URL is not a URL: ${raw}`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(`QUILLTAP_NG_DEV_URL must be an http: or https: URL: ${raw}`);
  }
  return url;
}

/**
 * Set by `npm run dev` on the server it starts: the process id of the Angular
 * dev server it started too. Absent when it started none. With it the server
 * can tell a dev server that is still compiling from one nobody is running.
 */
export const NG_DEV_PID_VARIABLE = 'QUILLTAP_NG_DEV_PID';
