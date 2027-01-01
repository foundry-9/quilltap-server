/**
 * Autonomous Room Service (4.6 Private Character Rooms)
 *
 * Manual-start entry point. The scheduled-run path lives in
 * `lib/background-jobs/handlers/autonomous-room-schedule-tick.ts`; both
 * funnel into the same run-start contract (`runStartPatch` /
 * `postRunStartAnnouncement` in `autonomous-room-announce.ts`): generate a
 * fresh runId, flip the row straight to `runState = 'running'` with the
 * per-run counters zeroed, advance any consumed cron slot, enqueue the first
 * `AUTONOMOUS_ROOM_TURN`, and post the "run begun" banner. Flipping to
 * `running` at request time (rather than parking at `idle` for the turn job to
 * promote) is what lets the Salon header badges reflect the live status the
 * instant the household hits start/resume, instead of lagging until the first
 * turn comes around. The turn handler runs the turns from there.
 */

import { createHash, randomUUID } from 'node:crypto';
import { getRepositories } from '@/lib/repositories/factory';
import { cancelJob, enqueueAutonomousRoomTurn, getPendingJobsForChat } from '@/lib/background-jobs/queue-service';
import { beginAutonomousRun } from '@/lib/background-jobs/handlers/autonomous-run-start';
import { logger } from '@/lib/logger';
import { publishRealtime } from '@/lib/realtime/bus';
import { computeNextRunFromCron, slotAfterRun } from './autonomous-room-cron';
import { DAILY_BUDGET_SPENT_MESSAGE, dailyBudgetStanding } from './autonomous-room-daily-budget';
import { NOT_COMPLETED } from '@/lib/schemas/job-status-sets';
import type { BackgroundJob, ChatMetadataBase } from '@/lib/schemas/types';
import { getInstanceSettings } from '@/lib/instance-settings';
import { isUnreadableError } from '@/lib/database/repository-errors';
import { resolveChatSetting } from '@/lib/settings/chat-ladder';
import { getErrorMessage } from '@/lib/error-utils';

const HANDLER = 'autonomous-room.service';

export type StartManualRunResult =
  | { ok: true; runId: string; jobId: string }
  | { ok: false; reason: 'not_autonomous' | 'already_running' | 'chat_not_found' | 'daily_budget_spent'; message: string };

/**
 * Start an autonomous-room run manually, immediately. Rejects if the chat
 * isn't autonomous, or if there's already a non-terminal run in flight
 * (running). Idle/paused/budgetExhausted rooms are eligible — the new
 * runId atomically supersedes any prior state.
 */
