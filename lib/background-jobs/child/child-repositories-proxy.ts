/**
 * Child-side repository proxy
 *
 * Inside the forked job-runner child, `getRepositories()` returns this
 * proxy instead of the raw repository container. For each repository the
 * proxy intercepts method calls:
 *   - **Read methods** (whitelisted by name pattern or explicit override)
 *     pass through to the real repository, which queries the readonly
 *     SQLCipher connection.
 *   - **Write methods** push a `{ method, args }` payload into the
 *     per-job AsyncLocalStorage buffer and return a synthetic result
 *     synchronously. The real write never touches the readonly DB; the
 *     parent applies the batch later in a single transaction. The few that
 *     `SPECIAL_WRITES` says travel at once are sent to the parent as they are
 *     made instead, and are never in the batch.
 *   - **Unknown methods** throw, so a new repository method that doesn't
 *     fit either pattern surfaces loudly instead of silently corrupting
 *     state.
 *
 * The audit in `docs/developer/BACKGROUND_JOBS_CHILD.md` produced the
 * override tables below. When adding a new repository method, classify
 * it there first.
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { processSingleton } from '@/lib/utils/process-singleton';
import crypto from 'node:crypto';
import { getRepositories as getRealRepositories } from '@/lib/database/repositories';
import { classifyRepositoryMethod, syntheticWriteResult, travelsAtOnce } from '@/lib/repositories/method-classification';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { ChildWritePayload } from '../ipc-types';
import { currentChange } from '@/lib/process/one-change';
import { currentToolCall } from '@/lib/process/tool-call';
import { withClosedFileMark } from '@/lib/process/closed-file-text';
import { logger } from '@/lib/logger';
import { noteStoreMadeInJob, runWithStoresMadeInJob } from '@/lib/mount-index/stores-made-in-job';
import { getJobFolderEnsureCache, runWithJobFolderCache, type JobMoves } from './job-folder-cache';
import { bufferedLinkId } from '../buffered-link-id';
import { cloneEquippedSlots } from '@/lib/schemas/wardrobe.types';
import { normalizeEquippedInventory } from '@/lib/database/repositories/chats.repository';
import { isRowStillAt, rowsAtPath, rowsUnderFolder, type ChatDocumentAddress } from '@/lib/database/repositories/chat-documents.repository';
import type { EquippedSlots } from '@/lib/schemas/wardrobe.types';
import type { DocMountDocumentWithLink } from '@/lib/database/repositories/doc-mount-documents.repository';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';
import { DEFAULT_DOCUMENT_POLICY, isClosedBeyondPath, policyFor, strictestPolicy, type DocumentPolicy } from '@/lib/doc-edit/document-policy';
import { detectNativeText } from '@/lib/mount-index/path-utils';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import type { ChatDocument } from '@/lib/schemas/chat-document.types';
import { calculateReinforcedImportance } from '@/lib/memory/scoring/reinforced-importance';
import { appendCappedFootnotes } from '@/lib/memory/reinforcement-footnotes';
import type { BackgroundJobStatus, BackgroundJobType } from '@/lib/schemas/job.types';

const log = logger.child({ module: 'jobs:child:proxy' });

// ============================================================================
// Per-job pending-writes buffer (AsyncLocalStorage)
// ============================================================================

interface JobScope {
  jobId: string;
  /**
   * The running job's type, when the caller named it. Read only by the
   * read-your-writes warning, which names it so a warning says which handler
   * read after its own write.
   */
  jobType?: BackgroundJobType;
  writes: ChildWritePayload[];
  /** Sends a write that travels at once to the parent. */
  sendAtOnce?: SendAtOnce;
  /**
   * Set once the buffer is sealed, since nobody will take what is put in it:
   * `flushed` when its writes have been handed over, `failed` when the handler
   * threw and they were dropped.
   */
  sealed?: 'flushed' | 'failed';
  /**
   * Set of repo.method strings appended during this job. Used to surface
   * read-your-writes regressions: if a read lands on a table already written
   * this job, log a warning so the regression is visible during testing.
   */
  recentlyWrittenKeys: Set<string>;
  /**
   * Per-job dedup of read-your-writes warnings so we don't spam the log
   * when a handler does many reads against the same table after a write.
   */
  warnedReads: Set<string>;
  /**
   * Count of write args down-converted by {@link sanitizeForIpc} this job.
   * Surfaced once per job in {@link flushPendingWrites} for observability.
   */
  sanitizedArgs: number;
  /**
   * Read-your-writes overlay for equipped outfits, keyed `chatId:characterId`.
   * Each buffered outfit write records the slots it will leave behind, and
   * `chats.getEquippedOutfitForCharacter` answers from here before the
   * snapshot — otherwise two outfit changes in one job compute from the same
   * stale baseline and the parent's replay keeps only the last (bug 179).
   */
  equippedOutfits: Map<string, EquippedSlots>;
  /**
   * Read-your-writes overlay for carried Inventory objects. A buffered
   * `chats.setEquippedInventory` records the ids it leaves for one
   * (chat, character), keyed `chatId:characterId`; a buffered
   * `chats.removeEquippedInventoryId` records an id dropped from a character
   * in one chat. Each carries a sequence number so a removal only strikes
   * sets written before it. `chats.findById` / `chats.getEquippedInventory`
   * answer through it, so two gestures in one job (a custom tool's two
   * `inventory` effects) see each other.
   */
  equippedInventory: Map<string, { seq: number; ids: string[] | null }>;
  inventoryRemovals: Array<{ seq: number; chatId: string; characterId: string; itemId: string }>;
  inventorySeq: number;
  /**
   * Read-your-writes overlay for the objects written whole
   * ({@link WHOLE_OBJECT_FIELDS}), keyed `repoKey:rowId`: persistent state on
   * chats, projects and groups (#967) and a character's fact sheet (#1045).
   * Each buffered `update` that carries the field records the object it leaves
   * behind and `findById` answers with it — otherwise two custom tools (or two
   * `state` calls) in one job both start from the snapshot and the parent's
   * replay keeps only the last. General state is a document, which the
   * document overlay answers.
   */
  bufferedWholeObjects: Map<string, Record<string, unknown>>;
  /**
   * Read-your-writes overlay for database-backed documents, keyed
   * `mountPointId` + lower-cased path. A buffered
   * `docMountFileLinks.linkDocumentContent` records the content it writes and
   * a buffered `deleteWithGC` the link it removes (with the sequence number
   * it was removed at, so a write after the delete brings the path back), and
   * the document reads answer through them: the folder read
   * `docMountDocuments.findManyByMountPointsInFolder` (the Inventory pool,
   * after a pick-up or a create) and the single-path reads
   * `docMountDocuments.findByMountPointAndPath` /
   * `docMountFileLinks.findByMountPointAndPath` (a second edit of one document
   * in a turn, and `pathTaken` choosing a free name for a second create). The
   * reads that list a whole store ({@link WHOLE_STORE_READS}) follow the
   * deletes (#1106), and a moved file's replacement (#1108), only.
   */
  documents: Map<string, BufferedDocument>;
  removedDocLinkIds: Map<string, number>;
  documentSeq: number;
  /**
   * Where each link the job moved is going (its {@link documentKey}, and the
   * path as it was given), by link id, with the sequence number it was moved at.
   * The move itself stays invisible to the job's reads: the old path still shows
   * the file and the new one is free. It answers {@link movedFileBoundFor} (#1101) and
   * {@link filledFolder} (#1110), and tells {@link linkLeftPathAt} that a
   * document written at the old path since is one of its own (#1108).
   */
  movedDocLinks: Map<string, { to: string; mountPointId: string; relativePath: string; seq: number }>;
  /**
   * The parent each store folder the job made or moved will have, by folder
   * id. Answers {@link filledFolder} only; no read is patched from it.
   */
  folderParents: Map<string, string>;
  /** The path each store folder the job moved will have, by folder id. Answers {@link movesOf} only. */
  movedFolders: Map<string, string>;
  /**
   * The store folders the job deleted. `docMountFolders.findByMountPointAndPath`
   * calls them gone, so a later write or move to the path makes the folder
   * again instead of filing under the row the delete removes (#1110).
   */
  removedFolderIds: Set<string>;
  /**
   * Read-your-writes overlay for memory rows, keyed by memory id. A later step
   * of a job must see the job's own buffered inserts, links, footnotes, counts,
   * tier moves and deletes (bug 209). Admission no longer writes from here —
   * it runs in the parent over host-RPC (`admitMemory`), as do the
   * near-duplicate fold, consolidation's writes and an episode's fragment
   * links — but housekeeping and `retireMemories` still do.
   */
  memories: Map<string, MemoryOverlayEntry>;
  /**
   * Ids buffered `removeRelatedMemoryIdsEverywhere` calls scrub from every
   * row. Applied to every memories row a later read returns, whether or not
   * the job touched that row otherwise (bug 234).
   */
  memoryRelatedScrubs: Set<string>;
  /**
   * Read-your-writes overlay for Document Mode's open-document rows (#417),
   * in the order the job buffered them. `chatDocuments.findOpenForChat`,
   * `findActiveForChat` and `findByChatId` replay these over the chat's
   * snapshot rows, so `doc_focus` sees a document `doc_open_document`
   * opened earlier in the same turn. `findByFilePath` and `findUnderFolder`,
   * which the sweep after a move asks, do too (#1115).
   */
  chatDocumentOps: ChatDocumentOp[];
  /**
   * Read-your-writes overlay for queued jobs (#647): the rows of the job's
   * buffered `backgroundJobs.create` calls, in order, each with the id the
   * parent will insert it under. `backgroundJobs.findAbsorbers` adds the ones
   * that match its query, so a deduped enqueue sees a job this job already
   * enqueued and does not queue a second.
   */
  createdJobs: Array<Record<string, unknown>>;
  /**
   * How many times this job attempt has admitted each candidate (by content
   * key). With the job id it makes admission's idempotency key: a retry of
   * the job is a new scope, so its counts restart and its candidates map to
   * the keys the failed attempt already admitted.
   */
  admissionOccurrences: Map<string, number>;
  /**
   * What the handler hands back to the parent beside its writes (see
   * {@link setJobResult}). Structured-clone safe; undefined for most jobs.
   */
  result?: unknown;
}

/** One memory row's buffered changes this job (see {@link JobScope.memories}). */
interface MemoryOverlayEntry {
  /** The whole row, when this job buffered its `create`. */
  created?: Record<string, unknown>;
  /** Absolute field patches, folded in order (last write wins, as on replay). */
  patch: Record<string, unknown>;
  /** Observations counted by buffered `incrementReinforcement` calls. */
  reinforcementDelta: number;
  lastReinforcedAt?: string;
  /**
   * Members buffered `removeConsolidatedMembers` calls took out of the row's
   * `consolidatedFrom` since its last absolute `consolidatedFrom` patch — a
   * delta applied to whatever list the row reads with.
   */
  consolidatedFromRemoved?: Set<string>;
  /**
   * Ids buffered `addRelatedMemoryIds` / `removeRelatedMemoryIds` calls add to
   * or take out of the row's `relatedMemoryIds` since its last absolute
   * `relatedMemoryIds` patch — deltas applied to whatever list the row reads
   * with (bug 231).
   */
  relatedAdded?: string[];
  relatedRemoved?: Set<string>;
  /**
   * Details buffered `appendReinforcementFootnotes` calls append, in order,
   * since the row's last absolute `content` patch (bug 231).
   */
  footnotes?: string[];
  deleted: boolean;
}

// Process-wide (#643): a process may evaluate this module more than once, and a
// scope entered through one copy must be visible to every other copy.
const jobScopeStore = processSingleton('jobs.child.repositoriesProxy.jobScope', () => new AsyncLocalStorage<JobScope>());

/** Hands the parent one write that travels at once (`travelsAtOnce`). */
export type SendAtOnce = (write: ChildWritePayload) => void;

