/**
 * Conversation Chunk Search
 * Project Scriptorium Phase 2
 *
 * Semantic search across conversation chunks using cosine similarity
 * on pre-computed embeddings.
 */

import { cosineSimilarity } from '@/lib/embedding/embedding-service'
import {
  applyLiteralBoost,
  containsLiteralPhrase,
  getLiteralPhrase,
} from '@/lib/embedding/literal-boost'
import { getRepositories } from '@/lib/repositories/factory'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { renderChatConversation } from '@/lib/scriptorium/render-chat'
import { hasWhisperTargets } from '@/lib/schemas/chat.types'
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types'
import type { ConversationChunk } from '@/lib/schemas/scriptorium.types'

const logger = createServiceLogger('ConversationSearch')

export interface ConversationSearchResult {
  chunkId: string
  chatId: string
  conversationTitle: string
  interchangeIndex: number
  content: string
  participantNames: string[]
  score: number
}

export interface ConversationSearchOptions {
  /**
   * Character ID to scope search to conversations this character participates
   * in. Omit (together with `userId`) to scope operator-wide — see `userId`.
   */
  characterId?: string
  /**
   * Operator-wide scope: when set and no `characterId` is given, search across
   * EVERY chat owned by this user (the Brahma Console's character-less search).
   * Ignored when `characterId` is provided.
   */
  userId?: string
  limit?: number
  minScore?: number
  /**
   * Original query text. Required when `applyLiteralPhraseBoost` is set —
   * the embedding alone can't be substring-matched against chunk content.
   */
  query?: string
  /**
   * When true and the trimmed query is ≥ LITERAL_BOOST_MIN_PHRASE_LENGTH
   * characters, items whose chunk content contains the query verbatim
   * (case-insensitive) get their cosine score boosted halfway to 1.0
   * before minScore filtering and slicing.
   */
  applyLiteralPhraseBoost?: boolean
  /**
   * Restrict to these chats before scoring (intersected with the scope above).
   * Set by a caller with a time window, so the period's chats are searched
   * whole instead of filtered out of an all-time top-K.
   */
  chatIds?: ReadonlySet<string>
  /**
   * Whether the seat `seatId` heard `message` — the visibility rule for a
   * character's search (#692). The caller passes `filterWhisperMessages`, the
   * one rule; this layer may not import it. Omitted, a character hears only
   * the room: messages with no whisper targets.
   */
  seatHears?: (seatId: string, message: MessageEvent) => boolean
}

/**
 * Search conversation chunks by semantic similarity.
 *
 * Scoped to conversations the given character participates in.
 * Loads embedded chunks for those conversations, computes cosine similarity
 * against the query embedding, and returns ranked results with conversation titles.
 *
 * The stored chunks are the operator's view of a chat, whispers included. A
 * character's search returns each hit as the character's seat heard it
 * (`selectHeardHits`); the operator-wide search returns them as stored.
 */
