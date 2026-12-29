/**
 * The extraction context (memory refactor §3.7): everything a unit of work's
 * passes share, built once.
 *
 * A unit of work is one closed turn, one Carina answer, one fold, one catch-up
 * job or one dry run. Each calls {@link buildExtractionContext} once and hands
 * the context to every pass it runs, so the chat, its cast, the project, the
 * cheap-LLM route, the memory calendar, the settings and the rate limiter are
 * read once — where the per-turn handler, the fold passes, the catch-ups and
 * the dry run used to rebuild each for themselves (and Carina missed the
 * project, the episode pass the uncensored fallback; bugs 213, 222).
 *
 * @module memory/extraction/context
 */

import { loadDisguiseLedger } from '@/lib/disguises/ledger-loader'
import { getRepositories } from '@/lib/repositories/factory'
import { loadSpeakerNames, type SpeakerNames } from '@/lib/chat/speaker-names'
import { loadOutwardCast, ROOM_VIEWER, seatViewer } from '@/lib/characters/outward'
import { isParticipantPresent } from '@/lib/schemas/types'
import type { Character, ChatMetadata, ConnectionProfile, MessageEvent } from '@/lib/schemas/types'
import type { Pronouns } from '@/lib/schemas/character.types'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { isReadFailure } from '@/lib/database/repository-errors'
import { loadChatMessageEvents, transcriptVisibleTo, type TurnTranscript, type TurnCharacterSlice } from '@/lib/services/chat-message/turn-transcript'
import { readExtractionSettings, type MemorySettings } from '../settings'
import { refreshMemoryTimeZone } from '../time/calendar-refresh'
import type { MemoryClock } from '../time/clock'
import {
  loadCanonForObserverAboutSubject,
  loadCanonForSelfWithCommonplace,
  renderOtherCanonBlock,
  renderSelfCanonBlock,
} from '../cheap-llm-tasks/canon'
import { historyCutOf } from './window'
import type { ExtractionClock, OrientingContext } from './prompts/shared'
import { resolveExtractionRoute, type ExtractionRoute } from './route'
import { createRateLimiter, type RateLimiter } from './rate-limit'
import type { DryRunBook } from '../admission/dry-run-book'
import { liveCursorStore, memoryCursorStore, type CursorStore } from './cursors'
import { STATED_PARTICULARS_KEYWORD } from './parse'
import { readOr } from '@/lib/database/repositories/read-or'
import { getChatParallelCallsSettings, getInstanceSettings } from '@/lib/instance-settings'
import { ChatParallelCallsSettingsSchema } from '@/lib/schemas/settings.types'
import { createCallGate, type CallGate } from '@/lib/utils/call-gate'
import { warnIfParallelCallsOnLocal } from '@/lib/llm/local-parallel-calls'

/** How many of a holder's recent tellings one extraction context reads. */
const PRIOR_TELLINGS_POOL = 40

/** One character the unit of work may extract for or about. */
/** How a holder names a speaker in a transcript. */
interface SpeakerLabel {
  name: string
  pronouns: Pronouns | null
}

export interface CastMember {
  characterId: string
  /** The seat in this chat, or null for a character outside it (a Carina answerer). */
  participantId: string | null
  name: string
  pronouns: Pronouns | null
  /** Played by the human (`controlledBy: 'user'`). */
  isUser: boolean
  /** Seated and present (`isParticipantPresent`); false for an answerer outside the chat. */
  present: boolean
  character: Character
}

