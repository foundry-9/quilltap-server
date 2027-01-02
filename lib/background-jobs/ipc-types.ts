/**
 * IPC message types for the background-jobs parent ⇄ child channel.
 *
 * The parent (the server process) forks a child process that runs all 18 job
 * handlers. The parent owns the only RW SQLCipher connection and the
 * instance lock; the child opens a readonly SQLCipher connection and
 * accumulates write payloads in a per-job buffer that ships back in the
 * `job-result` message. A few records travel at once instead (`always-write`). The parent then applies the batch, partitioned by
 * target database (main / mount-index / llm-logs), each partition in its own
 * transaction — see `host/write-partition.ts` and `host/job-dispatcher.ts`.
 */

import type { BackgroundJob } from '@/lib/schemas/types';
import type { ActivityKind } from './activity-kinds';
import type { JobClaim } from './job-claim';
import type { ToolCallMark } from '@/lib/process/tool-call';
import type { AgentRunView } from '@/lib/agent-runs/types';

// ============================================================================
// Parent → child
// ============================================================================

/** Dispatch a claimed job to the child for execution. */
export interface ParentJobMessage {
  type: 'job';
  job: BackgroundJob;
}

/**
 * The child's caches the parent can have an entry dropped from, and what names
 * the entry: `vectorStore` (the memory index) and `frozenArchive` (the frozen
 * memory archives, of every chat) a character id, `mountPoint` (a document
 * store's chunks) a mount point id.
 */
export type ChildCacheTarget = 'vectorStore' | 'mountPoint' | 'frozenArchive';

/** Tell the child to drop a cache entry whose rows the parent just wrote. */
export interface ParentInvalidateMessage {
  type: 'invalidate';
  target: ChildCacheTarget;
  key: string;
}

/**
 * Bring the child's memory-index cache in step with rows the parent just wrote
 * (admission over host-RPC): put each entry's vector and tier into the
 * character's cache if it is loaded, leaving the rest of the cache alone.
 */
export interface ParentMemoryIndexPatchMessage {
  type: 'memory-index-patch';
  characterId: string;
  entries: Array<{ id: string; embedding: Float32Array; tier: 'hot' | 'cold' }>;
}

/**
 * The plugins, or their on/off switches, changed in the parent (the switch in
 * Settings > Plugins, an install, an uninstall). The child reloads its own
 * plugin registries; jobs that arrive meanwhile wait for the reload.
 */
export interface ParentPluginsChangedMessage {
  type: 'plugins-changed';
}

/** Begin graceful drain. Child stops accepting new jobs and exits when idle. */
export interface ParentShutdownMessage {
  type: 'shutdown';
}

/**
 * Reply to a `ChildHostRpcRequestMessage`. The parent runs the requested
 * operation against its RW connections and returns the result here.
 *
 * `requestId` mirrors the child's request so multiple in-flight RPCs
 * stay correlated.
 */
export interface ParentHostRpcResponseMessage {
  type: 'host-rpc-response';
  requestId: string;
  ok: boolean;
  result?: unknown;
  /**
   * `name` lets the child tell a refusal for a lost claim from a failure of the
   * work, and `code` a read that failed (`isReadFailure`), which it may pass over.
   */
  error?: { name?: string; code?: 'READ_FAILED' | 'DATABASE_UNAVAILABLE'; message: string; stack?: string };
}

export type ParentToChildMessage =
  | ParentJobMessage
  | ParentInvalidateMessage
  | ParentMemoryIndexPatchMessage
  | ParentPluginsChangedMessage
  | ParentShutdownMessage
  | ParentHostRpcResponseMessage;

// ============================================================================
// Child → parent
// ============================================================================

/**
 * One repository write the child accumulated during the handler run.
 *
 * `method` is a dot-path into the parent's `repos` graph (e.g.
 * `'memories.create'`, `'chats.update'`, `'embeddingStatus.markAsEmbedded'`).
 *
 * `args` are the positional arguments the parent applies via the
 * dispatch table. Must be JSON-serialisable since they cross IPC.
 */
