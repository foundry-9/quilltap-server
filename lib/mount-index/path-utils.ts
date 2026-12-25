/**
 * Shared path + file-type helpers for mount-point file operations.
 *
 * These were duplicated verbatim across `file-ops.ts`, `database-store.ts`,
 * and the blob upload route. Centralised here so the canonical write pipeline
 * (`store-file.ts`) and the cross-mount operations (`file-ops.ts`) share one
 * implementation. `normaliseRelativePath` is the single source of truth for
 * the "strip slashes, reject traversal" rule applied before any mount write.
 *
 * @module mount-index/path-utils
 */

import path from 'path';
import { FileOpError } from './file-op-error';
import { EDITABLE_TEXT_FILE_TYPES, isTextDocumentFileType } from '@/lib/schemas/mount-index.types';
import {
  SVG_TEXT_DOCUMENT_MAX_BYTES,
  TEXT_FILE_EXTENSIONS,
  isSvgFilePath,
  textExtensionOf,
  textFileTypeFor,
  type NativeTextType,
} from './text-file-types';

/**
 * Native-text types: what a text file is stored as in `doc_mount_documents`
 * rather than the binary blob mirror. The list of text files is
 * `lib/mount-index/text-file-types.ts`.
 */
export type { NativeTextType };

/**
 * Normalise a caller-supplied relative path: collapse `./` and redundant
 * separators, strip leading/trailing slashes, and reject `..` traversal.
 * Throws `FileOpError('INVALID_PATH')` on a traversing path, and on an empty
 * one unless `allowRoot` is set — then the store root comes back as `''`.
 * Trailing slashes are stripped so folder paths match the form that
 * `folder-paths.ts` writes into `doc_mount_folders.path`.
 *
 * Backslashes become separators before anything is collapsed, so the result
 * is a fixed point: normalising it again changes nothing. (Collapsed first,
 * `.\x.md` came out as `./x.md` and a doubled backslash as `//`.)
 */
export function normaliseRelativePath(input: string, opts: { allowRoot?: boolean } = {}): string {
  const normalised = path.posix
    .normalize((input || '.').replace(/\\/g, '/'))
    .replace(/^\/+/, '')
    .replace(/\/+$/, '');
  if (!normalised || normalised === '.') {
    if (opts.allowRoot) return '';
    throw new FileOpError(`Invalid relative path: ${input}`, 'INVALID_PATH');
  }
  if (normalised.split('/').includes('..')) {
    throw new FileOpError(`Path traversal not allowed: ${input}`, 'INVALID_PATH');
  }
  return normalised;
}

/**
 * True when `bytes` round-trips through UTF-8 unchanged. A database store
 * holds text-native content as a string, so only such bytes can be stored as
 * a document and come back verbatim.
 */
export function isValidUtf8(bytes: Buffer): boolean {
  return Buffer.compare(Buffer.from(bytes.toString('utf-8'), 'utf-8'), bytes) === 0;
}

/**
 * True when a normalised relative path is safe to create as a folder or file
 * name on any backend: no absolute path, no empty / `.` / `..` segment, no
 * control characters, none of `<>:"|?*\`, and no segment over 200 characters.
 */
