/**
 * Compression Cache Service
 * Async Pre-Compression Feature
 *
 * Manages cached compression results to avoid blocking message sends.
 * After an LLM response is received, compression is triggered asynchronously
 * and cached for the next message. When the next message is sent:
 * - If compression is ready in memory, use it immediately
 * - If compression is in-flight, use the stored one before it
 * - If no in-memory cache, try to load from database
 * - If no database cache, fall back to synchronous compression
 *
 * Cache is persisted to the database so it survives server restarts.
 *
 * An entry is used only while the lines it covers read as they did when it was
 * made (`endOfCovered`), so no writer of chat lines has to withdraw one.
 */

import { logger } from '@/lib/logger'
import { createKeyedLock } from '@/lib/utils/keyed-lock'
import { processSingleton } from '@/lib/utils/process-singleton'
import {
  ContextCompressionResult,
  ContextCompressionOptions,
  applyContextCompression,
  CompressibleMessage,
  coverageOf,
  endOfCovered,
  type CompressionCoverage,
  type UsableCompression,
} from '@/lib/chat/context/compression'
import { loadSpeakerNames, seatNamesLabel } from '@/lib/chat/speaker-names'
import { toError } from '@/lib/error-utils'
import { publicErrorMessage } from '@/lib/public-error-text'
import { runStoppable } from '@/lib/process/stoppable-runs'
import { MODEL_ROUTE_PREFERENCES, getInstanceSettings } from '@/lib/instance-settings'
import { buildCheapLLMConfig, getCheapLLMProvider } from '@/lib/llm/cheap-llm'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import type { ChatMetadataBase, ConnectionProfile } from '@/lib/schemas/types'

/**
 * Build cache key — per-participant in multi-char chats, per-chat in single-char
 */
function cacheKey(chatId: string, participantId?: string): string {
  return participantId ? `${chatId}:${participantId}` : chatId
}

/**
 * Persisted cache entry stored in database
 * Excludes promises since they can't be serialized
 */
export interface PersistedCompressionCache extends CompressionCoverage {
  /** The compression result */
  result: ContextCompressionResult
  /** Message count when compression was computed */
  messageCount: number
  /** Timestamp when the cache was created */
  createdAt: number
  /** System prompt hash to detect changes */
  systemPromptHash: string
  /**
   * What the seat could read when this was made (`SeatConversation.scope`).
   * Absent on a summary from before 5.0, which was made from the whole
   * transcript, whispers to other seats included; such a one is never used.
   */
  scope?: string
}

/** An entry as the column holds it: one stored before 5.1 does not say what it covers. */
type StoredCompressionCache = Omit<PersistedCompressionCache, keyof CompressionCoverage> & Partial<CompressionCoverage>

/**
 * In-memory cache entry (includes promise for in-flight compression)
 */
interface CompressionCacheEntry extends CompressionCoverage {
  /** The compression result (if completed) */
  result?: ContextCompressionResult
  /** Promise for in-flight compression */
  promise?: Promise<ContextCompressionResult>
  /** Message count when compression was computed */
  messageCount: number
  /** Timestamp when the cache was created */
  createdAt: number
  /** System prompt hash to detect changes */
  systemPromptHash: string
  /** What the seat could read when this was made (`SeatConversation.scope`) */
  scope: string
  /**
   * The later pass that took this one's place because the chat had grown.
   * Unset when the entry was dropped or found invalid instead.
   */
  supersededBy?: CompressionCacheEntry
}

/**
 * Options for triggering async pre-compression
 */
export interface AsyncCompressionOptions {
  chatId: string
  participantId?: string
  /** The seat's own conversation, and what it could read of the chat (`SeatConversation`). */
  messages: CompressibleMessage[]
  scope: string
  systemPrompt: string
  /** No model, no Concierge policy and no speaker names: the pass asks for them itself ({@link resolvePassRoute}). */
  compressionOptions: Omit<ContextCompressionOptions, 'selection' | 'conciergePolicy' | 'availableProfiles' | 'latency' | 'speakerNames'>
  route: PassRouteInput
}

