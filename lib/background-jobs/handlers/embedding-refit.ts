/**
 * Embedding Refit Job Handler
 *
 * Handles EMBEDDING_REFIT background jobs by rebuilding the TF-IDF vocabulary
 * from all memories. This is needed when:
 * - A new BUILTIN embedding profile is created
 * - Memories are added/updated/deleted (debounced)
 * - User manually triggers a refit
 *
 * A corpus that could not be read whole is not fitted: the job fails and is
 * tried again, and the vocabulary from before stays. A single memory or help page
 * that is damaged is left out and named in the log. Nothing can embed it, so
 * waiting for it would keep the vocabulary old for good.
 *
 * After refit, triggers EMBEDDING_REINDEX_ALL to re-embed all memories, if the
 * profile is still the default one by then.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import { logger } from '@/lib/logger';
import { lexicalEmbeddingTextFor, LEXICAL_TEXT_SHAPE_VERSION } from '@/lib/memory/index-store';
import type { EmbeddingRefitPayload } from '../queue-service';
import { enqueueEmbeddingReindexAll } from '../queue-service';
import { isDefaultEmbeddingProfile } from '@/lib/embedding/default-profile';
import { getErrorMessage } from '@/lib/error-utils';

// Import the TF-IDF vectorizer from the plugin
// We dynamically require the plugin to avoid circular dependencies
async function getTfIdfVectorizer(): Promise<any> {
  try {
    // Try to load the plugin directly
    const plugin = await import('@/plugins/dist/qtap-plugin-builtin-embeddings');
    return plugin.TfIdfVectorizer;
  } catch (error) {
    logger.error('[EmbeddingRefit] Failed to load TF-IDF vectorizer', {
      context: 'getTfIdfVectorizer',
      error: getErrorMessage(error),
    });
    throw new Error('Built-in embedding plugin not available');
  }
}

/**
 * Handle an embedding refit job
 */
export async function handleEmbeddingRefit(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as EmbeddingRefitPayload;
  const repos = getRepositories();

  logger.info('[EmbeddingRefit] Starting vocabulary refit', {
    context: 'handleEmbeddingRefit',
    jobId: job.id,
    profileId: payload.profileId,
  });

  // Get the embedding profile
  const profile = await repos.embeddingProfiles.findById(payload.profileId);
  if (!profile) {
    throw new Error(`Embedding profile not found: ${payload.profileId}`);
  }

  // Verify this is a BUILTIN profile
  if (profile.provider !== 'BUILTIN') {
    logger.warn('[EmbeddingRefit] Profile is not BUILTIN, skipping refit', {
      context: 'handleEmbeddingRefit',
      jobId: job.id,
      profileId: payload.profileId,
      provider: profile.provider,
    });
    return;
  }

  // Every memory, by the characters that hold one: the same corpus the refit
  // policy counts (`assessBuiltinRefit`). Enumerating characters instead
  // would miss memories held by a character whose vault cannot be read, and a
  // refit the policy keeps asking for would never clear its reason.
  const characterIds = await repos.memories.findDistinctCharacterIds();
  const allMemories: import('@/lib/schemas/types').Memory[] = [];
  let damagedMemories = 0;
  for (const characterId of characterIds) {
    const every = await repos.memories.readEveryOfCharacter(characterId);
    for (const memory of every.rows) allMemories.push(memory);
    damagedMemories += every.skipped.length;
  }
  logger.debug('[EmbeddingRefit] Corpus gathered', {
    context: 'handleEmbeddingRefit',
    jobId: job.id,
    characters: characterIds.length,
    memories: allMemories.length,
    damagedMemories,
  });

  if (allMemories.length === 0) {
    logger.info('[EmbeddingRefit] No memories found, skipping refit', {
      context: 'handleEmbeddingRefit',
      jobId: job.id,
      profileId: payload.profileId,
    });
    return;
  }

  // Prepare documents for TF-IDF fitting: exactly the text the BUILTIN path
  // embeds for a memory — `lexicalEmbeddingTextFor`, the canonical text
  // (bug 204) without its anchor line, which every memory writer hands the
  // embedding service as `lexicalText` — so the vocabulary, IDF and average
  // length describe what is actually vectorised.
  const documents = allMemories.map(m => lexicalEmbeddingTextFor(m));

  // Include help docs in the corpus for better vocabulary coverage
  const helpDocs = await repos.helpDocs.readEvery();
  for (const doc of helpDocs.rows) {
    documents.push(`${doc.title}\n\n${doc.content}`);
  }
  logger.debug('[EmbeddingRefit] Help pages added to the corpus', {
    context: 'handleEmbeddingRefit',
    jobId: job.id,
    helpPages: helpDocs.rows.length,
    damagedHelpPages: helpDocs.skipped.length,
  });

  // Get TF-IDF vectorizer
  const TfIdfVectorizer = await getTfIdfVectorizer();
  const vectorizer = new TfIdfVectorizer(true); // Include bigrams

  // Fit the vocabulary on the corpus
  vectorizer.fitCorpus(documents);

  // Get the state for persistence
  const state = vectorizer.getState();
  if (!state) {
    throw new Error('Failed to get TF-IDF state after fitting');
  }

  // Save the vocabulary to the database
  await repos.tfidfVocabularies.upsertByProfileId(payload.profileId, {
    profileId: payload.profileId,
    vocabulary: JSON.stringify(state.vocabulary),
    idf: JSON.stringify(state.idf),
    avgDocLength: state.avgDocLength,
    vocabularySize: state.vocabularySize,
    includeBigrams: state.includeBigrams,
    fittedAt: state.fittedAt,
    textShapeVersion: LEXICAL_TEXT_SHAPE_VERSION,
  });

  logger.info('[EmbeddingRefit] Vocabulary fitted and saved', {
    context: 'handleEmbeddingRefit',
    jobId: job.id,
    profileId: payload.profileId,
    vocabularySize: state.vocabularySize,
    documentCount: documents.length,
    avgDocLength: state.avgDocLength.toFixed(2),
  });

  // Trigger reindex if requested
  if (payload.triggerReindex !== false) {
    // The default can change while the refit runs. Its own reindex is then the
    // one that counts; a later one for this profile would undo it.
    if (!(await isDefaultEmbeddingProfile(payload.profileId))) {
      logger.info('[EmbeddingRefit] The profile is not the default; vocabulary kept, no reindex queued', {
        context: 'handleEmbeddingRefit',
        jobId: job.id,
        profileId: payload.profileId,
      });
      return;
    }
    await enqueueEmbeddingReindexAll({ profileId: payload.profileId });

    logger.info('[EmbeddingRefit] Enqueued reindex job', {
      context: 'handleEmbeddingRefit',
      jobId: job.id,
      profileId: payload.profileId,
    });
  }
}