export async function runWithJobScope<T>(
  jobId: string,
  fn: () => Promise<T>,
  jobType?: BackgroundJobType,
  sendAtOnce?: SendAtOnce,
): Promise<T> {
  const scope: JobScope = {
    jobId,
    jobType,
    writes: [],
    sendAtOnce,
    recentlyWrittenKeys: new Set(),
    warnedReads: new Set(),
    sanitizedArgs: 0,
    equippedOutfits: new Map(),
    equippedInventory: new Map(),
    inventoryRemovals: [],
    inventorySeq: 0,
    bufferedWholeObjects: new Map(),
    documents: new Map(),
    removedDocLinkIds: new Map(),
    documentSeq: 0,
    movedDocLinks: new Map(),
    folderParents: new Map(),
    movedFolders: new Map(),
    removedFolderIds: new Set(),
    memories: new Map(),
    memoryRelatedScrubs: new Set(),
    chatDocumentOps: [],
    createdJobs: [],
    admissionOccurrences: new Map(),
  };
  // Nest a fresh per-job folder-ensure memo. It lives in its own
  // dependency-free module so lib/mount-index/folder-paths can read it via
  // getJobFolderEnsureCache without importing this heavy proxy (and the
  // repositories barrel it pulls in). See job-folder-cache.ts.
  try {
    return await jobScopeStore.run(scope, () => runWithJobFolderCache(
      () => runWithStoresMadeInJob(fn),
      (mountPointId, folderId, folderPath) => filledFolder(scope, mountPointId, folderId, folderPath),
      movesOf(scope),
    ));
  } catch (error) {
    scope.sealed = 'failed';
    throw error;
  }
}

/**
 * The idempotency key for one admission in the running job attempt:
 * `jobId:contentKey:n`, where `n` counts earlier admissions of the same
 * content in this attempt. Null outside a job scope.
 */
export function nextAdmissionKey(contentKey: string): string | null {
  const scope = jobScopeStore.getStore();
  if (!scope) return null;
  const n = scope.admissionOccurrences.get(contentKey) ?? 0;
  scope.admissionOccurrences.set(contentKey, n + 1);
  return `${scope.jobId}:${contentKey}:${n}`;
}

/**
 * Hand the parent a result for the running job, delivered with its writes in
 * the `job-result` message and read by the dispatcher's commit hooks once the
 * batch has landed. A no-op outside a job scope. The value must be
 * structured-clone safe; the last call wins.
 */
export function setJobResult(value: unknown): void {
  const scope = jobScopeStore.getStore();
  if (scope) scope.result = value;
}

/** The running job's result (see {@link setJobResult}). */
export function takeJobResult(): unknown {
  return jobScopeStore.getStore()?.result;
}

/**
 * Take the job's buffered writes, and seal the buffer: a write made later would
 * be in no batch, so {@link appendWrite} reports it.
 */
export function flushPendingWrites(): ChildWritePayload[] {
  const scope = jobScopeStore.getStore();
  if (!scope) return [];
  scope.sealed = 'flushed';
  const writes = scope.writes.slice();
  if (scope.sanitizedArgs > 0) {
    log.debug('Down-converted Float32Array write args for IPC transport', {
      jobId: scope.jobId,
      writeCount: writes.length,
      sanitizedArgs: scope.sanitizedArgs,
    });
  }
  scope.writes.length = 0;
  return writes;
}

/**
 * Convert IPC-hostile values in a buffered write's args into structured-clone-
 * and JSON-safe equivalents before they cross the child→parent boundary.
 *
 * Embeddings are produced as `Float32Array` (see `applyEmbeddingProfile`). The
 * job-runner child ships buffered writes to the parent over the fork IPC
 * channel; if that channel's effective serialization is not `'advanced'`
 * (V8 structured-clone), a `Float32Array` arrives at the parent as a plain
 * object and fails the repository embedding schemas. Every embedding schema
 * also accepts a plain `number[]` and transforms it back into a `Float32Array`
 * on validation, so down-converting here is lossless and independent of the
 * channel's serialization mode.
 *
 * Only `Float32Array` is rewritten. `Buffer`/other typed-array views are left
 * intact (reinterpreting their bytes as numbers would corrupt them), and class
 * instances / Maps / etc. are left for the IPC layer to handle. Objects and
 * arrays are rebuilt only when they actually contain a `Float32Array`, so the
 * common no-embedding write incurs no copy and the caller's in-memory args are
 * never mutated.
 */
function sanitizeForIpc(value: unknown, depth = 0): unknown {
  if (value instanceof Float32Array) {
    return Array.from(value);
  }
  if (value === null || typeof value !== 'object' || depth > 8) {
    return value;
  }
  // Buffers and other typed-array views (Uint8Array, etc.) are left as-is.
  if (ArrayBuffer.isView(value)) {
    return value;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => {
      const s = sanitizeForIpc(v, depth + 1);
      if (s !== v) changed = true;
      return s;
    });
    return changed ? out : value;
  }
  // Only descend into plain objects; leave class instances / Maps untouched.
  const proto = Object.getPrototypeOf(value);
  if (proto === Object.prototype || proto === null) {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const s = sanitizeForIpc(v, depth + 1);
      if (s !== v) changed = true;
      out[k] = s;
    }
    return changed ? out : value;
  }
  return value;
}

/**
 * Put a write in the running job's buffer. False when the buffer is sealed, so
 * that the write was dropped. After a flush that is a fault of the handler,
 * which did not wait for its own work: it is logged as an error, and thrown in
 * a test. After a failed handler it is no fault, as none of its writes are kept.
 */
export function appendWrite(method: string, args: unknown[]): boolean {
  const scope = jobScopeStore.getStore();
  if (!scope) {
    throw new Error(`Cannot append write "${method}" outside of a job scope`);
  }
  if (scope.sealed === 'failed') {
    log.debug('Dropped a late write of a job that failed', { jobId: scope.jobId, jobType: scope.jobType, method });
    return false;
  }
  if (scope.sealed) {
    log.error('A job made a write after its writes were handed over; the write is lost', {
      jobId: scope.jobId, jobType: scope.jobType, method,
    });
    if (process.env.NODE_ENV === 'test') {
      throw new Error(`"${method}" was written after the writes of job ${scope.jobId} were flushed: the handler must wait for it`);
    }
    return false;
  }
  const safeArgs = args.map((a) => {
    const sanitized = sanitizeForIpc(a);
    if (sanitized !== a) scope.sanitizedArgs++;
    return sanitized;
  });
  const oneChange = currentChange();
  const toolCall = currentToolCall();
  scope.writes.push({ method, args: safeArgs, ...(oneChange && { oneChange }), ...(toolCall && { toolCall }) });
  scope.recentlyWrittenKeys.add(method);
  return true;
}

/**
 * Send a write that travels at once. The seal does not hold it back: a record
 * nobody waited for is still kept when it is made after the job is done.
 */
function sendWriteAtOnce(method: string, args: unknown[]): void {
  const scope = jobScopeStore.getStore();
  if (!scope?.sendAtOnce) {
    throw new Error(`Cannot send write "${method}": ${scope ? 'the job scope was given no way to' : 'it was made outside of a job scope'}`);
  }
  log.debug('Sending a write at once, outside the batch', { jobId: scope.jobId, jobType: scope.jobType, method });
  scope.sendAtOnce({ method, args: args.map((a) => sanitizeForIpc(a)) });
}

// ============================================================================
// Equipped-outfit read-your-writes overlay (bug 179)
// ============================================================================

function equippedOutfitKey(chatId: unknown, characterId: unknown): string | null {
  return typeof chatId === 'string' && typeof characterId === 'string'
    ? `${chatId}:${characterId}`
    : null;
}

/**
 * Record the slots a buffered `wardrobeWear.commitEquippedOutfit` leaves
 * behind, so later reads in the same job see them. The chokepoint is the only
 * slot writer (the equip-chokepoint fence enforces it), so it is the only
 * write this overlay needs to follow.
 */
function recordBufferedOutfitWrite(scope: JobScope, fqn: string, args: unknown[]): void {
  if (fqn !== 'wardrobeWear.commitEquippedOutfit') return;
  const input = args[0] as { chatId?: unknown; characterId?: unknown; nextSlots?: unknown } | undefined;
  const key = equippedOutfitKey(input?.chatId, input?.characterId);
  const slots = input?.nextSlots;
  if (!key || !slots || typeof slots !== 'object') return;
  scope.equippedOutfits.set(key, cloneEquippedSlots(slots as EquippedSlots));
  log.debug('Recorded buffered outfit write for in-job reads', { jobId: scope.jobId, key });
}

/** The job's own buffered slots for a character, or undefined to read the snapshot. */
function bufferedOutfitFor(scope: JobScope | undefined, args: unknown[]): EquippedSlots | undefined {
  if (!scope || scope.equippedOutfits.size === 0) return undefined;
  const key = equippedOutfitKey(args[0], args[1]);
  const slots = key ? scope.equippedOutfits.get(key) : undefined;
  return slots ? cloneEquippedSlots(slots) : undefined;
}

// ============================================================================
// Database-backed document read-your-writes overlay
// ============================================================================

/** What a buffered `linkDocumentContent` wrote, as a document read needs it. */
interface BufferedDocument {
  /** Order among the job's document writes, link deletes and link moves. */
  seq: number;
  /**
   * The `seq` of the last write here that was not an edit of the text it read
   * (a new document, or a whole-file replacement), 0 when there was none. Where
   * the file at the path has been moved away, the parent makes a new document
   * of such a write and refuses an edit (`applyDocumentWrite`).
   */
  wholeSeq: number;
  mountPointId: string;
  relativePath: string;
  fileName: string;
  folderId: string | null;
  fileType: DocMountDocumentWithLink['fileType'];
  content: string;
  contentSha256: string;
  plainTextLength: number;
  writtenAt: string;
  /**
   * What the job's writes here close whatever the path and the text say: the
   * flags a writer handed over as `false` (`flagsToClose`, for the copy of a
   * closed file under a name that is not Markdown), and what later text says
   * while the file is closed that way ({@link policyOfTextClosedBefore}). The
   * parent makes the entry so; a read in the same job has only this to go by.
   */
  closedAs: DocumentPolicy;
}

/**
 * What new text says of a file that was closed in a way its path does not ask
 * for (`before`), as the links repository reads it (`textHasFrontmatter`): for
 * frontmatter, whatever the name, so that a save leaves it closed until the line
 * is taken out. Open when nothing closed it before.
 */
function policyOfTextClosedBefore(relativePath: string, content: string, before: DocumentPolicy | null): DocumentPolicy {
  if (before === null || detectNativeText(relativePath) === null || !isClosedBeyondPath(relativePath, before)) {
    return DEFAULT_DOCUMENT_POLICY;
  }
  return policyFor(relativePath, 'markdown', content);
}

/** A document's place, its path folded as the store compares it: `Café.md` and `CAFÉ.md` are two documents. */
function documentKey(mountPointId: string, relativePath: string): string {
  return `${mountPointId}\u0000${foldStorePath(relativePath)}`;
}

