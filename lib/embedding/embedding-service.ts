/**
 * Embedding Service
 *
 * Provides text embedding functionality using configured embedding profiles.
 * Delegates to provider plugins for actual embedding generation.
 * Supports OpenAI, Ollama, OpenRouter, and built-in TF-IDF providers with
 * fallback to text search heuristics when embedding is not available.
 */

import { logger } from '@/lib/logger'
import { getRepositories } from '@/lib/repositories/factory'
import { providerRegistry } from '@/lib/plugins/provider-registry'
import { ensurePluginsLoaded } from '@/lib/plugins/ensure-loaded'
import { isLocalEmbeddingProvider } from '@quilltap/plugin-sdk'
import { providerAcceptsApiKey } from '@/lib/llm/api-key-support'
import { embeddingProfileBase } from '@/lib/profiles/kind-descriptors'
import { describeKeyFailure, resolveProfileApiKey } from '@/lib/profiles/resolve-api-key'
import type { EmbeddingProfile } from '@/lib/schemas/types'
import { trackActivity } from '@/lib/background-jobs/activity-registry'
import { processSingleton } from '@/lib/utils/process-singleton'
import { QUERY_STOP_WORDS } from '@/lib/text/stop-words'
import { getErrorMessage, toError } from '@/lib/error-utils'
import { DomainError } from '@/lib/domain-error'
import { isDatabaseUnavailableError, isUnreadableError } from '@/lib/database/repository-errors'

/**
 * Result of an embedding operation.
 *
 * The embedding is always a unit vector (L2-normalised) so downstream cosine
 * similarity reduces to a single dot product. Stored as Float32Array for
 * compact memory and fast iteration.
 */
export interface EmbeddingResult {
  /** The embedding vector — unit-length Float32Array */
  embedding: Float32Array
  /** The model used */
  model: string
  /** Number of dimensions */
  dimensions: number
  /** Provider used */
  provider: string
}

/**
 * Fallback search result when embedding is not available
 */
export interface FallbackSearchResult {
  /** Whether embedding was used */
  usedEmbedding: false
  /** Keywords extracted from the text */
  keywords: string[]
  /** Exact phrases found */
  exactPhrases: string[]
}

/**
 * The text could not be embedded: no profile, no key, or a provider that
 * refused or did not answer. The message says which, and the person can act on
 * it, so it is a 400. A failed read of the database is never one of these.
 */
export class EmbeddingError extends DomainError {
  constructor(
    message: string,
    public readonly provider?: string,
    public readonly originalError?: Error
  ) {
    super(message, { status: 400, code: 'EMBEDDING_FAILED' })
    this.name = 'EmbeddingError'
  }
}

/**
 * There is nothing to embed with: no profile, or a profile without the key it
 * needs. Unlike a provider that does not answer, this does not pass by itself.
 */
export class EmbeddingNotSetUpError extends EmbeddingError {
  constructor(message: string, provider?: string) {
    super(message, provider)
    this.name = 'EmbeddingNotSetUpError'
  }
}

/**
 * Hard cap on the text length we'll send to an embedding provider. Local
 * Ollama models like qwen3-embedding refuse anything past their context
 * window with a 500, and even when they accept it, requests in the
 * 100KB+ range can park the queue for tens of seconds — long enough to
 * starve interactive memory recall on the chat path.
 */
export const EMBEDDING_MAX_CHARS = 128 * 1024

/**
 * Priority lane for embedding requests.
 *
 * - `interactive`: chat-path memory/scriptorium/help searches. Run immediately.
 * - `background`: re-index, dedup, and other queue-driven work. Yields to any
 *   pending interactive request so chat doesn't sit behind a backlog of
 *   bulk embedding work.
 *
 * The bottleneck is the embedding provider (Ollama serializes per loaded
 * model), not Node — so a worker thread wouldn't help. What helps is keeping
 * non-interactive callers from piling into the queue while a chat is waiting.
 */
export type EmbeddingPriority = 'interactive' | 'background'

/** Per-call options for {@link generateEmbeddingForUser}. */
export interface EmbeddingCallOptions {
  priority?: EmbeddingPriority
  /**
   * What a lexical (BUILTIN, TF-IDF) profile embeds instead of `text`. Memory
   * writers pass `lexicalEmbeddingTextFor(memory)` — the memory without its
   * anchor line (builtin-tfidf-memory-tuning §2). Ignored by every other
   * provider; absent, the BUILTIN path embeds `text`.
   */
  lexicalText?: string
  /**
   * Embed under the named profile or not at all. Without it, a `profileId`
   * that names no stored profile falls back to the default profile, which an
   * interactive caller (a search, a recall) wants. An embedding job does not:
   * its vector is stored and stamped as the named profile's, so a job whose
   * profile is gone must never embed (or fail) under another one.
   */
  strictProfile?: boolean
}

