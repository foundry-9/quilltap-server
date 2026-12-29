/**
 * The refusal ledger — the Concierge's evidence for switching a chat.
 *
 * Every stated moderation refusal the phase-1 chokepoints detect on a chat is
 * counted here (`chats.moderationRefusalCount`, `lastModerationRefusalAt`).
 * After `autoSwitchAfterRefusals` of them on a Moderated chat (0 = never, and
 * always 0 when the Concierge is off duty),
 * the Concierge switches the chat to Unmoderated through `applyConciergeFlip`
 * (`{ by: 'concierge', reason: 'refusals' }`) and says why. The operator's
 * return to Moderated empties the ledger.
 *
 * Two rules keep it honest:
 *
 *   - **Only stated refusals count.** `inferred` is an empty body on content
 *     the pre-flight classifier had already flagged: evidence of a flag, and
 *     the flag came from a guess. Counting it would let the guess promote the
 *     chat.
 *   - **The parent decides.** The increment is atomic in SQL; from the forked
 *     job child it is sent to the parent at once, outside the job's batch, so a
 *     job that then fails does not lose it. The child can neither read it back
 *     nor act on it. The parent calls {@link maybeAutoSwitchAfterRefusal} where
 *     the increment lands (`applyAlwaysWrite`,
 *     `lib/background-jobs/host/job-dispatcher.ts`), so the rule has one
 *     function and two entry points, and the child never decides.
 *
 * `recordModerationRefusal` is the only writer of the ledger's increment;
 * `applyConciergeFlip` is the only one that resets it.
 *
 * @module services/dangerous-content/refusal-ledger
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import { getErrorMessage } from '@/lib/error-utils'
import { getRepositories } from '@/lib/repositories/factory'
import { createKeyedLock } from '@/lib/utils/keyed-lock'
import { getConciergeState, isClassifierOnDuty } from '@/lib/concierge/chat-override'
import { applyConciergeFlip } from './manual-flip'
import type { RefusalEvidence } from './refusal'
import { resolveConciergeSettings } from '@/lib/concierge/resolver'
import { getInstanceSettings } from '@/lib/instance-settings'
import { isJobChild } from '@/lib/process/runtime'

const logger = createServiceLogger('ConciergeRefusalLedger')

export interface RefusalRecord {
  chatId: string
  kind: 'text' | 'image'
  purpose: 'chat' | 'cheap' | 'tool' | 'lantern' | 'avatar' | 'dialog' | 'wardrobe'
  refusedProfileId: string
  refusedProfileName: string
  provider: string
  modelName?: string | null
  evidence: RefusalEvidence | undefined
  /**
   * The verdict's detail — with a stated finish reason, the provider's own
   * refusal sentence when it gave one (#640). For the log only; never stored
   * on the chat.
   */
  detail?: string
  /** Whether the Concierge's reroute answered in the end — for the log only. */
  rerouted: boolean
}

export interface RecordRefusalResult {
  /**
   * The chat's count after this refusal. `null` when nothing was recorded, or
   * when the increment was sent from the job child and cannot be read back.
   */
  count: number | null
  /** Whether this refusal switched the chat to Unmoderated. Always false in the child. */
  switched: boolean
}

/** Last refusing provider, carried to the auto-switch announcement. */
export interface LastRefusal {
  provider: string
  modelName?: string | null
}

/** The evidence that counts as a *stated* refusal. `inferred` never does. */
const RECORDABLE_EVIDENCE: ReadonlySet<RefusalEvidence> = new Set<RefusalEvidence>([
  'typed-error',
  'provider-code',
  'finish-reason',
  'message-pattern',
])

export function isRecordableRefusalEvidence(evidence: RefusalEvidence | undefined | null): boolean {
  return !!evidence && RECORDABLE_EVIDENCE.has(evidence)
}

/**
 * The auto-switch check in flight per chat, in this process. Two refusals
 * landing together (a text turn and an image job's commit, say) would each
 * read the chat as Moderated before either flip lands and announce twice;
 * chaining them means the second reads the first's outcome.
 */
const serialiseSwitchCheck = createKeyedLock('dangerous-content.refusal-ledger.switchChecks')

/**
 * Record one moderation refusal on its chat, and — in the parent — ask
 * whether it earns the auto-switch.
 *
 * Never throws: a ledger failure must not fail the call that was refused.
 */
