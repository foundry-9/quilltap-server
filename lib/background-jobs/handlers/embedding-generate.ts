/**
 * Embedding Generate Job Handler
 *
 * Handles EMBEDDING_GENERATE background jobs by generating an embedding
 * for a single entity (memory) using the configured embedding profile.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import { EMBEDDING_MAX_CHARS, averageEmbeddings, generateEmbeddingForUser } from '@/lib/embedding/embedding-service';
import { invalidateMountPoint } from '@/lib/mount-index/mount-chunk-cache';
import { askToEmbed, dropVectorsOfClosedChunks, settleStatusOfDeclinedChunk } from '@/lib/mount-index/chunks-to-embed';
import { requireMountIndexDb } from '@/lib/database/backends/sqlite/mount-index-guard';
import { buildHelpDocChunks, helpChunkEmbeddingText } from '@/lib/help/help-doc-chunking';
import { embeddedMemoryHash, embeddedTextHash } from '@/lib/database/embedded-text-hash';
import { conversationChunkEmbeddingText } from '@/lib/scriptorium/chunk-embedding-text';
import { isEmbeddingProfileReady } from '@/lib/embedding/profile-readiness';
import { logger } from '@/lib/logger';
import { embeddingTextFor, lexicalEmbeddingTextFor } from '@/lib/memory/index-store';
import { storeMemoryVector } from '@/lib/memory/index-store/store-vector';
import { refreshMemoryTimeZone } from '@/lib/memory/time/calendar-refresh';
import { enqueueEmbeddingGenerate, type EmbeddingGeneratePayload } from '../queue-service';
import { laneOfJob } from '../job-lanes';
import { JobNoLongerClaimedError } from '../job-claim';
import { embeddingFailureKind } from '@/lib/embedding/failure-kind';
import { embeddingProfileLacksKey } from '@/lib/embedding/profile-key';
import { getErrorMessage } from '@/lib/error-utils';

type EmbeddingEntityType = 'MEMORY' | 'CONVERSATION_CHUNK' | 'HELP_DOC' | 'MOUNT_CHUNK';

/**
 * Whether retrying the exact same input will fail again (`embeddingFailureKind`).
 * Such jobs are marked failed and dropped, not retried to DEAD: tens of
 * thousands of DEAD EMBEDDING_GENERATE rows had accumulated from the same
 * over-context, NaN and dimension-mismatch inputs retried three times each.
 */
function wouldFailAgain(message: string): boolean {
  return embeddingFailureKind(message) === 'permanent';
}

/**
 * Mark the entity as failed when this job will not try it again: at once for a
 * failure that would come back, and on the last attempt of one that might not.
 * An earlier attempt leaves the row as it is, since its retry is on the way.
 * The start-up repairs tell the two kinds apart by the stored error, and take
 * up the second again (`listUnembeddableIds`).
 */
async function markIfFinal(
  entityType: EmbeddingEntityType,
  payload: EmbeddingGeneratePayload,
  job: BackgroundJob,
  repos: ReturnType<typeof getRepositories>,
  errorMessage: string,
): Promise<void> {
  if (!wouldFailAgain(errorMessage) && job.attempts < job.maxAttempts) {
    logger.debug('[EmbeddingGenerate] Not marked as failed: the job has attempts left', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      entityType,
      entityId: payload.entityId,
      attempt: job.attempts,
      maxAttempts: job.maxAttempts,
    });
    return;
  }
  await repos.embeddingStatus.markAsFailed(entityType, payload.entityId, payload.profileId, errorMessage);
}

/**
 * Guard against content that can never be embedded successfully — either
 * empty/whitespace-only (which makes some models, notably Ollama's
 * qwen3-embedding, emit NaN vectors and 500) or oversize. Returns true if the
 * entity was skipped (and the caller should bail without throwing — we don't
 * want the queue to retry something deterministically unembeddable, which is
 * how tens of thousands of DEAD jobs accumulate). Returns false if the caller
 * should proceed with embedding.
 */