/** What the choice of a pass's model starts from, beside the preferences. */
export interface PassRouteInput {
  chat: ChatMetadataBase
  connectionProfile: ConnectionProfile
  availableProfiles: ConnectionProfile[]
  /** The seat the summary is for. */
  seatId: string
}

/**
 * The model of one pass, the Concierge's policy for it, and the names of those who speak. The pass is
 * background work and asks for itself: a turn goes on with the default of a
 * damaged preference, and its copy would send the chat to a model nobody chose.
 * Throws while one of them is damaged or cannot be read.
 */
async function resolvePassRoute(
  input: PassRouteInput,
  characterName: string,
): Promise<Pick<ContextCompressionOptions, 'selection' | 'conciergePolicy' | 'availableProfiles' | 'speakerNames' | 'characterName'>> {
  const { chat, connectionProfile, availableProfiles, seatId } = input
  const speakerNames = await loadSpeakerNames(chat)
  const preferences = await getInstanceSettings({ require: MODEL_ROUTE_PREFERENCES })
  const selection = getCheapLLMProvider(connectionProfile, buildCheapLLMConfig(preferences), availableProfiles)
  logger.debug('[CompressionCache] Chose the model of a pre-compression', {
    chatId: chat.id,
    provider: selection.provider,
    model: selection.modelName,
  })
  return {
    selection, conciergePolicy: resolveConciergeSettings(preferences, chat), availableProfiles,
    speakerNames, characterName: seatNamesLabel(speakerNames, seatId, characterName),
  }
}

// In-memory cache for compression results (fast path)
// Key: cacheKey(chatId, participantId) = "chatId" for single-char or "chatId:participantId" for multi-char
// Value: CompressionCacheEntry
// One per process: the finalizer that fills it and the routes and maintenance
// that clear it may run through different bundle copies of this module.
const compressionCache = processSingleton(
  'chat-message.compression-cache.entries',
  () => new Map<string, CompressionCacheEntry>(),
)

// Per-chat persistence lock. Serializes load-modify-save of `chat.compressionCache`
// so two finalizers writing different participantId keys can't clobber each other.
// Parent-process only — child handlers never call persistToDatabase/clearFromDatabase.
const persistLock = createKeyedLock('chat-message.compression-cache.persist')

/**
 * Serialize a load-modify-save block on `chat.compressionCache` for a given chat.
 *
 * The cache is a JSON object keyed by participantId. In a multi-character chat,
 * two finalizers can race: each reads `chat.compressionCache`, sets its own
 * participant's entry, and writes back the whole field. Whichever writes second
 * wins and silently erases the other participant's entry. This chains all writes
 * for a given chatId through a single promise so reads always see the latest
 * persisted state.
 *
 * @internal exported for tests
 */
export function withPersistLock<T>(chatId: string, fn: () => Promise<T>): Promise<T> {
  return persistLock(chatId, fn)
}

/**
 * Simple hash function for system prompt change detection
 */
export function hashString(str: string): string {
  let hash = 0
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i)
    hash = ((hash << 5) - hash) + char
    hash = hash & hash // Convert to 32bit integer
  }
  return hash.toString(16)
}

/**
 * Where the lines an entry covers end in the seat's conversation as it stands, or
 * null when the entry is not to be used. There is no TTL, and lines added since do
 * not matter: they are sent word for word after the summary.
 *
 * An entry is not used when:
 * - it was made when the seat could read other rows than it can now (`scope`)
 * - the system prompt changed (only when the caller gives a hash)
 * - it is more than 50 messages behind, so that its summary would be a small part
 * - a line it covers was edited, replaced, deleted, added or given to another speaker,
 *   or no line would be left to send after it (`endOfCovered`)
 */
