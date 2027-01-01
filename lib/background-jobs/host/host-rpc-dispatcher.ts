/**
 * Host-side dispatcher for `host-rpc` requests from the forked job-runner
 * child. Each method runs against the parent's RW database connection
 * directly (NOT inside the per-job buffered-writes transaction), so any
 * side-effects committed here persist independently of whether the job's
 * later buffered writes succeed.
 *
 * A job's row is its claim. {@link dispatchHostRpc} asks first whether the job
 * still holds it, on the attempt that asks, and does nothing for one that was
 * deleted, handed back or claimed again: its handler runs on until its model
 * call returns, and would otherwise go on saving what it forms (a memory beside
 * the ones a rebuild has just written). A claim that cannot be read is a
 * failure, and nothing is done either.
 *
 * Most supported methods share one root cause: they issue real DB writes
 * (`docMountBlobs.create`, `docMountFiles.create` / `docMountFileLinks.linkBlobContent`,
 * `docMountPoints.refreshStats`) whose server-computed return values
 * (`storageKey`, `blobId`, `linkId`) the child proxy's synthetic buffered
 * writes cannot model:
 *   - `uploadFile` — project-scoped `FileStorageManager.uploadFile`
 *     (→ `writeProjectFileToMountStore`)
 *   - `writeCharacterAvatarToVault` — project-less character-vault avatar writes
 *   - `writeLanternBackgroundToMountStore` — project-less Lantern background writes
 *   - `writeWardrobeItemImage` — wardrobe item pictures queued by the wardrobe tools
 *   - `writeDocToolBlob` — `doc_write_blob` called by a character in an
 *     autonomous room's turn; the ingest pipeline (transcode, text extraction,
 *     chunks) is parent-only, and the tool reports the path and size stored
 *   - `saveImageToAlbum` — `keep_image` called by a character in an autonomous
 *     room's turn; the tool reports the new link, and the duplicate check and
 *     the album's lock must also cover the parent's own saves (#1072)
 *
 * `startScheduledAutonomousRun` is here for a different reason: ORDERING. The
 * scheduled run-start must commit `currentRunId`/`runState` on the RW connection
 * *before* the first turn job is enqueued, or the turn reads a stale run id and
 * self-aborts. Running it on the host makes the write+enqueue atomic-in-order,
 * exactly like the always-race-free manual start.
 *
 * `admitMemory` is here for READ-YOUR-WRITES: memory admission searches the
 * character's rows, decides, and writes the new row, reinforcement or link at
 * once, so the next candidate of the same job sees it (bug 209). The child
 * extracts and embeds; the parent does the rest (`admitPrepared`).
 * `foldNearDuplicates` is the same rule for maintenance's near-duplicate fold:
 * it writes under admission's per-character lock, so a fold and an admission
 * never interleave on one row. `applyConsolidation` is the same rule for the
 * consolidation phase: the parent re-reads each cluster's rows under the lock
 * and writes counts, links and members as deltas (A9), then rewrites the
 * `Commonplace/` vault files of the digests it wrote. `demoteUnderCap` and
 * `retireExpired` are the same rule for the demote and retire phases.
 * `storeMemoryVector` writes the vector an embedding job made, if the memory
 * still holds its text, and says whether it did: the job marks the memory as
 * embedded only then.
 * `reapplyEmbeddingProfile` is the `EMBEDDING_REAPPLY_PROFILE` job's whole
 * rewrite: every stored vector is truncated in place, with a backup before and
 * a vacuum after, which only the writer's own connections may do (#430).
 * `editMemory` is a character's `edit_memory` call from an autonomous room:
 * the hand-edit chokepoint (`updateMemory`) is parent-only.
 * `supersedeStaleMemories` is the extraction staleness review's tier moves:
 * like consolidation's, they re-check the rows and write under admission's
 * per-character lock, and they invalidate the parent's archive cache.
 *
 * `releaseHeldMail` is ONE DELIVERY PER LETTER: a held letter for a disguise is
 * released under a per-process lock and struck from the queue afterwards; in
 * the child that strike is buffered, so a child release could re-deliver what
 * the parent just delivered (#451). Every release runs here instead.
 *
 * `storeFoldedSummary` is CHECK AT THE MOMENT OF THE WRITE: a summary may be
 * withdrawn, or a folded line edited, while the fold's model call runs. A
 * buffered write would land unchecked when the job ends, so the parent checks
 * and stores here, and tells the child whether it did (#1102).
 * `remirrorContextSummary` is the same rule for the regenerate job: the summary
 * is read and copied to the vaults in one step, under the same lock.
 *
 * `advanceFoldCursor` and `linkFragments` are COMMITTED WITH THE MEMORIES: the
 * memories of a slice a fold pass read stand whatever becomes of the job, so
 * the record that it was read, and the links of its episodes, must too. Were
 * they buffered, a second fold in the job or a retry would read the slice again
 * and form its memories twice (#1119).
 *
 * `changeFolderStoreIndex` is IN STEP WITH THE DISK: a file or folder written,
 * moved or deleted in a folder-backed store is changed on disk at once, and the
 * store's watcher indexes what it finds there within a second. A buffered move
 * replayed when the job ends met rows that had come to mean other files, and
 * its failure took the turn's other document changes with it (#1116); buffered
 * chunks replaced the watcher's newer, embedded ones (#1121).
 * `isClosedFileRenamed` is a question and writes nothing: what it is answered
 * from is in the parent's memory, which its scanner and folder watcher fill.
 *
 * Each bridge short-circuits to `callHost(...)` when running in the child;
 * the parent re-enters the same bridge here on its RW connection (where
 * `QUILLTAP_JOB_CHILD` is unset, so there is no re-dispatch loop).
 */

