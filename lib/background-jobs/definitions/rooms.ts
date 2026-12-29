/**
 * The jobs that keep autonomous rooms and histories going.
 *
 * @module lib/background-jobs/definitions/rooms
 */

import { JOB_PAYLOAD_SCHEMAS, type JobPayloads } from '@/lib/schemas/job-payloads';
import { JOB_TYPE_LANE } from '../job-lanes';
import type { MergedJobDefinition } from './types';

/**
 * One attempt: the per-room procedure already tells fatal errors from others
 * and decides whether to queue the next turn itself, and a turn is no work to
 * repeat, since that would write the reply twice. So the reply and the run's
 * state also stand when the turn's writes to a document store fail, and every
 * failure of the job is its last: the room is then paused, where it can be
 * resumed, and not left `running` with no turn on the way.
 *
 * Each turn queues the next one of its run. A turn that waits already is that
 * next one: a room paused and resumed while a character speaks has one from the
 * Resume, and a second would keep two lines of turns going for the rest of the
 * run. A job left behind by an earlier run is dropped by its `runId` when it
 * runs, and never takes in a turn of the run that followed.
 */
export const AUTONOMOUS_ROOM_TURN: MergedJobDefinition<JobPayloads['AUTONOMOUS_ROOM_TURN']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.AUTONOMOUS_ROOM_TURN,
  lane: JOB_TYPE_LANE.AUTONOMOUS_ROOM_TURN,
  maxAttempts: 1,
  merge: { key: p => `${p.chatId}:${p.runId}`, scope: 'chatId', absorbs: 'pending' },
  serialKey: p => `AUTONOMOUS_ROOM_TURN:${p.chatId}`,
  fields: { chatId: 'key', runId: 'key' },
  mainPrimary: true,
  hooks: { onTerminalFailure: ['pause-room-of-failed-turn'] },
};

/**
 * Asked for once a minute. A queued tick takes in the next one, so scans do not
 * pile up; a running one has already read the schedule. One attempt: the next
 * minute brings another.
 */
export const AUTONOMOUS_ROOM_SCHEDULE_TICK: MergedJobDefinition<JobPayloads['AUTONOMOUS_ROOM_SCHEDULE_TICK']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.AUTONOMOUS_ROOM_SCHEDULE_TICK,
  lane: JOB_TYPE_LANE.AUTONOMOUS_ROOM_SCHEDULE_TICK,
  maxAttempts: 1,
  merge: { key: () => 'tick', absorbs: 'pending' },
  serialKey: null,
  fields: {},
};

/**
 * One sweep per history at a time: the tick and **Sweep now** ask
 * `isHistorySweepInFlight` first, and a queued or running job of the same
 * history and continuation covers the request. A continuation carries its
 * number in the key, so the running job that queues it does not absorb it. A
 * request that ignores the wait makes a waiting sweep one that does, never the
 * reverse.
 */
export const HISTORY_SWEEP: MergedJobDefinition<JobPayloads['HISTORY_SWEEP']> = {
  runsIn: 'child',
  payload: JOB_PAYLOAD_SCHEMAS.HISTORY_SWEEP,
  lane: JOB_TYPE_LANE.HISTORY_SWEEP,
  maxAttempts: 3,
  merge: {
    key: p => `${p.historyId}#${p.continuation ?? 0}`,
    absorbs: 'active',
    combine: (incoming, waiting) => (incoming.ignoreWait === true && waiting.ignoreWait !== true ? incoming : null),
    coversFailed: true,
  },
  serialKey: p => `HISTORY_SWEEP:${p.historyId}`,
  fields: { historyId: 'key', ignoreWait: 'replaced', continuation: 'key' },
};
