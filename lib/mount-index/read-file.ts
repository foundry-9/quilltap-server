/**
 * Canonical mount-point read helpers.
 *
 * Backs the per-file REST item route's GET. Resolves a (mountPointId,
 * relativePath) to either a UTF-8 text envelope or a base64 payload, across
 * all storage shapes: filesystem mounts (bytes on disk), database documents
 * (`doc_mount_documents`), and database blobs (`doc_mount_blobs`), which a
 * filesystem mount can hold too: an upload whose bytes it keeps in the database
 * has nothing on disk ({@link findHeldUpload}). Binary files
 * can always be read as base64; text files default to UTF-8 with optional
 * line-window pagination (`offset`/`limit`), mirroring the `doc_read_file` tool.
 *
 * @module mount-index/read-file
 */

import path from 'path';
import { promises as fs } from 'fs';
import { getRepositories } from '@/lib/repositories/factory';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { isTextFile } from '@/lib/doc-edit/path-resolver';
import type { DocMountFile, DocMountFileLinkWithContent, DocMountPoint } from '@/lib/schemas/mount-index.types';
import { FileOpError } from './file-op-error';
import { normaliseRelativePath, detectNativeText, isValidUtf8, mimeForExtension } from './path-utils';
import { assertStoreMayBeRead, storeMayBeRead, storeOutOfSight } from './capabilities';
import { resolveFsAbsolute } from './file-ops';
import { findHeldUpload } from './indexed-place';
import { createServiceLogger } from '@/lib/logging/create-logger';

const logger = createServiceLogger('MountIndex:ReadFile');

export type FileEncoding = 'utf-8' | 'base64';

export interface ReadMountFileOptions extends OwnView {
  /** Force an encoding. Default: utf-8 for text-like files, base64 for binary. */
  encoding?: FileEncoding;
  /** Line window start (0-based), text/UTF-8 only. */
  offset?: number;
  /** Line window length, text/UTF-8 only. */
  limit?: number;
}

export interface ReadMountFileResult {
  mountPointId: string;
  relativePath: string;
  encoding: FileEncoding;
  /** UTF-8 text (possibly line-windowed) or base64 of the raw bytes. */
  content: string;
  mtime: number;
  sha256: string;
  sizeBytes: number;
  mimeType: string;
  fileType: DocMountFile['fileType'];
  /** Total line count of the full text (UTF-8 reads only). */
  totalLines?: number;
  /** True when a line window omitted trailing lines. */
  truncated?: boolean;
  /**
   * On a UTF-8 read, set when the file (the whole of it, whatever the line
   * window) is not valid UTF-8: `content` has a replacement character for
   * whatever did not decode, so it may be shown and never written back.
   */
  notUtf8?: true;
}

export interface MountFileBytes {
  bytes: Buffer;
  mimeType: string;
  sha256: string;
  sizeBytes: number;
  fileType: DocMountFile['fileType'];
}

function isFilesystemMount(mp: DocMountPoint): boolean {
  return mp.mountType === 'filesystem' || mp.mountType === 'obsidian';
}

function fileTypeForPath(relativePath: string): DocMountFile['fileType'] {
  const ext = path.extname(relativePath).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.docx') return 'docx';
  return detectNativeText(relativePath) ?? 'blob';
}

/** True when a file should default to a UTF-8 text read. */
function isTextLike(relativePath: string, fileType: DocMountFile['fileType']): boolean {
  if (fileType === 'markdown' || fileType === 'txt' || fileType === 'json' || fileType === 'jsonl') {
    return true;
  }
  if (fileType === 'pdf' || fileType === 'docx' || fileType === 'blob') return false;
  return isTextFile(relativePath);
}

async function loadMount(mountPointId: string): Promise<DocMountPoint> {
  const repos = getRepositories();
  const mp = await withStrictRepositoryFailures(() => repos.docMountPoints.findById(mountPointId));
  if (!mp) throw new FileOpError(`Mount point not found: ${mountPointId}`, 'MOUNT_NOT_FOUND');
  return mp;
}