/** Record a buffered document write or link delete (see {@link JobScope.documents}). */
function recordBufferedDocumentWrite(scope: JobScope, fqn: string, args: unknown[]): void {
  if (fqn === 'docMountFileLinks.linkDocumentContent') {
    const input = args[0] as (Partial<BufferedDocument> & { lastModified?: unknown; mergeBase?: unknown }) | undefined;
    if (!input || typeof input.mountPointId !== 'string' || typeof input.relativePath !== 'string'
      || typeof input.content !== 'string') return;
    const key = documentKey(input.mountPointId, input.relativePath);
    const seq = ++scope.documentSeq;
    // Only `false` counts, as in the repository: a writer never opens a flag.
    const flags = input as { allowEmbed?: unknown; allowCharacterRead?: unknown; allowCharacterWrite?: unknown };
    const closedByWriter: DocumentPolicy = {
      embed: flags.allowEmbed !== false, characterRead: flags.allowCharacterRead !== false, characterWrite: flags.allowCharacterWrite !== false,
    };
    const closedAs = strictestPolicy(
      closedByWriter, policyOfTextClosedBefore(input.relativePath, input.content, scope.documents.get(key)?.closedAs ?? null));
    scope.documents.set(key, {
      mountPointId: input.mountPointId,
      relativePath: input.relativePath,
      fileName: input.fileName ?? input.relativePath.slice(input.relativePath.lastIndexOf('/') + 1),
      folderId: input.folderId ?? null,
      fileType: (input.fileType ?? 'txt') as BufferedDocument['fileType'],
      content: input.content,
      contentSha256: input.contentSha256 ?? '',
      plainTextLength: input.plainTextLength ?? input.content.length,
      // The writer's own timestamp, so the mtime a later read reports is the
      // one the writer handed back (and the parent will store): a create-only
      // blank's mtime checked by the write that fills it.
      writtenAt: typeof input.lastModified === 'string' ? input.lastModified : new Date().toISOString(),
      seq,
      wholeSeq: typeof input.mergeBase === 'string' ? scope.documents.get(key)?.wholeSeq ?? 0 : seq,
      closedAs,
    });
    log.debug('Recorded buffered document write for in-job reads', {
      jobId: scope.jobId, relativePath: input.relativePath,
      closedToRead: !closedAs.characterRead, closedToWrite: !closedAs.characterWrite, closedToEmbed: !closedAs.embed,
    });
  } else if (fqn === 'docMountFileLinks.deleteWithGC' && typeof args[0] === 'string') {
    scope.removedDocLinkIds.set(args[0], ++scope.documentSeq);
    scope.movedDocLinks.delete(args[0]);
    for (const key of scope.documents.keys()) {
      if (bufferedLinkId(key) === args[0]) scope.documents.delete(key);
    }
  } else if (fqn === 'docMountFileLinks.moveLink' && typeof args[0] === 'string') {
    const dest = args[1] as { mountPointId?: unknown; relativePath?: unknown } | undefined;
    if (typeof dest?.mountPointId !== 'string' || typeof dest.relativePath !== 'string') return;
    const { mountPointId, relativePath } = dest;
    scope.movedDocLinks.set(args[0], {
      to: documentKey(mountPointId, relativePath), mountPointId, relativePath, seq: ++scope.documentSeq,
    });
  }
}

/**
 * When a stored link stopped being the file at its path as far as the job's
 * reads go, as a document sequence number, or undefined while it still is: the
 * job deleted it, or moved it to another path and has since written a new
 * document in its place. Such a document answers with its stand-in link, never
 * with the moved file's: a delete or move of it naming the older link took the
 * file the character had just filed away, and left the new one (#1108). Once
 * the new document is deleted too, the path is empty. A move alone changes
 * nothing, so the character may still move or delete the file by its old path.
 */
function linkLeftPathAt(scope: JobScope, linkId: string, mountPointId: string, relativePath: string): number | undefined {
  const removed = scope.removedDocLinkIds.get(linkId);
  if (removed !== undefined) return removed;
  const moved = scope.movedDocLinks.get(linkId);
  if (!moved) return undefined;
  const key = documentKey(mountPointId, relativePath);
  if (moved.to === key) return undefined;
  const replaced = (scope.documents.get(key)?.wholeSeq ?? 0) > moved.seq
    || scope.removedDocLinkIds.has(bufferedLinkId(key));
  if (!replaced) return undefined;
  log.debug('The job moved this file away and wrote another at its path', { jobId: scope.jobId, linkId, relativePath });
  return moved.seq;
}

/**
 * Whether the running job has moved a file to this path. The move lands only
 * when the job commits, and until then every read calls the path free, so a
 * writer that must never replace a file asks here too (`doc_copy_file`,
 * #1101; `doc_open_document` with `create`, #1111). `doc_open_document` also
 * asks before it calls a file it cannot find missing. `doc_move_file` asks
 * about every file but the one it is moving (`exceptLinkId`), which may be
 * sent to the same place again (#1114). False outside a job scope.
 */
export function movedFileBoundFor(mountPointId: string, relativePath: string, exceptLinkId?: string): boolean {
  const scope = jobScopeStore.getStore();
  if (!scope) return false;
  const key = documentKey(mountPointId, relativePath);
  const bound = Array.from(scope.movedDocLinks).some(([linkId, { to }]) => to === key && linkId !== exceptLinkId);
  if (bound) log.debug('This job has moved a file to the path', { jobId: scope.jobId, mountPointId, relativePath });
  return bound;
}

/**
 * Record a buffered store-folder create, move or delete (see
 * {@link JobScope.folderParents} and {@link JobScope.removedFolderIds}). A
 * deleted folder also leaves the ensure memo, or `ensureFolderPath` would go on
 * handing out its id.
 */
function recordBufferedFolderWrite(scope: JobScope, method: string, args: unknown[], result: unknown): void {
  if (method === 'delete' && typeof args[0] === 'string') {
    const folderId = args[0];
    scope.removedFolderIds.add(folderId);
    scope.folderParents.delete(folderId);
    scope.movedFolders.delete(folderId);
    const ensured = getJobFolderEnsureCache();
    for (const [key, memo] of ensured ?? []) {
      if (memo.id === folderId) ensured?.delete(key);
    }
    log.debug('Recorded buffered folder delete for in-job reads', { jobId: scope.jobId, folderId });
    return;
  }
  if (method !== 'create' && method !== 'update') return;
  const id = method === 'create' ? (result as { id?: unknown } | undefined)?.id : args[0];
  const data = (method === 'create' ? args[0] : args[1]) as { parentId?: unknown; path?: unknown } | undefined;
  if (method === 'update' && typeof id === 'string' && typeof data?.path === 'string') {
    scope.movedFolders.set(id, data.path);
    log.debug('Recorded buffered folder move', { jobId: scope.jobId, folderId: id, path: data.path });
  }
  if (typeof id !== 'string' || data?.parentId === undefined) return;
  if (typeof data.parentId === 'string') scope.folderParents.set(id, data.parentId);
  else scope.folderParents.delete(id);
}

/** The job's answer to `jobFilledFolder` (`job-folder-cache.ts`, #1110), from what it has buffered. */
function filledFolder(scope: JobScope, mountPointId: string, folderId: string, folderPath: string): boolean {
  const inside = documentKey(mountPointId, `${folderPath}/`);
  const filled = Array.from(scope.movedDocLinks.values()).some(({ to }) => to.startsWith(inside))
    || Array.from(scope.folderParents.values()).includes(folderId);
  if (filled) log.debug('This job has put something in the folder', { jobId: scope.jobId, mountPointId, folderPath });
  return filled;
}

/**
 * The job's answers to `jobMoves` (`job-folder-cache.ts`), from what it has
 * buffered. The reads are not patched with them: a character may still move or
 * delete a file by its old path ({@link linkLeftPathAt}).
 */
function movesOf(scope: JobScope): JobMoves {
  return {
    away: (id, mountPointId, atPath) => {
      const file = scope.movedDocLinks.get(id);
      if (file) return file.to !== documentKey(mountPointId, atPath);
      const folder = scope.movedFolders.get(id);
      return folder !== undefined && foldStorePath(folder) !== foldStorePath(atPath);
    },
    fileTo: movedFileBoundFor,
    foldersTo: (atPath) => Array.from(scope.movedFolders)
      .filter(([, to]) => foldStorePath(to) === foldStorePath(atPath))
      .map(([id]) => id),
  };
}

/**
 * The ids of the document-store links the running job has deleted, whose
 * deletes the parent applies only when the job commits. For work the job sends
 * to the parent meanwhile, which reads the live rows and still finds those
 * links there (`saveImageToAlbumInParent`, #1100; `writeDocToolBlob`). Empty
 * outside a job scope.
 */
export function pendingLinkDeletes(): string[] {
  const scope = jobScopeStore.getStore();
  return scope ? Array.from(scope.removedDocLinkIds.keys()) : [];
}

/**
 * The document-store links the running job has moved, and where each is going.
 * The moves land with the deletes of {@link pendingLinkDeletes}, and work sent to
 * the parent meanwhile still finds those links at their old paths. Compare the
 * paths by the store's rule (`sameStorePath`). Empty outside a job scope.
 */
export function pendingLinkMoves(): Array<{ linkId: string; mountPointId: string; relativePath: string }> {
  const scope = jobScopeStore.getStore();
  return Array.from(scope?.movedDocLinks ?? [], ([linkId, { mountPointId, relativePath }]) => (
    { linkId, mountPointId, relativePath }
  ));
}

function hasDocumentOverlay(scope: JobScope | undefined): scope is JobScope {
  return !!scope && (scope.documents.size > 0 || scope.removedDocLinkIds.size > 0);
}

/**
 * Patch a `findManyByMountPointsInFolder` answer with the job's own writes:
 * deleted links dropped, rewritten documents carrying their new content, and
 * documents created this job added when they fall in the folder asked for
 * (the same prefix, depth and extension rules as the query).
 */
function applyDocumentOverlay(scope: JobScope, args: unknown[], rows: unknown): unknown {
  if (!Array.isArray(rows)) return rows;
  const [mountPointIds, folder, extension = '.md', options] = args as [string[], string, string?, { recursive?: boolean }?];
  if (!Array.isArray(mountPointIds) || typeof folder !== 'string') return rows;
  const prefix = foldStorePath(`${folder}/`);
  const wantedExtension = foldStorePath(String(extension));
  const recursive = options?.recursive === true;
  const byKey = new Map<string, DocMountDocumentWithLink>();
  const removedAt = new Map<string, number>();
  for (const row of rows as DocMountDocumentWithLink[]) {
    const key = documentKey(row.mountPointId, row.relativePath);
    const removedSeq = linkLeftPathAt(scope, row.linkId, row.mountPointId, row.relativePath);
    if (removedSeq !== undefined) {
      removedAt.set(key, removedSeq);
      continue;
    }
    byKey.set(key, row);
  }
  let added = 0;
  for (const [key, doc] of scope.documents) {
    if (!mountPointIds.includes(doc.mountPointId)) continue;
    // Written before the link at this path was deleted: gone with it.
    if (doc.seq < (removedAt.get(key) ?? 0)) continue;
    const folded = foldStorePath(doc.relativePath);
    if (!folded.startsWith(prefix)) continue;
    const rest = folded.slice(prefix.length);
    if (rest.length === 0 || (!recursive && rest.includes('/')) || !rest.endsWith(wantedExtension)) continue;
    const existing = byKey.get(key);
    const content = {
      content: doc.content,
      contentSha256: doc.contentSha256,
      plainTextLength: doc.plainTextLength,
      updatedAt: doc.writtenAt,
      lastModified: doc.writtenAt,
    };
    if (existing) {
      byKey.set(key, { ...existing, ...content });
    } else {
      added++;
      byKey.set(key, {
        id: `buffered-doc:${key}`,
        fileId: `buffered-file:${key}`,
        createdAt: doc.writtenAt,
        linkId: bufferedLinkId(key),
        mountPointId: doc.mountPointId,
        relativePath: doc.relativePath,
        fileName: doc.fileName,
        folderId: doc.folderId,
        fileType: doc.fileType,
        linkGroupId: null,
        ...content,
      });
    }
  }
  if (added > 0) log.debug('Folder read sees documents written this job', { jobId: scope.jobId, folder, added });
  return Array.from(byKey.values());
}

/** The document reads answered through {@link overlaySinglePathRead}. */
const SINGLE_PATH_DOCUMENT_READS: ReadonlySet<string> = new Set([
  'docMountDocuments.findByMountPointAndPath',
  'docMountFileLinks.findByMountPointAndPath',
]);

/**
 * `docMountBlobs.findByMountPointAndPath` with the job's own writes: null once
 * the job has deleted the upload at the path, moved it away and replaced it
 * ({@link linkLeftPathAt}), or written a document over it. Otherwise a document
 * read fell back to the deleted upload's text, and a new document there went out
 * as a replacement of it: when somebody else had deleted the upload first, the
 * parent refused the write as one of a file that was gone.
 */
function overlayBlobAtPath(scope: JobScope, args: unknown[], row: unknown): unknown {
  const [mountPointId, relativePath] = args;
  const linkId = (row as { linkId?: unknown } | null)?.linkId;
  if (typeof mountPointId !== 'string' || typeof relativePath !== 'string' || typeof linkId !== 'string') return row;
  if (linkLeftPathAt(scope, linkId, mountPointId, relativePath) === undefined
    && !scope.documents.has(documentKey(mountPointId, relativePath))) return row;
  log.debug('Blob read sees a path this job emptied or wrote a document to', { jobId: scope.jobId, relativePath });
  return null;
}

