/**
 * LLM Logs Repository
 *
 * Backend-agnostic repository for LLMLog entities.
 * Lives in the dedicated LLM logs database (quilltap-llm-logs.db) via
 * `AbstractDedicatedDbRepository`, isolating high-churn debug data from
 * the main database.
 *
 * When the logs DB is in degraded mode (corruption, permissions, etc.),
 * getCollection() throws and all safeQuery fallbacks kick in — returning
 * empty arrays, 0 counts, etc. The rest of the app continues normally.
 * The three sums an autonomous room's limits are checked against throw
 * instead: a count that could not be read is not a count of zero.
 */

import { logger } from '@/lib/logger';
import { LLMLog, LLMLogType } from '@/lib/schemas/types';
import { AbstractDedicatedDbRepository, type RawDbFailureMode } from './dedicated-db.repository';
import { TypedQueryFilter, QueryOptions } from '../interfaces';
import { requireLLMLogsDb } from '../backends/sqlite/llm-logs-guard';
import { sqlInList } from '../backends/sqlite/in-list';
import { llmLogs } from '../tables/llm-logs';

/**
 * The usage/latency/failure projection shared by every per-group roll-up:
 * token sums out of the `usage` JSON, the measured-latency average with its
 * denominator, and the failure count. Column aliases are the row-type field
 * names ({@link LLMLogTypeStatsRow} / {@link LLMLogProfileStatsRow}).
 */
const USAGE_AGGREGATE_COLUMNS = `
         COALESCE(SUM(json_extract("usage", '$.promptTokens')), 0)     AS promptTokens,
         COALESCE(SUM(json_extract("usage", '$.completionTokens')), 0) AS completionTokens,
         COALESCE(SUM(json_extract("usage", '$.totalTokens')), 0)      AS totalTokens,
         SUM(CASE WHEN "durationMs" IS NOT NULL AND "durationMs" > 0 THEN 1 ELSE 0 END) AS measuredRequests,
         AVG(CASE WHEN "durationMs" IS NOT NULL AND "durationMs" > 0 THEN "durationMs" END) AS avgDurationMs,
         SUM(CASE WHEN json_extract(qt_text("response"), '$.error') IS NOT NULL THEN 1 ELSE 0 END) AS failures`;

/** How many of a route's newest rows are decoded when looking for native-tool requests. */
const NATIVE_TOOL_SCAN_ROWS = 300;

/** The attribution keys a per-profile roll-up can group by. */
type ProfileGroupBy = 'connectionProfileId' | 'imageProfileId' | 'providerModel';

/**
 * The SQL for a profile attribution key: the expression that names the group,
 * and the WHERE fragment that drops rows without one. `'providerModel'` is
 * the approximate pre-4.9 fallback — a synthesised `provider/model` string
 * that every row has, so it needs no such filter.
 */
function profileKey(groupBy: ProfileGroupBy): { keyExpr: string; notNullClause: string } {
  return groupBy === 'providerModel'
    ? { keyExpr: `"provider" || '/' || "modelName"`, notNullClause: '' }
    : { keyExpr: `"${groupBy}"`, notNullClause: `AND "${groupBy}" IS NOT NULL` };
}

/** The WHERE fragment, with its parameters, that keeps one log type or several. */
function typeFilter(type?: LLMLogType | readonly LLMLogType[]): { clause: string; params: unknown[] } {
  const types: readonly LLMLogType[] = type === undefined ? [] : typeof type === 'string' ? [type] : type;
  if (types.length === 0) return { clause: '', params: [] };
  const list = sqlInList(types);
  return { clause: `AND "type" IN ${list.sql}`, params: [...list.params] };
}

/**
 * The listings that page in SQL; `countByScope` totals the same rows.
 * `chat` is the logs written with that `chatId`; `character` those written
 * with that `characterId`.
 */
export type LLMLogListScope =
  | { kind: 'recent' }
  | { kind: 'standalone' }
  | { kind: 'type'; type: LLMLogType }
  | { kind: 'chat'; chatId: string }
  | { kind: 'character'; characterId: string };

