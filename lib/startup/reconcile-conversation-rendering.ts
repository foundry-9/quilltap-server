/**
 * Conversation render/embed reconciliation (startup self-heal)
 *
 * Re-enqueues a CONVERSATION_RENDER job for every chat the Scriptorium pipeline
 * left half-finished:
 *
 *   (A) a chat with real USER/ASSISTANT messages but NO conversation_chunks
 *       rows at all — the per-turn render trigger never fired or the render
 *       job died (e.g. an interrupted shutdown), so the chat was never
 *       chunked in the first place; or
 *   (B) a chat whose interchange chunks were never embedded — the embedding
 *       provider was down when the turn fired (Ollama/cloud outage), or the
 *       render job died before enqueuing the embeds, leaving chunks with a NULL
 *       `embedding` blob ("yellow" in the chat list) and no recovery path.
 *
 * Re-running CONVERSATION_RENDER heals both: the render handler upserts the
 * interchange chunks (preserving any embeddings already present) and re-enqueues
 * EMBEDDING_GENERATE for every chunk still lacking one.
 *
 * Why every startup (not a one-time backfill): the gap recurs. New chats slip
 * through whenever the embedder is unavailable mid-conversation, and a hard
 * shutdown can drop an in-flight render. So this is a recurring safety net. It
 * is a no-op on a healthy instance — one indexed scan that returns nothing and
 * enqueues nothing.
 *
 * Why ENQUEUE rather than render inline: a large backlog must not block the
 * startup loading screen, and `enqueueConversationRender` already dedupes
 * against any render job still pending for the chat, so repeated boots before
 * the queue drains can't pile up duplicate work.
 *
 *   (C) a chat with an un-embedded chunk over the renderer's per-chunk budget
 *       (a chunk rendered before interchange sub-chunking, Bug 17), however
 *       long — a re-render splits it at message boundaries; or
 *   (D) a chat with a chunk that FAILED in a way a re-render now fixes
 *       (#699): "Empty input" (a chunk of nothing but whispers, which the
 *       render no longer stores) or a provider's token limit on a chunk the
 *       renderer would now split ({@link exceedsChunkBudget}).
 *
 * A chunk that can never embed as it stands and that a re-render cannot
 * change is EXCLUDED, or its chat would stay "incomplete" and re-render on
 * every boot for nothing. Every arm is self-limiting: a re-rendered chat has
 * no over-budget, whisper-only or splittable chunk left.
 *
 * Runs at start-up and from the daily maintenance sweep, so an instance that
 * stays up for weeks does not wait for a restart, and at the end of a restore,
 * whose archive may have left the chunks out (a compact backup).
 *
 * This reconcile now heals STALE chats too — conversation-chunk embeddings are
 * no longer cold-tiered (the maintenance sweep leaves them alone; see
 * `lib/background-jobs/maintenance/collapse-stale-chat-caches.ts`), so a
 * quiet chat with an incomplete render/embed state is exactly as fixable as a
 * busy one. On the first boot after that change shipped, this scan will find
 * every previously cold-tiered chat (NULL embeddings left over from the old
 * sweep) and enqueue a one-time re-embed backfill for each of them;
 * `enqueueConversationRender` dedupes so a slow drain across repeated boots
 * can't stack duplicate jobs.
 *
 * Runs in the parent (the sole DB writer), like the other startup self-heals,
 * so the enqueue writes land directly rather than buffering through the job
 * child.
 *
 * @module startup/reconcile-conversation-rendering
 */
import { createServiceLogger } from '@/lib/logging/create-logger';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { enqueueConversationRender } from '@/lib/background-jobs/queue-service';
import { EMBEDDING_MAX_CHARS } from '@/lib/embedding/embedding-service';
import { listUnembeddableIds } from '@/lib/embedding/unembeddable';
import { CHUNK_CHAR_BUDGET, exceedsChunkBudget } from '@/lib/scriptorium/chunk-measure';
import { getRepositories } from '@/lib/repositories/factory';
import { getErrorMessage } from '@/lib/error-utils';

const logger = createServiceLogger('Startup:ConversationRenderReconcile');