/**
 * Patch a single-path read (`docMountDocuments.findByMountPointAndPath` or
 * `docMountFileLinks.findByMountPointAndPath`) with the job's own writes, by
 * the same rules as the folder read: a link the job deleted answers null
 * unless the job wrote the path again afterwards, and so does one it moved away
 * and replaced ({@link linkLeftPathAt}); a document the job wrote
 * carries its new content and mtime; one the job created answers with a
 * stand-in row. Without it a second edit of one document in a turn read the
 * pre-turn text and wrote over the first edit, and `pathTaken` called a path
 * the job had just created free.
 */
function overlaySinglePathRead(scope: JobScope, fqn: string, args: unknown[], row: unknown): unknown {
  const [mountPointId, relativePath] = args as [unknown, unknown];
  if (typeof mountPointId !== 'string' || typeof relativePath !== 'string') return row;
  const key = documentKey(mountPointId, relativePath);
  const doc = scope.documents.get(key);
  const real = (row && typeof row === 'object' ? row : null) as (Record<string, unknown> & { id?: string; linkId?: string }) | null;
  const realLinkId = real ? (fqn === 'docMountFileLinks.findByMountPointAndPath' ? real.id : real.linkId) : undefined;
  const removedSeq = typeof realLinkId === 'string'
    ? linkLeftPathAt(scope, realLinkId, mountPointId, relativePath)
    : undefined;
  const liveReal = removedSeq === undefined ? real : null;
  if (!doc || (removedSeq !== undefined && doc.seq < removedSeq)) {
    if (real && !liveReal) {
      log.debug('Single-path document read sees a path this job emptied', { jobId: scope.jobId, fqn, relativePath });
    }
    return liveReal;
  }
  const content = {
    content: doc.content,
    contentSha256: doc.contentSha256,
    plainTextLength: doc.plainTextLength,
    updatedAt: doc.writtenAt,
    lastModified: doc.writtenAt,
  };
  log.debug('Single-path document read sees a document written this job', {
    jobId: scope.jobId, fqn, relativePath, existed: !!liveReal,
  });
  if (fqn === 'docMountDocuments.findByMountPointAndPath') {
    if (liveReal) return { ...liveReal, ...content };
    const standIn: DocMountDocumentWithLink = {
      id: `buffered-doc:${key}`,
      fileId: `buffered-file:${key}`,
      createdAt: doc.writtenAt,
      linkId: bufferedLinkId(key),
      mountPointId: doc.mountPointId,
      relativePath: doc.relativePath,
      fileName: doc.fileName,
      folderId: doc.folderId,
      fileType: doc.fileType,
      linkGroupId: null,
      ...content,
    };
    return standIn;
  }
  // docMountFileLinks: the link row with its content fields. The policy flags
  // follow the new text through the one door that derives them, and stay closed
  // where the job's writer closed them, or the entry before the job was closed
  // beyond its path and the text still asks for it: the parent will make the
  // entry so, and a gate in this job must not find it open meanwhile.
  const realFlags: DocumentPolicy | null = liveReal ? {
    embed: liveReal.allowEmbed !== false, characterRead: liveReal.allowCharacterRead !== false, characterWrite: liveReal.allowCharacterWrite !== false,
  } : null;
  const policy = strictestPolicy(
    strictestPolicy(policyFor(doc.relativePath, doc.fileType, doc.content), doc.closedAs),
    policyOfTextClosedBefore(doc.relativePath, doc.content, realFlags),
  );
  const linkFields = {
    sha256: doc.contentSha256,
    fileSizeBytes: Buffer.byteLength(doc.content, 'utf-8'),
    fileType: doc.fileType,
    plainTextLength: doc.plainTextLength,
    lastModified: doc.writtenAt,
    updatedAt: doc.writtenAt,
    allowEmbed: policy.embed,
    allowCharacterRead: policy.characterRead,
    allowCharacterWrite: policy.characterWrite,
  };
  if (liveReal) return { ...liveReal, ...linkFields };
  const standIn: DocMountFileLinkWithContent = {
    id: bufferedLinkId(key),
    fileId: `buffered-file:${key}`,
    linkGroupId: null,
    mountPointId: doc.mountPointId,
    relativePath: doc.relativePath,
    fileName: doc.fileName,
    folderId: doc.folderId,
    originalFileName: null,
    originalMimeType: null,
    description: '',
    descriptionUpdatedAt: null,
    conversionStatus: 'converted',
    conversionError: null,
    extractedText: null,
    extractedTextSha256: null,
    extractionStatus: 'none',
    extractionError: null,
    chunkCount: 0,
    createdAt: doc.writtenAt,
    source: 'database',
    ...linkFields,
  };
  return standIn;
}

/**
 * The reads that list a whole store, answered through
 * {@link overlayWholeStoreRead}: which field of a row is its link id, and the
 * single-path read that answers for a deleted path (null: the row just drops
 * out, because the job never buffers a blob write).
 */
const WHOLE_STORE_READS: Readonly<Record<string, { linkIdField: 'id' | 'linkId'; singlePathRead: string | null }>> = {
  'docMountFileLinks.findByMountPointId': { linkIdField: 'id', singlePathRead: 'docMountFileLinks.findByMountPointAndPath' },
  // The same joined rows, asked of the file repository (`self_inventory`, `project_info`).
  'docMountFiles.findByMountPointId': { linkIdField: 'id', singlePathRead: 'docMountFileLinks.findByMountPointAndPath' },
  'docMountDocuments.findByMountPointId': { linkIdField: 'linkId', singlePathRead: 'docMountDocuments.findByMountPointAndPath' },
  'docMountBlobs.listByMountPoint': { linkIdField: 'linkId', singlePathRead: null },
};

/**
 * Drop the links the job deleted from a listing of a whole store (#1106), so
 * `list_images`, `doc_list_files`, `doc_list_blobs`, `doc_grep`,
 * `self_inventory` and `project_info` do not name or count a file the
 * character has just deleted. A document deleted and then written
 * again at the same path stays, as the single-path read has it, and one
 * written where the job had moved a file away is listed in that file's stead
 * ({@link linkLeftPathAt}). Nothing else
 * is patched: a document the job created is not added, and one it rewrote
 * keeps its snapshot fields.
 */
function overlayWholeStoreRead(scope: JobScope, fqn: string, rows: unknown): unknown {
  if (!Array.isArray(rows)) return rows;
  const { linkIdField, singlePathRead } = WHOLE_STORE_READS[fqn];
  let dropped = 0;
  const kept: unknown[] = [];
  for (const row of rows as Array<Record<string, unknown>>) {
    if (linkLeftPathAt(scope, row[linkIdField] as string, row.mountPointId as string, row.relativePath as string) === undefined) {
      kept.push(row);
      continue;
    }
    const rewritten = singlePathRead
      ? overlaySinglePathRead(scope, singlePathRead, [row.mountPointId, row.relativePath], row)
      : null;
    if (rewritten) kept.push(rewritten);
    else dropped++;
  }
  if (dropped > 0) log.debug('Store listing leaves out links this job deleted or replaced', { jobId: scope.jobId, fqn, dropped });
  return kept;
}

// ============================================================================
// Equipped-inventory read-your-writes overlay
// ============================================================================

/** Record a buffered carried-set write (see {@link JobScope.equippedInventory}). */
function recordBufferedInventoryWrite(scope: JobScope, fqn: string, args: unknown[]): void {
  if (fqn === 'chats.setEquippedInventory') {
    const key = equippedOutfitKey(args[0], args[1]);
    if (!key) return;
    const ids = Array.isArray(args[2]) ? Array.from(new Set(args[2] as string[])).sort() : null;
    scope.equippedInventory.set(key, { seq: ++scope.inventorySeq, ids });
    log.debug('Recorded buffered equipped-inventory write for in-job reads', { jobId: scope.jobId, key });
  } else if (fqn === 'chats.removeEquippedInventoryId') {
    const [chatId, characterId, itemId] = args;
    if (typeof chatId !== 'string' || typeof characterId !== 'string' || typeof itemId !== 'string') return;
    scope.inventoryRemovals.push({ seq: ++scope.inventorySeq, chatId, characterId, itemId });
    log.debug('Recorded buffered equipped-inventory removal for in-job reads', { jobId: scope.jobId, chatId, characterId });
  }
}

function hasInventoryOverlay(scope: JobScope | undefined): scope is JobScope {
  return !!scope && (scope.equippedInventory.size > 0 || scope.inventoryRemovals.length > 0);
}

/** One chat's carried map with the job's own buffered writes applied. */
function overlayEquippedInventory(scope: JobScope, chatId: string, raw: unknown): Record<string, string[]> {
  const state = normalizeEquippedInventory(raw);
  const seqOf = new Map<string, number>();
  for (const [key, entry] of scope.equippedInventory) {
    const [keyChat, characterId] = key.split(':');
    if (keyChat !== chatId || !characterId) continue;
    seqOf.set(characterId, entry.seq);
    if (entry.ids === null) delete state[characterId];
    else state[characterId] = [...entry.ids];
  }
  for (const removal of scope.inventoryRemovals) {
    if (removal.chatId !== chatId) continue;
    if ((seqOf.get(removal.characterId) ?? 0) > removal.seq) continue;
    const ids = state[removal.characterId];
    if (ids) state[removal.characterId] = ids.filter((id) => id !== removal.itemId);
  }
  return state;
}

/** Patch a chats read's answer with the overlay. */
function applyInventoryOverlay(scope: JobScope, method: string, args: unknown[], result: unknown): unknown {
  if (method === 'getEquippedInventory' && typeof args[0] === 'string') {
    return overlayEquippedInventory(scope, args[0], result);
  }
  if (method === 'findById' && result && typeof result === 'object' && typeof (result as { id?: unknown }).id === 'string') {
    const row = result as { id: string; equippedInventory?: unknown };
    return { ...row, equippedInventory: overlayEquippedInventory(scope, row.id, row.equippedInventory) };
  }
  return result;
}

// ============================================================================
// Whole-object read-your-writes overlay: persistent state (#967) and the
// character fact sheet (#1045)
// ============================================================================

/** Repository → the field of its rows that is an object every `update` replaces whole. */
const WHOLE_OBJECT_FIELDS: ReadonlyMap<string, 'state' | 'metadata'> = new Map([
  ['chats', 'state'],
  ['projects', 'state'],
  ['groups', 'state'],
  ['characters', 'metadata'],
] as const);

/**
 * Record the object a buffered `update` leaves in the row's whole-object field
 * (see {@link JobScope.bufferedWholeObjects}). Cloned here and again on the way
 * out: the callers change nested values in place, and the buffered write must
 * keep what it was given.
 */
function recordBufferedWholeObjectWrite(scope: JobScope, repoKey: string, method: string, args: unknown[]): void {
  const field = WHOLE_OBJECT_FIELDS.get(repoKey);
  if (method !== 'update' || !field) return;
  const [id, patch] = args;
  if (typeof id !== 'string' || !patch || typeof patch !== 'object') return;
  const written = (patch as Record<string, unknown>)[field];
  if (!written || typeof written !== 'object' || Array.isArray(written)) return;
  const key = `${repoKey}:${id}`;
  scope.bufferedWholeObjects.set(key, structuredClone(written) as Record<string, unknown>);
  log.debug('Recorded buffered whole-object write for in-job reads', { jobId: scope.jobId, key, field });
}

/** Whether a read of `repoKey.method` answers through the whole-object overlay. */
function hasWholeObjectOverlay(scope: JobScope | undefined, repoKey: string, method: string): scope is JobScope {
  return !!scope && method === 'findById' && WHOLE_OBJECT_FIELDS.has(repoKey) && scope.bufferedWholeObjects.size > 0;
}

/** Patch a row with the state or fact sheet this job already wrote to it. */
function applyWholeObjectOverlay(scope: JobScope, repoKey: string, result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const field = WHOLE_OBJECT_FIELDS.get(repoKey);
  const row = result as { id?: unknown };
  const written = typeof row.id === 'string' ? scope.bufferedWholeObjects.get(`${repoKey}:${row.id}`) : undefined;
  return field && written ? { ...row, [field]: structuredClone(written) } : result;
}

// ============================================================================
// Memory read-your-writes overlay (bug 209)
// ============================================================================

