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
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures'
import { getRepositories } from '@/lib/repositories/factory'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { renderChunkAsHeard } from '@/lib/scriptorium/render-chat'
import { hasWhisperTargets } from '@/lib/schemas/chat.types'
import type { ChatEvent, ChatMetadata, MessageEvent } from '@/lib/schemas/types'
import type { ConversationChunk } from '@/lib/schemas/scriptorium.types'
import type { ConversationChunkVector } from '@/lib/database/repositories/conversation-chunks.repository'
import { getErrorMessage } from '@/lib/error-utils'
import { forEachRow } from '@/lib/utils/for-each-row'

const logger = createServiceLogger('ConversationSearch')

/** How many texts one statement reads when a phrase has to be looked for in every one. */
const TEXTS_PER_WALK = 50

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
   * before minScore filtering and slicing. Which chunks to look at is
   * `phraseCandidates`' to say.
   */
  applyLiteralPhraseBoost?: boolean
  /**
   * Restrict to these chats before scoring (intersected with the scope above).
   * Set by a caller with a time window, so the period's chats are searched
   * whole instead of filtered out of an all-time top-K.
   */
  chatIds?: ReadonlySet<string>
  /**
   * Which messages of a chat the seat `seatId` heard — the visibility rule for
   * a character's search (#692, #1024), given the chat and its whole
   * transcript. The caller passes `heardBySeat`, the one rule; this layer may
   * not import it. Omitted, a character hears only the room: messages with no
   * whisper targets.
   */
  seatHears?: (
    chat: ChatForRender,
    seatId: string,
    events: ChatEvent[],
  ) => (message: MessageEvent) => boolean
}

/**
 * Search conversation chunks by semantic similarity.
 *
 * Scoped to conversations the given character participates in.
 * Scores the vectors of those conversations' chunks against the query embedding,
 * then reads the text of the best ones, a group at a time, until the limit is
 * filled (`selectHits`), and returns ranked results with conversation titles.
 * The event loop gets a turn between two batches and two groups, so a chunk may
 * be rewritten or deleted in the meantime.
 *
 * The stored chunk text is the operator's view of a chat, whispers included;
 * its embedding is the room's view, untargeted messages only (#698), so no
 * whisper moves a chunk's score. A character's search returns each hit as the
 * character's seat heard it (`seatJudge`); the operator-wide search returns
 * them as stored.
 *
 * @throws when the chunks, or the messages that say what the seat heard, cannot
 * be read. The list of chats is an ordinary read: one that fails answers no
 * chats, and so no hits.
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

  const chatIds = [...characterChatIds]
  const literalPhrase = options.applyLiteralPhraseBoost
    ? getLiteralPhrase(options.query)
    : null
  const phrase = literalPhrase
    ? await phraseCandidates(literalPhrase, chatIds, characterChats)
    : null

  // Score by the vectors alone. A chunk that may hold the phrase is ranked as
  // if it did, so that a buried exact match is not cut off by minScore or the
  // limit; `selectHits` looks at its text before it takes a slot.
  const ranked: Candidate[] = []
  const scored = await forEachRow(repos.conversationChunks.readVectorsForChats(chatIds), (vector) => {
    const rawScore = cosineSimilarity(queryEmbedding, vector.embedding)
    const mayHoldPhrase = phrase?.mayHold(vector) ?? false
    const score = mayHoldPhrase ? applyLiteralBoost(rawScore) : rawScore
    if (score >= minScore) ranked.push({ chunkId: vector.id, rawScore, score, mayHoldPhrase })
  })
  ranked.sort((a, b) => b.score - a.score)

  // A character reads its chats as its own seat heard them (#692): the stored
  // chunks are the operator's view, whispers included, so each candidate is
  // checked — and rebuilt or passed over — before it takes a slot.
  const hits = await selectHits(ranked, {
    limit,
    minScore,
    literalPhrase,
    textsPerRead: phrase && !phrase.indexed ? Math.max(limit, TEXTS_PER_WALK) : limit,
    judge: options.characterId
      ? seatJudge(characterChats, options.characterId, options.seatHears)
      : async ({ chunk }) => chunk.content,
  })
  logger.debug('Conversation search finished', {
    chats: chatIds.length,
    scored,
    candidates: ranked.length,
    hits: hits.length,
    phraseIndexed: phrase?.indexed ?? null,
  })

  const chatTitles = new Map(characterChats.map(chat => [chat.id, chat.title]))
  return hits.map(({ chunk, content, score }) => ({
    chunkId: chunk.id,
    chatId: chunk.chatId,
    conversationTitle: chatTitles.get(chunk.chatId) || 'Untitled',
    interchangeIndex: chunk.interchangeIndex,
    content,
    participantNames: chunk.participantNames,
    score,
  }))
}

type ChatForRender = Pick<ChatMetadata, 'id' | 'title' | 'createdAt' | 'updatedAt' | 'participants'>
  & Partial<Pick<ChatMetadata, 'summaryAnchorMessageIds'>>

/** A scored chunk whose text has not been looked at, or has been given up again. */
interface Candidate {
  chunkId: string
  /** Cosine similarity before any literal-phrase boost. */
  rawScore: number
  /** What it is ranked by: boosted while it may hold the phrase. */
  score: number
  mayHoldPhrase: boolean
  /** Set once the text was judged: what the caller may see. */
  hit?: { chunk: ConversationChunk; content: string }
}

