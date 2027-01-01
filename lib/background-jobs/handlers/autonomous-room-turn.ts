/**
 * Autonomous Room Turn Handler (4.6 Private Character Rooms)
 *
 * Drives one turn of a `chatType: 'autonomous'` chat. The substrate is the
 * ordinary Salon path — speaker selection via `selectNextSpeaker`, message
 * processing via `handleSendMessage` with `continueMode: true,
 * respondingParticipantId`. This handler adds:
 *   - a stale-run guard (`payload.runId !== chat.currentRunId` → exit clean)
 *   - run-state lifecycle (idle → running → ...)
 *   - per-turn budget bookkeeping (turns, tokens, wall-clock)
 *   - the `neverPauseForUser` + `suppressAutomaticImages` flags
 *   - self-re-enqueue for the next turn if the run is still alive
 *
 * Budget enforcement (daily user-token cap, spend cap) and tool filtering
 * land in Sub-task C; this handler's pre-turn budget check covers the three
 * caps that read off the chat row directly (turns, room tokens, wall-clock).
 *
 * Memory extraction kicks off through the ordinary `handleSendMessage` path
 * — no special wiring is needed here; the extractor consults `chat.chatType`
 * in Sub-task D to attribute memories correctly.
 */

import { BackgroundJob } from '@/lib/schemas/types';
import { getRepositories } from '@/lib/repositories/factory';
import { readOr } from '@/lib/database/repositories/read-or';
import { handleSendMessage } from '@/lib/services/chat-message/orchestrator.service';
import {
  selectNextSpeaker,
  calculateTurnStateFromHistory,
  resolveCycleOrder,
  loadRoomCharacters,
} from '@/lib/chat/turn-manager';
import { checkAndGenerateSummaryIfNeeded } from '@/lib/chat/context-summary';
import type {
  AutonomousRunState,
  ChatMetadata,
  ChatMetadataBase,
  MessageEvent,
} from '@/lib/schemas/types';
import { logger } from '@/lib/logger';
import { isUserDrivenSeat } from '@/lib/schemas/participant-seats';
import { slotAfterRun } from '@/lib/services/chat-message/autonomous-room-cron';
import { readDailyTokens } from '@/lib/services/chat-message/autonomous-room-daily-budget';
import { estimateRunSpendUSD } from '@/lib/services/cost-estimation.service';
import type { AutonomousRoomTurnPayload } from '../queue-service';
import { enqueueAutonomousRoomTurn } from '../queue-service';
import { runWithAutonomousRunId } from '../autonomous-run-context';
import {
  postAutonomousRoomAnnouncement,
  postRunStartAnnouncement,
  type AutonomousRoomKind,
} from './autonomous-room-announce';
import { getInstanceSettings } from '@/lib/instance-settings';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getErrorMessage } from '@/lib/error-utils';
import { readFramesWith } from '@/lib/chat/frame-stream';
import { parseFrame } from '@/lib/chat/stream-frames';

const HANDLER = 'background-jobs.autonomous-room-turn';

// @port-oracle-export — exported only because it appears in the signature of
// the oracle-exported `checkBudget` (below): a private name in an exported
// function's return type breaks `tsc --declaration`. The export exists to keep
// the quilltap-v5 differential port harness wiring valid; do NOT strip it as an
// "unused export" just because nothing in THIS repo imports it by name.
export interface BudgetVerdict {
  exhausted: false;
}

// @port-oracle-export — see note on BudgetVerdict above.
export interface BudgetExhausted {
  exhausted: true;
  nextState: 'budgetExhausted' | 'paused';
  reason: string;
}

// @port-oracle-export — see note on BudgetVerdict above.
export type BudgetCheckResult = BudgetVerdict | BudgetExhausted;

/**
 * Pre-turn budget verdict. Reads the per-row chat caps directly; for the
 * daily user-token cap, the caller passes in the summed usage since
 * instance-local midnight (read off llm_logs).
 *
 * @port-oracle-export — exported solely for the quilltap-v5 differential port
 * harness (quilltap-v5/harness/oracle/cases/enclave-budget.ts), which imports
 * the REAL function to check the Rust port against. Has no other importer in
 * this repo; do NOT delete the `export` as unused — it would break the
 * equivalence test guarding the budget-math port.
 */
export function checkBudget(
  chat: ChatMetadataBase,
  now: number,
  options: {
    dailyTokenBudget: number | null;
    dailyTokensSpent: number;
  },
): BudgetCheckResult {
  if (chat.budgetMaxWallClockMs != null && chat.runStartedAt) {
    // Exclude time spent paused: runStartedAt stays fixed (it anchors token
    // accounting), so we subtract the accumulated paused duration here.
    const elapsed = now - Date.parse(chat.runStartedAt) - (chat.runPausedAccumMs ?? 0);
    if (elapsed >= chat.budgetMaxWallClockMs) {
      return { exhausted: true, nextState: 'budgetExhausted', reason: 'wall_clock' };
    }
  }
  if (chat.budgetMaxTurns != null && (chat.runTurnsConsumed ?? 0) >= chat.budgetMaxTurns) {
    return { exhausted: true, nextState: 'budgetExhausted', reason: 'turns' };
  }
  if (chat.budgetMaxTokens != null && (chat.runTokensConsumed ?? 0) >= chat.budgetMaxTokens) {
    return { exhausted: true, nextState: 'budgetExhausted', reason: 'tokens_room' };
  }
  // Spend cap: the run's estimated cost so far (`runSpendUSD`, priced from the
  // run's logged calls after each turn) against the room's USD cap.
  if (chat.budgetEstimatedSpendCapUSD != null && (chat.runSpendUSD ?? 0) >= chat.budgetEstimatedSpendCapUSD) {
    return { exhausted: true, nextState: 'budgetExhausted', reason: 'spend' };
  }
  // Daily user-token cap: transitions to 'paused' (not 'budgetExhausted')
  // because the room resumes tomorrow when the scheduler re-evaluates.
  if (options.dailyTokenBudget != null && options.dailyTokensSpent >= options.dailyTokenBudget) {
    return { exhausted: true, nextState: 'paused', reason: 'tokens_user_daily' };
  }
  return { exhausted: false };
}

/**
 * Default number of turns a token-budgeted autonomous run should aim to span
 * when the room has no explicit `budgetMaxTurns`. Used to slice the per-run
 * token budget into a per-turn context cap so a run paces itself across several
 * turns instead of spending most of the budget on a single oversized turn.
 */
export const DEFAULT_AUTONOMOUS_TARGET_TURNS = 6;

