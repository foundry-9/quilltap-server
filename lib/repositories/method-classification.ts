/**
 * Repository method classification — read or write, by name.
 *
 * One rulebook for every wrapper that must tell a read from a write without
 * running the method: the job child's buffering proxy
 * (`lib/background-jobs/child/child-repositories-proxy.ts`) and the parent's
 * dry scope (`lib/repositories/dry-scope.ts`). A method is classified by its
 * prefix, unless {@link METHOD_OVERRIDES} names it.
 *
 * @module repositories/method-classification
 */

import crypto from 'crypto';

export type RepositoryMethodKind = 'read' | 'write' | 'unknown';

const READ_PREFIXES = ['find', 'get', 'list', 'count', 'search', 'has', 'exists', 'is', 'fetch', 'query', 'load', 'read'];
const WRITE_PREFIXES = ['create', 'update', 'delete', 'upsert', 'bulk', 'set', 'mark', 'reset', 'cleanup', 'clear', 'increment', 'decrement', 'add', 'remove', 'cancel', 'touch', 'save'];

/**
 * Explicit overrides for methods whose names don't match the prefixes above.
 * Format: `'<repoKey>.<methodName>': 'read' | 'write'`. Only names the prefix
 * rule would get wrong or leave unknown belong here; the guard test fails on
 * an entry that restates the prefix rule.
 */