function memoryOverlayEntry(scope: JobScope, id: string): MemoryOverlayEntry {
  let entry = scope.memories.get(id);
  if (!entry) {
    entry = { patch: {}, reinforcementDelta: 0, deleted: false };
    scope.memories.set(id, entry);
  }
  return entry;
}

function asId(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Record what a buffered memory write will leave behind, so later reads in the
 * same job see it. Covers every memories write consolidation, housekeeping,
 * the fold passes and the delete chokepoint issue; the parent's replay is
 * unchanged.
 */
function recordBufferedMemoryWrite(
  scope: JobScope,
  methodName: string,
  args: unknown[],
  result: unknown,
): void {
  switch (methodName) {
    case 'create': {
      const row = result as Record<string, unknown> | undefined;
      const id = asId(row?.id);
      if (!id || !row) return;
      const entry = memoryOverlayEntry(scope, id);
      entry.created = {
        tier: 'hot',
        consolidatedFrom: [],
        relatedMemoryIds: [],
        reinforcementCount: 1,
        ...row,
      };
      entry.deleted = false;
      break;
    }
    case 'update':
    case 'updateForCharacter': {
      const id = asId(methodName === 'update' ? args[0] : args[1]);
      const patch = methodName === 'update' ? args[1] : args[2];
      if (!id || !patch || typeof patch !== 'object') return;
      const entry = memoryOverlayEntry(scope, id);
      Object.assign(entry.patch, patch);
      // An absolute list replaces any deltas buffered before it.
      if ('consolidatedFrom' in patch) entry.consolidatedFromRemoved = undefined;
      if ('relatedMemoryIds' in patch) {
        entry.relatedAdded = undefined;
        entry.relatedRemoved = undefined;
      }
      if ('content' in patch) entry.footnotes = undefined;
      break;
    }
    case 'addRelatedMemoryIds':
    case 'removeRelatedMemoryIds': {
      const id = asId(args[1]);
      const ids = Array.isArray(args[2]) ? args[2].filter((m): m is string => typeof m === 'string') : [];
      if (!id || ids.length === 0) return;
      const entry = memoryOverlayEntry(scope, id);
      const added = entry.relatedAdded ?? [];
      const removed = entry.relatedRemoved ?? new Set<string>();
      if (methodName === 'addRelatedMemoryIds') {
        for (const m of ids) {
          removed.delete(m);
          if (m !== id && !added.includes(m)) added.push(m);
        }
      } else {
        for (const m of ids) {
          removed.add(m);
          const at = added.indexOf(m);
          if (at !== -1) added.splice(at, 1);
        }
      }
      entry.relatedAdded = added;
      entry.relatedRemoved = removed;
      break;
    }
    case 'removeRelatedMemoryIdsEverywhere': {
      const ids = Array.isArray(args[0]) ? args[0].filter((m): m is string => typeof m === 'string') : [];
      for (const m of ids) scope.memoryRelatedScrubs.add(m);
      break;
    }
    case 'appendReinforcementFootnotes': {
      const id = asId(args[1]);
      const details = Array.isArray(args[2]) ? args[2].filter((d): d is string => typeof d === 'string') : [];
      if (!id || details.length === 0) return;
      const entry = memoryOverlayEntry(scope, id);
      entry.footnotes = [...(entry.footnotes ?? []), ...details];
      break;
    }
    case 'removeConsolidatedMembers': {
      const id = asId(args[1]);
      const members = Array.isArray(args[2]) ? args[2].filter((m): m is string => typeof m === 'string') : [];
      if (!id || members.length === 0) return;
      const entry = memoryOverlayEntry(scope, id);
      const removed = entry.consolidatedFromRemoved ?? new Set<string>();
      for (const m of members) removed.add(m);
      entry.consolidatedFromRemoved = removed;
      break;
    }
    case 'incrementReinforcement': {
      const id = asId(args[1]);
      if (!id) return;
      const entry = memoryOverlayEntry(scope, id);
      const by = typeof args[3] === 'number' ? args[3] : 1;
      entry.reinforcementDelta += by;
      const at = asId(args[2]);
      if (at && (!entry.lastReinforcedAt || at > entry.lastReinforcedAt)) entry.lastReinforcedAt = at;
      break;
    }
    case 'updateTierBulk': {
      const ids = Array.isArray(args[1]) ? args[1] : [];
      const extra = args[3] && typeof args[3] === 'object' ? args[3] : {};
      for (const raw of ids) {
        const id = asId(raw);
        if (!id) continue;
        const supersededById = (extra as { supersededById?: unknown }).supersededById;
        const supersession = supersededById === undefined
          ? {}
          : { supersededAt: supersededById ? new Date().toISOString() : null };
        Object.assign(memoryOverlayEntry(scope, id).patch, { tier: args[2] }, extra, supersession);
      }
      break;
    }
    case 'bulkDeleteUnsafe': {
      const ids = Array.isArray(args[1]) ? args[1] : [];
      for (const raw of ids) {
        const id = asId(raw);
        if (id) memoryOverlayEntry(scope, id).deleted = true;
      }
      break;
    }
    default:
      return;
  }
  log.debug('Recorded buffered memory write for in-job reads', { jobId: scope.jobId, method: methodName });
}

/** A row as this job will leave it, or null when the job deleted it. */
function readIdList(value: unknown): unknown[] | null {
  let list: unknown = value;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { list = []; }
  }
  if (list === null || list === undefined) return [];
  return Array.isArray(list) ? list : null;
}

/** Apply the job's buffered link scrubs to a row read this job (bug 234). */
function scrubRelatedLinks(scope: JobScope, row: Record<string, unknown>): Record<string, unknown> {
  const scrubbed = scope.memoryRelatedScrubs;
  if (scrubbed.size === 0) return row;
  const list = readIdList(row.relatedMemoryIds);
  if (!list || !list.some((m) => scrubbed.has(m as string))) return row;
  return { ...row, relatedMemoryIds: list.filter((m) => !scrubbed.has(m as string)) };
}

function overlayMemoryRow(
  base: Record<string, unknown>,
  entry: MemoryOverlayEntry | undefined,
  scope: JobScope,
): Record<string, unknown> | null {
  if (!entry) return scrubRelatedLinks(scope, base);
  if (entry.deleted) return null;
  const row: Record<string, unknown> = { ...base, ...entry.patch };
  if (entry.relatedAdded?.length || entry.relatedRemoved?.size) {
    const removed = entry.relatedRemoved ?? new Set<string>();
    const list = (readIdList(row.relatedMemoryIds) ?? []).filter((m) => !removed.has(m as string));
    for (const m of entry.relatedAdded ?? []) if (!list.includes(m)) list.push(m);
    row.relatedMemoryIds = list;
  }
  if (entry.footnotes?.length && typeof row.content === 'string') {
    row.content = appendCappedFootnotes(row.content, entry.footnotes).content;
  }
  if (entry.consolidatedFromRemoved && entry.consolidatedFromRemoved.size > 0) {
    const removed = entry.consolidatedFromRemoved;
    let list: unknown = row.consolidatedFrom;
    if (typeof list === 'string') {
      try { list = JSON.parse(list); } catch { list = []; }
    }
    if (Array.isArray(list)) row.consolidatedFrom = list.filter((m) => !removed.has(m as string));
  }
  if (entry.reinforcementDelta > 0) {
    const baseCount = typeof base.reinforcementCount === 'number' ? base.reinforcementCount : 1;
    const reinforcementCount = baseCount + entry.reinforcementDelta;
    const importance = typeof row.importance === 'number' ? row.importance : 0.5;
    row.reinforcementCount = reinforcementCount;
    row.reinforcedImportance = calculateReinforcedImportance(importance, reinforcementCount);
    const prior = typeof base.lastReinforcedAt === 'string' ? base.lastReinforcedAt : null;
    if (entry.lastReinforcedAt && (!prior || entry.lastReinforcedAt > prior)) {
      row.lastReinforcedAt = entry.lastReinforcedAt;
    }
  }
  return scrubRelatedLinks(scope, row);
}

/**
 * Memories reads that answer from the overlay. The id-addressed reads also
 * return rows this job created; the source-message read (the fold episode
 * pass's fragment lookup) returns this job's matching creates too. Other
 * reads have their returned rows patched, never extended.
 */
const MEMORY_OVERLAY_READS = new Set([
  'findById',
  'findByIdForCharacter',
  'findByIds',
  'findByCharacterAndSourceMessageIds',
]);

function looksLikeRow(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) && typeof (value as { id?: unknown }).id === 'string';
}

/** Rows this job created that a read should add, given its arguments. */
function createdRowsFor(scope: JobScope, methodName: string, args: unknown[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const [id, entry] of scope.memories) {
    const created = entry.created;
    if (!created) continue;
    let wanted = false;
    switch (methodName) {
      case 'findById':
        wanted = args[0] === id;
        break;
      case 'findByIdForCharacter':
        wanted = args[1] === id && created.characterId === args[0];
        break;
      case 'findByIds':
        wanted = Array.isArray(args[0]) && args[0].includes(id);
        break;
      case 'findByCharacterAndSourceMessageIds': {
        const sources = Array.isArray(args[1]) ? args[1] : [];
        const patchedSource = 'sourceMessageId' in entry.patch ? entry.patch.sourceMessageId : created.sourceMessageId;
        wanted = created.characterId === args[0] && typeof patchedSource === 'string' && sources.includes(patchedSource);
        break;
      }
      default:
        wanted = false;
    }
    if (wanted) out.push(created);
  }
  return out;
}

/** Apply the job's memory overlay to a memories read's result. */
function applyMemoryOverlay(scope: JobScope, methodName: string, args: unknown[], result: unknown): unknown {
  const adds = MEMORY_OVERLAY_READS.has(methodName);
  if (Array.isArray(result)) {
    const seen = new Set<string>();
    const out: unknown[] = [];
    for (const item of result) {
      if (!looksLikeRow(item)) {
        out.push(item);
        continue;
      }
      seen.add(item.id as string);
      const entry = scope.memories.get(item.id as string);
      const row = overlayMemoryRow(entry?.created ?? item, entry, scope);
      if (row) out.push(row);
    }
    if (adds) {
      for (const created of createdRowsFor(scope, methodName, args)) {
        if (seen.has(created.id as string)) continue;
        const row = overlayMemoryRow(created, scope.memories.get(created.id as string), scope);
        if (row) out.push(row);
      }
    }
    return out;
  }
  if (looksLikeRow(result)) {
    const entry = scope.memories.get(result.id as string);
    return overlayMemoryRow(entry?.created ?? result, entry, scope);
  }
  if ((result === null || result === undefined) && adds) {
    const [created] = createdRowsFor(scope, methodName, args);
    if (created) return overlayMemoryRow(created, scope.memories.get(created.id as string), scope);
  }
  return result;
}

// ============================================================================
// Document Mode open-document read-your-writes overlay (#417)
// ============================================================================

/** What a buffered `openDocument` asked for, as its replay needs it. */
interface ChatDocumentOpenData {
  filePath: string;
  scope: string;
  mountPoint: string | null;
  displayTitle: string | null;
}

/** One buffered `chatDocuments` write (see {@link JobScope.chatDocumentOps}). */
type ChatDocumentOp =
  | {
      kind: 'open';
      chatId: string;
      data: ChatDocumentOpenData;
      /**
       * The id the overlay gives the row when no row matches: the parent mints
       * its own on replay, so this one never reaches the database.
       */
      rowId: string;
      at: string;
      /** The buffered write, so the open can be withdrawn (see {@link withdrawBufferedOpen}). */
      write: ChildWritePayload;
    }
  | { kind: 'create'; row: ChatDocument }
  | { kind: 'close'; chatId: string; id: string; at: string }
  | { kind: 'closeEarliest'; chatId: string; at: string }
  | { kind: 'update'; id: string; patch: Partial<ChatDocument> }
  | { kind: 'place'; id: string; from: ChatDocumentAddress; patch: Partial<ChatDocument> }
  | {
      /** The row's file is being moved; only this job's reads are told ({@link pathSeenByJob}). */
      kind: 'follow';
      id: string;
      patch: Partial<ChatDocument>;
      from: { mountPointId: string; filePath: string };
      /** The {@link JobScope.documentSeq} it was recorded at. */
      seq: number;
    }
  | { kind: 'delete'; id: string }
  | { kind: 'deleteChat'; chatId: string }
  | { kind: 'renamePath'; oldPath: string; newPath: string };