export async function startAutonomousRoomManually(
  chatId: string,
  userId: string,
): Promise<StartManualRunResult> {
  const repos = getRepositories();

  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return { ok: false, reason: 'chat_not_found', message: 'Chat not found.' };
  }
  if (chat.chatType !== 'autonomous') {
    return { ok: false, reason: 'not_autonomous', message: 'This chat is not an autonomous room.' };
  }
  if (chat.runState === 'running') {
    return {
      ok: false,
      reason: 'already_running',
      message: 'An autonomous run is already in progress for this room.',
    };
  }

  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const runId = randomUUID();

  const freshness = resolveChatSetting('freshnessWindowMs', { chat, instance: await getInstanceSettings({ require: ['autonomousRoomSettings'] }) });
  const freshnessWindowMs = freshness.value;
  logger.debug('Manual start: resolved freshness window', {
    context: HANDLER,
    chatId,
    freshnessWindowMs,
    source: freshness.source,
  });

  // Consume the upcoming cron slot if it falls inside the freshness window:
  // a manual start that happens close to the scheduled slot replaces it,
  // and the next scheduled run advances forward past the consumed slot.
  // However many manual starts come before a slot, they use up that one: when
  // the stored slot is further on than the next time of the schedule, an
  // earlier start has used that time up already.
  let nextScheduledRunAt = chat.scheduleNextRunAt ?? null;
  if (chat.scheduleCron && chat.scheduleNextRunAt) {
    const nextMs = Date.parse(chat.scheduleNextRunAt);
    const distance = Math.abs(nextMs - now);
    const coming = computeNextRunFromCron(chat.scheduleCron, new Date(now));
    const usedUp = coming.ok && coming.nextRunAt !== null && nextMs > Date.parse(coming.nextRunAt);
    if (usedUp) {
      logger.debug('Manual start: the coming slot is used up already', {
        context: HANDLER, chatId, comingSlot: coming.nextRunAt, scheduleNextRunAt: chat.scheduleNextRunAt,
      });
    } else if (distance <= freshnessWindowMs) {
      // Past the slot itself, which may be still to come.
      const advanced = computeNextRunFromCron(chat.scheduleCron, new Date(Math.max(now, nextMs)));
      if (advanced.ok) {
        nextScheduledRunAt = advanced.nextRunAt ?? nextScheduledRunAt;
      } else {
        logger.warn('Manual start: failed to advance scheduleNextRunAt past consumed slot', {
          context: HANDLER,
          chatId,
          cron: chat.scheduleCron,
          error: advanced.error,
        });
      }
    }
  }

  // Delegate the run-start (flip to `running`, enqueue the first turn, post the
  // banner, roll back on enqueue failure) to the shared parent-ordered core —
  // the same one the scheduled tick reaches via host-RPC. This path already runs
  // in the parent, so it calls the core directly. Only write `scheduleNextRunAt`
  // when we actually consumed a cron slot.
  const advancedNextRunAt = nextScheduledRunAt !== chat.scheduleNextRunAt;
  const result = await beginAutonomousRun({
    chatId,
    userId,
    runId,
    nowIso,
    startedBy: 'hand',
    scheduleLastRunAt: nowIso,
    ...(advancedNextRunAt ? { scheduleNextRunAt: nextScheduledRunAt } : {}),
    onEnqueueFailure: 'error',
  });
  if (!result.ok) {
    // It was there above, and may have been deleted since.
    if (result.reason === 'chat_not_found') return chatGone(chatId);
    if (result.reason === 'daily_budget_spent') return { ok: false, reason: result.reason, message: result.message };
    // The type was validated above too, so what is left is an enqueue error: the core already rolled the row to
    // `error`. Re-throw the original cause (the route maps a throw to a 500),
    // preserving the manual-start contract.
    throw result.cause instanceof Error
      ? result.cause
      : new Error(`Autonomous-room start failed: ${result.message}`);
  }

  logger.info('Manual autonomous-room run started', {
    context: HANDLER,
    chatId,
    runId,
    jobId: result.jobId,
    advancedNextRunAt,
  });

  return { ok: true, runId, jobId: result.jobId };
}

/** What pausing or stopping a room came to. */
export type RoomControlResult =
  | { ok: true }
  | { ok: false; reason?: 'chat_not_found' | 'not_running'; message: string };

const CHAT_GONE = { ok: false, reason: 'chat_not_found', message: 'Chat not found.' } as const;

/** The answer when the update found no chat: it was deleted since this control read it. */
function chatGone(chatId: string): typeof CHAT_GONE {
  logger.debug('Autonomous-room: the chat went before it was updated', { context: HANDLER, chatId });
  return CHAT_GONE;
}

/**
 * Pause a running autonomous room. A room that is paused already stays as it
 * is, with its first stamp and its reason: Resume counts the pause from that
 * stamp. Any other room has no run to pause. It is refused, because Resume
 * would take a finished run marked `paused` for one to go on with.
 */
export async function pauseAutonomousRoom(
  chatId: string,
): Promise<RoomControlResult> {
  const repos = getRepositories();
  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return CHAT_GONE;
  }
  if (chat.chatType !== 'autonomous') {
    return { ok: false, message: 'This chat is not an autonomous room.' };
  }
  if (chat.runState === 'paused') {
    logger.debug('Autonomous-room: already paused; keeping the first pause', {
      context: HANDLER, chatId, runPausedAt: chat.runPausedAt ?? null, runStateMessage: chat.runStateMessage ?? null,
    });
    return { ok: true };
  }
  if (chat.runState !== 'running') {
    logger.debug('Autonomous-room: pause refused, no run is under way', { context: HANDLER, chatId, runState: chat.runState ?? null });
    return { ok: false, reason: 'not_running', message: 'No run is under way in this room, so there is nothing to pause.' };
  }
  const at = new Date();
  // A slot that came due during the run is used up by the pause. One that comes
  // due after it still begins a run.
  const nextSlot = slotAfterRun(chat, at);
  const updated = await repos.chats.update(chatId, {
    runState: 'paused',
    runStateMessage: 'manual:paused',
    ...(nextSlot ? { scheduleNextRunAt: nextSlot } : {}),
    // Stamp when the pause took effect so a later resume can fold this
    // interval into runPausedAccumMs and keep it out of the wall-clock budget.
    runPausedAt: at.toISOString(),
  } as unknown as Partial<ChatMetadataBase>);
  if (updated === null) return chatGone(chatId);
  logger.info('Autonomous-room: paused', { context: HANDLER, chatId, nextSlot });
  publishRealtime('autonomousRooms');
  return { ok: true };
}