function coveredEndOf(
  entry: Pick<StoredCompressionCache, 'messageCount' | 'systemPromptHash' | 'scope' | keyof CompressionCoverage>,
  messages: readonly CompressibleMessage[],
  currentScope: string,
  currentSystemPromptHash?: string
): number | null {
  if (entry.scope !== currentScope) {
    logger.debug('[CompressionCache] Stored compression was made under another reading of the chat; not used', {
      storedScope: entry.scope ?? null,
      currentScope,
    })
    return null
  }

  if (currentSystemPromptHash && entry.systemPromptHash !== currentSystemPromptHash) {
    return null
  }

  if (messages.length - entry.messageCount > 50) {
    return null
  }

  const end = endOfCovered(messages, entry)
  if (end === null) {
    logger.debug('[CompressionCache] The lines a compression covers are not as they were; not used', {
      messageCount: messages.length,
      cachedMessageCount: entry.messageCount,
      coveredCount: entry.coveredCount ?? null,
    })
  }
  return end
}

/**
 * Save compression result to database
 * Fire and forget - errors are logged but don't block
 */
async function persistToDatabase(
  chatId: string,
  participantId: string | undefined,
  entry: PersistedCompressionCache
): Promise<void> {
  // Serialize against other writers on this chat — otherwise concurrent
  // finalizers for different participants will load the same snapshot, each
  // add their own participantId key, and the second write erases the first.
  return withPersistLock(chatId, async () => {
    try {
      // Dynamic import to avoid circular dependencies. Must use the factory so
      // child-process callers go through the buffered-write proxy; the raw
      // `@/lib/database/repositories` module would throw "attempt to write a
      // readonly database" against the child's readonly SQLCipher connection.
      const { getRepositories } = await import('@/lib/repositories/factory')
      const repos = getRepositories()

      if (participantId) {
        // Multi-character chat: store as Record<participantId, cache>
        const chat = await repos.chats.findById(chatId)
        const existingCache = (chat?.compressionCache || {}) as Record<string, PersistedCompressionCache>
        existingCache[participantId] = entry
        await repos.chats.update(chatId, {
          compressionCache: existingCache as unknown as Record<string, unknown>,
        })
      } else {
        // Single-character chat: store directly (backward compatible)
        await repos.chats.update(chatId, {
          compressionCache: entry as unknown as Record<string, unknown>,
        })
      }
    } catch (error) {
      logger.error('[CompressionCache] Failed to persist to database', {
        chatId,
        participantId,
      }, toError(error))
      // Don't throw - persistence failure shouldn't break the flow
    }
  })
}

/**
 * The entry a chat's stored `compressionCache` holds for this seat, or null when
 * it has none that is well formed.
 */
function storedEntryOf(stored: unknown, participantId?: string): StoredCompressionCache | null {
  if (!stored) {
    return null
  }

  const record = stored as Record<string, StoredCompressionCache | undefined>
  let entry: StoredCompressionCache | undefined
  if (participantId) {
    // Multi-character chat: read from Record<participantId, cache>
    entry = record[participantId]
  } else if (!('result' in record) && record['_default']) {
    // Single-character chat, stored under a '_default' key
    entry = record['_default']
  } else {
    // Single-character chat, stored directly
    entry = stored as StoredCompressionCache
  }

  // Validate the structure
  if (!entry?.result || typeof entry.messageCount !== 'number' || !entry.systemPromptHash) {
    return null
  }

  return entry
}

/**
 * Are these two reads of the same stored summary? Each read of the chat parses
 * a new object, so they are compared by what they were made from.
 */
function isSameStoredEntry(a: StoredCompressionCache, b: StoredCompressionCache): boolean {
  return a.createdAt === b.createdAt
    && a.messageCount === b.messageCount
    && a.systemPromptHash === b.systemPromptHash
    && a.scope === b.scope
    && a.coveredDigest === b.coveredDigest
}

/**
 * Load compression result from database
 */
async function loadFromDatabase(chatId: string, participantId?: string): Promise<StoredCompressionCache | null> {
  try {
    // Dynamic import to avoid circular dependencies. See persistToDatabase
    // above for why this must be the factory, not the raw module.
    const { getRepositories } = await import('@/lib/repositories/factory')
    const repos = getRepositories()

    const chat = await repos.chats.findById(chatId)
    return storedEntryOf(chat?.compressionCache, participantId)
  } catch (error) {
    logger.error('[CompressionCache] Failed to load from database', {
      chatId,
      participantId,
    }, toError(error))
    return null
  }
}