/**
 * Floor for the per-turn context cap (tokens). Below this a turn can't carry a
 * functioning context (system prompt + character cards + scene state + a little
 * history), so the cap never clamps below it — we let the run's own budget
 * check end the run rather than ship a starved turn.
 */
export const MIN_AUTONOMOUS_CONTEXT_TOKENS = 16_000;

/**
 * Derive this turn's context-budget cap (tokens) from the room's per-run token
 * budget, sliced across the turns the run should still span. The context-manager
 * clamps its model-derived `maxAvailable` down to this value, so a room running
 * on a big-context model still paces its per-run token budget across turns.
 *
 * Returns undefined when the room has no token budget (`budgetMaxTokens == null`)
 * — leaving the model-derived context budget untouched (unchanged behavior).
 *
 * The slice is `remaining / turnsLeft`:
 *   - `remaining` = `budgetMaxTokens − runTokensConsumed`, read off the local
 *     chat snapshot (0 at run start, as of the turn before thereafter — the same
 *     basis the budget gate uses, so the cap never diverges from it; the lag
 *     only makes the early-run cap marginally generous and self-corrects).
 *   - `turnsLeft` = `budgetMaxTurns − runTurnsConsumed` when a turn budget is
 *     also set (the two budgets cooperate), else `DEFAULT_AUTONOMOUS_TARGET_TURNS`.
 *
 * Floored at `MIN_AUTONOMOUS_CONTEXT_TOKENS` so a nearly-spent run still ships a
 * usable context for its final turn(s).
 *
 * @port-oracle-export — exported for the quilltap-v5 differential port harness
 * (the budget-math equivalence tests) and for unit coverage; do NOT strip the
 * `export` as unused.
 */
export function computeAutonomousContextCap(chat: ChatMetadataBase): number | undefined {
  if (chat.budgetMaxTokens == null) return undefined;
  const remaining = Math.max(0, chat.budgetMaxTokens - (chat.runTokensConsumed ?? 0));
  const turnsLeft = chat.budgetMaxTurns != null
    ? Math.max(1, chat.budgetMaxTurns - (chat.runTurnsConsumed ?? 0))
    : DEFAULT_AUTONOMOUS_TARGET_TURNS;
  return Math.max(MIN_AUTONOMOUS_CONTEXT_TOKENS, Math.floor(remaining / turnsLeft));
}

// ---------------------------------------------------------------------------
// Pacing milestones. As a run approaches its budget the Host nudges the room
// — once at the halfway mark, once at 10% remaining — so the characters can
// pace themselves and wrap up gracefully before the run stops. We track which
// milestones have fired with a bitmask on the chat row (reset at run start),
// so each fires exactly once even though the budget is only sampled at turn
// boundaries.
// ---------------------------------------------------------------------------

const MILESTONE_HALFWAY = 1; // bit 0
const MILESTONE_NEAR_END = 2; // bit 1
const MILESTONE_GRACE = 4; // bit 2 — a one-turn grace round was granted (budget reached without a near-end warning)
const MILESTONE_GRACE_TAKEN = 8; // bit 3 — the grace turn was taken, so a run paused with it gets no second one
const HALFWAY_THRESHOLD = 0.5;
const NEAR_END_THRESHOLD = 0.9; // 10% of the budget remaining

// Host-voiced + persona-free bodies for the grace round. When a run reaches its
// budget WITHOUT the near-end (90%) nudge ever having fired — a single turn can
// vault the entire [90%, 100%) band when per-turn spend exceeds 10% of a small
// budget — the company never got their "wrap up" warning. Rather than cut them
// off mid-thought, the Host grants one last turn over budget so the scene can
// close gracefully. If the near-end nudge DID fire, they were already warned and
// no grace turn is given.
const GRACE_CONTENT =
  'The Host rises with a rueful smile: we have, in candour, run past the allowance set aside for this gathering — yet it would be the height of rudeness to cut a guest off mid-thought. Let there be one last word, and then we shall close.';
const GRACE_OPAQUE =
  'This conversation has reached its budget limit. You have one final turn to speak before it ends — say what most needs saying and bring the present scene to a graceful close.';

// @port-oracle-export — exported only because it appears in the return-type
// signature of the oracle-exported `computeBudgetProgress` (a private name there
// breaks `tsc --declaration`). It is also used internally, so a cleanup may be
// tempted to drop just the `export` keyword — don't: that re-breaks the
// declaration emit the port harness depends on. See @port-oracle-export above.
export type MilestoneBinding = 'time' | 'turns' | 'tokens' | 'spend' | 'daily';

/**
 * How far the current run has progressed toward its *binding* budget — the cap
 * closest to exhaustion, which will halt the run first. Considers the four
 * per-run room caps (turns / tokens / wall-clock / spend) and the cross-room
 * daily user-token cap. Returns null when none is configured (nothing to count down
 * toward).
 *
 * The daily cap differs in outcome: it *pauses* the room (it resumes after the
 * cap rolls over) rather than ending the run. `buildMilestoneMessage` phrases
 * the nudge accordingly — the characters are still told to finish up, just
 * that the gathering will reconvene rather than close for good.
 *
 * On a tie the per-run caps win (they are considered first), so an "ending"
 * nudge is preferred over a "pausing" one when both are equally close.
 *
 * @port-oracle-export — exported solely for the quilltap-v5 differential port
 * harness (quilltap-v5/harness/oracle/cases/enclave-budget.ts), which imports
 * the REAL function to check the Rust port against. Has no other importer in
 * this repo; do NOT delete the `export` as unused — it would break the
 * equivalence test guarding the budget-math port.
 */
export function computeBudgetProgress(
  chat: Pick<
    ChatMetadataBase,
    'budgetMaxTurns' | 'budgetMaxTokens' | 'budgetMaxWallClockMs' | 'runStartedAt' | 'runPausedAccumMs'
  > & Pick<Partial<ChatMetadataBase>, 'budgetEstimatedSpendCapUSD'>,
  turnsConsumed: number,
  tokensConsumed: number,
  now: number,
  daily: { budget: number | null; spent: number },
  // Trailing and optional so the port harness's existing five-argument calls
  // keep meaning what they meant: no spend, so the spend cap never binds.
  spendUSD: number = 0,
): { fraction: number; binding: MilestoneBinding } | null {
  let best: { fraction: number; binding: MilestoneBinding } | null = null;
  const consider = (fraction: number, binding: MilestoneBinding) => {
    if (!Number.isFinite(fraction) || fraction < 0) return;
    if (!best || fraction > best.fraction) best = { fraction, binding };
  };
  if (chat.budgetMaxTurns != null && chat.budgetMaxTurns > 0) {
    consider(turnsConsumed / chat.budgetMaxTurns, 'turns');
  }
  if (chat.budgetMaxTokens != null && chat.budgetMaxTokens > 0) {
    consider(tokensConsumed / chat.budgetMaxTokens, 'tokens');
  }
  if (chat.budgetMaxWallClockMs != null && chat.budgetMaxWallClockMs > 0 && chat.runStartedAt) {
    const elapsed = now - Date.parse(chat.runStartedAt) - (chat.runPausedAccumMs ?? 0);
    consider(elapsed / chat.budgetMaxWallClockMs, 'time');
  }
  if (chat.budgetEstimatedSpendCapUSD != null && chat.budgetEstimatedSpendCapUSD > 0) {
    consider(spendUSD / chat.budgetEstimatedSpendCapUSD, 'spend');
  }
  if (daily.budget != null && daily.budget > 0) {
    consider(daily.spent / daily.budget, 'daily');
  }
  return best;
}