/**
 * Stop an autonomous-room run. Transitions to 'stopped' and bumps
 * currentRunId to a fresh UUID so any in-flight turn job exits cleanly via
 * the stale-run guard on its next tick.
 */
export async function stopAutonomousRoom(
  chatId: string,
): Promise<RoomControlResult> {
  const repos = getRepositories();
  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return CHAT_GONE;
  }
  if (chat.chatType !== 'autonomous') {
    return { ok: false, message: 'This chat is not an autonomous room.' };
  }
  const updated = await repos.chats.update(chatId, {
    runState: 'stopped',
    runStateMessage: 'manual:stopped',
    currentRunId: randomUUID(),
    runEndedAt: new Date().toISOString(),
    // A paused run stopped speaking when it was paused, and its time is read up
    // to then. A stamp on a running one is left over from an earlier pause.
    ...(chat.runState === 'paused' ? {} : { runPausedAt: null }),
  } as unknown as Partial<ChatMetadataBase>);
  if (updated === null) return chatGone(chatId);
  logger.info('Autonomous-room: stopped', { context: HANDLER, chatId });
  publishRealtime('autonomousRooms');
  return { ok: true };
}

/**
 * The operator took a character in an autonomous room (#671), which has become
 * an ordinary chat for good in the write that saved the seat (`convertRoom`,
 * `ChatsRepository.update`): its run, schedule and budgets are cleared. This
 * cancels the turns it had queued (one already working exits on the stale-run
 * guard) and tells the list of rooms. Fails soft: the room is converted.
 */
export async function settleConvertedRoom(chatId: string): Promise<void> {
  let cancelled = 0;
  try {
    for (const job of await getPendingJobsForChat(chatId)) {
      if (job.type === 'AUTONOMOUS_ROOM_TURN' && job.status === 'PENDING' && (await cancelJob(job.id))) cancelled++;
    }
  } catch (error) {
    // A queued turn exits on the stale-run guard anyway.
    logger.warn('Autonomous-room: could not cancel the queued turns of a converted room', {
      context: HANDLER,
      chatId,
      error: getErrorMessage(error),
    });
  }
  logger.info('Autonomous-room: converted to an ordinary chat', { context: HANDLER, chatId, cancelledTurns: cancelled });
  publishRealtime('autonomousRooms');
}

/**
 * {@link dailyBudgetStanding} for Resume, which goes on when the settings cannot
 * be read: the check before the turn then pauses the room, calls no model, and
 * says why in the room. A start is refused instead, since it would clear the
 * last run's counts.
 */
async function dailyStandingForResume(chatId: string, now: number): ReturnType<typeof dailyBudgetStanding> {
  try {
    return await dailyBudgetStanding(now);
  } catch (error) {
    if (!isUnreadableError(error)) throw error;
    logger.warn('Autonomous-room: the daily budget could not be read on Resume; leaving it to the check before the turn', {
      context: HANDLER, chatId, error: getErrorMessage(error),
    });
    return 'unknown';
  }
}

/**
 * Resume an autonomous-room run.
 *
 * When the room is genuinely *paused* (and still owns a live run), this
 * continues the SAME run rather than starting a new one: the run's counters
 * (turns / tokens), runId, and runStartedAt are preserved, and no "run begun"
 * announcement is posted. The paused interval is folded into runPausedAccumMs
 * (which the wall-clock budget subtracts) rather than shifting runStartedAt —
 * runStartedAt also anchors the token-accounting window, so moving it would
 * drop pre-pause tokens from the count. The row is flipped straight back to
 * `running`, so the turn handler skips both its not-active early-exit and its
 * idle→running start block (which is what posts the banner and zeroes the
 * counters) and goes directly to the next turn.
 *
 * For any other state (idle / stopped / budgetExhausted / error, or a paused
 * row with no runId), there's nothing meaningful to continue, so we fall back
 * to a fresh run via `startAutonomousRoomManually` — a brand-new runId with
 * reset counters and the usual start announcement.
 */