export interface ExtractionContext {
  chat: ChatMetadata
  userId: string
  /** The memory calendar, read once; windows set their own instant ({@link clockAt}). */
  clock: MemoryClock & { timelineMode: 'realtime' | 'narrative' }
  settings: MemorySettings['extraction']
  /** characterId → member: every CHARACTER seat (the user's included), plus any extra character asked for. */
  cast: ReadonlyMap<string, CastMember>
  /**
   * The cast as one holder knows the room: each seated member's name and
   * pronouns as the holder's seat sees them (the outward door). Members
   * outside the chat are as in {@link cast}. `at` is the moment of the window
   * being read: each seat is the face it wore then, so a turn extracted after
   * a disguise went on or came off is still told as it was heard (rule 1).
   * Memoised per holder for the latest `at`.
   */
  castFor(holderId: string, at?: string | null): Promise<ReadonlyMap<string, CastMember>>
  /**
   * A turn transcript as one holder heard it: every other speaker's slice
   * (and the user's line) labelled with the name and pronouns that holder's
   * seat knew them by when the turn was spoken (`transcript.turnTimestamp`) —
   * a disguise's to a stranger, "P (W in disguise)" to someone in on it. The
   * holder's own slices keep their own name. A whisper the holder's seat
   * neither sent nor received is left out, and so is what was said in the turn
   * before the holder's history begins (`transcriptVisibleTo`, #1103).
   */
  transcriptFor(holderId: string, transcript: TurnTranscript): Promise<TurnTranscript>
  /** The user-controlled character, when one is seated. */
  userCharacter: CastMember | null
  speakerNames: SpeakerNames
  /** The holder's own ALREADY ESTABLISHED block (card fields + `Commonplace/Self.md`). Memoised. */
  canonForSelf(holderId: string): Promise<string>
  /**
   * What the holder has already told as fact: the content of their recent
   * stated-particulars memories, newest first. Memoised; empty on any failure.
   * The SELF pass shows the relevant ones to the extractor so a retelling is
   * not recorded twice.
   */
  priorTellings(holderId: string): Promise<string[]>
  /** What `holderId` already knows about `aboutId` (`Others/<name>.md`, identity, digest). Memoised. */
  canonFor(holderId: string, aboutId: string): Promise<{ block: string; source: string }>
  project: { id: string | null; description: string | null }
  /**
   * Background for the prompt footer of one holder's call, never a memory
   * source. The chat's running summary is left out for a holder that joined
   * without the history it covers (`summaryReaders`, #1092). A call whose
   * result several holders share must not carry it.
   */
  orientingFor(holderId: string): Promise<OrientingContext>
  route: ExtractionRoute
  rateLimit: RateLimiter
  /**
   * The gate every model call of this unit of work goes through: at most
   * `chatParallelCalls.maxParallelCalls` in flight, across all its passes. A
   * rebuild of history (`backfill`) gets a gate of one — the queue already
   * runs several of those turns at once.
   */
  modelCalls: CallGate
  cursors: CursorStore
  dryRun: boolean
  /** A rebuild of history; see {@link BuildExtractionContextOptions.backfill}. */
  backfill: boolean
  /**
   * A whole-chat dry run's scratch book (`runExtractionDryRun` sets it): the
   * rows a regenerate would retire, and the inserts this run would have made.
   */
  dryRunBook: DryRunBook | null
  inAutonomousRoom: boolean
  /** The chat's `type: 'message'` rows, chronological. Read once, on first use. */
  messages(): Promise<MessageEvent[]>
}

export interface BuildExtractionContextOptions {
  /**
   * Which characters may not read the chat's running summary: `summaryReaders`
   * (`lib/chat/context/seat-reach.ts`), handed in because that is a layer up.
   */
  summaryReaders: (chat: ChatMetadata, events: ReadonlyArray<MessageEvent>) => { withheld: string[] }
  dryRun?: boolean
  /** The profile the unit of work runs against (budget, cost, cheap-LLM base). */
  connectionProfile?: ConnectionProfile
  connectionProfileId?: string | null
  /** The chat row, when the caller already holds it. */
  chat?: ChatMetadata
  /** The chat's message rows, when the caller already holds them. */
  messages?: MessageEvent[]
  /**
   * Overrides `chat.contextSummary` as background (a fold passes the summary it
   * just wrote). `chat` must then carry that summary's anchors: they decide who
   * may be shown it.
   */
  chatContextSummary?: string | null
  /** Characters outside the chat's seats to hydrate (a Carina answerer). */
  extraCharacterIds?: string[]
  /** Defaults to the chat's live cursors, or an empty in-memory store for a dry run. */
  cursors?: CursorStore
  /**
   * A rebuild of history (regenerate, queue-memories, import, the dry run that
   * previews a regenerate): the rate limit is off, and admissions do not count
   * towards it.
   */
  backfill?: boolean
  /**
   * The gate to make this unit of work's model calls through, when the caller
   * already holds one (a summary fold shares its gate with the title call).
   * Defaults to one built from `chatParallelCalls`.
   */
  modelCalls?: CallGate
}

