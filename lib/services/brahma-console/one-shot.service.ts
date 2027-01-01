/**
 * One-shot Brahma Console engine.
 *
 * Runs a single, ISOLATED Brahma Console query and returns the final answer text
 * — no persistence, no SSE, no chat history. This is what backs the Brahma
 * pseudocharacter when it is consulted as a Carina answerer from inside a Salon
 * (see `lib/services/carina/brahma-answerer.ts`).
 *
 * It mirrors `processBrahmaResponse` (the streaming, persisting console
 * orchestrator) but deliberately diverges on three points:
 *
 *  - **No chat history.** The conversation slate is exactly
 *    `[system, user(question)]`. Loading the surrounding Salon transcript would
 *    leak every other participant's content into Brahma and break Carina's
 *    isolation contract.
 *  - **No persistence.** Tool calls are executed (their own side effects stand),
 *    but the per-iteration assistant / TOOL messages are never written to the
 *    Salon, no tokens are tracked, and no done/error SSE events are emitted. The
 *    answer is accumulated in memory and returned. While it runs, its tool
 *    calls and reasoning are shown through an agent run
 *    (`lib/agent-runs/registry.ts`), scoped to the asking chat.
 *  - **Operator surface.** Tools run with `operatorSurface: true`, unlocking
 *    `run_sql` and all-store document access — exactly as the standalone
 *    console. The caller (`runCarinaQuery`) gates reachability to the operator,
 *    user-controlled personas, and `systemTransparency` characters BEFORE
 *    calling here, because Brahma answers run at full operator privilege.
 *    The asking turn's effect ceiling travels with the query
 *    (`RunBrahmaQueryOptions.effectCeiling`): the tool list and every call run
 *    under it, and the Carina caller refuses Brahma outright below `write`.
 *
 * `processBrahmaResponse` is NOT refactored into a shared core: it was recently
 * stabilised and the divergences above are exactly the parts that make sharing
 * awkward. The in-memory agent loop itself lives in `runOneShotToolLoop`
 * (`lib/services/agent-loop/one-shot-loop.ts`), shared with the Scenario
 * Builder; this module supplies the Brahma profile, slate, prompt and scope.
 */

import { newWardrobeTurnContainers } from '@/lib/wardrobe/turn-containers'
import { createServiceLogger } from '@/lib/logging/create-logger'
import { describeProfileApiKeyFailure, resolveConnectionProfileApiKey } from '@/lib/services/api-key.service'
import type { getRepositories } from '@/lib/repositories/factory'
import type { ToolExecutionContext } from '@/lib/chat/tool-executor'
import { buildTools } from '@/lib/services/chat-message/streaming.service'
import {
  buildOneShotToolInstructions,
  runOneShotToolLoop,
  type SalvageCause,
} from '@/lib/services/agent-loop/one-shot-loop'
import { buildBrahmaSystemPrompt } from '@/lib/brahma-console/system-prompt-builder'
import { resolveInlineBrahmaConnectionProfile } from './inline-profile'
import { resolveBrahmaMaxAgentTurns } from './turn-budget'
import type { ToolEffect } from '@/lib/tools/effects'
import { researchOnlyTextBlockToolOptions } from '@/lib/services/chat-message/text-block-tool-options'
import { openAgentRun } from '@/lib/agent-runs/registry'
import { currentTurnStopSignal } from '@/lib/chat/turn-control'
import { currentRunStopSignal } from '@/lib/process/stoppable-runs'
import { getErrorMessage } from '@/lib/error-utils'

const logger = createServiceLogger('BrahmaOneShot')

export interface RunBrahmaQueryOptions {
  repos: ReturnType<typeof getRepositories>
  userId: string
  /** The Salon chat the answer will be posted into (tool scope / logging only). */
  chatId: string
  /** The standalone question to put to the console. */
  question: string
  /**
   * The asking turn's effect ceiling. The console's tool list and every call it
   * makes run under it; unset = no ceiling. (The Carina caller refuses Brahma
   * outright below `write`.)
   */
  effectCeiling?: ToolEffect
}

