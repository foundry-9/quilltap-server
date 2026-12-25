/**
 * The one answer to "is this a text file, and what kind" (#768).
 *
 * Every store, and every surface that decides by a file's name whether it is
 * text, reads this list: the doc tools' `isTextFile`
 * (`lib/doc-edit/path-resolver.ts`), what a database-backed store keeps as a
 * document (`detectNativeText`, `lib/mount-index/path-utils.ts`), what the
 * indexer reads (`detectFileType`, `lib/mount-index/scanner.ts`), what is
 * extracted from an uploaded blob (`EXTRACTABLE_BLOB_EXTENSIONS`) and which
 * viewer a file opens in (`previewKindOf`, `lib/folder-browser/preview-kind.ts`).
 * A filesystem store and a database store therefore accept the same text
 * files. A grep-test (`__tests__/unit/lib/mount-index/text-file-types-door.test.ts`)
 * keeps a second list from appearing beside it.
 *
 * Diagram files (`.svg`, `.mmd`, `.dot`, …) are text files too; which
 * extensions those are comes from `lib/markdown/diagrams.ts`.
 *
 * A text file's stored type is one of the four text `fileType`s a content row
 * may carry (`EDITABLE_TEXT_FILE_TYPES`): Markdown, JSON and JSON Lines are
 * their own types, and every other text kind (YAML, HTML, CSS, a diagram's
 * source, …) is stored as `txt` — what it is beyond plain text is read from
 * its name wherever that matters, never from a new stored type.
 *
 * Pure and client-safe: no `path`, no Node APIs.
 *
 * @module mount-index/text-file-types
 */

import { DIAGRAM_EXTENSIONS } from '@/lib/markdown/diagrams';

/**
 * The text `fileType` a text file is stored and indexed as. These are the
 * values of `EDITABLE_TEXT_FILE_TYPES` (`lib/schemas/mount-index.types.ts`).
 */
export type NativeTextType = 'markdown' | 'txt' | 'json' | 'jsonl';

/** Text kinds stored as plain text (`txt`), beyond `.txt` itself and the diagrams. */
const PLAIN_TEXT_EXTENSIONS = [
  '.txt',
  '.yaml',
  '.yml',
  '.xml',
  '.html',
  '.htm',
  '.css',
  '.js',
  '.ts',
  '.jsx',
  '.tsx',
  '.py',
  '.rb',
  '.sh',
  '.bash',
  '.zsh',
  '.csv',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.log',
  '.env',
  '.gitignore',
  '.editorconfig',
] as const;

/** Extension (lower-case, with the dot) → the text type it is stored as. */
const TEXT_TYPE_BY_EXTENSION: Readonly<Record<string, NativeTextType>> = Object.freeze({
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.json': 'json',
  '.jsonl': 'jsonl',
  '.ndjson': 'jsonl',
  ...Object.fromEntries(PLAIN_TEXT_EXTENSIONS.map(ext => [ext, 'txt' as const])),
  ...Object.fromEntries(DIAGRAM_EXTENSIONS.map(ext => [ext, 'txt' as const])),
});

/** Every text file extension, lower-case with the leading dot. */
export const TEXT_FILE_EXTENSIONS: readonly string[] = Object.freeze(Object.keys(TEXT_TYPE_BY_EXTENSION));

/**
 * The largest standalone `.svg` kept as a text document. An SVG over this (an
 * embedded bitmap, a traced illustration) stays a blob, as does one that is
 * not UTF-8 text (`svgFitsAsTextDocument`, `lib/mount-index/path-utils.ts`).
 * Applied on write (`storeMountFile`) and by the migration that turned the
 * older `.svg` blobs into documents.
 */
export const SVG_TEXT_DOCUMENT_MAX_BYTES = 1024 * 1024;

/**
 * A path's extension, lower-case with the dot; '' when it has none. As with
 * Node's `path.extname`, a bare dotfile name (`.env`, `.gitignore`) has no
 * extension, so it is not a text file by this list: a lone `.env` may hold
 * secrets, and the doc tools have never read one.
 */
export function textExtensionOf(filePath: string | null | undefined): string {
  const base = (filePath ?? '').split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot).toLowerCase();
}

/** The text type a path is stored as, or null when it is not a text file. */
export function textFileTypeFor(filePath: string | null | undefined): NativeTextType | null {
  const ext = textExtensionOf(filePath);
  if (!ext) return null;
  return Object.prototype.hasOwnProperty.call(TEXT_TYPE_BY_EXTENSION, ext) ? TEXT_TYPE_BY_EXTENSION[ext] : null;
}

/** Whether a path names a text file (Markdown, JSON, YAML, a diagram's source, …). */
export function isTextFilePath(filePath: string | null | undefined): boolean {
  return textFileTypeFor(filePath) !== null;
}

/** Whether a path names a standalone SVG file. */
export function isSvgFilePath(filePath: string | null | undefined): boolean {
  return textExtensionOf(filePath) === '.svg';
}

/** The stored types whose bytes are kept whole. */
const WHOLE_FILE_TYPES: readonly string[] = ['blob', 'pdf', 'docx'];

/**
 * Whether a file in a database-backed store may carry a caption (its link's
 * `description`): one kept whole, or a standalone `.svg`, which is a picture
 * even where it is kept as a text document. Any other text file is its own
 * description. The file browser's **Edit description…**, the document-store
 * sync's `.description.md` files and the caption writers
 * (`lib/mount-index/link-caption.ts`) follow this one rule.
 */
export function carriesCaption(file: { relativePath: string; fileType: string | undefined }): boolean {
  if (file.fileType === undefined) return false;
  return WHOLE_FILE_TYPES.includes(file.fileType) || isSvgFilePath(file.relativePath);
}