export async function resumeAutonomousRoom(
  chatId: string,
  userId: string,
): Promise<StartManualRunResult> {
  const repos = getRepositories();

  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return { ok: false, reason: 'chat_not_found', message: 'Chat not found.' };
  }
  if (chat.chatType !== 'autonomous') {
    return { ok: false, reason: 'not_autonomous', message: 'This chat is not an autonomous room.' };
  }
  if (chat.runState === 'running') {
    return {
      ok: false,
      reason: 'already_running',
      message: 'An autonomous run is already in progress for this room.',
    };
  }

  // Anything that isn't a live paused run starts fresh.
  if (chat.runState !== 'paused' || !chat.currentRunId) {
    return startAutonomousRoomManually(chatId, userId);
  }

  const now = Date.now();
  const runId = chat.currentRunId;

  if ((await dailyStandingForResume(chatId, now)) === 'spent') {
    logger.info('Autonomous-room: not resumed, the daily token budget is spent', { context: HANDLER, chatId, runId });
    return { ok: false, reason: 'daily_budget_spent', message: DAILY_BUDGET_SPENT_MESSAGE };
  }

  // Exclude the paused interval from the wall-clock budget by accumulating it
  // into runPausedAccumMs — NOT by shifting runStartedAt. runStartedAt is also
  // the token-accounting window start (the turn handler sums llm_logs since
  // that instant), so moving it forward would drop every pre-pause token from
  // the count. The wall-clock check subtracts runPausedAccumMs instead.
  //
  // Paused time is left out once: this is the only place that adds it, and a
  // pause is not stamped with a moment before the last Resume, whose pause is
  // in the sum already. `lastSignOfLife` names the one exception.
  //
  // A daily-cap pause written by an older version has no stamp. Its run was
  // marked as ended at the same moment. An end from before this run began is
  // an earlier run's and says nothing of this pause.
  let runPausedAccumMs = chat.runPausedAccumMs ?? 0;
  const endedInThisRun = Date.parse(chat.runEndedAt ?? '') >= Date.parse(chat.runStartedAt ?? '');
  const pausedAt = chat.runPausedAt ?? (endedInThisRun ? chat.runEndedAt : null);
  if (pausedAt) {
    const pausedForMs = now - Date.parse(pausedAt);
    if (Number.isFinite(pausedForMs) && pausedForMs > 0) {
      runPausedAccumMs += pausedForMs;
    }
  }

  const updated = await repos.chats.update(chatId, {
    runState: 'running',
    runStateMessage: null,
    runEndedAt: null,
    runPausedAt: null,
    runPausedAccumMs,
    // currentRunId / runStartedAt / runTurnsConsumed / runTokensConsumed are
    // deliberately left untouched — this continues the existing run.
  } as unknown as Partial<ChatMetadataBase>);
  if (updated === null) return chatGone(chatId);

  const jobId = await enqueueAutonomousRoomTurn({ chatId, runId });

  logger.info('Autonomous-room: resumed (continuing run)', {
    context: HANDLER,
    chatId,
    runId,
    jobId,
    runPausedAccumMs,
  });
  publishRealtime('autonomousRooms');

  return { ok: true, runId, jobId };
}

/**
 * Editable per-room settings, as accepted from the Edit Enclave modal. All
 * fields are optional so the caller can send a partial patch; the values speak
 * the same units as the DB and the create payload (milliseconds for the
 * windows/caps), so the modal converts hours/minutes → ms before calling.
 *
 * Tri-state semantics, field by field:
 *   - `undefined` → leave the stored value untouched.
 *   - `null`      → clear the stored value back to NULL (for the nullable
 *                   columns: scheduleCron, the freshness window, every budget
 *                   cap, and runVisibility's "inherit default").
 *   - a value     → write it.
 *
 * `title` is special: when a non-empty string is supplied we also stamp
 * `isManuallyRenamed = true` so the cheap-LLM auto-titler stops overwriting the
 * household's chosen name. We never *clear* a title here.
 */
