/**
 * Realtime invalidation bus
 *
 * The parent process's one fan-out point for "this slice of server state just
 * changed." Publishers call {@link publishRealtime}; every open tab gets a
 * ~40-byte hint and decides for itself whether it cares.
 *
 * Design notes:
 *   - **`globalThis`-backed singleton**, the same HMR-survival trick the
 *     activity registry uses: the dev server re-evaluates changed modules,
 *     and a fresh module instance holding an empty socket set would silently
 *     strand every connected client.
 *   - **Coalescing is mandatory, not a nicety.** An `EMBEDDING_REINDEX_ALL`
 *     sweep completes thousands of jobs and a memory-extraction batch commits
 *     dozens of writes; without a trailing-edge debounce per topic(+id) the
 *     socket would carry a storm the UI can't use. Clients are built to
 *     tolerate both duplicates (invalidation is idempotent) and gaps (a
 *     reconnect invalidates everything), so collapsing is always safe.
 *   - **Parent process only.** Job handlers run in the forked child, which
 *     owns no sockets; their changes reach here through the existing IPC (the
 *     activity mirror and the committed write batch). Importing this module in
 *     the child is harmless — every publish is a no-op — so shared code paths
 *     like `queue-service` need no guard of their own.
 *
 * @module lib/realtime/bus
 */

import type { WebSocket } from 'ws';

import { logger } from '@/lib/logger';
import {
  REALTIME_PROTOCOL_VERSION,
  type RealtimeEvent,
  type RealtimeTopic,
} from '@/lib/schemas/realtime.types';
import { isJobChild } from '@/lib/process/runtime';
import { getErrorMessage } from '@/lib/error-utils';

const log = logger.child({ module: 'realtime-bus' });

/**
 * Trailing-edge debounce window. Long enough to swallow a job batch's worth of
 * completions, short enough that a chip lighting up still feels immediate.
 */
const COALESCE_WINDOW_MS = 250;

/** Running in the forked job child, where publishing is a no-op. */
const IS_JOB_CHILD = isJobChild();

interface PendingEvent {
  topic: string;
  id?: string;
  timer: ReturnType<typeof setTimeout>;
  /** How many publishes this pending event has absorbed, for the debug log. */
  coalesced: number;
}

interface BusState {
  sockets: Set<WebSocket>;
  pending: Map<string, PendingEvent>;
  /** Deliveries that came due while held for a lock; null or absent when not held. */
  held?: Array<() => void> | null;
  /** How many {@link holdRealtimeWhile} changes are under way. */
  settling?: number;
  /** Deliveries that came due while one was; delivered when the last of them ends. */
  unsettled?: Array<() => void>;
}

declare global {
  var __quilltapRealtimeBus: BusState | undefined;
}

function state(): BusState {
  if (!global.__quilltapRealtimeBus) {
    global.__quilltapRealtimeBus = { sockets: new Set(), pending: new Map() };
  }
  return global.__quilltapRealtimeBus;
}

function pendingKey(topic: string, id?: string): string {
  return id ? `${topic}:${id}` : topic;
}

/**
 * Send one event to every open socket. Per-socket failures are swallowed and
 * the socket dropped — a wedged client must never stall a publisher.
 */
function fanOut(event: RealtimeEvent): void {
  const s = state();
  if (s.sockets.size === 0) {
    log.debug('Realtime event dropped — no listeners', { topic: event.topic, id: event.id });
    return;
  }

  const frame = JSON.stringify(event);
  let delivered = 0;
  for (const ws of [...s.sockets]) {
    try {
      ws.send(frame);
      delivered++;
    } catch (err) {
      s.sockets.delete(ws);
      log.debug('Realtime send failed; dropping socket', {
        topic: event.topic,
        error: getErrorMessage(err),
      });
    }
  }
  log.debug('Realtime event fanned out', { topic: event.topic, id: event.id, delivered });
}

/**
 * Announce that `topic` (optionally, just row `id` within it) has changed.
 *
 * Cheap and fire-and-forget: safe to call from any parent-process chokepoint,
 * including hot ones. Repeated calls inside the debounce window collapse into
 * a single delivered event on the trailing edge.
 *
 * @example
 * publishRealtime('jobs')
 * publishRealtime('chats', chatId)
 */