/** Token counts added up over a set of logs. */
interface TokenTotals {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/**
 * LLM Logs Repository
 * Implements CRUD operations and advanced queries for LLM logs.
 * Extends AbstractDedicatedDbRepository (over AbstractBaseRepository, not the
 * user-owned base).
 */
export class LLMLogsRepository extends AbstractDedicatedDbRepository<LLMLog> {
  constructor() {
    super(llmLogs, { acquireDb: requireLLMLogsDb });
  }

  /**
   * Find logs by message ID (for viewing logs per chat message)
   * @param messageId The message ID
   * @returns Promise<LLMLog[]> Array of logs associated with the message
   */
  async findByMessageId(messageId: string): Promise<LLMLog[]> {
    return this.safeQuery(
      async () => {
        const options: QueryOptions = {
          sort: { createdAt: -1 },
        };

        const logs = await this.findByFilter({ messageId }, options);
        return logs;
      },
      'Error finding LLM logs by message ID',
      { messageId },
      []
    );
  }

  /**
   * Find all logs associated with a chat - both direct chatId matches and
   * logs linked via messageIds belonging to the chat.
   * Used by the LLM Inspector panel to show all activity for a chat.
   * @param chatId The chat ID
   * @param messageIds Array of message IDs belonging to the chat
   * @param limit Maximum results (default 500)
   * @returns Promise<LLMLog[]> Combined logs sorted by createdAt DESC
   */
  async findAllForChat(chatId: string, messageIds: string[], limit: number = 500): Promise<LLMLog[]> {
    return this.safeQuery(
      async () => {
        const filter: TypedQueryFilter<LLMLog> = {
          $or: [
            { chatId },
            ...(messageIds.length > 0 ? [{ messageId: { $in: messageIds } }] : []),
          ],
        };

        const options: QueryOptions = {
          sort: { createdAt: -1 },
          limit,
        };

        const logs = await this.findByFilter(filter, options);
        return logs;
      },
      'Error finding all LLM logs for chat',
      { chatId, messageIdCount: messageIds.length },
      []
    );
  }

  /**
   * The filter behind each paged listing. One builder, so a page and its
   * total can never disagree about which rows they count (#167).
   */
  private scopeFilter(scope: LLMLogListScope): TypedQueryFilter<LLMLog> {
    switch (scope.kind) {
      case 'standalone':
        return {
          messageId: { $eq: null },
          chatId: { $eq: null },
          characterId: { $eq: null },
        };
      case 'type':
        return { type: scope.type };
      case 'chat':
        return { chatId: scope.chatId };
      case 'character':
        return { characterId: scope.characterId };
      case 'recent':
        return {};
    }
  }

  /** One page of a listing, newest first, paged in SQL. */
  async findPage(
    scope: LLMLogListScope,
    limit: number,
    offset: number = 0,
    errorMessage: string = 'Error finding a page of LLM logs'
  ): Promise<LLMLog[]> {
    return this.safeQuery(
      async () => {
        const options: QueryOptions = {
          sort: { createdAt: -1 },
          limit,
          ...(offset > 0 ? { skip: offset } : {}),
        };
        const logs = await this.findByFilter(this.scopeFilter(scope), options);
        logger.debug('LLM log page read', { scope: scope.kind, limit, offset, rows: logs.length });
        return logs;
      },
      errorMessage,
      { scope: scope.kind, limit, offset },
      []
    );
  }

  /**
   * Find standalone logs (no messageId, chatId, or characterId - for standalone image gen)
   * @param limit Maximum number of logs to return (default: 50)
   * @param offset Rows to skip, newest first (default: 0)
   */
  async findStandalone(limit: number = 50, offset: number = 0): Promise<LLMLog[]> {
    return this.findPage({ kind: 'standalone' }, limit, offset, 'Error finding standalone LLM logs');
  }