export async function searchConversationChunks(
  queryEmbedding: Float32Array,
  options: ConversationSearchOptions
): Promise<ConversationSearchResult[]> {
  const repos = getRepositories()
  const limit = options.limit || 10
  const minScore = options.minScore ?? 0.3

  // Resolve the set of chats to search. A characterId scopes to that
  // character's conversations; otherwise an operator-wide userId scopes to
  // every chat the user owns (the Brahma Console's character-less search).
  const characterChats = options.characterId
    ? await repos.chats.findByCharacterId(options.characterId)
    : options.userId
      ? await repos.chats.findAll()
      : []
  const characterChatIds = new Set(
    characterChats.map(c => c.id).filter(id => !options.chatIds || options.chatIds.has(id)),
  )
  if (options.chatIds) {
    logger.debug('Conversation search restricted to window chats', {
      requested: options.chatIds.size,
      inScope: characterChatIds.size,
    })
  }

  if (characterChatIds.size === 0) {
    return []
  }

  // Load the embedded chunks of the in-scope chats only
  const allChunks = await repos.conversationChunks.findWithEmbeddingsForChats([...characterChatIds])

  if (allChunks.length === 0) {
    return []
  }

  // Compute cosine similarity for each chunk. If literal-boost is on, lift
  // the score of any chunk whose content contains the trimmed query verbatim
  // *before* minScore filtering and the limit slice — that way a buried
  // exact-phrase match can't be silently outranked or sliced off.
  const literalPhrase = options.applyLiteralPhraseBoost
    ? getLiteralPhrase(options.query)
    : null

  const scoredAll: Candidate[] = allChunks.map(chunk => {
    const rawScore = cosineSimilarity(queryEmbedding, chunk.embedding!)
    const literalHit = literalPhrase
      ? containsLiteralPhrase(chunk.content, literalPhrase)
      : false
    return {
      chunk,
      rawScore,
      score: literalHit ? applyLiteralBoost(rawScore) : rawScore,
      literalHit,
    }
  })

  const ranked = scoredAll
    .filter(item => item.score >= minScore)
    .sort((a, b) => b.score - a.score)

  // A character reads its chats as its own seat heard them (#692): the stored
  // chunks are the operator's view, whispers included, so each candidate is
  // checked — and rebuilt or passed over — before it takes a slot.
  const scored = options.characterId
    ? await selectHeardHits(ranked, characterChats, options.characterId, limit, minScore, literalPhrase, options.seatHears)
    : ranked.slice(0, limit)

  // Build title map from already-loaded character chats
  const chatTitles = new Map<string, string>()
  for (const chat of characterChats) {
    chatTitles.set(chat.id, chat.title)
  }

  const results: ConversationSearchResult[] = scored.map(({ chunk, content, score }) => ({
    chunkId: chunk.id,
    chatId: chunk.chatId,
    conversationTitle: chatTitles.get(chunk.chatId) || 'Untitled',
    interchangeIndex: chunk.interchangeIndex,
    content: content ?? chunk.content,
    participantNames: chunk.participantNames,
    score,
  }))

  return results
}

type ChatForRender = Pick<ChatMetadata, 'id' | 'title' | 'createdAt' | 'updatedAt' | 'participants'>

interface Candidate {
  chunk: ConversationChunk
  /** Cosine similarity before any literal-phrase boost. */
  rawScore: number
  score: number
  literalHit: boolean
  /** The text the caller may see, when it differs from the stored chunk. */
  content?: string
}

/** Per chat: what the searching seat heard, and which messages it did not. */
interface SeatView {
  chat: ChatForRender
  heard: (message: MessageEvent) => boolean
  hiddenMessageIds: ReadonlySet<string>
}

/**
 * Fill up to `limit` hits a character may see, walking the ranked candidates
 * in order. Visibility is `seatHears` (the caller's `filterWhisperMessages`)
 * for the character's seat in the hit's chat — the same rule
 * `read_conversation` renders by — so:
 *
 *  - a chunk none of whose messages are hidden is returned as stored;
 *  - a chunk all of whose messages are hidden is passed over, and the next
 *    candidate takes its slot;
 *  - a chunk with some hidden messages is rebuilt from
 *    `renderChatConversation(chat, { heard })`, limited to the chunk's own
 *    messages. Its literal-phrase boost is worked out again on the rebuilt
 *    text (a phrase found only in a whisper earns nothing), and if its score
 *    falls it goes back into the queue at its new place.
 *
 * Messages are loaded once per hit chat, and a rebuild renders only for an
 * affected hit.
 */
