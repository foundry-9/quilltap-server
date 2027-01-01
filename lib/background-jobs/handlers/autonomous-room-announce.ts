/**
 * Autonomous Room announcements + run-start contract (4.6 Private Character Rooms)
 *
 * Shared between the three run-start entry points (manual start, scheduled
 * tick, and the turn handler's defensive idle→running fallback) and the turn
 * handler's lifecycle announcements. Centralising the run-start row patch and
 * the "run begun" banner here keeps the contract single-sourced: a run flips
 * straight to `running` the instant it is requested — synchronously in the
 * parent for a manual start, in the schedule-tick batch for a scheduled run —
 * so the Salon header badges reflect the live status immediately instead of
 * waiting for the first turn job to come around and flip `idle → running`.
 *
 * @module lib/background-jobs/handlers/autonomous-room-announce
 */

import { randomUUID } from 'node:crypto';
import { getRepositories } from '@/lib/repositories/factory';
import { readOr } from '@/lib/database/repositories/read-or';
import { loadSpeakerNames, nameInForce } from '@/lib/chat/speaker-names';
import { getActiveCharacterParticipants } from '@/lib/chat/turn-manager';
import { logger } from '@/lib/logger';
import type { ChatMetadata, ChatMetadataBase, MessageEvent } from '@/lib/schemas/types';
import { getErrorMessage } from '@/lib/error-utils';
import { dailyBudgetNoticeId, wasPausedForTheDay } from '@/lib/services/chat-message/autonomous-room-daily-budget';

const HANDLER = 'background-jobs.autonomous-room-announce';

export type AutonomousRoomKind =
  | 'autonomous-room-start'
  | 'autonomous-room-end'
  | 'autonomous-room-paused'
  | 'autonomous-room-not-begun'
  | 'autonomous-room-halfway'
  | 'autonomous-room-nearing-end'
  | 'autonomous-room-grace';

/**
 * The run-state row subset written when a run begins. A run goes straight to
 * `running` with `runStartedAt` stamped and every per-run counter zeroed, so
 * the status is correct the moment the run is requested rather than after the
 * first turn job executes. Callers spread this into their own
 * `repos.chats.update` patch alongside any schedule bookkeeping (e.g.
 * `scheduleLastRunAt` / `scheduleNextRunAt`).
 *
 * `runStartedAt` anchors both the wall-clock budget and the per-run token
 * window; stamping it here means wall-clock counts from the button press
 * (including any brief job-queue wait before the first turn), which matches
 * what the household sees on the badge countdown.
 */
export function runStartPatch(nowIso: string, runId: string): Partial<ChatMetadataBase> {
  return {
    currentRunId: runId,
    runState: 'running',
    runStateMessage: null,
    runStartedAt: nowIso,
    runEndedAt: null,
    // Fresh run — drop any pause state left over from a prior run so it can't
    // bleed into this run's wall-clock accounting.
    runPausedAt: null,
    runPausedAccumMs: 0,
    runTurnsConsumed: 0,
    runTokensConsumed: 0,
    runSpendUSD: 0,
    runMilestonesAnnounced: 0,
  } as unknown as Partial<ChatMetadataBase>;
}

