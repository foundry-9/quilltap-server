/**
 * Response headers for stored, user-supplied bytes — the one place that
 * decides how a browser may treat a file it did not author, and how long it
 * may keep it.
 *
 * Rules:
 *   - Only an allowlist of passive types may be served `inline`: raster
 *     images (PNG, JPEG, GIF, WebP, AVIF), PDF and plain text. Everything else
 *     is `attachment`, whatever the caller asked for.
 *   - Types a browser would execute or render as a document with script
 *     (HTML, XHTML, XML, JavaScript, …) are additionally served as
 *     `application/octet-stream`, so the stored label cannot reintroduce them.
 *     SVG is the exception: it keeps `image/svg+xml`, which `<img>` and CSS
 *     `url()` require to decode it (an image context never runs its script),
 *     and is always `attachment`, so a direct navigation downloads it.
 *   - Every response carries `X-Content-Type-Options: nosniff` and a
 *     restrictive `Content-Security-Policy`: `sandbox; default-src 'none'`
 *     plus image and inline-style allowances. PDF omits `sandbox`, because
 *     browsers' built-in PDF viewers do not load inside a sandboxed document.
 *   - The browser checks every use (`private, no-cache` with an `ETag`, and a
 *     304 while the bytes are the same). Only an address that names the
 *     version it serves (`forever`) may be kept without asking. No caller
 *     writes a cache rule of its own.
 *
 * `Content-Disposition` only governs navigation: `<img>`, CSS `url()`,
 * `@font-face`, `<video>` and `fetch()` ignore it, so an `attachment` file
 * still works everywhere the app embeds or fetches it.
 *
 * Note: the server's default headers (`server/http/security-headers.ts`) are
 * added only where a response has not set its own, so this door's policy is
 * the one sent. The disposition and type rules above do not depend on CSP.
 *
 * @module api/serve-stored-bytes
 */

import type { ApiResponse } from '@/lib/api/responses';
import { buildContentDisposition } from '@/lib/api/content-disposition';
import { logger as rootLogger } from '@/lib/logger';
import { sha256OfBuffer } from '@/lib/utils/sha256';

/** Debug logging, guarded: route tests often replace the logger with partial mocks. */
function logDebug(message: string, context: Record<string, unknown>): void {
  rootLogger?.debug?.(message, { module: 'api:serve-stored-bytes', ...context });
}

/** Base MIME types that may be rendered inline. */
export const INLINE_SAFE_MIME_TYPES: ReadonlySet<string> = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
  'application/pdf',
  'text/plain',
]);

/** Base MIME types never sent under their own label. */
export const ACTIVE_MIME_TYPES: ReadonlySet<string> = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'text/xml',
  'application/xml',
  'application/xslt+xml',
  'application/rdf+xml',
  'application/mathml+xml',
  'text/xsl',
  'text/javascript',
  'application/javascript',
  'application/x-javascript',
  'text/ecmascript',
  'application/ecmascript',
  'text/jscript',
  'application/wasm',
  'multipart/x-mixed-replace',
]);

export const OCTET_STREAM = 'application/octet-stream';

/** CSP sent with stored bytes. */
export const STORED_BYTES_CSP =
  "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'";

/** CSP sent with an inline PDF (no `sandbox`; see the module comment). */
export const STORED_PDF_CSP =
  "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; frame-ancestors 'self'";

/** Lower-cased MIME type without parameters; empty string for a missing value. */
export function baseMimeType(mimeType: string | null | undefined): string {
  return (mimeType ?? '').split(';')[0].trim().toLowerCase();
}

export function isInlineSafeMimeType(mimeType: string | null | undefined): boolean {
  return INLINE_SAFE_MIME_TYPES.has(baseMimeType(mimeType));
}

/**
 * Whether a type is active content. Any `+xml` suffix counts, as does any
 * type naming JavaScript or HTML.
 */
export function isActiveMimeType(mimeType: string | null | undefined): boolean {
  const base = baseMimeType(mimeType);
  if (ACTIVE_MIME_TYPES.has(base)) return true;
  if (base.endsWith('+xml')) return true;
  return /javascript|ecmascript|html/.test(base);
}