/**
 * Per-binding phrasing for the pacing nudges. `hostHalf` / `hostEnd` are the
 * Host-voiced fragments (steampunk-Wodehouse register); `opaqueNoun` is the
 * neutral noun used in the persona-free body that steers the characters in
 * opaque-anywhere rooms. `pauses` marks budgets that *pause* the room rather
 * than end the run — the near-end nudge tells those characters they must stop
 * for now and will reconvene, not that the gathering closes for good.
 */
const MILESTONE_BINDING_PHRASE: Record<MilestoneBinding, {
  hostHalf: string;
  hostEnd: string;
  opaqueNoun: string;
  pauses: boolean;
}> = {
  time: {
    hostHalf: 'the time allotted to this gathering',
    hostEnd: 'our time together',
    opaqueNoun: 'allotted time',
    pauses: false,
  },
  turns: {
    hostHalf: 'the exchanges allotted to this gathering',
    hostEnd: 'the exchanges allotted to us',
    opaqueNoun: 'allotted exchanges',
    pauses: false,
  },
  tokens: {
    hostHalf: 'the allowance set aside for this gathering',
    hostEnd: "the gathering's allowance",
    opaqueNoun: 'allotted length',
    pauses: false,
  },
  spend: {
    hostHalf: 'the purse set aside for this gathering',
    hostEnd: "the gathering's purse",
    opaqueNoun: 'allotted budget',
    pauses: false,
  },
  daily: {
    hostHalf: "the day's shared allowance",
    hostEnd: "the day's allowance",
    opaqueNoun: 'allowance for the day',
    pauses: true,
  },
};

/**
 * Compose the Host-voiced + persona-free bodies (and the `systemKind`) for a
 * pacing milestone, phrased around whichever budget is binding. A binding that
 * *pauses* the room (the daily cap) is framed as "finish for now, we shall
 * reconvene" rather than a final close.
 */
function buildMilestoneMessage(
  binding: MilestoneBinding,
  milestone: 'halfway' | 'near-end',
): { content: string; opaqueContent: string; systemKind: AutonomousRoomKind } {
  const phrase = MILESTONE_BINDING_PHRASE[binding];
  if (milestone === 'halfway') {
    return {
      systemKind: 'autonomous-room-halfway',
      content: `The Host raps a crystal glass for attention: we have reached the midpoint of ${phrase.hostHalf}. There is room yet — but let the conversation begin to find its way toward what matters most.`,
      opaqueContent: `This conversation is halfway through its ${phrase.opaqueNoun}. Continue naturally, but begin steering toward what matters most before it ${phrase.pauses ? 'pauses' : 'ends'}.`,
    };
  }
  if (phrase.pauses) {
    return {
      systemKind: 'autonomous-room-nearing-end',
      content: `The Host consults a pocket-watch and clears their throat: ${phrase.hostEnd} is nearly spent, and this gathering must soon pause for the day. Finish now what most needs saying — the company shall reconvene when the allowance comes round again.`,
      opaqueContent: `This conversation is almost out of its ${phrase.opaqueNoun} and will pause shortly — it will resume later, but not before stopping for now. Say what most needs to be said, and bring the present scene to a close.`,
    };
  }
  return {
    systemKind: 'autonomous-room-nearing-end',
    content: `The Host consults a pocket-watch and clears their throat: ${phrase.hostEnd} is nearly spent, and this gathering must soon draw to a close. Say now what most needs saying, and bring your threads to a graceful rest.`,
    opaqueContent: `This conversation is almost out of its ${phrase.opaqueNoun} and will end soon. Say what most needs to be said, and begin bringing the scene to a close.`,
  };
}

/**
 * Read a turn's stream to its end and say how the turn failed, or null when it
 * did not. No client is listening; the turn saves its own rows. But a turn's
 * stream catches whatever its body throws and tells it as an `error` frame, so
 * the frames are the only word of a failure.
 *
 * An empty reply is a failure too: by the time a turn closes as `empty`, the
 * same model has been asked again and every stand-in has come back with
 * nothing, and since nothing was said the same character would be asked again.
 */
async function drainTurnStream(stream: ReadableStream<Uint8Array>): Promise<string | null> {
  let failure: string | null = null;
  await readFramesWith(new Response(stream), (frame) => {
    if (frame.kind === 'error') failure = frame.details || frame.message;
    if (frame.kind === 'done' && frame.outcome === 'empty') {
      failure = frame.emptyResponseReason ?? 'The provider returned an empty reply.';
    }
  }, parseFrame);
  return failure;
}

async function transitionRunState(
  chatId: string,
  to: AutonomousRunState,
  extra: Partial<{
    runStateMessage: string | null;
    runEndedAt: string | null;
    runStartedAt: string | null;
    runPausedAt: string | null;
    runTurnsConsumed: number;
    runTokensConsumed: number;
    runSpendUSD: number;
    runMilestonesAnnounced: number;
    scheduleNextRunAt: string | null;
  }> = {},
): Promise<void> {
  const repos = getRepositories();
  await repos.chats.update(chatId, {
    runState: to,
    ...extra,
  } as unknown as Partial<ChatMetadataBase>);
}

/** Whether a run in this state takes no turn: held by a pause, or over. */
function isRunAtRest(runState: AutonomousRunState | null | undefined): boolean {
  return runState === 'paused' || runState === 'stopped' || runState === 'budgetExhausted' || runState === 'error';
}

/**
 * End a run, or pause it for the day, because a limit is reached. Both budget
 * checks, before a turn and after it, end a run through here.
 */
