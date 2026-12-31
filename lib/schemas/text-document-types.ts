/**
 * Editable plain-text document file types.
 *
 * This file imports nothing so that the CLI can load it through its core
 * bundle (`lib/cli-core/index.ts`). `lib/schemas/mount-index.types.ts`
 * re-exports these symbols for server importers.
 *
 * @module schemas/text-document-types
 */

/**
 * The `fileType` values that hold editable plain text — the set the global
 * search bar's Documents chip searches and the set Document Mode can open.
 * `pdf`/`docx` carry extracted text but are not editable documents, and
 * `blob` has no text representation at all.
 */
export const EDITABLE_TEXT_FILE_TYPES = ['markdown', 'txt', 'json', 'jsonl'] as const;

export type EditableTextFileType = (typeof EDITABLE_TEXT_FILE_TYPES)[number];

/**
 * Whether `fileType` is one of {@link EDITABLE_TEXT_FILE_TYPES} — text-native
 * content whose bytes live in `doc_mount_documents` (and travel in a `.qtap`
 * as `doc_mount_document` records) rather than in a blob. Every consumer that
 * splits "text document" from "blob" must use this one predicate, or the
 * writer, the verifier, and the reindexer drift apart.
 */
export function isTextDocumentFileType(fileType: string): fileType is EditableTextFileType {
  return (EDITABLE_TEXT_FILE_TYPES as readonly string[]).includes(fileType);
}