/** Active type kept under its own label so image contexts can still decode it. */
export const SVG_MIME_TYPE = 'image/svg+xml';

/** The `Content-Type` actually sent for a stored type. */
export function servedContentType(mimeType: string | null | undefined): string {
  const base = baseMimeType(mimeType);
  if (base === SVG_MIME_TYPE) return SVG_MIME_TYPE;
  if (!base || isActiveMimeType(base)) return OCTET_STREAM;
  // Keep parameters (e.g. charset) only on the stored, non-active value.
  return (mimeType ?? '').trim() || OCTET_STREAM;
}

/** What the freshness rules read of a request; route tests pass less than a whole one. */
type RequestLike = Pick<Request, 'url'> & { headers?: { get(name: string): string | null } };

export interface StoredBytesOptions {
  /** The stored MIME type (caller-chosen, untrusted). */
  mimeType: string | null | undefined;
  /** Filename for `Content-Disposition`. */
  filename: string;
  /** What the request asked for (`dispositionFor(request)`); default `inline`. */
  requested?: 'inline' | 'attachment';
  /**
   * The `ETag` ({@link storedBytesETag}) of a route that can answer a 304
   * before it reads the bytes. Leave it out everywhere else: the door hashes
   * the bytes it sends, which is right also for a file on disk that has
   * changed since the index last saw it.
   */
  validator?: string;
  /**
   * For an address that names the version of what it serves (`?v=1.2.0`): the
   * parameter, and the version these bytes belong to. The browser may keep
   * them for good only when the request names that version; any other request
   * has each use checked.
   */
  forever?: { versionParam: string; version: string | null | undefined };
  /** Additional headers (e.g. a content hash). May not override the rules above. */
  extra?: Record<string, string>;
}

/** The disposition actually sent: `inline` only for an allowlisted type that asked for it. */
export function servedDisposition(
  mimeType: string | null | undefined,
  requested: 'inline' | 'attachment' = 'inline'
): 'inline' | 'attachment' {
  return requested === 'inline' && isInlineSafeMimeType(mimeType) ? 'inline' : 'attachment';
}

/** Headers this module owns; `extra` cannot set them. */
const RULE_HEADERS: ReadonlySet<string> = new Set([
  'content-type',
  'content-disposition',
  'x-content-type-options',
  'x-frame-options',
  'content-security-policy',
  'content-length',
  'cache-control',
  'etag',
]);

/** What a browser may do with the bytes as a page. */
function pageRules(options: Pick<StoredBytesOptions, 'mimeType' | 'requested'>): Record<string, string> {
  const inlinePdf =
    baseMimeType(options.mimeType) === 'application/pdf' &&
    servedDisposition(options.mimeType, options.requested) === 'inline';
  return {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Content-Security-Policy': inlinePdf ? STORED_PDF_CSP : STORED_BYTES_CSP,
  };
}

/** Build the headers for stored bytes. Private: how long a browser may keep them is not a caller's to say. */
function storedBytesHeaders(
  options: StoredBytesOptions,
  sent: { size: number; etag: string; cacheControl: string }
): Record<string, string> {
  const disposition = servedDisposition(options.mimeType, options.requested);
  const contentType = servedContentType(options.mimeType);

  if (disposition !== (options.requested ?? 'inline') || contentType !== (options.mimeType ?? '')) {
    logDebug('Stored bytes served with adjusted headers', {
      storedMimeType: options.mimeType ?? null,
      contentType,
      requested: options.requested ?? 'inline',
      disposition,
    });
  }

  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(options.extra ?? {})) {
    if (!RULE_HEADERS.has(name.toLowerCase())) headers[name] = value;
  }
  headers['Content-Type'] = contentType;
  headers['Content-Disposition'] = buildContentDisposition(options.filename || 'file', disposition);
  Object.assign(headers, pageRules(options));
  headers['Content-Length'] = String(sent.size);
  headers['Cache-Control'] = sent.cacheControl;
  headers['ETag'] = sent.etag;
  return headers;
}