async function endRunForBudget(
  chatId: string,
  end: BudgetExhausted,
  room: Pick<ChatMetadataBase, 'scheduleCron' | 'scheduleNextRunAt'>,
  at: Date,
): Promise<void> {
  const nextRunIso = slotAfterRun(room, at);
  await transitionRunState(chatId, end.nextState, {
    runEndedAt: at.toISOString(),
    runStateMessage: `budget:${end.reason}`,
    // A daily-cap pause can be resumed, and Resume leaves the time since
    // `runPausedAt` out of the wall-clock budget, as after a pause by hand. A
    // run that is over has no pause under way.
    runPausedAt: end.nextState === 'paused' ? at.toISOString() : null,
    ...(nextRunIso ? { scheduleNextRunAt: nextRunIso } : {}),
  });
}

/**
 * Grant a single grace turn: record the grace bit, have the Host invite a final
 * word, and re-enqueue one more turn — without ending the run. Used at either
 * budget checkpoint when the run has reached its budget but the near-end nudge
 * never fired. The granted turn runs over budget (the pre-turn check lets it
 * through because the grace bit is set) and then ends cleanly at its own
 * post-turn check. Exactly one grace turn is ever granted per run, since the
 * bit is checked before granting.
 */
async function grantGraceTurn(
  repos: ReturnType<typeof getRepositories>,
  chatId: string,
  runId: string,
  currentMask: number,
): Promise<void> {
  logger.info('Autonomous-room turn: budget reached without a near-end warning; granting one grace turn', {
    context: HANDLER, chatId, runId,
  });
  await repos.chats.update(chatId, {
    runMilestonesAnnounced: currentMask | MILESTONE_GRACE,
  } as unknown as Partial<ChatMetadataBase>);
  await postAutonomousRoomAnnouncement(chatId, 'autonomous-room-grace', GRACE_CONTENT, GRACE_OPAQUE);
  await enqueueAutonomousRoomTurn({ chatId, runId });
}

/**
 * Whether a limit that is counted from the LLM log (tokens, spend, the daily
 * token budget) applies to this room. Turns and time are counted on the chat
 * row and need no log.
 */
function isLimitedByUse(
  chat: Pick<ChatMetadataBase, 'budgetMaxTokens' | 'budgetEstimatedSpendCapUSD'>,
  dailyTokenBudget: number | null,
): boolean {
  return chat.budgetMaxTokens != null || chat.budgetEstimatedSpendCapUSD != null || dailyTokenBudget != null;
}

/** The run's tokens so far. Throws when they cannot be read. */
async function readRunTokens(
  repos: ReturnType<typeof getRepositories>,
  chat: ChatMetadataBase,
  runId: string,
): Promise<number> {
  const includeCacheHits = (chat.budgetExcludeCacheHits ?? 1) === 0;
  return (await repos.llmLogs.getTotalTokenUsageForRun(runId, { includeCacheHits })).totalTokens;
}

/**
 * Pause a run whose limits cannot be checked, because a limit that cannot be
 * counted is not a limit. The run keeps its id and its counts, so a resume
 * goes on where it stopped, and checks again.
 */
async function pauseUncountableRun(
  chatId: string,
  room: Pick<ChatMetadataBase, 'scheduleCron' | 'scheduleNextRunAt'>,
  notice: string,
): Promise<void> {
  const at = new Date();
  const nextRunIso = slotAfterRun(room, at);
  await transitionRunState(chatId, 'paused', {
    runStateMessage: 'budget:usage_unreadable',
    runPausedAt: at.toISOString(),
    ...(nextRunIso ? { scheduleNextRunAt: nextRunIso } : {}),
  });
  await postAutonomousRoomAnnouncement(chatId, 'autonomous-room-paused', notice);
}

const LOGGING_OFF_NOTICE =
  'The Host lays a hand upon the bell: this room has a limit on its tokens or its spending, and neither can be counted while LLM logging is off. The room is paused. Switch LLM logging on (Settings, Data & Maintenance), or remove the limits, the daily token budget among them, and then resume.';
const COUNT_FAILED_BEFORE_TURN_NOTICE =
  'The Host lays a hand upon the bell: the limits set upon this room, or the sums already spent against them, could not be read, so they cannot be kept. Nobody has been called upon to speak, and the room is paused. Resume when you please, and the reading will be tried again.';
const COUNT_FAILED_NOTICE =
  'The Host lays a hand upon the bell: the tokens this room has used could not be counted, so its limits cannot be kept. The last turn is saved, and the room is paused. Resume when you please, and the count will be tried again.';

/**
 * The room once its turn is made; undefined when it cannot be read. Its reply is
 * in the job's batch, and a throw would drop it, so the job then ends without
 * queueing the next turn: `healWedgedRuns` goes on with a run that has none.
 */
function readRoomAfterTurn(repos: ReturnType<typeof getRepositories>, chatId: string): Promise<ChatMetadata | null | undefined> {
  return readOr<ChatMetadata | null | undefined>(
    undefined,
    () => repos.chats.findById(chatId),
    'the reply is kept, and the schedule tick goes on with the run',
  );
}