export function isSafeRelativePath(rel: string): boolean {
  if (!rel) return false;
  if (path.isAbsolute(rel)) return false;
  for (const seg of rel.split('/')) {
    if (seg === '' || seg === '.' || seg === '..') return false;
    if (/[\x00-\x1f]/.test(seg)) return false;
    if (/[<>:"|?*\\]/.test(seg)) return false;
    if (seg.length > 200) return false;
  }
  return true;
}

/**
 * Map a path's extension to a native-text file type, or null when the file is
 * binary (or otherwise not a text format). Every text file the doc tools
 * accept is one (`lib/mount-index/text-file-types.ts`), so a database-backed
 * store keeps the same text files as a document that a folder-backed one
 * keeps on disk.
 */
export function detectNativeText(relativePath: string): NativeTextType | null {
  return textFileTypeFor(relativePath);
}

/**
 * Whether a standalone SVG's bytes may be kept as a text document: UTF-8 XML
 * no larger than {@link SVG_TEXT_DOCUMENT_MAX_BYTES}. No attempt is made to
 * tell a diagram from an icon or an illustration; the file does not record
 * its purpose. An SVG that fails stays a blob.
 */
export function svgFitsAsTextDocument(bytes: Buffer): boolean {
  if (bytes.length === 0 || bytes.length > SVG_TEXT_DOCUMENT_MAX_BYTES) return false;
  if (!isValidUtf8(bytes)) return false;
  // XML: an optional BOM and whitespace, then a tag, a declaration or a comment.
  const head = bytes.subarray(0, 1024).toString('utf-8').replace(/^\uFEFF/, '').trimStart();
  return head.startsWith('<') && /<svg[\s>]/i.test(bytes.toString('utf-8'));
}

/**
 * The text type a file at `relativePath` with these bytes is stored as in a
 * database-backed store, or null when it must be kept whole as a blob: not a
 * text name, not valid UTF-8 (decoding would replace what it cannot read, and
 * the store would hold different bytes from the ones it was given), or an SVG
 * that {@link svgFitsAsTextDocument} refuses. Every writer that chooses
 * between a document and a blob by the bytes asks here.
 */
export function textDocumentTypeOf(relativePath: string, bytes: Buffer): NativeTextType | null {
  const type = detectNativeText(relativePath);
  if (!type) return null;
  if (isSvgFilePath(relativePath)) return svgFitsAsTextDocument(bytes) ? type : null;
  return isValidUtf8(bytes) ? type : null;
}

/**
 * Whether a link is a standalone SVG its store keeps as a text document
 * (#768). It is still a picture: a reader that shows pictures looks for a blob
 * and, where there is none, asks this. Its type is `storedMimeTypeOf`, its
 * bytes `readStoredFileBytes`, and the store's blob URL serves it. False for
 * a file on disk, which has no copy in the database to serve.
 */
export function isStoredSvgDocument(link: {
  relativePath: string;
  fileType: ContentFileType;
  source: 'filesystem' | 'database';
}): boolean {
  return link.source === 'database' && isTextDocumentFileType(link.fileType) && isSvgFilePath(link.relativePath);
}

/**
 * Whether a text-named file whose bytes cannot be a document has no blob to
 * fall back to. Every text kind but SVG: a standalone `.svg` that is too large
 * or not UTF-8 is an ordinary blob (an image), while a `.md` that is not UTF-8
 * is a text file the store cannot hold verbatim.
 */
export function textNameRequiresText(relativePath: string): boolean {
  return detectNativeText(relativePath) !== null && !isSvgFilePath(relativePath);
}

/**
 * The mirror file type of a path stored as a blob: `pdf` / `docx` when text
 * can be converted out of it, otherwise `blob`.
 */
export function detectBlobFileType(relativePath: string): 'pdf' | 'docx' | 'blob' {
  const ext = path.extname(relativePath).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.docx') return 'docx';
  return 'blob';
}

/** A content row's `fileType` (`doc_mount_files.fileType`). */
export type ContentFileType = NativeTextType | 'pdf' | 'docx' | 'blob';

/** The content types whose bytes are kept whole: a blob, a PDF, a DOCX. */
export const BINARY_CONTENT_FILE_TYPES: readonly ContentFileType[] = ['pdf', 'docx', 'blob'];

/**
 * The content types a content row may share with `fileType`: the text types
 * for text, the binary ones otherwise. A content row is found by its bytes,
 * where they live and this kind, so a document and a blob of the same bytes
 * never share one, and every link of a row agrees on what kind of file it is.
 */
export function contentKindTypes(fileType: ContentFileType): readonly ContentFileType[] {
  return isTextDocumentFileType(fileType) ? EDITABLE_TEXT_FILE_TYPES : BINARY_CONTENT_FILE_TYPES;
}

/**
 * The file type one location of some content reports. The content row records
 * what every location of the bytes shares; the specific text type is the
 * location's own name, since `notes.md` and `notes.txt` holding the same text
 * are a markdown file and a plain-text one. A text row's location therefore
 * reports the text type its extension names (the row's own type when the
 * extension names none); a binary row's location reports the row's type.
 * Renaming a file never needs to touch the shared row.
 */
export function locationFileType(relativePath: string, contentFileType: ContentFileType): ContentFileType {
  if (!isTextDocumentFileType(contentFileType)) return contentFileType;
  return detectNativeText(relativePath) ?? contentFileType;
}

/**
 * Whether a blob at this path has text worth extracting: a PDF, a DOCX, or a
 * native-text file (.md, .txt, .json …) that was stored as a blob — every chat
 * upload is, since the storage bridges write whole blobs (bug 260).
 */
export function isExtractableBlobPath(relativePath: string): boolean {
  return EXTRACTABLE_BLOB_EXTENSIONS.includes(textExtensionOf(relativePath));
}

/**
 * The extensions `isExtractableBlobPath` accepts: every text file extension
 * (`TEXT_FILE_EXTENSIONS`, the list `detectNativeText` reads) but `.svg`,
 * plus PDF and DOCX. A standalone SVG kept as a blob is one too large or not
 * text (`svgFitsAsTextDocument`), so it has no text worth extracting; one
 * that fits is a document, or is read as one from its own bytes.
 */
export const EXTRACTABLE_BLOB_EXTENSIONS: readonly string[] = [
  ...TEXT_FILE_EXTENSIONS.filter(ext => ext !== '.svg'),
  '.pdf',
  '.docx',
];

/**
 * Best-effort MIME type from a path extension. Used when a write has no
 * caller-supplied MIME (e.g. cross-storage byte copies and CLI writes).
 */
export function mimeForExtension(relativePath: string): string {
  const ext = path.extname(relativePath).toLowerCase();
  switch (ext) {
    case '.md':
    case '.markdown':
      return 'text/markdown; charset=utf-8';
    case '.txt':
      return 'text/plain; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.jsonl':
    case '.ndjson':
      return 'application/jsonl; charset=utf-8';
    case '.webp':
      return 'image/webp';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.svg':
      return 'image/svg+xml';
    case '.pdf':
      return 'application/pdf';
    case '.docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Clean, parameter-free MIME type for a native-text document, suitable for a
 * `FileAttachment` handed to the LLM. Unlike {@link mimeForExtension} this drops
 * the `; charset=utf-8` suffix, because the provider text whitelist and
 * `lib/chat/file-attachment-fallback#isTextFile` compare exact strings. Returns
 * null for paths that aren't a native-text type.
 */
export function nativeTextAttachmentMime(relativePath: string): string | null {
  switch (detectNativeText(relativePath)) {
    case 'markdown':
      return 'text/markdown';
    case 'txt':
      return 'text/plain';
    case 'json':
    case 'jsonl':
      return 'application/json';
    default:
      return null;
  }
}
