/**
 * Which UI the server answers pages with, and where the Angular dev server
 * is, read from the environment (`QUILLTAP_UI`, `QUILLTAP_NG_DEV_URL`, `PORT`).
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

/** Quilltap's port when `PORT` is unset, and the Angular dev server's beside it. */
const DEFAULT_PORT = 3000;
const DEFAULT_NG_PORT = 4200;

/** The address to open in a browser for the server `npm run dev` starts: Quilltap's own, never the Angular dev server's. */
export function quilltapDevUrl(port: string | undefined): string {
  const own = Number(port?.trim() || DEFAULT_PORT);
  return `http://localhost:${Number.isInteger(own) && own > 0 && own <= 65_535 ? own : DEFAULT_PORT}/`;
}

/**
 * Where `ng serve` listens when `QUILLTAP_NG_DEV_URL` is unset: as far above
 * Quilltap's own port as 4200 is above 3000 (3005 gives 4205), so that two
 * servers running at once never share one.
 */
export function defaultNgDevUrl(port: string | undefined): string {
  const own = Number(port?.trim() || DEFAULT_PORT);
  const offset = DEFAULT_NG_PORT - DEFAULT_PORT;
  let ngPort = DEFAULT_NG_PORT;
  if (Number.isInteger(own) && own > 0 && own <= 65_535) ngPort = own + offset <= 65_535 ? own + offset : own - offset;
  return `http://127.0.0.1:${ngPort}`;
}

/**
 * The Angular dev server's address, from `QUILLTAP_NG_DEV_URL` or, without it,
 * from `PORT`; throws when the first is not an `http:` or `https:` URL.
 */
export function resolveNgDevUrl(env: Record<string, string | undefined>): URL {
  const raw = env.QUILLTAP_NG_DEV_URL?.trim() || defaultNgDevUrl(env.PORT);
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

/**
 * Set by `npm run dev` on the server it starts when it could not start the
 * Angular dev server at all: the reason and the cure, for the page to show.
 */
export const NG_DEV_PROBLEM_VARIABLE = 'QUILLTAP_NG_DEV_PROBLEM';