/** Per-call options for {@link generateEmbedding}. */
export interface GenerateEmbeddingOptions extends Pick<EmbeddingCallOptions, 'lexicalText'> {
  /**
   * The API key, already resolved by the caller (the provider door's probe
   * resolves it through `resolveProviderTarget`). Absent, the profile's own
   * stored key is read.
   */
  resolvedApiKey?: string
}

/** Interactive embeddings in flight, process-wide so every bundle copy of this module agrees (bug 235). */
const interactive = processSingleton('embedding.interactivePending', () => ({ pending: 0 }))

async function waitForInteractiveQuiet(): Promise<void> {
  while (interactive.pending > 0) {
    await new Promise<void>(resolve => setTimeout(resolve, 50))
  }
}

/**
 * Get the default embedding profile for a user
 */
export async function getDefaultEmbeddingProfile(): Promise<EmbeddingProfile | null> {
  const repos = getRepositories()
  return repos.embeddingProfiles.findDefault()
}

/**
 * Get an embedding profile by ID
 */
export async function getEmbeddingProfile(profileId: string): Promise<EmbeddingProfile | null> {
  const repos = getRepositories()
  return repos.embeddingProfiles.findById(profileId)
}

/**
 * The key an embedding profile names, from the door every kind of profile
 * asks; `''` when it names none or the one it names is gone.
 *
 * @throws EmbeddingNotSetUpError when the key is switched off
 */
async function readNamedKey(profile: EmbeddingProfile): Promise<string> {
  if (!profile.apiKeyId) return ''
  const key = await resolveProfileApiKey(getRepositories(), profile, embeddingProfileBase)
  if (key.ok) return key.apiKey
  if (key.reason === 'key-off') throw new EmbeddingNotSetUpError(describeKeyFailure(key), profile.provider)
  return ''
}

/**
 * Generate an embedding using an API-based provider (OpenAI, Ollama, OpenRouter)
 */
async function generateApiEmbedding(
  text: string,
  profile: EmbeddingProfile,
  resolvedApiKey?: string
): Promise<EmbeddingResult> {
  const providerName = profile.provider

  await ensurePluginsLoaded()

  // Get the embedding provider from the registry
  const embeddingProvider = providerRegistry.createEmbeddingProvider(providerName, profile.baseUrl || undefined)

  // A provider that requires a key must have one. A provider that merely
  // accepts one (a llama-server behind --api-key) sends the key the profile
  // names; a named key that is gone fails rather than going out
  // unauthenticated. Ollama neither requires nor accepts one.
  let apiKey = ''
  const plugin = providerRegistry.getProvider(providerName)
  const keyRequired = plugin?.config.requiresApiKey === true
  // A caller that has already resolved the key (the provider door's probe,
  // through `resolveProviderTarget`) passes it; otherwise the profile's own
  // stored key is read here.
  const keyNamed = resolvedApiKey !== undefined ? !!resolvedApiKey : !!profile.apiKeyId
  const keyOffered = keyNamed && !!plugin && providerAcceptsApiKey(plugin.config)

  if (keyRequired || keyOffered) {
    apiKey = resolvedApiKey !== undefined ? resolvedApiKey : await readNamedKey(profile)
    if (!apiKey) throw new EmbeddingNotSetUpError(`No API key found for ${providerName} embedding profile`, providerName)
    logger.debug('[Embedding] Resolved API key for embedding profile', { provider: providerName, required: keyRequired })
  }

  // This is an API-based provider
  if (isLocalEmbeddingProvider(embeddingProvider)) {
    throw new EmbeddingError(
      `Provider ${providerName} returned a local embedding provider but API provider was expected`,
      providerName
    )
  }

  const result = await embeddingProvider.generateEmbedding(
    text,
    profile.modelName,
    apiKey,
    { dimensions: profile.dimensions || undefined }
  )

  const embedding = applyEmbeddingProfile(result.embedding, profile)

  return {
    embedding,
    model: result.model,
    dimensions: embedding.length,
    provider: providerName,
  }
}

/**
 * Generate an embedding for text using the built-in TF-IDF provider
 */
