/**
 * The agent-run registry — the log of every tool loop that has no stream of
 * its own.
 *
 * A tool loop converses with a model and runs tools until it has an answer,
 * which can take minutes. Most loops run inside a stream the operator is
 * watching (a Salon turn, a console, the Scenario Builder, Atlas lore, the
 * wardrobe designer) and show their work there. Three are started from
 * *inside* something else and used to run in silence:
 *
 *  - a Carina answerer (`lib/services/carina/carina.service.ts`),
 *  - Brahma consulted inline (`lib/services/brahma-console/one-shot.service.ts`),
 *  - a custom tool's researched consult (`lib/pascal/llm-research.ts`).
 *
 * Each of those opens a run here ({@link openAgentRun}) and hands its loop the
 * run's `controller` and `encoder`. The encoder is an observed one
 * (`observedFrameEncoder`), so the frames the loop already writes — tool calls
 * detected, tool results, reasoning — are folded into the run's log by the
 * same rule the browser uses (`applyToolCallFrame`). The client reads the log
 * through `GET /api/v1/system/agent-runs?scope=…` and is told to look again by
 * the `agentRuns` realtime topic, scoped by the run's scope (a chat id, or the
 * Workbench).
 *
 * Design notes:
 *  - **In memory, one per process** (`processSingleton`): the read route and
 *    the stream that started the run live in different bundles. Nothing is
 *    persisted — the durable trace of a run is its LLM log rows.
 *  - **A log, never a transcript.** Tool results are dropped, arguments are
 *    flattened to short scalars and reasoning is kept to its tail. Reasoning
 *    is DISPLAY ONLY and is never fed to a model.
 *  - **The job child mirrors to the parent.** An autonomous room's turn runs
 *    in the forked child, which owns no sockets; a run opened there is sent up
 *    as throttled snapshots (`ChildAgentRunMessage`) and dropped when the
 *    child exits, so a crash cannot strand a run in the log.
 *
 * @module lib/agent-runs/registry
 */

import { truncateText } from '@/lib/utils/truncate-text'
import { randomUUID } from 'node:crypto'

import { logger } from '@/lib/logger'
import { processSingleton } from '@/lib/utils/process-singleton'
import { publishRealtime } from '@/lib/realtime/bus'
import { observedFrameEncoder, type StreamFrame } from '@/lib/chat/stream-frames'
import {
  applyToolCallFrame,
  EMPTY_AGENT_TOOL_CALL_STATE,
  type AgentStreamToolCall,
  type AgentToolCallState,
} from '@/lib/chat/tool-call-fold'
import type { ChildAgentRunMessage } from '@/lib/background-jobs/ipc-types'
import type { AgentRunKind, AgentRunToolCallView, AgentRunView } from './types'

const CONTEXT = 'agent-runs'

/** The longest a flattened argument or an error line may be. */
const MAX_LINE_CHARS = 300

/** How much of a model call's reasoning the log keeps: its tail. */
const MAX_REASONING_CHARS = 12_000

/**
 * How often, at most, streaming reasoning is announced. A model's thinking
 * arrives many times a second; twice a second reads as live and halves the
 * hints, the re-reads and the lines they log. Tool calls are announced at once.
 */
const REASONING_ANNOUNCE_INTERVAL_MS = 500

/** How often, at most, the job child sends a run's snapshot to the parent. */
const CHILD_MIRROR_INTERVAL_MS = 300

interface Entry {
  origin: 'local' | 'child'
  read: () => AgentRunView
}

interface RegistryState {
  runs: Map<string, Entry>
}

const state = processSingleton<RegistryState>('agentRuns.registry', () => ({ runs: new Map() }))

/** True when this module is running inside the forked job-runner child. */
function isJobChild(): boolean {
  return process.env.QUILLTAP_JOB_CHILD === '1' && typeof process.send === 'function'
}

function sendToParent(message: ChildAgentRunMessage): void {
  try {
    process.send!(message)
  } catch {
    // The parent may have gone away mid-run. It drops every mirrored run when
    // the child exits, so a lost message cannot strand one.
  }
}

