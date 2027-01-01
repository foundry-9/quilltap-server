/**
 * The document core: every file-level job on a document in a store — read
 * (with the one blob fallback), write (with the one refresh), rename/move
 * (with the one `chat_documents` sweep), delete, create, the read-only
 * view classification, and the row and path a document is open under.
 *
 * Two kinds of caller drive it and keep only what is theirs: the operator's
 * Document Mode routes (`lib/documents/operator-doc-actions` /
 * `operator-doc-http` — access contexts, HTTP mapping, Librarian posts) and
 * the `doc_*` tool handlers (`lib/tools/handlers/doc-edit/` — the
 * character's resolution context, policy gates, tool-result shapes). Below
 * it sit the `lib/doc-edit` primitives and the database store. A grep-test
 * (`__tests__/unit/lib/documents/core-chokepoint.test.ts`) keeps both kinds
 * of caller off those primitives.
 *
 * @module lib/documents/core
 */

export { DocumentConflictError, DocumentEncodingError, DocumentKeptAsPictureError, DocumentMissingError, DocumentReadOnlyError } from './errors';
export { assertMissingNotUnreachable, readDocument, readDocumentForEdit, readDocumentBytes, statDocument, uploadedFileAt, documentExists, pathTaken, pictureWithoutText, takenByOtherSpelling, type DocumentRead, type DocumentBytes, type PictureWithoutText } from './read';
export { writeDocument, afterDocumentWrite, createDocument, ensureDocument } from './write';
export {
  renameDocument,
  computeRenameTarget,
  newSweepLookups,
  openDocumentsBeforeMove,
  sweepChatDocumentsAfterMove,
  sweepChatDocumentsAfterFolderMove,
  sweepChatDocumentsAfterDelete,
  sweepChatDocumentsAfterConversion,
  type ClosedDocument,
  type OpenBeforeMove,
  type RenameDocumentResult,
  type RenameTarget,
  type SweepLookups,
} from './move';
export {
  canonicalOrTyped,
  maySpellOneDocument,
  openDocumentRow,
  recordedPathOf,
  spellOneDocument,
  type DocumentToOpen,
  type RecordedPath,
} from './recorded-path';
export { deleteDocument } from './delete';
export { deleteClosingDocuments } from './delete-closing';
export type { DocumentWriteOptions } from './store-guard';
export { viewTargetFor } from './view-target';