export interface ChildWritePayload {
  method: string;
  args: unknown[];
  /** The change this write is a part of, the same on each of its writes (`asOneChange`, `lib/process/one-change.ts`). */
  oneChange?: string;
  /** The tool call this write is of (`asToolCall`, `lib/process/tool-call.ts`); absent for one of Quilltap's own. */
  toolCall?: ToolCallMark;
}

/**
 * One write that does not wait for the job's result: a record of something that
 * has happened however the job ends, such as a model call that was paid for
 * (`travelsAtOnce` in `SPECIAL_WRITES`, `lib/repositories/method-classification.ts`).
 * The parent applies it by itself. Nothing is answered.
 */
export interface ChildAlwaysWriteMessage {
  type: 'always-write';
  jobId: string;
  write: ChildWritePayload;
}

/**
 * Job finished on the child side. The parent marks the job COMPLETED and
 * applies `writes` in one transaction, partitioned by target database. A job
 * that no longer holds its row has nothing applied. It is marked FAILED if a
 * partition it depends on threw, or if `ok` is false.
 */
export interface ChildJobResultMessage {
  type: 'job-result';
  jobId: string;
  /**
   * The `attempts` value the dispatched job carried. Optional: when absent the
   * parent uses the attempt it tracked in flight, and drops the result of a job
   * it does not track.
   */
  attempts?: number;
  ok: boolean;
  writes: ChildWritePayload[];
  /**
   * What the handler handed back (`setJobResult`), for the parent's commit
   * hooks — the maintenance job's summary, which the parent records in its
   * ledger once the batch has landed. Absent for most jobs.
   */
  result?: unknown;
  error?: { message: string; stack?: string };
}

/**
 * Forward a structured log record from the child to the parent's logger.
 * `record` is the LogRecord object the logger normally writes to its
 * transports; the parent re-emits it through the main-thread transports
 * (single file writer, no rotation races).
 */
export interface ChildLogMessage {
  type: 'log';
  record: {
    level: string;
    message: string;
    timestamp: string;
    context?: string;
    meta?: Record<string, unknown>;
  };
}

/** Acknowledge that the child has stopped accepting new jobs. */
export interface ChildShutdownAckMessage {
  type: 'shutdown-ack';
}

