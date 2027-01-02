/**
 * Turn phase: system block 1.
 *
 * Gathers what the synchronous `buildSystemPrompt` cannot fetch for itself —
 * the seat's identity stack (`seatIdentityStack`, built from what is stored
 * now), the instance-wide Taboo phrases, the standing instructions — builds the
 * prompt, and holds it to its budget. Nothing turn-variable may enter here,
 * whoever the operator speaks as this turn included ({@link operatorOfThePrompt}):
 * this block is the cacheable prefix (PROMPT_ARCHITECTURE.md §1, §5). Off-scene
 * character cards used to be spliced in and broke that prefix whenever a new
 * name was dropped; they ride the referent ledger on the uncached tail now.
 */

import { getTabooSettings } from '@/lib/instance-settings'
import { findUserParticipant } from '@/lib/chat/turn-manager/utils'
import { isParticipantPresent, isUserDrivenSeat } from '@/lib/schemas/participant-seats'
import { getRepositories } from '@/lib/repositories/factory'
import { resolveUserIdentity } from '@/lib/services/chat-message/user-identity-resolver.service'
import { estimateTokens, truncateToTokenLimit } from '@/lib/tokens/token-counter'
import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { resolveStandingInstructionsSection } from './standing-instructions'
import { resolveStandingFactsSection } from './standing-facts'
import { seatIdentityStack } from './seat-identity-stack'
import { buildSystemPrompt } from './system-prompt-builder'
import type {
  Character,
  ChatMetadataBase,
  ChatParticipantBase,
  Provider,
  TimestampConfig,
} from '@/lib/schemas/types'

export interface TurnSystemPromptInput {
  provider: Provider
  userId: string
  character: Character
  /** Who the operator speaks as this turn. */
  userCharacter?: { name: string; description: string } | null
  chat: ChatMetadataBase
  respondingParticipant?: ChatParticipantBase
  roleplayTemplate?: { systemPrompt: string } | null
  toolInstructions?: string
  timestampConfig?: TimestampConfig | null
  isInitialMessage?: boolean
  timezone?: string
  /** `ContextBudget.systemPromptBudget`; an over-long prompt is truncated to it. */
  budgetTokens: number
  /** Present only in a multi-character chat; names the cast for the identity log. */
  cast?: { allParticipants: ChatParticipantBase[]; participantCharacters: Map<string, Character> }
  warnings: string[]
}

export interface TurnSystemPrompt {
  prompt: string
  tokens: number
}

export async function buildTurnSystemPrompt(input: TurnSystemPromptInput): Promise<TurnSystemPrompt> {
  const { provider, character, chat, respondingParticipant } = input

  // The standing-instructions resolver fails soft internally (never throws):
  // the section is guidance, not payload.
  const [precompiledIdentityStack, userCharacter, tabooPhrases, standingInstructions, standingFacts] = await Promise.all([
    respondingParticipant
      ? seatIdentityStack(chat, respondingParticipant, { character, characters: input.cast?.participantCharacters })
      : null,
    operatorOfThePrompt(input),
    readTabooPhrases(chat.id),
    resolveStandingInstructionsSection({ projectId: chat.projectId ?? null, characterId: character.id }),
    resolveStandingFactsSection({ projectId: chat.projectId ?? null, characterId: character.id }),
  ])

  const built = buildSystemPrompt({
    character,
    userCharacter,
    roleplayTemplate: input.roleplayTemplate,
    toolInstructions: input.toolInstructions,
    selectedSystemPromptId: respondingParticipant?.selectedSystemPromptId,
    timestampConfig: input.timestampConfig,
    isInitialMessage: input.isInitialMessage,
    timezone: input.timezone,
    scenarioText: chat.scenarioText ?? undefined,
    precompiledIdentityStack,
    tabooPhrases,
    standingInstructions,
    standingFacts,
  })

  if (input.cast && respondingParticipant) {
    logger.info('[ContextManager] Multi-character context built', {
      respondingCharacterName: character.name,
      respondingParticipantId: respondingParticipant.id,
      otherSeats: input.cast.allParticipants.filter(
        p => p.id !== respondingParticipant.id && p.type === 'CHARACTER' && p.status !== 'removed',
      ).length,
      systemPromptContainsIdentity: built.includes(`You are ${character.name}`),
    })
  }

  const builtTokens = estimateTokens(built, provider)
  if (builtTokens <= input.budgetTokens) return { prompt: built, tokens: builtTokens }

  input.warnings.push(`System prompt (${builtTokens} tokens) exceeds budget (${input.budgetTokens}). Truncating.`)
  const prompt = truncateToTokenLimit(built, input.budgetTokens, provider)
  return { prompt, tokens: estimateTokens(prompt, provider) }
}

/**
 * The operator as the blocks after the identity stack name them: whoever they
 * are when they have chosen no voice. They can only have chosen one when a
 * present seat is theirs to speak for beside their first; without one, the
 * turn's answer is this one already.
 */
async function operatorOfThePrompt(input: TurnSystemPromptInput): Promise<TurnSystemPromptInput['userCharacter']> {
  const { chat, userId } = input
  const first = findUserParticipant(chat.participants)
  const mayHaveChosen = chat.participants.some(
    (p) => p.id !== first?.id && isParticipantPresent(p.status) && isUserDrivenSeat(p, chat.impersonatingParticipantIds),
  )
  if (!mayHaveChosen) return input.userCharacter
  const { name, description } = await resolveUserIdentity(getRepositories(), userId, chat, null)
  logger.debug('[ContextManager] System prompt names the operator without the voice chosen for the turn', {
    chatId: chat.id,
    operatorSeatId: first?.id ?? null,
  })
  return { name, description }
}

/**
 * The instance-wide Taboo list. A failed read is never worth the turn — the
 * section is style guidance — so it degrades to no phrases.
 */
async function readTabooPhrases(chatId: string): Promise<string[]> {
  try {
    const { phrases } = await getTabooSettings()
    if (phrases.length > 0) {
      logger.debug('[ContextManager] Taboo phrases applied to system prompt', { chatId, phraseCount: phrases.length })
    }
    return phrases
  } catch (error) {
    logger.warn('[ContextManager] Failed to read Taboo settings — continuing without them', {
      chatId,
      error: getErrorMessage(error),
    })
    return []
  }
}