/**
 * Chats that are not fully rendered + embedded, excluding chunks that can never
 * embed. The first `?` binds {@link EMBEDDING_MAX_CHARS}; the second binds, as a
 * JSON array, the ids of the chunks that can never be embedded under the current
 * default embedding profile ({@link listUnembeddableIds}; empty when there is no
 * such profile).
 *
 * The length guard alone is not enough: a chunk can sit under the 131,072-char
 * transport cap yet exceed the embedding model's token context (e.g. >8,192
 * tokens ≈ ~31k chars for text-embedding-3-large). Those fail deterministically
 * (`embeddingFailureKind` answers `permanent`, and the job marks them FAILED
 * without retry), so any chunk marked so for the profile the re-embed would
 * actually use is excluded from arm (B), or its chat would re-render and re-fail
 * on every boot. A chunk FAILED for a passing reason is not: its job ran out of
 * attempts while the provider was down, and the re-render gives it a new one.
 *
 * Arm (C) is the exception that DOES pull oversize chunks back in, now that
 * the renderer sub-chunks them (Bug 17): any chunk over the per-chunk budget,
 * with no upper bound (#699 — the bound used to skip exactly the chunks over
 * the transport cap, which needed it most). Arm (D) is
 * {@link SELECT_RERENDERABLE_FAILED_CHUNKS}, judged in code.
 */
const SELECT_INCOMPLETE_CHATS = `
  SELECT c."id" AS chatId, c."userId" AS userId, c."updatedAt" AS updatedAt
  FROM "chats" c
  WHERE (
    -- (A) Real messages but no conversation_chunks rows at all — never chunked.
    NOT EXISTS (
      SELECT 1 FROM "conversation_chunks" cc0 WHERE cc0."chatId" = c."id"
    )
    AND EXISTS (
      SELECT 1 FROM "chat_messages" m
      WHERE m."chatId" = c."id"
        AND m."type" = 'message'
        AND m."role" IN ('USER', 'ASSISTANT')
    )
  ) OR EXISTS (
    -- (B) At least one recoverable un-embedded interchange chunk
    --     (non-empty, within the embedder's size cap, and not known to
    --     be unembeddable under the current default profile).
    SELECT 1 FROM "conversation_chunks" cc
    WHERE cc."chatId" = c."id"
      AND cc."embedding" IS NULL
      -- qt_text() decodes the compressed-text column so LENGTH counts
      -- CHARACTERS of the rendered chunk, not bytes of its brotli blob.
      -- See lib/database/backends/sqlite/text-codec-function.ts.
      AND LENGTH(qt_text(cc."content")) BETWEEN 1 AND ?
      AND cc."id" NOT IN (SELECT value FROM json_each(?))
  ) OR EXISTS (
    -- (C) A sub-chunkable oversize chunk (Bug 17): un-embedded and over the
    --     per-chunk budget, however long. Re-rendering splits it into
    --     in-context chunks (a whole chat with no USER message, rendered as one
    --     interchange before sub-chunking, can run to millions of characters).
    --     FAILED status is deliberately NOT excluded — these are exactly the
    --     chunks arm (B) skips, and a re-render (not a re-embed) is what heals
    --     them. Self-limiting once split.
    SELECT 1 FROM "conversation_chunks" cc2
    WHERE cc2."chatId" = c."id"
      AND cc2."embedding" IS NULL
      AND LENGTH(qt_text(cc2."content")) > ?
  )
`;

/**
 * Arm (D)'s candidates: un-embedded chunks FAILED for the current default
 * profile with an error a re-render may fix. Judged in code: an empty-input
 * chunk always qualifies (the render drops a whisper-only chunk); a token-limit
 * one only when {@link exceedsChunkBudget} says the renderer would now split
 * it. The `?` binds the default profile's id.
 */
const SELECT_RERENDERABLE_FAILED_CHUNKS = `
  SELECT cc."chatId" AS chatId, cc."id" AS chunkId, es."error" AS error,
         qt_text(cc."content") AS content
  FROM "conversation_chunks" cc
  JOIN "embedding_status" es
    ON es."entityType" = 'CONVERSATION_CHUNK'
   AND es."entityId" = cc."id"
   AND es."profileId" = ?
   AND es."status" = 'FAILED'
  WHERE cc."embedding" IS NULL
    -- A chunk whose chat is gone is the orphan sweep's, not a render's.
    AND EXISTS (SELECT 1 FROM "chats" ch WHERE ch."id" = cc."chatId")
    AND (es."error" LIKE 'Empty input%'
         OR LOWER(es."error") LIKE '%maximum context length%'
         OR LOWER(es."error") LIKE '%exceeds the context length%')
`;

interface FailedChunkRow {
  chatId: string;
  chunkId: string;
  error: string | null;
  content: string | null;
}

/** Whether a re-render would change this FAILED chunk (arm D). */
export function isRerenderableFailure(row: Pick<FailedChunkRow, 'error' | 'content'>): boolean {
  if ((row.error ?? '').startsWith('Empty input')) return true;
  return exceedsChunkBudget(row.content ?? '');
}

