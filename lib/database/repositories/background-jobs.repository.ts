/**
 * Background Jobs Repository
 *
 * Backend-agnostic repository for BackgroundJob entities.
 * Works with SQLite through the database abstraction layer.
 * Handles CRUD operations and queue-specific queries for BackgroundJob entities.
 * Provides atomic job claiming for concurrent-safe queue processing.
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { BackgroundJob, BackgroundJobType, BackgroundJobStatus } from '@/lib/schemas/types';
import { BackgroundJobSchema, BackgroundJobTypeEnum } from '@/lib/schemas/job.types';
import type { JoinedTurn, MemoryExtractionPayload } from '@/lib/schemas/job-payloads';
import { CLAIMABLE, FINISHED, QUEUED_OR_RUNNING, RUNNING, UNFINISHED, WAITING } from '@/lib/schemas/job-status-sets';
import { AbstractBaseRepository, CreateOptions } from './base.repository';
import { rawQuery } from '../manager';
import { unitOfWork } from '../unit-of-work';
import { QueryFilter, TypedQueryFilter } from '../interfaces';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import {
  ACTIVITY_KINDS,
  JOB_TYPE_ACTIVITY,
  emptyActivityCounts,
  type ActivityKind,
} from '@/lib/background-jobs/activity-kinds';
import { isOpenEndedTurnExtraction, laneForPriority, memoryExtractionPassOf } from '@/lib/background-jobs/job-lanes';
import { tableExists } from '../backends/sqlite/introspection';
import { backgroundJobs } from '../tables/jobs';

/**
 * Statistics about the job queue
 */
export interface QueueStats {
  pending: number;
  processing: number;
  completed: number;
  failed: number;
  dead: number;
  paused: number;
  /** Held for their chat's next turn: waiting, not working. */
  held: number;
}

/**
 * The rows {@link BackgroundJobsRepository.findWindow} returns when the
 * caller names no limit: a recent-activity window, not the whole set.
 */
const JOBS_WINDOW_DEFAULT_LIMIT = 100;

/**
 * Filter for a job the caller still owns: PROCESSING and, when the claimed
 * attempt is known, still on it. The compare-and-set behind `markCompleted`
 * and `markFailed`.
 */
function claimedFilter(id: string, attempts?: number): TypedQueryFilter<BackgroundJob> {
  return {
    id,
    status: 'PROCESSING',
    ...(attempts !== undefined ? { attempts } : {}),
  } as TypedQueryFilter<BackgroundJob>;
}

/** What a rebuild of a chat's memories reads again ({@link BackgroundJobsRepository.deleteChatExtractions}). */
export interface RebuiltTranscript {
  /** Every message the rebuild read, in the chat's order. */
  messageIds: readonly string[];
  /** Where its episode pass starts: after this message, or from the start of the chat. */
  episodesAfterMessageId: string | null;
}

/**
 * What the claimer is told about the queue's rules, which the job definitions
 * hold and this repository does not know (`claimRules`,
 * `lib/background-jobs/claim-rules.ts`). A part left out makes no difference
 * between rows.
 */
export interface ClaimFilter {
  /** The types to take. A row of a type this build does not know is looked at too, and given up. */
  types: readonly BackgroundJobType[];
  /** The serial keys of the jobs that run, or whose result is being applied. */
  busyKeys: ReadonlySet<string>;
  /** The key of the jobs that may not run beside this one; null when any may. */
  serialKeyOf(job: BackgroundJob): string | null;
  /** The fields of the job's payload that its type cannot be run with, by name and never by value; none when it can. */
  payloadFaults(job: BackgroundJob): readonly string[];
  /** How a newer waiting job takes the place of a failed one; null for a type whose jobs do not. */
  coverRuleOf(job: BackgroundJob): CoverRule | null;
  /** Called for each row that was given up. */
  onGivenUp(): void;
}

export interface CoverRule {
  /** Narrows the read to the rows with the same value in this payload field. */
  scope?: 'chatId' | 'entityId' | 'characterId';
  /** Whether a job of the type is the same work. */
  isSameWork(other: BackgroundJob): boolean;
  /** What a job of `older` is to run once a request with `newer` has joined it. */
  combine(newer: Record<string, unknown>, older: Record<string, unknown>): Record<string, unknown>;
}

/** A queued row as the claimer sees it: the job, or why this build cannot run it. The reason quotes no value but the type's. */
function readQueued(row: unknown, filter: Partial<ClaimFilter>): { job: BackgroundJob } | { unreadable: string } {
  const parsed = BackgroundJobSchema.safeParse(row);
  const type = (row as { type?: unknown }).type;
  if (!parsed.success && !BackgroundJobTypeEnum.safeParse(type).success) {
    return { unreadable: `This version of Quilltap does not know the job type "${String(type)}"` };
  }
  const faults = parsed.success ? filter.payloadFaults?.(parsed.data) ?? [] : parsed.error.issues.map(issue => issue.path.map(String).join('.'));
  if (parsed.success && faults.length === 0) return { job: parsed.data };
  return { unreadable: `This version of Quilltap cannot read the job's ${[...new Set(faults)].join(', ')}` };
}

/** The rows one look of the claimer reads. More are read only when all of these have to wait. */
const CLAIM_PAGE = 25;

/** The error of a failed job whose place a newer one took. */
const NEWER_REQUEST = 'A newer request took its place';

/** What the job queue remembers of one chat's danger classification. */
export interface DangerClassificationRecord {
  chatId: string;
  /** A classification waits, runs, or waits for its next attempt. */
  queued: boolean;
  /** Jobs that used all their attempts since the chat last got a verdict. */
  failures: number;
  /** When the last of those gave up; null when there is none. */
  lastFailedAt: string | null;
  /** When the chat got the verdict it has (`dangerClassifiedAt`); null when it has none. */
  lastVerdictAt: string | null;
  /** When a job last ended, however it ended; null when none has. */
  lastEndedAt: string | null;
}

/** A turn extraction's payload, as far as finding its turn needs it. */
type TurnJobPayload = Parameters<typeof isOpenEndedTurnExtraction>[0] & { joinedTurn?: JoinedTurn };

/** An extraction's payload of any pass, as far as telling what it reads needs it. */
type ExtractionJobPayload = TurnJobPayload & Pick<MemoryExtractionPayload, 'episodeRange'>;

/** The opener of the turn a job's lines are in now. */
export function currentTurnOpener(payload: TurnJobPayload): string | null {
  return (payload.joinedTurn ? payload.joinedTurn.turnOpenerMessageId : payload.turnOpenerMessageId) ?? null;
}

/**
 * Whether a rebuild that read `rebuilt` covers what an extraction job is for.
 *
 * A turn is covered when the line that names it was read: its opener, or the
 * line that closes a turn without one. The rebuild's own job reads the turn as
 * it stands when it runs. A turn begun since is not covered. A fold pass is,
 * since the rebuild reads the whole backlog again, but not the episodes of a
 * removed close's stretch when the rebuild starts reading after it. A scene
 * close's memories are the operator's, and no rebuild writes them.
 */
function isCoveredByRebuild(payload: ExtractionJobPayload, rebuilt: RebuiltTranscript, placeOf: ReadonlyMap<string, number>): boolean {
  switch (memoryExtractionPassOf(payload)) {
    case 'scene-close':
      return false;
    case 'other-fold':
      return true;
    case 'episode-fold': {
      if (!payload.episodeRange || rebuilt.episodesAfterMessageId === null) return true;
      const end = placeOf.get(payload.episodeRange.throughMessageId);
      const start = placeOf.get(rebuilt.episodesAfterMessageId);
      return end !== undefined && start !== undefined && end > start;
    }
    case 'turn': {
      const line = currentTurnOpener(payload) ?? payload.extractionAnchorMessageId;
      return line ? placeOf.has(line) : placeOf.size > 0;
    }
  }
}

/** Limits a query to the jobs whose payload names one chat; binds the chat id. A row with a broken payload is passed over. */
const JOBS_OF_CHAT = `CASE WHEN json_valid("payload") THEN json_extract("payload", '$.chatId') END = ?`;