interface Hit {
  chunk: ConversationChunk
  content: string
  score: number
}

/** A chunk's text, and in which group of `selectHits` it was read. */
interface ChunkText {
  chunk: ConversationChunk
  group: number
}

/**
 * Which chunks may hold the phrase. The answer is always "may": the text
 * decides, and a chunk that is let through too many costs one read of it.
 *
 * What was said is looked up in the message index. A chunk's headings are not
 * in the index, so the names of its speakers and, for a chat's first chunk, the
 * chat's title are compared here. Not found: a phrase that only a post of
 * Quilltap's staff or an inserted announcement holds, both of which the index
 * leaves out; one that stands only in the rest of a chunk's headings (their fixed
 * wording, the dates, the numbers, the conversation id, and the first chunk's
 * list of everybody who speaks in the chat); and one that begins inside a word.
 * A chunk that holds one of those is still found by its meaning, and a speaker's
 * name still finds the chunks where that person speaks.
 *
 * When the index cannot serve the phrase, or cannot be read, every chunk may
 * hold it, and the texts are walked.
 */
async function phraseCandidates(
  phrase: string,
  chatIds: string[],
  chats: ChatForRender[],
): Promise<{ indexed: boolean; mayHold: (vector: ConversationChunkVector) => boolean }> {
  const repos = getRepositories()
  let messageIds: string[] | null = null
  try {
    messageIds = await repos.chats.findMessageIdsByPhrase(chatIds, phrase)
  } catch (error) {
    // Not an empty answer: the texts are read instead, which is only slower.
    logger.warn('The message index could not be read; looking for the phrase in every chunk', {
      error: getErrorMessage(error),
    })
  }
  if (messageIds === null) return { indexed: false, mayHold: () => true }

  const saidIn = await repos.conversationChunks.findIdsMadeFromMessages(chatIds, messageIds)
  const titled = new Set(chats.filter(chat => containsLiteralPhrase(chat.title, phrase)).map(chat => chat.id))
  return {
    indexed: true,
    mayHold: ({ id, chatId, interchangeIndex, participantNames }) =>
      saidIn.has(id)
      || participantNames.some(name => containsLiteralPhrase(name, phrase))
      || (interchangeIndex === 0 && titled.has(chatId)),
  }
}

/**
 * Fill up to `limit` hits, walking the ranked candidates in order and reading
 * their texts `textsPerRead` at a time.
 *
 * A candidate that was ranked by a phrase its text turns out not to hold goes
 * back into the queue at its own score. So does one that loses the phrase when
 * `judge` rebuilds it for its reader (a phrase found only in a whisper earns
 * nothing). `judge` is asked last, when the candidate is about to take a slot,
 * because it may have to read a transcript. It answers what the reader may
 * see, or null for nothing.
 */
async function selectHits(
  ranked: Candidate[],
  { limit, minScore, literalPhrase, textsPerRead, judge }: {
    limit: number
    minScore: number
    literalPhrase: string | null
    textsPerRead: number
    judge: (text: ChunkText) => Promise<string | null>
  },
): Promise<Hit[]> {
  const repos = getRepositories()
  const queue = [...ranked]
  const texts = new Map<string, ChunkText>()
  const hits: Hit[] = []
  let next = 0
  let group = 0
  let textsRead = 0
  let passedOver = 0

  /** The texts of the candidates from `from` on, as many as one group holds. */
  const readGroup = async (from: number): Promise<void> => {
    const ids: string[] = []
    for (let i = from; i < queue.length && ids.length < textsPerRead; i++) {
      if (!queue[i].hit && !texts.has(queue[i].chunkId)) ids.push(queue[i].chunkId)
    }
    const chunks = await repos.conversationChunks.findByIds(ids)
    group++
    textsRead += chunks.length
    for (const chunk of chunks) texts.set(chunk.id, { chunk, group })
  }

  /** Back into the queue, behind everything with the same score. */
  const requeue = (candidate: Candidate): void => {
    if (candidate.score < minScore) {
      passedOver++
      return
    }
    let low = next
    let high = queue.length
    while (low < high) {
      const middle = (low + high) >> 1
      if (queue[middle].score < candidate.score) high = middle
      else low = middle + 1
    }
    queue.splice(low, 0, candidate)
  }

  /** The queue as it stands when each is asked for: a candidate may have been put back into it. */
  function* upNext(): Generator<Candidate, void, undefined> {
    while (next < queue.length && hits.length < limit) yield queue[next++]
  }

  await forEachRow(upNext(), async (candidate) => {
    if (candidate.hit) {
      hits.push({ ...candidate.hit, score: candidate.score })
      return
    }
    if (!texts.has(candidate.chunkId)) await readGroup(next - 1)
    const text = texts.get(candidate.chunkId)
    texts.delete(candidate.chunkId)
    if (!text) {
      // Deleted since it was scored.
      passedOver++
      return
    }
    const holdsPhrase = (content: string) => literalPhrase !== null && containsLiteralPhrase(content, literalPhrase)
    if (candidate.mayHoldPhrase && !holdsPhrase(text.chunk.content)) {
      requeue({ ...candidate, mayHoldPhrase: false, score: candidate.rawScore })
      return
    }

    const content = await judge(text)
    if (!content) {
      passedOver++
      return
    }
    const score = holdsPhrase(content) ? applyLiteralBoost(candidate.rawScore) : candidate.rawScore
    const hit = { chunk: text.chunk, content }
    if (score < candidate.score) requeue({ ...candidate, score, hit })
    else hits.push({ ...hit, score })
  })

  logger.debug('Conversation search: hits selected', {
    candidates: ranked.length,
    textsRead,
    returned: hits.length,
    passedOver,
  })
  // A phrase that `phraseCandidates` does not look for can raise a score here.
  return hits.sort((a, b) => b.score - a.score)
}