export function formatNameList(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

/**
 * Post a Host-authored `autonomous-room-*` system message. The Host owns the
 * announcement surface for autonomous rooms (start / end / paused / pacing).
 * Uses `host-avatar.webp` via the existing chat-UI lookup keyed on
 * `systemSender`.
 *
 * `opaqueContent` is the persona-free body swapped into every character's LLM
 * context when the room is opaque-anywhere (any participant lacks
 * `systemTransparency`). Pass it for messages that the characters should read
 * and act on — the pacing nudges in particular — so the steering survives the
 * opaque swap; the human always sees the Host-voiced `content` in the Salon.
 */
export async function postAutonomousRoomAnnouncement(
  chatId: string,
  systemKind: AutonomousRoomKind,
  content: string,
  opaqueContent: string | null = null,
  id: string = randomUUID(),
): Promise<void> {
  const repos = getRepositories();
  const message: MessageEvent = {
    type: 'message',
    id,
    role: 'ASSISTANT',
    content,
    opaqueContent,
    attachments: [],
    createdAt: new Date().toISOString(),
    participantId: null,
    systemSender: 'host',
    systemKind,
  };
  try {
    await repos.chats.addMessage(chatId, message);
  } catch (error) {
    logger.warn('Autonomous-room: failed to post announcement', {
      context: HANDLER, chatId, systemKind,
      error: getErrorMessage(error),
    });
  }
}

const DAILY_BUDGET_SPENT =
  'The Host consults the ledger and closes it again: the day’s token budget for the autonomous rooms is spent, so this room does not begin its run. Nobody has been called upon to speak.';
const DAILY_BUDGET_NOTICE = {
  scheduled: `${DAILY_BUDGET_SPENT} The next appointed hour after midnight stands, or you may raise the budget and start the room yourself.`,
  // Nothing starts this room but the operator.
  unscheduled: `${DAILY_BUDGET_SPENT} This room keeps no appointed hours and will not stir of its own accord: kindly start it yourself once midnight has struck, or raise the budget and start it sooner.`,
};

/**
 * Tell a room that its run did not begin because the daily budget is spent:
 * once a day, whatever the number of its slots, and not when a pause for the
 * same reason told it today. Throws when it cannot be read whether the notice is
 * there, since a second one would follow at every slot.
 */
export async function postDailyBudgetNotice(
  chat: Pick<ChatMetadataBase, 'id' | 'runState' | 'runStateMessage' | 'runPausedAt' | 'scheduleCron'>,
  now: number,
): Promise<void> {
  const id = dailyBudgetNoticeId(chat.id, now);
  const told = wasPausedForTheDay(chat, now)
    || (await getRepositories().chats.findMessage(chat.id, id)) !== null;
  logger.debug('Autonomous-room: a run did not begin for the daily budget', { context: HANDLER, chatId: chat.id, told });
  if (told) return;
  const notice = chat.scheduleCron ? DAILY_BUDGET_NOTICE.scheduled : DAILY_BUDGET_NOTICE.unscheduled;
  await postAutonomousRoomAnnouncement(chat.id, 'autonomous-room-not-begun', notice, null, id);
}

/**
 * Each present seat by its name in force (the outward door), the character's
 * own name when the book has none for it. A character is read by its row: the
 * name needs no vault.
 */
async function namesOfSeats(chat: ChatMetadata): Promise<string[]> {
  const repos = getRepositories();
  const seats = getActiveCharacterParticipants(chat.participants ?? []);
  const names = await loadSpeakerNames({ id: chat.id, participants: chat.participants ?? [] });
  logger.debug('Autonomous-room: start banner names the seats in force', {
    context: HANDLER, chatId: chat.id, seats: seats.length,
  });
  const seated: string[] = [];
  for (const p of seats) {
    if (!p.characterId) continue;
    const c = await repos.characters.findByIdRaw(p.characterId);
    if (!c?.name) continue;
    seated.push(nameInForce(names, p.id) ?? c.name);
  }
  return seated;
}

/**
 * Post the "Autonomous room run begun" banner. Summarises the configured caps
 * and the participating characters so the household sees what just kicked off.
 * Best-effort: a lookup or write failure is logged and swallowed (the run has
 * already been written to `running`; a missing banner must not wedge it).
 */
export async function postRunStartAnnouncement(
  chatId: string,
  runId: string,
  chat: ChatMetadata,
): Promise<void> {
  const caps: string[] = [];
  if (chat.budgetMaxTurns != null) caps.push(`${chat.budgetMaxTurns} turn(s)`);
  if (chat.budgetMaxTokens != null) caps.push(`${chat.budgetMaxTokens.toLocaleString()} token(s)`);
  if (chat.budgetMaxWallClockMs != null) caps.push(`${Math.round(chat.budgetMaxWallClockMs / 60000)} min`);
  const capSummary = caps.length > 0 ? `Caps: ${caps.join(', ')}.` : 'No caps configured.';

  const startNames = await readOr([], () => namesOfSeats(chat), 'the run has begun, and its banner names nobody');
  const participantsSummary = formatNameList(startNames);
  const prefix = participantsSummary
    ? `Autonomous room run begun with ${participantsSummary}.`
    : `Autonomous room run begun.`;

  await postAutonomousRoomAnnouncement(
    chatId,
    'autonomous-room-start',
    `${prefix} ${capSummary} Run id: ${runId}.`,
  );
}