async function generateBuiltinEmbedding(
  text: string,
  profile: EmbeddingProfile,
  lexicalText?: string
): Promise<EmbeddingResult> {
  const repos = getRepositories()


  // Get the stored vocabulary for this profile
  const vocabulary = await repos.tfidfVocabularies.findByProfileId(profile.id)

  if (!vocabulary) {
    throw new EmbeddingError(
      'Built-in embedding profile not yet fitted. ' +
      'Please wait for the vocabulary to be built from your memories.',
      'BUILTIN'
    )
  }

  try {
    await ensurePluginsLoaded()

    // Get the local embedding provider from the registry
    const embeddingProvider = providerRegistry.createEmbeddingProvider('BUILTIN')

    if (!isLocalEmbeddingProvider(embeddingProvider)) {
      throw new EmbeddingError(
        'BUILTIN provider did not return a local embedding provider',
        'BUILTIN'
      )
    }

    // Load the saved state
    embeddingProvider.loadState({
      vocabulary: JSON.parse(vocabulary.vocabulary),
      idf: JSON.parse(vocabulary.idf),
      avgDocLength: vocabulary.avgDocLength,
      vocabularySize: vocabulary.vocabularySize,
      includeBigrams: vocabulary.includeBigrams,
      fittedAt: vocabulary.fittedAt,
    })

    // A memory writer hands over its lexical text — the memory without its
    // anchor line (`lexicalEmbeddingTextFor`) — and that is what a bag of
    // words embeds; any other text is embedded as given.
    if (lexicalText !== undefined) {
      logger.debug('[Embedding] BUILTIN embed: using the caller\'s lexical text', {
        context: 'generateBuiltinEmbedding',
        profileId: profile.id,
        textChars: text.length,
        lexicalChars: lexicalText.length,
      })
    }
    const result = embeddingProvider.generateEmbedding(lexicalText ?? text)

    const embedding = applyEmbeddingProfile(result.embedding, profile)

    return {
      embedding,
      model: result.model,
      dimensions: embedding.length,
      provider: 'BUILTIN',
    }
  } catch (error) {
    if (error instanceof EmbeddingError) {
      throw error
    }
    throw new EmbeddingError(
      `Built-in embedding failed: ${getErrorMessage(error)}`,
      'BUILTIN',
      toError(error)
    )
  }
}

/**
 * Generate an embedding for text using the specified profile.
 *
 * Whatever goes wrong with the provider or its plugin is an
 * {@link EmbeddingError}. A failed read of the database (the key, the
 * vocabulary) is not: it keeps its own class, which the API answers as a 503.
 */
export async function generateEmbedding(
  text: string,
  profile: EmbeddingProfile,
  opts: GenerateEmbeddingOptions = {}
): Promise<EmbeddingResult> {
  try {
    // Built-in provider has special handling for vocabulary state
    if (profile.provider === 'BUILTIN') {
      return await generateBuiltinEmbedding(text, profile, opts.lexicalText)
    }

    // All other providers use the API-based flow
    return await generateApiEmbedding(text, profile, opts.resolvedApiKey)
  } catch (error) {
    if (error instanceof EmbeddingError || isUnreadableError(error) || isDatabaseUnavailableError(error)) {
      throw error
    }
    logger.debug('[Embedding] The embedding provider failed', {
      context: 'generateEmbedding',
      provider: profile.provider,
      profileId: profile.id,
      error: getErrorMessage(error),
    })
    throw new EmbeddingError(
      `Embedding failed for provider ${profile.provider}: ${getErrorMessage(error)}`,
      profile.provider,
      toError(error)
    )
  }
}

/**
 * Generate an embedding for text using the user's default profile.
 *
 * Honors a priority lane (default `'interactive'`): background callers should
 * pass `{ priority: 'background' }` so they yield to any chat-path embedding
 * work in flight. See `EmbeddingPriority` for the why.
 */
export async function generateEmbeddingForUser(
  text: string,
  profileId?: string,
  opts: EmbeddingCallOptions = {}
): Promise<EmbeddingResult> {
  // Lights the "Emb" chip for the whole call, including the wait for
  // interactive quiet — an embedding minted to answer a search counts as much
  // as one minted by an indexing job. Re-entrant by kind, so an embedding job
  // is not counted twice.
  return trackActivity('embedding', () => runEmbeddingForUser(text, profileId, opts))
}

