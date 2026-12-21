/**
 * How a request path matches a route pattern: the one implementation.
 *
 * A pattern is a route's URL path with its brackets (`/api/v1/characters/[id]`).
 * Its segments are static (`characters`), dynamic (`[id]`), a catch-all
 * (`[...path]`) or an optional catch-all (`[[...path]]`). When several
 * patterns match one path, the most specific wins, segment by segment, in
 * Next.js's order: static, then dynamic, then catch-all, then optional
 * catch-all. Among equals the first candidate wins.
 *
 * Two callers: the contract registry's `matchRoute` (`./index.ts`), which asks
 * which registry route a URL belongs to, and the server's router
 * (`server/http/router.ts`), which asks which route file answers it and with
 * what params. `scripts/generate-route-table.ts` compiles each route file's
 * pattern with `compileRoutePattern`, so the table and the matcher agree.
 *
 * Pure and dependency-free.
 *
 * Design: docs/developer/features/v5-0-server.md §5.2.
 */

/** One segment of a compiled pattern. A non-static segment carries the param name it fills. */
export type RouteSegment =
  | { readonly kind: 'static'; readonly value: string }
  | { readonly kind: 'param'; readonly name: string }
  | { readonly kind: 'rest'; readonly name: string }
  | { readonly kind: 'optional-rest'; readonly name: string };

/** The params a match fills: a string for `[id]`, the segments for `[...path]` and a non-empty `[[...path]]`. */
export type RouteParams = Record<string, string | string[]>;

/** How specific a segment is: a static segment first, then `[param]`, then a catch-all, then an optional one. */
const SEGMENT_RANK: Record<RouteSegment['kind'], number> = { static: 0, param: 1, rest: 2, 'optional-rest': 3 };

/** A pattern (`/api/v1/characters/[id]`) as its segments. */
export function compileRoutePattern(pattern: string): RouteSegment[] {
  return pattern
    .split('/')
    .filter(Boolean)
    .map((part): RouteSegment => {
      if (part.startsWith('[[...') && part.endsWith(']]')) return { kind: 'optional-rest', name: part.slice(5, -2) };
      if (part.startsWith('[...') && part.endsWith(']')) return { kind: 'rest', name: part.slice(4, -1) };
      if (part.startsWith('[') && part.endsWith(']')) return { kind: 'param', name: part.slice(1, -1) };
      return { kind: 'static', value: part };
    });
}

/** A request path's segments, as the matcher compares them (empty segments dropped, still percent-encoded). */
export function pathSegments(pathname: string): string[] {
  return pathname.split('/').filter(Boolean);
}

/** Whether `segments` matches the path segments `parts`. */
export function segmentsMatch(segments: readonly RouteSegment[], parts: readonly string[]): boolean {
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment.kind === 'optional-rest') return true;
    if (segment.kind === 'rest') return parts.length > i;
    if (i >= parts.length) return false;
    if (segment.kind === 'static' && segment.value !== parts[i]) return false;
  }
  return parts.length === segments.length;
}

/** Negative when `a` is the more specific pattern, segment by segment. */
export function compareSpecificity(a: readonly RouteSegment[], b: readonly RouteSegment[]): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const rankA = a[i] ? SEGMENT_RANK[a[i].kind] : -1;
    const rankB = b[i] ? SEGMENT_RANK[b[i].kind] : -1;
    if (rankA !== rankB) return rankA - rankB;
  }
  return 0;
}

/** The most specific candidate whose segments match `parts`, or null. */
export function bestMatch<T extends { readonly segments: readonly RouteSegment[] }>(
  candidates: readonly T[],
  parts: readonly string[],
): T | null {
  let best: T | null = null;
  for (const candidate of candidates) {
    if (!segmentsMatch(candidate.segments, parts)) continue;
    if (!best || compareSpecificity(candidate.segments, best.segments) < 0) best = candidate;
  }
  return best;
}

/** A path segment that is not valid percent-encoding. */
export class RouteParamDecodeError extends Error {
  constructor(readonly segment: string) {
    super(`The path segment "${segment}" is not valid percent-encoding`);
    this.name = 'RouteParamDecodeError';
  }
}

function decodeSegment(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new RouteParamDecodeError(part);
  }
}

/**
 * The params `segments` fills from `parts`, which it must match. Each value is
 * percent-decoded, as Next.js decodes a route's params; an empty optional
 * catch-all leaves its name out. Throws `RouteParamDecodeError` on a segment
 * that does not decode.
 */
export function routeParams(segments: readonly RouteSegment[], parts: readonly string[]): RouteParams {
  const params: RouteParams = {};
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment.kind === 'static') continue;
    if (segment.kind === 'param') {
      params[segment.name] = decodeSegment(parts[i]);
      continue;
    }
    const rest = parts.slice(i);
    if (rest.length > 0) params[segment.name] = rest.map(decodeSegment);
    break;
  }
  return params;
}