type OpenChatDocumentOp = Extract<ChatDocumentOp, { kind: 'open' }>;

/** The reads that answer through the overlay, each in full. */
const CHAT_DOCUMENT_OVERLAY_READS = new Set(['findOpenForChat', 'findActiveForChat', 'findByChatId']);

/** The fields of a minted row a buffered `update` may carry into its open. */
const AMENDABLE_OPEN_FIELDS = ['filePath', 'scope', 'mountPoint', 'displayTitle'] as const;

/** `openDocument`'s rule for "this document already has a row in the chat". */
function sameOpenDocument(
  row: { filePath: string; scope: string; mountPoint?: string | null },
  data: ChatDocumentOpenData,
): boolean {
  return row.filePath === data.filePath
    && row.scope === data.scope
    && (row.mountPoint || null) === (data.mountPoint || null);
}

function byCreatedAt(a: Pick<ChatDocument, 'createdAt'>, b: Pick<ChatDocument, 'createdAt'>): number {
  return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
}

/** The buffered open that minted `rowId`, when the overlay made that row up. */
function mintingOpen(scope: JobScope, rowId: unknown): OpenChatDocumentOp | null {
  if (typeof rowId !== 'string') return null;
  for (const op of scope.chatDocumentOps) {
    if (op.kind === 'open' && op.rowId === rowId) return op;
  }
  return null;
}

/**
 * The buffered opens behind a row the overlay minted: the one that minted it
 * and every later open of the same document in the same chat (each of which
 * reactivated it). A move of its file takes the row along: from there on its
 * opens are the ones at the new path, and an open of the old path is another
 * row's. In the parent the first of these creates the row under an id of its
 * own and the rest find it.
 */
function opensBehind(scope: JobScope, minted: OpenChatDocumentOp): OpenChatDocumentOp[] {
  const opens: OpenChatDocumentOp[] = [];
  let { filePath, scope: rowScope, mountPoint } = minted.data;
  for (const op of scope.chatDocumentOps.slice(scope.chatDocumentOps.indexOf(minted))) {
    if (op.kind === 'follow' && op.id === minted.rowId) {
      filePath = op.patch.filePath ?? filePath;
      rowScope = op.patch.scope ?? rowScope;
      mountPoint = op.patch.mountPoint ?? mountPoint;
    } else if (op.kind === 'open' && op.chatId === minted.chatId
      && sameOpenDocument({ filePath, scope: rowScope, mountPoint }, op.data)) {
      opens.push(op);
    }
  }
  return opens;
}

function dropBufferedWrite(scope: JobScope, write: ChildWritePayload | undefined): void {
  if (!write) return;
  const at = scope.writes.indexOf(write);
  if (at !== -1) scope.writes.splice(at, 1);
}

/**
 * Withdraw the buffered opens behind a row this job minted. A close (or a
 * delete) by the minted id cannot reach the parent's row, whose id the parent
 * makes up when it replays the open, so the open and its close cancel instead:
 * the document never gets a row, and nothing is left open in a chat the
 * handler has already returned to normal mode.
 */
function withdrawBufferedOpen(scope: JobScope, minted: OpenChatDocumentOp, reason: string): void {
  const withdrawn = opensBehind(scope, minted);
  for (const op of withdrawn) {
    dropBufferedWrite(scope, op.write);
    scope.chatDocumentOps.splice(scope.chatDocumentOps.indexOf(op), 1);
  }
  log.debug('Withdrew a document opened and closed in the same job', {
    jobId: scope.jobId,
    chatId: minted.chatId,
    filePath: minted.data.filePath,
    opens: withdrawn.length,
    reason,
  });
}

/**
 * Record a buffered `chatDocuments` write so later reads in the job see it.
 * `write` is the payload just appended for it. A write that addresses a row
 * this job minted by its made-up id is settled here instead of being sent on.
 */
function recordBufferedChatDocumentWrite(
  scope: JobScope,
  methodName: string,
  args: unknown[],
  write: ChildWritePayload | undefined,
): void {
  const at = new Date().toISOString();
  switch (methodName) {
    case 'openDocument': {
      const [chatId, raw] = args as [unknown, Partial<ChatDocumentOpenData> | undefined];
      if (typeof chatId !== 'string' || !raw || typeof raw.filePath !== 'string' || typeof raw.scope !== 'string' || !write) return;
      scope.chatDocumentOps.push({
        kind: 'open',
        chatId,
        data: {
          filePath: raw.filePath,
          scope: raw.scope,
          mountPoint: raw.mountPoint ?? null,
          displayTitle: raw.displayTitle ?? null,
        },
        rowId: crypto.randomUUID(),
        at,
        write,
      });
      break;
    }
    case 'create': {
      // `syntheticWriteResult` put the id the parent will use into args[1].
      const data = args[0] as Partial<ChatDocument> | undefined;
      const id = (args[1] as { id?: unknown } | undefined)?.id;
      if (!data || typeof data.chatId !== 'string' || typeof id !== 'string') return;
      scope.chatDocumentOps.push({
        kind: 'create',
        row: {
          scope: 'project',
          isActive: true,
          ...data,
          id,
          chatId: data.chatId,
          filePath: data.filePath ?? '',
          createdAt: at,
          updatedAt: at,
        },
      });
      break;
    }
    case 'closeDocumentById': {
      const [chatId, id] = args;
      if (typeof chatId !== 'string' || typeof id !== 'string') return;
      const minted = mintingOpen(scope, id);
      if (minted) {
        if (minted.chatId === chatId) withdrawBufferedOpen(scope, minted, 'closed');
        dropBufferedWrite(scope, write);
        return;
      }
      scope.chatDocumentOps.push({ kind: 'close', chatId, id, at });
      break;
    }
    case 'closeDocument': {
      const [chatId] = args;
      if (typeof chatId !== 'string') return;
      // Replayed as written: the parent closes its earliest open row, which is
      // the one the overlay closes (a row the job opened is the newest there too).
      scope.chatDocumentOps.push({ kind: 'closeEarliest', chatId, at });
      break;
    }
    case 'givePlace':
    case 'update': {
      const [id, from, patch] = (methodName === 'givePlace' ? args : [args[0], undefined, args[1]]) as
        [unknown, ChatDocumentAddress | undefined, Partial<ChatDocument> | undefined];
      if (typeof id !== 'string' || !patch || typeof patch !== 'object') return;
      const minted = mintingOpen(scope, id);
      if (minted) {
        if (patch.isActive === false) {
          withdrawBufferedOpen(scope, minted, 'deactivated');
        } else {
          // Carry the change into the opens the parent will replay.
          const amend: Partial<ChatDocumentOpenData> = {};
          for (const field of AMENDABLE_OPEN_FIELDS) {
            if (field in patch) (amend as Record<string, unknown>)[field] = patch[field] ?? null;
          }
          for (const op of opensBehind(scope, minted)) {
            op.data = { ...op.data, ...amend };
            op.write.args[1] = { ...(op.write.args[1] as Record<string, unknown>), ...amend };
          }
        }
        dropBufferedWrite(scope, write);
        return;
      }
      scope.chatDocumentOps.push(from ? { kind: 'place', id, from, patch: { ...patch } } : { kind: 'update', id, patch: { ...patch } });
      break;
    }
    case 'followMove': {
      dropBufferedWrite(scope, write);
      const [id, patch, from] = args as [unknown, Partial<ChatDocument> | undefined, { mountPointId: string; filePath: string } | undefined];
      if (typeof id !== 'string' || !patch || !from) return;
      scope.chatDocumentOps.push({ kind: 'follow', id, patch: { ...patch }, from, seq: scope.documentSeq });
      break;
    }
    case 'delete': {
      const [id] = args;
      if (typeof id !== 'string') return;
      const minted = mintingOpen(scope, id);
      if (minted) {
        withdrawBufferedOpen(scope, minted, 'deleted');
        dropBufferedWrite(scope, write);
        return;
      }
      scope.chatDocumentOps.push({ kind: 'delete', id });
      break;
    }
    case 'deleteByChatId': {
      const [chatId] = args;
      if (typeof chatId === 'string') scope.chatDocumentOps.push({ kind: 'deleteChat', chatId });
      break;
    }
    case 'renameFilePath': {
      const [oldPath, newPath] = args;
      if (typeof oldPath === 'string' && typeof newPath === 'string') {
        scope.chatDocumentOps.push({ kind: 'renamePath', oldPath, newPath });
      }
      break;
    }
    default:
      return;
  }
  log.debug('Recorded buffered chat-document write for in-job reads', { jobId: scope.jobId, method: methodName });
}

/** Whether a read of `chatId`'s rows has anything of this job's to show. */
function chatDocumentOverlayTouches(scope: JobScope | undefined, chatId: unknown): scope is JobScope {
  if (!scope || scope.chatDocumentOps.length === 0 || typeof chatId !== 'string') return false;
  return scope.chatDocumentOps.some((op) => {
    switch (op.kind) {
      case 'create': return op.row.chatId === chatId;
      case 'update':
      case 'place':
      case 'follow':
      case 'delete':
      case 'renamePath': return true;
      default: return op.chatId === chatId;
    }
  });
}

/** One chat's rows as the job will leave them: the snapshot with its buffered writes replayed. */
function replayChatDocuments(scope: JobScope, chatId: string, snapshot: ChatDocument[]): ChatDocument[] {
  const rows = snapshot.map((row) => ({ ...row }));
  for (const op of scope.chatDocumentOps) {
    switch (op.kind) {
      case 'open': {
        if (op.chatId !== chatId) break;
        const existing = rows.find((row) => sameOpenDocument(row, op.data));
        if (existing) {
          existing.isActive = true;
          existing.displayTitle = op.data.displayTitle ?? existing.displayTitle;
          existing.updatedAt = op.at;
        } else {
          rows.push({
            id: op.rowId,
            chatId,
            filePath: op.data.filePath,
            scope: op.data.scope as ChatDocument['scope'],
            mountPoint: op.data.mountPoint,
            displayTitle: op.data.displayTitle,
            isActive: true,
            createdAt: op.at,
            updatedAt: op.at,
          });
        }
        break;
      }
      case 'create':
        if (op.row.chatId === chatId && !rows.some((row) => row.id === op.row.id)) rows.push({ ...op.row });
        break;
      case 'close': {
        if (op.chatId !== chatId) break;
        const row = rows.find((r) => r.id === op.id);
        if (row) {
          row.isActive = false;
          row.updatedAt = op.at;
        }
        break;
      }
      case 'closeEarliest': {
        if (op.chatId !== chatId) break;
        const earliest = rows.filter((row) => row.isActive).sort(byCreatedAt)[0];
        if (earliest) {
          earliest.isActive = false;
          earliest.updatedAt = op.at;
        }
        break;
      }
      case 'update':
      case 'follow': {
        const row = rows.find((r) => r.id === op.id);
        if (row) Object.assign(row, op.patch);
        break;
      }
      // As `givePlace` decides it: an open row that is there stays, and a closed one goes.
      case 'place': {
        const row = rows.find((r) => r.id === op.id);
        if (!row || !isRowStillAt(row, op.from)) break;
        const placed = { ...row, ...op.patch };
        const there = rows.find((r) => r.id !== op.id
          && sameOpenDocument(r, { ...placed, mountPoint: placed.mountPoint ?? null, displayTitle: null }));
        if (there) rows.splice(rows.indexOf(there.isActive ? row : there), 1);
        if (!there?.isActive) Object.assign(row, op.patch);
        break;
      }
      case 'delete': {
        const at = rows.findIndex((row) => row.id === op.id);
        if (at !== -1) rows.splice(at, 1);
        break;
      }
      case 'deleteChat':
        if (op.chatId === chatId) rows.length = 0;
        break;
      case 'renamePath':
        for (const row of rows) if (row.filePath === op.oldPath) row.filePath = op.newPath;
        break;
    }
  }
  return rows;
}

/**
 * Answer a chat-documents read through the overlay. Every rule replays over
 * the chat's whole snapshot (closed rows included), since an open reactivates
 * a closed row rather than adding one.
 */