/**
 * The line that tells an inline Brahma where it was asked from. Without it
 * "right now" and "here" had no referent, and "what does Riya have equipped"
 * was answered from her object files instead of the chat's equipped set. Title
 * and id only — never the transcript (Carina's isolation contract stands).
 * Null when the chat is not a conversation (or cannot be read). Pure.
 */
export function askedFromNote(chat: { id: string; title?: string | null; chatType?: string | null } | null): string | null {
  if (!chat) return null
  const type = chat.chatType ?? 'salon'
  if (type !== 'salon' && type !== 'autonomous') return null
  return (
    `[Asked from inside the conversation "${chat.title?.trim() || 'Untitled'}" (${chat.id}). ` +
    '"Here", "now" and "this chat" mean that conversation; `lookup_chat_state` with no arguments reads who is in it ' +
    'and what each person is carrying and wearing there right now. You cannot see its transcript unless you read it.]'
  )
}

export type BrahmaQueryResult =
  /** `endedWithoutReason`: the answer may be missing its ending (see `OneShotLoopResult`). */
  | { ok: true; answer: string; endedWithoutReason?: true }
  | { ok: false; detail: string; stopped?: never }
  /** The operator, or a lock, stopped the turn that asked: nothing to post and nothing to report. */
  | { ok: false; stopped: true }

/**
 * Why a query that gathered something came back without an answer, worded to
 * follow "Brahma was unable to respond —". The loop's own salvage text is for
 * an operator who asked a console: it quotes the last tool result, which may
 * hold any chat's or character's rows, and this answer is posted in a scene.
 */
function noAnswerDetail(cause: SalvageCause | undefined, maxAgentTurns: number): string {
  switch (cause) {
    case 'budget':
      return `it ran out of turns (${maxAgentTurns}) before it wrote an answer`
    case 'output-limit':
      return 'the model reached its output limit before it wrote an answer; raise Max Tokens on its connection profile, or choose another model'
    default:
      return 'the model stopped without writing an answer'
  }
}

/**
 * Run an isolated Brahma Console query and return the final answer text.
 * Returns `{ ok: false, detail }` for a model that gave no answer, so the
 * Carina caller can route the failure through Prospero — `detail: 'no-profile'`
 * maps to the no-profile error; anything else is an llm-failed detail string —
 * and `{ ok: false, stopped: true }` when the turn was stopped. A provider's
 * own failure is thrown.
 */