/** {@link JOBS_OF_CHAT}, of the extraction jobs only. */
const EXTRACTION_JOBS_OF_CHAT = `"type" = 'MEMORY_EXTRACTION'
        AND ${JOBS_OF_CHAT}`;

/**
 * Delete the jobs of a chat that have not started: waiting, failed with a retry
 * to come, held or paused. Each would run for a chat that is gone, fail, and
 * show as a failure of something the person deleted. A running job is left to
 * end, and a finished one to its retention. Returns how many went.
 *
 * Synchronous on the raw connection, for the transaction that deletes the chat.
 */
export function deleteWaitingJobsOfChat(db: DatabaseType, chatId: string): number {
  if (!tableExists(db, 'background_jobs')) return 0;
  const notStarted = UNFINISHED.filter((status) => !RUNNING.includes(status));
  const deleted = db.prepare(
    `DELETE FROM "background_jobs" WHERE "status" IN (${notStarted.map(() => '?').join(', ')}) AND ${JOBS_OF_CHAT}`,
  ).run(...notStarted, chatId).changes;
  logger.debug('Deleted the waiting jobs of a deleted chat', { chatId, deleted });
  return deleted;
}

/**
 * Note on every extraction job of the turn `openerId` opened that the turn has
 * joined another one, so that a job which finds its opener gone knows where its
 * lines went (`handOnJoinedTurn`, the memory extraction handler). A job whose
 * turn had joined this one goes along.
 *
 * Finished jobs are noted too: a job putting itself off may be completed, and
 * its follow-up stored, just after this; the follow-up then finds the note on
 * the row it came from.
 *
 * Synchronous on the raw connection, for the transaction that deletes the opener.
 */
export function noteTurnJoined(db: DatabaseType, chatId: string, openerId: string, joinedTurn: JoinedTurn): void {
  const rows = db.prepare(`SELECT "id", "payload" FROM "background_jobs" WHERE ${EXTRACTION_JOBS_OF_CHAT}`)
    .all(chatId) as Array<{ id: string; payload: string }>;
  const write = db.prepare('UPDATE "background_jobs" SET "payload" = ? WHERE "id" = ?');
  const noted: string[] = [];
  for (const row of rows) {
    const payload = JSON.parse(row.payload) as TurnJobPayload;
    if (memoryExtractionPassOf(payload) !== 'turn' || currentTurnOpener(payload) !== openerId) continue;
    write.run(JSON.stringify({ ...payload, joinedTurn }), row.id);
    noted.push(row.id);
  }
  logger.debug('Noted on a turn\'s extraction jobs that it joined another turn', {
    chatId, turnOpenerMessageId: openerId, joinedTurnOpenerMessageId: joinedTurn.turnOpenerMessageId,
    lines: joinedTurn.lineIds.length, jobIds: noted,
  });
}

/**
 * Whether a live memory extraction job of the turn `turnOpenerMessageId` opened
 * (null: the greeting) has still to read it: waiting, running, paused (a
 * resumed job runs whatever its attempts), or failed with attempts left. A
 * backfill does not count, since it reads its turn whole whatever the chat's
 * `turn` cursor says. A greeting's live job is closed by an anchor, and counts
 * all the same. A job whose own turn has joined that one counts (#1130), unless
 * its turn was opened by `exceptOpenerId`.
 *
 * Synchronous on the raw connection, for a transaction that decides by it
 * (`moveCursorsOffDoomedMessages`, #1125).
 */
export function hasUnfinishedTurnExtraction(db: DatabaseType, chatId: string, turnOpenerMessageId: string | null, exceptOpenerId?: string): boolean {
  if (!tableExists(db, 'background_jobs')) return false;
  const rows = db.prepare(
    `SELECT "id", "payload" FROM "background_jobs"
      WHERE "status" IN (${UNFINISHED.map(() => '?').join(', ')})
        AND ("status" <> 'FAILED' OR "attempts" < "maxAttempts")
        AND ${EXTRACTION_JOBS_OF_CHAT}`,
  ).all(...UNFINISHED, chatId) as Array<{ id: string; payload: string }>;
  const unfinished = rows.filter(row => {
    const payload = JSON.parse(row.payload) as TurnJobPayload;
    return isOpenEndedTurnExtraction(payload.turnOpenerMessageId ? payload : { ...payload, extractionAnchorMessageId: null })
      && currentTurnOpener(payload) === turnOpenerMessageId
      && (exceptOpenerId === undefined || payload.turnOpenerMessageId !== exceptOpenerId);
  });
  logger.debug('Looked for an unfinished extraction of a turn', {
    chatId, turnOpenerMessageId, jobIds: unfinished.map(row => row.id),
  });
  return unfinished.length > 0;
}

/**
 * Background Jobs Repository
 * Implements CRUD operations and queue-specific methods for background jobs.
 */
export class BackgroundJobsRepository extends AbstractBaseRepository<BackgroundJob> {
  constructor() {
    super(backgroundJobs);
  }

  /**
   * Find the N most-recently-updated jobs of a given type across all users.
   * Used by the housekeeping scheduler to skip the startup tick when a
   * recent scheduled sweep already completed.
   */
  async findRecentByType(type: BackgroundJobType, limit: number): Promise<BackgroundJob[]> {
    return this.safeQuery(
      async () => {
        const results = await this.findByFilter(
          { type } as TypedQueryFilter<BackgroundJob>,
          {
            sort: { updatedAt: -1 },
            limit,
          },
        );
        return results;
      },
      'Error finding recent background jobs by type',
      { type, limit },
      []
    );
  }

  /**
   * Find the PENDING or PROCESSING jobs of a type, by status rather than by
   * recency, so a pending job in backoff is never crowded out of a window by
   * newer finished ones. Used to avoid stacking a second TF-IDF refit. The
   * active absorbers of the type, read leniently: `[]` when the read fails.
   */
  async findActiveByType(type: BackgroundJobType): Promise<BackgroundJob[]> {
    return this.safeQuery(
      () => this.findAbsorbers(type, ['PENDING', 'PROCESSING']),
      'Error finding active background jobs by type',
      { type },
      []
    );
  }

  /**
   * The jobs, optionally of one status, at most `options.limit` of them
   * (default {@link JOBS_WINDOW_DEFAULT_LIMIT}). Not named `findAll`, which
   * is every row: this is a capped window. Newest first by default, so
   * this is a recent-activity window, never the whole set: a count goes
   * through {@link countByTypes} or `getStats`, a type-scoped read through
   * {@link findAbsorbers}. `order: 'claim'` reads in the claimer's order
   * (lane, then oldest), so the window holds the jobs that run next.
   */
  async findWindow(
    status?: BackgroundJobStatus,
    options: { limit?: number; order?: 'newest' | 'claim' } = {},
  ): Promise<BackgroundJob[]> {
    const limit = options.limit ?? JOBS_WINDOW_DEFAULT_LIMIT;
    const order = options.order ?? 'newest';
    return this.safeQuery(
      async () => {
        const query: TypedQueryFilter<BackgroundJob> = {};
        if (status) {
          query.status = status;
        }

        const results = await this.findByFilter(query, {
          sort: order === 'claim' ? { priority: -1, createdAt: 1 } : { createdAt: -1 },
          limit,
        });
        logger.debug('Read a window of jobs', { status, limit, order, found: results.length });
        return results;
      },
      'Error finding a window of background jobs',
      { status },
      []
    );
  }