async function skipIfOversize(
  text: string,
  entityType: EmbeddingEntityType,
  payload: EmbeddingGeneratePayload,
  job: BackgroundJob,
  repos: ReturnType<typeof getRepositories>,
  extraLog: Record<string, unknown> = {}
): Promise<boolean> {
  // Empty/whitespace-only input is deterministically unembeddable and is a
  // known trigger for NaN embeddings on some providers. Skip without retry.
  if (text.trim().length === 0) {
    const reason = 'Empty input — nothing to embed';
    logger.warn('[EmbeddingGenerate] Skipping empty entity', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      entityType,
      entityId: payload.entityId,
      ...extraLog,
    });
    await repos.embeddingStatus.markAsFailed(entityType, payload.entityId, payload.profileId, reason);
    return true;
  }

  if (text.length <= EMBEDDING_MAX_CHARS) return false;

  const reason = `Oversize: ${text.length} chars exceeds ${EMBEDDING_MAX_CHARS}-char cap`;
  logger.warn('[EmbeddingGenerate] Skipping oversize entity', {
    context: 'handleEmbeddingGenerate',
    jobId: job.id,
    entityType,
    entityId: payload.entityId,
    textLength: text.length,
    maxChars: EMBEDDING_MAX_CHARS,
    ...extraLog,
  });
  await repos.embeddingStatus.markAsFailed(entityType, payload.entityId, payload.profileId, reason);
  return true;
}

/**
 * Handle an embedding generate job
 */
