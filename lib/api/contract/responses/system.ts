/**
 * What the system routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call, where the body is
 * `lib/schemas/` types plus fields the handler builds. Each handler builds its
 * body as the type named here, and each client reads it as that type.
 *
 * Left untyped by the owner's ruling (2026-12-11):
 * `GET /api/v1/system/plugins?action=upgrades`, whose `check` is the start-up
 * plugin update check as the start-up state holds it (a type owned above the
 * data layer). `POST /api/v1/system/tools?action=export` is called by the CLI
 * but serves bytes.
 *
 * Data layer: types only, over the entities in `lib/schemas/`.
 */

import type { ChatMetadata, ChatParticipantBase } from '@/lib/schemas/types';
import type { BackgroundJob } from '@/lib/schemas/job.types';

/**
 * `GET /api/v1/system/status`: which Quilltap this is, whether it is ready or
 * locked, and the instance-lock record it holds. Exactly these six keys;
 * nothing else goes in it (no path, host name or port).
 */
export interface SystemStatusResponse {
  service: 'quilltap';
  version: string;
  uptimeSeconds: number;
  /** Start-up has finished. */
  ready: boolean;
  /** The database key waits for its passphrase. */
  locked: boolean;
  /** The lock this process holds (its `pid` and `startedAt` as the lock file records them), or null when it holds none yet. */
  lock: { pid: number; startedAt: string } | null;
}

/** `GET /api/v1/system/unlock`: the database key's state and the auto-lock setting. */
export interface UnlockStateResponse {
  /**
   * `resolved`: the key is in hand; `needs-setup`: first run; `needs-passphrase`:
   * locked, waiting for the passphrase; `needs-vault-storage`: the key comes
   * from the environment and has no key file yet.
   */
  state: 'resolved' | 'needs-setup' | 'needs-passphrase' | 'needs-vault-storage';
  hasUserPassphrase: boolean;
  /** Idle minutes before the app locks itself; null when auto-lock is off or the key is not resolved. */
  autoLockMinutes: number | null;
}

/** `POST /api/v1/system/backup?action=snapshot`: what was copied, and what could not be. */
export interface DatabaseSnapshotResponse {
  /** The new folder's name in `data/backups`, never a path. */
  folder: string;
  copies: Array<
    | { database: 'main' | 'llm-logs' | 'mount-index'; file: string; sizeBytes: number; durationMs: number }
    | { database: 'main' | 'llm-logs' | 'mount-index'; error: string }
  >;
}

/** `GET /api/v1/system/jobs/[id]`: one background job. */
export interface BackgroundJobResponse {
  job: BackgroundJob;
}

/** One row of `GET /api/v1/system/autonomous-rooms`: the room's run, schedule and budgets. */
export interface AutonomousRoomRow {
  id: string;
  title: string;
  projectId: string | null;
  /** The project's name, when the room is in a project that still exists. */
  projectName: string | null;
  participants: Array<{
    id: string;
    type: ChatParticipantBase['type'];
    characterId: string | null;
    status: ChatParticipantBase['status'];
  }>;
  runState: NonNullable<ChatMetadata['runState']> | null;
  runStateMessage: string | null;
  currentRunId: string | null;
  runStartedAt: string | null;
  runEndedAt: string | null;
  /** When the pause under way began; cleared by a resume or a new run. */
  runPausedAt: string | null;
  /** Earlier pauses of this run, all told; the one under way is not in it. */
  runPausedAccumMs: number;
  runTurnsConsumed: number;
  runTokensConsumed: number;
  runSpendUSD: number;
  scheduleCron: string | null;
  scheduleNextRunAt: string | null;
  scheduleLastRunAt: string | null;
  scheduleFreshnessWindowMs: number | null;
  budgetMaxTurns: number | null;
  budgetMaxTokens: number | null;
  budgetMaxWallClockMs: number | null;
  budgetEstimatedSpendCapUSD: number | null;
  /** 1 when the room's characters may use destructive tools, else 0. */
  runDestructiveToolsAllowed: number;
  runVisibility: NonNullable<ChatMetadata['runVisibility']> | null;
  createdAt: string;
  updatedAt: string;
}

/** `GET /api/v1/system/autonomous-rooms`: running rooms first, then idle, paused, out of budget, stopped and failed; newest change first within each. */
export interface AutonomousRoomListResponse {
  rooms: AutonomousRoomRow[];
}