/**
 * `Cache-Control` for stored bytes. What lies at one address can change (an
 * upload over a file, an edit, a save on disk), so the browser checks every
 * use, which costs a 304 while the `ETag` still matches.
 */
const REVALIDATE_CACHE_CONTROL = 'private, no-cache';

/** `Cache-Control` for an address that names the version it was asked for (`forever`). */
const FOREVER_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/**
 * A strong `ETag` for stored bytes, built from what identifies their content:
 * the row's sha256 plus anything else that changes the representation (the
 * size, a thumbnail edge). Returns `undefined` when there is no hash to build
 * it from, in which case the caller has nothing to answer a 304 by and
 * {@link serveStoredBytes} makes the tag from the bytes.
 */
export function storedBytesETag(
  sha256: string | null | undefined,
  ...qualifiers: Array<string | number | null | undefined>
): string | undefined {
  if (!sha256) return undefined;
  const parts = [sha256, ...qualifiers.filter((q) => q !== null && q !== undefined && q !== '')];
  return `"${parts.map((p) => String(p).replace(/[^A-Za-z0-9._-]/g, '_')).join('-')}"`;
}

/**
 * Whether the request's `If-None-Match` names `etag` (or is `*`). Weak
 * validators (`W/"..."`) compare by their opaque value, as RFC 9110 requires
 * for `If-None-Match`.
 */
export function ifNoneMatchHits(
  request: { headers?: { get(name: string): string | null } } | null | undefined,
  etag: string | undefined
): boolean {
  if (!etag || !request?.headers) return false;
  const header = request.headers.get('if-none-match');
  if (!header) return false;
  const bare = (tag: string) => tag.trim().replace(/^W\//, '');
  const wanted = bare(etag);
  return header.split(',').some((candidate) => {
    const value = candidate.trim();
    return value === '*' || bare(value) === wanted;
  });
}

/**
 * A 304 repeats the page rules of the answer it stands for: the browser lays
 * its headers over the copy it kept, and the server's page defaults go on any
 * answer that has none of its own.
 */
function notModified(
  etag: string,
  cacheControl: string,
  options: Pick<StoredBytesOptions, 'mimeType' | 'requested'>
): ApiResponse {
  logDebug('Stored bytes not modified; answering 304', { etag });
  return new Response(null, {
    status: 304,
    headers: { ...pageRules(options), ETag: etag, 'Cache-Control': cacheControl },
  });
}

/** The 304 of a route that knows its `ETag` before it reads the bytes: no body, same validator and rules. */
export function notModifiedResponse(
  etag: string,
  options: Pick<StoredBytesOptions, 'mimeType' | 'requested'>
): ApiResponse {
  return notModified(etag, REVALIDATE_CACHE_CONTROL, options);
}

/** Whether the request names the version these bytes belong to. */
function namesServedVersion(request: RequestLike | null | undefined, forever: StoredBytesOptions['forever']): boolean {
  if (!forever?.version || !request) return false;
  return new URL(request.url).searchParams.get(forever.versionParam) === forever.version;
}

/**
 * The answer that carries stored bytes: the headers above, an `ETag`, and a
 * 304 instead when the request's `If-None-Match` already names it.
 */
export function serveStoredBytes(
  request: RequestLike | null | undefined,
  body: Uint8Array,
  options: StoredBytesOptions
): ApiResponse {
  const etag = options.validator ?? storedBytesETag(sha256OfBuffer(body), body.byteLength)!;
  const cacheControl = namesServedVersion(request, options.forever) ? FOREVER_CACHE_CONTROL : REVALIDATE_CACHE_CONTROL;
  if (ifNoneMatchHits(request, etag)) return notModified(etag, cacheControl, options);
  logDebug('Serving stored bytes', { size: body.byteLength, etag, cacheControl });
  return new Response(body as unknown as BodyInit, {
    status: 200,
    headers: storedBytesHeaders(options, { size: body.byteLength, etag, cacheControl }),
  });
}