export async function handleEmbeddingGenerate(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as EmbeddingGeneratePayload;
  const repos = getRepositories();

  // An unfitted Built-in profile can embed nothing yet. That is "not yet", not
  // a failure: complete quietly without marking the row FAILED, so the job is
  // not retried to DEAD. The first fit enqueues a full reindex.
  const profile = await repos.embeddingProfiles.findById(payload.profileId);

  // A job whose profile no longer exists is stale: a replace-mode restore
  // deleted the profile it was queued for (a fresh instance's start-up help-doc
  // jobs against its own Built-in profile, say). Its work belongs to whatever
  // reindex the new profile set queued, never to another profile, so complete
  // it quietly — no FAILED status row, no retry, no fallback to the default.
  if (!profile) {
    logger.debug('[EmbeddingGenerate] Skipped: the job\'s embedding profile no longer exists', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      entityType: payload.entityType,
      entityId: payload.entityId,
      profileId: payload.profileId,
    });
    return;
  }

  if (!(await isEmbeddingProfileReady(profile, repos))) {
    logger.debug('[EmbeddingGenerate] Deferred: Built-in profile not fitted yet', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      entityType: payload.entityType,
      entityId: payload.entityId,
      profileId: payload.profileId,
    });
    return;
  }

  // A profile that needs an API key and has none can only fail, and a
  // failure here would be retried to DEAD (#648): after a restore into another
  // instance every embedding job did exactly that. The job puts itself back in
  // the queue held instead (one info line), and saving a key releases it
  // (`releaseEmbeddingJobsAwaitingKey`). The new job is a buffered create, so
  // a later enqueue in this job sees it (the child's queued-job overlay).
  if (await embeddingProfileLacksKey(repos, profile)) {
    const requeued = await enqueueEmbeddingGenerate(payload, { held: true, lane: laneOfJob(job) });
    logger.debug('[EmbeddingGenerate] Profile has no API key; the job waits held for one', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      heldJobId: requeued.jobId,
      newlyHeld: requeued.isNew,
      entityType: payload.entityType,
      entityId: payload.entityId,
      profileId: payload.profileId,
    });
    return;
  }

  // Route to entity-specific handler
  if (payload.entityType === 'HELP_DOC') {
    // The width this profile's vectors are stored at, where the profile states
    // one (the same figure the dimension reconcile and the partial reindex
    // compare against). The Built-in profile states none.
    const declared = profile.truncateToDimensions ?? profile.dimensions ?? null;
    const declaredWidth = declared && declared > 0 ? declared : null;
    return handleHelpDocEmbedding(job, payload, repos, declaredWidth);
  }

  if (payload.entityType === 'CONVERSATION_CHUNK') {
    return handleConversationChunkEmbedding(job, payload, repos);
  }

  if (payload.entityType === 'MOUNT_CHUNK') {
    return handleMountChunkEmbedding(job, payload, repos);
  }

  if (payload.entityType !== 'MEMORY') {
    throw new Error(`Unsupported entity type: ${payload.entityType}`);
  }

  // Get the memory
  const memory = await repos.memories.findById(payload.entityId);
  if (!memory) {
    logger.warn('[EmbeddingGenerate] Memory not found', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      memoryId: payload.entityId,
    });
    // The memory was retired before the job ran: its status row goes too.
    // `markAsFailed` upserts, and would re-create a row for a memory that no
    // longer exists (#702).
    await repos.embeddingStatus.deleteByEntity('MEMORY', payload.entityId);
    return;
  }

  try {
    // Generate embedding using the specified profile. The text goes through
    // the one builder the gate and create paths use, anchor line included —
    // an inline `summary\n\ncontent` here stripped date/place from every row
    // on each reindex (bug 204).
    // The anchor date renders on the instance's memory calendar; the job
    // child's zone cache starts cold, so resolve it before building the text.
    const memoryTimeZone = await refreshMemoryTimeZone();
    const textToEmbed = embeddingTextFor(memory, memoryTimeZone);
    logger.debug('[EmbeddingGenerate] Built memory embedding text', {
      context: 'handleEmbeddingGenerate',
      memoryId: memory.id,
      textLength: textToEmbed.length,
    });
    if (await skipIfOversize(textToEmbed, 'MEMORY', payload, job, repos, {
      memoryId: memory.id,
      characterId: memory.characterId,
    })) {
      return;
    }
    const embeddingResult = await generateEmbeddingForUser(
      textToEmbed,
      payload.profileId,
      { priority: 'background', strictProfile: true, lexicalText: lexicalEmbeddingTextFor(memory) }
    );

    // Row and index in the parent, at once. Conditional on the memory being
    // unchanged since it was read: an edit or a reinforcement during the
    // provider call writes the vector of its own text, which this one must not
    // replace (#907).
    const stored = await storeMemoryVector({
      characterId: memory.characterId,
      memoryId: memory.id,
      embedding: embeddingResult.embedding,
      expectedTextHash: embeddedMemoryHash(memory),
    });
    if (!stored) {
      logger.info('[EmbeddingGenerate] Memory changed or went while it was being embedded; vector not stored, status left as it is', {
        context: 'handleEmbeddingGenerate',
        jobId: job.id,
        memoryId: memory.id,
        characterId: memory.characterId,
      });
      return;
    }

    // Only a vector that landed counts as embedded.
    await repos.embeddingStatus.markAsEmbedded('MEMORY', payload.entityId, payload.profileId);

    logger.info('[EmbeddingGenerate] Embedding generated successfully', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      memoryId: memory.id,
      characterId: memory.characterId,
      dimensions: embeddingResult.dimensions,
    });
  } catch (error) {
    // The job was cancelled, handed back or taken over: that says nothing about the text.
    if (error instanceof JobNoLongerClaimedError) throw error;
    const errorMessage = getErrorMessage(error);

    await markIfFinal('MEMORY', payload, job, repos, errorMessage);

    if (wouldFailAgain(errorMessage)) {
      logger.warn('[EmbeddingGenerate] Permanent embedding error — marked failed, skipping retry', {
        context: 'handleEmbeddingGenerate',
        jobId: job.id,
        memoryId: payload.entityId,
        error: errorMessage,
      });
      return;
    }

    logger.error('[EmbeddingGenerate] Failed to generate embedding', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      memoryId: payload.entityId,
      error: errorMessage,
    });

    throw error;
  }
}

/**
 * Handle embedding generation for a conversation chunk (Scriptorium)
 * Uses the same embedding infrastructure as memories but stores
 * the embedding directly on the chunk row (Float32 BLOB, same format).
 */
