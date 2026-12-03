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