/**
 * Clear compression cache from database
 *
 * @param onlyIf - The stored entry the caller judged invalid. When given, nothing
 *   is cleared unless that entry is still the stored one: a pass may have stored
 *   a newer summary since the caller read it (#1070).
 */
async function clearFromDatabase(
  chatId: string,
  participantId?: string,
  onlyIf?: StoredCompressionCache
): Promise<void> {
  // Share the persist lock so a clear can't slip between a persist's read and
  // write (or vice versa). Otherwise a clear can wipe the field after a
  // concurrent persist has already merged its own entry into the snapshot.
  return withPersistLock(chatId, async () => {
    try {
      // Dynamic import to avoid circular dependencies. See persistToDatabase
      // above for why this must be the factory, not the raw module.
      const { getRepositories } = await import('@/lib/repositories/factory')
      const repos = getRepositories()

      // A single-character clear with nothing to compare needs no read
      const chat = participantId || onlyIf ? await repos.chats.findById(chatId) : null

      if (onlyIf) {
        const stored = storedEntryOf(chat?.compressionCache, participantId)
        if (!stored || !isSameStoredEntry(stored, onlyIf)) {
          logger.debug('[CompressionCache] Invalid stored compression was already replaced or removed; nothing cleared', {
            chatId,
            participantId,
            invalidMessageCount: onlyIf.messageCount,
            storedMessageCount: stored?.messageCount ?? null,
          })
          return
        }
        logger.debug('[CompressionCache] Clearing invalid stored compression', {
          chatId,
          participantId,
          messageCount: onlyIf.messageCount,
        })
      }

      if (participantId) {
        // Multi-character chat: delete specific participant key from record
        if (chat?.compressionCache) {
          const record = (chat.compressionCache as unknown as Record<string, PersistedCompressionCache>)
          delete record[participantId]
          const isEmpty = Object.keys(record).length === 0
          await repos.chats.update(chatId, {
            compressionCache: isEmpty ? null : (record as unknown as Record<string, unknown>),
          })
        }
      } else {
        // Single-character chat: clear entire field
        await repos.chats.update(chatId, {
          compressionCache: null,
        })
      }
    } catch (error) {
      logger.error('[CompressionCache] Failed to clear from database', {
        chatId,
        participantId,
      }, toError(error))
    }
  })
}

/**
 * May a pass that has just finished store its summary? Yes while its entry is
 * the cached one. A pass overtaken by later ones may too, under its own message
 * count, until one of them has a summary: otherwise a model slower than one
 * window of chat would never store any. Never once the entry was invalidated.
 */
function mayPersist(key: string, entry: CompressionCacheEntry): boolean {
  const current = compressionCache.get(key)
  let latest = entry
  while (latest !== current) {
    const next = latest.supersededBy
    if (!next || next.result?.compressionApplied) return false
    latest = next
  }
  return true
}

/**
 * Trigger async pre-compression for the next message
 * Called after an LLM response is received and saved
 */