export class ExtractionContextError extends Error {
  constructor(public readonly reason: 'no-chat' | 'no-connection-profile', message: string) {
    super(message)
    this.name = 'ExtractionContextError'
  }
}

/** The connection profile a unit of work runs on when none is named: an LLM seat's, else any seat's. */
export function pickExtractionConnectionProfileId(chat: Pick<ChatMetadata, 'participants'>): string | null {
  const llmSeat = chat.participants.find(
    p => p.type === 'CHARACTER' && p.controlledBy !== 'user' && p.connectionProfileId,
  )
  const anySeat = llmSeat ?? chat.participants.find(p => p.connectionProfileId)
  return anySeat?.connectionProfileId ?? null
}

/**
 * The connection profile a by-hand extraction of one chat runs on (queue-memories,
 * an edited line's regenerate): the seat profile the live pipeline would use,
 * else the user's configured cheap profile. Null when neither exists.
 */
export async function resolveChatExtractionProfileId(
  chat: Pick<ChatMetadata, 'participants'>,
): Promise<string | null> {
  const seatProfileId = pickExtractionConnectionProfileId(chat)
  if (seatProfileId) return seatProfileId

  const repos = getRepositories()
  const cheapLLMSettings = (await getInstanceSettings({ require: ['cheapLLMSettings'] })).cheapLLMSettings
  for (const id of [
    cheapLLMSettings?.defaultCheapProfileId,
    cheapLLMSettings?.strategy === 'USER_DEFINED' ? cheapLLMSettings.userDefinedProfileId : null,
  ]) {
    if (!id) continue
    const profile = await repos.connections.findById(id)
    if (profile) return id
  }
  return null
}

/** The prompt clock for a window: the calendar's zone at the window's instant. */
export function clockAt(ctx: Pick<ExtractionContext, 'clock'>, nowIso: string): ExtractionClock {
  return { nowIso, timelineMode: ctx.clock.timelineMode, timeZone: ctx.clock.timeZone }
}

/**
 * A character of the cast, or null when it is gone or its vault is broken. A
 * database that does not answer throws: the cursor would pass the lines, and
 * nobody would remember them.
 */
async function hydrate(
  characterId: string,
  chatId: string,
): Promise<Character | null> {
  try {
    return await getRepositories().characters.findById(characterId)
  } catch (error) {
    if (isReadFailure(error)) throw error
    logger.debug('[Memory] Character unavailable to extraction; leaving it out', {
      chatId,
      characterId,
      error: getErrorMessage(error),
    })
    return null
  }
}

/** The description of the chat's project, as background. Null when absent or unreadable. */
async function loadProjectDescription(projectId: string | null, chatId: string): Promise<string | null> {
  if (!projectId) return null
  try {
    return (await getRepositories().projects.findById(projectId))?.description ?? null
  } catch (error) {
    logger.debug('[Memory] Project description unavailable; continuing without it', {
      chatId,
      projectId,
      error: getErrorMessage(error),
    })
    return null
  }
}

/**
 * Build the context for one unit of work. Throws {@link ExtractionContextError}
 * when the chat is gone or no connection profile can be found, and the read's
 * own error when the database does not answer for the cast; anything else
 * missing (a character, the project, the Concierge policy) degrades.
 */
