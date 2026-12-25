/**
 * Turn control — the operator's two ways of cutting in on a Salon chain, and
 * the Stop of every other conversation that streams.
 *
 * A Salon send runs its whole chain of character turns inside one SSE stream
 * (`handleSendMessage` → `executeTurnChain`). While that stream is open the
 * operator can:
 *
 *   - **Raise a hand** (soft interrupt). The next character to take the floor
 *     is asked, in its own turn prompt, whether to yield to the operator
 *     (`[YIELD]`) or carry on regardless. The hand is consumed by that one
 *     turn; a decline lowers it silently. See `yield-signal.ts`.
 *   - **Stop** (hard interrupt). The in-flight provider stream is abandoned at
 *     once; whatever prose had already streamed is kept as the character's
 *     reply, tools already run stay run, and no further tool call, recovery
 *     retry or chained turn starts.
 *
 * A conversation outside the Salon — the Brahma Console, Calliope (both
 * through `runConsoleTurn`), a help chat — has the Stop and not the hand. Its
 * run registers here in the same way, and is stopped through
 * `lib/api/stop-conversation.ts`.
 *
 * **Only a stop ends a run early.** A client that goes away (a reload, a
 * dropped connection) does not: the run goes on to its end and saves what it
 * makes.
 *
 * A regenerate is a run like a send (`runSwipeRegeneration`), but a stopped one
 * keeps nothing: the line it would have replaced stands.
 *
 * Each open stream registers a handle here for its lifetime
 * (`runWithTurnControl`), and the handle is also the ambient
 * `AsyncLocalStorage` store, so code deep in the turn (`streamMessage`, the
 * tool loops, the finalizer) asks about *its own* stream without a chatId
 * lookup — a stop aimed at a stream that is still winding down never touches
 * a fresh send made a moment later.
 *
 * A change to the room that a turn must see whole — a disguise put on, taken
 * off or changed (lib/disguises/wear.ts) — runs as a **room change**
 * (`runRoomChange`): it waits for the streams already open, and every stream
 * that opens after it waits for it before its body runs (#452).
 *
 * The HTTP actions (`?action=stop-turn`, `?action=raise-hand`) run in a
 * different route bundle from the SSE stream, so the registry is a
 * `processSingleton` (bug 235). It is in-process only: autonomous-room turns
 * run in the job child, where nothing ever stops or interrupts them.
 *
 * Server-only (`node:async_hooks`).
 *
 * @module chat/turn-control
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { logger } from '@/lib/logger'
import { runStoppable } from '@/lib/process/stoppable-runs'
import { publishRealtime } from '@/lib/realtime/bus'
import { processSingleton } from '@/lib/utils/process-singleton'

interface TurnControlEntry {
  readonly chatId: string
  readonly controller: AbortController
  /** This run opens the chat; a send made meanwhile waits for it. */
  readonly opening: boolean
  /** The operator's hand is up and no character has been asked yet. */
  handRaised: boolean
  /** Resolves when the stream's work has finished, stopped or not. */
  readonly settled: Promise<void>
  readonly settle: () => void
  /**
   * Send one SSE keep-alive ping down this stream; false once it has closed.
   * For work that waits a long time inside a turn with nothing to say — a
   * custom-tool run held for the operator (lib/pascal/intervention/).
   */
  readonly keepAlive?: () => boolean
}

/** One room change in flight (see {@link runRoomChange}). */
interface RoomChangeEntry {
  readonly chatId: string
  readonly label: string
  /** Resolves when the change has finished, thrown or not. */
  readonly settled: Promise<void>
}

interface TurnControlState {
  byChat: Map<string, Set<TurnControlEntry>>
  /** Room changes registered and not yet finished, per chat, in registration order. */
  roomChanges: Map<string, Set<RoomChangeEntry>>
  als: AsyncLocalStorage<TurnControlEntry>
}

const state = processSingleton<TurnControlState>('chat.turnControl', () => ({
  byChat: new Map(),
  roomChanges: new Map(),
  als: new AsyncLocalStorage<TurnControlEntry>(),
}))

/**
 * A process singleton outlives a hot reload, so a state object made by an
 * older copy of this module may lack the `roomChanges` map.
 */
function roomChangeMap(): Map<string, Set<RoomChangeEntry>> {
  if (!state.roomChanges) state.roomChanges = new Map()
  return state.roomChanges
}

/**
 * Run one stream's work under a turn-control handle. Everything `fn`
 * awaits inherits the handle; it is unregistered (and its `settled` promise
 * resolved) when `fn` finishes, however it finishes.
 *
 * The stream is also a run the lock stops (`lib/process/stoppable-runs.ts`),
 * by the operator's own hard stop: the turn ends as a stopped turn does.
 * `close` shuts the stream if it is still open when the lock stops waiting.
 */