export async function runBrahmaQuery(opts: RunBrahmaQueryOptions): Promise<BrahmaQueryResult> {
  const { repos, userId, chatId, question, effectCeiling } = opts

  // Profile (model): project override → global inline setting → the user's
  // default. The standalone Console's per-chat picker does not apply here.
  const connectionProfile = await resolveInlineBrahmaConnectionProfile(repos, chatId)
  if (!connectionProfile) {
    logger.debug('No connection profile resolvable for Brahma query', { chatId })
    return { ok: false, detail: 'no-profile' }
  }

  const keyResolution = await resolveConnectionProfileApiKey(repos, connectionProfile)
  if (!keyResolution.ok) {
    return { ok: false, detail: describeProfileApiKeyFailure(keyResolution.reason) }
  }
  const apiKey = keyResolution.apiKey

  // Tools — identical to the standalone console: agent mode, doc read/write, the
  // read-only run_sql tool, search-without-memories; NO ask_carina (recursion
  // guard), NO workspace tools.
  const built = await buildTools({
    connectionProfile,
    userId,
    agentModeEnabled: true,
    canDressThemselves: false,
    canCreateOutfits: false,
    canManageInventory: false, // no inventory_* tools here
    docToolsMode: 'full',
    askCarinaEnabled: false, // recursion guard
    includeWorkspaceTools: false, // stripped for the console
    excludeMemorySearch: true, // no memory source
    sqlAccess: true, // read-only run_sql
    researchKit: 'full', // the research kit, as in the console
    effectCeiling, // the asking turn's ceiling travels with the query
  })

  // Operator-set turn budget (Settings → Chat → Brahma Console); shared with the
  // standalone console. The loop's stuck-loop guard is independent of it.
  const maxAgentTurns = await resolveBrahmaMaxAgentTurns()
  const toolInstructions = buildOneShotToolInstructions({
    connectionProfile,
    built,
    agentKind: 'inquiry',
    maxAgentTurns,
    textBlockOptions: researchOnlyTextBlockToolOptions({
      search: true,
      webSearch: !!connectionProfile.allowWebSearch,
      researchKit: 'full',
    }),
  })

  const systemPrompt = buildBrahmaSystemPrompt({
    profile: connectionProfile,
    toolInstructions,
    includeSqlAccess: true,
  })

  // Operator surface (character-less, all-stores). Tool side effects (SQL reads,
  // doc writes) stand; the result MESSAGES are threaded in-memory only and
  // never persisted to the Salon.
  const toolContext: ToolExecutionContext = {
    chatId,
    userId,
    operatorSurface: true,
    toolOffer: built.offer,
    customToolEffects: built.customToolEffects,
    pluginToolEffects: built.pluginToolEffects,
    ...(effectCeiling ? { effectCeiling } : {}),
    ...newWardrobeTurnContainers(),
  }
  logger.debug('Brahma one-shot tool context built', { chatId, effectCeiling: effectCeiling ?? null })

  // Where it was asked from (title and id only), so "now" and "here" resolve.
  let askedFromChat: Awaited<ReturnType<typeof repos.chats.findById>> = null
  try {
    askedFromChat = await repos.chats.findById(chatId)
  } catch (error) {
    logger.debug('Brahma one-shot could not read the asking chat; no asked-from note', {
      chatId,
      error: getErrorMessage(error),
    })
  }
  const note = askedFromNote(askedFromChat)
  logger.debug('Brahma one-shot asked-from note', { chatId, present: note !== null })
  const userMessage = note ? `${note}\n\n${question}` : question

  // ISOLATION: the loop's slate is system + the single question only — never
  // the Salon transcript. Nothing is written to the chat's stream; the work is
  // shown through an agent run, which the asking chat's log reads.
  const run = openAgentRun({ scope: chatId, kind: 'brahma', actor: 'Brahma' })
  // The asking turn's Stop; outside a turn, the run's.
  const stop = currentTurnStopSignal() ?? currentRunStopSignal()
  const stoppedResult = (): BrahmaQueryResult => {
    logger.info('Brahma one-shot stopped; no answer to post', { chatId })
    return { ok: false, stopped: true }
  }
  try {
    const result = await runOneShotToolLoop({
      repos,
      agentKind: 'inquiry',
      userId,
      chatId,
      connectionProfile,
      apiKey,
      systemPrompt,
      userMessage,
      tools: built,
      toolContext,
      maxAgentTurns,
      controller: run.controller,
      encoder: run.encoder,
      onReasoning: run.reasoning,
      signal: stop,
      statusContext: { characterName: 'Brahma Console', characterId: '' },
      logLabel: 'Brahma one-shot',
    })

    // Asked of the signal and not of the result: an answer that came whole with
    // the Stop, or beside calls that the Stop left unrun, is not posted either.
    if (stop?.aborted) return stoppedResult()
    if (!result.ok) return { ok: false, detail: result.detail }
    if (result.salvaged) {
      logger.info('Brahma one-shot gave no answer; its tool results are not handed on', {
        chatId,
        cause: result.salvageCause,
        turns: result.turns,
        toolsExecuted: result.toolsExecuted,
      })
      return { ok: false, detail: noAnswerDetail(result.salvageCause, maxAgentTurns) }
    }
    return {
      ok: true,
      answer: result.answer,
      ...(result.endedWithoutReason ? { endedWithoutReason: true as const } : {}),
    }
  } catch (error) {
    // Outside a turn, a stopped model call throws instead of ending quietly.
    if (stop?.aborted) return stoppedResult()
    throw error
  } finally {
    run.end()
  }
}