/** Tell every open tab the scope's runs changed. A no-op in the job child. */
function announce(scope: string): void {
  publishRealtime('agentRuns', scope)
}

function cut(text: string, max: number): string {
  return truncateText(text, max)
}

function flattenArgument(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'string') return cut(value, MAX_LINE_CHARS)
  if (value === null || value === undefined) return undefined
  try {
    return cut(JSON.stringify(value), MAX_LINE_CHARS)
  } catch {
    return undefined
  }
}

function toToolCallView(call: AgentStreamToolCall): AgentRunToolCallView {
  const args: AgentRunToolCallView['arguments'] = {}
  for (const [key, value] of Object.entries(call.arguments ?? {})) {
    const flat = flattenArgument(value)
    if (flat !== undefined) args[key] = flat
  }
  return {
    name: call.name,
    arguments: args,
    pending: call.pending,
    ...(call.success !== undefined ? { success: call.success } : {}),
    ...(call.error ? { error: cut(call.error, MAX_LINE_CHARS) } : {}),
  }
}

function tailOf(reasoning: string): string {
  return reasoning.length > MAX_REASONING_CHARS ? `…${reasoning.slice(-MAX_REASONING_CHARS)}` : reasoning
}

export interface OpenAgentRunInit {
  /** The chat the run was started from, or `WORKBENCH_AGENT_RUN_SCOPE`. */
  scope: string
  kind: AgentRunKind
  /** Who is at work: the answerer's name, "Brahma", or "Pascal". */
  actor: string
  /** What the work is for (a custom tool's title), when there is something to name. */
  subject?: string | null
}

/**
 * A run's writer. Hand `controller` and `encoder` to the tool loop
 * (`runOneShotToolLoop`, or `processToolCalls` directly) and `reasoning` to
 * its reasoning callback, and call `end` in a `finally`.
 */
export interface AgentRunHandle {
  readonly id: string
  /** The loop's controller: a sink. The run's frames are read through `encoder`. */
  readonly controller: { enqueue: (data: Uint8Array) => void }
  /** The loop's encoder: every frame written with it is folded into the log. */
  readonly encoder: TextEncoder
  /** The current model call's reasoning so far — cumulative, so it replaces. */
  reasoning: (text: string) => void
  /** The run is over, however it ended. Idempotent; later frames are ignored. */
  end: () => void
}

/**
 * Open a run in the log. Never throws: the log is an observer, and a run it
 * cannot record still runs.
 */