/**
 * The chats whose conversation render is incomplete and a re-render would
 * help (arms A–D), without enqueueing anything. Throws when the scan fails;
 * an unreadable table must not look like a healthy one.
 */
export async function findIncompleteConversationChats(): Promise<string[]> {
  const db = getRawDatabase();
  if (!db) {
    logger.debug('No SQLite database available; no conversations to reconcile');
    return [];
  }

  // Resolve the profile a re-embed would actually use — same selection the
  // render handler makes (the marked default). FAILED statuses are only
  // meaningful per profile: a chunk that failed under one profile may embed
  // fine under another, so the exclusion is scoped to this id. No profile →
  // nothing is excluded.
  let defaultProfileId = '';
  try {
    // Match the enqueue sites: only the marked default counts. A profiles[0]
    // fallback here would exclude FAILED rows under a profile nothing embeds
    // with any more.
    const profiles = await getRepositories().embeddingProfiles.findAll();
    defaultProfileId = profiles.find(p => p.isDefault)?.id ?? '';
  } catch (err) {
    logger.warn('Failed to resolve default embedding profile; FAILED-status exclusion disabled', {
      error: getErrorMessage(err),
    });
  }

  const unembeddable = defaultProfileId ? listUnembeddableIds(db, 'CONVERSATION_CHUNK', defaultProfileId) : [];
  const rows = db
    .prepare(SELECT_INCOMPLETE_CHATS)
    .all(
      EMBEDDING_MAX_CHARS, // arm (B) size cap
      JSON.stringify(unembeddable), // arm (B) chunks that can never be embedded
      CHUNK_CHAR_BUDGET, // arm (C) over the per-chunk budget
    ) as IncompleteChatRow[];
  const chatIds = new Set(rows.map(row => row.chatId));

  let failedRerenderable = 0;
  if (defaultProfileId) {
    const failed = db.prepare(SELECT_RERENDERABLE_FAILED_CHUNKS).all(defaultProfileId) as FailedChunkRow[];
    for (const row of failed) {
      if (!isRerenderableFailure(row)) continue;
      failedRerenderable++;
      chatIds.add(row.chatId);
    }
    logger.debug('FAILED conversation chunks judged for a re-render', {
      candidates: failed.length,
      rerenderable: failedRerenderable,
    });
  }

  logger.debug('Incomplete conversations found', {
    byQuery: rows.length,
    failedRerenderable,
    chats: chatIds.size,
  });
  return [...chatIds];
}

export interface ConversationRenderReconcileResult {
  /** Distinct chats found to be incomplete. */
  incompleteChats: number;
  /** New render jobs enqueued. */
  enqueued: number;
  /** Chats that already had a render job pending (deduped). */
  reused: number;
  /** Chats whose enqueue threw (logged, sweep continues). */
  failed: number;
}

interface IncompleteChatRow {
  chatId: string;
  userId: string;
  updatedAt: string | null;
}

/**
 * Scan for half-rendered / un-embedded conversations and re-enqueue a render
 * for each. Safe to call on every startup; idempotent and a no-op when every
 * conversation is already fully rendered and embedded.
 */
export async function reconcileConversationRendering(): Promise<ConversationRenderReconcileResult> {
  const result: ConversationRenderReconcileResult = {
    incompleteChats: 0,
    enqueued: 0,
    reused: 0,
    failed: 0,
  };

  let chatIds: string[];
  try {
    chatIds = await findIncompleteConversationChats();
  } catch (err) {
    logger.warn('Failed to scan for incomplete conversations; skipping reconciliation', {
      error: getErrorMessage(err),
    });
    return result;
  }

  result.incompleteChats = chatIds.length;
  if (chatIds.length === 0) {
    return result;
  }

  logger.info('Conversation render reconciliation: found incomplete conversations', {
    count: chatIds.length,
  });

  for (const chatId of chatIds) {
    try {
      const { isNew } = await enqueueConversationRender({ chatId }, { lane: 'backfill' });
      if (isNew) {
        result.enqueued++;
      } else {
        result.reused++;
      }
    } catch (err) {
      result.failed++;
      logger.warn('Failed to enqueue conversation render during reconciliation', {
        chatId,
        error: getErrorMessage(err),
      });
    }

    // Yield between enqueues so a large backlog can't hog the event loop while
    // the rest of startup is still settling.
    await new Promise(resolve => setImmediate(resolve));
  }

  logger.info('Conversation render reconciliation complete', {
    incompleteChats: result.incompleteChats,
    enqueued: result.enqueued,
    reused: result.reused,
    failed: result.failed,
  });

  return result;
}
