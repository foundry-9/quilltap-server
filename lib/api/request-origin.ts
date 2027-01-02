/**
 * Request-origin gate
 *
 * Quilltap is single-user and has no login, so the only thing standing between
 * the API and a hostile web page in the operator's own browser is the question
 * "did this request come from Quilltap's own pages?" This module is the one
 * place that question is answered. The HTTP gate (`handleRequest` in
 * `server/app.ts`), the WebSocket upgrade check (`lib/realtime/upgrade-auth.ts`)
 * and the development server's reload socket (`server/http/dev-proxy.ts`) call
 * it; nothing else should re-derive the rule.
 *
 * The rule, in two parts:
 *
 *  1. **The `Host` must be one we answer to.** Loopback names and addresses
 *     (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`), the host of
 *     `BASE_URL`, and anything listed in `QUILLTAP_ALLOWED_HOSTS`. A page on an
 *     attacker's domain that re-points its DNS at this machine still sends its
 *     own name as `Host`, so refusing unknown names is what defeats DNS
 *     rebinding. Any other IP address depends on what the server is bound to
 *     (`resolveBindAddress`, `lib/net/bind-address.ts`). Bound to loopback, a
 *     request that names another address came through something that forwards
 *     to it (or is for `0.0.0.0`, which some systems take to loopback), so such
 *     an address must be named in one of those two settings.
 *     Bound to anything else, the Docker image included, it answers to every
 *     IP address: the machine has addresses nobody listed, and rebinding needs
 *     a name.
 *  2. **A browser request must be same-origin.** When the browser says where a
 *     request came from (`Origin`, `Sec-Fetch-Site`), it must be this origin.
 *     A request carrying neither is a non-browser client (the CLI, the
 *     Electron shell's probes, `curl`), which is not the threat here.
 *
 * It reads the environment only for what the caller does not pass.
 *
 * @module lib/api/request-origin
 */

import { logger } from '@/lib/logger';
import { resolveBindAddress } from '@/lib/net/bind-address';
import { isLoopbackAddress } from '@/lib/net/ip-classifier';

const log = logger.child({ module: 'request-origin' });

/** Environment variable listing extra host names the server answers to. */
export const ALLOWED_HOSTS_ENV = 'QUILLTAP_ALLOWED_HOSTS';

export interface RequestOriginInput {
  /** The `Host` header (may include a port). */
  host: string | null | undefined;
  /** The `Origin` header, if any. */
  origin: string | null | undefined;
  /** The `Sec-Fetch-Site` header, if any. */
  secFetchSite: string | null | undefined;
}

export interface RequestOriginOptions {
  /**
   * Extra allowed host patterns. Defaults to the ones read from the
   * environment (`BASE_URL`, `QUILLTAP_ALLOWED_HOSTS`).
   */
  allowedHosts?: readonly string[];
  /**
   * Whether the browser-origin half applies. The HTTP gate passes `true` for API
   * requests and `false` for page navigations (which may arrive from a link
   * on another site and must still render).
   */
  requireSameOrigin: boolean;
  /**
   * Browser origins accepted besides the request's own. Defaults to the ones
   * read from the environment (`allowedOriginsFromEnv`).
   */
  allowedOrigins?: AllowedOrigins;
  /**
   * Whether the server is bound to loopback, where an IP address in `Host`
   * that is not loopback must be listed. Defaults to what `QUILLTAP_HOST` and
   * `HOSTNAME` decide, as `server/main.ts` binds.
   */
  loopbackBind?: boolean;
}

/**
 * Origins a browser request may come from when it is not addressed to its own
 * origin (a reverse proxy that rewrites `Host` still forwards the public
 * `Origin`). `origins` must match whole — scheme, host and port; `hostPatterns`
 * are the operator's explicit `QUILLTAP_ALLOWED_HOSTS` entries, matched by
 * host name.
 */
export interface AllowedOrigins {
  origins: readonly string[];
  hostPatterns: readonly string[];
}

export type RequestOriginVerdict =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * Strip the port from a `Host`-style value and lower-case it. Bracketed IPv6
 * keeps its brackets (`[::1]:3000` → `[::1]`).
 */
export function hostnameOf(hostHeader: string): string {
  const value = hostHeader.trim().toLowerCase();
  if (value.startsWith('[')) {
    const end = value.indexOf(']');
    return end === -1 ? value : value.slice(0, end + 1);
  }
  const colon = value.indexOf(':');
  return colon === -1 ? value : value.slice(0, colon);
}

const IPV4_LITERAL = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function isIpLiteral(hostname: string): boolean {
  if (IPV4_LITERAL.test(hostname)) return true;
  return hostname.startsWith('[') && hostname.endsWith(']');
}

function isLoopbackName(hostname: string): boolean {
  return hostname === 'localhost' || hostname.endsWith('.localhost');
}

/**
 * The allowed host patterns configured through the environment: the host of
 * `BASE_URL` and each comma-separated entry of `QUILLTAP_ALLOWED_HOSTS`.
 * A pattern is an exact host name or `*.example.com` for its subdomains.
 */
