/**
 * Response compression: the server's own, replacing Next's `compress`.
 *
 * A response is compressed with gzip or Brotli when all of these hold:
 *
 * - its type is `application/json` or `text/*`, and never `text/event-stream`
 *   (a compressor buffers, and a buffered event stream stalls the Salon);
 * - it has no `Content-Encoding` of its own, no `Cache-Control: no-transform`,
 *   and is not a range (`206`, `Content-Range`);
 * - it is not a stored-bytes response (`serveStoredBytes`, known by its
 *   sandbox policy): those bytes go out as they were stored;
 * - its body is at least 1,024 bytes;
 * - the request is not `HEAD`, and its `Accept-Encoding` accepts the encoding.
 *
 * gzip is chosen when the client weighs it as high as Brotli, which is what a
 * browser's `gzip, deflate, br` gets and what Next sent; Brotli only when the
 * client prefers it or accepts nothing else. A compressible response gets
 * `Vary: Accept-Encoding` whether or not it was compressed, as Next's did.
 *
 * The body is never read whole: the first 1,024 bytes decide, then the rest
 * streams through the compressor with back-pressure, and cancelling the
 * compressed body cancels the original.
 *
 * Design: docs/developer/features/v5-0-server.md §5.5.
 */

import { Duplex } from 'node:stream';
import { constants as zlibConstants, createBrotliCompress, createGzip } from 'node:zlib';

import { STORED_BYTES_CSP, STORED_PDF_CSP } from '@/lib/api/serve-stored-bytes';
import { logger } from '@/lib/logger';

const log = logger.child({ module: 'server-http-compression' });

/** A body smaller than this goes out as it is. */
export const COMPRESSION_THRESHOLD_BYTES = 1024;

/** Brotli's quality for a response made per request: well under its slow maximum of 11. */
const BROTLI_QUALITY = 4;

export type ContentEncoding = 'gzip' | 'br';

function baseType(contentType: string | null): string {
  return (contentType ?? '').split(';')[0].trim().toLowerCase();
}

function isCompressibleType(contentType: string | null): boolean {
  const type = baseType(contentType);
  if (type === 'text/event-stream') return false;
  return type === 'application/json' || type.startsWith('text/');
}

function isStoredBytes(response: Response): boolean {
  const policy = response.headers.get('content-security-policy');
  return policy === STORED_BYTES_CSP || policy === STORED_PDF_CSP;
}

/**
 * The encoding to use for an `Accept-Encoding` value, or null. A coding's
 * weight is its `q` (default 1); `*` stands for any coding not named. gzip wins
 * a tie.
 */
export function chooseEncoding(acceptEncoding: string | null): ContentEncoding | null {
  if (!acceptEncoding) return null;
  const weights = new Map<string, number>();
  for (const item of acceptEncoding.split(',')) {
    const [rawName, ...rawParams] = item.trim().split(';');
    const name = rawName.trim().toLowerCase();
    if (!name) continue;
    let q = 1;
    for (const param of rawParams) {
      const [key, value] = param.trim().split('=');
      if (key?.trim().toLowerCase() === 'q') {
        const parsed = Number.parseFloat(value ?? '');
        q = Number.isFinite(parsed) ? parsed : 0;
      }
    }
    weights.set(name, q);
  }
  const weightOf = (coding: ContentEncoding) => weights.get(coding) ?? weights.get('*') ?? 0;
  const gzip = weightOf('gzip');
  const br = weightOf('br');
  if (gzip <= 0 && br <= 0) return null;
  return gzip >= br ? 'gzip' : 'br';
}

/** `Vary` with `Accept-Encoding` added, or null when it already covers it. */
function varyWithAcceptEncoding(vary: string | null): string | null {
  if (!vary) return 'Accept-Encoding';
  const names = vary.split(',').map((v) => v.trim().toLowerCase());
  if (names.includes('*') || names.includes('accept-encoding')) return null;
  return `${vary}, Accept-Encoding`;
}

/** `response` with `Vary: Accept-Encoding`: set in place, or on a copy when its headers are immutable. */
function withVary(response: Response): Response {
  const vary = varyWithAcceptEncoding(response.headers.get('vary'));
  if (vary === null) return response;
  try {
    response.headers.set('Vary', vary);
    return response;
  } catch {
    const headers = new Headers(response.headers);
    headers.set('Vary', vary);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  }
}

function concat(chunks: Uint8Array[], total: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** The body again: the chunks already read, then the rest of `reader`. Cancelling it cancels `reader`. */
function replay(prefix: Uint8Array[], reader: ReadableStreamDefaultReader<Uint8Array>): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (index < prefix.length) {
          controller.enqueue(prefix[index++]);
          return;
        }
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    },
    { highWaterMark: 0 },
  );
}

function compressor(encoding: ContentEncoding): Duplex {
  return encoding === 'gzip'
    ? createGzip()
    : createBrotliCompress({ params: { [zlibConstants.BROTLI_PARAM_QUALITY]: BROTLI_QUALITY } });
}

/**
 * `response`, compressed when the rules above allow it. The request supplies
 * the method and `Accept-Encoding`.
 */
export async function compressResponse(request: Request, response: Response): Promise<Response> {
  if (!response.body || request.method.toUpperCase() === 'HEAD') return response;
  if (!isCompressibleType(response.headers.get('content-type'))) return response;
  if (response.headers.has('content-encoding')) return response;
  if (response.status === 206 || response.headers.has('content-range')) return response;
  if ((response.headers.get('cache-control') ?? '').toLowerCase().includes('no-transform')) return response;
  if (isStoredBytes(response)) return response;

  const varied = withVary(response);

  const encoding = chooseEncoding(request.headers.get('accept-encoding'));
  if (!encoding) return varied;

  const declaredLength = Number.parseInt(varied.headers.get('content-length') ?? '', 10);
  if (Number.isFinite(declaredLength) && declaredLength < COMPRESSION_THRESHOLD_BYTES) return varied;

  const reader = varied.body!.getReader();
  const prefix: Uint8Array[] = [];
  let total = 0;
  let done = false;
  while (total < COMPRESSION_THRESHOLD_BYTES) {
    const next = await reader.read();
    if (next.done) {
      done = true;
      break;
    }
    prefix.push(next.value);
    total += next.value.byteLength;
  }

  const headers = new Headers(varied.headers);
  const init = { status: varied.status, statusText: varied.statusText, headers };
  if (done && total < COMPRESSION_THRESHOLD_BYTES) {
    return new Response(concat(prefix, total), init);
  }

  const zip = Duplex.toWeb(compressor(encoding)) as unknown as ReadableWritablePair<Uint8Array, Uint8Array>;
  const body = replay(prefix, reader).pipeThrough(zip);
  headers.set('Content-Encoding', encoding);
  headers.delete('content-length');
  log.debug('Compressing response', { encoding, type: baseType(headers.get('content-type')) });
  return new Response(body, init);
}
