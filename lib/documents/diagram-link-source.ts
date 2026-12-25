/**
 * The source text of a diagram file a Markdown image links to (#768).
 *
 * `![flow](qtap://Notes/diagrams/flow.mmd)` and
 * `![flow](https://example.com/flow.mmd)` render as the diagram, not as a
 * broken image. The browser never fetches either itself:
 *
 *   - a `qtap://` target is resolved by the qtap resolver as the operator
 *     (`resolveOperatorDocPath` over `STANDALONE_ACCESS_CONTEXT`: the store by
 *     `matchStoreRef`, the path inside it) and read through the document
 *     core's one read (`readDocument`);
 *   - an `http(s)` target is fetched on the server through `safeFetch`
 *     (public addresses only, checked redirects, a byte cap).
 *
 * A relative target (`![flow](../diagrams/flow.mmd)`, #769) is drawn too, when
 * the caller says which document holds it: the path is joined to that
 * document's folder ({@link resolveRelativeStorePath}, contained by
 * `resolveInside`, so it never leaves the document's own store) and the file
 * is read through the same resolver and the same read as a `qtap://` target.
 *
 * Either way the answer is the source text, at most
 * {@link DIAGRAM_LINK_MAX_BYTES}, and the client draws it through the diagram
 * door, sanitizing an SVG there. A link whose target is not a diagram file,
 * cannot be resolved or read, or answers with something that is not UTF-8
 * text is refused, and the client shows it as a plain link.
 *
 * Server-only.
 *
 * @module documents/diagram-link-source
 */

import path from 'path';
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import {
  diagramEngineForPath,
  isDiagramLinkTarget,
  isRelativeDiagramLinkTarget,
  type DiagramEngine,
} from '@/lib/markdown/diagrams';
import { SVG_TEXT_DOCUMENT_MAX_BYTES } from '@/lib/mount-index/text-file-types';
import { isValidUtf8 } from '@/lib/mount-index/path-utils';
import { isQtapUri, parseQtapUri } from '@/lib/doc-edit/qtap-uri';
import type { DocEditScope } from '@/lib/doc-edit/path-resolver';
import { resolveInsideSync } from '@/lib/paths/resolve-inside';
import { safeFetch, SafeFetchError } from '@/lib/net/safe-fetch';
import { readDocument } from '@/lib/documents/core';
import { STANDALONE_ACCESS_CONTEXT, resolveOperatorDocPath } from '@/lib/documents/operator-doc-actions';

const logger = createServiceLogger('Documents:DiagramLinkSource');

/** The most source a diagram link may bring back: the standalone-SVG cap. */
export const DIAGRAM_LINK_MAX_BYTES = SVG_TEXT_DOCUMENT_MAX_BYTES;

/** How long an external diagram may take to arrive. */
const DIAGRAM_FETCH_TIMEOUT_MS = 15_000;

/** Why a diagram link could not be read. */
export type DiagramLinkRefusal =
  /** The target is not a `qtap://` or `http(s)` address of a diagram file. */
  | 'not-a-diagram-link'
  /** A relative target climbs out of the store its document is in. */
  | 'outside-store'
  /** The target names no store or file the operator can reach. */
  | 'not-found'
  /** The source is larger than {@link DIAGRAM_LINK_MAX_BYTES}. */
  | 'too-large'
  /** The external fetch was refused (a private address) or failed. */
  | 'fetch-failed'
  /** What came back is not UTF-8 text. */
  | 'not-text';

export type DiagramLinkSource =
  | { ok: true; engine: DiagramEngine; source: string }
  | { ok: false; reason: DiagramLinkRefusal; message: string };

function refuse(reason: DiagramLinkRefusal, message: string): DiagramLinkSource {
  return { ok: false, reason, message };
}

/**
 * The document a relative diagram link is written in: the address Document
 * Mode and the Scriptorium read it by. `mountPoint` is the store's id (or a
 * name), so the link keeps working when the store is renamed.
 */
export interface DiagramLinkDocument {
  scope: DocEditScope;
  mountPoint?: string;
  filePath: string;
}

/** A stand-in for a store's root, so `resolveInside` can contain a store path. */
const STORE_ROOT = path.resolve(path.sep, 'qtap-store-root');

/**
 * The store path a relative link in a document names: the link's target
 * joined to the folder of the document that holds it, or null when the target
 * is not a relative path or the result would leave the store.
 *
 * Containment is `resolveInside`'s, against a stand-in root: `..` may climb
 * as far as the store's root and no further. The check is of the spelling
 * only; the path that comes back is then resolved like any other store path
 * (`resolveDocEditPath`), which checks a folder-backed store's real location.
 * Percent-escapes are decoded a segment at a time, as a Markdown link writes
 * a space (`my%20diagrams/flow.mmd`); a query or fragment is dropped.
 */