async function overlaidChatDocumentsRead(
  real: { findByChatId(chatId: string): Promise<ChatDocument[]> },
  scope: JobScope,
  method: string,
  chatId: string,
): Promise<ChatDocument[] | ChatDocument | null> {
  const rows = replayChatDocuments(scope, chatId, await real.findByChatId(chatId));
  if (method === 'findByChatId') return rows;
  const open = rows.filter((row) => row.isActive).sort(byCreatedAt);
  log.debug('Chat-document read sees the documents this job opened and closed', {
    jobId: scope.jobId,
    chatId,
    method,
    open: open.length,
  });
  return method === 'findOpenForChat' ? open : open[0] ?? null;
}

/** The lookups by path the sweep after a move makes, over every chat's rows. */
const CHAT_DOCUMENT_PATH_READS = new Set(['findByFilePath', 'findUnderFolder']);

/**
 * Where the running job still finds the file of a row it re-pointed: at the
 * path it moved the file from, which goes on showing it until the job commits
 * ({@link linkLeftPathAt}), so a second move is asked for there. Once the job has written
 * another document at that path, only the row's own path is left.
 */
function pathSeenByJob(scope: JobScope, row: ChatDocument): string {
  let follow: Extract<ChatDocumentOp, { kind: 'follow' }> | null = null;
  for (const op of scope.chatDocumentOps) {
    if (op.kind === 'follow' && op.id === row.id) follow = op;
  }
  if (!follow) return row.filePath;
  const { mountPointId, filePath } = follow.from;
  const replacedAt = scope.documents.get(documentKey(mountPointId, filePath))?.wholeSeq ?? 0;
  return replacedAt > follow.seq ? row.filePath : filePath;
}

/**
 * Answer a lookup by path with the job's own writes: a document it opened is
 * found, and one it moved is found by the path the job still sees its file at.
 */
async function overlaidChatDocumentsByPath(
  real: { findAll(): Promise<ChatDocument[]> },
  scope: JobScope,
  method: string,
  wanted: string,
): Promise<ChatDocument[]> {
  const byChat = new Map<string, ChatDocument[]>();
  for (const op of scope.chatDocumentOps) {
    if (op.kind === 'open') byChat.set(op.chatId, []);
    else if (op.kind === 'create') byChat.set(op.row.chatId, []);
  }
  for (const row of await real.findAll()) {
    const rows = byChat.get(row.chatId);
    if (rows) rows.push(row);
    else byChat.set(row.chatId, [row]);
  }
  const rows = Array.from(byChat)
    .flatMap(([chatId, snapshot]) => replayChatDocuments(scope, chatId, snapshot))
    .map((row) => ({ ...row, filePath: pathSeenByJob(scope, row) }));
  const found = method === 'findByFilePath' ? rowsAtPath(rows, wanted) : rowsUnderFolder(rows, wanted);
  log.debug('Chat-document path lookup sees this job\'s own writes', { jobId: scope.jobId, method, found: found.length });
  return found;
}

// ============================================================================
// Queued-job read-your-writes overlay (#647)
// ============================================================================

/** Record a buffered `backgroundJobs.create` row for `findAbsorbers`. */
function recordBufferedJobCreate(scope: JobScope, result: unknown): void {
  if (!result || typeof result !== 'object' || typeof (result as { id?: unknown }).id !== 'string') return;
  const row = { ...(result as Record<string, unknown>) };
  scope.createdJobs.push(row);
  log.debug('Recorded buffered job create for in-job absorber reads', {
    jobId: scope.jobId,
    createdJobId: row.id,
    type: row.type,
    status: row.status,
  });
}

/**
 * Add the job's buffered creates that match a `findAbsorbers` query to its
 * answer, after the stored rows (they are newer: the query sorts oldest
 * first). The args are the method's: type, statuses, optional payload scope.
 */
function applyCreatedJobsOverlay(scope: JobScope, args: unknown[], result: unknown): unknown {
  if (!Array.isArray(result)) return result;
  const [type, statuses, payloadScope] = args as [
    BackgroundJobType,
    readonly BackgroundJobStatus[],
    { payloadField?: 'chatId' | 'entityId' | 'characterId'; payloadValue?: string; payloadValues?: readonly string[] } | undefined,
  ];
  const field = payloadScope?.payloadField;
  const values = payloadScope?.payloadValue !== undefined ? [payloadScope.payloadValue] : payloadScope?.payloadValues;
  const added = scope.createdJobs.filter((row) => {
    if (row.type !== type || !statuses.includes(row.status as BackgroundJobStatus)) return false;
    if (field && values) {
      const payload = row.payload as Record<string, unknown> | null | undefined;
      return values.includes(payload?.[field] as string);
    }
    return true;
  });
  if (added.length === 0) return result;
  log.debug('Absorber read sees jobs this job enqueued', {
    jobId: scope.jobId,
    type,
    statuses,
    stored: result.length,
    added: added.length,
  });
  return [...result, ...added.map((row) => ({ ...row }))];
}

// ============================================================================
// Method classification
// ============================================================================

// Read/write prefixes and METHOD_OVERRIDES live in
// lib/repositories/method-classification.ts, shared with the parent's dry scope.

/**
 * Methods that must NOT run through the child proxy — neither as a read (the
 * child's DB is readonly) nor as a buffered write — because a buffered write
 * cannot satisfy a caller that consumes the method's *generated* row ids within
 * the same job.
 *
 * Unlike {@link FORBIDDEN_METHODS} (which fall through to the generic
 * "not classified" hint), these throw a tailored message so a future maintainer
 * doesn't "fix" the throw with a naive `METHOD_OVERRIDES = 'write'` entry — that
 * would actively corrupt state rather than fail loudly.
 *
 * `linkFilesystemFile` find-or-creates a file row + link row and returns their
 * ids, which the indexer (`scanner.processMountFile`) immediately reads to insert
 * chunk rows. A buffered write returns `undefined` (so `.id` throws) and, even
 * with a synthetic id, the parent's real `linkFilesystemFile` mints its own link
 * id, so the buffered chunks would dangle and the link's `chunkCount` would lie.
 * No child path calls it: a file a job writes, copies or moves on disk is
 * indexed by the parent at once, over the `changeFolderStoreIndex` host-RPC
 * (`lib/mount-index/folder-store-index.ts`), and `processMountFile` refuses to
 * run in the child. The throw here is the backstop. Do not catch it and carry
 * on: an index write buffered just before it is still replayed, over whatever
 * the store's watcher has recorded by then (#1121).
 */
const CHILD_UNSUPPORTED_METHODS: Record<string, string> = {
  'docMountFileLinks.linkFilesystemFile':
    'it find-or-creates a file+link row and returns ids that its callers ' +
    '(scanner.processMountFile, reindexSingleFile) consume to insert chunk rows; ' +
    'a buffered write cannot supply the parent-generated id, so chunks would ' +
    'dangle. Have the parent index the file (changeFolderStoreIndex) — see ' +
    'docs/developer/BACKGROUND_JOBS_CHILD.md.',
};

/**
 * Repository methods that should never be exposed inside the child — they
 * spawn LLM calls, manage processor state, or are transactional helpers
 * that must run on the parent.
 */
const FORBIDDEN_METHODS: Set<string> = new Set([
  'backgroundJobs.claimNextJob',
  'backgroundJobs.findNextScheduledAt',
  'backgroundJobs.markCompleted',
  'backgroundJobs.markFailed',
  'backgroundJobs.resetAllProcessingJobs',
  'backgroundJobs.resetStuckJobs',
  'backgroundJobs.returnToQueue',
  'backgroundJobs.setPriorityForIds',
]);

/**
 * Sub-table resolvers for repositories that own more than one table.
 *
 * The read-your-writes detector below compares a read against the buffered
 * writes, and its grouping key decides what counts as "the same data". The
 * repository object is the wrong granularity for a repo spanning several
 * tables: `connections` owns both `connection_profiles` and `api_keys`, so
 * every `AUTONOMOUS_ROOM_TURN` produced a warning pairing a buffered write to
 * `connection_profiles` with a later `connections.findApiKeyById` (a `SELECT` from
 * `api_keys`) — two tables that cannot stale each other. One line per turn,
 * forever, for a condition that does not exist.
 *
 * A resolver maps a method name to the table it touches, so reads and writes
 * are only compared when they land on the same one. Add an entry when a new
 * repository fronts multiple tables; repos absent from this map are treated
 * as a single group (the previous behaviour).
 */
const TABLE_GROUP_RESOLVERS: Record<string, (methodName: string) => string> = {
  // Every api_keys method carries "ApiKey" in its name (getApiKeys,
  // findApiKeyById, createApiKey, updateApiKey, deleteApiKey,
  // recordApiKeyUsage); everything else on this repo
  // operates on connection_profiles.
  connections: (methodName) => (/ApiKey/.test(methodName) ? 'api_keys' : 'connection_profiles'),
};

/**
 * Buffered writes an overlay answers for a read (#647), keyed by the read.
 * The read sees those writes through the overlay, so pairing them with it
 * would be a false alarm; any other buffered write on its table still warns.
 */
const OVERLAY_ANSWERED_WRITES: Readonly<Record<string, ReadonlySet<string>>> = {
  // The queued-job overlay adds the job's own buffered creates to the answer.
  'backgroundJobs.findAbsorbers': new Set(['backgroundJobs.create']),
  // The document overlay answers these from the job's own document writes.
  'docMountDocuments.findByMountPointAndPath': new Set(['docMountFileLinks.linkDocumentContent', 'docMountFileLinks.deleteWithGC']),
  'docMountFileLinks.findByMountPointAndPath': new Set(['docMountFileLinks.linkDocumentContent', 'docMountFileLinks.deleteWithGC']),
  'docMountBlobs.findByMountPointAndPath': new Set(['docMountFileLinks.linkDocumentContent', 'docMountFileLinks.deleteWithGC']),
  'docMountDocuments.findManyByMountPointsInFolder': new Set(['docMountFileLinks.linkDocumentContent', 'docMountFileLinks.deleteWithGC']),
  // A listing of a whole store follows the deletes only: a document the job
  // created is still missing from it, so a document write still warns.
  'docMountFileLinks.findByMountPointId': new Set(['docMountFileLinks.deleteWithGC']),
  'docMountDocuments.findByMountPointId': new Set(['docMountFileLinks.deleteWithGC']),
  'docMountBlobs.listByMountPoint': new Set(['docMountFileLinks.deleteWithGC']),
  // A folder the job deleted answers as gone.
  'docMountFolders.findByMountPointAndPath': new Set(['docMountFolders.delete']),
};

/**
 * Whether the read-your-writes warning should leave `writtenKey` out when
 * matching the read `readKey` against the job's buffered writes.
 */
function readIgnoresBufferedWrite(readKey: string, writtenKey: string): boolean {
  return OVERLAY_ANSWERED_WRITES[readKey]?.has(writtenKey) ?? false;
}

/**
 * Grouping key for the read-your-writes heuristic: the table a call touches,
 * as best we can tell from its name. Falls back to the repository key so an
 * unmapped repo behaves exactly as it did before table groups existed.
 */
function tableGroup(repoKey: string, methodName: string): string {
  const resolver = TABLE_GROUP_RESOLVERS[repoKey];
  return resolver ? `${repoKey}.${resolver(methodName)}` : repoKey;
}

/** Same, for an already-buffered `<repoKey>.<methodName>` write key. */
function tableGroupForWriteKey(writeKey: string): string {
  const dot = writeKey.indexOf('.');
  if (dot === -1) return writeKey;
  return tableGroup(writeKey.slice(0, dot), writeKey.slice(dot + 1));
}

function classifyMethod(repoKey: string, methodName: string): 'read' | 'write' | 'unknown' {
  const fqn = `${repoKey}.${methodName}`;

  if (FORBIDDEN_METHODS.has(fqn)) return 'unknown';
  // Child-unsupported methods stay 'unknown' (→ tailored throw in wrapRepo) even
  // if a future prefix change would otherwise classify them as a write.
  if (CHILD_UNSUPPORTED_METHODS[fqn]) return 'unknown';
  return classifyRepositoryMethod(repoKey, methodName);
}

// ============================================================================
// Proxy construction
// ============================================================================