  /**
   * Find logs by type
   * @param type The log type
   * @param limit Maximum number of logs to return (default: 50)
   * @param offset Rows to skip, newest first (default: 0)
   */
  async findByType(type: LLMLogType, limit: number = 50, offset: number = 0): Promise<LLMLog[]> {
    return this.findPage({ kind: 'type', type }, limit, offset, 'Error finding LLM logs by type');
  }

  /**
   * Find recent logs, newest first
   * @param limit Maximum number of logs to return (default: 20)
   * @param offset Rows to skip, newest first (default: 0)
   */
  async findRecent(limit: number = 20, offset: number = 0): Promise<LLMLog[]> {
    return this.findPage({ kind: 'recent' }, limit, offset, 'Error finding recent LLM logs');
  }

  /**
   * Every log, newest first, in batches of `batchSize` stored rows, for a
   * reader that must not miss one (a backup).
   *
   * - The end is decided from the stored rows and not from the valid ones: a log
   *   that no longer validates is left out and counted in `skipped`.
   * - A batch that cannot be read throws; it is never taken for the end.
   * - Paged on `(createdAt, id)` and not by offset, so a log written or cleaned
   *   up meanwhile makes no other log come twice or not at all.
   */
  async *readEveryInBatches(batchSize: number): AsyncGenerator<LLMLogBatch, void, unknown> {
    if (batchSize <= 0) {
      throw new Error('batchSize must be positive');
    }
    let last: Pick<LLMLog, 'createdAt' | 'id'> | null = null;
    while (true) {
      const after: Pick<LLMLog, 'createdAt' | 'id'> | null = last;
      // `$lte` says nothing the `$or` does not; it lets SQLite start at the
      // cursor in the index on `createdAt`.
      const filter: TypedQueryFilter<LLMLog> = after === null ? {} : {
        createdAt: { $lte: after.createdAt },
        $or: [{ createdAt: { $lt: after.createdAt } }, { id: { $lt: after.id } }],
      };
      const stored: LLMLog[] = await this.safeQuery(
        async () => {
          const collection = await this.getCollection();
          return collection.find(filter, { limit: batchSize, sort: { createdAt: -1, id: -1 } });
        },
        'Error reading a batch of LLM logs',
        { batchSize, after: after?.id ?? null },
      );
      if (stored.length === 0) return;
      last = stored[stored.length - 1];

      const rows: LLMLog[] = [];
      const skippedIds: string[] = [];
      for (const row of stored) {
        const validation = this.validateSafe(row);
        if (validation.success && validation.data) rows.push(validation.data);
        else skippedIds.push(row.id);
      }
      if (skippedIds.length > 0) {
        logger.warn('LLM logs that do not validate were left out', { skipped: skippedIds.length, ids: skippedIds.slice(0, 20) });
      }
      logger.debug('Read a batch of LLM logs', { stored: stored.length, valid: rows.length });
      yield { rows, skipped: skippedIds.length };
      if (stored.length < batchSize) return;
    }
  }

  /** How many rows the matching paged listing holds in all. */
  async countByScope(scope: LLMLogListScope): Promise<number> {
    return this.count(this.scopeFilter(scope));
  }

  /**
   * Cleanup old logs based on retention days
   * @param retentionDays Number of days to retain logs (delete older than this)
   * @returns Promise<number> Number of logs deleted
   */
  async cleanupOldLogs(retentionDays: number): Promise<number> {
    return this.safeWrite(
      async () => {
        if (retentionDays < 0) {
          logger.warn('Invalid retention days', { retentionDays });
          return 0;
        }

        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - retentionDays);

        const filter: TypedQueryFilter<LLMLog> = {
          createdAt: { $lt: cutoffDate.toISOString() },
        };

        const count = await this.deleteMany(filter);

        logger.info('Cleaned up old LLM logs', {
          retentionDays,
          deletedCount: count,
          cutoffDate: cutoffDate.toISOString(),
        });
        return count;
      },
      'Error cleaning up old LLM logs',
      { retentionDays }
    );
  }

  /**
   * Get total token usage
   * Aggregates usage data across all logs.
   * @returns Promise<{ promptTokens: number; completionTokens: number; totalTokens: number }> Total token usage
   */
  async getTotalTokenUsage(): Promise<TokenTotals> {
    return this.sumTokenUsage('1', [], 'llm-logs.getTotalTokenUsage');
  }