/** Per chat: what the searching seat heard, and which messages it did not. */
interface SeatView {
  chat: ChatForRender
  heard: (message: MessageEvent) => boolean
  messageIds: ReadonlySet<string>
  hiddenMessageIds: ReadonlySet<string>
  /** The newest group of texts that had been read when this view was taken. */
  group: number
}

/**
 * What a character may see of a chunk. Visibility is `seatHears` (the caller's
 * `heardBySeat`) for the character's seat in the hit's chat — the same rule
 * `read_conversation` renders by — so:
 *
 *  - a chunk none of whose messages are hidden is returned as stored;
 *  - a chunk all of whose messages are hidden is passed over, and the next
 *    candidate takes its slot;
 *  - a chunk with some hidden messages is rebuilt from
 *    `renderChatConversation(chat, { heard })`, limited to the chunk's own
 *    messages.
 *
 * A message the chunk names and the chat does not have (deleted since the chunk
 * was made, or its row is damaged) counts as hidden: it may have been a whisper,
 * and nobody can tell any more.
 *
 * Messages are loaded once per hit chat, and a rebuild renders only for an
 * affected hit. A chunk read after the chat's view was taken may hold a message
 * posted since, perhaps a whisper, that the view knows nothing about: the view
 * is then taken again.
 */
function seatJudge(
  chats: ChatForRender[],
  characterId: string,
  seatHears: ConversationSearchOptions['seatHears'],
): (text: ChunkText) => Promise<string | null> {
  const repos = getRepositories()
  const chatsById = new Map(chats.map(c => [c.id, c]))
  const views = new Map<string, SeatView>()

  const takeView = async (chat: ChatForRender, group: number): Promise<SeatView> => {
    // A character with no seat in the chat hears only the room.
    const seatId = chat.participants.find(p => p.characterId === characterId)?.id ?? ''
    // Strict: with no messages nothing would count as hidden, and a chunk
    // would be shown as stored, whispers included.
    const events = await withStrictRepositoryFailures(() => repos.chats.getMessages(chat.id))
    const heard = seatHears?.(chat, seatId, events)
      ?? ((message: MessageEvent) => !hasWhisperTargets(message))
    const hiddenMessageIds = new Set(
      events
        .filter((e): e is MessageEvent => e.type === 'message' && !heard(e))
        .map(e => e.id),
    )
    const view = { chat, heard, messageIds: new Set(events.map(e => e.id)), hiddenMessageIds, group }
    views.set(chat.id, view)
    logger.debug('Conversation search: seat view loaded', {
      chatId: chat.id,
      characterId,
      seatId: seatId || null,
      hidden: hiddenMessageIds.size,
    })
    return view
  }

  return async ({ chunk, group }) => {
    const chat = chatsById.get(chunk.chatId)
    if (!chat) return null
    const ids = chunk.messageIds ?? []
    let view = views.get(chat.id) ?? await takeView(chat, group)
    if (view.group < group && (ids.length === 0 || ids.some(id => !view.messageIds.has(id)))) {
      view = await takeView(chat, group)
    }
    if (ids.length === 0) {
      // A chunk that names no messages cannot be checked line by line: shown
      // only when the seat heard everything in the chat.
      return view.hiddenMessageIds.size === 0 ? chunk.content : null
    }
    const missing = ids.filter(id => !view.messageIds.has(id))
    if (missing.length > 0) {
      logger.debug('Conversation search: a chunk names messages the chat no longer has', {
        chatId: chat.id,
        chunkId: chunk.id,
        missing: missing.length,
      })
    }
    const notHeard = missing.length + ids.filter(id => view.hiddenMessageIds.has(id)).length
    if (notHeard === 0) return chunk.content
    if (notHeard === ids.length) return null
    // Strict here too: the render reads the transcript again, and a failed read
    // would leave nothing of the chunk, as if the seat had heard none of it.
    return (await withStrictRepositoryFailures(() => renderChunkAsHeard(view.chat, chunk, view.heard))) || null
  }
}
