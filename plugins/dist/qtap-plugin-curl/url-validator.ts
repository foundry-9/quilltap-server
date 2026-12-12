/**
 * The curl tool's URL allowlist.
 *
 * The user lists the URLs curl may fetch; this module parses that list and
 * matches a URL against it, by its parsed scheme, host, port and path. It is
 * passed to the host's guarded fetch as `allowUrl`, which asks it before the
 * first request and before every redirect hop. Whether an address is public
 * is the host's question (`safeFetch`), never this plugin's.
 */

import type { UrlPattern } from './types';

/** The message for a URL the allowlist does not cover. */
export const NOT_IN_ALLOWLIST = 'URL not in allowlist. Configure allowed URL patterns in tool settings.';

/**
 * A host as patterns compare it: without IPv6 brackets or a zone, lowercased,
 * without a trailing dot.
 */
function comparableHost(host: string): string {
  let h = host.trim();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  const zone = h.indexOf('%');
  if (zone !== -1) h = h.slice(0, zone);
  return h.toLowerCase().replace(/\.$/, '');
}

// ============================================================================
// ALLOWLIST PATTERNS
// ============================================================================

const escapeRegex = (s: string): string => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
const globToSegment = (s: string): string => escapeRegex(s).replace(/\*/g, '[^/]*');

/**
 * Parse URL patterns from configuration string.
 *
 * A pattern is `[http://|https://]host[:port][/path]`. In the host, `*`
 * matches any run of characters within the host only; in the path, `*`
 * matches within one path segment. A pattern without a path allows any path;
 * one with a path allows that path and everything beneath it. A pattern
 * without a port allows the scheme's default port only.
 *
 * @param patternsString Newline-separated list of patterns
 * @returns Array of parsed URL patterns
 */
export function parseUrlPatterns(patternsString: string): UrlPattern[] {
  if (!patternsString || typeof patternsString !== 'string') {
    return [];
  }

  const out: UrlPattern[] = [];
  for (const raw of patternsString.split('\n')) {
    const pattern = raw.trim();
    if (!pattern || pattern.startsWith('#')) continue;

    let rest = pattern;
    let scheme: string | null = null;
    const schemeMatch = rest.match(/^(https?):\/\//i);
    if (schemeMatch) {
      scheme = schemeMatch[1].toLowerCase();
      rest = rest.slice(schemeMatch[0].length);
    } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rest)) {
      continue; // other schemes can never be allowed
    }

    const cut = rest.search(/[/?#]/);
    const hostPort = cut === -1 ? rest : rest.slice(0, cut);
    let pathPart = cut === -1 ? '' : rest.slice(cut);
    pathPart = pathPart.split(/[?#]/)[0].replace(/\/+$/, '');

    let host = hostPort;
    let port: string | null = null;
    const portMatch = hostPort.match(/^(.*):(\d+)$/);
    if (portMatch && !(portMatch[1].includes(':') && !portMatch[1].endsWith(']'))) {
      host = portMatch[1];
      port = portMatch[2];
    }
    host = comparableHost(host);
    if (!host) continue;

    out.push({
      pattern,
      isWildcard: pattern.includes('*'),
      scheme,
      hostRegex: new RegExp(`^${globToSegment(host)}$`, 'i'),
      port,
      pathRegex: pathPart ? new RegExp(`^${globToSegment(pathPart)}(?:/.*)?$`, 'i') : null,
    });
  }
  return out;
}

/**
 * Check if a URL matches any of the allowed patterns. Patterns are compared
 * with the parsed scheme, hostname, port and path, never the raw string.
 *
 * @param url The URL to check
 * @param patterns Parsed URL patterns
 * @returns true if URL is allowed, false otherwise
 */
export function urlMatchesPatterns(url: string, patterns: UrlPattern[]): boolean {
  if (patterns.length === 0) {
    return false; // No patterns = nothing allowed
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const scheme = parsed.protocol.replace(':', '');
  if (scheme !== 'http' && scheme !== 'https') return false;
  const host = comparableHost(parsed.hostname);
  const defaultPort = scheme === 'https' ? '443' : '80';
  const effectivePort = parsed.port || defaultPort;

  return patterns.some((p) => {
    if (p.scheme && p.scheme !== scheme) return false;
    if (!p.hostRegex.test(host)) return false;
    if ((p.port ?? defaultPort) !== effectivePort) return false;
    if (p.pathRegex && !p.pathRegex.test(parsed.pathname)) return false;
    return true;
  });
}

/**
 * Why the allowlist refuses a URL, or `null` when it allows it. The shape the
 * host's `allowUrl` option takes.
 *
 * @param url The URL about to be requested
 * @param patterns Parsed URL patterns
 */
export function allowlistRefusal(url: string, patterns: UrlPattern[]): string | null {
  return urlMatchesPatterns(url, patterns) ? null : NOT_IN_ALLOWLIST;
}