export async function recordModerationRefusal(rec: RefusalRecord): Promise<RecordRefusalResult> {
  const logContext = {
    chatId: rec.chatId,
    kind: rec.kind,
    purpose: rec.purpose,
    refusedProfileId: rec.refusedProfileId,
    refusedProfileName: rec.refusedProfileName,
    provider: rec.provider,
    modelName: rec.modelName ?? undefined,
    evidence: rec.evidence,
    detail: rec.detail,
    rerouted: rec.rerouted,
  }

  if (!rec.chatId) {
    logger.debug('Refusal not recorded: no chat to record it on', logContext)
    return { count: null, switched: false }
  }

  if (!isRecordableRefusalEvidence(rec.evidence)) {
    logger.debug('Refusal not recorded: the evidence is not a stated refusal', logContext)
    return { count: null, switched: false }
  }

  try {
    const repos = getRepositories()
    const at = new Date().toISOString()
    const refusedBy: LastRefusal = { provider: rec.provider, modelName: rec.modelName ?? null }
    const count = await repos.chats.incrementModerationRefusalCount(rec.chatId, at, refusedBy)

    if (isJobChild()) {
      logger.info('Moderation refusal recorded (sent to the parent, which decides on the auto-switch)', logContext)
      return { count: null, switched: false }
    }

    logger.info('Moderation refusal recorded', { ...logContext, count })
    const { switched } = await maybeAutoSwitchAfterRefusal(rec.chatId, refusedBy)
    return { count: typeof count === 'number' ? count : null, switched }
  } catch (error) {
    logger.error('Failed to record a moderation refusal', {
      ...logContext,
      error: getErrorMessage(error),
    })
    return { count: null, switched: false }
  }
}

/**
 * Switch a Moderated chat to Unmoderated if its ledger has reached the threshold.
 *
 * Parent process only. Called by {@link recordModerationRefusal} right after
 * an in-parent increment, and by the job dispatcher after it applies an
 * increment a job sent. Idempotent: a chat that is not
 * Moderated (Unmoderated already, or Locked) is left alone, and `applyConciergeFlip` is a no-op on a match.
 * Never throws.
 */
export async function maybeAutoSwitchAfterRefusal(
  chatId: string,
  lastRefusal?: LastRefusal | null,
): Promise<{ switched: boolean }> {
  if (isJobChild()) {
    logger.warn('Auto-switch check refused in the job child; the parent decides', { chatId })
    return { switched: false }
  }

  return serialiseSwitchCheck(chatId, () => runAutoSwitchCheck(chatId, lastRefusal))
}

async function runAutoSwitchCheck(
  chatId: string,
  lastRefusal: LastRefusal | null | undefined,
): Promise<{ switched: boolean }> {
  try {
    const repos = getRepositories()
    const chat = await repos.chats.findById(chatId)
    if (!chat) {
      logger.debug('Auto-switch check skipped: chat not found', { chatId })
      return { switched: false }
    }

    const state = getConciergeState(chat)
    if (!isClassifierOnDuty(chat)) {
      logger.debug('Auto-switch check skipped: the chat is not Moderated', { chatId, state })
      return { switched: false }
    }

    const chatSettings = await getInstanceSettings({ require: ['conciergeSettings'] })
    const conciergePolicy = resolveConciergeSettings(chatSettings, chat)
    // 0 when the auto-switch is off, the Concierge is off duty, or the chat
    // is not Moderated — the policy folds all three into the one number.
    const threshold = conciergePolicy.autoSwitchAfterRefusals
    const { count } = await repos.chats.getModerationRefusalLedger(chatId)

    const decision = {
      chatId,
      count,
      threshold,
      conciergeSource: conciergePolicy.source,
      onDuty: conciergePolicy.onDuty,
    }
    if (threshold <= 0) {
      logger.debug('Auto-switch check: the auto-switch is off for this chat', decision)
      return { switched: false }
    }
    if (count < threshold) {
      logger.debug('Auto-switch check: below the threshold', decision)
      return { switched: false }
    }

    // The settings and ledger reads above awaited; the operator may have moved
    // the chat meanwhile. Re-read and re-check on the row the flip will
    // actually compare against, so a newer operator choice (Locked,
    // Unmoderated) is never overwritten by a decision made on a stale snapshot.
    // Nothing awaits between this read and `applyConciergeFlip`'s own write
    // but the repository call itself.
    const fresh = await repos.chats.findById(chatId)
    const freshState = fresh ? getConciergeState(fresh) : null
    if (!fresh || !isClassifierOnDuty(fresh)) {
      logger.info('Auto-switch abandoned: the chat left Moderated during the check', {
        ...decision,
        state: freshState,
      })
      return { switched: false }
    }

    const result = await applyConciergeFlip(chatId, 'unmoderated', fresh, {
      by: 'concierge',
      reason: 'refusals',
      refusals: {
        count,
        lastProvider: lastRefusal?.provider ?? '',
        lastModel: lastRefusal?.modelName ?? null,
      },
    })

    logger.info('The Concierge switched a chat to Unmoderated after repeated refusals', {
      ...decision,
      changed: result.changed,
      lastProvider: lastRefusal?.provider,
      lastModel: lastRefusal?.modelName ?? undefined,
    })
    return { switched: result.changed }
  } catch (error) {
    logger.error('Auto-switch check failed', { chatId, error: getErrorMessage(error) })
    return { switched: false }
  }
}
