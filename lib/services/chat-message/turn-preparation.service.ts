/**
 * Turn Preparation — the per-turn decisions made before a character's context
 * is built.
 *
 * Each helper answers one question a turn asks of its settings and its room:
 * which API key travels with the request, how context compression is set, which
 * cheap model serves the side tasks, whether "nothing to add" is on offer, and
 * whether Prospero is due to brief the character again. They are small on
 * purpose; the orchestrator calls them in order and reads like the turn it
 * builds.
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { acceptsApiKey, requiresApiKey } from '@/lib/plugins/provider-validation'
import { describeKeyFailure } from '@/lib/profiles/resolve-api-key'
import { getCheapLLMProvider, DEFAULT_CHEAP_LLM_CONFIG, type CheapLLMSelection } from '@/lib/llm/cheap-llm'
import { computeSkipEligibility, qualifiesForTurnSkipping } from '@/lib/chat/turn-manager'
import {
  loadProsperoGeneralContext,
  loadProsperoProjectContext,
  postProsperoContextAnnouncement,
  postProsperoGroupContextWhisper,
} from '@/lib/services/prospero-notifications/writer'
import { ContextCompressionSettingsSchema, type InstanceSettings, type ContextCompressionSettings } from '@/lib/schemas/settings.types'
import type { getRepositories } from '@/lib/repositories/factory'
import type { Character, ChatEvent, ChatMetadataBase, ChatParticipantBase, ConnectionProfile } from '@/lib/schemas/types'
import type { TurnSkipOffer } from './turn-outcome.service'
import { resolveChatSetting } from '@/lib/settings/chat-ladder'
import { getErrorMessage } from '@/lib/error-utils'

const logger = createServiceLogger('TurnPreparation')

/**
 * The key a turn's request carries, or the sentence that says why there is
 * none to send. The participant resolver has already decrypted whatever key
 * the profile holds; a provider that merely *accepts* one still gets it —
 * `requiresApiKey` alone used to answer both questions and so dropped the key
 * an OpenAI-Compatible profile attached for a hosted endpoint (bug 81). A key
 * the profile names that is gone, switched off or unreadable (`failure`, the
 * resolver's sentence) is a failure for either kind: going out without it is
 * never what the operator chose. The Courier calls no provider and carries
 * none.
 *
 * Told and not thrown, because the turn may not need this key: a post may be
 * held, a first line scripted, the chat at the uncensored desk, or a stand-in
 * ready. Whoever calls the profile throws `NoUsableKeyError` in place of
 * the call.
 */
export function resolveTurnApiKey(
  connectionProfile: ConnectionProfile,
  rawApiKey: string,
  failure: string | null = null
): { apiKey: string; failure: string | null } {
  if (connectionProfile.transport === 'courier' || !acceptsApiKey(connectionProfile.provider)) {
    return { apiKey: '', failure: null }
  }
  if (failure) return { apiKey: '', failure }
  if (requiresApiKey(connectionProfile.provider) && !rawApiKey) {
    return { apiKey: '', failure: describeKeyFailure({ ok: false, reason: 'no-key' }) }
  }
  return { apiKey: rawApiKey, failure: null }
}

/** The operator's compression settings, or the schema's defaults. */
export function resolveContextCompressionSettings(
  chatSettings: Pick<InstanceSettings, 'contextCompressionSettings'> | null
): ContextCompressionSettings {
  return chatSettings?.contextCompressionSettings ?? ContextCompressionSettingsSchema.parse({})
}

/**
 * Spend the chat's "full context on the next message" request, if one stands.
 * A held post builds no request, so the flag survives to be spent by the turn
 * the operator eventually asks for.
 */
export async function spendFullContextRequest(
  repos: ReturnType<typeof getRepositories>,
  chat: Pick<ChatMetadataBase, 'id' | 'requestFullContextOnNextMessage'>,
  held: boolean
): Promise<boolean> {
  if (chat.requestFullContextOnNextMessage !== true || held) return false
  await repos.chats.update(chat.id, { requestFullContextOnNextMessage: false })
  logger.info('Bypassing context compression (full context requested)', { chatId: chat.id })
  return true
}

/**
 * The cheap model behind compression, danger classification and proactive
 * recall, plus the profile list the uncensored fallbacks choose from. A failure
 * leaves the selection null and those features are skipped for the turn.
 */
export async function selectTurnCheapLLM(params: {
  repos: ReturnType<typeof getRepositories>
  userId: string
  chatSettings: Pick<InstanceSettings, 'cheapLLMSettings'> | null
  connectionProfile: ConnectionProfile
}): Promise<{ cheapLLMSelection: CheapLLMSelection | null; allProfiles: ConnectionProfile[] }> {
  let allProfiles: ConnectionProfile[] = []
  try {
    allProfiles = await params.repos.connections.findAll()
    const config = params.chatSettings?.cheapLLMSettings || DEFAULT_CHEAP_LLM_CONFIG
    const cheapLLMSelection = getCheapLLMProvider(
      params.connectionProfile,
      {
        ...config,
        // CheapLLMConfig reads absent ids as undefined, never null.
        userDefinedProfileId: config.userDefinedProfileId ?? undefined,
        defaultCheapProfileId: config.defaultCheapProfileId ?? undefined,
        outfitSelectionProfileId: config.outfitSelectionProfileId ?? undefined,
      },
      allProfiles
    )
    return { cheapLLMSelection, allProfiles }
  } catch (error) {
    logger.warn('Failed to get cheap LLM provider, features requiring it will be skipped', {
      error: getErrorMessage(error),
    })
    return { cheapLLMSelection: null, allProfiles }
  }
}