export async function runWithTurnControl<T>(
  chatId: string,
  fn: () => Promise<T>,
  options: {
    keepAlive?: () => boolean
    close?: () => void
    /** What the run is called in the log. Defaults to `salon-stream`. */
    label?: string
    /** The run opens the chat (the Green Room and the greeting): see {@link hasRunToWaitFor}. */
    opening?: boolean
  } = {}
): Promise<T> {
  let settle: () => void = () => {}
  const settled = new Promise<void>((resolve) => { settle = resolve })
  const entry: TurnControlEntry = {
    chatId,
    controller: new AbortController(),
    opening: options.opening === true,
    handRaised: false,
    settled,
    settle,
    ...(options.keepAlive ? { keepAlive: options.keepAlive } : {}),
  }

  let entries = state.byChat.get(chatId)
  if (!entries) {
    entries = new Set()
    state.byChat.set(chatId, entries)
  }
  entries.add(entry)
  // Snapshot the room changes already in flight in the same synchronous step
  // as registering: a change registered before this stream is waited on; one
  // registered after it sees this stream and waits for it instead.
  const pendingChanges = Array.from(roomChangeMap().get(chatId) ?? [])
  logger.debug('[TurnControl] Stream registered', {
    chatId,
    openStreams: entries.size,
    pendingRoomChanges: pendingChanges.length,
  })

  try {
    if (pendingChanges.length > 0) {
      logger.debug('[TurnControl] Stream waiting for room change(s) in flight', {
        chatId,
        changes: pendingChanges.map((c) => c.label),
      })
      await Promise.all(pendingChanges.map((c) => c.settled))
      logger.debug('[TurnControl] Room change(s) finished; stream proceeding', { chatId })
    }
    return await runStoppable(
      options.label ?? 'salon-stream',
      () => state.als.run(entry, fn),
      {
        onStop: () => {
          entry.handRaised = false
          entry.controller.abort()
        },
        close: options.close,
      },
    )
  } finally {
    entries.delete(entry)
    if (entries.size === 0) state.byChat.delete(chatId)
    entry.settle()
    // What the run made is saved: a page that did not hold its stream reads it now.
    publishRealtime('chatRuns', chatId)
    logger.debug('[TurnControl] Stream unregistered', {
      chatId,
      stopped: entry.controller.signal.aborted,
      openStreams: entries.size,
    })
  }
}

/**
 * Is a run open for this conversation in this process? What a page reads on
 * load, to know that a reply it does not hold the stream of is being written.
 * The end of every run is announced as `chatRuns`. An autonomous room's turns
 * run in the job child, and are not counted.
 */
export function isRunOpen(chatId: string): boolean {
  return state.byChat.has(chatId)
}

/** What a send is told when it would run beside an open run. */
export const RUN_OPEN_MESSAGE =
  'A reply is still being written in this conversation. Wait for it to end, or stop it, and try again.'

/** The `code` of that refusal, on every 409 that makes it. */
export const RUN_OPEN_CODE = 'RUN_OPEN'

/**
 * Would a send now run beside another? An opening does not count: a send made
 * during one waits for it (`waitForOpening`). Asked through
 * `lib/api/second-run.ts`.
 */
export function hasRunToWaitFor(chatId: string): boolean {
  return Array.from(state.byChat.get(chatId) ?? []).some((entry) => !entry.opening)
}

/**
 * The stop signal of the stream this code is running inside, or undefined
 * outside a registered stream (a one-shot agent run, autonomous rooms in the
 * job child).
 */
export function currentTurnStopSignal(): AbortSignal | undefined {
  return state.als.getStore()?.controller.signal
}

/**
 * The keep-alive ping of the stream this code is running inside, or undefined
 * outside a registered Salon stream (or one registered without a pinger).
 */
export function currentTurnKeepAlive(): (() => boolean) | undefined {
  return state.als.getStore()?.keepAlive
}

/** Has the operator hard-stopped the stream this code is running inside? */
export function isCurrentTurnStopped(): boolean {
  return state.als.getStore()?.controller.signal.aborted === true
}

/**
 * Consume the operator's raised hand for the turn about to be built. Returns
 * true at most once per raise: the first character asked is the only one
 * asked. A stopped stream never offers a yield.
 */
export function takeRaisedHand(): boolean {
  const entry = state.als.getStore()
  if (!entry || !entry.handRaised || entry.controller.signal.aborted) return false
  entry.handRaised = false
  logger.debug('[TurnControl] Raised hand consumed by the next speaker', { chatId: entry.chatId })
  return true
}

/**
 * Wait until every stream that opened for this chat BEFORE the calling one has
 * finished. A whisper uses this to queue behind a chain already running rather
 * than start a second speaker beside it (bug 258).
 *
 * Only earlier streams are awaited (a `Set` iterates in insertion order), so
 * two waiting streams can never wait on each other. A stream opened later is
 * none of this one's business. Called outside a registered stream, it waits on
 * every open stream for the chat. Returns how many streams it waited on.
 */