export function triggerAsyncCompression(options: AsyncCompressionOptions): void {
  const { chatId, participantId, messages, scope, systemPrompt, compressionOptions, route } = options

  // Don't pre-compress if there aren't enough messages
  if (messages.length <= compressionOptions.windowSize) {
    return
  }

  const systemPromptHash = hashString(systemPrompt)
  const key = cacheKey(chatId, participantId)

  // Check if we already have a valid cache entry
  const existingEntry = compressionCache.get(key)
  const existingIsValid = !!existingEntry && coveredEndOf(existingEntry, messages, scope, systemPromptHash) !== null
  if (existingIsValid) {
    // Even if cache structure is valid, re-compress when enough new messages
    // have accumulated. Without this, the "dynamic window" grows unbounded
    // (effective window = windowSize + messagesSinceCache), defeating compression.
    const messagesSinceCache = messages.length - existingEntry.messageCount
    if (messagesSinceCache < compressionOptions.windowSize) {
      return
    }
    logger.info('[CompressionCache] Cache valid but stale, re-compressing to incorporate new messages', {
      chatId,
      participantId,
      cachedMessageCount: existingEntry.messageCount,
      currentMessageCount: messages.length,
      messagesSinceCache,
      windowSize: compressionOptions.windowSize,
    })
  }

  // Taken from the lines the pass is given, before it runs: a line changed
  // meanwhile leaves the finished summary behind.
  const coverage = coverageOf(messages, compressionOptions.windowSize)
  if (coverage.coveredCount === 0) {
    // A summary of nothing that lasts could never be used (`endOfCovered`)
    logger.debug('[CompressionCache] Only lines that a fresher copy replaces stand before the window; no pass started', {
      chatId,
      participantId,
      messageCount: messages.length,
    })
    return
  }

  logger.info('[CompressionCache] Starting async pre-compression', {
    chatId,
    participantId,
    messageCount: messages.length,
    coveredCount: coverage.coveredCount,
    windowSize: compressionOptions.windowSize,
  })

  // The pass writes its outcome only to this entry, never to whatever is under
  // the key when it finishes: by then a later pass may have taken its place, and
  // a summary must stay with the message count it was made from (#935).
  const entry: CompressionCacheEntry = {
    messageCount: messages.length,
    createdAt: Date.now(),
    systemPromptHash,
    scope,
    ...coverage,
  }
  if (existingIsValid) {
    // Set on a finished pass too: a failed one must not hide this pass from an
    // even older one that is still running
    existingEntry.supersededBy = entry
  }
  compressionCache.set(key, entry)

  // Create the compression promise using an async helper function
  // This avoids unhandled promise rejections by catching all errors
  const runCompression = async (): Promise<ContextCompressionResult> => {
    let passRoute: Awaited<ReturnType<typeof resolvePassRoute>>
    try {
      passRoute = await resolvePassRoute(route, compressionOptions.characterName)
    } catch (error) {
      logger.error('[CompressionCache] Could not choose the model of a pre-compression, or name its speakers; the chat is sent to none', {
        chatId,
        participantId,
      }, toError(error))
      // As if it had not begun: what was cached stays in use, and the next
      // reply asks again instead of finding a pass that did not apply.
      if (compressionCache.get(key) === entry) {
        if (existingIsValid) {
          delete existingEntry.supersededBy
          compressionCache.set(key, existingEntry)
        } else {
          compressionCache.delete(key)
        }
      }
      return { compressionApplied: false, warnings: [`Compression failed: ${publicErrorMessage(error)}`] }
    }

    try {
      const result = await applyContextCompression(
        messages,
        systemPrompt,
        // Nobody is waiting: this runs after the turn has already been
        // delivered, to be ready for the next one. A budget that clears the
        // measured p99 costs nothing here and is the difference between a
        // compressed next turn and a permanently lost pass (bug 107).
        { ...compressionOptions, ...passRoute, latency: 'background' }
      )

      entry.result = result
      delete entry.promise

      logger.info('[CompressionCache] Async pre-compression completed', {
        chatId,
        participantId,
        compressionApplied: result.compressionApplied,
        savings: result.compressionDetails?.totalSavings,
      })

      if (compressionCache.get(key) !== entry) {
        logger.debug('[CompressionCache] Pass was superseded or invalidated while it ran', {
          chatId,
          participantId,
          messageCount: entry.messageCount,
          currentMessageCount: compressionCache.get(key)?.messageCount ?? null,
          willPersist: result.compressionApplied && mayPersist(key, entry),
        })
      }

      // Persist to database; a failure does not fail the compression
      if (result.compressionApplied && mayPersist(key, entry)) {
        const persistedEntry: PersistedCompressionCache = {
          result,
          messageCount: messages.length,
          createdAt: Date.now(),
          systemPromptHash,
          scope,
          ...coverage,
        }
        await persistToDatabase(chatId, participantId, persistedEntry).catch(() => {
          // Already logged in persistToDatabase
        })
      }

      return result
    } catch (error) {
      logger.error('[CompressionCache] Async pre-compression failed', {
        chatId,
        participantId,
      }, toError(error))

      // Return a "not applied" result instead of throwing
      // This ensures the promise resolves, avoiding unhandled rejections
      const failureResult: ContextCompressionResult = {
        compressionApplied: false,
        warnings: [`Compression failed: ${publicErrorMessage(error)}`],
      }

      // Update the entry with the failure result instead of deleting it
      entry.result = failureResult
      delete entry.promise

      return failureResult
    }
  }

  // A run of its own, so a lock stops its model call and waits for its write.
  // One refused by a lock reads as any other pass that did not apply.
  entry.promise = runStoppable('chat-compression', runCompression)
    .catch((error: unknown): ContextCompressionResult => {
      if (compressionCache.get(key) === entry) {
        compressionCache.delete(key)
      }
      return { compressionApplied: false, warnings: [`Compression failed: ${publicErrorMessage(error)}`] }
    })
}