async function runEmbeddingForUser(
  text: string,
  profileId?: string,
  opts: EmbeddingCallOptions = {}
): Promise<EmbeddingResult> {
  const priority = opts.priority ?? 'interactive'

  if (priority === 'background') {
    await waitForInteractiveQuiet()
  } else {
    interactive.pending++
  }

  try {
    let profile: EmbeddingProfile | null = null
    let profileSource = 'default'

    if (profileId) {
      profile = await getEmbeddingProfile(profileId)
      if (profile) {
        profileSource = 'explicit'
      }
    }

    if (!profile && opts.strictProfile) {
      logger.debug('[Embedding] Named embedding profile not found; strict caller, no fallback', {
        context: 'runEmbeddingForUser',
        profileId: profileId ?? null,
      })
      throw new EmbeddingError(`Embedding profile ${profileId ?? '(none named)'} not found`)
    }

    if (!profile) {
      profile = await getDefaultEmbeddingProfile()
      profileSource = profileId ? 'default (explicit not found)' : 'default'
    }

    if (!profile) {
      throw new EmbeddingNotSetUpError('No embedding profile configured')
    }

    return await generateEmbedding(text, profile, { lexicalText: opts.lexicalText })
  } finally {
    if (priority === 'interactive') {
      interactive.pending--
    }
  }
}

/**
 * Extract keywords and phrases from text for fallback search
 * This is used when embedding is not available
 */