export async function waitForEarlierTurns(chatId: string): Promise<number> {
  const self = state.als.getStore()
  const earlier: TurnControlEntry[] = []
  for (const entry of state.byChat.get(chatId) ?? []) {
    if (entry === self) break
    earlier.push(entry)
  }
  if (earlier.length === 0) return 0

  logger.debug('[TurnControl] Waiting for earlier stream(s) to finish', { chatId, streams: earlier.length })
  await Promise.all(earlier.map((e) => e.settled))
  logger.debug('[TurnControl] Earlier stream(s) finished', { chatId, streams: earlier.length })
  return earlier.length
}

/**
 * Run a change to the room that no turn may straddle (#452). The change waits
 * for every stream already open for the chat (earlier than the caller's own,
 * when called inside one), and every stream that opens while it is registered
 * waits for it to finish before its body runs — so a turn sees the room
 * either wholly before the change or wholly after it, never half-way (a new
 * disguise over the old outfit and avatar).
 *
 * Why this is deadlock-free: registration is a single total order. A stream,
 * as it registers, snapshots only the changes registered before it; a change,
 * as it registers, snapshots only the streams registered before it. Each side
 * waits only on entries earlier than itself, so no wait can close a cycle — a
 * change never waits on a stream that is waiting on it. (Awaiting the
 * `disguise:<chatId>` write chain from the turn path instead would not have
 * that order: the chain's tail is queued *after* the change waits for the
 * turns, so a turn awaiting the tail could be awaited by the very op behind it.)
 *
 * Changes do not serialise against one another here; a caller that needs that
 * (the disguise operations) adds its own per-chat chain inside `fn`. Never
 * start a stream for the same chat from inside `fn` and wait on it: it would
 * wait for this change.
 */
export async function runRoomChange<T>(chatId: string, label: string, fn: () => Promise<T>): Promise<T> {
  const self = state.als.getStore()
  const earlier: TurnControlEntry[] = []
  for (const entry of state.byChat.get(chatId) ?? []) {
    if (entry === self) break
    earlier.push(entry)
  }

  let settle: () => void = () => {}
  const settled = new Promise<void>((resolve) => { settle = resolve })
  const change: RoomChangeEntry = { chatId, label, settled }
  const changes = roomChangeMap()
  let set = changes.get(chatId)
  if (!set) {
    set = new Set()
    changes.set(chatId, set)
  }
  set.add(change)
  logger.debug('[TurnControl] Room change registered', {
    chatId,
    label,
    earlierStreams: earlier.length,
    changesInFlight: set.size,
  })

  try {
    if (earlier.length > 0) {
      logger.debug('[TurnControl] Room change waiting for earlier stream(s)', { chatId, label, streams: earlier.length })
      await Promise.all(earlier.map((e) => e.settled))
    }
    return await fn()
  } finally {
    set.delete(change)
    if (set.size === 0 && changes.get(chatId) === set) changes.delete(chatId)
    settle()
    logger.debug('[TurnControl] Room change finished', { chatId, label, changesInFlight: set.size })
  }
}

/**
 * Raise (or lower) the operator's hand on every open stream for the chat.
 * Returns how many streams heard it — zero means nothing was running, and the
 * floor is already the operator's.
 */
export function setHandRaised(chatId: string, raised: boolean): number {
  const entries = state.byChat.get(chatId)
  if (!entries) return 0
  let count = 0
  for (const entry of entries) {
    if (entry.controller.signal.aborted) continue
    entry.handRaised = raised
    count++
  }
  logger.debug('[TurnControl] Hand state set', { chatId, raised, streams: count })
  return count
}

export interface StopActiveTurnsResult {
  /** How many open streams were told to stop. */
  stopped: number
  /** Whether every stopped stream finished its cleanup inside the timeout. */
  settled: boolean
}

/**
 * Hard-stop every open stream for the chat and wait (bounded) for them to
 * finish saving what they had. The caller sets any pause *before* calling,
 * so the chain's next decision already reads it.
 */
export async function stopActiveTurns(
  chatId: string,
  options: { settleTimeoutMs?: number } = {},
): Promise<StopActiveTurnsResult> {
  const entries = Array.from(state.byChat.get(chatId) ?? [])
  if (entries.length === 0) {
    logger.debug('[TurnControl] Stop requested with no open stream', { chatId })
    return { stopped: 0, settled: true }
  }

  for (const entry of entries) {
    entry.handRaised = false
    entry.controller.abort()
  }
  logger.info('[TurnControl] Stopping open stream(s)', { chatId, streams: entries.length })

  const timeoutMs = options.settleTimeoutMs ?? 15_000
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs)
  })
  const settled = await Promise.race([
    Promise.all(entries.map((e) => e.settled)).then(() => true as const),
    timedOut,
  ])
  if (timer) clearTimeout(timer)

  if (!settled) {
    logger.warn('[TurnControl] Stopped stream(s) did not settle in time', { chatId, timeoutMs })
  }
  return { stopped: entries.length, settled }
}