/**
 * Result from getCachedCompression with metadata
 */
export interface CachedCompressionResponse extends UsableCompression {
  /** Message count when this compression was computed */
  cachedMessageCount: number
  /** Whether this is a fallback to older cache (async wasn't ready) */
  isFallback: boolean
}

/**
 * Get cached compression result, preferring speed over waiting for in-flight compression
 *
 * Checks in this order:
 * 1. In-memory cache with completed result (fastest)
 * 2. Database cache / previous result (fallback when async not ready)
 * 3. Returns undefined (caller should do sync compression)
 *
 * IMPORTANT: This function does NOT wait for in-flight compression. Instead, it
 * falls back to the previous compression result (from database) to avoid blocking.
 * This trades more tokens (larger effective window) for faster response time.
 *
 * @param chatId - The chat ID
 * @param messages - The seat's conversation as it stands (`SeatConversation.messages`, excluding the new user message)
 * @param scope - What the seat may read of the chat now (`SeatConversation.scope`)
 * @param participantId - Participant ID for multi-character chats (optional)
 * @param currentSystemPromptHash - Hash of the current system prompt (optional, for validation)
 * @returns Cached compression response with metadata, or undefined if not available
 */
export async function getCachedCompression(
  chatId: string,
  messages: readonly CompressibleMessage[],
  scope: string,
  participantId?: string,
  currentSystemPromptHash?: string
): Promise<CachedCompressionResponse | undefined> {
  // 1. Check in-memory cache first (fastest path)
  const key = cacheKey(chatId, participantId)
  const memoryEntry = compressionCache.get(key)

  if (memoryEntry) {
    const coveredCount = coveredEndOf(memoryEntry, messages, scope, currentSystemPromptHash)
    if (coveredCount === null) {
      compressionCache.delete(key)
    } else {
      // In-memory entry is valid
      if (memoryEntry.result) {
        logger.info('[CompressionCache] Using in-memory cached compression result', {
          chatId,
          messageCount: messages.length,
          cachedMessageCount: memoryEntry.messageCount,
          coveredCount,
        })
        return {
          result: memoryEntry.result,
          cachedMessageCount: memoryEntry.messageCount,
          coveredCount,
          isFallback: false,
        }
      }

      // 2. If compression is in-flight, DON'T wait - fall back to database instead
      // This trades more tokens (larger window) for faster response
      if (memoryEntry.promise) {
        logger.info('[CompressionCache] Async compression in-flight, checking for fallback cache', {
          chatId,
        })
        // Fall through to database check
      }
    }
  }

  // 3. Check database cache (survives restarts, also serves as fallback)
  const dbEntry = await loadFromDatabase(chatId, participantId)

  if (dbEntry) {
    // Validate the database entry
    const coveredCount = coveredEndOf(dbEntry, messages, scope, currentSystemPromptHash)
    if (coveredCount !== null) {
      // Determine if this is a fallback (async was in-flight but we're using older cache)
      const isFallback = !!(memoryEntry?.promise && !memoryEntry.result)

      logger.info('[CompressionCache] Using database cached compression result', {
        chatId,
        messageCount: messages.length,
        cachedMessageCount: dbEntry.messageCount,
        coveredCount,
        cacheAge: Date.now() - dbEntry.createdAt,
        isFallback,
      })

      // Only populate the in-memory cache if nothing is there: a pass may have
      // been in flight already, or have started during the database read
      if (!compressionCache.has(key)) {
        compressionCache.set(key, {
          result: dbEntry.result,
          messageCount: dbEntry.messageCount,
          createdAt: dbEntry.createdAt,
          systemPromptHash: dbEntry.systemPromptHash,
          scope,
          // `endOfCovered` answers only for an entry that has both
          coveredCount: dbEntry.coveredCount!,
          coveredDigest: dbEntry.coveredDigest!,
        })
      }

      return {
        result: dbEntry.result,
        cachedMessageCount: dbEntry.messageCount,
        coveredCount,
        isFallback,
      }
    } else {
      // Clear the invalid entry, but not a summary stored since it was read
      clearFromDatabase(chatId, participantId, dbEntry).catch(() => {
        // Already logged
      })
    }
  }

  // 4. No valid cache found
  return undefined
}