  /**
   * How many jobs of each type sit in `statuses`, optionally
   * narrowed to one payload field's value. One indexed COUNT per type and no
   * row cap, so a backlog of any size is counted whole. Every requested type
   * is present in the result (0 when none); all zeros when the read fails.
   */
  async countByTypes(
    types: readonly BackgroundJobType[],
    statuses: readonly BackgroundJobStatus[],
    scope: { payloadField?: 'entityType' | 'chatId'; payloadValue?: string } = {},
  ): Promise<Partial<Record<BackgroundJobType, number>>> {
    const zeros = (): Partial<Record<BackgroundJobType, number>> =>
      Object.fromEntries(types.map((type) => [type, 0]));
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const counts = zeros();
        for (const type of types) {
          const filter: QueryFilter = { type, status: { $in: [...statuses] } };
          if (scope.payloadField && scope.payloadValue !== undefined) {
            filter[`payload.${scope.payloadField}`] = scope.payloadValue;
          }
          counts[type] = await collection.countDocuments(filter as TypedQueryFilter<BackgroundJob>);
        }
        logger.debug('Counted jobs by type', { statuses, ...scope, counts });
        return counts;
      },
      'Error counting background jobs by type',
      { types, statuses },
      zeros()
    );
  }

  /**
   * How many FAILED jobs will be retried (attempts left). 0 when the read
   * fails.
   */
  async countRetryableFailed(): Promise<number> {
    return this.count({
      status: 'FAILED',
      $expr: { $lt: ['$attempts', '$maxAttempts'] },
    } as TypedQueryFilter<BackgroundJob>);
  }

  /**
   * Find pending jobs for a specific chat
   * Only returns PENDING and PROCESSING jobs - FAILED jobs don't block new job creation
   * since the user may have fixed the underlying issue (e.g., changed provider)
   */
  async findPendingForChat(chatId: string): Promise<BackgroundJob[]> {
    return this.safeQuery(
      async () => {
        const results = await this.findByFilter(
          {
            'payload.chatId': chatId,
            status: { $in: ['PENDING', 'PROCESSING'] },
          } as TypedQueryFilter<BackgroundJob>,
          {
            sort: { priority: -1, createdAt: 1 },
          }
        );
        return results;
      },
      'Error finding pending jobs for chat',
      { chatId },
      []
    );
  }

  /**
   * The ids of a chat's jobs of one type that a handler has now. A claimed job
   * stays PROCESSING until the transaction that applies its writes, so none
   * that is left out still has writes to land. One that waits is left out: it
   * has read nothing yet.
   *
   * No fallback: a failed read throws, because "none" lets the caller change
   * what the job is working from. A row with a broken payload is passed over;
   * the claimer gives such a job up and never runs it.
   */
  async findWorkingForChat(chatId: string, type: BackgroundJobType): Promise<string[]> {
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<Array<{ id: string }>>(
          `SELECT "id" FROM "background_jobs"
            WHERE "type" = ? AND "status" IN (${RUNNING.map(() => '?').join(', ')}) AND ${JOBS_OF_CHAT}`,
          [type, ...RUNNING, chatId],
        );
        logger.debug('Read the jobs of a chat that are at work', { chatId, type, found: rows.length });
        return rows.map(row => row.id);
      },
      'Error finding the jobs of a chat that are at work',
      { chatId, type }
    );
  }

  /**
   * The jobs of one type an enqueue may be absorbed by — PENDING only, or
   * PENDING and PROCESSING — for `enqueueDeduped`. Optionally narrowed to one
   * payload field's value (`payload.chatId`, `payload.entityId`,
   * `payload.characterId`) so a hot type is not read whole on every enqueue, or
   * to any of several values with `payloadValues`.
   *
   * No row cap: a window that crowded out the absorbing job would enqueue a
   * duplicate. No fallback either: a failed read throws (a strict read, not
   * the lenient `findByFilter`), and the caller decides what it means.
   */
  async findAbsorbers(
    type: BackgroundJobType,
    statuses: readonly BackgroundJobStatus[],
    scope: { payloadField?: 'chatId' | 'entityId' | 'characterId'; payloadValue?: string; payloadValues?: readonly string[] } = {},
  ): Promise<BackgroundJob[]> {
    return this.safeQuery(
      async () => {
        const filter: TypedQueryFilter<BackgroundJob> = { type, status: { $in: [...statuses] } };
        const query: QueryFilter = { ...filter };
        if (scope.payloadField && scope.payloadValue !== undefined) {
          query[`payload.${scope.payloadField}`] = scope.payloadValue;
        } else if (scope.payloadField && scope.payloadValues) {
          query[`payload.${scope.payloadField}`] = { $in: [...scope.payloadValues] };
        }
        const jobs = await this.findByFilterOrThrow(query as TypedQueryFilter<BackgroundJob>, { sort: { createdAt: 1 } });
        logger.debug('Read jobs that may absorb an enqueue', {
          type,
          statuses,
          payloadField: scope.payloadField,
          payloadValue: scope.payloadValue,
          payloadValues: scope.payloadValues?.length,
          found: jobs.length,
        });
        return jobs;
      },
      'Error finding jobs that may absorb an enqueue',
      { type, statuses }
    );
  }

  /**
   * How each chat's danger classification has gone, one row per chat that has a
   * job of that type: whether one is queued, and how many have used up their
   * attempts since the chat's last verdict. Only a verdict is a success: a job
   * also completes when there was nothing to read. A job given up for a newer
   * request, or cancelled, had attempts left and is no failure.
   *
   * A time in the future, from before the clock was set back, is left out. It
   * would hold a chat back until the clock is there again.
   *
   * One statement, whatever the number of chats. No fallback: a failed read
   * throws, because "no failures" would have every chat asked about again.
   */
  async findDangerClassificationRecords(): Promise<DangerClassificationRecord[]> {
    return this.safeQuery(
      async () => {
        const type: BackgroundJobType = 'CHAT_DANGER_CLASSIFICATION';
        const now = this.getCurrentTimestamp();
        const marks = (statuses: readonly BackgroundJobStatus[]) => statuses.map(() => '?').join(', ');
        const rows = await rawQuery<Array<Omit<DangerClassificationRecord, 'queued'> & { queued: number }>>(
          `WITH runs AS (
             SELECT CASE WHEN json_valid("payload") THEN json_extract("payload", '$.chatId') END AS chatId,
                    "status" IN (${marks(QUEUED_OR_RUNNING)}) AS queued,
                    "status" = 'DEAD' AND "attempts" >= "maxAttempts" AS usedUp,
                    CASE WHEN "completedAt" <= ? THEN "completedAt" END AS endedAt
               FROM "background_jobs"
              WHERE "type" = ? AND "status" IN (${marks([...QUEUED_OR_RUNNING, ...FINISHED])})
           ), judged AS (
             SELECT runs.chatId, queued, endedAt,
                    CASE WHEN "chats"."dangerClassifiedAt" <= ? THEN "chats"."dangerClassifiedAt" END AS verdictAt,
                    usedUp AND endedAt IS NOT NULL
                      AND ("chats"."dangerClassifiedAt" IS NULL OR "chats"."dangerClassifiedAt" > ? OR endedAt > "chats"."dangerClassifiedAt") AS failed
               FROM runs JOIN "chats" ON "chats"."id" = runs.chatId
           )
           SELECT chatId, MAX(queued) AS queued, SUM(failed) AS failures,
                  MAX(CASE WHEN failed THEN endedAt END) AS lastFailedAt,
                  MAX(verdictAt) AS lastVerdictAt, MAX(endedAt) AS lastEndedAt
             FROM judged GROUP BY chatId`,
          [...QUEUED_OR_RUNNING, now, type, ...QUEUED_OR_RUNNING, ...FINISHED, now, now],
        );
        logger.debug('Read how the danger classification of each chat has gone', {
          chats: rows.length,
          failing: rows.filter(row => row.failures > 0).length,
        });
        return rows.map(row => ({ ...row, queued: row.queued === 1 }));
      },
      'Error reading how danger classifications have gone',
    );
  }

  /**
   * Claim the next job that may run now. Only PENDING and FAILED jobs are
   * taken: a PAUSED or HELD job never is, however old its `scheduledAt`. They
   * are looked at by priority (highest first), then creation time (oldest
   * first), and the first that need not wait is taken:
   *
   * - A row this build cannot read, by its type, its columns or its payload, is
   *   given up with the reason and no attempt is spent on it. It would fail the
   *   same way every time, in front of the jobs behind it.
   * - A job whose serial key is busy is passed over. It stays as it is.
   * - A failed job with a newer waiting job of the same work is given up
   *   ({@link coverFailed}).
   *
   * Every change is a compare-and-set on what was read, so a job changed since
   * is left for the next look. The dispatcher calls this in its queue turn.
   */
  async claimNextJob(filter: Partial<ClaimFilter> = {}): Promise<BackgroundJob | null> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        // Left out by name, so that a type nobody knows is still met, and given up.
        const { types } = filter;
        const elsewhere = types ? BackgroundJobTypeEnum.options.filter(type => !types.includes(type)) : [];
        const due = {
          status: { $in: [...CLAIMABLE] },
          scheduledAt: { $lte: this.getCurrentTimestamp() },
          $expr: { $lt: ['$attempts', '$maxAttempts'] },
          ...(elsewhere.length > 0 ? { type: { $nin: elsewhere } } : {}),
        } as TypedQueryFilter<BackgroundJob>;

        // The rows left in the queue so far: they come first again on the next page.
        let left = 0;
        for (;;) {
          const rows = await collection.find(due, { sort: { priority: -1, createdAt: 1 }, limit: CLAIM_PAGE, skip: left });
          for (const row of rows) {
            const outcome = await this.tryToClaim(row, filter);
            if (outcome === 'left') left++;
            else if (outcome !== 'given-up') return outcome;
          }
          if (rows.length < CLAIM_PAGE) {
            if (left > 0) logger.debug('Nothing to claim: every due job has to wait', { waiting: left });
            return null;
          }
        }
      },
      'Error claiming next job',
      {},
      null
    );
  }

  /** One due row, as it is stored: the claimed job, or what became of the row. */
  private async tryToClaim(row: unknown, filter: Partial<ClaimFilter>): Promise<BackgroundJob | 'left' | 'given-up'> {
    const { id, type, status } = row as { id: string; type: string; status: BackgroundJobStatus };
    const read = readQueued(row, filter);
    if ('unreadable' in read) {
      logger.warn('A queued job cannot be read; giving it up', { jobId: id, type, reason: read.unreadable });
      return await this.giveUp(id, status, read.unreadable, filter) ? 'given-up' : 'left';
    }

    const { job } = read;
    const key = filter.serialKeyOf?.(job) ?? null;
    if (key !== null && filter.busyKeys?.has(key)) {
      logger.debug('Job passed over: another of its subject is running', { jobId: id, type, serialKey: key });
      return 'left';
    }
    const covered = await this.coverFailed(job, filter);
    if (covered !== 'claimable') return covered;

    const collection = await this.getCollection();
    const now = this.getCurrentTimestamp();
    const claimed = await collection.findOneAndUpdate(
      { id, status, attempts: job.attempts } as TypedQueryFilter<BackgroundJob>,
      { $set: { status: 'PROCESSING', startedAt: now, updatedAt: now }, $inc: { attempts: 1 } },
      { returnDocument: 'after' }
    );
    if (!claimed) {
      logger.debug('Job changed before it could be claimed', { jobId: id, type });
      return 'left';
    }
    const validated = this.validateStored(claimed);
    logger.info('Claimed job', {
      jobId: validated.id,
      type: validated.type,
      attempts: validated.attempts,
      priority: validated.priority,
      lane: laneForPriority(validated.priority),
    });
    return validated;
  }

  /**
   * Before `job` is claimed: give up the failed jobs of the same work that are
   * older than the newest waiting one. Tried again after that one had run, such
   * a job would put its older result back. The newest takes over what they were
   * asked for and it was not, as if it had joined them, and the higher
   * priority. That is written first, so nothing is given up before another job
   * has it.
   *
   * It is done here and not where a job fails, because a job also fails by the
   * start-up reset and the stuck sweep, and because the newer job may be
   * queued later.
   */
  private async coverFailed(job: BackgroundJob, filter: Partial<ClaimFilter>): Promise<'claimable' | 'left' | 'given-up'> {
    const rule = filter.coverRuleOf?.(job);
    if (!rule) return 'claimable';
    const collection = await this.getCollection();
    const query: QueryFilter = { type: job.type, status: { $in: [...WAITING] } };
    if (rule.scope) query[`payload.${rule.scope}`] = job.payload[rule.scope];
    const age = (j: BackgroundJob) => `${j.createdAt}|${j.id}`;
    const sameWork = (await collection.find(query as TypedQueryFilter<BackgroundJob>))
      .flatMap(row => {
        const read = readQueued(row, filter);
        return 'job' in read && rule.isSameWork(read.job) ? [read.job] : [];
      })
      .sort((a, b) => (age(a) < age(b) ? -1 : 1));
    const newest = sameWork.at(-1);
    const failed = sameWork.filter(other => other.status === 'FAILED' && other !== newest);
    if (!newest || failed.length === 0) return 'claimable';

    const payload = [...failed.slice(1), newest].reduce((older, next) => rule.combine(next.payload, older), failed[0].payload);
    const priority = Math.max(newest.priority, ...failed.map(other => other.priority));
    const taken = await collection.updateOne(
      { id: newest.id, status: newest.status, updatedAt: newest.updatedAt } as TypedQueryFilter<BackgroundJob>,
      { $set: { payload, priority, updatedAt: this.getCurrentTimestamp() } }
    );
    if (taken.modifiedCount === 0) {
      logger.debug('The newer job changed; the failed ones are kept for the next look', { jobId: newest.id, type: job.type });
      return 'left';
    }
    let givenUp = false;
    for (const other of failed) {
      const gone = await this.giveUp(other.id, 'FAILED', NEWER_REQUEST, filter);
      if (gone && other.id === job.id) givenUp = true;
    }
    logger.info('A newer job took the place of failed ones', { jobId: newest.id, type: job.type, failedJobIds: failed.map(other => other.id) });
    if (givenUp) return 'given-up';
    return failed.some(other => other.id === job.id) ? 'left' : 'claimable';
  }

  /** End a job that has not started, with the reason. False when it changed since it was read. */
  private async giveUp(id: string, status: BackgroundJobStatus, reason: string, filter: Partial<ClaimFilter>): Promise<boolean> {
    const collection = await this.getCollection();
    const now = this.getCurrentTimestamp();
    const result = await collection.updateOne(
      { id, status } as TypedQueryFilter<BackgroundJob>,
      { $set: { status: 'DEAD', lastError: reason, updatedAt: now, completedAt: now } }
    );
    if (result.modifiedCount === 0) return false;
    logger.debug('Gave up a queued job', { jobId: id, reason });
    filter.onGivenUp?.();
    return true;
  }

  /**
   * Queued rows (PENDING, FAILED, PAUSED, HELD) whose `priority` is none of the
   * given lane values, for the start-up re-ranking pass
   * (`normalizeJobPriorities`). Rows are returned unvalidated — id, type and
   * payload only — so a row whose type this build no longer knows is the
   * caller's to skip rather than a read failure.
   */
  async findQueuedOffLane(
    lanePriorities: readonly number[],
  ): Promise<Array<{ id: string; type: string; payload: Record<string, unknown> }>> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const rows = await collection.find({
          status: { $in: UNFINISHED.filter(status => !RUNNING.includes(status)) },
          priority: { $nin: [...lanePriorities] },
        } as TypedQueryFilter<BackgroundJob>);
        logger.debug('Read queued jobs whose priority is not a lane', { found: rows.length });
        return rows.map(row => {
          const raw = row as { id: string; type: string; payload?: unknown };
          const payload = raw.payload && typeof raw.payload === 'object' ? (raw.payload as Record<string, unknown>) : {};
          return { id: raw.id, type: raw.type, payload };
        });
      },
      'Error finding queued jobs whose priority is not a lane',
      {}
    );
  }

  /**
   * Set one priority on many jobs (the start-up re-ranking pass). Parent
   * only. Returns how many rows changed.
   */
  async setPriorityForIds(ids: readonly string[], priority: number): Promise<number> {
    if (ids.length === 0) return 0;
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();
        // One statement: the translator binds a long `$in` as a single parameter.
        const result = await collection.updateMany(
          { id: { $in: [...ids] } } as TypedQueryFilter<BackgroundJob>,
          { $set: { priority, updatedAt: now } }
        );
        const modified = result.modifiedCount;
        logger.debug('Set priority on queued jobs', { priority, requested: ids.length, modified });
        return modified;
      },
      'Error setting priority on queued jobs',
      { priority, count: ids.length }
    );
  }

  /**
   * Find the earliest `scheduledAt` among retry-eligible jobs
   * (PENDING or FAILED with attempts < maxAttempts). Used by the processor to
   * arm a wake-up timer when the queue has no currently-claimable jobs but has
   * retries scheduled for the future. Returns null if no such job exists.
   */
  async findNextScheduledAt(): Promise<string | null> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const results = await collection.find(
          {
            status: { $in: [...CLAIMABLE] },
            $expr: { $lt: ['$attempts', '$maxAttempts'] },
          } as TypedQueryFilter<BackgroundJob>,
          {
            sort: { scheduledAt: 1 },
            limit: 1,
          }
        );
        if (!results.length) return null;
        const scheduledAt = (results[0] as { scheduledAt?: string }).scheduledAt;
        return scheduledAt ?? null;
      },
      'Error finding next scheduled retry time',
      {},
      null
    );
  }

  /**
   * Create a new job. Adds the job's type to the log; the base `create`
   * already inserts inside `safeQuery` and logs "Entity created".
   */
  async create(
    data: Omit<BackgroundJob, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<BackgroundJob> {
    const job = await this._create(data, options);
    logger.debug('Background job created', { jobId: job.id, type: data.type });
    return job;
  }

  /**
   * Create multiple jobs in batch (for import)
   */
  async createBatch(
    jobs: Array<Omit<BackgroundJob, 'id' | 'createdAt' | 'updatedAt'>>
  ): Promise<string[]> {
    return this.safeWrite(
      async () => {
        if (jobs.length === 0) {
          return [];
        }

        const now = this.getCurrentTimestamp();
        const validatedJobs: BackgroundJob[] = [];
        const ids: string[] = [];

        for (const jobData of jobs) {
          const id = this.generateId();
          ids.push(id);

          const job: BackgroundJob = {
            ...jobData,
            id,
            createdAt: now,
            updatedAt: now,
          };

          validatedJobs.push(this.validate(job));
        }

        const collection = await this.getCollection();
        await collection.insertMany(validatedJobs);

        logger.info('Background jobs batch created', { count: validatedJobs.length });
        return ids;
      },
      'Error creating batch of background jobs',
      { count: jobs.length }
    );
  }

  /**
   * Log a completion or failure the compare-and-set ignored. A row that is
   * gone was removed on purpose while it ran — a full re-index deletes the
   * embedding jobs it supersedes, running ones included (#394) — so its late
   * outcome is the expected no-op and logs at debug (#459). A row that still
   * exists on another attempt or status is a genuinely stale claim: warn.
   */
  private async logIgnoredOutcome(
    id: string,
    attempts: number | undefined,
    outcome: 'completion' | 'failure' | 'return to the queue',
  ): Promise<void> {
    const collection = await this.getCollection();
    const current = await collection.findOne({ id } as TypedQueryFilter<BackgroundJob>);
    if (!current) {
      logger.debug(`Background job removed while it ran; ${outcome} ignored`, { jobId: id, attempts });
      return;
    }
    logger.warn(`Background job not PROCESSING on the claimed attempt; ${outcome} ignored`, {
      jobId: id,
      attempts,
      status: (current as { status?: unknown }).status,
      currentAttempts: (current as { attempts?: unknown }).attempts,
    });
  }

  /**
   * Whether a job still holds its row: PROCESSING, on the attempt it was
   * claimed with. A failed read throws; it is never "no".
   */
  async isClaimed(id: string, attempts: number): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        return (await collection.countDocuments(claimedFilter(id, attempts))) > 0;
      },
      'Error reading whether a job still holds its row',
      { jobId: id, attempts }
    );
  }

  /**
   * Mark a job as completed.
   *
   * Compare-and-set: the row must still be PROCESSING and, when `attempts` is
   * given (the value the dispatcher claimed), still on that attempt. A stale
   * attempt's completion — the row was swept and re-claimed meanwhile — finds
   * no match and changes nothing.
   *
   * An earlier attempt's `lastError` is cleared: the job succeeded, so it has
   * no current error (#994). The failure itself stays in the log.
   */
  async markCompleted(id: string, attempts?: number): Promise<BackgroundJob | null> {
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();

        const updated = await collection.findOneAndUpdate(
          claimedFilter(id, attempts),
          { $set: { status: 'COMPLETED', lastError: null, completedAt: now, updatedAt: now } },
          { returnDocument: 'after' }
        );

        if (!updated) {
          await this.logIgnoredOutcome(id, attempts, 'completion');
          return null;
        }

        const validated = this.validateStored(updated);
        // The transaction around it may yet be undone; the dispatcher logs the end.
        logger.debug('Background job marked as completed', { jobId: id, type: validated.type });
        return validated;
      },
      'Error marking job as completed',
      { jobId: id }
    );
  }

  /**
   * Mark a job as failed with retry scheduling.
   *
   * Compare-and-set like {@link markCompleted}: only a row still PROCESSING
   * on the claimed `attempts` (when given) is changed.
   */
  async markFailed(id: string, errorMessage: string, attempts?: number): Promise<BackgroundJob | null> {
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();

        // First get the current job to check attempts
        const currentRaw = await collection.findOne(claimedFilter(id, attempts));
        if (!currentRaw) {
          await this.logIgnoredOutcome(id, attempts, 'failure');
          return null;
        }
        const currentJob = this.validateStored(currentRaw);

        // Calculate next retry time with exponential backoff
        // 30s, 60s, 120s, 240s (capped at 5 minutes)
        const backoffSeconds = Math.min(30 * Math.pow(2, currentJob.attempts), 300);
        const scheduledAt = new Date(Date.now() + backoffSeconds * 1000).toISOString();

        // Determine if we should mark as DEAD or FAILED for retry
        const newStatus = currentJob.attempts >= currentJob.maxAttempts ? 'DEAD' : 'FAILED';

        const updated = await collection.findOneAndUpdate(
          claimedFilter(id, currentJob.attempts),
          {
            $set: {
              status: newStatus,
              lastError: errorMessage,
              scheduledAt,
              updatedAt: now,
              // A terminal status is stamped finished, which is what the
              // reaper keys on (#194). A retry is not finished.
              ...(newStatus === 'DEAD' ? { completedAt: now } : {}),
            },
          },
          { returnDocument: 'after' }
        );

        if (!updated) {
          return null;
        }

        const validated = this.validateStored(updated);

        if (newStatus === 'DEAD') {
          logger.warn('Background job marked as DEAD (max attempts reached)', {
            jobId: id,
            type: validated.type,
            attempts: validated.attempts,
            error: errorMessage,
          });
        } else {
          logger.info('Background job marked as FAILED (will retry)', {
            jobId: id,
            type: validated.type,
            attempts: validated.attempts,
            nextRetryAt: scheduledAt,
            error: errorMessage,
          });
        }

        return validated;
      },
      'Error marking job as failed',
      { jobId: id }
    );
  }

  /**
   * Put a claimed job back in the queue as if it had never been claimed:
   * PENDING, with the attempt its claim counted taken back, and no error,
   * backoff or failure recorded. Only for a job the processor took away from
   * a child for its own reasons (a development restart for a code change),
   * never for one that failed or was cut off by a stop, a crash or shutdown,
   * which go through {@link markFailed}.
   *
   * Compare-and-set like {@link markCompleted}: only a row still PROCESSING
   * on the claimed `attempts` is changed.
   */
  async returnToQueue(id: string, attempts: number): Promise<BackgroundJob | null> {
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();

        const updated = await collection.findOneAndUpdate(
          claimedFilter(id, attempts),
          { $set: { status: 'PENDING', attempts: Math.max(0, attempts - 1), updatedAt: now } },
          { returnDocument: 'after' }
        );

        if (!updated) {
          await this.logIgnoredOutcome(id, attempts, 'return to the queue');
          return null;
        }

        const validated = this.validateStored(updated);
        logger.info('Background job returned to the queue', {
          jobId: id,
          type: validated.type,
          attempts: validated.attempts,
        });
        return validated;
      },
      'Error returning job to the queue',
      { jobId: id }
    );
  }

  /**
   * Get queue statistics
   *
   * One indexed `COUNT(*)` per status. This used to read and Zod-validate
   * *every* row in the table — completed jobs inside the retention window
   * included — which made the toolbar's poll expensive enough that it had to
   * be rationed. It is now cheap enough to poll on a heartbeat.
   */
  async getStats(): Promise<QueueStats> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const statuses: { key: keyof QueueStats; status: BackgroundJobStatus }[] = [
          { key: 'pending', status: 'PENDING' },
          { key: 'processing', status: 'PROCESSING' },
          { key: 'completed', status: 'COMPLETED' },
          { key: 'failed', status: 'FAILED' },
          { key: 'dead', status: 'DEAD' },
          { key: 'paused', status: 'PAUSED' },
          { key: 'held', status: 'HELD' },
        ];

        const stats: QueueStats = {
          pending: 0,
          processing: 0,
          completed: 0,
          failed: 0,
          dead: 0,
          paused: 0,
          held: 0,
        };

        for (const { key, status } of statuses) {
          const filter: TypedQueryFilter<BackgroundJob> = { status } as TypedQueryFilter<BackgroundJob>;
          stats[key] = await collection.countDocuments(filter);
        }

        return stats;
      },
      'Error getting queue statistics',
      {},
      { pending: 0, processing: 0, completed: 0, failed: 0, dead: 0, paused: 0, held: 0 }
    );
  }

  /**
   * Get active (PENDING + PROCESSING) job counts grouped by *activity kind* —
   * the toolbar-chip grouping from `lib/background-jobs/activity-kinds`.
   *
   * This is the hot path: the toolbar polls it continuously. It runs one
   * indexed `COUNT(*)` per kind rather than hauling every active row (payload
   * JSON and all) out of SQLCipher the way {@link getActiveCountsByType} does,
   * which matters when a mount-point scan has fanned out thousands of
   * `EMBEDDING_GENERATE` jobs.
   *
   * A HELD job (waiting for its chat's next turn) is waiting, not working: the
   * status list leaves it out.
   */
  async getActiveCountsByKind(): Promise<Record<ActivityKind, number>> {
    return this.countByKind(
      { status: { $in: ['PENDING', 'PROCESSING'] } } as TypedQueryFilter<BackgroundJob>,
      'Error getting active counts by kind',
    );
  }

  /**
   * Get failed job counts grouped by activity kind: jobs whose last attempt
   * failed and which still have attempts left (status FAILED), as the Tasks
   * Queue lists them. A DEAD job (out of attempts) is not counted: it is kept
   * unlisted for the retention window, and nothing more will happen to it. A
   * HELD job is not counted either. Same shape and cost as
   * {@link getActiveCountsByKind}: one `COUNT(*)` per kind on the status index.
   */
  async getFailedCountsByKind(): Promise<Record<ActivityKind, number>> {
    const counts = await this.countByKind(
      {
        status: 'FAILED',
        $expr: { $lt: ['$attempts', '$maxAttempts'] },
      } as TypedQueryFilter<BackgroundJob>,
      'Error getting failed counts by kind',
    );
    if (ACTIVITY_KINDS.some((kind) => counts[kind] > 0)) {
      logger.debug('Counted failed jobs by kind', { counts });
    }
    return counts;
  }

  /** One `COUNT(*)` per activity kind over the rows `statusFilter` admits. */
  private async countByKind(
    statusFilter: TypedQueryFilter<BackgroundJob>,
    errorMessage: string,
  ): Promise<Record<ActivityKind, number>> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const counts = emptyActivityCounts();

        for (const kind of ACTIVITY_KINDS) {
          const types = (Object.keys(JOB_TYPE_ACTIVITY) as BackgroundJobType[]).filter(
            (type) => JOB_TYPE_ACTIVITY[type] === kind
          );
          if (types.length === 0) continue;

          const filter = { ...statusFilter, type: { $in: types } } as TypedQueryFilter<BackgroundJob>;
          counts[kind] = await collection.countDocuments(filter);
        }

        return counts;
      },
      errorMessage,
      {},
      emptyActivityCounts()
    );
  }

  /**
   * Get active (PENDING + PROCESSING) job counts grouped by job type
   */
  async getActiveCountsByType(): Promise<Record<string, number>> {
    return this.safeQuery(
      async () => {
        // A HELD job (waiting for its chat's next turn) is waiting, not
        // working: the status list leaves it out.
        const filter: TypedQueryFilter<BackgroundJob> = {
          status: { $in: ['PENDING', 'PROCESSING'] },
        } as TypedQueryFilter<BackgroundJob>;

        const jobs = await this.findByFilter(filter);
        const counts: Record<string, number> = {};

        for (const job of jobs) {
          counts[job.type] = (counts[job.type] || 0) + 1;
        }

        return counts;
      },
      'Error getting active counts by type',
      {},
      {}
    );
  }

  /**
   * Reap finished jobs on per-status retention windows, keyed off
   * `completedAt`. COMPLETED jobs are reaped after the shorter window; DEAD
   * (retry-exhausted) jobs after the longer one. PENDING, PROCESSING, FAILED,
   * PAUSED and HELD are deliberately left alone — FAILED in particular is the
   * transient between-retries state and must not be reaped on a timer.
   *
   * @returns counts of rows deleted in each bucket.
   */
  async cleanupOldJobsByStatus(
    completedOlderThan: Date,
    deadOlderThan: Date
  ): Promise<{ completed: number; dead: number }> {
    return this.safeQuery(
      async () => {
        const completed = await this.deleteMany({
          status: 'COMPLETED',
          completedAt: { $lt: completedOlderThan.toISOString() },
        });
        const dead = await this.deleteMany({
          status: 'DEAD',
          completedAt: { $lt: deadOlderThan.toISOString() },
        });

        logger.info('Reaped finished background jobs by status', {
          completed,
          dead,
          completedOlderThan: completedOlderThan.toISOString(),
          deadOlderThan: deadOlderThan.toISOString(),
        });
        return { completed, dead };
      },
      'Error reaping finished jobs by status',
      {},
      { completed: 0, dead: 0 }
    );
  }

  /**
   * Cancel a job that has not started: PENDING, FAILED, or HELD for its
   * chat's next turn. It becomes DEAD, stamped finished.
   */
  async cancel(id: string): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();
        const result = await collection.updateOne(
          { id, status: { $in: ['PENDING', 'FAILED', 'HELD'] } },
          {
            $set: {
              status: 'DEAD',
              lastError: 'Cancelled by user',
              updatedAt: now,
              completedAt: now,
            },
          }
        );

        if (result.modifiedCount === 0) {
          logger.warn('Background job not found or not cancellable', { jobId: id });
          return false;
        }

        logger.info('Background job cancelled', { jobId: id });
        return true;
      },
      'Error cancelling background job',
      { jobId: id },
      false
    );
  }

  /**
   * Replace the payload of a job that has not started, for an enqueue whose
   * newer request supersedes the waiting one (`MergeRule.combine`). A
   * compare-and-set on the status the caller read, so a job claimed, released
   * or cancelled since is left as it is. Returns whether the row changed; a
   * failed write throws, and in the job child the write is buffered and the
   * return is `undefined`.
   */
  async updateQueuedPayload(
    id: string,
    status: 'PENDING' | 'HELD',
    payload: Record<string, unknown>,
  ): Promise<boolean> {
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const result = await collection.updateOne(
          { id, status } as TypedQueryFilter<BackgroundJob>,
          { $set: { payload, updatedAt: this.getCurrentTimestamp() } }
        );
        const updated = result.modifiedCount > 0;
        logger.debug(updated ? 'Replaced a waiting job\'s payload' : 'Job not found or no longer waiting; payload kept', {
          jobId: id,
          status,
        });
        return updated;
      },
      'Error replacing a waiting background job\'s payload',
      { jobId: id, status }
    );
  }

  /**
   * Raise the priority of a job that has not started, for an enqueue it
   * absorbed whose lane ranks higher (#1010). A compare-and-set on the status
   * the caller read and on the stored priority, so a job claimed since is left
   * as it is and none is ever lowered. Returns whether the row changed; a
   * failed write throws, and in the job child the write is buffered and the
   * return is `undefined`.
   */
  async updateQueuedPriority(id: string, status: 'PENDING' | 'HELD', priority: number): Promise<boolean> {
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const result = await collection.updateOne(
          { id, status, priority: { $lt: priority } } as TypedQueryFilter<BackgroundJob>,
          { $set: { priority, updatedAt: this.getCurrentTimestamp() } }
        );
        const raised = result.modifiedCount > 0;
        logger.debug(raised ? 'Raised a waiting job\'s priority' : 'Job no longer waiting or already ranked as high; priority kept', {
          jobId: id,
          status,
          priority,
        });
        return raised;
      },
      'Error raising a waiting background job\'s priority',
      { jobId: id, status, priority }
    );
  }

  /** {@link updateQueuedPriority} for many jobs of one status, in one statement. Returns how many rows changed. */
  async updateQueuedPriorities(ids: readonly string[], status: 'PENDING' | 'HELD', priority: number): Promise<number> {
    if (ids.length === 0) return 0;
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const { modifiedCount } = await collection.updateMany(
          { id: { $in: [...ids] }, status, priority: { $lt: priority } } as TypedQueryFilter<BackgroundJob>,
          { $set: { priority, updatedAt: this.getCurrentTimestamp() } }
        );
        logger.debug('Raised the priority of waiting jobs', { asked: ids.length, raised: modifiedCount, status, priority });
        return modifiedCount;
      },
      'Error raising the priority of waiting background jobs',
      { jobs: ids.length, status, priority }
    );
  }

  /**
   * Make a job queued for later due now. A compare-and-set on PENDING, so a job
   * paused, cancelled or claimed meanwhile is left as it is. Returns whether
   * the row changed; a failed write throws. Server process only: the caller
   * needs the answer, and the child's repositories refuse the call.
   */
  async makeDueNow(id: string): Promise<boolean> {
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();
        const result = await collection.updateOne(
          { id, status: 'PENDING' } as TypedQueryFilter<BackgroundJob>,
          { $set: { scheduledAt: now, updatedAt: now } }
        );
        const due = result.modifiedCount > 0;
        logger.debug(due ? 'Made a waiting job due now' : 'Job not found or no longer waiting; its time kept', { jobId: id });
        return due;
      },
      'Error making a waiting background job due',
      { jobId: id }
    );
  }

  /**
   * Release a job held for its chat's next turn: HELD becomes PENDING,
   * scheduled now, so the claimer takes it. A compare-and-set on HELD, so a
   * job cancelled (or already released) since the caller read it is left as
   * it is. Returns whether the row changed; in the job child the write is
   * buffered and the return is `undefined`, so a caller reports from its
   * own read.
   */
  async markReleasedFromHold(id: string): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();
        const result = await collection.updateOne(
          { id, status: 'HELD' } as TypedQueryFilter<BackgroundJob>,
          { $set: { status: 'PENDING', scheduledAt: now, updatedAt: now } }
        );
        const released = result.modifiedCount > 0;
        logger.debug(released ? 'Released a held job' : 'Held job not found or no longer held', { jobId: id });
        return released;
      },
      'Error releasing a held background job',
      { jobId: id },
      false
    );
  }

  /**
   * Release every job of one type held with one payload field's value (the
   * embedding jobs held for one profile's API key, #648): HELD becomes
   * PENDING, scheduled now, in one statement. A compare-and-set on HELD like
   * {@link markReleasedFromHold}. Returns how many rows changed, 0 when the
   * write fails; in the job child the write is buffered and the return is
   * `undefined`, so release from the parent.
   */
  async markHeldReleasedForPayload(
    type: BackgroundJobType,
    payloadField: 'profileId',
    payloadValue: string,
  ): Promise<number> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();
        const filter: QueryFilter = { type, status: 'HELD', [`payload.${payloadField}`]: payloadValue };
        const result = await collection.updateMany(
          filter as TypedQueryFilter<BackgroundJob>,
          { $set: { status: 'PENDING', scheduledAt: now, updatedAt: now } }
        );
        logger.debug('Released held jobs by payload', {
          type,
          payloadField,
          payloadValue,
          released: result.modifiedCount,
        });
        return result.modifiedCount;
      },
      'Error releasing held background jobs by payload',
      { type, payloadField, payloadValue },
      0
    );
  }

  /**
   * Hard-delete every job whose type AND status matches the given filters.
   *
   * For work that starts over (Regenerate all memories, a full re-embedding):
   * the jobs of the last round are removed, not just marked DEAD, so the
   * fresh one starts from a clean slate. Such a caller passes `UNFINISHED`
   * (`lib/schemas/job-status-sets.ts`): a job left waiting for its retry, or
   * paused, would run after the fresh work and do its part again.
   *
   * Currently-executing JS handlers will continue running until their
   * LLM call returns. The writes such a job buffered are then dropped, since
   * its row is gone and it has no claim to complete, and what it asks of the
   * parent from then on is refused (`dispatchHostRpc`). What it had sent
   * before, such as a memory it formed, stays: the fresh sweep's
   * MEMORY_REGENERATE_CHAT jobs wipe it.
   *
   * `exceptPass` leaves the memory extraction jobs of one pass: a scene
   * close's (`'scene-close'`) is not part of a sweep, and nothing queues it
   * again. `olderThan` leaves the jobs created at that time or later: a job
   * that clears its own type passes its own `createdAt`, so that it leaves
   * itself and a newer request. `exceptProfileId` leaves the jobs of one
   * embedding profile, and `ofProfile` takes only its jobs for these entities.
   * A job's delete lands when the job commits, after everything it read: one
   * without a bound also takes what was queued meanwhile, for rows it never
   * saw. So a job goes through `lib/background-jobs/superseded-embeddings.ts`.
   */
  async deleteByTypesAndStatuses(
    types: readonly BackgroundJobType[],
    statuses: readonly BackgroundJobStatus[],
    options: { exceptPass?: string; olderThan?: string; exceptProfileId?: string; ofProfile?: { profileId: string; entityIds: readonly string[] } } = {},
  ): Promise<number> {
    if (types.length === 0 || statuses.length === 0) return 0;
    return this.safeQuery(
      async () => {
        const deletedCount = await this.deleteMany({
          type: { $in: [...types] },
          status: { $in: [...statuses] },
          // Most jobs name no pass, and SQL's `!=` is not true of a missing one.
          ...(options.exceptPass
            ? { $or: [{ 'payload.pass': { $exists: false } }, { 'payload.pass': { $ne: options.exceptPass } }] }
            : {}),
          ...(options.olderThan ? { createdAt: { $lt: options.olderThan } } : {}),
          ...(options.exceptProfileId ? { 'payload.profileId': { $ne: options.exceptProfileId } } : {}),
          ...(options.ofProfile
            ? { 'payload.profileId': options.ofProfile.profileId, 'payload.entityId': { $in: [...options.ofProfile.entityIds] } }
            : {}),
        } as TypedQueryFilter<BackgroundJob>);
        if (deletedCount > 0) {
          logger.info('Deleted background jobs by types/statuses', {
            context: 'BackgroundJobsRepository.deleteByTypesAndStatuses',
            types,
            statuses,
            deletedCount,
          });
        }
        return deletedCount;
      },
      'Error deleting background jobs by types/statuses',
      { types, statuses },
      0,
    );
  }

  /**
   * Hard-delete the unfinished memory extractions of a chat that a rebuild of
   * its memories covers ({@link isCoveredByRebuild}), running ones included: the
   * rebuild queues a job for each of their turns, and both would count the same
   * memories. `rebuilt` null is a chat that is gone, where every one goes but a
   * scene close's. Returns how many went. A failed write throws.
   *
   * Called from the job that rebuilds, so it lands in the transaction that
   * queues the new jobs. It goes by the lines the job read and not by dates: a
   * turn begun while the job ran is in none of its new jobs, and keeps its own.
   */
  async deleteChatExtractions(chatId: string, rebuilt: RebuiltTranscript | null): Promise<number> {
    return this.safeWrite(
      async () => {
        const placeOf = new Map((rebuilt?.messageIds ?? []).map((id, place) => [id, place]));
        return unitOfWork('main', 'Background jobs', ({ db }) => {
          const rows = db.prepare(
            `SELECT "id", "payload" FROM "background_jobs"
              WHERE "status" IN (${UNFINISHED.map(() => '?').join(', ')}) AND ${EXTRACTION_JOBS_OF_CHAT}`,
          ).all(...UNFINISHED, chatId) as Array<{ id: string; payload: string }>;
          const remove = db.prepare('DELETE FROM "background_jobs" WHERE "id" = ?');
          const jobIds: string[] = [];
          for (const row of rows) {
            const payload = JSON.parse(row.payload) as ExtractionJobPayload;
            if (rebuilt ? !isCoveredByRebuild(payload, rebuilt, placeOf) : memoryExtractionPassOf(payload) === 'scene-close') continue;
            remove.run(row.id);
            jobIds.push(row.id);
          }
          logger.debug('Deleted the extractions a rebuild of the chat replaces', {
            chatId, deleted: jobIds.length, kept: rows.length - jobIds.length,
          });
          return jobIds.length;
        });
      },
      'Error deleting the extractions a rebuild replaces',
      { chatId }
    );
  }

  /**
   * Hard-delete a chat's unfinished jobs of one type, a running one included,
   * for a decision that makes what they would say worthless. A running job goes
   * on to its end in the child, and then applies nothing, because its row is
   * gone: its completion is the first statement of the transaction its writes
   * land in. Returns how many went. A failed write throws, because "none" would
   * let the caller go on while they can still land.
   *
   * The caller holds the main connection's turn until its own writes are made:
   * a job whose transaction is open is completed already, and is not found here.
   */
  async deleteUnfinishedOfChat(chatId: string, type: BackgroundJobType): Promise<number> {
    return this.safeWrite(
      async () => {
        const ended = unitOfWork('main', 'End the unfinished jobs of a chat', ({ db }) => db.prepare(
          `DELETE FROM "background_jobs"
            WHERE "type" = ? AND "status" IN (${UNFINISHED.map(() => '?').join(', ')}) AND ${JOBS_OF_CHAT}
            RETURNING "id", "status"`,
        ).all(type, ...UNFINISHED, chatId) as Array<{ id: string; status: string }>);
        logger.debug('Deleted the unfinished jobs of one type of a chat', { chatId, type, ended });
        return ended.length;
      },
      'Error deleting the unfinished jobs of a chat',
      { chatId, type }
    );
  }

  /**
   * Pause a pending or failed job
   */
  async pause(id: string): Promise<BackgroundJob | null> {
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();

        const result = await collection.findOneAndUpdate(
          { id, status: { $in: [...WAITING] } } as TypedQueryFilter<BackgroundJob>,
          {
            $set: {
              status: 'PAUSED',
              updatedAt: now,
            },
          },
          { returnDocument: 'after' }
        );

        if (!result) {
          logger.warn('Background job not found or not pausable', { jobId: id });
          return null;
        }

        const validated = this.validateStored(result);
        logger.info('Background job paused', { jobId: id, type: validated.type });
        return validated;
      },
      'Error pausing background job',
      { jobId: id }
    );
  }

  /**
   * Resume a paused job
   */
  async resume(id: string): Promise<BackgroundJob | null> {
    return this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const now = this.getCurrentTimestamp();

        const result = await collection.findOneAndUpdate(
          { id, status: 'PAUSED' },
          {
            $set: {
              status: 'PENDING',
              scheduledAt: now,
              updatedAt: now,
            },
          },
          { returnDocument: 'after' }
        );

        if (!result) {
          logger.warn('Background job not found or not resumable', { jobId: id });
          return null;
        }

        const validated = this.validateStored(result);
        logger.info('Background job resumed', { jobId: id, type: validated.type });
        return validated;
      },
      'Error resuming background job',
      { jobId: id }
    );
  }

  /**
   * Hand back every job in PROCESSING at start-up. None can be running when the
   * server has just started, so each was cut off with a process that ended
   * without its shutdown (a crash, a kill, a power cut).
   *
   * Each goes through {@link markFailed} on the attempt it was claimed with, as
   * a job cut off by a shutdown or by a crashed child does: back in the queue
   * after the usual delay, or DEAD when that was its last attempt. The claim
   * has already counted the attempt, so a job that itself brings the server
   * down runs out of them and cannot do it for ever.
   *
   * Returns how many were handed back or given up.
   */
  async resetAllProcessingJobs(): Promise<number> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const orphans = await collection.find({ status: 'PROCESSING' } as TypedQueryFilter<BackgroundJob>);

        let requeued = 0;
        let dead = 0;
        for (const { id, attempts } of orphans) {
          try {
            const job = await this.markFailed(id, 'Quilltap stopped before the job finished', attempts);
            if (job?.status === 'DEAD') dead++;
            else if (job) requeued++;
          } catch (error) {
            // One row that cannot be read must not keep the rest from the
            // queue; the stuck-job sweep takes it.
            logger.warn('Could not hand back a job a previous run left unfinished', {
              context: 'BackgroundJobsRepository.resetAllProcessingJobs',
              jobId: id,
              error: getErrorMessage(error),
            });
          }
        }

        if (orphans.length > 0) {
          logger.info('Handed back jobs a previous run left unfinished', {
            context: 'BackgroundJobsRepository.resetAllProcessingJobs',
            requeued,
            dead,
          });
        } else {
          logger.debug('No jobs left unfinished by a previous run', {
            context: 'BackgroundJobsRepository.resetAllProcessingJobs',
          });
        }
        return requeued + dead;
      },
      'Error resetting all processing jobs',
      {},
      0
    );
  }

  /**
   * Recover jobs stuck in PROCESSING longer than the timeout. One with
   * attempts left goes back to FAILED for a retry; one at its last attempt
   * goes to DEAD (stamped finished, so the reaper takes it) — FAILED at max
   * attempts is never claimed again and never reaped.
   *
   * `excludeIds` are the jobs the dispatcher still has in flight: a job whose
   * handler is alive is slow, not stuck, and must not be re-dispatched.
   */
  async resetStuckJobs(timeoutMinutes: number = 10, excludeIds: readonly string[] = []): Promise<number> {
    return this.safeQuery(
      async () => {
        const collection = await this.getCollection();
        const cutoff = new Date(Date.now() - timeoutMinutes * 60 * 1000).toISOString();
        const now = this.getCurrentTimestamp();
        const lastError = `Timed out after ${timeoutMinutes} minutes`;
        const notInFlight = excludeIds.length > 0 ? { id: { $nin: [...excludeIds] } } : {};

        const dead = await collection.updateMany(
          {
            status: 'PROCESSING',
            startedAt: { $lt: cutoff },
            ...notInFlight,
            $expr: { $gte: ['$attempts', '$maxAttempts'] },
          } as TypedQueryFilter<BackgroundJob>,
          { $set: { status: 'DEAD', lastError, updatedAt: now, completedAt: now } }
        );
        const retry = await collection.updateMany(
          {
            status: 'PROCESSING',
            startedAt: { $lt: cutoff },
            ...notInFlight,
            $expr: { $lt: ['$attempts', '$maxAttempts'] },
          } as TypedQueryFilter<BackgroundJob>,
          { $set: { status: 'FAILED', lastError, updatedAt: now } }
        );

        const count = dead.modifiedCount + retry.modifiedCount;
        if (count > 0) {
          logger.warn('Reset stuck processing jobs', {
            failedForRetry: retry.modifiedCount,
            dead: dead.modifiedCount,
            skippedInFlight: excludeIds.length,
          });
        }
        return count;
      },
      'Error resetting stuck jobs',
      {},
      0
    );
  }
}
