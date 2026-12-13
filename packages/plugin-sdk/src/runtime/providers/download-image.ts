/**
 * Downloading an image a provider answered with a URL.
 *
 * Some image services hand back a link instead of the bytes, and every
 * Quilltap consumer reads base64. The link is the provider's, not the
 * plugin's choice, so it goes through the host's guarded fetch
 * ({@link hostFetch}): https only, no embedded credentials, public addresses
 * only (checked again on every redirect), a few redirects, a size cap and a
 * time limit. The plugin never resolves a name or classifies an address.
 *
 * @module @quilltap/plugin-sdk/runtime/providers/download-image
 */

import { hostFetch } from '../host-fetch';
import { createPluginLogger } from '../logging/plugin-logger';
import { callBudgetMs } from './call-budget';

/** The most an image may weigh, by default: 25 MiB. */
const DEFAULT_IMAGE_DOWNLOAD_MAX_BYTES = 25 * 1024 * 1024;

/** Options for {@link downloadImage}. */
export interface DownloadImageOptions {
  /** The provider's name, for error messages (`NanoGPT`). */
  label: string;
  /** The size cap. Default 25 MiB. */
  maxBytes?: number;
  /** Redirects followed. Default 3. */
  maxRedirects?: number;
  /** The time limit for the whole download. Default the `imageDownload` budget (60 s). */
  timeoutMs?: number;
}

/** A downloaded image: base64 bytes and the type the server declared (else the type its bytes show). */
export interface DownloadedImage {
  data: string;
  mimeType: string;
}

/**
 * The image type the bytes' signature names, or `null` when they are not an
 * image this knows: PNG, JPEG, GIF, WebP. A body that is not one of these (an
 * HTML error page answered with 200, bytes still compressed) is refused
 * rather than stored as a picture that will not open (#555).
 */
function sniffImageType(bytes: Uint8Array): string | null {
  const ascii = (start: number, end: number): string => String.fromCharCode(...bytes.subarray(start, end));
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    ascii(1, 4) === 'PNG' &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 6 && (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a')) return 'image/gif';
  if (bytes.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  return null;
}

/** An `Error` with the host's failure code, when there was one. */
function failure(message: string, code?: string): Error {
  const error = new Error(message) as Error & { code?: string };
  if (code !== undefined) error.code = code;
  return error;
}

/** The message a refusal or failure of the host's fetch is reported with. */
function messageFor(code: string | undefined, hostMessage: string, label: string): string {
  switch (code) {
    case 'BAD_SCHEME':
      return 'Image URL must use https';
    case 'BAD_URL':
      return /credential/i.test(hostMessage) ? 'Image URL must not carry credentials' : 'Image URL is not valid';
    case 'BLOCKED_ADDRESS':
      return 'Image URL points at a non-public address';
    case 'TOO_MANY_REDIRECTS':
      return `Failed to download ${label} image: too many redirects`;
    case 'TOO_LARGE':
      return `${label} image exceeds the size limit`;
    default:
      return `Failed to download ${label} image: ${hostMessage}`;
  }
}

/**
 * Fetch an image through the host's guarded fetch and return it as base64,
 * with its declared `image/*` type (the type its signature shows when it
 * declared none). Bytes that are not a PNG, JPEG, GIF or WebP are refused.
 *
 * @param url - The link the provider answered with
 * @param options - The label for messages, and the limits
 * @returns The image
 * @throws Error when the link is refused, the download fails or runs over
 *   a limit, the server answers other than 2xx, or the bytes are not an
 *   image; the host's code is on
 *   `error.code` when it gave one
 */
export async function downloadImage(url: string, options: DownloadImageOptions): Promise<DownloadedImage> {
  const { label } = options;
  const maxBytes = options.maxBytes ?? DEFAULT_IMAGE_DOWNLOAD_MAX_BYTES;
  const log = createPluginLogger('plugin-sdk:download-image');
  log.debug('Downloading a provider image', { context: 'downloadImage', label, maxBytes });

  let response;
  try {
    response = await hostFetch(url, {
      maxBytes,
      schemes: ['https:'],
      maxRedirects: options.maxRedirects ?? 3,
      timeoutMs: options.timeoutMs ?? callBudgetMs('imageDownload'),
    });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const hostMessage = error instanceof Error ? error.message : String(error);
    const message = messageFor(typeof code === 'string' ? code : undefined, hostMessage, label);
    log.debug('Provider image download refused or failed', { context: 'downloadImage', label, code, message });
    throw failure(message, typeof code === 'string' ? code : undefined);
  }

  if (!response.ok) {
    log.debug('Provider image download answered with an error', { context: 'downloadImage', label, status: response.status });
    throw failure(`Failed to download ${label} image: HTTP ${response.status}`);
  }
  if (response.body.length === 0) {
    throw failure(`Failed to download ${label} image: empty body`);
  }

  const sniffed = sniffImageType(response.body);
  if (!sniffed) {
    log.debug('Provider image download is not an image', {
      context: 'downloadImage',
      label,
      bytes: response.body.length,
      contentType: response.headers.get('content-type'),
      contentEncoding: response.headers.get('content-encoding'),
    });
    throw failure(`Failed to download ${label} image: the server did not send a PNG, JPEG, GIF or WebP image`);
  }

  const contentType = response.headers.get('content-type');
  const mimeType = contentType && contentType.startsWith('image/') ? contentType.split(';')[0] : sniffed;
  log.debug('Downloaded a provider image', { context: 'downloadImage', label, bytes: response.body.length, mimeType });
  return { data: Buffer.from(response.body).toString('base64'), mimeType };
}