/**
 * Synchronous request from child to parent for operations the child
 * cannot perform on its readonly DB connection — primarily file-storage
 * writes that need the parent's RW SQLCipher access. The parent runs the
 * operation immediately (outside the per-job buffered-writes transaction)
 * and replies with `ParentHostRpcResponseMessage`. Side-effects committed
 * by host RPCs are NOT rolled back if the job's later buffered writes
 * fail; periodic file reconciliation cleans up any orphan blobs.
 *
 * `claim` names the job that asks. The parent does nothing for one that no
 * longer holds its row, and answers `JobNoLongerClaimedError`.
 *
 * Supported methods, all routing to the parent's RW file-storage layer:
 *   - `uploadFile` — project-scoped `FileStorageManager.uploadFile`
 *   - `writeCharacterAvatarToVault` — the project-less character-vault bridge
 *   - `writeLanternBackgroundToMountStore` — the project-less Lantern bridge
 *   - `writeDocToolBlob` — `doc_write_blob`'s write (`writeDocToolBlob`): the
 *     byte pipeline transcodes, extracts text and chunks on real rows, and
 *     the tool reports the path and size of what was stored (#427)
 *   - `saveImageToAlbum` — a character's `keep_image` (`saveImageToAlbumOnHost`):
 *     the duplicate check, the album's lock and the link write run on real
 *     rows in one process; a refusal comes back as data (#1072)
 *   - `writeConversationSummaryToVaults` — mirror a context summary into every
 *     participant character's vault
 *   - `removeConversationSummariesFromVaults` — sweep a deleted conversation's
 *     summary out of every participant vault
 *   - `admitMemory` — memory admission (`admitPrepared`): the child extracts and
 *     embeds, the parent searches, decides and writes against the real rows
 *   - `countRecentAdmissions` — the extraction rate limit's read of the
 *     parent's ledger of recent admissions (`admission/rate-ledger.ts`)
 *   - `foldNearDuplicates` — maintenance's near-duplicate fold
 *     (`applyNearDuplicateFolds`): the child plans, the parent folds under
 *     admission's per-character lock and retires the folded rows
 *   - `reapplyEmbeddingProfile` — the `EMBEDDING_REAPPLY_PROFILE` job's
 *     rewrite (`runEmbeddingProfileReapply`): the child sends a profile id, the
 *     parent backs up, truncates the stored vectors on its own connections,
 *     vacuums and drops the vector caches; counts come back (#430)
 *   - `applyConsolidation` — maintenance's consolidation writes
 *     (`applyConsolidationPlan`): the child plans and embeds, the parent
 *     re-reads and writes each cluster as deltas under admission's lock (A9)
 *   - `demoteUnderCap`, `retireExpired` — maintenance's demotions and its
 *     retention deletes (`lib/memory/maintenance/apply-tiers.ts`): the child
 *     plans, the parent asks the same rule of the rows as they stand and acts
 *     on those that still fit it; the ids come back. Also `callParent`
 *   - `storeMemoryVector` — an embedding job's vector for a memory
 *     (`storeMemoryVectorOnHost`, `lib/memory/index-store/store-vector.ts`): the
 *     parent writes it if the memory still holds the text it was made from;
 *     whether it landed comes back. Also `callParent`
 *   - `editMemory` — a character's `edit_memory` call (`editMemoryOnHost`):
 *     the hand-edit chokepoint publishes realtime hints and invalidates the
 *     parent's archive cache, so it runs in the parent
 *   - `supersedeStaleMemories` — the staleness review's moves
 *     (`supersedeStaleMemoriesOnHost`): the child asks the model which notes
 *     another note has overtaken, the parent re-checks the rows and moves the
 *     stale ones cold under admission's lock
 *   - `releaseHeldMail` — releasing the letters held for a disguise
 *     (`releaseHeldMailOnHost`): serialised per disguise in the parent and
 *     struck from the queue on real rows, so a child release and a parent
 *     release never deliver the same letter twice (#451)
 *   - `storeFoldedSummary` — a finished context-summary fold
 *     (`storeFoldedSummaryOnHost`): the parent checks that the summary and the
 *     folded lines are still the ones the fold read, then writes the row, the
 *     whisper and the vault copies, or nothing; the answer comes back (#1102)
 *   - `remirrorContextSummary` — the regenerate job's step for one chat
 *     (`remirrorContextSummaryOnHost`): the parent reads the summary the chat
 *     has now and writes the vault copies under the same lock (#1102)
 *   - `advanceFoldCursor` — a fold pass's cursor moved past a slice it has read,
 *     or past a closed scene (#1123) (`advanceFoldCursorOnHost`): committed with
 *     the memories, and only ever forward; where it then stands comes back (#1119)
 *   - `linkFragments` — an episode's links to its fragments
 *     (`linkFragmentsOnHost`): its stretch is not read again, so they commit
 *     with the episode (#1119)
 *   - `changeFolderStoreIndex` — the index half of a write, move or delete in
 *     a folder-backed store (`changeFolderStoreIndexOnHost`): the disk has
 *     changed already, so the index does not wait for the job (#1116, #1121). Sent
 *     through `callParent` (`lib/process/parent-call.ts`)
 *   - `isClosedFileRenamed` — whether a file on disk is a closed one that another
 *     program renamed (`isClosedFileRenamedOnHost`): only the parent's scanner and
 *     folder watcher have seen the file under its old name. Also `callParent`
 * `writeCharacterAvatarToVault`/`writeLanternBackgroundToMountStore`/
 * `writeWardrobeItemImage` embed a
 * server-generated `blobId`/`linkId` (deduped by sha, so the id may reference a
 * pre-existing blob) into the returned `storageKey`, which the handler persists
 * into `files.create` — a buffered/synthetic id would dangle, hence host-RPC
 * rather than the buffered-write proxy. The two summary methods route here so
 * their `doc_mount_*` document writes commit on the RW connection.
 *
 * `args` must be structured-clone-serialisable (Buffers OK because the
 * fork is configured with `serialization: 'advanced'`).
 */
