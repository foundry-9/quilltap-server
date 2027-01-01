/**
 * The opening — everything between a chat being cast and its first line.
 *
 * Casting (`cast.ts`) creates the row and returns at once with the chat
 * `'pending'`. The opening is a separate operation on that existing chat,
 * started by whoever first needs it opened: the Salon when it opens a chat
 * that is not `'done'` (a continue-mode stream with `opening: true`), an
 * autonomous room's run start, or `POST /api/v1/chats/[id]?action=open`.
 *
 * It is a walk over {@link OPENING_PHASES}, in order, skipping the phases that
 * do not apply to the chat's flavour — a fresh Salon chat, a continuation, an
 * autonomous room. After each phase the row records it (`openingPhase`), so an
 * opening broken off by a closed tab or a restart resumes at the next phase;
 * every phase is idempotent against the row besides. A stop (the Salon's Stop
 * button, which reaches the opening because it runs inside the stream's
 * turn-control handle) skips what is left — what was dressed and packed
 * stays — and the chat is opened without its greeting. A lock is not a stop:
 * nobody chose it, so the opening is put back to `'pending'` at the last phase
 * it finished, and the next open resumes it. So is one in which something
 * could not be read: what was not done would otherwise never be. Nothing opens
 * it again by itself; the next open of the chat does, a send, or the next
 * start of the room's run.
 *
 * One opening per chat at a time, in this process: a second caller waits for
 * the first and finds the chat opened. A send made meanwhile waits too
 * (`waitForOpening`). And no chat is opened while it is still being cast: the
 * opening waits for the end of its casting first (`castings.ts`).
 *
 * Server-only. Parent-process only: it writes.
 *
 * Design of record: docs/developer/features/complete/refactor-green-room-and-opening.md (D1, D6, D10)
 *
 * @module chat/opening/run
 */

import { logger } from '@/lib/logger'
import { isReadFailure } from '@/lib/database/repository-errors'
import { getErrorMessage, toError } from '@/lib/error-utils'
import type { RepositoryContainer } from '@/lib/repositories/factory'
import type { ChatMetadata, MessageEvent } from '@/lib/schemas/types'
import type { OutfitSelection } from '@/lib/schemas/wardrobe.types'
import { isCurrentTurnStopped } from '@/lib/chat/turn-control'
import { isCurrentRunStopped } from '@/lib/process/stoppable-runs'
import { publishRealtime } from '@/lib/realtime/bus'
import { createSingleFlight } from '@/lib/utils/single-flight'
import { compileAllIdentityStacks } from '@/lib/services/system-prompt-compiler/compiler'
import { waitForCasting } from './castings'
import { inertNarrator, type GreenRoomNarrator } from './narrator'
import { seatArrivals } from './arrival'
import { postHostScenarioOpening, postHostUserCharacterOpening, postProsperoOpening } from './staff'

/** The three kinds of chat an opening knows. */
export type OpeningFlavour = 'salon' | 'continuation' | 'autonomous'

/** What casting asked of the opening, kept on the row until it finishes. */
export interface OpeningPlan {
  /** The operator's outfit choices; a seat not named arrives in the default mode. */
  outfitSelections?: OutfitSelection[]
  /** A continuation's source chat. */
  sourceChatId?: string | null
}

/** Who asked for the opening. */
export type OpeningTrigger =
  /** The Salon, `?action=open`, or anyone else opening the chat for its own sake. */
  | 'open'
  /** An autonomous room's run start, which starts the run itself afterwards. */
  | 'run-start'

export interface OpeningContext {
  repos: RepositoryContainer
  chat: ChatMetadata
  userId: string
  flavour: OpeningFlavour
  plan: OpeningPlan
  trigger: OpeningTrigger
  narrator: GreenRoomNarrator
  /** The opening was broken off before and is picking up where it stopped. */
  resuming: boolean
  /** Run the greeting as a turn on the caller's stream. Absent → no greeting. */
  greet?: () => Promise<void>
}

export interface OpeningPhase {
  key: string
  /** The Green Room's headline while the phase runs. */
  label: string
  appliesTo: (flavour: OpeningFlavour) => boolean
  /**
   * Runs after the chat is marked opened, and is never resumed: an autonomous
   * room's run start, which itself waits for the chat to be opened.
   */
  afterOpened?: boolean
  run: (ctx: OpeningContext) => Promise<void>
}

const always = () => true

/**
 * The opening, in order. The order of the staff's rows in a new chat is
 * visible in every transcript and does not change: Prospero's briefing and
 * per-seat whispers, the Host's scenario, the Host's introduction of the
 * operator's character, then each arrival (the Host's welcomes, then Aurora's
 * opening outfits), then the greeting.
 */