export async function buildExtractionContext(
  chatId: string,
  userId: string,
  opts: BuildExtractionContextOptions,
): Promise<ExtractionContext> {
  const repos = getRepositories()
  const chat = opts.chat ?? (await repos.chats.findById(chatId))
  if (!chat) throw new ExtractionContextError('no-chat', `Chat not found: ${chatId}`)

  let connectionProfile = opts.connectionProfile ?? null
  if (!connectionProfile) {
    const profileId = opts.connectionProfileId ?? pickExtractionConnectionProfileId(chat)
    connectionProfile = profileId ? await repos.connections.findById(profileId) : null
  }
  if (!connectionProfile) {
    throw new ExtractionContextError('no-connection-profile', `No connection profile for extraction on chat ${chatId}`)
  }

  const [{ memory: settings, preferences: chatSettings }, availableProfiles, timeZone, parallelCalls] = await Promise.all([
    readExtractionSettings(),
    repos.connections.findAll(),
    refreshMemoryTimeZone(),
    opts.modelCalls ? null : readOr(ChatParallelCallsSettingsSchema.parse({}), getChatParallelCallsSettings, 'memories are extracted at the default number of calls at once'),
  ])
  const modelCalls = opts.modelCalls
    ?? createCallGate(opts.backfill ? 1 : parallelCalls?.maxParallelCalls ?? 1)

  // The cast: every CHARACTER seat, hydrated once.
  const cast = new Map<string, CastMember>()
  for (const p of chat.participants) {
    if (p.type !== 'CHARACTER' || !p.characterId || cast.has(p.characterId)) continue
    const character = await hydrate(p.characterId, chatId)
    if (!character) continue
    cast.set(p.characterId, {
      characterId: character.id,
      participantId: p.id,
      name: character.name,
      pronouns: character.pronouns ?? null,
      isUser: p.controlledBy === 'user',
      present: isParticipantPresent(p.status),
      character,
    })
  }
  for (const id of opts.extraCharacterIds ?? []) {
    if (cast.has(id)) continue
    const character = await hydrate(id, chatId)
    if (!character) continue
    cast.set(id, {
      characterId: character.id,
      participantId: null,
      name: character.name,
      pronouns: character.pronouns ?? null,
      isUser: false,
      present: false,
      character,
    })
  }
  const userSeat = chat.participants.find(p => p.type === 'CHARACTER' && p.controlledBy === 'user' && p.characterId)
  const userCharacter = userSeat?.characterId ? cast.get(userSeat.characterId) ?? null : null

  const projectId = chat.projectId ?? null
  const [projectDescription, ledger] = await Promise.all([
    loadProjectDescription(projectId, chatId),
    loadDisguiseLedger(chat.id),
  ])
  const speakerNames = await loadSpeakerNames(chat, { ledger })

  const route = resolveExtractionRoute({ chat, connectionProfile, chatSettings, availableProfiles })
  // A gate this context built from the setting: say so if it sends several
  // calls at once to a local model (#435). Never clamped — a multi-slot
  // server can use them. A caller's own gate is that caller's to warn about.
  if (!opts.modelCalls) {
    warnIfParallelCallsOnLocal(route.cheapLLM, modelCalls.limit, 'memory extraction', { chatId })
  }
  const dryRun = opts.dryRun === true

  // Each holder's view of the room, from the characters already hydrated.
  const hydrated = new Map([...cast.values()].map(m => [m.characterId, m.character]))
  interface HolderView {
    cast: ReadonlyMap<string, CastMember>
    labels: ReadonlyMap<string, SpeakerLabel>
  }
  const buildHolderView = async (holderId: string, at: string | null): Promise<HolderView> => {
    const holderSeat = cast.get(holderId)?.participantId ?? null
    const outwardCast = await loadOutwardCast(chat, holderSeat ? seatViewer(holderSeat) : ROOM_VIEWER, {
      ledger,
      characters: hydrated,
      charactersOnly: true,
      at,
    })
    const next = new Map<string, CastMember>()
    const labels = new Map<string, SpeakerLabel>()
    for (const [id, m] of cast) {
      const seat = m.participantId ? outwardCast.seat(m.participantId) : null
      // How the holder names whoever speaks from this seat: the face they
      // see, and the wearer too when they are in on it.
      if (seat && id !== holderId) {
        const placed = seat.outward.knownCharacterId === id
        labels.set(id, {
          name: placed && seat.knownWearing ? `${seat.outward.name} (${m.character.name} in disguise)` : seat.outward.name,
          pronouns: seat.outward.pronouns,
        })
      }
      // A seat the holder cannot place is not this character to them; it
      // keeps no entry under the real character's id (a memory about the
      // disguise is stored by its name, never the wearer's id).
      if (seat && seat.outward.knownCharacterId !== id) continue
      // Someone in on another's disguise knows both: "P (W in disguise)".
      const disguisedToHolder = seat?.knownWearing && id !== holderId
      const name = seat
        ? (disguisedToHolder ? `${seat.outward.name} (${m.character.name} in disguise)` : seat.outward.name)
        : m.name
      next.set(id, seat ? { ...m, name, pronouns: seat.outward.pronouns } : m)
    }
    logger.debug('[Extraction] Built the holder\'s view of the cast', {
      chatId: chat.id,
      holderId,
      viewer: outwardCast.viewer.kind,
      at,
      members: next.size,
    })
    return { cast: next, labels }
  }
  // One view per holder, for the moment last asked about: a unit of work reads
  // its windows one at a time, and every call for a window shares its moment.
  const holderViews = new Map<string, { at: string | null; view: Promise<HolderView> }>()
  const viewFor = (holderId: string, at?: string | null): Promise<HolderView> => {
    // A chat nobody has worn a disguise in looks the same at every moment.
    const when = ledger.isEmpty ? null : at ?? null
    const held = holderViews.get(holderId)
    if (held && held.at === when) return held.view
    const view = buildHolderView(holderId, when)
    holderViews.set(holderId, { at: when, view })
    return view
  }
  const castFor = async (holderId: string, at?: string | null): Promise<ReadonlyMap<string, CastMember>> =>
    (await viewFor(holderId, at)).cast

  const transcriptFor = async (holderId: string, whole: TurnTranscript): Promise<TurnTranscript> => {
    // A whisper the holder neither sent nor received is not theirs to remember,
    // nor is a line spoken before their history begins: the cut as it stood
    // when the turn ended, so an earlier stay's turns are still theirs.
    const holderSeat = cast.get(holderId)?.participantId ?? null
    const historyCut = holderSeat
      ? await historyCutOf({ chat, messages: ctx.messages }, holderId, whole.latestAssistantMessageId ?? whole.turnOpenerMessageId)
      : null
    const transcript = transcriptVisibleTo(whole, holderSeat, historyCut)
    if (transcript !== whole) {
      logger.debug('[Extraction] Cut a holder\'s transcript to what it heard', {
        chatId: chat.id,
        holderId,
        holderSeat,
        historyCut,
        slicesBefore: whole.characterSlices.length + (whole.priorSlices?.length ?? 0),
        slicesAfter: transcript.characterSlices.length + (transcript.priorSlices?.length ?? 0),
        openerKept: transcript.userMessage !== null || whole.userMessage === null,
      })
    }
    const { labels } = await viewFor(holderId, transcript.turnTimestamp)
    if (labels.size === 0) return transcript
    const relabel = (slice: TurnCharacterSlice): TurnCharacterSlice => {
      const label = labels.get(slice.characterId)
      return label ? { ...slice, characterName: label.name, characterPronouns: label.pronouns } : slice
    }
    const userLabel = transcript.userCharacterId ? labels.get(transcript.userCharacterId) : undefined
    return {
      ...transcript,
      characterSlices: transcript.characterSlices.map(relabel),
      ...(transcript.priorSlices ? { priorSlices: transcript.priorSlices.map(relabel) } : {}),
      ...(userLabel ? { userCharacterName: userLabel.name, userCharacterPronouns: userLabel.pronouns } : {}),
    }
  }

  const selfCanon = new Map<string, Promise<string>>()
  const tellings = new Map<string, Promise<string[]>>()
  const otherCanon = new Map<string, Promise<{ block: string; source: string }>>()
  const chatContextSummary = (opts.chatContextSummary !== undefined ? opts.chatContextSummary : chat.contextSummary) ?? null
  // Who may not be shown the summary: `summaryReaders` decides. A holder with
  // the history, or with no seat here (a Carina answerer), needs no asking, so
  // the transcript is read only for the rest. Unreadable, it is withheld from them.
  const seatsWithoutHistory = new Set(
    chat.participants.filter(p => p.characterId && !p.hasHistoryAccess).map(p => p.characterId as string),
  )
  let withheldFrom: Promise<ReadonlySet<string>> | null = null
  const isSummaryWithheld = async (holderId: string): Promise<boolean> => {
    if (!seatsWithoutHistory.has(holderId)) return false
    withheldFrom ??= (async () => new Set(opts.summaryReaders(chat, await ctx.messages()).withheld))().catch((error) => {
      logger.warn('[Extraction] Could not check who may read the running summary; withheld', {
        chatId: chat.id,
        error: getErrorMessage(error),
      })
      return seatsWithoutHistory
    })
    return (await withheldFrom).has(holderId)
  }

  let messagesPromise: Promise<MessageEvent[]> | null = opts.messages ? Promise.resolve(opts.messages) : null

  const ctx: ExtractionContext = {
    chat,
    userId,
    clock: { timeZone, nowMs: Date.now(), timelineMode: chat.timelineMode ?? 'realtime' },
    settings: settings.extraction,
    cast,
    castFor,
    transcriptFor,
    userCharacter,
    speakerNames,
    canonForSelf(holderId) {
      let block = selfCanon.get(holderId)
      if (!block) {
        const c = cast.get(holderId)?.character
        block = loadCanonForSelfWithCommonplace({
          id: holderId,
          name: c?.name ?? cast.get(holderId)?.name ?? holderId,
          manifesto: c?.manifesto ?? null,
          personality: c?.personality ?? null,
          description: c?.description ?? null,
          identity: c?.identity ?? null,
          mountPointId: c?.characterDocumentMountPointId ?? null,
        }).then(renderSelfCanonBlock).then(text => {
          // The wearer's own lines carry a disguise's name: say so.
          const seatId = cast.get(holderId)?.participantId
          const worn = seatId ? ledger.wearingsOf(seatId).map(w => w.snapshot.name) : []
          if (worn.length === 0) return text
          const who = c?.name ?? cast.get(holderId)?.name ?? 'You'
          const line = `In this conversation ${who} appeared to the others as ${[...new Set(worn)].join(', then as ')}.`
          return text ? `${text}\n\n${line}` : line
        })
        selfCanon.set(holderId, block)
      }
      return block
    },
    priorTellings(holderId) {
      let found = tellings.get(holderId)
      if (!found) {
        // An async wrapper, so a throw before the first await is caught too.
        found = (async () => {
          const rows = await getRepositories().memories.findRecentWithKeyword(
            holderId,
            STATED_PARTICULARS_KEYWORD,
            PRIOR_TELLINGS_POOL,
          )
          const contents = rows.map(r => r.content).filter((c): c is string => typeof c === 'string' && c.trim().length > 0)
          logger.debug('[Extraction] Prior tellings read', { chatId: chat.id, holderId, count: contents.length })
          return contents
        })().catch((error) => {
            logger.warn('[Extraction] Could not read prior tellings; continuing without them', {
              chatId: chat.id,
              holderId,
              error: getErrorMessage(error),
            })
          return [] as string[]
        })
        tellings.set(holderId, found)
      }
      return found
    },
    canonFor(holderId, aboutId) {
      const key = `${holderId}\u0000${aboutId}`
      let entry = otherCanon.get(key)
      if (!entry) {
        const holder = cast.get(holderId)?.character
        const about = cast.get(aboutId)
        entry = loadCanonForObserverAboutSubject(
          { characterId: holderId, mountPointId: holder?.characterDocumentMountPointId ?? null },
          {
            id: aboutId,
            name: about?.name ?? aboutId,
            identity: about?.character.identity ?? null,
            description: about?.character.description ?? null,
          },
        ).then(canon => ({ block: renderOtherCanonBlock(canon), source: canon.source }))
        otherCanon.set(key, entry)
      }
      return entry
    },
    project: { id: projectId, description: projectDescription },
    async orientingFor(holderId) {
      if (!chatContextSummary || !(await isSummaryWithheld(holderId))) return { projectDescription, chatContextSummary }
      logger.debug('[Extraction] Left the running summary out of a holder\'s prompt: it covers what was said before the holder\'s history begins', {
        chatId: chat.id,
        holderId,
      })
      return { projectDescription, chatContextSummary: null }
    },
    route,
    rateLimit: createRateLimiter(
      opts.backfill ? { ...settings.extraction.limits, enabled: false } : settings.extraction.limits,
    ),
    modelCalls,
    cursors: opts.cursors ?? (dryRun ? memoryCursorStore(chatId) : liveCursorStore(chatId)),
    dryRun,
    backfill: opts.backfill === true,
    dryRunBook: null,
    inAutonomousRoom: chat.chatType === 'autonomous',
    messages() {
      if (!messagesPromise) {
        messagesPromise = loadChatMessageEvents(chatId)
      }
      return messagesPromise
    },
  }

  logger.debug('[Memory] Extraction context built', {
    chatId,
    dryRun,
    backfill: opts.backfill === true,
    cast: cast.size,
    userCharacterId: userCharacter?.characterId ?? null,
    projectId,
    hasProjectDescription: projectDescription !== null,
    timeZone,
    otherPass: settings.extraction.mode.otherPass,
    rateLimited: settings.extraction.limits.enabled,
    modelCallsAtOnce: modelCalls.limit,
  })
  return ctx
}