/**
 * Invalidate cache for a chat (both in-memory and database)
 * Called when:
 * - Full context is requested (bypass compression)
 * - Settings change
 * - Chat is deleted
 *
 * @param chatId - The chat ID
 * @param participantId - Optional participant ID. If provided, only that participant's cache is invalidated.
 *                        If not provided, all caches for the chat are invalidated.
 */
export function invalidateCompressionCache(chatId: string, participantId?: string): void {
  if (participantId) {
    // Invalidate specific participant cache
    const key = cacheKey(chatId, participantId)
    if (compressionCache.has(key)) {
      compressionCache.delete(key)
    }
    // Clear from database too (fire and forget)
    clearFromDatabase(chatId, participantId).catch(() => {
      // Already logged
    })
  } else {
    // Invalidate all participant caches for this chat
    const key = chatId
    if (compressionCache.has(key)) {
      compressionCache.delete(key)
    }
    // Delete all per-participant keys for this chat
    const keysToDelete: string[] = []
    const allKeys = Array.from(compressionCache.keys())
    for (const mapKey of allKeys) {
      if (mapKey.startsWith(`${chatId}:`)) {
        keysToDelete.push(mapKey)
      }
    }
    for (const key of keysToDelete) {
      compressionCache.delete(key)
    }
    // Clear from database too (fire and forget)
    clearFromDatabase(chatId).catch(() => {
      // Already logged
    })
  }
}

/**
 * Drop a chat's in-memory compression-cache entries WITHOUT touching the
 * database. For callers that clear `chats.compressionCache` themselves via
 * raw SQL (the stale-chat maintenance sweep — a repo update would bump the
 * chat's `updatedAt`) but still need the in-process `Map` to stay consistent.
 */
export function dropInMemoryCompressionCache(chatId: string): void {
  compressionCache.delete(chatId)
  const allKeys = Array.from(compressionCache.keys())
  for (const mapKey of allKeys) {
    if (mapKey.startsWith(`${chatId}:`)) {
      compressionCache.delete(mapKey)
    }
  }
}

/**
 * Clear all in-memory cached compression results
 * Useful for testing or when settings change globally
 * Note: Does not clear database caches
 */
export function clearCompressionCache(): void {
  compressionCache.clear()
}

/**
 * Get cache statistics for debugging
 */
export function getCompressionCacheStats(): {
  size: number
  entries: Array<{
    cacheKey: string
    messageCount: number
    hasResult: boolean
    hasPromise: boolean
    ageMs: number
  }>
} {
  const entries: Array<{
    cacheKey: string
    messageCount: number
    hasResult: boolean
    hasPromise: boolean
    ageMs: number
  }> = []

  const now = Date.now()
  const allEntries = Array.from(compressionCache.entries())
  for (const [cacheKeyValue, entry] of allEntries) {
    entries.push({
      cacheKey: cacheKeyValue,
      messageCount: entry.messageCount,
      hasResult: !!entry.result,
      hasPromise: !!entry.promise,
      ageMs: now - entry.createdAt,
    })
  }

  return {
    size: compressionCache.size,
    entries,
  }
}