/**
 * Whether this character may be offered the "nothing to add" pass this turn.
 * Only meaningful in multi-character chats with an LLM-controlled responder.
 * A summoned voice (nudge or queue-pop) is not offered a pass. A storyteller
 * turn may always pass — the operator chose the speaker, but the moment its
 * plan was for may have gone by — and its plan section carries the
 * instruction. A bid is not a turn and is offered nothing.
 */
export function resolveTurnSkipOffer(params: {
  chat: Pick<ChatMetadataBase, 'participants' | 'turnSkippingEnabled'>
  existingMessages: ChatEvent[]
  character: Character
  characterParticipant: ChatParticipantBase
  isStorytellerTurn: boolean
  isBid: boolean
  summoned: boolean
  /** The names the seat answers to (`termsFor`, the outward door); defaults to the character's own. */
  addressTerms?: string[] | null
  /** The other seats in the room by the names they answer to (`SeatNameTerms.others`). */
  otherSeats?: ReadonlyArray<{ name: string; aliases: string[] }> | null
}): TurnSkipOffer | undefined {
  const { chat, character, characterParticipant } = params
  if (params.isStorytellerTurn) {
    return { offerSkip: true, recentlyAddressed: false, characterName: character.name }
  }
  if (params.isBid || !qualifiesForTurnSkipping(chat.participants) || characterParticipant.controlledBy === 'user') {
    return undefined
  }
  const eligibility = computeSkipEligibility({
    events: params.existingMessages,
    participants: chat.participants,
    respondingParticipantId: characterParticipant.id,
    respondingCharacter: params.addressTerms && params.addressTerms.length > 0
      ? { name: params.addressTerms[0], aliases: params.addressTerms.slice(1) }
      : character,
    otherSeats: params.otherSeats ?? [],
    summoned: params.summoned,
    turnSkippingEnabled: resolveChatSetting('turnSkipping', { chat }).value,
  })
  return {
    offerSkip: eligibility.offerSkip,
    recentlyAddressed: eligibility.recentlyAddressed,
    characterName: character.name,
  }
}

/** Prospero's public context briefing kinds (see `postProsperoContextAnnouncement`). */
const PROSPERO_BRIEFING_KINDS = new Set(['general-context', 'project-context', 'project-and-general-context'])

function isProsperoContextBriefing(message: ChatEvent): boolean {
  return message.type === 'message'
    && message.systemSender === 'prospero'
    && PROSPERO_BRIEFING_KINDS.has(message.systemKind ?? '')
}

/**
 * Prospero's cadence refresh. The chat-start briefing is posted by the
 * opening (`postProsperoOpening`); after that, once
 * `projectContextReinjectInterval` conversational messages (staff rows not
 * counted) have passed since the last briefing, a fresh one — the project's
 * description, instructions and linked stores beside the always-on Quilltap
 * Quilltap General, in one public message — keeps them in the character's mind,
 * along with a targeted whisper of the character's own group stores (gated by
 * membership, so never public). Both brief the character about to take the
 * floor, so a held post or a bid waits for a real turn. Whatever is posted is
 * pushed onto the turn's in-memory context.
 */
export async function reinjectProsperoContext(params: {
  chatId: string
  project: { id: string } | null
  existingMessages: ChatEvent[]
  reinjectInterval: number
  /** A concurrent storyteller follower: the group's first turn already posted the public briefing. */
  concurrentFollower: boolean
  character: Pick<Character, 'id'>
  characterParticipant: Pick<ChatParticipantBase, 'id'>
}): Promise<void> {
  const { chatId, existingMessages, reinjectInterval } = params
  const messages = existingMessages.filter(m => m.type === 'message')
  const messageCount = messages.length
  if (reinjectInterval <= 0 || messageCount === 0) return
  // Count from the last briefing, so the chat-start one (posted by the
  // opening, among several other staff rows) is not repeated on the first
  // turns. A chat that has never had one keeps the plain cadence.
  let lastBriefing = -1
  for (let i = messages.length - 1; i >= 0; i--) {
    if (isProsperoContextBriefing(messages[i])) {
      lastBriefing = i
      break
    }
  }
  // Only the conversation counts toward the next one, not the staff's own
  // rows (vault whispers, the Host's introductions, attire notes).
  const sinceBriefing = lastBriefing >= 0
    ? messages.slice(lastBriefing + 1).filter(m => !(m.type === 'message' && m.systemSender)).length
    : null
  const due = sinceBriefing !== null
    ? sinceBriefing >= reinjectInterval
    : messageCount % reinjectInterval === 0
  if (!due) {
    logger.debug('[TurnPreparation] Prospero context refresh not due', { chatId, messageCount, sinceBriefing, reinjectInterval })
    return
  }

  logger.debug('[TurnPreparation] Prospero context refresh due', { chatId, messageCount, sinceBriefing, reinjectInterval })

  const projectContext = params.project ? await loadProsperoProjectContext(params.project.id) : null
  const generalContext = await loadProsperoGeneralContext()
  if ((projectContext || generalContext) && !params.concurrentFollower) {
    const posted = await postProsperoContextAnnouncement({ chatId, project: projectContext, general: generalContext })
    if (posted) existingMessages.push(posted)
  }

  try {
    const groupWhisper = await postProsperoGroupContextWhisper({
      chatId,
      targetParticipantId: params.characterParticipant.id,
      characterId: params.character.id,
    })
    if (groupWhisper) existingMessages.push(groupWhisper)
  } catch (error) {
    logger.warn('[TurnPreparation] Failed to post Prospero group-context whisper', {
      chatId,
      characterId: params.character.id,
      error: getErrorMessage(error),
    })
  }
}