export const OPENING_PHASES: readonly OpeningPhase[] = [
  {
    key: 'stacks',
    label: 'Committing everyone’s particulars to memory…',
    appliesTo: always,
    run: async ({ chat }) => {
      try {
        await compileAllIdentityStacks(chat)
      } catch (error) {
        // The compiler has kept no stack that failed; that seat's turns build their own.
        logger.warn('[Opening] Failed to compile identity stacks', { chatId: chat.id, error: getErrorMessage(error) })
      }
    },
  },
  {
    key: 'prospero',
    label: 'Briefing the house on the project at hand…',
    appliesTo: always,
    run: ({ repos, chat, resuming }) => postProsperoOpening(repos, chat, { resuming }),
  },
  {
    key: 'host-scenario',
    label: 'Setting the opening scene…',
    appliesTo: always,
    run: ({ repos, chat, resuming }) => postHostScenarioOpening(repos, chat, { resuming }),
  },
  {
    key: 'host-user-character',
    label: 'Announcing you to the company…',
    appliesTo: always,
    run: ({ repos, chat, resuming }) => postHostUserCharacterOpening(repos, chat, { resuming }),
  },
  {
    key: 'arrivals',
    label: 'Consulting the wardrobe…',
    appliesTo: always,
    run: async ({ repos, chat, userId, plan, narrator }) => {
      const seats = chat.participants
        .filter((p) => p.type === 'CHARACTER' && p.characterId && p.status !== 'removed')
        .map((p) => ({
          characterId: p.characterId as string,
          outfitSelection: plan.outfitSelections?.find((s) => s.characterId === p.characterId),
        }))
      await seatArrivals(repos, chat.id, seats, {
        source: 'chat-start',
        userId,
        sourceChatId: plan.sourceChatId ?? null,
        narrator,
      })
    },
  },
  {
    key: 'greeting',
    label: 'The curtain rises…',
    appliesTo: (flavour) => flavour === 'salon',
    run: async ({ repos, chat, greet }) => {
      if (!greet) return
      if (await hasOpener(repos, chat.id)) {
        logger.debug('[Opening] The chat already has its first line; no greeting', { chatId: chat.id })
        return
      }
      await greet()
    },
  },
  {
    key: 'autonomous-start',
    label: 'Ringing up the room to begin…',
    appliesTo: (flavour) => flavour === 'autonomous',
    afterOpened: true,
    run: async ({ chat, userId, trigger }) => {
      // A room started by its own run start is already starting; a scheduled
      // room waits for its schedule. Only an ad-hoc room opened for its own
      // sake starts itself, as it always has on creation.
      if (trigger !== 'open' || chat.scheduleCron) return
      const { startAutonomousRoomManually } = await import('@/lib/services/chat-message/autonomous-room.service')
      try {
        const result = await startAutonomousRoomManually(chat.id, userId)
        if (!result.ok) {
          logger.warn('[Opening] Start of ad-hoc autonomous room declined', { chatId: chat.id, reason: result.reason })
          if (result.reason === 'daily_budget_spent') {
            // Nobody sees this answer, and the room was to start by itself.
            const { postDailyBudgetNotice } = await import('@/lib/background-jobs/handlers/autonomous-room-announce')
            await postDailyBudgetNotice(chat, Date.now())
          }
        }
      } catch (error) {
        logger.error('[Opening] Start of ad-hoc autonomous room threw', { chatId: chat.id, error: getErrorMessage(error) })
      }
    },
  },
]

/** Whether the chat already has a character's line or the operator's (the greeting's idempotence check). */
async function hasOpener(repos: RepositoryContainer, chatId: string): Promise<boolean> {
  const messages = await repos.chats.getMessages(chatId)
  return messages.some((m) => {
    if (m.type !== 'message') return false
    const msg = m as MessageEvent
    if (msg.systemSender) return false
    return msg.role === 'USER' || (msg.role === 'ASSISTANT' && !!msg.participantId)
  })
}

/** The chat's flavour, as the phase table reads it. */
export function openingFlavourOf(chat: Pick<ChatMetadata, 'chatType'>, plan: OpeningPlan): OpeningFlavour {
  if (chat.chatType === 'autonomous') return 'autonomous'
  return plan.sourceChatId ? 'continuation' : 'salon'
}

function readPlan(raw: unknown): OpeningPlan {
  if (!raw || typeof raw !== 'object') return {}
  const plan = raw as OpeningPlan
  return {
    outfitSelections: Array.isArray(plan.outfitSelections) ? plan.outfitSelections : undefined,
    sourceChatId: typeof plan.sourceChatId === 'string' ? plan.sourceChatId : null,
  }
}

// ---------------------------------------------------------------------------
// One opening per chat
// ---------------------------------------------------------------------------

const openings = createSingleFlight<void>('chat.openings')

/** Wait for this chat's casting, and then for its opening, if either is running in this process. */
export async function waitForOpening(chatId: string): Promise<void> {
  await waitForCasting(chatId)
  const running = openings.peek(chatId)
  if (!running) return
  logger.debug('[Opening] Waiting for the chat to finish opening', { chatId })
  await running.catch(() => {})
}

export interface RunOpeningInput {
  repos: RepositoryContainer
  chatId: string
  userId: string
  trigger: OpeningTrigger
  narrator?: GreenRoomNarrator
  greet?: () => Promise<void>
}