import { logger } from '@/lib/logger';
import { isDatabaseUnavailableError, isReadFailure } from '@/lib/database/repository-errors';
import { getErrorMessage } from '@/lib/error-utils';
import { outsideConnectionTurn, withConnectionTurn } from '@/lib/database/connection-turn';
import { runOperation } from '@/lib/process/open-operations';
import { getRepositories } from '@/lib/repositories/factory';
import { JobNoLongerClaimedError, type JobClaim } from '../job-claim';
import type {
  ChildHostRpcRequestMessage,
  ParentHostRpcResponseMessage,
} from '../ipc-types';

const log = logger.child({ module: 'jobs:host-rpc' });

/**
 * Throws unless `claim`'s job still holds its row. Asked under a turn on the
 * main connection: a delete inside a batch that is still being applied may yet
 * be undone.
 */
async function requireClaim(claim: JobClaim | undefined): Promise<void> {
  const held = claim !== undefined && await outsideConnectionTurn(() =>
    withConnectionTurn('main', 'check a job\'s claim', () =>
      getRepositories().backgroundJobs.isClaimed(claim.jobId, claim.attempts)));
  if (!held) {
    throw new JobNoLongerClaimedError(
      `Job ${claim?.jobId ?? '(unnamed)'} no longer holds its row; nothing more is done for it`,
    );
  }
  log.debug('Host RPC: the job that asks holds its row', { ...claim });
}

/** Answer one request of the child: refused, with nothing done, unless its job still holds its claim. */
export function dispatchHostRpc(msg: ChildHostRpcRequestMessage): Promise<ParentHostRpcResponseMessage> {
  return answer(msg, () => requireClaim(msg.claim));
}

/**
 * {@link dispatchHostRpc} for a request that no job makes. For tests of the
 * methods themselves: the server does nothing without a claim.
 */
export function dispatchHostRpcUnsafe(
  msg: Omit<ChildHostRpcRequestMessage, 'claim'>,
): Promise<ParentHostRpcResponseMessage> {
  return answer(msg, async () => {});
}

async function answer(
  msg: Omit<ChildHostRpcRequestMessage, 'claim'>,
  mayRun: () => Promise<void>,
): Promise<ParentHostRpcResponseMessage> {
  try {
    await mayRun();
    const result = await runOperation(`job request: ${msg.method}`, () => runMethod(msg.method, msg.args));
    return {
      type: 'host-rpc-response',
      requestId: msg.requestId,
      ok: true,
      result,
    };
  } catch (err) {
    const refused = err instanceof JobNoLongerClaimedError;
    log[refused ? 'info' : 'warn'](refused ? 'Host RPC refused: its job no longer holds its row' : 'Host RPC failed', {
      method: msg.method,
      requestId: msg.requestId,
      error: getErrorMessage(err),
    });
    return {
      type: 'host-rpc-response',
      requestId: msg.requestId,
      ok: false,
      error: {
        ...(err instanceof Error ? { name: err.name } : {}),
        ...(isReadFailure(err) ? { code: isDatabaseUnavailableError(err) ? 'DATABASE_UNAVAILABLE' : 'READ_FAILED' } : {}),
        message: getErrorMessage(err),
        stack: err instanceof Error ? err.stack : undefined,
      },
    };
  }
}