export interface AutonomousRoomSettingsPatch {
  title?: string;
  scheduleCron?: string | null;
  scheduleFreshnessWindowMs?: number | null;
  budgetMaxTurns?: number | null;
  budgetMaxTokens?: number | null;
  budgetMaxWallClockMs?: number | null;
  budgetEstimatedSpendCapUSD?: number | null;
  runVisibility?: 'owner_only' | 'household' | 'open' | null;
  runDestructiveToolsAllowed?: boolean;
  budgetExcludeCacheHits?: boolean;
}

export type UpdateAutonomousRoomSettingsResult =
  | { ok: true; clampedDestructive: boolean }
  | {
      ok: false;
      reason: 'not_autonomous' | 'chat_not_found' | 'invalid_cron';
      message: string;
    };

/**
 * Apply an edit to an autonomous room's settings.
 *
 * Edits land on the live chat row and take effect on the *next* turn of any
 * in-flight run — the turn handler re-reads the budget caps, the cache-counting
 * mode, and the destructive-tool flag fresh every turn, and the Salon list
 * reads `runVisibility` fresh on every fetch. Run-state and counters
 * (`runState`, `currentRunId`, `runStartedAt`, the turn/token tallies) are
 * deliberately left untouched, so editing never restarts or resets a run.
 *
 * Cron is the one field needing a follow-on write: changing the expression
 * recomputes `scheduleNextRunAt` (so the scheduler tick honours the new
 * cadence), and clearing it drops the room back to manual-only. We validate the
 * expression here and reject the whole edit on a bad cron rather than silently
 * dropping the schedule — `slotAfterRun`, which a run's end uses, can't be
 * reused because it answers null for a missing expression and an invalid one.
 *
 * The user-level destructive-tool ceiling is enforced at write time: if the
 * household's policy is `always_refuse`, the per-room flag is forced off no
 * matter what the form sent.
 */
export async function updateAutonomousRoomSettings(
  chatId: string,
  patch: AutonomousRoomSettingsPatch,
): Promise<UpdateAutonomousRoomSettingsResult> {
  const repos = getRepositories();

  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    return { ok: false, reason: 'chat_not_found', message: 'Chat not found.' };
  }
  if (chat.chatType !== 'autonomous') {
    return {
      ok: false,
      reason: 'not_autonomous',
      message: 'This chat is not an autonomous room.',
    };
  }

  const update: Record<string, unknown> = {};

  // --- Title (also pins isManuallyRenamed so the auto-titler backs off) ---
  if (patch.title !== undefined) {
    const trimmed = patch.title.trim();
    if (trimmed.length > 0) {
      update.title = trimmed;
      update.isManuallyRenamed = true;
    }
  }

  // --- Schedule (three-way: set+recompute / clear / reject-on-invalid) ---
  if (patch.scheduleCron !== undefined) {
    const cron = patch.scheduleCron?.trim() ?? '';
    if (cron.length === 0) {
      update.scheduleCron = null;
      update.scheduleNextRunAt = null;
    } else {
      const nextRun = computeNextRunFromCron(cron);
      if (!nextRun.ok) {
        logger.warn('Autonomous-room edit: rejected invalid cron', {
          context: HANDLER,
          chatId,
          cron,
          error: nextRun.error,
        });
        return { ok: false, reason: 'invalid_cron', message: nextRun.message };
      }
      update.scheduleCron = cron;
      update.scheduleNextRunAt = nextRun.nextRunAt;
    }
  }

  // --- Catch-up freshness window ---
  if (patch.scheduleFreshnessWindowMs !== undefined) {
    update.scheduleFreshnessWindowMs = patch.scheduleFreshnessWindowMs;
  }

  // --- Budget caps (each nullable: null clears the cap) ---
  if (patch.budgetMaxTurns !== undefined) update.budgetMaxTurns = patch.budgetMaxTurns;
  if (patch.budgetMaxTokens !== undefined) update.budgetMaxTokens = patch.budgetMaxTokens;
  if (patch.budgetMaxWallClockMs !== undefined) update.budgetMaxWallClockMs = patch.budgetMaxWallClockMs;
  if (patch.budgetEstimatedSpendCapUSD !== undefined) {
    update.budgetEstimatedSpendCapUSD = patch.budgetEstimatedSpendCapUSD;
  }

  // --- Token-budget counting mode (default: exclude cache hits) ---
  if (patch.budgetExcludeCacheHits !== undefined) {
    update.budgetExcludeCacheHits = patch.budgetExcludeCacheHits === false ? 0 : 1;
  }

  // --- Visibility (null = inherit the user default) ---
  if (patch.runVisibility !== undefined) {
    update.runVisibility = patch.runVisibility;
  }

  // --- Destructive-tool authorization, clamped by the user-level ceiling ---
  let clampedDestructive = false;
  if (patch.runDestructiveToolsAllowed !== undefined) {
    // The ceiling: a default in place of a damaged one would lift it. A room
    // that is not given the tools by this edit needs none, so that a damaged
    // one does not stop every other change to the room.
    const givesTools = patch.runDestructiveToolsAllowed && chat.runDestructiveToolsAllowed !== 1;
    const chatSettings = await getInstanceSettings({ require: givesTools ? ['autonomousRoomSettings'] : [] });
    const policyRefuse =
      chatSettings?.autonomousRoomSettings?.destructiveToolPolicy === 'always_refuse';
    const allowed = policyRefuse ? false : patch.runDestructiveToolsAllowed;
    clampedDestructive = policyRefuse && patch.runDestructiveToolsAllowed;
    update.runDestructiveToolsAllowed = allowed ? 1 : 0;
  }

  if (Object.keys(update).length === 0) {
    return { ok: true, clampedDestructive };
  }

  const updated = await repos.chats.update(chatId, update as unknown as Partial<ChatMetadataBase>);
  if (updated === null) return chatGone(chatId);

  logger.info('Autonomous-room: settings edited', {
    context: HANDLER,
    chatId,
    changedFields: Object.keys(update),
    cronChanged: 'scheduleCron' in update,
    nextRunAt: update.scheduleNextRunAt,
    clampedDestructive,
  });
  publishRealtime('autonomousRooms');

  return { ok: true, clampedDestructive };
}