export function allowedHostsFromEnv(env: Record<string, string | undefined> = process.env): string[] {
  const hosts: string[] = [];
  const baseUrl = env.BASE_URL;
  if (baseUrl) {
    try {
      hosts.push(new URL(baseUrl).hostname.toLowerCase());
    } catch {
      // An unparseable BASE_URL names nothing.
    }
  }
  const extra = env[ALLOWED_HOSTS_ENV];
  if (extra) {
    for (const entry of extra.split(',')) {
      const trimmed = entry.trim().toLowerCase();
      if (trimmed) hosts.push(hostnameOf(trimmed));
    }
  }
  return hosts;
}

/**
 * The browser origins configured through the environment: the whole origin of
 * `BASE_URL`, and the host names listed in `QUILLTAP_ALLOWED_HOSTS`.
 */
export function allowedOriginsFromEnv(env: Record<string, string | undefined> = process.env): AllowedOrigins {
  const origins: string[] = [];
  const baseUrl = env.BASE_URL;
  if (baseUrl) {
    try {
      origins.push(new URL(baseUrl).origin.toLowerCase());
    } catch {
      // An unparseable BASE_URL names nothing.
    }
  }
  const hostPatterns: string[] = [];
  const extra = env[ALLOWED_HOSTS_ENV];
  if (extra) {
    for (const entry of extra.split(',')) {
      const trimmed = entry.trim().toLowerCase();
      if (trimmed) hostPatterns.push(hostnameOf(trimmed));
    }
  }
  return { origins, hostPatterns };
}

function matchesPattern(hostname: string, pattern: string): boolean {
  if (pattern.startsWith('*.')) {
    const suffix = pattern.slice(1); // ".example.com"
    return hostname.endsWith(suffix) && hostname.length > suffix.length;
  }
  return hostname === pattern;
}

/**
 * Whether the server should answer a request addressed to this `Host`.
 * `loopbackBind` says whether it is bound to loopback, where an IP address
 * other than loopback has to be listed like a name.
 */
export function isAllowedHost(
  hostHeader: string,
  allowedHosts: readonly string[],
  loopbackBind: boolean,
): boolean {
  const hostname = hostnameOf(hostHeader);
  if (!hostname) return false;
  if (isLoopbackName(hostname)) return true;
  if (isIpLiteral(hostname) && (!loopbackBind || isLoopbackAddress(hostname))) return true;
  return allowedHosts.some((pattern) => matchesPattern(hostname, pattern));
}

/**
 * Decide whether a request may proceed. Never throws.
 *
 * @example
 * const verdict = checkRequestOrigin(
 *   { host: req.headers.get('host'), origin: req.headers.get('origin'), secFetchSite: req.headers.get('sec-fetch-site') },
 *   { requireSameOrigin: true },
 * );
 */
export function checkRequestOrigin(
  input: RequestOriginInput,
  options: RequestOriginOptions,
): RequestOriginVerdict {
  const allowedHosts = options.allowedHosts ?? allowedHostsFromEnv();
  const host = input.host?.trim();
  if (!host) return { ok: false, reason: 'missing Host header' };
  const bind = resolveBindAddress({ quilltapHost: process.env.QUILLTAP_HOST, hostname: process.env.HOSTNAME });
  const loopbackBind = options.loopbackBind ?? bind.loopback;
  if (!isAllowedHost(host, allowedHosts, loopbackBind)) {
    log.debug('Host is not one the server answers to', {
      host: hostnameOf(host),
      loopbackBind,
      bindSource: options.loopbackBind === undefined ? bind.source : 'caller',
    });
    return { ok: false, reason: `host not allowed (${hostnameOf(host)}); add it to ${ALLOWED_HOSTS_ENV}` };
  }

  if (!options.requireSameOrigin) return { ok: true };

  const site = input.secFetchSite?.trim().toLowerCase();
  if (site && site !== 'same-origin' && site !== 'none') {
    return { ok: false, reason: `cross-site request (Sec-Fetch-Site: ${site})` };
  }

  const origin = input.origin?.trim();
  if (origin) {
    if (origin === 'null') return { ok: false, reason: 'opaque Origin' };
    let originHost: string;
    let originWhole: string;
    try {
      const parsed = new URL(origin);
      originHost = parsed.host.toLowerCase();
      originWhole = parsed.origin.toLowerCase();
    } catch {
      return { ok: false, reason: 'unparseable Origin' };
    }
    // Same origin, or an origin the operator named (a reverse proxy that
    // rewrites `Host` to the loopback address still forwards the public
    // `Origin`): `BASE_URL`'s whole origin, or a `QUILLTAP_ALLOWED_HOSTS` name.
    const named = options.allowedOrigins ?? allowedOriginsFromEnv();
    const originNamed =
      named.origins.includes(originWhole) ||
      named.hostPatterns.some((pattern) => matchesPattern(hostnameOf(originHost), pattern));
    if (originHost !== host.toLowerCase() && !originNamed) {
      return { ok: false, reason: `cross-origin request (origin ${originHost} vs host ${host})` };
    }
  }

  return { ok: true };
}