async function runMethod(
  method: ChildHostRpcRequestMessage['method'],
  args: unknown[],
): Promise<unknown> {
  switch (method) {
    case 'uploadFile': {
      const { fileStorageManager } = await import('@/lib/file-storage/manager');
      const params = args[0] as Parameters<typeof fileStorageManager.uploadFile>[0];
      return fileStorageManager.uploadFile(params);
    }
    case 'writeCharacterAvatarToVault': {
      const { writeCharacterAvatarToVault } = await import(
        '@/lib/file-storage/character-vault-bridge'
      );
      const params = args[0] as Parameters<typeof writeCharacterAvatarToVault>[0];
      return writeCharacterAvatarToVault(params);
    }
    case 'writeLanternBackgroundToMountStore': {
      const { writeLanternBackgroundToMountStore } = await import(
        '@/lib/file-storage/lantern-store-bridge'
      );
      const params = args[0] as Parameters<typeof writeLanternBackgroundToMountStore>[0];
      return writeLanternBackgroundToMountStore(params);
    }
    case 'writeWardrobeItemImage': {
      const { writeWardrobeItemImage } = await import(
        '@/lib/file-storage/wardrobe-image-bridge'
      );
      const params = args[0] as Parameters<typeof writeWardrobeItemImage>[0];
      // Structured clone delivers a Buffer as a plain Uint8Array; the bridge
      // hashes and stores it, so hand it a real Buffer.
      return writeWardrobeItemImage({ ...params, content: Buffer.from(params.content) });
    }
    case 'writeDocToolBlob': {
      const { writeDocToolBlob } = await import(
        '@/lib/file-storage/doc-tool-blob-bridge'
      );
      const params = args[0] as Parameters<typeof writeDocToolBlob>[0];
      log.debug('Host RPC: storing a doc tool blob', {
        mountPointId: params.mountPointId,
        relativePath: params.relativePath,
      });
      // Structured clone delivers a Buffer as a plain Uint8Array; the pipeline
      // hashes, converts and stores it, so hand it a real Buffer.
      return writeDocToolBlob({ ...params, content: Buffer.from(params.content) });
    }
    case 'saveImageToAlbum': {
      const { saveImageToAlbumOnHost } = await import('../album-save-bridge');
      const input = args[0] as Parameters<typeof saveImageToAlbumOnHost>[0];
      log.debug('Host RPC: saving a picture to an album', {
        mountPointId: input.mountPointId,
        fileId: input.fileId,
      });
      return saveImageToAlbumOnHost(input);
    }
    case 'writeConversationSummaryToVaults': {
      const { writeConversationSummaryToVaults } = await import(
        '@/lib/file-storage/conversation-summary-vault-bridge'
      );
      const params = args[0] as Parameters<typeof writeConversationSummaryToVaults>[0];
      return writeConversationSummaryToVaults(params);
    }
    case 'removeConversationSummariesFromVaults': {
      const { removeConversationSummariesFromVaults } = await import(
        '@/lib/file-storage/conversation-summary-vault-bridge'
      );
      const params = args[0] as Parameters<typeof removeConversationSummariesFromVaults>[0];
      return removeConversationSummariesFromVaults(params);
    }
    case 'startScheduledAutonomousRun': {
      const { startScheduledAutonomousRun } = await import(
        '@/lib/background-jobs/handlers/autonomous-run-start'
      );
      const params = args[0] as Parameters<typeof startScheduledAutonomousRun>[0];
      // Parent re-entry: QUILLTAP_JOB_CHILD is unset here, so the bridge runs
      // `beginAutonomousRun` directly on the RW connection (no re-dispatch loop).
      return startScheduledAutonomousRun(params);
    }
    case 'admitMemory': {
      const { admitPrepared } = await import('@/lib/memory/admission/admit');
      const request = args[0] as Parameters<typeof admitPrepared>[0];
      return admitPrepared(request);
    }
    case 'foldNearDuplicates': {
      const { applyNearDuplicateFolds } = await import('@/lib/memory/maintenance/fold-near-duplicates');
      return applyNearDuplicateFolds(args[0] as Parameters<typeof applyNearDuplicateFolds>[0]);
    }
    case 'reapplyEmbeddingProfile': {
      const { runEmbeddingProfileReapply } = await import('@/lib/embedding/reapply-profile');
      return runEmbeddingProfileReapply(args[0] as Parameters<typeof runEmbeddingProfileReapply>[0]);
    }
    case 'applyConsolidation': {
      const { applyConsolidationPlan } = await import('@/lib/memory/admission/consolidation-writes');
      const request = args[0] as Parameters<typeof applyConsolidationPlan>[0];
      const applied = await applyConsolidationPlan(request);
      // The digests are committed now, whatever becomes of the job's own batch,
      // so their vault mirror is written here. Never throws.
      const { mirrorCommonplaceForRows } = await import('@/lib/memory/commonplace-mirror');
      const mirrored = await mirrorCommonplaceForRows(request.characterId, applied.rows);
      log.debug('Host RPC: consolidation applied and mirrored', {
        characterId: request.characterId,
        rows: applied.rows.length,
        filesWritten: mirrored,
      });
      return applied;
    }
    case 'demoteUnderCap': {
      const { demoteUnderCapOnHost } = await import('@/lib/memory/maintenance/apply-tiers');
      const request = args[0] as Parameters<typeof demoteUnderCapOnHost>[0];
      log.debug('Host RPC: demoting what is over the cap', { characterId: request.characterId, planned: request.rows.length });
      return demoteUnderCapOnHost(request);
    }
    case 'retireExpired': {
      const { retireExpiredOnHost } = await import('@/lib/memory/maintenance/apply-tiers');
      const request = args[0] as Parameters<typeof retireExpiredOnHost>[0];
      log.debug('Host RPC: retiring what is past retention', { characterId: request.characterId, planned: request.rows.length });
      return retireExpiredOnHost(request);
    }
    case 'storeMemoryVector': {
      const { storeMemoryVectorOnHost } = await import('@/lib/memory/index-store/store-vector');
      const request = args[0] as Parameters<typeof storeMemoryVectorOnHost>[0];
      log.debug('Host RPC: storing the vector of a memory', { characterId: request.characterId, memoryId: request.memoryId });
      return storeMemoryVectorOnHost(request);
    }
    case 'editMemory': {
      const { editMemoryOnHost } = await import('@/lib/memory/admission/update-memory');
      return editMemoryOnHost(args[0] as Parameters<typeof editMemoryOnHost>[0]);
    }
    case 'supersedeStaleMemories': {
      const { supersedeStaleMemoriesOnHost } = await import('@/lib/memory/admission/staleness-writes');
      return supersedeStaleMemoriesOnHost(args[0] as Parameters<typeof supersedeStaleMemoriesOnHost>[0]);
    }
    case 'countRecentAdmissions': {
      const { countRecentAdmissionsLocal } = await import('@/lib/memory/admission/rate-ledger');
      return countRecentAdmissionsLocal(args[0] as string, args[1] as number);
    }
    case 'releaseHeldMail': {
      const { releaseHeldMailOnHost } = await import('@/lib/post-office/held-mail');
      const params = args[0] as Parameters<typeof releaseHeldMailOnHost>[0];
      log.debug('Host RPC: releasing held letters', { disguiseId: params.disguiseId });
      return releaseHeldMailOnHost(params);
    }
    case 'storeFoldedSummary': {
      const { storeFoldedSummaryOnHost } = await import('@/lib/chat/context-summary');
      const fold = args[0] as Parameters<typeof storeFoldedSummaryOnHost>[0];
      log.debug('Host RPC: storing a context-summary fold', {
        chatId: fold.chatId,
        lastSummaryTurn: fold.lastSummaryTurn,
      });
      return storeFoldedSummaryOnHost(fold);
    }
    case 'remirrorContextSummary': {
      const { remirrorContextSummaryOnHost } = await import('@/lib/chat/context-summary');
      const chatId = args[0] as string;
      log.debug('Host RPC: copying a summary to the vaults again', { chatId });
      return remirrorContextSummaryOnHost(chatId);
    }
    case 'advanceFoldCursor': {
      const { advanceFoldCursorOnHost } = await import('@/lib/memory/extraction/cursors');
      const move = args[0] as Parameters<typeof advanceFoldCursorOnHost>[0];
      log.debug('Host RPC: moving a fold cursor', { chatId: move.chatId, pass: move.pass, messageId: move.messageId });
      return advanceFoldCursorOnHost(move);
    }
    case 'linkFragments': {
      const { linkFragmentsOnHost } = await import('@/lib/memory/extraction/fragments');
      const request = args[0] as Parameters<typeof linkFragmentsOnHost>[0];
      log.debug('Host RPC: linking an episode to its fragments', {
        characterId: request.characterId,
        episodeId: request.episodeId,
      });
      return linkFragmentsOnHost(request);
    }
    case 'changeFolderStoreIndex': {
      const { changeFolderStoreIndexOnHost } = await import('@/lib/mount-index/folder-store-index');
      const change = args[0] as Parameters<typeof changeFolderStoreIndexOnHost>[0];
      log.debug('Host RPC: following a change on disk in a folder-backed store', { ...change });
      return changeFolderStoreIndexOnHost(change);
    }
    case 'isClosedFileRenamed': {
      const { isClosedFileRenamedOnHost } = await import('@/lib/mount-index/hard-link-names');
      const candidate = args[0] as Parameters<typeof isClosedFileRenamedOnHost>[0];
      log.debug('Host RPC: asking whether a file is a closed one under another name', { ...candidate });
      return isClosedFileRenamedOnHost(candidate);
    }
    default: {
      const exhaustive: never = method;
      throw new Error(`Unknown host-rpc method: ${String(exhaustive)}`);
    }
  }
}