export function publishRealtime(topic: RealtimeTopic | string, id?: string): void {
  if (IS_JOB_CHILD) return;

  const s = state();
  const key = pendingKey(topic, id);
  const existing = s.pending.get(key);
  if (existing) {
    existing.coalesced++;
    return;
  }

  const flush = () => {
    if (s.held) {
      s.held.push(flush);
      log.debug('Realtime event held — the instance is locked', { topic, id });
      return;
    }
    if (s.settling) {
      (s.unsettled ??= []).push(flush);
      log.debug('Realtime event held — a change is not whole yet', { topic, id });
      return;
    }
    const entry = s.pending.get(key);
    s.pending.delete(key);
    fanOut({
      v: REALTIME_PROTOCOL_VERSION,
      topic,
      ...(id ? { id } : {}),
      at: Date.now(),
    });
    if (entry && entry.coalesced > 0) {
      log.debug('Realtime publish flushed', { topic, id, coalesced: entry.coalesced });
    }
  };
  const timer = setTimeout(flush, COALESCE_WINDOW_MS);
  // Never hold the process open for a pending invalidation hint.
  timer.unref?.();

  s.pending.set(key, { topic, id, timer, coalesced: 0 });
  log.debug('Realtime publish queued', { topic, id });
}

/**
 * Hold every event back for a lock. A socket opened before the lock stays open
 * through it and must hear nothing until {@link releaseRealtime}; what comes
 * due meanwhile is kept, so a tab left open still catches up.
 */
export function holdRealtime(): void {
  const s = state();
  s.held ??= [];
  log.debug('Realtime events held for a lock', { sockets: s.sockets.size });
}

/** End a {@link holdRealtime} and deliver what it held. A no-op when nothing was held. */
export function releaseRealtime(): void {
  const s = state();
  const held = s.held;
  if (!held) return;
  s.held = null;
  log.debug('Realtime events released after an unlock', { events: held.length });
  for (const deliver of held) deliver();
}

/**
 * Run a change that is several writes, and let no event out until it has ended
 * (#1165). Each write publishes its own hint, and one that came due between two
 * of them would send a window to read a change that is half made. What comes due
 * meanwhile is delivered when `work` ends, done or failed; nothing is dropped.
 * Every topic waits, not only those of `work`, and for no longer than `work`
 * runs, so `work` is database writes and nothing that waits on a model, a person
 * or the network.
 */
export async function holdRealtimeWhile<T>(work: () => Promise<T>): Promise<T> {
  if (IS_JOB_CHILD) return work();
  const s = state();
  s.settling = (s.settling ?? 0) + 1;
  try {
    return await work();
  } finally {
    s.settling = Math.max(0, (s.settling ?? 1) - 1);
    if (s.settling === 0 && s.unsettled?.length) {
      const due = s.unsettled;
      s.unsettled = [];
      log.debug('Realtime events released after a change ended', { events: due.length });
      for (const deliver of due) deliver();
    }
  }
}

/**
 * Register a freshly upgraded socket. Returns a detach function; the handler
 * calls it on `close`/`error`.
 */
export function attachRealtimeSocket(ws: WebSocket): () => void {
  const s = state();
  s.sockets.add(ws);
  log.debug('Realtime socket attached', { sockets: s.sockets.size });

  let detached = false;
  return () => {
    if (detached) return;
    detached = true;
    s.sockets.delete(ws);
    log.debug('Realtime socket detached', { sockets: s.sockets.size });
  };
}

/** How many clients are currently listening. Diagnostics and tests. */
export function realtimeListenerCount(): number {
  return state().sockets.size;
}

/** Test seam: drop every socket and cancel every pending flush. */
export function __resetRealtimeBusForTests(): void {
  const s = state();
  for (const entry of s.pending.values()) clearTimeout(entry.timer);
  s.pending.clear();
  s.held = null;
  s.settling = 0;
  s.unsettled = [];
  s.sockets.clear();
}