async function selectHeardHits(
  ranked: Candidate[],
  chats: ChatForRender[],
  characterId: string,
  limit: number,
  minScore: number,
  literalPhrase: string | null,
  seatHears: ConversationSearchOptions['seatHears'],
): Promise<Candidate[]> {
  const repos = getRepositories()
  const chatsById = new Map(chats.map(c => [c.id, c]))
  const views = new Map<string, SeatView | null>()

  const viewFor = async (chatId: string): Promise<SeatView | null> => {
    if (views.has(chatId)) return views.get(chatId) ?? null
    const chat = chatsById.get(chatId)
    let view: SeatView | null = null
    if (chat) {
      // A character with no seat in the chat hears only the room.
      const seatId = chat.participants.find(p => p.characterId === characterId)?.id ?? ''
      const heard = seatHears
        ? (message: MessageEvent) => seatHears(seatId, message)
        : (message: MessageEvent) => !hasWhisperTargets(message)
      const events = await repos.chats.getMessages(chatId)
      const hiddenMessageIds = new Set(
        events
          .filter((e): e is MessageEvent => e.type === 'message' && !heard(e))
          .map(e => e.id),
      )
      view = { chat, heard, hiddenMessageIds }
      logger.debug('Conversation search: seat view loaded', {
        chatId,
        characterId,
        seatId: seatId || null,
        hidden: hiddenMessageIds.size,
      })
    }
    views.set(chatId, view)
    return view
  }

  const pending = [...ranked]
  const checked = new Set<Candidate>()
  const accepted: Candidate[] = []
  let passedOver = 0
  let rebuilt = 0

  while (pending.length > 0 && accepted.length < limit) {
    const candidate = pending.shift()!
    if (checked.has(candidate)) {
      accepted.push(candidate)
      continue
    }
    checked.add(candidate)

    const view = await viewFor(candidate.chunk.chatId)
    if (!view) {
      passedOver++
      continue
    }
    const ids = candidate.chunk.messageIds ?? []
    if (ids.length === 0) {
      // A chunk that names no messages cannot be checked line by line: shown
      // only when the seat heard everything in the chat.
      if (view.hiddenMessageIds.size === 0) accepted.push(candidate)
      else passedOver++
      continue
    }
    const hiddenHere = ids.filter(id => view.hiddenMessageIds.has(id))
    if (hiddenHere.length === 0) {
      accepted.push(candidate)
      continue
    }
    if (hiddenHere.length === ids.length) {
      passedOver++
      continue
    }

    const content = await renderHeardChunk(view, candidate.chunk)
    if (!content) {
      passedOver++
      continue
    }
    rebuilt++
    const literalHit = literalPhrase ? containsLiteralPhrase(content, literalPhrase) : false
    const score = literalHit ? applyLiteralBoost(candidate.rawScore) : candidate.rawScore
    const revised: Candidate = { ...candidate, content, literalHit, score }
    if (score < minScore) {
      passedOver++
      continue
    }
    checked.add(revised)
    // Back into the queue at its (possibly lower) place.
    const at = pending.findIndex(p => p.score < score)
    if (at === -1) pending.push(revised)
    else pending.splice(at, 0, revised)
  }

  logger.debug('Conversation search: seat visibility applied', {
    characterId,
    candidates: ranked.length,
    returned: accepted.length,
    passedOver,
    rebuilt,
  })
  return accepted
}

/**
 * The chunk's text as the seat heard it: the chat rendered by the seat's
 * `heard` rule and the chunk's own messages, keeping the stored chunk's
 * interchange heading and the whole chat's message numbers. Empty when
 * nothing of the chunk is left to show.
 */
async function renderHeardChunk(view: SeatView, chunk: ConversationChunk): Promise<string> {
  const own = new Set(chunk.messageIds)
  const rendered = await renderChatConversation(view.chat, {
    heard: message => own.has(message.id) && view.heard(message),
  })
  if (!rendered) return ''
  const bodies = rendered.interchanges
    .map(ic => {
      // Drop the render's own header (and chunk 0's metadata header, which
      // describes the reader's whole view, not this chunk).
      const heading = /^## Interchange [^\n]*\n/m.exec(ic.content)
      return heading ? ic.content.slice(heading.index + heading[0].length).trim() : ''
    })
    .filter(body => body.length > 0)
  logger.debug('Conversation search: chunk rebuilt for seat', {
    chatId: chunk.chatId,
    interchangeIndex: chunk.interchangeIndex,
    storedMessages: chunk.messageIds.length,
    renderedInterchanges: bodies.length,
  })
  if (bodies.length === 0) return ''
  const storedHeading = /^## Interchange [^\n]*/m.exec(chunk.content)?.[0]
    ?? `## Interchange ${chunk.interchangeIndex}`
  return `${storedHeading}\n\n${bodies.join('\n\n')}\n`
}
