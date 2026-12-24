/**
 * The Angular app's production build, served as static files
 * (5.0 port, spec 2 §5.2).
 *
 * **The files are listed once, at start.** `scanStaticRoot` walks the build
 * directory and keeps one entry per file under its URL path. A request is
 * answered from that list and nothing else, so a request path is never joined
 * to a directory: a path that is not in the list is not a file.
 *
 * **What a request gets:**
 *
 * - a listed file: its bytes, with a weak `ETag` (its size and modification
 *   time) and a 304 for a matching `If-None-Match`. A bundle the build named
 *   by its content hash (`main-CVINPVJK.js`, `chunk-m1QPJXwM.js`, `media/…`) is
 *   `public, max-age=31536000, immutable`; every other file, `index.html`
 *   included, is `no-cache`, so the browser asks each time and usually gets
 *   the 304;
 * - a `GET` or `HEAD` for a path that is no file and whose last segment has no
 *   extension: `index.html` (the history fallback, so a deep link opens the
 *   app, which reads the address itself);
 * - a path with an extension that is no file: 404, never `index.html`, so a
 *   missing script or picture fails as itself;
 * - any other method: 405.
 *
 * The origin gate has already run; the security headers and compression come
 * after (`server/app.ts`).
 *
 * **Where the build is.** In the release package the build is `<cwd>/web/`;
 * in a checkout, `ng build` writes `<cwd>/dist/web/` (and `web/` holds the
 * sources). `findStaticRoot` takes the first of the two that holds an
 * `index.html`.
 */

import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import { requestUrl } from '@/lib/api/request-url';
import { ifNoneMatchHits } from '@/lib/api/serve-stored-bytes';
import { walkTree } from '@/lib/files/walk';
import { logger } from '@/lib/logger';

const log = logger.child({ module: 'server-http-static' });

/** `Cache-Control` for a file the build named by its content hash. */
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/** `Cache-Control` for every other file: kept, and checked with the server on each use. */
export const REVALIDATE_STATIC_CACHE_CONTROL = 'no-cache';

/** The app's entry document, under its URL path. */
const INDEX_PATH = '/index.html';

/** The directories, relative to the working directory, that may hold the build; the first with an `index.html` wins. */
export const STATIC_ROOT_CANDIDATES = ['web', path.join('dist', 'web')] as const;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.avif': 'image/avif',
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml',
};

/** One file of the build. */
export interface StaticFile {
  absolutePath: string;
  size: number;
  etag: string;
  contentType: string;
  cacheControl: string;
}

/** The build's files, by URL path (`/main-CVINPVJK.js`). */
export type StaticFiles = ReadonlyMap<string, StaticFile>;

/**
 * Whether the build named this file by its content hash. `ng build` writes,
 * each with an optional source map beside it:
 *
 * - at the root, the entry bundles, named by esbuild with 8 characters of
 *   `A-Z2-7` (`main-CVINPVJK.js`, `styles-4Q2L4AGR.css`, and `polyfills` or
 *   `scripts` if the app gains them);
 * - at the root, the lazy chunks, named by the chunk optimizer with 8
 *   characters of URL-safe base64 (`chunk-m1QPJXwM.js`, `chunk--5jcqDhG.js`),
 *   or by esbuild when that step is off;
 * - under `media/`, the files a style sheet refers to, named by esbuild
 *   (`media/KaTeX_Main-Bold-YP5VVQRP.woff2`).
 *
 * The prefixes are the build's own words, and nothing copied from `public/`
 * is renamed or lands in `media/`, so no file named by hand is treated as
 * hashed.
 */
export function isHashedBuildFile(urlPath: string): boolean {
  return (
    /^\/(?:main|styles|polyfills|scripts)-[A-Z2-7]{8}\.(?:js|css)(?:\.map)?$/.test(urlPath) ||
    /^\/chunk-[A-Za-z0-9_-]{8}\.js(?:\.map)?$/.test(urlPath) ||
    /^\/media\/[^/]+-[A-Z2-7]{8}\.[^/.]+$/.test(urlPath)
  );
}