  /**
   * Get total token usage across every autonomous-room run since a given
   * timestamp: the rows tagged with an `autonomousRunId`. Ordinary chats,
   * the Console, memory extraction and other untagged calls are not counted.
   *
   * Used by the autonomous-room daily token budget check (4.6 Private
   * Character Rooms) — the rollover boundary is instance-local midnight, so
   * the caller computes the ISO timestamp for that boundary and passes it
   * here. Returns zeroed totals when no logs match, and throws when the logs
   * cannot be read.
   */
  async getAutonomousTokenUsageSince(sinceTimestamp: string): Promise<TokenTotals> {
    return this.sumTokenUsage(
      '"autonomousRunId" IS NOT NULL AND "createdAt" >= ?',
      [sinceTimestamp],
      'llm-logs.getAutonomousTokenUsageSince',
      { onFailure: 'rethrow' },
    );
  }

  /**
   * Get total token usage for a single autonomous-room run, summed across
   * every llm_logs row tagged with this `autonomousRunId` — the run's
   * conversational turns plus their agent-mode tool sub-calls.
   *
   * Summing by run id, rather than over a timestamp window, isolates exactly this
   * run's spend regardless of any overlapping chat activity. The job child
   * sends each log row to the parent as it is made and does not wait for it to
   * be written, so a read just after a call may still miss that call's row —
   * acceptable for a budget gate that only needs to trip within a turn of
   * crossing the cap.
   *
   * Cache-read (prompt-cache hit) tokens are excluded from `usage.totalTokens`
   * by the provider plugins at the source, so by default this sum counts only
   * the billable cache-miss input + output tokens. Pass
   * `{ includeCacheHits: true }` to add those stripped cache reads back from
   * each row's `cacheUsage.cacheReadInputTokens` — the "count every token"
   * budget mode (per-room `budgetExcludeCacheHits = 0`).
   *
   * Throws when the logs cannot be read.
   */
  async getTotalTokenUsageForRun(
    autonomousRunId: string,
    options: { includeCacheHits?: boolean } = {},
  ): Promise<TokenTotals> {
    return this.sumTokenUsage('"autonomousRunId" = ?', [autonomousRunId], 'llm-logs.getTotalTokenUsageForRun', {
      ...options,
      onFailure: 'rethrow',
    });
  }

  /**
   * Put the rows one room logged under a run id under another, because its run
   * goes on under that id: both sums above find them there. Only that room's
   * rows, and those that name no chat: the rows of a copy restored beside it,
   * which holds the same run id, stay where they are. Both sums go by run id
   * alone, so `toRunId` must belong to this room only. Moving twice moves nothing
   * more. Returns how many rows moved. Throws when the logs cannot be written.
   *
   * For the parent process: the number is an answer the job child cannot give.
   */
  async updateRunIdForChat(chatId: string, fromRunId: string, toRunId: string): Promise<number> {
    const moved = await this.withRawDb(
      0,
      (db) => db
        .prepare(`UPDATE "llm_logs" SET "autonomousRunId" = ? WHERE "autonomousRunId" = ? AND ("chatId" = ? OR "chatId" IS NULL)`)
        .run(toRunId, fromRunId, chatId).changes,
      'Error moving a run\'s LLM logs to another run id',
      { chatId, fromRunId, toRunId },
      'write',
    );
    logger.debug('[LLMLogs] Moved a run\'s logs to another run id', { chatId, fromRunId, toRunId, moved });
    return moved;
  }