export function extractSearchTerms(text: string): FallbackSearchResult {
  // Extract exact phrases (quoted strings)
  const phraseMatches = text.match(/"[^"]+"/g) || []
  const exactPhrases = phraseMatches.map(p => p.replace(/"/g, ''))

  // Remove quoted phrases from text for keyword extraction
  let cleanText = text
  for (const phrase of phraseMatches) {
    cleanText = cleanText.replace(phrase, '')
  }

  // Extract keywords (words longer than 2 chars, not query stop words)
  const words = cleanText
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter(word => word.length > 2 && !QUERY_STOP_WORDS.has(word))

  // Remove duplicates and sort by length (longer words often more meaningful)
  const keywords = [...new Set(words)].sort((a, b) => b.length - a.length)

  return {
    usedEmbedding: false,
    keywords,
    exactPhrases,
  }
}

/**
 * Normalise a vector in place to unit length (L2). If the vector is all zeros,
 * it is returned unchanged. Accepts either Float32Array or number[] input;
 * always returns Float32Array.
 *
 * All embeddings produced by `generateEmbeddingForUser` and stored by the
 * `normalize-embeddings-unit-vectors-v1` migration are unit vectors, which
 * lets `cosineSimilarity` skip norm computation.
 */
export function normalizeVector(v: Float32Array): Float32Array {
  let norm = 0
  for (let i = 0; i < v.length; i++) {
    norm += v[i] * v[i]
  }
  if (norm === 0) return v
  const inv = 1 / Math.sqrt(norm)
  for (let i = 0; i < v.length; i++) {
    v[i] = v[i] * inv
  }
  return v
}

/**
 * The unit-length mean of a set of embeddings — one vector standing for the
 * whole of which they are the parts.
 *
 * Help documents are embedded this way: a long page cannot be sent to the
 * provider in one piece (every embedding model has an input ceiling, some as
 * low as 512 tokens), but its section chunks always can, and the normalised
 * centroid of their vectors ranks the page by its overall subject much as a
 * single whole-text vector would. Returns null for an empty set; throws if the
 * vectors disagree on dimension, which would make the average meaningless.
 */
export function averageEmbeddings(vectors: ReadonlyArray<Float32Array>): Float32Array | null {
  if (vectors.length === 0) return null
  const dims = vectors[0].length
  const sum = new Float32Array(dims)
  for (const v of vectors) {
    if (v.length !== dims) {
      throw new Error(`Cannot average embeddings of differing dimension (${dims} vs ${v.length})`)
    }
    for (let i = 0; i < dims; i++) {
      sum[i] += v[i]
    }
  }
  return normalizeVector(sum)
}

/**
 * Convert an arbitrary embedding (number[] or Float32Array) to a fresh
 * unit-length Float32Array. Does not mutate the input.
 */
function toUnitVector(v: ArrayLike<number>): Float32Array {
  const out = v instanceof Float32Array ? new Float32Array(v) : new Float32Array(Array.from(v))
  return normalizeVector(out)
}

/**
 * Apply an embedding profile's storage policy to a raw provider vector:
 * optional Matryoshka slice followed by optional L2 normalisation. Returns a
 * fresh Float32Array — never mutates the input.
 *
 * - If `profile.truncateToDimensions` is set and the raw vector is longer,
 *   the first N components are kept (Matryoshka property).
 * - If `profile.normalizeL2` is true (default), the result is unit-length.
 *
 * Insert-time and query-time paths both call this helper so they cannot drift.
 */
export function applyEmbeddingProfile(
  v: ArrayLike<number>,
  profile: Pick<EmbeddingProfile, 'truncateToDimensions' | 'normalizeL2'>
): Float32Array {
  const target = profile.truncateToDimensions ?? null
  const source = v instanceof Float32Array ? v : new Float32Array(Array.from(v))
  const sliceLen = target !== null && target < source.length ? target : source.length

  // Always produce a fresh Float32Array so callers can keep / mutate it freely.
  const out = new Float32Array(sliceLen)
  for (let i = 0; i < sliceLen; i++) out[i] = source[i]

  // normalizeL2 defaults to true — the field is only ever explicitly false for
  // niche cases where downstream code wants raw magnitudes.
  if (profile.normalizeL2 !== false) {
    return normalizeVector(out)
  }
  return out
}

/**
 * Error thrown when two embeddings being compared have different dimensions.
 * Almost always means the active embedding profile's truncate/dimensions
 * setting has drifted from the on-disk corpus — re-apply the profile to
 * migrate.
 */
export class EmbeddingDimensionMismatchError extends Error {
  constructor(
    public readonly queryLength: number,
    public readonly storedLength: number,
    public readonly context?: string,
  ) {
    super(
      `Embedding dimension mismatch${context ? ` (${context})` : ''}: ` +
      `query is ${queryLength}-d, stored is ${storedLength}-d. ` +
      `The active embedding profile differs from the on-disk corpus. ` +
      `Re-apply the embedding profile to migrate stored vectors.`
    )
    this.name = 'EmbeddingDimensionMismatchError'
  }
}

/**
 * Assert that two embeddings share the same dimensionality. Throws an
 * EmbeddingDimensionMismatchError with diagnostic context on mismatch — fail
 * fast at search entry rather than letting cosineSimilarity throw mid-iteration.
 */
export function assertEmbeddingDimensionsMatch(
  query: ArrayLike<number>,
  stored: ArrayLike<number>,
  context?: string,
): void {
  if (query.length !== stored.length) {
    throw new EmbeddingDimensionMismatchError(query.length, stored.length, context)
  }
}

/**
 * Calculate cosine similarity between two embedding vectors.
 *
 * Assumes both inputs are unit-length (guaranteed by `generateEmbeddingForUser`
 * and the `normalize-embeddings-unit-vectors-v1` migration), so the result is
 * just the dot product. Accepts any ArrayLike<number>; Float32Array is
 * preferred for speed and memory.
 */
export function cosineSimilarity(a: ArrayLike<number>, b: ArrayLike<number>): number {
  if (a.length !== b.length) {
    throw new EmbeddingDimensionMismatchError(a.length, b.length)
  }

  let dotProduct = 0
  for (let i = 0; i < a.length; i++) {
    dotProduct += a[i] * b[i]
  }

  return dotProduct
}

/**
 * Calculate text similarity score using keyword/phrase matching
 * Returns a score between 0 and 1
 */
export function textSimilarity(
  searchTerms: FallbackSearchResult,
  targetText: string
): number {
  const lowerTarget = targetText.toLowerCase()
  let score = 0
  let maxScore = 0

  // Exact phrase matches are worth more (3 points each)
  for (const phrase of searchTerms.exactPhrases) {
    maxScore += 3
    if (lowerTarget.includes(phrase.toLowerCase())) {
      score += 3
    }
  }

  // Keyword matches (1 point each, up to max of keyword count)
  const keywordMatches = searchTerms.keywords.filter(kw =>
    lowerTarget.includes(kw)
  ).length
  const keywordScore = Math.min(keywordMatches, searchTerms.keywords.length)
  score += keywordScore
  maxScore += searchTerms.keywords.length

  if (maxScore === 0) return 0
  return score / maxScore
}

/**
 * Check if embedding is available for a user
 */
export async function isEmbeddingAvailable(): Promise<boolean> {
  const profile = await getDefaultEmbeddingProfile()
  return profile !== null
}

/**
 * Invalidate all embeddings for a profile
 * Marks all embedding statuses as PENDING so they will be re-embedded
 *
 * @param profileId The embedding profile ID
 * @returns Number of embeddings invalidated
 */
export async function invalidateAllEmbeddings(
  profileId: string
): Promise<number> {
  const repos = getRepositories()

  logger.info('Invalidating all embeddings for profile', {
    context: 'embedding-service.invalidateAllEmbeddings',
    profileId,
  })

  // Mark all embedding statuses as PENDING
  const invalidatedCount = await repos.embeddingStatus.markAllPendingByProfileId(profileId)

  logger.info('Embeddings invalidated', {
    context: 'embedding-service.invalidateAllEmbeddings',
    profileId,
    invalidatedCount,
  })

  return invalidatedCount
}