async function handleConversationChunkEmbedding(
  job: BackgroundJob,
  payload: EmbeddingGeneratePayload,
  repos: ReturnType<typeof getRepositories>
): Promise<void> {
  const chunk = await repos.conversationChunks.findById(payload.entityId);
  if (!chunk) {
    logger.warn('[EmbeddingGenerate] Conversation chunk not found', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      chunkId: payload.entityId,
      chatId: payload.chatId,
    });
    // The chunk went with its chat or a re-render: its status row goes too
    // rather than standing as PENDING or FAILED forever (#699).
    await repos.embeddingStatus.deleteByEntity('CONVERSATION_CHUNK', payload.entityId);
    return;
  }

  try {
    // The room's view, never the stored text as such: the stored chunk keeps
    // every message for the operator, but its vector must not encode one that is
    // left out of the room's text (`isLeftOutOfRoomText`, #698). A chunk made
    // only of those has nothing to embed; whatever
    // vector it carries from before is dropped, and the empty-input guard
    // below marks it failed so the reconciles leave it be.
    const { text: textToEmbed, leftOut } = await conversationChunkEmbeddingText(chunk);
    logger.debug('[EmbeddingGenerate] Built conversation chunk embedding text', {
      context: 'handleEmbeddingGenerate',
      chunkId: chunk.id,
      chatId: payload.chatId,
      leftOut,
      textLength: textToEmbed.length,
    });
    if (textToEmbed.trim().length === 0 && chunk.embedding != null) {
      await repos.conversationChunks.clearEmbedding(chunk.id, {
        expectedTextHash: embeddedTextHash(chunk.content),
      });
    }
    if (await skipIfOversize(textToEmbed, 'CONVERSATION_CHUNK', payload, job, repos, {
      chunkId: chunk.id,
      chatId: payload.chatId,
    })) {
      return;
    }
    const embeddingResult = await generateEmbeddingForUser(
      textToEmbed,
      payload.profileId,
      { priority: 'background', strictProfile: true }
    );

    // Store embedding directly on the chunk (same Float32 BLOB format as memories)
    // Conditional on the stored text being unchanged since it was read (the
    // embedded text is derived from it): a re-render between the read and the
    // parent's replay must not get the old vector.
    await repos.conversationChunks.updateEmbedding(chunk.id, embeddingResult.embedding, {
      expectedTextHash: embeddedTextHash(chunk.content),
    });

    await repos.embeddingStatus.markAsEmbedded('CONVERSATION_CHUNK', payload.entityId, payload.profileId);

    logger.info('[EmbeddingGenerate] Conversation chunk embedding generated', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      chunkId: chunk.id,
      chatId: payload.chatId,
      interchangeIndex: chunk.interchangeIndex,
      dimensions: embeddingResult.dimensions,
    });
  } catch (error) {
    const errorMessage = getErrorMessage(error);

    await markIfFinal('CONVERSATION_CHUNK', payload, job, repos, errorMessage);

    if (wouldFailAgain(errorMessage)) {
      logger.warn('[EmbeddingGenerate] Permanent embedding error — marked failed, skipping retry', {
        context: 'handleEmbeddingGenerate',
        jobId: job.id,
        chunkId: payload.entityId,
        chatId: payload.chatId,
        error: errorMessage,
      });
      return;
    }

    logger.error('[EmbeddingGenerate] Failed to generate conversation chunk embedding', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      chunkId: payload.entityId,
      chatId: payload.chatId,
      error: errorMessage,
    });

    throw error;
  }
}

/** One section of a help doc as the embedding pass sees it. */
interface HelpDocSection {
  /** Stored chunk row id; absent for a slice made on the fly (no rows yet). */
  id?: string;
  chunkIndex: number;
  heading: string | null;
  content: string;
  embedding: Float32Array | null;
}

/**
 * Give every section of a help document a vector, and return them.
 *
 * Sections are the stored `help_doc_chunks` rows. When a doc has none yet (a
 * sync whose slicing has not landed), it is sliced here in memory so the
 * document still gets a vector; those slices are not persisted — the next sync
 * or backfill writes the rows.
 *
 * A stored vector is reused, which makes a retry cheap: rows are recreated with
 * null embeddings whenever the doc's content changes and a full reindex clears
 * them, so a populated vector is current for its text. A stored vector whose
 * width differs from the profile's stated one (`declaredWidth`), or from a
 * freshly generated one, belongs to an earlier profile and is re-embedded
 * rather than averaged in. The stated width matters when every section still
 * holds an earlier profile's vector and nothing is freshly generated to compare
 * with: the partial reindex that repairs a width mismatch (after a restore, or
 * at start-up) clears nothing, and without it the page kept its old vectors.
 *
 * A single section's failure is logged and skipped; the rest still stand for
 * the document. If every section fails, the last error is thrown so the job's
 * permanent/transient handling decides what happens next. Transient failures
 * are counted separately so the caller can retry the doc (#457).
 *
 * Vectors are collected in memory rather than re-read: in the job child the
 * `updateEmbedding` writes are buffered, and a read would not see them.
 */
