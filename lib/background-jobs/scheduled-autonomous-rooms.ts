/**
 * Scheduled Autonomous Rooms (4.6 Private Character Rooms)
 *
 * Parent-process timer that enqueues one `AUTONOMOUS_ROOM_SCHEDULE_TICK` job
 * per minute. The actual scan-and-fire logic lives in the child-process
 * handler (`handlers/autonomous-room-schedule-tick.ts`) so DB reads + writes
 * follow the project's child-process write-buffering pattern.
 *
 * Mirrors the existing scheduled-cleanup / memory-maintenance scheduler shape.
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { enqueueAutonomousRoomScheduleTick } from './queue-service';
import { createIntervalScheduler } from './interval-scheduler';

const moduleLogger = logger.child({ module: 'scheduled-autonomous-rooms' });

/** Default tick interval: 60s. The scheduler granularity caps how reactive
 *  the scheduler is to a cron's edge; one minute matches typical cron usage
 *  and is cheap. */
const DEFAULT_TICK_INTERVAL_MS = 60_000;

const scheduler = createIntervalScheduler({
  key: 'jobs.autonomousRoomsScheduler',
  run: runAutonomousRoomsScheduleTick,
  // Run immediately on startup so a freshly-booted server picks up any
  // overdue runs that fall inside their freshness window.
  startup: {},
});

export function scheduleAutonomousRooms(intervalMs: number = DEFAULT_TICK_INTERVAL_MS): void {
  scheduler.start(intervalMs);
}

export function stopAutonomousRoomsScheduler(): void {
  scheduler.stop();
}

/**
 * Enqueue one scheduler-tick job. Idempotent via the dedup check in
 * `enqueueAutonomousRoomScheduleTick`: a pending tick is reused rather than
 * stacked.
 */
async function runAutonomousRoomsScheduleTick(): Promise<void> {
  const repos = getRepositories();
  // The tick scans one user's autonomous rooms, and an instance has one user.
  // Its settings row is read through the one door, never the whole table: a
  // stale row for a retired user id is not a user to tick for.
  const settings = await repos.chatSettings.findForInstance();
  if (!settings) {
    moduleLogger.debug('No chat settings saved yet; skipping the autonomous-room schedule tick');
    return;
  }
  try {
    await enqueueAutonomousRoomScheduleTick(settings.userId);
  } catch (error) {
    moduleLogger.warn('Failed to enqueue autonomous-room schedule tick for user', {
      userId: settings.userId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