export interface ChildHostRpcRequestMessage {
  type: 'host-rpc';
  requestId: string;
  claim: JobClaim;
  method:
    | 'uploadFile'
    | 'writeCharacterAvatarToVault'
    | 'writeLanternBackgroundToMountStore'
    | 'writeWardrobeItemImage'
    | 'writeDocToolBlob'
    | 'saveImageToAlbum'
    | 'writeConversationSummaryToVaults'
    | 'removeConversationSummariesFromVaults'
    | 'startScheduledAutonomousRun'
    | 'admitMemory'
    | 'countRecentAdmissions'
    | 'foldNearDuplicates'
    | 'reapplyEmbeddingProfile'
    | 'applyConsolidation'
    | 'demoteUnderCap'
    | 'retireExpired'
    | 'storeMemoryVector'
    | 'editMemory'
    | 'supersedeStaleMemories'
    | 'releaseHeldMail'
    | 'storeFoldedSummary'
    | 'remirrorContextSummary'
    | 'advanceFoldCursor'
    | 'linkFragments'
    | 'changeFolderStoreIndex'
    | 'isClosedFileRenamed';
  args: unknown[];
}

/**
 * A span of chip-visible work started or ended inside the child. The parent
 * mirrors these into the activity registry so the toolbar chips cover inline
 * work done *within* a job handler — a Concierge classification during scene
 * tracking, an embedding minted mid-handler — and not just the job row.
 *
 * Fire-and-forget: the parent zeroes the whole child mirror when the child
 * exits, so a dropped or unpaired delta self-heals on the next respawn.
 */
export interface ChildActivityMessage {
  type: 'activity';
  kind: ActivityKind;
  /** `1`/`-1` move the in-flight count; `'blip'` records a completed span. */
  delta: 1 | -1 | 'blip';
}

/**
 * A tool loop running inside a job handler (an autonomous room's Carina
 * answerer, or a custom tool's researched consult) reporting its log to the
 * parent, which owns the sockets and the read route
 * (`lib/agent-runs/registry.ts`). `update` carries the run as it stands — the
 * whole snapshot, throttled, never a delta — and `end` drops it.
 */
export type ChildAgentRunMessage =
  | { type: 'agent-run'; event: 'update'; run: AgentRunView }
  | { type: 'agent-run'; event: 'end'; id: string };

export type ChildToParentMessage =
  | ChildJobResultMessage
  | ChildAlwaysWriteMessage
  | ChildLogMessage
  | ChildShutdownAckMessage
  | ChildHostRpcRequestMessage
  | ChildActivityMessage
  | ChildAgentRunMessage;

// ============================================================================
// Type guards
// ============================================================================

/** What may be logged of a message no guard accepts: its shape, never its values. */
export function describeIpcMessage(value: unknown): { messageType: string | null; keys: string[] } {
  if (!value || typeof value !== 'object') return { messageType: null, keys: [] };
  const t = (value as { type?: unknown }).type;
  return { messageType: typeof t === 'string' ? t : null, keys: Object.keys(value) };
}

export function isChildToParentMessage(value: unknown): value is ChildToParentMessage {
  if (!value || typeof value !== 'object') return false;
  const t = (value as { type?: unknown }).type;
  return (
    t === 'job-result' || t === 'log' || t === 'shutdown-ack' || t === 'host-rpc' ||
    t === 'activity' || t === 'agent-run' || t === 'always-write'
  );
}

export function isParentToChildMessage(value: unknown): value is ParentToChildMessage {
  if (!value || typeof value !== 'object') return false;
  const t = (value as { type?: unknown }).type;
  return (
    t === 'job' ||
    t === 'invalidate' ||
    t === 'memory-index-patch' ||
    t === 'plugins-changed' ||
    t === 'shutdown' ||
    t === 'host-rpc-response'
  );
}