async function embedHelpDocSections(
  job: BackgroundJob,
  payload: EmbeddingGeneratePayload,
  repos: ReturnType<typeof getRepositories>,
  doc: { id: string; title: string; content: string },
  declaredWidth: number | null
): Promise<{
  vectors: Float32Array[];
  embedded: number;
  reused: number;
  failed: number;
  /** Sections that failed with an error a retry could clear (a 5xx, a timeout). */
  transientFailed: number;
  lastTransientError: unknown;
}> {
  const stored = await repos.helpDocChunks.findByDocId(doc.id);
  // A stored vector is kept only at the width the profile states, when it
  // states one; one of any other width was made under an earlier profile.
  const reusable = (embedding: Float32Array | null | undefined): embedding is Float32Array =>
    !!embedding && embedding.length > 0 && (declaredWidth === null || embedding.length === declaredWidth);
  const storedOfAnotherWidth = stored.filter(
    chunk => !!chunk.embedding && chunk.embedding.length > 0 && !reusable(chunk.embedding)
  ).length;
  const sections: HelpDocSection[] = stored.length > 0
    ? stored.map(chunk => ({
      id: chunk.id,
      chunkIndex: chunk.chunkIndex,
      heading: chunk.heading ?? null,
      content: chunk.content,
      embedding: reusable(chunk.embedding) ? chunk.embedding : null,
    }))
    : buildHelpDocChunks(doc.content).map(draft => ({ ...draft, embedding: null }));

  logger.debug('[EmbeddingGenerate] Embedding help doc sections', {
    context: 'handleEmbeddingGenerate',
    jobId: job.id,
    docId: doc.id,
    sections: sections.length,
    storedRows: stored.length,
    declaredWidth,
    storedOfAnotherWidth,
  });

  let embedded = 0;
  let failed = 0;
  let transientFailed = 0;
  let lastError: unknown = null;
  let lastTransientError: unknown = null;

  const embedSection = async (section: HelpDocSection): Promise<void> => {
    const text = helpChunkEmbeddingText(doc.title, section.heading, section.content);
    if (text.trim().length === 0) {
      return;
    }
    try {
      const result = await generateEmbeddingForUser(
        text,
        payload.profileId,
        { priority: 'background', strictProfile: true }
      );
      section.embedding = result.embedding;
      if (section.id) {
        await repos.helpDocChunks.updateEmbedding(section.id, result.embedding);
      }
      embedded++;
    } catch (error) {
      failed++;
      lastError = error;
      section.embedding = null;
      const message = getErrorMessage(error);
      const permanent = wouldFailAgain(message);
      if (!permanent) {
        transientFailed++;
        lastTransientError = error;
      }
      logger.warn('[EmbeddingGenerate] Help doc section embedding failed', {
        context: 'handleEmbeddingGenerate',
        jobId: job.id,
        docId: doc.id,
        chunkId: section.id,
        chunkIndex: section.chunkIndex,
        permanent,
        error: message,
      });
    }
  };

  const reusedAtStart = new Set(sections.filter(s => s.embedding));
  for (const section of sections) {
    if (!section.embedding) {
      await embedSection(section);
    }
  }

  // Settle on the current profile's width: that of any fresh vector, else of
  // the first reused one. Reused vectors of another width are re-embedded.
  const fresh = sections.find(s => s.embedding && !reusedAtStart.has(s));
  const width = (fresh ?? sections.find(s => s.embedding))?.embedding?.length;
  if (width !== undefined) {
    for (const section of sections) {
      if (section.embedding && section.embedding.length !== width) {
        reusedAtStart.delete(section);
        await embedSection(section);
      }
    }
  }

  const vectors = sections
    .map(s => s.embedding)
    .filter((v): v is Float32Array => !!v && v.length === width);

  if (vectors.length === 0 && lastError) {
    throw lastError;
  }

  return {
    vectors,
    embedded,
    reused: [...reusedAtStart].filter(s => s.embedding).length,
    failed,
    transientFailed,
    lastTransientError,
  };
}