  /**
   * Sum the recorded usage of the rows `where` admits, in SQLite. Only the
   * plain JSON columns `usage` and `cacheUsage` are read: the compressed
   * `request` and `response` hold the whole prompt and reply of every call, and
   * loading those to add three numbers could run the process out of memory.
   */
  private async sumTokenUsage(
    where: string,
    params: unknown[],
    context: string,
    options: { includeCacheHits?: boolean; onFailure?: RawDbFailureMode } = {},
  ): Promise<TokenTotals> {
    const cacheReads = options.includeCacheHits
      ? ` + COALESCE(json_extract("cacheUsage", '$.cacheReadInputTokens'), 0)`
      : '';
    const sum = (field: string, plus = '') =>
      `COALESCE(SUM(COALESCE(json_extract("usage", '$.${field}'), 0)${plus}), 0) AS "${field}"`;
    const [row] = await this.aggregate<TokenTotals>(
      `SELECT ${sum('promptTokens', cacheReads)}, ${sum('completionTokens')}, ${sum('totalTokens', cacheReads)}
       FROM "llm_logs"
       WHERE "usage" IS NOT NULL AND ${where}`,
      params,
      context,
      [],
      options.onFailure,
    );
    logger.debug('[LLMLogs] Token usage summed', { context, totalTokens: row?.totalTokens ?? null });
    return row ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  }

  /**
   * One autonomous-room run's token usage, grouped by provider and model, with
   * prompt-cache reads and writes kept apart so each can be priced at its own
   * rate. The input to the run's spend estimate (`estimateRunSpendUSD`).
   *
   * Follows `accountLLMCall`'s convention: `usage.promptTokens` already has
   * cache reads stripped by the provider plugins, and cache writes are part of
   * it, so they are moved out of the uncached prompt count here.
   *
   * A row's cache writes are capped at that row's own prompt tokens before
   * anything is added up. Capping the totals instead would let one row's
   * excess eat another row's uncached prompt, so the cap sits in the subquery
   * (the two-argument `MIN` / `MAX` are SQLite's scalar functions).
   *
   * Throws when the logs cannot be read.
   */
  async getUsageByModelForRun(autonomousRunId: string): Promise<LLMLogRunUsageRow[]> {
    const context = 'llm-logs.getUsageByModelForRun';
    const tokens = (column: 'usage' | 'cacheUsage', field: string) =>
      `MAX(0, COALESCE(json_extract("${column}", '$.${field}'), 0))`;
    const rows = await this.aggregate<LLMLogRunUsageRow>(
      `SELECT provider, modelName,
              SUM(prompt - MIN(cacheWrite, prompt)) AS promptTokens,
              SUM(completion)                       AS completionTokens,
              SUM(cacheRead)                        AS cacheReadTokens,
              SUM(MIN(cacheWrite, prompt))          AS cacheWriteTokens
       FROM (
         SELECT "provider"  AS provider,
                "modelName" AS modelName,
                ${tokens('usage', 'promptTokens')}                  AS prompt,
                ${tokens('usage', 'completionTokens')}              AS completion,
                ${tokens('cacheUsage', 'cacheReadInputTokens')}     AS cacheRead,
                ${tokens('cacheUsage', 'cacheCreationInputTokens')} AS cacheWrite
         FROM "llm_logs"
         WHERE "autonomousRunId" = ? AND "usage" IS NOT NULL
       )
       GROUP BY provider, modelName
       ORDER BY provider, modelName`,
      [autonomousRunId],
      context,
      [],
      'rethrow',
    );
    logger.debug('[LLMLogs] Run usage summed by model', { context, autonomousRunId, models: rows.length });
    return rows;
  }

  /**
   * Count a chat's logs written strictly after a timestamp — how many model
   * calls could have read a line that landed then. `only` narrows the count to
   * the given message ids and/or log types (used to subtract a line's own
   * generation calls). Counts only; never loads a request or response body.
   */
  async countForChatSince(
    chatId: string,
    sinceTimestamp: string,
    only?: { messageIds?: string[]; types?: LLMLogType[] },
  ): Promise<number> {
    return this.safeQuery(
      async () => {
        const filter: TypedQueryFilter<LLMLog> = {
          chatId,
          createdAt: { $gt: sinceTimestamp },
          ...(only?.messageIds ? { messageId: { $in: only.messageIds } } : {}),
          ...(only?.types ? { type: { $in: only.types } } : {}),
        };
        return this.count(filter);
      },
      'Error counting LLM logs for chat since timestamp',
      { chatId, sinceTimestamp },
      0
    );
  }