/**
 * `ownView`: the person looks at a file, or exports it. Only then is an upload that
 * the database holds for a store that is out of sight served
 * ({@link uploadOfUnopenedStore}); a character, a model and a copy into another place
 * get nothing of such a store.
 */
export interface OwnView {
  ownView?: boolean;
}

/** Refuse a file by its link before anything is served of it, a kept thumbnail or a "not modified" included. */
export async function assertLinkMayBeViewed(link: Pick<DocMountFileLinkWithContent, 'mountPointId' | 'relativePath'>): Promise<void> {
  const mp = await loadMount(link.mountPointId);
  if (!storeMayBeRead(mp)) await uploadOfUnopenedStore(mp, normaliseRelativePath(link.relativePath));
}

/** The entry the index has at a path. A read that fails throws: it is not "no such file". */
const entryAt = (mp: DocMountPoint, rel: string): Promise<DocMountFileLinkWithContent | null> =>
  withStrictRepositoryFailures(() => getRepositories().docMountFileLinks.findByMountPointAndPath(mp.id, rel));

/**
 * Fetch the raw bytes + metadata for a mount file, regardless of storage shape.
 * Used by the `?raw=1` streaming path and as the basis for the JSON envelope.
 */
export async function readMountFileBytes(
  mountPointId: string,
  relativePath: string,
  { ownView = false }: OwnView = {},
): Promise<MountFileBytes> {
  const repos = getRepositories();
  const mp = await loadMount(mountPointId);
  const rel = normaliseRelativePath(relativePath);

  if (!storeMayBeRead(mp)) {
    if (!ownView) assertStoreMayBeRead(mp);
    return readBlobOf(await uploadOfUnopenedStore(mp, rel));
  }

  if (isFilesystemMount(mp)) {
    const abs = resolveFsAbsolute(mp, rel);
    try {
      const bytes = await fs.readFile(abs);
      return {
        bytes,
        mimeType: mimeForExtension(rel),
        sha256: sha256OfBuffer(bytes),
        sizeBytes: bytes.length,
        fileType: fileTypeForPath(rel),
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      const upload = await findHeldUpload(mp, rel, repos);
      if (!upload) throw new FileOpError(`File not found: ${rel}`, 'SOURCE_NOT_FOUND');
      logger.debug('Reading an upload a folder-backed store keeps in the database', { mountPointId: mp.id, relativePath: rel, linkId: upload.id });
      return readBlobOf(upload);
    }
  }

  // Database mount: documents (text) live in doc_mount_documents, everything
  // else in doc_mount_blobs. The link row tells us which.
  const link = await entryAt(mp, rel);
  if (!link) throw new FileOpError(`File not found: ${rel}`, 'SOURCE_NOT_FOUND');

  if (link.fileType === 'markdown' || link.fileType === 'txt' || link.fileType === 'json' || link.fileType === 'jsonl') {
    const doc = await repos.docMountDocuments.findByMountPointAndPath(mp.id, rel);
    if (!doc) throw new FileOpError(`Document content missing: ${rel}`, 'SOURCE_NOT_FOUND');
    const bytes = Buffer.from(doc.content, 'utf-8');
    return {
      bytes,
      mimeType: mimeForExtension(rel),
      sha256: doc.contentSha256,
      sizeBytes: bytes.length,
      fileType: link.fileType,
    };
  }

  return readBlobOf(link);
}

/**
 * What may be served of a store that is out of sight: an upload whose bytes the
 * database holds, in a store whose folder nobody has opened. The index alone says
 * which that is; the folder is not looked at.
 *
 * @throws StoreOutOfSightError for everything else, there or not
 */
async function uploadOfUnopenedStore(mp: DocMountPoint, rel: string): Promise<DocMountFileLinkWithContent> {
  const link = storeOutOfSight(mp) === 'never-opened' ? await entryAt(mp, rel) : null;
  if (link?.source === 'database') {
    logger.debug('Reading an upload of a store whose folder is not open yet', { mountPointId: mp.id, relativePath: rel, linkId: link.id });
    return link;
  }
  logger.debug('Refused to read a file of a store that is out of sight', { mountPointId: mp.id, relativePath: rel });
  assertStoreMayBeRead(mp);
  throw new FileOpError(`File not found: ${rel}`, 'SOURCE_NOT_FOUND');
}

/** The bytes of a file kept as a blob, with what its row says of them. */
async function readBlobOf(link: DocMountFileLinkWithContent): Promise<MountFileBytes> {
  const { docMountBlobs } = getRepositories();
  const bytes = await docMountBlobs.readDataByFileId(link.fileId);
  if (!bytes) throw new FileOpError(`Blob content missing: ${link.relativePath}`, 'SOURCE_NOT_FOUND');
  const meta = await docMountBlobs.findByMountPointAndPath(link.mountPointId, link.relativePath);
  return {
    bytes,
    mimeType: meta?.storedMimeType ?? mimeForExtension(link.relativePath),
    sha256: meta?.sha256 ?? sha256OfBuffer(bytes),
    sizeBytes: meta?.sizeBytes ?? bytes.length,
    fileType: link.fileType,
  };
}

/**
 * Read a mount file into a JSON-friendly envelope. Text files come back as
 * UTF-8 (optionally line-windowed); binary files come back as base64. The
 * caller may force `encoding`. Text of bytes that are not valid UTF-8 is
 * flagged `notUtf8`.
 */
export async function readMountFile(
  mountPointId: string,
  relativePath: string,
  options: ReadMountFileOptions = {}
): Promise<ReadMountFileResult> {
  const repos = getRepositories();
  const mp = await loadMount(mountPointId);
  const rel = normaliseRelativePath(relativePath);

  const raw = await readMountFileBytes(mp.id, rel, options);

  // mtime: filesystem stat, or the lastModified of the document or blob link.
  let mtime = Date.now();
  if (isFilesystemMount(mp) && storeMayBeRead(mp)) {
    try {
      const stat = await fs.stat(resolveFsAbsolute(mp, rel));
      mtime = stat.mtime.getTime();
    } catch {
      const upload = await findHeldUpload(mp, rel, repos);
      if (upload) mtime = new Date(upload.lastModified).getTime();
    }
  } else {
    const link = await entryAt(mp, rel);
    if (link?.lastModified) mtime = new Date(link.lastModified).getTime();
  }

  const wantsText =
    options.encoding === 'utf-8' ||
    (options.encoding === undefined && isTextLike(rel, raw.fileType));

  if (!wantsText) {
    return {
      mountPointId: mp.id,
      relativePath: rel,
      encoding: 'base64',
      content: raw.bytes.toString('base64'),
      mtime,
      sha256: raw.sha256,
      sizeBytes: raw.sizeBytes,
      mimeType: raw.mimeType,
      fileType: raw.fileType,
    };
  }

  const notUtf8 = !isValidUtf8(raw.bytes);
  if (notUtf8) {
    logger.debug('Giving text of a file that is not valid UTF-8, flagged', { mountPointId: mp.id, relativePath: rel, sizeBytes: raw.sizeBytes });
  }
  const fullText = raw.bytes.toString('utf-8');
  const allLines = fullText.split('\n');
  const totalLines = allLines.length;

  let content = fullText;
  let truncated = false;
  if (options.offset !== undefined || options.limit !== undefined) {
    const start = options.offset ?? 0;
    const end = options.limit !== undefined ? start + options.limit : totalLines;
    const window = allLines.slice(start, end);
    content = window.join('\n');
    truncated = end < totalLines;
  }

  return {
    mountPointId: mp.id,
    relativePath: rel,
    encoding: 'utf-8',
    content,
    mtime,
    sha256: raw.sha256,
    sizeBytes: raw.sizeBytes,
    mimeType: raw.mimeType,
    fileType: raw.fileType,
    totalLines,
    truncated,
    ...(notUtf8 ? { notUtf8: true as const } : {}),
  };
}