/**
 * Handle embedding generation for a help document.
 *
 * The document's own vector is the normalised mean of its section vectors
 * ({@link averageEmbeddings}), never an embedding of the whole text. A help
 * page can run past any provider's input ceiling — `chat-settings.md` passed
 * OpenAI's 8,192 tokens and was left with no vector at all, and so invisible
 * to `help_search` (bug 168) — while a section never can. Both vectors are
 * stored on the parent process's connection via the same buffered writes as
 * before (Float32 BLOB, same format as memories).
 */
async function handleHelpDocEmbedding(
  job: BackgroundJob,
  payload: EmbeddingGeneratePayload,
  repos: ReturnType<typeof getRepositories>,
  declaredWidth: number | null
): Promise<void> {
  const doc = await repos.helpDocs.findById(payload.entityId);
  if (!doc) {
    logger.warn('[EmbeddingGenerate] Help doc not found', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      docId: payload.entityId,
    });
    // The page was dropped from the help set: its status row goes with it
    // rather than an upserted FAILED row standing for good (#702).
    await repos.embeddingStatus.deleteByEntity('HELP_DOC', payload.entityId);
    return;
  }

  try {
    const sections = await embedHelpDocSections(job, payload, repos, doc, declaredWidth);

    // #457: a section lost to a transient error (one 502 during a re-embed)
    // would otherwise stay unembedded until the next full reindex, quietly
    // missing from help search. While the job has attempts left, fail it so
    // the queue retries the whole doc with backoff — throwing discards this
    // attempt's buffered writes, so nothing half-done lands. On the last
    // attempt the sections that did embed are kept, as before.
    if (sections.transientFailed > 0 && job.attempts < job.maxAttempts) {
      const cause = sections.lastTransientError;
      logger.info('[EmbeddingGenerate] Help doc sections failed transiently — retrying the doc', {
        context: 'handleEmbeddingGenerate',
        jobId: job.id,
        docId: doc.id,
        sectionsFailed: sections.transientFailed,
        attempt: job.attempts,
        maxAttempts: job.maxAttempts,
      });
      throw cause instanceof Error
        ? cause
        : new Error(`Help doc section embedding failed: ${String(cause)}`);
    }

    const docEmbedding = averageEmbeddings(sections.vectors);

    if (!docEmbedding) {
      // No section had any text — the same deterministic dead end as an empty
      // memory, so it is marked failed without a retry.
      logger.warn('[EmbeddingGenerate] Skipping empty entity', {
        context: 'handleEmbeddingGenerate',
        jobId: job.id,
        entityType: 'HELP_DOC',
        entityId: doc.id,
        title: doc.title,
      });
      await repos.embeddingStatus.markAsFailed('HELP_DOC', payload.entityId, payload.profileId, 'Empty input — nothing to embed');
      return;
    }

    await repos.helpDocs.updateEmbedding(doc.id, docEmbedding);

    await repos.embeddingStatus.markAsEmbedded('HELP_DOC', payload.entityId, payload.profileId);

    logger.info('[EmbeddingGenerate] Help doc embedding generated', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      docId: doc.id,
      title: doc.title,
      dimensions: docEmbedding.length,
      sectionsAveraged: sections.vectors.length,
      sectionsEmbedded: sections.embedded,
      sectionsReused: sections.reused,
      sectionsFailed: sections.failed,
    });
  } catch (error) {
    const errorMessage = getErrorMessage(error);

    await markIfFinal('HELP_DOC', payload, job, repos, errorMessage);

    if (wouldFailAgain(errorMessage)) {
      logger.warn('[EmbeddingGenerate] Permanent embedding error — marked failed, skipping retry', {
        context: 'handleEmbeddingGenerate',
        jobId: job.id,
        docId: payload.entityId,
        error: errorMessage,
      });
      return;
    }

    logger.error('[EmbeddingGenerate] Failed to generate help doc embedding', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      docId: payload.entityId,
      error: errorMessage,
    });

    throw error;
  }
}

