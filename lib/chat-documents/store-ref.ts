/**
 * The store a `chat_documents` row points at.
 *
 * A row for a `document_store` document records its store in `mountPoint`.
 * That value is the store's **id**. It used to be whatever the opener typed —
 * usually the store's name — so a renamed store orphaned every open document
 * and recent-document entry that named it, and a later store taking the old
 * name inherited them. An id survives a rename; the name a person reads is
 * looked up when the row is shown.
 *
 * Three things live here, and nowhere else:
 *
 * - {@link recordedMountPoint} — what a writer puts in the column.
 * - {@link storeNameLookup} — the current name for a recorded reference, for
 *   display.
 * - {@link reconcileChatDocumentStores} — rewrites rows still holding a name
 *   (written before ids were recorded, or carried in by a restore or an
 *   import of an older archive) to the id that name means.
 *
 * Reading stays tolerant: a row is resolved through the path resolver, which
 * takes an id, a name or a former name alike (`matchStoreRef`).
 *
 * @module chat-documents/store-ref
 */

import { logger } from '@/lib/logger';
import { getRepositories, type RepositoryContainer } from '@/lib/repositories/factory';
import { getErrorMessage } from '@/lib/error-utils';
import { matchStoreRef, type StoreRefTarget } from '@/lib/mount-index/store-ref';
import type { ChatDocument } from '@/lib/schemas/chat-document.types';
import { isJobChild } from '@/lib/process/runtime';

/** Carried on every line here, so this module's lines can be told apart. */
const CONTEXT = { context: 'chat-documents:store-ref' } as const;

/**
 * What a `chat_documents` row records as its store: the resolved store's id
 * for a `document_store` document, never its name. In the other scopes the
 * scope itself is the address and nothing is recorded: a store reference the
 * caller passed beside `project` or `general` scope (a vault's `self`, say)
 * named no store the row reaches (#403).
 */
export function recordedMountPoint(
  scope: string,
  resolved: { mountPointId?: string | null } | null | undefined,
  requested?: string | null,
): string | null {
  if (scope !== 'document_store') return null;
  return resolved?.mountPointId ?? requested ?? null;
}

/** Turns a recorded store reference into the name the store carries now. */
export type StoreNameLookup = (ref: string | null | undefined) => string | null;

/** A {@link StoreNameLookup} over a list of stores already in hand. */
export function storeNameLookupOver(stores: ReadonlyArray<StoreRefTarget>): StoreNameLookup {
  return (ref) => (ref ? matchStoreRef(ref, stores)?.store.name ?? null : null);
}

/**
 * A {@link StoreNameLookup} over every store, read once. A lookup that fails
 * (a degraded mount index) names nothing rather than failing the caller: the
 * name is a label, and the row still opens by its reference.
 */
export async function storeNameLookup(repos: RepositoryContainer = getRepositories()): Promise<StoreNameLookup> {
  try {
    return storeNameLookupOver(await repos.docMountPoints.findAll());
  } catch (error) {
    logger.debug('Store names unavailable for chat documents; showing none', { ...CONTEXT, error: getErrorMessage(error) });
    return () => null;
  }
}

/**
 * Whether two store references name the same store: a row's recorded id
 * against the name a character typed, say. References that name no store are
 * compared as written.
 */
export function sameStoreRef(
  a: string | null | undefined,
  b: string | null | undefined,
  stores: ReadonlyArray<StoreRefTarget>,
): boolean {
  const idOf = (ref: string | null | undefined): string | null =>
    ref ? matchStoreRef(ref, stores)?.store.id ?? ref : null;
  return idOf(a) === idOf(b);
}

/** The identity two rows of one chat share when they are the same document. */
const identityOf = (row: Pick<ChatDocument, 'chatId' | 'filePath' | 'scope'>, mountPoint: string): string =>
  `${row.chatId}\u0000${row.scope}\u0000${mountPoint}\u0000${row.filePath}`;

export interface ChatDocumentStoreReconcileResult {
  /** Rows whose reference was rewritten to the store's id. */
  rewritten: number;
  /** Rows removed because the same chat already had the document under the id. */
  merged: number;
}

/**
 * Rewrite every `document_store` row whose `mountPoint` names a store by
 * anything but its id (its name, a former name) to that store's id. A row
 * whose reference names no store — a store since deleted, an old `self` — is
 * left alone: there is nothing to point it at.
 *
 * `(chatId, filePath, scope, mountPoint)` is unique, so a chat that opened
 * one document once by name and once by id has two rows that would collide.
 * They are the same document: the one still open (else the more recently
 * touched) is kept and the other removed.
 *
 * Runs at boot and after a restore or a `.qtap` import, behind
 * `reconcileStoreNames`, so it sees the stores' settled names. Parent-process
 * only; in the job child it does nothing. A no-op once every row holds an id:
 * two reads and a comparison per row.
 */
export async function reconcileChatDocumentStores(trigger: string): Promise<ChatDocumentStoreReconcileResult> {
  const result: ChatDocumentStoreReconcileResult = { rewritten: 0, merged: 0 };
  if (isJobChild()) {
    logger.debug('Chat-document store reconcile skipped in the job child', { ...CONTEXT, trigger });
    return result;
  }

  const repos = getRepositories();
  const stores = await repos.docMountPoints.findAll();
  if (stores.length === 0) {
    // No stores, or a mount index that cannot be read: nothing can be matched.
    logger.debug('Chat-document store reconcile found no stores to match against', { ...CONTEXT, trigger });
    return result;
  }
  const rows = (await repos.chatDocuments.findAll()).filter(
    (row) => row.scope === 'document_store' && !!row.mountPoint,
  );

  // What each chat already holds under an id, so a rewrite can see a twin.
  const held = new Map<string, ChatDocument>();
  const pending: Array<{ row: ChatDocument; storeId: string }> = [];
  for (const row of rows) {
    const hit = matchStoreRef(row.mountPoint, stores);
    if (!hit) continue;
    if (row.mountPoint === hit.store.id) held.set(identityOf(row, hit.store.id), row);
    else pending.push({ row, storeId: hit.store.id });
  }
  logger.debug('Chat-document store reconcile planned', {
    ...CONTEXT,
    trigger,
    rows: rows.length,
    toRewrite: pending.length,
  });

  const keeps = (a: ChatDocument, b: ChatDocument): boolean =>
    a.isActive !== b.isActive ? !!a.isActive : a.updatedAt >= b.updatedAt;

  for (const { row, storeId } of pending) {
    const key = identityOf(row, storeId);
    const twin = held.get(key);
    try {
      if (!twin) {
        await repos.chatDocuments.update(row.id, { mountPoint: storeId });
        held.set(key, { ...row, mountPoint: storeId });
        result.rewritten++;
      } else if (keeps(twin, row)) {
        await repos.chatDocuments.delete(row.id);
        result.merged++;
      } else {
        // The row by name is the live one: it takes the twin's place.
        await repos.chatDocuments.delete(twin.id);
        await repos.chatDocuments.update(row.id, { mountPoint: storeId });
        held.set(key, { ...row, mountPoint: storeId });
        result.merged++;
        result.rewritten++;
      }
    } catch (error) {
      logger.warn('Could not point a chat document at its store by id; it still opens by name', {
        ...CONTEXT,
        trigger,
        chatDocumentId: row.id,
        error: getErrorMessage(error),
      });
    }
  }

  if (result.rewritten > 0 || result.merged > 0) {
    logger.info('Pointed chat documents at their stores by id', { ...CONTEXT, trigger, ...result });
  }
  return result;
}