export const METHOD_OVERRIDES: Record<string, 'read' | 'write'> = {
  // ---- Reads with non-conforming names -------------------------------------
  // The project roster gate (`lib/projects/roster-access.ts`). Doc tools and
  // `search_scriptorium` ask it inside an autonomous room that belongs to a
  // project; `can` is not a read prefix.
  'projects.canCharacterParticipate': 'read',
  // The research kit's document scan: one SELECT over the mount index.
  // `find_documents` / `list_documents` reach it from a tool loop inside a job
  // (inline Brahma, a custom tool's researched consult).
  'docMountFileLinks.scanForResearch': 'read',
  // Would `create` accept this payload? Checks it in memory and touches no
  // table; an overwriting import (parent-side) asks before it clears the old row.
  'characters.assertCreatable': 'read',
  'characters.assertUpdatable': 'read',
  'projects.assertUpdatable': 'read',
  'groups.assertUpdatable': 'read',
  'projects.assertCreatable': 'read',
  'groups.assertCreatable': 'read',
  'chats.assertCreatable': 'read',

  // ---- Writes with non-conforming names ------------------------------------
  // An overwriting import's whole-character swap. Parent-side today (it returns
  // the replaced character); classified so it can never be mistaken for a read.
  'characters.replaceWith': 'write',
  // Document Mode's open-document rows. Each of these reads the chat's rows
  // and then writes one, so it is buffered *whole* and replayed by the parent,
  // where the read is true. `doc_open_document` reaches `openDocument`
  // during an autonomous turn and discards the return (the synthetic
  // `undefined`). The child proxy's
  // chat-documents overlay records each, so a later `findOpenForChat` /
  // `findByChatId` in the same job sees them (#417).
  'chatDocuments.openDocument': 'write',
  'chatDocuments.closeDocumentById': 'write',
  'chatDocuments.closeDocument': 'write',
  'chatDocuments.renameFilePath': 'write',
  // Asks at the replay where the row is by then, and leaves one that has moved on.
  'chatDocuments.givePlace': 'write',
  // Never replayed: the child proxy records it for the job's own reads and
  // drops it, the parent re-pointing the row itself (#1115).
  'chatDocuments.followMove': 'write',
  // Storyteller bid cards and the API-key usage stamp: parent-only today,
  // classified so neither can be mistaken for a read. A caller that needs the
  // row back must not run in the child.
  'storytellerRounds.recordBid': 'write',
  'connections.recordApiKeyUsage': 'write',
  // A check that must be true at the commit and not when the job asks: buffered,
  // so that a job whose embedding profile was replaced meanwhile fails whole.
  'embeddingProfiles.requireStillDefault': 'write',
  // memories: a footnote delta applied against the live row at commit (bug 231).
  'memories.appendReinforcementFootnotes': 'write',
  // memories: the repair of what an old wake stripped, at start-up, after a restore and
  // after a wake. Parent-side (it answers a count); classified so it can never be
  // mistaken for a read.
  'memories.restoreStrippedFields': 'write',
  // chats: the transcript counter's bump and its realtime hint. A write, so the parent
  // replays it on its RW connection; the child's own publish would be a no-op
  // anyway. Callers discard the return.
  'chats.announceTranscriptChange': 'write',
  // chats: an old transcript put into a new chat. Restore and import run in the
  // server process and read its report; classified so it can never be mistaken
  // for a read.
  'chats.insertTranscript': 'write',
  // chats: the compiled prompts of a chat's seats, merged into the row where it is
  // true. Every compile runs in the server process and reads the answer; classified so
  // it can never be mistaken for a read.
  'chats.storeIdentityStacks': 'write',
  // Wardrobe wear ledger. `commitEquippedOutfit` is the equip chokepoint: it
  // writes a character's slots and credits the wears the write represents,
  // diffing against the prior slots. Buffered whole so the parent replays it
  // on its RW connection, where the prior state is true — the child's
  // snapshot is stale within a job and blind to its own earlier writes, so a
  // child-side diff would double-count. Callers discard the return. The slots
  // it carries feed the job's equipped-outfit overlay, so a later
  // `chats.getEquippedOutfitForCharacter` in the same job sees them (bug 179).
  'wardrobeWear.commitEquippedOutfit': 'write',
  // Character-delete cleanup: folds rows into the unattributed row. Not
  // reached from a job today; classified so it can never be mistaken for a read.
  'wardrobeWear.foldWearerIntoUnattributed': 'write',
  // Outfit history. `settle` is the one runtime writer of
  // `chat_wardrobe_history`: it reads the chat's live slots and appends an
  // entry or moves the cursor. Buffered whole so the parent replays it on its
  // RW connection *after* the turn's `commitEquippedOutfit` (buffered writes
  // replay in order within the main partition), so its read of the live slots
  // sees the turn's final state, never the child's stale snapshot. Callers
  // discard the return. `findEntries` stays a read and answers from the
  // job's snapshot.
  'wardrobeHistory.settle': 'write',
  // Salon avatar timeline. `record` is the one runtime writer of
  // `chat_avatar_timeline`; the avatar job calls it from the child. Buffered
  // whole so the parent replays it, where its "first row for this pair?"
  // check (which decides the baseline) reads the real table. Callers discard
  // the return.
  'avatarTimeline.record': 'write',
  'disguiseTimeline.record': 'write',
  // help doc chunks: `replaceForDoc` is buffered whole and replayed by the parent, so its
  // internal creates never run in the child. Its return (a row count) is the
  // synthetic `undefined` — no caller may consume it. `deleteByDocId`
  // classifies as a write from its prefix already.
  'helpDocChunks.replaceForDoc': 'write',
  // doc mount points
  'docMountPoints.refreshStats': 'write',
  // The one rename door (two-phase, with former names). Not reached from a job
  // today — `reconcileStoreNames` returns early in the child, and a child-side
  // `update` is buffered whole — but classified so it can never be mistaken
  // for a read: it writes through the raw connection, which is read-only there.
  'docMountPoints.renameStores': 'write',
  // doc-mount file-link content writers (database-backed stores). These
  // INSERT/UPDATE doc_mount_files / doc_mount_documents|blobs / doc_mount_file_links
  // via getRawMountIndexDatabase(), so they can only work in the child by being
  // buffered (the child DB is readonly; the parent applies them on its RW
  // connection). Their in-child callers — database-store.writeDatabaseDocument
  // and file-ops.writeDestBytes, reached by doc_write_file / doc_copy_file during
  // AUTONOMOUS_ROOM_TURN — DISCARD the return value, so the `undefined` synthetic
  // write result (syntheticWriteResult only shapes create*/upsert*) is fine. A
  // caller that consumes the return must NOT run in the child; see
  // CHILD_UNSUPPORTED_METHODS for why linkFilesystemFile is deliberately excluded.
  'docMountFileLinks.linkDocumentContent': 'write',
  // The check of every link's chunk count, at start-up and after a restore.
  // Parent-side (it answers a count); classified so it can never be mistaken for a read.
  'docMountFileLinks.settleChunkCounts': 'write',
  'docMountFileLinks.linkBlobContent': 'write',
  // The one way a link changes location (and takes its chunks' store with
  // it). `doc_move_file` and `doc_move_folder` reach it during an autonomous
  // turn for a database-backed store. Buffered whole: the parent runs the link
  // and chunk updates in one transaction and drops both stores' cached chunks.
  // Those callers discard the return; one that needs the moved link back must
  // not run in the child. In a folder-backed store the file has moved on disk
  // already, so the parent moves its link at once (`folder-store-index.ts`,
  // #1116).
  'docMountFileLinks.moveLink': 'write',
  // The one way an indexer writes a link's chunks (drop, insert and the
  // link's chunkCount in one transaction, #400). Buffered whole and replayed
  // by the parent, where it nests inside the applier's transaction; its
  // return (a row count) is the synthetic `undefined`, which no caller reads.
  'docMountChunks.replaceForLink': 'write',
};

// ============================================================================
// Special writes
// ============================================================================

/** What is particular to one repository write. */
export interface SpecialWrite {
  /**
   * The job child sends the write to the parent as it is made, outside the
   * job's batch, and the parent applies it by itself. So it is kept when the
   * handler throws, when the batch is rolled back and when the child is killed.
   * For a record of something that has happened whatever becomes of the job,
   * and never for a write that must land together with others of its job.
   */
  travelsAtOnce: boolean;
}