/**
 * Open a chat: wait until it is cast, then walk the phases not yet done. A
 * chat already opened is left alone; a second caller while one runs waits for
 * it, and hears of its failure. A phase that fails is logged and the opening
 * goes on.
 *
 * @throws a phase's read failure (`isReadFailure`): the opening is then back at
 *   `'pending'`, and the next call resumes it at that phase
 */
export async function runOpening(input: RunOpeningInput): Promise<void> {
  await openings.run(input.chatId, async () => {
    await waitForCasting(input.chatId)
    await walkPhases(input)
  })
}

async function walkPhases(input: RunOpeningInput): Promise<void> {
  const { repos, chatId, userId, trigger } = input
  const narrator = input.narrator ?? inertNarrator
  const stored = await repos.chats.getOpeningState(chatId)
  if (stored.state === 'done') {
    logger.debug('[Opening] Chat already opened', { chatId, trigger })
    return
  }
  const initial = await repos.chats.findById(chatId)
  if (!initial) {
    logger.warn('[Opening] No such chat; nothing to open', { chatId })
    return
  }
  const plan = readPlan(stored.plan)
  // A phase on record, or a run left 'running', means an earlier attempt broke off.
  const resuming = stored.phase !== null || stored.state === 'running'
  const flavour = openingFlavourOf(initial, plan)
  const resumeAfter = stored.phase ? OPENING_PHASES.findIndex((p) => p.key === stored.phase) : -1
  const remaining = OPENING_PHASES.slice(resumeAfter + 1).filter((p) => p.appliesTo(flavour))

  logger.info('[Opening] Opening the chat', {
    chatId,
    flavour,
    trigger,
    resumingAfter: stored.phase,
    resuming,
    phases: remaining.map((p) => p.key),
  })
  await repos.chats.setOpeningState(chatId, 'running')

  let stopped = false
  let opened = false
  const markOpened = async () => {
    if (opened) return
    opened = true
    await repos.chats.setOpeningState(chatId, 'done', undefined, null)
    narrator.done()
    publishRealtime('chats', chatId)
    logger.info('[Opening] Chat opened', { chatId, flavour, stopped })
  }

  /** Broken off: back to pending, with the phases already done on record. */
  const leaveForLater = async (at: string, why: string) => {
    logger.info('[Opening] Broken off; the next open resumes it', { chatId, at, why })
    await repos.chats.setOpeningState(chatId, 'pending')
  }

  for (const phase of remaining) {
    if (isCurrentRunStopped() && !opened) {
      await leaveForLater(phase.key, 'a lock')
      return
    }
    if (isCurrentTurnStopped()) {
      stopped = true
      logger.info('[Opening] Stopped by the operator; the rest of the opening is skipped', { chatId, at: phase.key })
      break
    }
    if (phase.afterOpened) await markOpened()
    // Every phase reads the chat as the phases before it left it.
    const chat = (await repos.chats.findById(chatId)) ?? initial
    narrator.phase(phase.key, phase.label)
    narrator.status(phase.label)
    const startedAt = Date.now()
    try {
      await phase.run({ repos, chat, userId, flavour, plan, trigger, narrator, resuming, greet: input.greet })
    } catch (error) {
      // What could not be read now can be read later, and each phase does only
      // what an earlier attempt left undone.
      if (!opened && isReadFailure(error)) {
        logger.warn('[Opening] Something could not be read', { chatId, phase: phase.key, error: getErrorMessage(error) })
        await leaveForLater(phase.key, 'a failed read')
        throw error
      }
      logger.error('[Opening] Phase failed; the opening goes on', {
        chatId,
        phase: phase.key,
        error: getErrorMessage(error),
      }, toError(error))
    }
    logger.debug('[Opening] Phase finished', { chatId, phase: phase.key, elapsedMs: Date.now() - startedAt })
    if (opened) continue
    // A phase a lock fell in may have done only part of its work, so it is not
    // recorded: each is idempotent, and runs again at the resume.
    if (isCurrentRunStopped()) {
      await leaveForLater(phase.key, 'a lock')
      return
    }
    await repos.chats.setOpeningState(chatId, 'running', phase.key)
  }
  await markOpened()
}

/** An opening left `'running'` longer than this at boot was broken off. */
export const STALE_OPENING_MS = 10 * 60 * 1000

/**
 * At startup: return openings broken off by a restart — `'running'` for
 * longer than {@link STALE_OPENING_MS} — to `'pending'`, keeping their phase,
 * so the list says "not yet opened" and the next open resumes them.
 */
export async function reconcileStaleOpeningsAtStartup(repos: RepositoryContainer): Promise<number> {
  const olderThan = new Date(Date.now() - STALE_OPENING_MS).toISOString()
  const reset = await repos.chats.resetStaleOpenings(olderThan)
  if (reset > 0) logger.info('[Opening] Returned broken-off openings to pending', { reset, olderThan })
  else logger.debug('[Opening] No broken-off openings at startup', { olderThan })
  return reset
}
