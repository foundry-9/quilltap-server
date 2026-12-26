/**
 * The writers' guard, as the document core asks it (#424).
 *
 * Every write, create, rename and delete the core performs first asks whether
 * the document's store can take it (`guardStoreWriteById`,
 * `lib/mount-index/store-write-guard.ts`): a store that is being converted or
 * is disabled refuses with a `FileOpError('CONFLICT')` that names the store
 * and the reason. The operator's routes answer it as a 409 and the `doc_*`
 * tools as a plain tool error. A path in no store (a project's legacy
 * directory) has nothing to ask.
 *
 * @module lib/documents/core/store-guard
 */

import type { ResolvedPath } from '@/lib/doc-edit';
import type { StoreWriteVerb } from '@/lib/mount-index/capabilities';
import { guardStoreWriteById } from '@/lib/mount-index/store-write-guard';

export interface DocumentWriteOptions {
  /**
   * Write even though the store is disabled; a conversion in flight still
   * refuses. For Quilltap's own record-keeping in a character's vault only,
   * which has always been written whatever the vault's `enabled` flag says.
   * Never set from a request body or a tool's input.
   */
  allowDisabledStore?: boolean;
  /**
   * For an edit made with an `expectedMtime`: the text the edit was made from.
   * In this process a stale mtime is refused at once and this is not read. In
   * the job child a database store's write is only buffered, and the document
   * can change before the parent applies it; the parent then puts the edit
   * onto the changed text by a merge from this base, or leaves the document
   * alone and says so in the job's chat (#869). `null` is a write that must
   * not be merged (a whole-file replacement) and whose refusal is still to be
   * told. Left out, a refused buffered write is only logged.
   *
   * Either value also says that something was at the path when the caller read
   * it, so in a database store a write that finds the path empty is refused
   * like one that finds it changed (#1007). Never pass it when creating a file.
   */
  mergeBase?: string | null;
}

/** Refuse `verb` on the store a resolved path is in, when it has one. */
export async function guardDocumentWrite(
  resolved: ResolvedPath,
  verb: StoreWriteVerb,
  door: string,
  opts: DocumentWriteOptions = {},
): Promise<void> {
  if (!resolved.mountPointId) return;
  await guardStoreWriteById(resolved.mountPointId, verb, {
    door: `documents.core.${door}`,
    relativePath: resolved.relativePath,
    allowDisabled: opts.allowDisabledStore === true,
  });
}