/** The one list of writes with a rule of their own, by `<repoKey>.<methodName>`. */
export const SPECIAL_WRITES: Readonly<Record<string, SpecialWrite>> = {
  'llmLogs.create': { travelsAtOnce: true },
  'connections.incrementUsage': { travelsAtOnce: true },
  'connections.recordApiKeyUsage': { travelsAtOnce: true },
  'chats.addCallUsage': { travelsAtOnce: true },
  'chats.addEstimatedCost': { travelsAtOnce: true },
  'chats.incrementModerationRefusalCount': { travelsAtOnce: true },
  'embeddingStatus.markAsFailed': { travelsAtOnce: true },
};

/** Whether the job child sends this write (`<repoKey>.<methodName>`) at once and not with the batch. */
export function travelsAtOnce(fqn: string): boolean {
  return Object.hasOwn(SPECIAL_WRITES, fqn) && SPECIAL_WRITES[fqn].travelsAtOnce;
}

/**
 * Classify `<repoKey>.<methodName>` by override, then lifecycle names, then
 * prefix. 'unknown' means no rule matched.
 */
export function classifyRepositoryMethod(repoKey: string, methodName: string): RepositoryMethodKind {
  const fqn = `${repoKey}.${methodName}`;
  if (METHOD_OVERRIDES[fqn]) return METHOD_OVERRIDES[fqn];

  // Lifecycle / introspection methods on every repo — pass through as reads.
  if (methodName === 'constructor' || methodName.startsWith('_')) return 'read';
  if (methodName === 'then' || methodName === 'toJSON' || methodName === 'toString' || methodName === 'inspect') return 'read';

  for (const p of READ_PREFIXES) {
    if (methodName.startsWith(p) && (methodName.length === p.length || /[A-Z]/.test(methodName[p.length]))) {
      return 'read';
    }
  }
  for (const p of WRITE_PREFIXES) {
    if (methodName.startsWith(p) && (methodName.length === p.length || /[A-Z]/.test(methodName[p.length]))) {
      return 'write';
    }
  }
  return 'unknown';
}

// ============================================================================
// Synthetic result builder
// ============================================================================

/**
 * Produce a placeholder return value for a buffered write AND mutate the
 * args so the parent applies the same synthetic ID the handler just saw.
 *
 * Most handlers don't read back from a write within the same job (the
 * audit confirms this), but several do `const m = await repos.x.create({...});`
 * followed by `await repos.x.update(m.id, …)` where `m.id` is consumed
 * synchronously. If the proxy generates one ID for the synthetic return
 * but lets the parent's real `create` invent a *different* ID, the
 * subsequent update fails ("not found"). So when we generate the ID we
 * write it into the options object (args[1]) before buffering — the
 * buffered write now has the same ID the handler is using.
 *
 * Only a missing second argument or an options object is filled. A second
 * argument of any other kind (`createBoundToStore`'s mount point id) is left
 * exactly as the caller passed it, and no id is minted for the result: none
 * could reach the parent's insert.
 *
 * Every other write — an update, a delete, an `openDocument` — returns
 * `undefined`. A caller in the child must not branch on it; it reads first
 * instead (#416).
 */
export function syntheticWriteResult(methodName: string, args: unknown[]): unknown {
  if (methodName.startsWith('create') && !methodName.startsWith('createBatch')) {
    // Repository create() methods follow the base shape:
    //   create(data: Omit<T, 'id'|'createdAt'|'updatedAt'>, options?: CreateOptions)
    // and the desired ID lives in `options.id`, not `data.id`
    // (see `lib/database/repositories/base.repository.ts:_create`).
    // Inject the synthetic ID into args[1] so the parent's real `_create`
    // uses the same ID we just handed back to the caller.
    const data = (args[0] && typeof args[0] === 'object') ? args[0] as Record<string, unknown> : {};
    const now = new Date().toISOString();
    const second = args[1];
    if (second !== undefined && second !== null && (typeof second !== 'object' || Array.isArray(second))) {
      // Not an options object: overwriting it with `{ id }` would buffer a
      // different call from the one the caller made (#416).
      return { createdAt: now, updatedAt: now, ...data };
    }
    const options = (second && typeof second === 'object') ? second as Record<string, unknown> : {};
    if (typeof options.id !== 'string') {
      options.id = (typeof data.id === 'string') ? data.id : crypto.randomUUID();
      args[1] = options;
    }
    return { id: options.id, createdAt: now, updatedAt: now, ...data };
  }
  if (methodName.startsWith('upsert')) {
    if (args[0] && typeof args[0] === 'object') {
      const input = args[0] as Record<string, unknown>;
      if (typeof input.id !== 'string') {
        input.id = crypto.randomUUID();
      }
      return { ...input };
    }
    return { id: crypto.randomUUID() };
  }
  return undefined;
}