export function resolveRelativeStorePath(documentPath: string, target: string): string | null {
  const bare = target.trim().replace(/[?#].*$/, '');
  if (!bare || /^[/\\]/.test(bare)) return null;

  let segments: string[];
  try {
    segments = bare.split('/').map((segment) => decodeURIComponent(segment));
  } catch {
    return null;
  }
  // A decoded segment is one name: a separator smuggled in as `%2F` is refused.
  if (segments.some((segment) => /[/\\\0]/.test(segment))) return null;

  const documentFolder = path.posix.dirname(documentPath.replace(/\\/g, '/').replace(/^\/+/, ''));
  try {
    const absolute = resolveInsideSync(STORE_ROOT, path.join(documentFolder, ...segments), { allowBase: false });
    return path.relative(STORE_ROOT, absolute).split(path.sep).join('/');
  } catch {
    return null;
  }
}

/**
 * Read a diagram file in a store as the operator: the one reader behind both
 * a `qtap://` link and a relative one.
 */
async function readStoreDiagram(
  target: DiagramLinkDocument,
  href: string,
  engine: DiagramEngine,
): Promise<DiagramLinkSource> {
  try {
    const resolved = await resolveOperatorDocPath(STANDALONE_ACCESS_CONTEXT, target);
    const { content } = await readDocument(resolved);
    if (Buffer.byteLength(content, 'utf-8') > DIAGRAM_LINK_MAX_BYTES) {
      return refuse('too-large', `The diagram at ${href} is larger than ${DIAGRAM_LINK_MAX_BYTES} bytes`);
    }
    logger.debug('Read a diagram link from a store', {
      href,
      scope: target.scope,
      mountPoint: target.mountPoint,
      filePath: target.filePath,
      engine,
      length: content.length,
    });
    return { ok: true, engine, source: content };
  } catch (error) {
    logger.debug('A diagram link into a store could not be read', {
      href,
      scope: target.scope,
      mountPoint: target.mountPoint,
      filePath: target.filePath,
      error: getErrorMessage(error),
    });
    return refuse('not-found', `No diagram could be read at ${href}`);
  }
}

async function readQtapDiagram(href: string, engine: DiagramEngine): Promise<DiagramLinkSource> {
  let parts: ReturnType<typeof parseQtapUri>;
  try {
    parts = parseQtapUri(href);
  } catch (error) {
    return refuse('not-a-diagram-link', `Not a qtap:// address: ${getErrorMessage(error)}`);
  }
  return readStoreDiagram({ scope: parts.scope, filePath: parts.path, mountPoint: parts.mountPoint }, href, engine);
}

/** A relative link, read from the store of the document that holds it (#769). */
async function readRelativeDiagram(
  href: string,
  document: DiagramLinkDocument,
  engine: DiagramEngine,
): Promise<DiagramLinkSource> {
  const filePath = resolveRelativeStorePath(document.filePath, href);
  if (!filePath) {
    logger.debug('A relative diagram link leaves its store', { href, document: document.filePath });
    return refuse('outside-store', `The diagram link ${href} does not stay inside its document's store`);
  }
  return readStoreDiagram({ scope: document.scope, mountPoint: document.mountPoint, filePath }, href, engine);
}

async function fetchExternalDiagram(href: string, engine: DiagramEngine): Promise<DiagramLinkSource> {
  try {
    const response = await safeFetch(href, {
      maxBytes: DIAGRAM_LINK_MAX_BYTES,
      timeoutMs: DIAGRAM_FETCH_TIMEOUT_MS,
    });
    if (response.status < 200 || response.status >= 300) {
      return refuse('fetch-failed', `The diagram at ${href} answered ${response.status}`);
    }
    const body = response.body;
    if (!isValidUtf8(body)) {
      return refuse('not-text', `The diagram at ${href} is not UTF-8 text`);
    }
    logger.debug('Fetched an external diagram link', { href, engine, bytes: body.length });
    return { ok: true, engine, source: body.toString('utf-8') };
  } catch (error) {
    if (error instanceof SafeFetchError && error.code === 'TOO_LARGE') {
      return refuse('too-large', `The diagram at ${href} is larger than ${DIAGRAM_LINK_MAX_BYTES} bytes`);
    }
    logger.debug('An external diagram link could not be fetched', {
      href,
      code: error instanceof SafeFetchError ? error.code : undefined,
      error: getErrorMessage(error),
    });
    return refuse('fetch-failed', `The diagram at ${href} could not be fetched: ${getErrorMessage(error)}`);
  }
}

/**
 * The source of the diagram file a Markdown image link names. `document` is
 * the document the link is written in; only a relative link needs it, and a
 * relative link without one is refused.
 */
export async function readDiagramLinkSource(
  href: string,
  document?: DiagramLinkDocument,
): Promise<DiagramLinkSource> {
  const target = href.trim();
  const engine = diagramEngineForPath(target);
  if (engine && document && isRelativeDiagramLinkTarget(target)) {
    return readRelativeDiagram(target, document, engine);
  }
  if (!isDiagramLinkTarget(target) || !engine) {
    return refuse('not-a-diagram-link', `Not a link to a diagram file: ${target}`);
  }
  return isQtapUri(target) ? readQtapDiagram(target, engine) : fetchExternalDiagram(target, engine);
}