  // ==========================================================================
  // Aggregates (The Almanack)
  // ==========================================================================
  //
  // These are GROUP BY roll-ups over the whole logs table. Reading rows to add
  // them up in JS materializes every prompt and reply through Zod, which is
  // hopeless for a table with hundreds of thousands. Everything below (and
  // `sumTokenUsage` above) runs in SQLite and returns only the rolled-up rows.
  //
  // They target the dedicated logs DB directly (`withRawDb`),
  // NOT `manager.rawQuery`, which addresses the main database.

  /**
   * Run a read-only aggregate against the LLM logs database, through
   * {@link withRawDb}: `fallback` when the DB is degraded, uninitialized or
   * the query throws. A caller that must tell a failed query from an empty
   * answer (the Almanack) reads inside `withStrictRepositoryFailures`, where
   * a query that throws keeps throwing, and so does a database that cannot be
   * opened. `'rethrow'` asks for the same without a scope.
   */
  private aggregate<R>(
    sql: string,
    params: unknown[],
    context: string,
    fallback: R[],
    onFailure: RawDbFailureMode = 'fallback',
  ): Promise<R[]> {
    return this.withRawDb(
      fallback,
      (db) => db.prepare(sql).all(...(params as never[])) as R[],
      'LLM logs aggregate query failed',
      { context },
      onFailure,
    );
  }

  /**
   * Does the table carry the 4.9 profile-attribution columns yet?
   *
   * False while the logs database is unavailable, and when the check fails —
   * except inside `withStrictRepositoryFailures`, where either throws, so it
   * is not taken for a database without them.
   */
  async hasProfileAttributionColumns(): Promise<boolean> {
    return this.withRawDb<boolean>(
      false,
      (db) => {
        const rows = db.prepare(`PRAGMA table_info("llm_logs")`).all() as Array<{ name: string }>;
        const present = rows.some(r => r.name === 'connectionProfileId');
        logger.debug('[LLMLogs] Checked for the profile-attribution columns', { present });
        return present;
      },
      'LLM logs column check failed',
    );
  }

  /**
   * The most recent requests that sent native tools, from the given
   * connection profiles, reduced to what decides whether the call worked
   * (`lib/llm/tool-reliability.ts`).
   *
   * Bounded twice so a route with a long history costs little: the newest
   * {@link NATIVE_TOOL_SCAN_ROWS} rows of those profiles are taken on the
   * uncompressed columns first, and only they are decoded to test
   * `toolCount`; only the native requests among them have their response
   * decoded, once each (the CTEs are materialized so no column is decoded
   * twice).
   */
  async findRecentNativeToolSamples(
    profileIds: readonly string[],
    limit: number,
  ): Promise<NativeToolSampleRow[]> {
    if (profileIds.length === 0) return [];
    const profileList = sqlInList(profileIds);
    const rows = await this.aggregate<{
      toolCount: number | null;
      toolCalls: string | null;
      finishReason: string | null;
      error: string | null;
      content: string | null;
    }>(
      `WITH recent AS MATERIALIZED (
         SELECT "request", "response", "createdAt"
         FROM "llm_logs"
         WHERE "connectionProfileId" IN ${profileList.sql}
         ORDER BY "createdAt" DESC
         LIMIT ?
       ),
       decoded AS MATERIALIZED (
         SELECT json_extract(qt_text("request"), '$.toolCount') AS toolCount,
                "response", "createdAt"
         FROM recent
       ),
       native AS MATERIALIZED (
         SELECT toolCount, qt_text("response") AS response
         FROM decoded
         WHERE toolCount > 0
         ORDER BY "createdAt" DESC
         LIMIT ?
       )
       SELECT toolCount,
              json_extract(response, '$.toolCalls')    AS toolCalls,
              json_extract(response, '$.finishReason') AS finishReason,
              json_extract(response, '$.error')        AS error,
              json_extract(response, '$.content')      AS content
       FROM native`,
      [...profileList.params, NATIVE_TOOL_SCAN_ROWS, limit],
      'llm-logs.findRecentNativeToolSamples',
      [],
    );
    logger.debug('[LLMLogs] Native tool samples read', { profiles: profileIds.length, rows: rows.length });
    return rows.map(row => {
      let toolCalls: Array<{ name: string }> | undefined;
      if (row.toolCalls) {
        try {
          const parsed = JSON.parse(row.toolCalls);
          if (Array.isArray(parsed)) toolCalls = parsed;
        } catch {
          // A row whose toolCalls is not JSON counts as not recorded.
        }
      }
      return {
        toolCount: Number(row.toolCount) || 0,
        toolCalls,
        finishReason: row.finishReason,
        error: row.error,
        content: row.content,
      };
    });
  }