function wrapRepo<T extends object>(repoKey: string, instance: T): T {
  return new Proxy(instance, {
    get(target, prop) {
      const key = String(prop);
      const real = (target as Record<string, unknown>)[key];

      // Non-function properties pass through unchanged.
      if (typeof real !== 'function') return real;

      const classification = classifyMethod(repoKey, key);

      if (classification === 'read') {
        // Diagnostic: warn (once per (jobId, readMethod)) if a read hits a
        // table recently appended to the pending-writes buffer. Heuristic —
        // checks the table a method name implies, not row identity — but
        // enough to flag suspicious patterns during testing without spamming
        // the log. See TABLE_GROUP_RESOLVERS for why the grouping key is the
        // table rather than the repository object, and readIgnoresBufferedWrite
        // for the writes it leaves out (#647). A handler that can read before
        // it writes does so instead of being exempted (CONVERSATION_RENDER,
        // TITLE_UPDATE).
        return (...args: unknown[]) => {
          const scope = jobScopeStore.getStore();
          if (repoKey === 'chats' && key === 'getEquippedOutfitForCharacter') {
            const buffered = bufferedOutfitFor(scope, args);
            if (buffered) return Promise.resolve(buffered);
          }
          // #417: Document Mode's open-document reads see the job's own opens
          // and closes, answered in full (so no read-after-write warning).
          if (repoKey === 'chatDocuments' && CHAT_DOCUMENT_OVERLAY_READS.has(key)
            && chatDocumentOverlayTouches(scope, args[0])) {
            return overlaidChatDocumentsRead(
              target as unknown as { findByChatId(chatId: string): Promise<ChatDocument[]> },
              scope,
              key,
              args[0] as string,
            );
          }
          if (repoKey === 'chatDocuments' && CHAT_DOCUMENT_PATH_READS.has(key) && typeof args[0] === 'string'
            && scope && scope.chatDocumentOps.length > 0) {
            return overlaidChatDocumentsByPath(
              target as unknown as { findAll(): Promise<ChatDocument[]> },
              scope,
              key,
              args[0],
            );
          }
          // Bug 209: memories reads see the job's own buffered writes. The
          // id-addressed reads in MEMORY_OVERLAY_READS are answered in full,
          // so the read-your-writes warning below would be a false alarm for
          // them; other memories reads still warn (a buffered create cannot
          // join a filtered query) but have the rows they return patched.
          const overlaid = repoKey === 'memories' && !!scope
            && (scope.memories.size > 0 || scope.memoryRelatedScrubs.size > 0);
          if (scope && scope.recentlyWrittenKeys.size > 0 && !(overlaid && MEMORY_OVERLAY_READS.has(key))) {
            const readKey = `${repoKey}.${key}`;
            if (!scope.warnedReads.has(readKey)) {
              const readGroup = tableGroup(repoKey, key);
              // Writes an overlay answers for this read are left out
              // (readIgnoresBufferedWrite). Counter bumps and log rows are
              // not buffered at all (`travelsAtOnce`).
              for (const writtenKey of scope.recentlyWrittenKeys) {
                if (tableGroupForWriteKey(writtenKey) !== readGroup) continue;
                if (readIgnoresBufferedWrite(readKey, writtenKey)) continue;
                scope.warnedReads.add(readKey);
                log.warn('Read after buffered write on same table — possible read-your-writes issue', {
                  jobId: scope.jobId,
                  jobType: scope.jobType,
                  readMethod: readKey,
                  table: readGroup,
                  bufferedWrites: Array.from(scope.recentlyWrittenKeys),
                });
                break;
              }
            }
          }
          let answered = (real as (...a: unknown[]) => unknown).apply(target, args);
          // #967, #1045: a chat, project or group read sees the state this job
          // wrote, and a character read the fact sheet.
          // Chained, not returned: the inventory overlay below may patch the
          // same chat row.
          if (hasWholeObjectOverlay(scope, repoKey, key)
            && answered && typeof (answered as PromiseLike<unknown>).then === 'function') {
            answered = (answered as Promise<unknown>).then((res) => applyWholeObjectOverlay(scope, repoKey, res));
          }
          // #647: a deduped enqueue sees the jobs this job already enqueued.
          if (repoKey === 'backgroundJobs' && key === 'findAbsorbers' && scope && scope.createdJobs.length > 0
            && answered && typeof (answered as PromiseLike<unknown>).then === 'function') {
            return (answered as Promise<unknown>).then((res) => applyCreatedJobsOverlay(scope, args, res));
          }
          if (repoKey === 'docMountDocuments' && key === 'findManyByMountPointsInFolder' && hasDocumentOverlay(scope)
            && answered && typeof (answered as PromiseLike<unknown>).then === 'function') {
            return (answered as Promise<unknown>).then((res) => applyDocumentOverlay(scope, args, res));
          }
          if (SINGLE_PATH_DOCUMENT_READS.has(`${repoKey}.${key}`) && hasDocumentOverlay(scope)
            && answered && typeof (answered as PromiseLike<unknown>).then === 'function') {
            return (answered as Promise<unknown>).then((res) => overlaySinglePathRead(scope, `${repoKey}.${key}`, args, res));
          }
          if (repoKey === 'docMountBlobs' && key === 'findByMountPointAndPath' && hasDocumentOverlay(scope)
            && answered && typeof (answered as PromiseLike<unknown>).then === 'function') {
            return (answered as Promise<unknown>).then((res) => overlayBlobAtPath(scope, args, res));
          }
          if (`${repoKey}.${key}` in WHOLE_STORE_READS && scope && (scope.removedDocLinkIds.size > 0 || scope.movedDocLinks.size > 0)
            && answered && typeof (answered as PromiseLike<unknown>).then === 'function') {
            return (answered as Promise<unknown>).then((res) => overlayWholeStoreRead(scope, `${repoKey}.${key}`, res));
          }
          // #1110: a folder this job deleted is gone, and may be made again.
          if (repoKey === 'docMountFolders' && key === 'findByMountPointAndPath' && scope && scope.removedFolderIds.size > 0
            && answered && typeof (answered as PromiseLike<unknown>).then === 'function') {
            return (answered as Promise<unknown>).then((res) =>
              scope.removedFolderIds.has((res as { id?: string } | null)?.id ?? '') ? null : res);
          }
          if (repoKey === 'chats' && (key === 'findById' || key === 'getEquippedInventory') && hasInventoryOverlay(scope)
            && answered && typeof (answered as PromiseLike<unknown>).then === 'function') {
            return (answered as Promise<unknown>).then((res) => applyInventoryOverlay(scope, key, args, res));
          }
          // Async iterators (the batched corpus reads) pass through untouched.
          if (overlaid && answered && typeof (answered as PromiseLike<unknown>).then === 'function') {
            return (answered as Promise<unknown>).then((res) => applyMemoryOverlay(scope!, key, args, res));
          }
          return answered;
        };
      }

      if (classification === 'write') {
        const buffer = (...args: unknown[]) => {
          // The parent makes the write outside this job's scopes, so a line takes here
          // the mark that `ChatsRepository.addMessage` gives one in the server.
          if (repoKey === 'chats' && key === 'addMessage' && args[1] && typeof args[1] === 'object') {
            args[1] = withClosedFileMark(args[1]);
          }
          // Generate the synthetic result first — for create/upsert this
          // also injects an ID into args[1] (CreateOptions), so the
          // buffered write the parent applies uses the same ID the
          // caller now has.
          const result = syntheticWriteResult(key, args);
          if (travelsAtOnce(`${repoKey}.${key}`)) {
            sendWriteAtOnce(`${repoKey}.${key}`, args);
            return Promise.resolve(result);
          }
          if (!appendWrite(`${repoKey}.${key}`, args)) return Promise.resolve(result);
          const scope = jobScopeStore.getStore();
          if (scope) recordBufferedOutfitWrite(scope, `${repoKey}.${key}`, args);
          if (scope && repoKey === 'chats') recordBufferedInventoryWrite(scope, `${repoKey}.${key}`, args);
          if (scope) recordBufferedWholeObjectWrite(scope, repoKey, key, args);
          if (scope && repoKey === 'docMountFileLinks') recordBufferedDocumentWrite(scope, `${repoKey}.${key}`, args);
          if (scope && repoKey === 'docMountFolders') recordBufferedFolderWrite(scope, key, args, result);
          if (scope && repoKey === 'docMountPoints' && key === 'create') {
            const storeId = (result as { id?: unknown } | undefined)?.id;
            if (typeof storeId === 'string') noteStoreMadeInJob(storeId);
            log.debug('Noted a document store this job made', { jobId: scope.jobId, mountPointId: storeId });
          }
          if (scope && repoKey === 'memories') recordBufferedMemoryWrite(scope, key, args, result);
          if (scope && repoKey === 'backgroundJobs' && key === 'create') recordBufferedJobCreate(scope, result);
          if (scope && repoKey === 'chatDocuments') {
            recordBufferedChatDocumentWrite(scope, key, args, scope.writes[scope.writes.length - 1]);
          }
          // Real repository write methods are async; mirror that here so
          // callers that chain `.then` / `.catch` / `Promise.all` against
          // the proxy don't trip on a synchronous `undefined`.
          return Promise.resolve(result);
        };
        if (!STORE_BACKED_UPDATES.has(`${repoKey}.${key}`)) return buffer;
        // The parent asks the store again; by then nobody waits for its answer.
        return async (...args: unknown[]) => {
          await (target as unknown as ChecksItsUpdate).assertUpdatable(args[0] as string, args[1] as object);
          return buffer(...args);
        };
      }

      // Unknown — throw at call time so the offending handler is named
      // in the stack trace, not at proxy construction time.
      return () => {
        const fqn = `${repoKey}.${key}`;
        const unsupportedReason = CHILD_UNSUPPORTED_METHODS[fqn];
        if (unsupportedReason) {
          throw new Error(
            `Repository method "${fqn}" cannot run in the job child: ${unsupportedReason}`
          );
        }
        throw new Error(
          `Repository method "${fqn}" is not classified for child execution. ` +
          `Add it to METHOD_OVERRIDES in lib/repositories/method-classification.ts.`
        );
      };
    },
  });
}

/** The updates that write a document store as well as a row: `StoreBackedRepository.update`. */
const STORE_BACKED_UPDATES: ReadonlySet<string> = new Set(['characters.update', 'projects.update', 'groups.update']);

type ChecksItsUpdate = { assertUpdatable(id: string, patch: object): Promise<void> };

let cachedProxyContainer: RepositoryContainer | null = null;

/**
 * Test-only: drops the cached proxy container so the next call to
 * `getChildRepositoriesProxy()` re-wraps a fresh repo set. The production
 * runtime never calls this — the child has one repo container for its
 * entire lifetime.
 */
export function __resetProxyCacheForTesting(): void {
  cachedProxyContainer = null;
}

/**
 * A container whose reads go through to `real` and whose writes are buffered
 * for the parent: what the job child gets. `getChildRepositoriesProxy()` wraps
 * the child's one real container with it; a test wraps a container of its own
 * (`inJobChild` in `__tests__/helpers/fake-repositories.ts`).
 */
export function wrapForJobChild(real: RepositoryContainer): RepositoryContainer {
  // Build a wrapping object whose own keys mirror the real container, but
  // whose values are repo-Proxy wrappers. We can't Proxy the container
  // itself because property access patterns inside Quilltap include
  // `repos.memories.create` called directly — and we want the inner Proxy to be
  // returned synchronously.
  const wrapped: Record<string, unknown> = {};
  for (const key of Object.keys(real) as Array<keyof RepositoryContainer>) {
    const inst = real[key] as unknown;
    if (inst && typeof inst === 'object') {
      wrapped[key as string] = wrapRepo(key as string, inst as object);
    } else {
      wrapped[key as string] = inst;
    }
  }
  log.debug('Wrapped the repositories for the job child', { repositories: Object.keys(wrapped).length });
  return wrapped as unknown as RepositoryContainer;
}

export function getChildRepositoriesProxy(): RepositoryContainer {
  if (cachedProxyContainer) return cachedProxyContainer;

  cachedProxyContainer = wrapForJobChild(getRealRepositories());
  return cachedProxyContainer;
}