/**
 * Handle embedding generation for a document mount chunk.
 * Uses the same embedding infrastructure as conversation chunks but stores
 * the embedding on the mount chunk row in the mount index database.
 *
 * The rule (`askToEmbed`) is asked before the provider is called and again before
 * the vector is stored. When the answer is no, the job completes without a call or
 * without storing. Only a chunk of a file the index says is closed loses the vector
 * it has. When the rule cannot be asked the job fails, and is tried again like any
 * other. A store whose folder is away is a no and not a failure: another attempt
 * would find it away too, and the passes leave the store out until it is back.
 */
async function handleMountChunkEmbedding(
  job: BackgroundJob,
  payload: EmbeddingGeneratePayload,
  repos: ReturnType<typeof getRepositories>
): Promise<void> {
  // `findById` answers null on a read failure as well as on absence. With the
  // mount index unopened or degraded, "not found" would drop a live chunk's
  // status row and complete the job without embedding it; throw instead so the
  // job is retried.
  requireMountIndexDb();
  const readAt = new Date().toISOString();
  const chunk = await repos.docMountChunks.findById(payload.entityId);
  if (!chunk) {
    logger.warn('[EmbeddingGenerate] Mount chunk not found', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      chunkId: payload.entityId,
    });
    // The chunk was retired (a re-chunk or a removal): its status row goes
    // with it rather than standing as a FAILED row forever (#624).
    await repos.embeddingStatus.deleteByEntity('MOUNT_CHUNK', payload.entityId);
    return;
  }

  const leftWithoutVector = async (): Promise<boolean> => {
    const answer = await askToEmbed(chunk);
    if (answer === 'open') return false;
    logger.info('[EmbeddingGenerate] Completed with no vector made: the chunk may not have one', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      chunkId: chunk.id,
      mountPointId: chunk.mountPointId,
      answer,
    });
    if (answer === 'closed') await dropVectorsOfClosedChunks([chunk], readAt);
    else await settleStatusOfDeclinedChunk(chunk.id);
    return true;
  };

  try {
    if (await leftWithoutVector()) return;
    if (await skipIfOversize(chunk.content, 'MOUNT_CHUNK', payload, job, repos, {
      chunkId: chunk.id,
      mountPointId: chunk.mountPointId,
    })) {
      return;
    }
    const embeddingResult = await generateEmbeddingForUser(
      chunk.content,
      payload.profileId,
      { priority: 'background', strictProfile: true }
    );

    // The answer that counts for the vector is the one at the time it is stored.
    if (await leftWithoutVector()) return;

    // Conditional on the text still being what was embedded (see above).
    await repos.docMountChunks.updateEmbedding(chunk.id, embeddingResult.embedding, {
      expectedTextHash: embeddedTextHash(chunk.content),
    });

    // Invalidate the in-memory cache for this mount point so the next
    // document search reloads fresh chunks.
    invalidateMountPoint(chunk.mountPointId);

    await repos.embeddingStatus.markAsEmbedded('MOUNT_CHUNK', payload.entityId, payload.profileId);

    logger.info('[EmbeddingGenerate] Mount chunk embedding generated', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      chunkId: chunk.id,
      mountPointId: chunk.mountPointId,
      dimensions: embeddingResult.dimensions,
    });
  } catch (error) {
    const errorMessage = getErrorMessage(error);

    await markIfFinal('MOUNT_CHUNK', payload, job, repos, errorMessage);

    if (wouldFailAgain(errorMessage)) {
      logger.warn('[EmbeddingGenerate] Permanent embedding error — marked failed, skipping retry', {
        context: 'handleEmbeddingGenerate',
        jobId: job.id,
        chunkId: payload.entityId,
        error: errorMessage,
      });
      return;
    }

    logger.error('[EmbeddingGenerate] Failed to generate mount chunk embedding', {
      context: 'handleEmbeddingGenerate',
      jobId: job.id,
      chunkId: payload.entityId,
      error: errorMessage,
    });

    throw error;
  }
}