  /** Per-`type` request counts, token totals and measured-latency averages. */
  async getStatsByType(): Promise<LLMLogTypeStatsRow[]> {
    return this.aggregate<LLMLogTypeStatsRow>(
      `SELECT
         "type"                                                        AS type,
         COUNT(*)                                                      AS requests,
         ${USAGE_AGGREGATE_COLUMNS}
       FROM "llm_logs"
       GROUP BY "type"
       ORDER BY requests DESC`,
      [],
      'llm-logs.getStatsByType',
      [],
    );
  }

  /**
   * Per-profile roll-up.
   *
   * `groupBy` picks the attribution key: `'connectionProfileId'` /
   * `'imageProfileId'` are exact (4.9+ rows only); `'providerModel'` is the
   * approximate fallback that older rows must use, and cannot separate two
   * profiles sharing a provider/model pair.
   */
  async getStatsByProfile(
    groupBy: ProfileGroupBy,
    options: { type?: LLMLogType | readonly LLMLogType[] } = {},
  ): Promise<LLMLogProfileStatsRow[]> {
    const { keyExpr, notNullClause } = profileKey(groupBy);
    // One type or several (image spend is `IMAGE_SPEND_LOG_TYPES`, bug 196).
    const { clause: typeClause, params } = typeFilter(options.type);

    return this.aggregate<LLMLogProfileStatsRow>(
      `SELECT
         ${keyExpr}                                                    AS key,
         "provider"                                                    AS provider,
         "modelName"                                                   AS modelName,
         COUNT(*)                                                      AS requests,
         ${USAGE_AGGREGATE_COLUMNS}
       FROM "llm_logs"
       WHERE 1 = 1 ${typeClause}
         ${notNullClause}
       GROUP BY key, "provider", "modelName"
       ORDER BY requests DESC`,
      params,
      `llm-logs.getStatsByProfile:${groupBy}`,
      [],
    );
  }

  /**
   * Median measured `durationMs` per attribution key, provider and model: one
   * row for each {@link getStatsByProfile} row that has a measured request, so
   * a profile whose model was changed gets a median for each model. Give both
   * the same `options.type`, so average and median cover the same calls.
   *
   * SQLite has no percentile aggregate, so this walks the ordered rows with a
   * window function and picks the middle one. Kept separate from
   * {@link getStatsByProfile} because the window pass is the expensive half.
   */
  async getMedianDurationByProfile(
    groupBy: ProfileGroupBy,
    options: { type?: LLMLogType | readonly LLMLogType[] } = {},
  ): Promise<LLMLogProfileMedianRow[]> {
    const { keyExpr, notNullClause } = profileKey(groupBy);
    const { clause: typeClause, params } = typeFilter(options.type);
    const partition = `PARTITION BY ${keyExpr}, "provider", "modelName"`;
    const rows = await this.aggregate<LLMLogProfileMedianRow>(
      `WITH measured AS (
         SELECT ${keyExpr} AS key, "provider" AS provider, "modelName" AS modelName, "durationMs" AS d,
                ROW_NUMBER() OVER (${partition} ORDER BY "durationMs") AS rn,
                COUNT(*)     OVER (${partition})                       AS n
         FROM "llm_logs"
         WHERE "durationMs" IS NOT NULL AND "durationMs" > 0 ${typeClause}
           ${notNullClause}
       )
       SELECT key, provider, modelName, AVG(d) AS medianDurationMs
       FROM measured
       WHERE rn IN ((n + 1) / 2, (n + 2) / 2)
       GROUP BY key, provider, modelName`,
      params,
      `llm-logs.getMedianDurationByProfile:${groupBy}`,
      [],
    );
    logger.debug('[LLMLogs] Median durations read', { groupBy, rows: rows.length });
    return rows;
  }