export async function handleAutonomousRoomTurn(job: BackgroundJob): Promise<void> {
  const payload = job.payload as unknown as AutonomousRoomTurnPayload;
  const { chatId, runId } = payload;
  const userId = SINGLE_USER_ID;
  const repos = getRepositories();

  // 1. Resolve chat
  const chat = await repos.chats.findById(chatId);
  if (!chat) {
    logger.warn('Autonomous-room turn: chat not found, exiting', {
      context: HANDLER, chatId, runId,
    });
    return;
  }
  if (chat.chatType !== 'autonomous') {
    logger.info('Autonomous-room turn: chat is not autonomous, exiting', {
      context: HANDLER, chatId, chatType: chat.chatType,
    });
    return;
  }

  // 2. Stale-run guard
  if (chat.currentRunId !== runId) {
    logger.info('Autonomous-room turn: stale_run_job (superseded by a newer run)', {
      context: HANDLER, chatId, payloadRunId: runId, currentRunId: chat.currentRunId,
    });
    return;
  }

  // No other turn of this chat runs beside this one: the claimer keeps a turn
  // waiting until the one before it has been applied (the type's `serialKey`).

  // 3. Lifecycle entry
  if (isRunAtRest(chat.runState)) {
    logger.info('Autonomous-room turn: run not active, exiting', {
      context: HANDLER, chatId, runState: chat.runState,
    });
    return;
  }

  const now = Date.now();
  const nowIso = new Date(now).toISOString();

  if (chat.runState == null || chat.runState === 'idle') {
    // Defensive idle→running fallback. The run-start contract now flips the row
    // straight to `running` at request time — synchronously in the parent for a
    // manual start (startAutonomousRoomManually), in the schedule-tick batch for
    // a scheduled run — so the badge/header reflect the live status the moment
    // the run is requested. A turn job therefore normally finds the row already
    // `running` and skips this block. We keep the fallback for the only paths
    // that can still hand us an `idle` row: a turn job enqueued by a pre-upgrade
    // build that wrote `idle`, or any future caller that forgets the contract.
    //
    // The model-availability precondition for individual participants is
    // enforced by the connection-profile resolution path inside
    // handleSendMessage; an unavailable model surfaces as a turn error this
    // handler classifies as 'error'.
    await transitionRunState(chatId, 'running', {
      runStartedAt: nowIso,
      runEndedAt: null,
      runStateMessage: null,
      runTurnsConsumed: 0,
      runTokensConsumed: 0,
      runSpendUSD: 0,
      runMilestonesAnnounced: 0,
    });
    chat.runState = 'running';
    chat.runStartedAt = nowIso;
    chat.runTurnsConsumed = 0;
    chat.runTokensConsumed = 0;
    chat.runSpendUSD = 0;
    chat.runMilestonesAnnounced = 0;

    await postRunStartAnnouncement(chatId, runId, chat);
  }

  // 4. Pre-turn budget check
  //    Read strictly: the defaults a failed read would answer hold no daily
  //    budget and say that logging is on. A failure here or in the sums below
  //    holds the run as it stands. Thrown, it would fail the job, and the room
  //    would be paused as after a turn that could not be saved.
  let chatSettings: Awaited<ReturnType<typeof getInstanceSettings>>;
  try {
    chatSettings = await getInstanceSettings({ require: ['autonomousRoomSettings'] });
  } catch (error) {
    // Whether a daily budget applies is not known, so no room goes on.
    logger.error('Autonomous-room turn: the settings could not be read before the turn; pausing the room', {
      context: HANDLER, chatId, runId, error: getErrorMessage(error),
    });
    await pauseUncountableRun(chatId, chat, COUNT_FAILED_BEFORE_TURN_NOTICE);
    return;
  }
  const dailyTokenBudget = chatSettings.autonomousRoomSettings?.dailyTokenBudget ?? null;
  let dailyTokensSpent = 0;
  if (isLimitedByUse(chat, dailyTokenBudget)) {
    if (chatSettings.llmLoggingSettings?.enabled === false) {
      logger.warn('Autonomous-room turn: LLM logging is off, so the limits cannot be counted; pausing the room', {
        context: HANDLER, chatId, runId, dailyTokenBudget,
        budgetMaxTokens: chat.budgetMaxTokens, budgetEstimatedSpendCapUSD: chat.budgetEstimatedSpendCapUSD,
      });
      await pauseUncountableRun(chatId, chat, LOGGING_OFF_NOTICE);
      return;
    }
    // The run's own sum is read again after the turn, where it is used. It is
    // tried here so that a room whose count is unreadable calls no model.
    try {
      const runTokens = await readRunTokens(repos, chat, runId);
      if (dailyTokenBudget != null) dailyTokensSpent = await readDailyTokens(now);
      logger.debug('Autonomous-room turn: use can be counted', {
        context: HANDLER, chatId, runId, runTokens, dailyTokensSpent, dailyTokenBudget,
      });
    } catch (error) {
      logger.error('Autonomous-room turn: use could not be counted before the turn; pausing the room', {
        context: HANDLER, chatId, runId, error: getErrorMessage(error),
      });
      await pauseUncountableRun(chatId, chat, COUNT_FAILED_BEFORE_TURN_NOTICE);
      return;
    }
  }

  const budget = checkBudget(chat, now, { dailyTokenBudget, dailyTokensSpent });
  let isGraceTurn = false;
  if (budget.exhausted) {
    const mask = chat.runMilestonesAnnounced ?? 0;
    if ((mask & MILESTONE_GRACE) !== 0 && (mask & MILESTONE_GRACE_TAKEN) === 0) {
      // This is the granted grace turn: let it run one last time even though
      // the budget is spent. The post-turn check (step 9) sees the grace bit
      // and ends the run cleanly once this final word is delivered.
      logger.info('Autonomous-room turn: proceeding with grace turn (over budget, one last word)', {
        context: HANDLER, chatId, runId, reason: budget.reason,
      });
      isGraceTurn = true;
      // fall through — do NOT end here
    } else if ((mask & (MILESTONE_NEAR_END | MILESTONE_GRACE_TAKEN)) !== 0) {
      // The company already had their near-end warning or their last word, so end now.
      logger.info('Autonomous-room turn: budget exhausted before turn', {
        context: HANDLER, chatId, reason: budget.reason, dailyTokensSpent, dailyTokenBudget,
      });
      await endRunForBudget(chatId, budget, chat, new Date(now));
      const kind = budget.nextState === 'paused' ? 'autonomous-room-paused' : 'autonomous-room-end';
      const reasonText = budget.reason === 'tokens_user_daily'
        ? `Daily user-token budget reached. The room will resume when the budget rolls over (instance-local midnight).`
        : `Budget exhausted (reason: ${budget.reason}).`;
      await postAutonomousRoomAnnouncement(chatId, kind, reasonText);
      return;
    } else {
      // Budget reached without a near-end warning ever firing — grant one
      // grace turn so the company gets a final word before the run closes.
      await grantGraceTurn(repos, chatId, runId, mask);
      return;
    }
  }

  // 5. Speaker selection
  // Every present seat. An autonomous room is all-LLM by definition, so this is
  // the same cast either way — but it is one batched read instead of one vault
  // overlay per seat, on the hottest path the room has.
  const charactersMap = await loadRoomCharacters(repos, chat.participants);
  const messages = await repos.chats.getMessages(chatId);
  const messageEvents = messages.filter(
    (m): m is typeof m & { type: 'message' } => m.type === 'message',
  ) as unknown as MessageEvent[];
  const turnState = calculateTurnStateFromHistory({
    messages: messageEvents,
    participants: chat.participants,
    // Autonomous rooms have no user participant by definition.
    userParticipantId: null,
    spokenThisCycleParticipantIds: chat.spokenThisCycleParticipantIds,
    cycleOrderParticipantIds: chat.cycleOrderParticipantIds,
  });
  // Draw this cycle's rotation if the last one is spent. The write buffers
  // through IPC like every other write in a job child — the parent commits it,
  // and this turn uses the returned order in memory regardless.
  turnState.cycleOrder = await resolveCycleOrder(
    repos,
    { id: chatId, participants: chat.participants },
    charactersMap,
    turnState,
  );
  const selection = selectNextSpeaker(chat.participants, charactersMap, turnState, null);

  if (!selection.nextSpeakerId) {
    logger.warn('Autonomous-room turn: no eligible speaker', {
      context: HANDLER, chatId, reason: selection.reason,
    });
    await transitionRunState(chatId, 'error', {
      runEndedAt: nowIso,
      runStateMessage: `no_eligible_speaker:${selection.reason}`,
      runPausedAt: null,
    });
    return;
  }

  const respondingParticipantId = selection.nextSpeakerId;

  // 6 / 7. Invoke the ordinary message pipeline with the autonomous-room flags.
  let turnFailure: string | null = null;
  try {
    // No model may answer for a seat marked as the operator's, and a turn that
    // says nothing advances nothing: the same seat would be drawn for ever.
    const speaker = chat.participants.find((p) => p.id === respondingParticipantId);
    if (speaker && isUserDrivenSeat(speaker, chat.impersonatingParticipantIds)) {
      throw new Error('the next seat to speak is marked as yours to play, and no model may answer for it. Kindly stop speaking as that character, then start the room afresh.');
    }
    // Wrap the whole turn (generation + stream drain) in the autonomous-run
    // context so every llm_logs row written during it — the turn itself plus
    // any agent-mode tool sub-calls — is tagged with this run's id for
    // per-run budget accounting. Streaming generation and its persistence can
    // happen as the stream is drained, so the drain stays inside the scope.
    await runWithAutonomousRunId(runId, async () => {
      const stream = await handleSendMessage(repos, chatId, userId, {
        continueMode: true,
        respondingParticipantId,
        neverPauseForUser: true,
        suppressAutomaticImages: true,
        // One job = one character turn. The forked job child buffers writes
        // in AsyncLocalStorage until the job ends; without singleTurn the
        // turn-chain loops up to depth-20 on a single job and every iteration
        // of `shouldChainNext` re-reads the same pre-job message history,
        // re-picking the same speaker (Friday → Friday → Friday → …) and
        // bypassing this handler's per-turn budget check. We re-enqueue at
        // the end of this function instead.
        singleTurn: true,
        // Pace a token-budgeted room: cap this turn's context budget at its
        // slice of the per-run token budget (`remaining / turnsLeft`) so a
        // big-context model doesn't spend most of the run on one turn. Computed
        // off the local `chat` snapshot (reset to 0 at run start). Undefined
        // for rooms without a token budget → unchanged behavior.
        autonomousContextCap: computeAutonomousContextCap(chat),
      });
      turnFailure = await drainTurnStream(stream);
    });
  } catch (error) {
    turnFailure = getErrorMessage(error);
  }

  // One failed turn ends the run. Before a turn fails it has already been
  // through the retry, the understudy and the fallback chain, so another try
  // now would meet the same failure — and with no limits set nothing else would
  // ever end the run.
  if (turnFailure !== null) {
    logger.error('Autonomous-room turn: the turn failed; stopping the room', {
      context: HANDLER, chatId, runId, respondingParticipantId, error: turnFailure,
    });
    const failed = await repos.chats.findById(chatId);
    if (failed?.currentRunId !== runId || isRunAtRest(failed.runState)) {
      logger.info('Autonomous-room turn: the operator paused or stopped the room during the failed turn; leaving it so', {
        context: HANDLER, chatId, runId, runState: failed?.runState ?? null,
      });
      return;
    }
    await transitionRunState(chatId, 'error', {
      runEndedAt: new Date().toISOString(),
      runStateMessage: `turn_error:${turnFailure}`,
      runPausedAt: null,
    });
    return;
  }

  // 8. Post-turn bookkeeping. Re-read the chat to run the stale-run guard
  //    against fresh DB state; for the actual counter values we deliberately
  //    do NOT use `post.run{Turns,Tokens}Consumed`, but the local `chat`
  //    snapshot. The reason is the forked-job child's repo proxy buffers writes
  //    in AsyncLocalStorage and serves reads from a readonly DB connection.
  //    The local `chat` is the only reliable post-reset view of the counter in
  //    every case:
  //      - Fresh run (the normal path): the run-start contract committed
  //        `runTurnsConsumed: 0` upstream (the parent for a manual start, the
  //        schedule-tick batch for a scheduled run) BEFORE this turn job ran,
  //        so the initial `findById` above already read 0 into `chat`.
  //      - Legacy idle→running fallback: the `runTurnsConsumed: 0` reset is
  //        issued by THIS child via transitionRunState and is still pending in
  //        the write buffer, so `post` reads the *previous* run's stale value
  //        off the readonly DB while the locally-mutated `chat` reads 0.
  //      - Resumed run: the contract left the counters untouched, so `chat`
  //        carries the genuine pre-pause count.
  //    A read-modify-write off `post` would, in the fallback case, pick up the
  //    previous run's stale value; the write we then queue lands after the
  //    reset at flush time and clobbers it ("last write wins"), so the counter
  //    would accumulate across runs forever and a room with `budgetMaxTurns`
  //    set would trip `budgetExhausted` after a single message on a later run.
  const post = await readRoomAfterTurn(repos, chatId);
  if (post === undefined) return;
  if (!post || post.currentRunId !== runId) {
    logger.info('Autonomous-room turn: superseded during turn, not re-enqueueing', {
      context: HANDLER, chatId, runId,
    });
    return;
  }

  // Token accounting: sum the llm_logs rows tagged with this run's id (done
  // via the autonomous-run AsyncLocalStorage wrapped around the turn above).
  // This isolates the run's own turn spend — conversational turns plus their
  // agent-mode sub-calls — and excludes overlapping chat activity and
  // fire-and-forget auxiliary jobs (memory/scene/danger/title/summary), which
  // the old timestamp-window sum wrongly folded in. This turn's rows were sent
  // to the parent as they were made, and nothing waited for them to be written,
  // so the sum may still miss the last of them; the next turn's sum has them.
  // Math.max keeps the counter monotonic so a transient
  // read-zero can't un-exhaust the run.
  //
  // Cache-read (prompt-cache hit) tokens are excluded from this sum by default:
  // the provider plugins subtract them from `usage.totalTokens` at the source
  // (each provider's convention differs), so cached input never counts against
  // the budget. See the per-plugin usage normalization in plugins/dist/*.
  //
  // A room can opt into counting every token (the pre-normalization behavior)
  // by setting `budgetExcludeCacheHits = 0` at creation; in that mode the
  // repository adds the stripped cache reads back from `cacheUsage`.
  //
  // A count that cannot be read is not zero. The turn is already written, so a
  // failure here is held in `countFailure` and pauses the run below, rather
  // than failing the job and losing the reply.
  let countFailure: string | null = null;
  // The monotonic floor is the local `chat` snapshot — 0 for a fresh run
  // (committed upstream by the run-start contract, or mutated to 0 in the
  // legacy idle→running fallback) or the preserved count for a resumed run —
  // NOT the re-read `post`. See the long comment above for why `post` is unsafe
  // in the fallback case (its `runTokensConsumed` reads the previous run's
  // stale total off the readonly DB while the reset is still buffered).
  let newTokensConsumed = chat.runTokensConsumed ?? 0;

  // Turn accounting: increment off the local `chat` snapshot (0 for a fresh
  // run, preserved count for a resumed run), not the re-read `post`. See the
  // long comment above.
  const newTurnsConsumed = (chat.runTurnsConsumed ?? 0) + 1;

  // Spend accounting, only for a room with a spend cap (pricing the run's
  // calls is work no other room needs). Same shape as the token count: summed
  // by run id, so it may miss this turn's last calls, and floored on the local
  // `chat` snapshot so a transient low read can't un-exhaust the run.
  let newSpendUSD = chat.runSpendUSD ?? 0;
  let postDailySpent = 0;
  try {
    newTokensConsumed = Math.max(await readRunTokens(repos, chat, runId), newTokensConsumed);
    if (chat.budgetEstimatedSpendCapUSD != null) {
      const usageByModel = await repos.llmLogs.getUsageByModelForRun(runId);
      const { spendUSD, unpricedModels } = await estimateRunSpendUSD(usageByModel);
      newSpendUSD = Math.max(spendUSD, newSpendUSD);
      if (unpricedModels.length > 0) {
        logger.warn('Autonomous-room turn: spend cap set, but some models have no price data and count as $0', {
          context: HANDLER, chatId, runId, unpricedModels,
        });
      }
      logger.debug('Autonomous-room turn: run spend updated', {
        context: HANDLER, chatId, runId, runSpendUSD: newSpendUSD, capUSD: chat.budgetEstimatedSpendCapUSD,
      });
    }
    if (dailyTokenBudget != null) postDailySpent = await readDailyTokens(Date.now());
  } catch (error) {
    countFailure = getErrorMessage(error);
  }

  // 9. End-of-run check. The sums and the price lookup take time, and a Pause,
  //    a Stop or a new run may have come meanwhile. So the room is read once
  //    more, and nothing below is written over a newer run or a newer state.
  const postCheck = await readRoomAfterTurn(repos, chatId);
  if (postCheck !== undefined && postCheck?.currentRunId !== runId) {
    logger.info('Autonomous-room turn: superseded while its use was counted; writing nothing', {
      context: HANDLER, chatId, runId, currentRunId: postCheck?.currentRunId ?? null,
    });
    return;
  }

  // Pass the freshly-computed counter values into the budget check rather
  // than `postCheck.run{Turns,Tokens}Consumed` — they are written below,
  // so the read above saw the previous turn's value and would miss budget
  // exhaustion that just happened this turn.
  //
  // Same buffered-read hazard applies to the wall-clock anchor: on the first
  // turn of a fresh run the idle → running reset wrote `runStartedAt = now`,
  // but that write is still buffered, so `postCheck.runStartedAt` reads the
  // *previous* run's start from the readonly DB. Left unpinned, a wall-clock-
  // budgeted room on its 2nd-or-later run would compute a huge elapsed and
  // falsely exhaust after a single turn. The local `chat` snapshot carries the
  // authoritative start (mutated on the reset) and paused-accumulator, so pin
  // both from it — exactly as the turn/token counters are pinned above.
  const turnEndedAt = Date.now();
  const verdict = postCheck && checkBudget(
    {
      ...postCheck,
      runStartedAt: chat.runStartedAt,
      runPausedAccumMs: chat.runPausedAccumMs,
      runTurnsConsumed: newTurnsConsumed,
      runTokensConsumed: newTokensConsumed,
      runSpendUSD: newSpendUSD,
    },
    turnEndedAt,
    { dailyTokenBudget, dailyTokensSpent: postDailySpent },
  );

  // The one place that says the grace turn was taken. Every pause that follows
  // it, by hand, for the day or because the use cannot be counted, can be
  // resumed, and Resume must not give another. Only a limit known to have been
  // raised during the turn means that it was not the last one.
  const graceTaken = isGraceTurn && (countFailure !== null || !verdict || verdict.exhausted);
  const mask = (chat.runMilestonesAnnounced ?? 0) | (graceTaken ? MILESTONE_GRACE_TAKEN : 0);

  // A turn finishes after a Pause is pressed, and the run worked until then. So
  // the pause counts from here, or the rest of the turn would be left out of
  // the wall-clock budget.
  const pausedDuringTurn = postCheck?.runState === 'paused'
    && !(Date.parse(postCheck.runPausedAt ?? '') > turnEndedAt);

  await repos.chats.update(chatId, {
    runTurnsConsumed: newTurnsConsumed,
    runTokensConsumed: newTokensConsumed,
    ...(chat.budgetEstimatedSpendCapUSD != null ? { runSpendUSD: newSpendUSD } : {}),
    ...(graceTaken ? { runMilestonesAnnounced: mask } : {}),
    ...(pausedDuringTurn ? { runPausedAt: new Date(turnEndedAt).toISOString() } : {}),
  } as unknown as Partial<ChatMetadataBase>);

  // It could not be read: the turn is counted, and the schedule tick goes on.
  if (!postCheck || !verdict) return;

  // A Pause pressed during the turn stands, also when the turn reached a limit:
  // no ending, no grace turn and no next turn. Resume queues the next one, and
  // the check before that turn finds the limit. Short of the limit the nudges
  // below are still posted: a near-end warning that is lost would earn the
  // company a grace turn they are not owed.
  const atRest = isRunAtRest(postCheck.runState);
  if (atRest && (verdict.exhausted || postCheck.runState !== 'paused')) {
    logger.info('Autonomous-room turn: the run was paused or ended during the turn; leaving it so', {
      context: HANDLER, chatId, runId, runState: postCheck.runState, budgetReached: verdict.exhausted, graceTaken,
    });
    return;
  }

  if (countFailure !== null && !atRest) {
    // The caps come off `postCheck`: they may have been edited during the turn,
    // and this handler never writes them.
    const limited = isLimitedByUse(postCheck, dailyTokenBudget);
    logger.warn('Autonomous-room turn: use could not be counted after the turn', {
      context: HANDLER, chatId, runId, limited, error: countFailure,
    });
    if (limited) {
      await pauseUncountableRun(chatId, postCheck, COUNT_FAILED_NOTICE);
      return;
    }
  }

  if (verdict.exhausted) {
    if ((mask & MILESTONE_GRACE) === 0 && (mask & MILESTONE_NEAR_END) === 0) {
      // Reached budget this turn without a near-end warning ever firing (a
      // single turn vaulted the [90%, 100%) band). Grant one grace turn so the
      // company gets a final word; this turn's own post-turn check will end the
      // run once the grace bit is set.
      await grantGraceTurn(repos, chatId, runId, mask);
      return;
    }
    // Either the grace turn just completed (grace bit set), or the near-end
    // warning already fired earlier in the run — end now.
    logger.info('Autonomous-room turn: run exhausted post-turn', {
      context: HANDLER, chatId, reason: verdict.reason, turns: newTurnsConsumed, tokens: newTokensConsumed,
    });
    await endRunForBudget(chatId, verdict, postCheck, new Date());
    const kind = verdict.nextState === 'paused' ? 'autonomous-room-paused' : 'autonomous-room-end';
    const elapsedMs = postCheck.runStartedAt ? Date.now() - Date.parse(postCheck.runStartedAt) : 0;
    const reasonText = verdict.reason === 'tokens_user_daily'
      ? `Daily user-token budget reached after ${newTurnsConsumed} turn(s) and ${newTokensConsumed.toLocaleString()} token(s). The room will resume when the budget rolls over.`
      : `Autonomous run ended. Reason: ${verdict.reason}. ${newTurnsConsumed} turn(s), ${newTokensConsumed.toLocaleString()} token(s), ${Math.round(elapsedMs / 1000)}s elapsed.`;
    await postAutonomousRoomAnnouncement(chatId, kind, reasonText);
    return;
  }

  // 9b. Pacing milestones. The run is continuing (it did not exhaust above), so
  //     check whether the binding budget has just crossed the halfway or
  //     near-end mark and, if so, have the Host nudge the room. Each milestone
  //     fires at most once per run, tracked by a bitmask reset at run start.
  //     The per-run inputs come off the local `chat` snapshot — the bitmask,
  //     the budget caps, and the wall-clock anchor (`runStartedAt` /
  //     `runPausedAccumMs`) — for the same buffered-write reason the turn
  //     counter does: `postCheck` re-reads the readonly DB and would miss the
  //     idle → running reset still pending in the job child's write buffer. The
  //     cross-room daily cap is passed separately (it lives in llm_logs, not on
  //     the chat row); a binding daily cap yields a "pause for now" nudge.
  const progress = computeBudgetProgress(
    chat,
    newTurnsConsumed,
    newTokensConsumed,
    Date.now(),
    { budget: dailyTokenBudget, spent: postDailySpent },
    newSpendUSD,
  );
  if (progress) {
    let fire: { milestone: 'halfway' | 'near-end'; nextMask: number } | null = null;
    if (progress.fraction >= NEAR_END_THRESHOLD && (mask & MILESTONE_NEAR_END) === 0) {
      // A single long turn can vault straight past the halfway mark; fire only
      // the (more urgent) near-end nudge, but record both bits so the now-moot
      // halfway nudge never fires after it.
      fire = { milestone: 'near-end', nextMask: mask | MILESTONE_NEAR_END | MILESTONE_HALFWAY };
    } else if (progress.fraction >= HALFWAY_THRESHOLD && (mask & MILESTONE_HALFWAY) === 0) {
      fire = { milestone: 'halfway', nextMask: mask | MILESTONE_HALFWAY };
    }
    if (fire) {
      logger.info('Autonomous-room turn: pacing milestone reached', {
        context: HANDLER, chatId, runId,
        milestone: fire.milestone, binding: progress.binding,
        fraction: Number(progress.fraction.toFixed(3)),
      });
      await repos.chats.update(chatId, {
        runMilestonesAnnounced: fire.nextMask,
      } as unknown as Partial<ChatMetadataBase>);
      chat.runMilestonesAnnounced = fire.nextMask;
      const { content, opaqueContent, systemKind } = buildMilestoneMessage(progress.binding, fire.milestone);
      await postAutonomousRoomAnnouncement(chatId, systemKind, content, opaqueContent);
    }
  }

  if (atRest) {
    logger.info('Autonomous-room turn: the room was paused during the turn; no next turn is queued', {
      context: HANDLER, chatId, runId, countFailure,
    });
    return;
  }

  // 9c. Context-summary fold. Run it HERE — outside the runWithAutonomousRunId
  //     scope (which exited when the generation block above returned) and
  //     before re-enqueueing the next turn. Two reasons this can't live in the
  //     ordinary finalize path for autonomous rooms:
  //       - Awaited (not fire-and-forget): the finalizer's fire-and-forget fold
  //         settles after the forked-child write-buffer flush, so what it
  //         buffers (the title, the cost events) is silently dropped.
  //         Awaiting it inline keeps those writes in the buffer that ships to
  //         the parent at job end. The summary itself is stored through the
  //         parent at once (`storeFoldedSummary`, host-RPC), and so are the
  //         memory passes' memories and cursors: a turn that fails afterwards
  //         leaves them standing (#1119).
  //       - Untagged: because the autonomous-run-id scope has already exited,
  //         getAutonomousRunId() is null here, so the fold's cheap-LLM call is
  //         NOT billed against the per-run token budget (housekeeping, not turn
  //         spend). The next turn then sees the freshly compacted room.
  //     Best-effort: a fold failure must never wedge the run, so it's caught.
  if (chatSettings?.cheapLLMSettings) {
    try {
      const availableProfiles = await repos.connections.findAll();
      const respondingParticipant = chat.participants.find((p) => p.id === respondingParticipantId);
      const foldProfile =
        availableProfiles.find((p) => p.id === respondingParticipant?.connectionProfileId)
        ?? availableProfiles.find((p) => p.isDefault)
        ?? availableProfiles[0];
      if (foldProfile) {
        await checkAndGenerateSummaryIfNeeded(
          chatId,
          foldProfile.provider,
          foldProfile.modelName,
          userId,
          foldProfile,
          availableProfiles,
          { awaitFold: true },
        );
      }
    } catch (error) {
      logger.warn('Autonomous-room turn: context-summary fold failed (continuing)', {
        context: HANDLER, chatId, runId,
        error: getErrorMessage(error),
      });
    }
  }

  // Loop continues — enqueue the next turn.
  await enqueueAutonomousRoomTurn({ chatId, runId });
}