export function openAgentRun(init: OpenAgentRunInit): AgentRunHandle {
  const id = randomUUID()
  const base = {
    id,
    scope: init.scope,
    kind: init.kind,
    actor: init.actor,
    subject: init.subject?.trim() || null,
    startedAt: Date.now(),
  }
  let tools: AgentToolCallState = EMPTY_AGENT_TOOL_CALL_STATE
  let reasoning = ''
  let ended = false
  let mirrorTimer: ReturnType<typeof setTimeout> | null = null
  let reasoningTimer: ReturnType<typeof setTimeout> | null = null

  const read = (): AgentRunView => ({
    ...base,
    toolCalls: tools.toolCalls.map(toToolCallView),
    reasoning: tailOf(reasoning),
  })

  const changed = (): void => {
    announce(base.scope)
    if (!isJobChild() || mirrorTimer) return
    mirrorTimer = setTimeout(() => {
      mirrorTimer = null
      if (!ended) sendToParent({ type: 'agent-run', event: 'update', run: read() })
    }, CHILD_MIRROR_INTERVAL_MS)
    mirrorTimer.unref?.()
  }

  // The text is kept as it arrives, so a read is always current; only the
  // announcement waits for the interval's trailing edge.
  const setReasoning = (text: string): void => {
    if (ended || text === reasoning) return
    reasoning = text
    if (reasoningTimer) return
    reasoningTimer = setTimeout(() => {
      reasoningTimer = null
      if (!ended) changed()
    }, REASONING_ANNOUNCE_INTERVAL_MS)
    reasoningTimer.unref?.()
  }

  const observe = (frame: StreamFrame): void => {
    if (ended) return
    if (frame.kind === 'reasoning') {
      setReasoning(frame.text)
      return
    }
    const next = applyToolCallFrame(tools, frame)
    if (next === tools) return
    tools = next
    // A tool call carries whatever reasoning was waiting to be announced.
    if (reasoningTimer) clearTimeout(reasoningTimer)
    reasoningTimer = null
    changed()
  }

  state.runs.set(id, { origin: 'local', read })
  announce(base.scope)
  if (isJobChild()) sendToParent({ type: 'agent-run', event: 'update', run: read() })
  logger.debug('Agent run opened', {
    context: CONTEXT,
    runId: id,
    scope: base.scope,
    kind: base.kind,
    actor: base.actor,
    subject: base.subject,
  })

  return {
    id,
    controller: { enqueue: () => {} },
    encoder: observedFrameEncoder(observe),
    reasoning: setReasoning,
    end: () => {
      if (ended) return
      ended = true
      if (mirrorTimer) clearTimeout(mirrorTimer)
      if (reasoningTimer) clearTimeout(reasoningTimer)
      mirrorTimer = null
      reasoningTimer = null
      state.runs.delete(id)
      announce(base.scope)
      if (isJobChild()) sendToParent({ type: 'agent-run', event: 'end', id })
      logger.debug('Agent run ended', {
        context: CONTEXT,
        runId: id,
        scope: base.scope,
        kind: base.kind,
        toolCalls: tools.toolCalls.length,
        elapsedMs: Date.now() - base.startedAt,
      })
    },
  }
}

/** The runs under way in a scope, oldest first. */
export function listAgentRuns(scope: string): AgentRunView[] {
  const runs: AgentRunView[] = []
  for (const entry of state.runs.values()) {
    const run = entry.read()
    if (run.scope === scope) runs.push(run)
  }
  return runs.sort((a, b) => a.startedAt - b.startedAt)
}

function isAgentRunView(value: unknown): value is AgentRunView {
  if (!value || typeof value !== 'object') return false
  const run = value as Partial<AgentRunView>
  return (
    typeof run.id === 'string' &&
    typeof run.scope === 'string' &&
    typeof run.kind === 'string' &&
    typeof run.actor === 'string' &&
    typeof run.startedAt === 'number' &&
    Array.isArray(run.toolCalls) &&
    typeof run.reasoning === 'string'
  )
}

/**
 * Apply a run snapshot (or its end) reported by the job-runner child. Parent
 * side only; called from the host's IPC message router.
 */
export function applyChildAgentRun(message: ChildAgentRunMessage): void {
  if (message.event === 'end') {
    const entry = state.runs.get(message.id)
    if (!entry || entry.origin !== 'child') return
    const { scope } = entry.read()
    state.runs.delete(message.id)
    announce(scope)
    return
  }
  if (!isAgentRunView(message.run)) {
    logger.warn('Agent run snapshot from the job child was malformed; ignored', { context: CONTEXT })
    return
  }
  const run = message.run
  state.runs.set(run.id, { origin: 'child', read: () => run })
  announce(run.scope)
}

/**
 * Drop every run mirrored from the child. Called when the child exits for any
 * reason — a crash mid-run would otherwise leave its log showing forever.
 */
export function resetChildAgentRuns(): void {
  const scopes = new Set<string>()
  for (const [id, entry] of state.runs) {
    if (entry.origin !== 'child') continue
    scopes.add(entry.read().scope)
    state.runs.delete(id)
  }
  if (scopes.size > 0) {
    logger.debug('Agent runs mirrored from the job child dropped', { context: CONTEXT, scopes: scopes.size })
  }
  for (const scope of scopes) announce(scope)
}

/** Test hook: drop every run. */
export function __resetAgentRunsForTests(): void {
  state.runs.clear()
}