  /**
   * Prompt-cache hit/miss roll-up.
   *
   * `cacheUsage` is populated essentially only on `CHAT_MESSAGE` rows (the
   * streaming path is its sole writer). There is no boolean "was this a hit" —
   * a hit is derived as `cacheReadInputTokens > 0`, and the denominator is
   * "rows carrying any cacheUsage at all".
   */
  async getCacheStats(
    groupBy: 'provider' | 'connectionProfileId',
  ): Promise<LLMLogCacheStatsRow[]> {
    return this.aggregate<LLMLogCacheStatsRow>(
      `SELECT
         "${groupBy}" AS key,
         COUNT(*)     AS rowsWithCacheUsage,
         SUM(CASE WHEN COALESCE(json_extract("cacheUsage", '$.cacheReadInputTokens'), 0) > 0 THEN 1 ELSE 0 END) AS rowsWithCacheRead,
         COALESCE(SUM(json_extract("cacheUsage", '$.cacheReadInputTokens')), 0)     AS cacheReadTokens,
         COALESCE(SUM(json_extract("cacheUsage", '$.cacheCreationInputTokens')), 0) AS cacheCreationTokens,
         COALESCE(SUM(json_extract("usage", '$.promptTokens')), 0)                  AS promptTokens
       FROM "llm_logs"
       WHERE "cacheUsage" IS NOT NULL
         AND "${groupBy}" IS NOT NULL
       GROUP BY key
       ORDER BY rowsWithCacheUsage DESC`,
      [],
      `llm-logs.getCacheStats:${groupBy}`,
      [],
    );
  }
}

/** One batch of {@link LLMLogsRepository.readEveryInBatches}. */
export interface LLMLogBatch {
  rows: LLMLog[];
  /** How many stored rows of the batch do not validate and are not in `rows`. */
  skipped: number;
}

/** One row of {@link LLMLogsRepository.findRecentNativeToolSamples}. */
export interface NativeToolSampleRow {
  toolCount: number;
  /** Undefined when the row did not record its parsed calls */
  toolCalls?: Array<{ name: string }>;
  finishReason: string | null;
  error: string | null;
  content: string | null;
}

/** One row of {@link LLMLogsRepository.getStatsByType}. */
export interface LLMLogTypeStatsRow {
  type: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Rows with a usable (non-null, non-zero) `durationMs` — the avg's denominator. */
  measuredRequests: number;
  avgDurationMs: number | null;
  failures: number;
}

/** One row of {@link LLMLogsRepository.getStatsByProfile}. */
export interface LLMLogProfileStatsRow {
  /** Profile id, or `provider/model` when attributing approximately. */
  key: string;
  provider: string;
  modelName: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  measuredRequests: number;
  avgDurationMs: number | null;
  failures: number;
}

/** One row of {@link LLMLogsRepository.getMedianDurationByProfile}. */
export interface LLMLogProfileMedianRow {
  /** Profile id, or `provider/model` when attributing approximately. */
  key: string;
  provider: string;
  modelName: string;
  medianDurationMs: number;
}

/** One provider and model's share of {@link LLMLogsRepository.getUsageByModelForRun}. */
export interface LLMLogRunUsageRow {
  provider: string;
  modelName: string;
  /** Uncached prompt tokens: cache reads and writes are not in it. */
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/** One row of {@link LLMLogsRepository.getCacheStats}. */
export interface LLMLogCacheStatsRow {
  key: string;
  rowsWithCacheUsage: number;
  rowsWithCacheRead: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  promptTokens: number;
}
