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

import { createServiceLogger } from '@/lib/logging/create-logger';
import { getErrorMessage } from '@/lib/error-utils';
import { diagramEngineForPath, isDiagramLinkTarget, type DiagramEngine } from '@/lib/markdown/diagrams';
import { SVG_TEXT_DOCUMENT_MAX_BYTES } from '@/lib/mount-index/text-file-types';
import { isValidUtf8 } from '@/lib/mount-index/path-utils';
import { isQtapUri, parseQtapUri } from '@/lib/doc-edit/qtap-uri';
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
  /** The `qtap://` target names no store or file the operator can reach. */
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

async function readQtapDiagram(href: string, engine: DiagramEngine): Promise<DiagramLinkSource> {
  let parts: ReturnType<typeof parseQtapUri>;
  try {
    parts = parseQtapUri(href);
  } catch (error) {
    return refuse('not-a-diagram-link', `Not a qtap:// address: ${getErrorMessage(error)}`);
  }
  try {
    const resolved = await resolveOperatorDocPath(STANDALONE_ACCESS_CONTEXT, {
      scope: parts.scope,
      filePath: parts.path,
      mountPoint: parts.mountPoint,
    });
    const { content } = await readDocument(resolved);
    if (Buffer.byteLength(content, 'utf-8') > DIAGRAM_LINK_MAX_BYTES) {
      return refuse('too-large', `The diagram at ${href} is larger than ${DIAGRAM_LINK_MAX_BYTES} bytes`);
    }
    logger.debug('Read a qtap:// diagram link', { href, engine, length: content.length });
    return { ok: true, engine, source: content };
  } catch (error) {
    logger.debug('A qtap:// diagram link could not be read', { href, error: getErrorMessage(error) });
    return refuse('not-found', `No diagram could be read at ${href}`);
  }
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

/** The source of the diagram file a Markdown image link names. */
export async function readDiagramLinkSource(href: string): Promise<DiagramLinkSource> {
  const target = href.trim();
  const engine = diagramEngineForPath(target);
  if (!isDiagramLinkTarget(target) || !engine) {
    return refuse('not-a-diagram-link', `Not a link to a diagram file: ${target}`);
  }
  return isQtapUri(target) ? readQtapDiagram(target, engine) : fetchExternalDiagram(target, engine);
}