/**
 * The run id that follows `runId` when a room's run is paused under a new one.
 * It is derived and not random, so a pause that fails after the run's logs have
 * been moved finds the same id, and the logs under it, when it is tried again.
 * The chat is part of it: a room and its restored copy hold the same run id,
 * and must not be given the same next one, because the sums go by run id alone.
 */
function nextRunId(chatId: string, runId: string): string {
  const hex = createHash('sha256').update(`autonomous-run-after:${chatId}:${runId}`).digest('hex');
  // The version (8, a custom UUID) and the variant go where a UUID keeps them.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Give the run of a room about to be paused a new id, and take its LLM logs
 * along: its token and spending limits are counted from the logs by run id, and
 * go on where they were after Resume. Logs that cannot be moved must not be
 * lost to the count, so the run then keeps its id; a leftover turn job still
 * finds the room paused.
 */
async function rotateRunId(chat: { id: string; currentRunId?: string | null }): Promise<string> {
  if (!chat.currentRunId) return randomUUID();
  const runId = nextRunId(chat.id, chat.currentRunId);
  try {
    const movedLogs = await getRepositories().llmLogs.updateRunIdForChat(chat.id, chat.currentRunId, runId);
    logger.debug('Autonomous-room: the paused run goes on under a new run id', {
      context: HANDLER, chatId: chat.id, previousRunId: chat.currentRunId, runId, movedLogs,
    });
    return runId;
  } catch (error) {
    logger.warn('Autonomous-room: could not move the LLM logs of a paused run; it keeps its run id', {
      context: HANDLER, chatId: chat.id, runId: chat.currentRunId, error: getErrorMessage(error),
    });
    return chat.currentRunId;
  }
}

/**
 * Build the chat patch that pauses an autonomous run but leaves it *resumable in
 * place*: a new `currentRunId` (so any zombie/retry turn job exits via the
 * stale-run guard) that the run's logged use has been moved to
 * ({@link rotateRunId}), `runEndedAt` cleared, and `runPausedAt` set to when the run
 * stopped, so that a later resume leaves the pause out of the wall-clock budget. The
 * cause is recorded in `runStateMessage`; the turn/token counters are
 * deliberately left untouched. Single source for both the startup reconcile and
 * the terminal-failure reconcile, so the resume contract can't drift between them.
 */
async function buildResumablePausePatch(
  chat: { id: string; currentRunId?: string | null },
  runStateMessage: string,
  runPausedAt: string,
): Promise<Partial<ChatMetadataBase>> {
  return {
    runState: 'paused',
    runStateMessage,
    currentRunId: await rotateRunId(chat),
    runEndedAt: null,
    runPausedAt,
  } as unknown as Partial<ChatMetadataBase>;
}

/**
 * Every turn job that has not completed, for {@link lastSignOfLife}. Read whole
 * and not by chat: a filter that looks inside the payload fails for every room
 * when one row's payload is not valid JSON. Here such a row is left out, with a
 * warning that names the job, because it is a sign of life for no run.
 *
 * When the jobs cannot be read at all there are none: a room left `running`
 * would be given a turn that nobody asked for, so it is paused by its own stamps.
 */
async function turnJobsLeftBehind(): Promise<BackgroundJob[]> {
  let jobs: BackgroundJob[] = [];
  try {
    jobs = await getRepositories().backgroundJobs.findAbsorbers('AUTONOMOUS_ROOM_TURN', NOT_COMPLETED);
  } catch (error) {
    logger.warn('Autonomous-room: the turn jobs could not be read at startup; going by the rooms’ own stamps', {
      context: HANDLER, error: getErrorMessage(error),
    });
  }
  logger.debug('Autonomous-room: read the turn jobs left behind', { context: HANDLER, jobs: jobs.length });
  return jobs;
}

/**
 * The last moment at which a run that a restart broke off is known to have been
 * going. The time since is the outage. The last message alone may be older than
 * the last Resume, and the pause before that Resume would be left out of the
 * time limit twice. So the run's turn job counts too, by when it was queued and
 * when it was claimed. Resume queues one, or finds one that waits from before
 * the pause. That one is from after the Resume only once it has been claimed:
 * if Quilltap goes down before then, nothing tells of the Resume, and the pause
 * is left out twice.
 *
 * The job can be DEAD by now: the dispatcher gives up a broken-off turn when it
 * first starts, which can be before this. A job counts only for the run it
 * names, and the run's own start bounds them all, so nothing of an earlier run
 * is taken.
 */
function lastSignOfLife(
  chat: Pick<ChatMetadataBase, 'id' | 'currentRunId' | 'lastMessageAt' | 'runStartedAt'>,
  turnJobs: readonly BackgroundJob[],
): string | null {
  const signs = [chat.lastMessageAt, chat.runStartedAt];
  for (const job of turnJobs) {
    if (job.payload.chatId === chat.id && job.payload.runId === chat.currentRunId) signs.push(job.createdAt, job.startedAt);
  }
  return signs.reduce<string | null>(
    (last, sign) => (sign && (!last || Date.parse(sign) > Date.parse(last)) ? sign : last), null);
}

/**
 * Startup reconcile for autonomous-room runs interrupted by a server crash
 * or restart. Any chat with `chatType = 'autonomous'` and `runState =
 * 'running'` had its turn-worker killed mid-execution; without this sweep
 * the row stays `running` forever and `startAutonomousRoomManually` refuses
 * to re-engage.
 *
 * We transition it to `paused` (not `idle`) so the interrupted run is
 * *resumable*: `resumeAutonomousRoom` will continue it in place, preserving
 * the turn/token counters and transcript rather than starting over. We bump
 * `currentRunId` so any zombie AUTONOMOUS_ROOM_TURN job re-claimed by the
 * dispatcher's orphan reset exits cleanly via the stale-run guard, and stamp
 * `runPausedAt` with the run's last sign of life ({@link lastSignOfLife}) so a
 * later resume excludes the outage from the wall-clock budget. Counters and `runEndedAt` are deliberately left as the
 * resumable state expects (counters preserved; not ended).
 *
 * Scheduled (cron) rooms are unaffected operationally: the scheduler tick
 * treats `paused` as eligible, so the next cron slot still starts a fresh run
 * if the household never resumes manually.
 *
 * Parent-process only. Idempotent — when nothing is stuck this is a single
 * findAll + filter with no writes.
 */
export async function reconcileAutonomousRunsAtStartup(): Promise<{ reconciledCount: number }> {
  const repos = getRepositories();

  const allChats = await repos.chats.findAll();
  const stuck = allChats.filter(
    (c) => c.chatType === 'autonomous' && c.runState === 'running',
  );

  if (stuck.length === 0) {
    return { reconciledCount: 0 };
  }

  const nowIso = new Date().toISOString();
  const turnJobs = await turnJobsLeftBehind();
  let reconciledCount = 0;
  for (const chat of stuck) {
    try {
      await repos.chats.update(chat.id, await buildResumablePausePatch(chat, 'restart:interrupted', lastSignOfLife(chat, turnJobs) ?? nowIso));
    } catch (error) {
      // The other rooms are paused all the same.
      logger.error('Autonomous-room: a stuck run could not be paused at startup', {
        context: HANDLER, chatId: chat.id, runId: chat.currentRunId, error: getErrorMessage(error),
      });
      continue;
    }
    reconciledCount++;
    logger.info('Autonomous-room: reconciled stuck run at startup (paused, resumable)', {
      context: HANDLER,
      chatId: chat.id,
      previousRunId: chat.currentRunId,
      runTurnsConsumed: chat.runTurnsConsumed,
      runTokensConsumed: chat.runTokensConsumed,
    });
  }

  logger.info('Autonomous-room startup reconcile complete', {
    context: HANDLER,
    reconciledCount,
    failed: stuck.length - reconciledCount,
  });
  return { reconciledCount };
}

/**
 * Recover an autonomous room whose turn job failed *terminally*.
 *
 * An AUTONOMOUS_ROOM_TURN job runs in the forked child and buffers all of its
 * writes — the assistant message, the turn/token counters, and the run-state
 * transition — into one batch that the parent applies atomically. If any write
 * in that batch is rejected at apply time (e.g. a tool's `docMountFolders`
 * insert hits a unique constraint), the WHOLE batch rolls back, including the
 * handler's own run-state write, and the single-attempt job is marked DEAD.
 * Left alone the chat stays `runState: 'running'` with no turn in flight — a
 * silent wedge that {@link startAutonomousRoomManually} refuses to re-engage.
 *
 * The dispatcher calls this on terminal failure of a turn job. We mirror the
 * startup reconcile: transition to `paused` (resumable in place, and the
 * scheduler treats paused as eligible for the next cron slot), bump
 * `currentRunId` so any zombie/retry turn job exits via the stale-run guard,
 * preserve the counters, and record the cause in `runStateMessage` so the room
 * status surfaces *why* it stopped instead of freezing mid-run.
 *
 * Parent-process only (the sole DB writer), so this write applies immediately
 * and is not part of the failed batch. Fully guarded — a failure here must
 * never throw back into the dispatcher's result handling.
 */
export async function reconcileFailedAutonomousTurn(
  payload: { chatId?: string; runId?: string } | null | undefined,
  failureReason: string,
): Promise<void> {
  try {
    const chatId = payload?.chatId;
    const runId = payload?.runId;
    if (!chatId || !runId) return;

    const repos = getRepositories();
    const chat = await repos.chats.findById(chatId);
    if (!chat || chat.chatType !== 'autonomous') return;

    // Only act on the live run, and only while it still looks active. A newer
    // run (currentRunId moved on) or an already-terminal state means something
    // else has already taken over; leave it alone.
    if (chat.currentRunId !== runId) return;
    if (chat.runState !== 'running' && chat.runState !== 'idle') return;

    // The turn has only now failed, so the pause begins now. The last message
    // may be from before a pause that Resume has already left out.
    const nowIso = new Date().toISOString();
    await repos.chats.update(chatId, await buildResumablePausePatch(chat, `turn_failed:${failureReason}`.slice(0, 500), nowIso));

    logger.warn('Autonomous-room: turn job failed terminally; run paused (resumable)', {
      context: HANDLER,
      chatId,
      previousRunId: runId,
      failureReason,
      runTurnsConsumed: chat.runTurnsConsumed,
      runTokensConsumed: chat.runTokensConsumed,
    });
    publishRealtime('autonomousRooms');
  } catch (err) {
    logger.error('Autonomous-room: reconcile-after-failure threw', {
      context: HANDLER,
      error: getErrorMessage(err),
    });
  }
}