/** The `Content-Type` for a file name, by its extension. */
export function contentTypeOf(fileName: string): string {
  return CONTENT_TYPES[path.extname(fileName).toLowerCase()] ?? 'application/octet-stream';
}

/** Lists every file under `root`. Symbolic links are not followed (`walkTree`). */
export async function scanStaticRoot(root: string): Promise<StaticFiles> {
  const files = new Map<string, StaticFile>();
  const pending: Promise<void>[] = [];
  await walkTree(
    root,
    (entry) => {
      if (entry.dirent.isDirectory()) return true;
      if (!entry.dirent.isFile()) return false;
      const urlPath = `/${entry.relativePath}`;
      pending.push(
        stat(entry.absolutePath).then((stats) => {
          files.set(urlPath, {
            absolutePath: entry.absolutePath,
            size: stats.size,
            etag: `W/"${stats.size.toString(16)}-${Math.floor(stats.mtimeMs).toString(16)}"`,
            contentType: contentTypeOf(entry.name),
            cacheControl: isHashedBuildFile(urlPath) ? IMMUTABLE_CACHE_CONTROL : REVALIDATE_STATIC_CACHE_CONTROL,
          });
        }),
      );
      return false;
    },
    {
      separator: 'posix',
      onReadError: (relativeDir, err) => log.warn('A directory of the Angular build could not be read', { relativeDir, error: err.message }),
    },
  );
  await Promise.all(pending);
  return files;
}

/** The directory that holds the Angular build, or null when neither candidate has an `index.html`. */
export async function findStaticRoot(cwd: string = process.cwd()): Promise<string | null> {
  for (const candidate of STATIC_ROOT_CANDIDATES) {
    const root = path.join(cwd, candidate);
    try {
      if ((await stat(path.join(root, 'index.html'))).isFile()) return root;
    } catch {
      // Not there: try the next.
    }
  }
  return null;
}

/** The request path as the list holds it, or null when it is not valid percent-encoding. */
function decodePath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return null;
  }
}

/** Whether a path's last segment has an extension, and so names a file and not a place in the app. */
function namesAFile(urlPath: string): boolean {
  return path.posix.extname(urlPath.slice(urlPath.lastIndexOf('/') + 1)) !== '';
}

function plain(status: number, text: string, extra: Record<string, string> = {}): Response {
  return new Response(text, {
    status,
    headers: new Headers({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra }),
  });
}

function serveFile(request: Request, file: StaticFile, head: boolean): Response {
  const validators = { ETag: file.etag, 'Cache-Control': file.cacheControl };
  if (ifNoneMatchHits(request, file.etag)) {
    return new Response(null, { status: 304, headers: new Headers(validators) });
  }
  const headers = new Headers({
    ...validators,
    'Content-Type': file.contentType,
    'Content-Length': String(file.size),
  });
  if (head) return new Response(null, { status: 200, headers });
  const body = Readable.toWeb(createReadStream(file.absolutePath)) as ReadableStream<Uint8Array>;
  return new Response(body, { status: 200, headers });
}

/** Answers a request that is not under `/api/` from the listed files. */
export function createStaticHandler(files: StaticFiles): (request: Request) => Promise<Response> {
  const index = files.get(INDEX_PATH);
  if (!index) throw new Error('The Angular build has no index.html');

  return async (request) => {
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
      log.debug('Static request refused: method not allowed', { method });
      return plain(405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
    }
    const head = method === 'HEAD';
    const urlPath = decodePath(requestUrl(request).pathname);
    if (urlPath === null) {
      log.debug('Static request refused: path is not valid percent-encoding');
      return plain(400, 'Bad Request');
    }

    const file = files.get(urlPath);
    if (file) {
      log.debug('Static file served', { path: urlPath, cacheControl: file.cacheControl });
      return serveFile(request, file, head);
    }
    if (namesAFile(urlPath)) {
      log.debug('Static file not found', { path: urlPath });
      return plain(404, 'Not Found');
    }
    log.debug('App address answered with index.html', { path: urlPath });
    return serveFile(request, index, head);
  };
}
