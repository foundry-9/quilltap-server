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
 */

import { logger } from '@/lib/logger';
import { LLMLog, LLMLogSchema, LLMLogType } from '@/lib/schemas/types';
import { CreateOptions } from './base.repository';
import { AbstractDedicatedDbRepository } from './dedicated-db.repository';
import { TypedQueryFilter, QueryOptions } from '../interfaces';
import { getRawLLMLogsDatabase, isLLMLogsDegraded } from '../backends/sqlite/llm-logs-client';
import { requireLLMLogsDb } from '../backends/sqlite/llm-logs-guard';

/**
 * The usage/latency/failure projection shared by every per-group roll-up:
 * token sums out of the `usage` JSON, the measured-latency average with its
 * denominator, and the failure count. Column aliases are the row-type field
 * names ({@link LLMLogTypeStatsRow} / {@link LLMLogProfileStatsRow}).
 */
/**
 * Columns stored brotli-compressed (`lib/database/text-compression.ts`).
 *
 * `request` is the whole prompt payload re-serialized on every call, so the
 * same system blocks and character sheets repeat across every row — the most
 * compressible data in the instance (measured 6.7% of original across a
 * corpus, ~34% per row in isolation). `response` rides along for consistency.
 *
 * Both are also JSON columns, so the codec sits OUTSIDE the JSON
 * serialization: object → JSON text → brotli → BLOB, and back.
 *
 * Any RAW SQL in this file that reads inside these columns must wrap them in
 * the `qt_text()` UDF — see {@link USAGE_AGGREGATE_COLUMNS}.
 */
const LLM_LOG_COMPRESSED_COLUMNS = ['request', 'response'];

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

/**
 * LLM Logs Repository
 * Implements CRUD operations and advanced queries for LLM logs.
 * Extends AbstractDedicatedDbRepository (over AbstractBaseRepository, not the
 * user-owned base) since LLMLog schema uses Date type for timestamps.
 */
/** The three listings that page in SQL; `countByScope` totals the same rows. */
export type LLMLogListScope =
  | { kind: 'recent' }
  | { kind: 'standalone' }
  | { kind: 'type'; type: LLMLogType };

export class LLMLogsRepository extends AbstractDedicatedDbRepository<LLMLog> {
  constructor() {
    super('llm_logs', LLMLogSchema, {
      dbTarget: 'llmLogs',
      acquireDb: requireLLMLogsDb,
      compressedColumns: LLM_LOG_COMPRESSED_COLUMNS,
    });
  }

  /**
   * Find logs by user ID with pagination
   * @param userId The user ID
   * @param limit Maximum number of logs to return (default: 50)
   * @param offset Number of logs to skip (default: 0)
   * @returns Promise<LLMLog[]> Array of logs for the user
   */
  async findByUserId(
    userId: string,
    limit: number = 50,
    offset: number = 0
  ): Promise<LLMLog[]> {
    return this.safeQuery(
      async () => {
        const options: QueryOptions = {
          sort: { createdAt: -1 },
          skip: offset,
          limit,
        };

        const logs = await this.findByFilter({ userId }, options);
        return logs;
      },
      'Error finding LLM logs by user ID',
      { userId, limit, offset },
      []
    );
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
   * Find logs by chat ID (for title generation, context compression)
   * @param chatId The chat ID
   * @returns Promise<LLMLog[]> Array of logs associated with the chat
   */
  async findByChatId(chatId: string): Promise<LLMLog[]> {
    return this.safeQuery(
      async () => {
        const options: QueryOptions = {
          sort: { createdAt: -1 },
        };

        const logs = await this.findByFilter({ chatId }, options);
        return logs;
      },
      'Error finding LLM logs by chat ID',
      { chatId },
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
   * Find logs by character ID (for character wizard operations)
   * @param characterId The character ID
   * @returns Promise<LLMLog[]> Array of logs associated with the character
   */
  async findByCharacterId(characterId: string): Promise<LLMLog[]> {
    return this.safeQuery(
      async () => {
        const options: QueryOptions = {
          sort: { createdAt: -1 },
        };

        const logs = await this.findByFilter({ characterId }, options);
        return logs;
      },
      'Error finding LLM logs by character ID',
      { characterId },
      []
    );
  }

  /**
   * The filter behind each paged listing. One builder, so a page and its
   * total can never disagree about which rows they count (#167).
   */
  private scopeFilter(userId: string, scope: LLMLogListScope): TypedQueryFilter<LLMLog> {
    switch (scope.kind) {
      case 'standalone':
        return {
          userId,
          messageId: { $eq: null },
          chatId: { $eq: null },
          characterId: { $eq: null },
        };
      case 'type':
        return { userId, type: scope.type };
      case 'recent':
        return { userId };
    }
  }

  /** One page of a listing, newest first, paged in SQL. */
  private async findPage(
    userId: string,
    scope: LLMLogListScope,
    limit: number,
    offset: number,
    errorMessage: string
  ): Promise<LLMLog[]> {
    return this.safeQuery(
      async () => {
        const options: QueryOptions = {
          sort: { createdAt: -1 },
          limit,
          ...(offset > 0 ? { skip: offset } : {}),
        };
        return this.findByFilter(this.scopeFilter(userId, scope), options);
      },
      errorMessage,
      { userId, scope: scope.kind, limit, offset },
      []
    );
  }

  /**
   * Find standalone logs (no messageId, chatId, or characterId - for standalone image gen)
   * @param userId The user ID
   * @param limit Maximum number of logs to return (default: 50)
   * @param offset Rows to skip, newest first (default: 0)
   */
  async findStandalone(userId: string, limit: number = 50, offset: number = 0): Promise<LLMLog[]> {
    return this.findPage(userId, { kind: 'standalone' }, limit, offset, 'Error finding standalone LLM logs');
  }

  /**
   * Find logs by type with user filter
   * @param userId The user ID
   * @param type The log type
   * @param limit Maximum number of logs to return (default: 50)
   * @param offset Rows to skip, newest first (default: 0)
   */
  async findByType(userId: string, type: LLMLogType, limit: number = 50, offset: number = 0): Promise<LLMLog[]> {
    return this.findPage(userId, { kind: 'type', type }, limit, offset, 'Error finding LLM logs by type');
  }

  /**
   * Find recent logs for a user, newest first
   * @param userId The user ID
   * @param limit Maximum number of logs to return (default: 20)
   * @param offset Rows to skip, newest first (default: 0)
   */
  async findRecent(userId: string, limit: number = 20, offset: number = 0): Promise<LLMLog[]> {
    return this.findPage(userId, { kind: 'recent' }, limit, offset, 'Error finding recent LLM logs');
  }

  /** How many rows the matching paged listing holds in all. */
  async countByScope(userId: string, scope: LLMLogListScope): Promise<number> {
    return this.count(this.scopeFilter(userId, scope));
  }

  /**
   * Create a new log
   * @param data The log data (without id, createdAt)
   * @param options Optional CreateOptions to specify ID and createdAt (for sync)
   * @returns Promise<LLMLog> The created log with generated id and timestamp
   */
  async create(
    data: Omit<LLMLog, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions
  ): Promise<LLMLog> {
    return this.safeQuery(
      async () => {
        const log = await this._create(data, options);
        return log;
      },
      'Error creating LLM log',
      { userId: data.userId, type: data.type }
    );
  }

  /**
   * Update a log
   * Note: LLM logs are typically immutable, but this method is provided for completeness
   * @param id The log ID
   * @param data Partial log data to update
   * @returns Promise<LLMLog | null> The updated log if found, null otherwise
   */
  async update(id: string, data: Partial<LLMLog>): Promise<LLMLog | null> {
    return this.safeQuery(
      async () => {
        const log = await this._update(id, data);

        if (!log) {
          logger.warn('LLM log not found for update', { logId: id });
        }

        return log;
      },
      'Error updating LLM log',
      { logId: id }
    );
  }

  /**
   * Delete a log
   * @param id The log ID
   * @returns Promise<boolean> True if log was deleted, false if not found
   */
  async delete(id: string): Promise<boolean> {
    return this.safeQuery(
      async () => {
        const result = await this._delete(id);

        if (!result) {
          logger.warn('LLM log not found for deletion', { logId: id });
        }

        return result;
      },
      'Error deleting LLM log',
      { logId: id }
    );
  }

  /**
   * Delete logs by user ID (for account cleanup)
   * @param userId The user ID
   * @returns Promise<number> Number of logs deleted
   */
  async deleteByUserId(userId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const count = await this.deleteMany({ userId });
        return count;
      },
      'Error deleting LLM logs by user ID',
      { userId }
    );
  }

  /**
   * Cleanup old logs based on retention days
   * @param userId The user ID
   * @param retentionDays Number of days to retain logs (delete older than this)
   * @returns Promise<number> Number of logs deleted
   */
  async cleanupOldLogs(userId: string, retentionDays: number): Promise<number> {
    return this.safeQuery(
      async () => {
        if (retentionDays < 0) {
          logger.warn('Invalid retention days', { retentionDays });
          return 0;
        }

        const cutoffDate = new Date();
        cutoffDate.setDate(cutoffDate.getDate() - retentionDays);

        const filter: TypedQueryFilter<LLMLog> = {
          userId,
          createdAt: { $lt: cutoffDate.toISOString() },
        };

        const count = await this.deleteMany(filter);

        logger.info('Cleaned up old LLM logs', {
          userId,
          retentionDays,
          deletedCount: count,
          cutoffDate: cutoffDate.toISOString(),
        });
        return count;
      },
      'Error cleaning up old LLM logs',
      { userId, retentionDays }
    );
  }

  /**
   * Count logs for a user
   * @param userId The user ID
   * @returns Promise<number> Number of logs for the user
   */
  async countByUserId(userId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const count = await this.count({ userId });
        return count;
      },
      'Error counting LLM logs for user',
      { userId },
      0
    );
  }

  /**
   * Count logs by type for a user
   * @param userId The user ID
   * @param type The log type
   * @returns Promise<number> Number of logs of the specified type
   */
  async countByType(userId: string, type: LLMLogType): Promise<number> {
    return this.safeQuery(
      async () => {
        const count = await this.count({ userId, type });
        return count;
      },
      'Error counting LLM logs by type',
      { userId, type },
      0
    );
  }

  /**
   * Get total token usage for a user
   * Aggregates usage data across all logs for a user.
   * @param userId The user ID
   * @returns Promise<{ promptTokens: number; completionTokens: number; totalTokens: number }> Total token usage
   */
  async getTotalTokenUsage(
    userId: string
  ): Promise<{ promptTokens: number; completionTokens: number; totalTokens: number }> {
    return this.safeQuery(
      async () => {
        // Rows with usage recorded (`usage IS NOT NULL`).
        const filter: TypedQueryFilter<LLMLog> = {
          userId,
          usage: { $exists: true },
        };

        const logs = await this.findByFilter(filter);

        let totalPromptTokens = 0;
        let totalCompletionTokens = 0;
        let totalTokens = 0;

        for (const log of logs) {
          if (log.usage) {
            totalPromptTokens += log.usage.promptTokens || 0;
            totalCompletionTokens += log.usage.completionTokens || 0;
            totalTokens += log.usage.totalTokens || 0;
          }
        }
        return { promptTokens: totalPromptTokens, completionTokens: totalCompletionTokens, totalTokens };
      },
      'Error getting total token usage',
      { userId },
      { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    );
  }

  /**
   * Get total token usage across every autonomous-room run since a given
   * timestamp: the rows tagged with an `autonomousRunId`. Ordinary chats,
   * the Console, memory extraction and other untagged calls are not counted.
   *
   * Used by the autonomous-room daily token budget check (4.6 Private
   * Character Rooms) — the rollover boundary is instance-local midnight, so
   * the caller computes the ISO timestamp for that boundary and passes it
   * here. Returns zeroed totals when no logs match.
   */
  async getAutonomousTokenUsageSince(
    userId: string,
    sinceTimestamp: string,
  ): Promise<{ promptTokens: number; completionTokens: number; totalTokens: number }> {
    return this.safeQuery(
      async () => {
        // Rows with usage recorded (`usage IS NOT NULL`).
        const filter: TypedQueryFilter<LLMLog> = {
          userId,
          usage: { $exists: true },
          autonomousRunId: { $exists: true },
          createdAt: { $gte: sinceTimestamp },
        };

        const logs = await this.findByFilter(filter);

        let totalPromptTokens = 0;
        let totalCompletionTokens = 0;
        let totalTokens = 0;

        for (const log of logs) {
          if (log.usage) {
            totalPromptTokens += log.usage.promptTokens || 0;
            totalCompletionTokens += log.usage.completionTokens || 0;
            totalTokens += log.usage.totalTokens || 0;
          }
        }
        return { promptTokens: totalPromptTokens, completionTokens: totalCompletionTokens, totalTokens };
      },
      'Error getting autonomous-room token usage since timestamp',
      { userId, sinceTimestamp },
      { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    );
  }

  /**
   * Get total token usage for a single autonomous-room run, summed across
   * every llm_logs row tagged with this `autonomousRunId` — the run's
   * conversational turns plus their agent-mode tool sub-calls.
   *
   * Summing by run id, rather than over a timestamp window, isolates exactly this
   * run's spend regardless of any overlapping chat activity, and is robust to
   * the forked-job child's buffered-write timing. The current turn's own
   * log row is still buffered when the handler
   * reads this, so the sum converges one turn behind — acceptable for a budget
   * gate that only needs to trip within a turn of crossing the cap.
   *
   * Cache-read (prompt-cache hit) tokens are excluded from `usage.totalTokens`
   * by the provider plugins at the source, so by default this sum counts only
   * the billable cache-miss input + output tokens. Pass
   * `{ includeCacheHits: true }` to add those stripped cache reads back from
   * each row's `cacheUsage.cacheReadInputTokens` — the "count every token"
   * budget mode (per-room `budgetExcludeCacheHits = 0`).
   */
  async getTotalTokenUsageForRun(
    autonomousRunId: string,
    options: { includeCacheHits?: boolean } = {},
  ): Promise<{ promptTokens: number; completionTokens: number; totalTokens: number }> {
    const { includeCacheHits = false } = options;
    return this.safeQuery(
      async () => {
        // Rows with usage recorded (`usage IS NOT NULL`).
        const filter: TypedQueryFilter<LLMLog> = {
          autonomousRunId,
          usage: { $exists: true },
        };

        const logs = await this.findByFilter(filter);

        let totalPromptTokens = 0;
        let totalCompletionTokens = 0;
        let totalTokens = 0;

        for (const log of logs) {
          if (log.usage) {
            totalPromptTokens += log.usage.promptTokens || 0;
            totalCompletionTokens += log.usage.completionTokens || 0;
            totalTokens += log.usage.totalTokens || 0;
          }
          // Add the cache-read tokens the provider plugins stripped from
          // `usage` back into the prompt/total when counting every token.
          if (includeCacheHits && log.cacheUsage?.cacheReadInputTokens) {
            const cacheReads = log.cacheUsage.cacheReadInputTokens;
            totalPromptTokens += cacheReads;
            totalTokens += cacheReads;
          }
        }
        return { promptTokens: totalPromptTokens, completionTokens: totalCompletionTokens, totalTokens };
      },
      'Error getting total token usage for autonomous run',
      { autonomousRunId, includeCacheHits },
      { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    );
  }

  /**
   * One autonomous-room run's token usage, grouped by provider and model, with
   * prompt-cache reads and writes kept apart so each can be priced at its own
   * rate. The input to the run's spend estimate (`estimateRunSpendUSD`).
   *
   * Follows `accountLLMCall`'s convention: `usage.promptTokens` already has
   * cache reads stripped by the provider plugins, and cache writes are part of
   * it, so they are moved out of the uncached prompt count here.
   */
  async getUsageByModelForRun(
    autonomousRunId: string,
  ): Promise<Array<{
    provider: string;
    modelName: string;
    promptTokens: number;
    completionTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  }>> {
    return this.safeQuery(
      async () => {
        const filter: TypedQueryFilter<LLMLog> = {
          autonomousRunId,
          usage: { $exists: true },
        };
        const logs = await this.findByFilter(filter);

        const byModel = new Map<string, {
          provider: string;
          modelName: string;
          promptTokens: number;
          completionTokens: number;
          cacheReadTokens: number;
          cacheWriteTokens: number;
        }>();
        for (const log of logs) {
          if (!log.usage) continue;
          const key = `${log.provider}\u0000${log.modelName}`;
          let tally = byModel.get(key);
          if (!tally) {
            tally = {
              provider: log.provider,
              modelName: log.modelName,
              promptTokens: 0,
              completionTokens: 0,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
            };
            byModel.set(key, tally);
          }
          const reportedPrompt = Math.max(0, log.usage.promptTokens || 0);
          const cacheWrite = Math.min(Math.max(0, log.cacheUsage?.cacheCreationInputTokens || 0), reportedPrompt);
          tally.promptTokens += reportedPrompt - cacheWrite;
          tally.completionTokens += Math.max(0, log.usage.completionTokens || 0);
          tally.cacheReadTokens += Math.max(0, log.cacheUsage?.cacheReadInputTokens || 0);
          tally.cacheWriteTokens += cacheWrite;
        }
        return [...byModel.values()];
      },
      'Error getting per-model usage for autonomous run',
      { autonomousRunId },
      []
    );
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

  /**
   * Delete logs by message ID
   * @param messageId The message ID
   * @returns Promise<number> Number of logs deleted
   */
  async deleteByMessageId(messageId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const count = await this.deleteMany({ messageId });
        return count;
      },
      'Error deleting LLM logs by message ID',
      { messageId }
    );
  }

  /**
   * Delete logs by chat ID
   * @param chatId The chat ID
   * @returns Promise<number> Number of logs deleted
   */
  async deleteByChatId(chatId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const count = await this.deleteMany({ chatId });
        return count;
      },
      'Error deleting LLM logs by chat ID',
      { chatId }
    );
  }

  /**
   * Delete logs by character ID
   * @param characterId The character ID
   * @returns Promise<number> Number of logs deleted
   */
  async deleteByCharacterId(characterId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const count = await this.deleteMany({ characterId });
        return count;
      },
      'Error deleting LLM logs by character ID',
      { characterId }
    );
  }

  // ==========================================================================
  // Aggregates (The Almanack)
  // ==========================================================================
  //
  // These are GROUP BY roll-ups over the whole logs table. The sum-in-JS
  // helpers above materialize every matching row through Zod before adding
  // three numbers, which is fine for a single run's worth of rows and
  // hopeless for a table with hundreds of thousands. Everything below runs
  // in SQLite and returns only the rolled-up rows.
  //
  // They target the dedicated logs DB directly (`getRawLLMLogsDatabase()`),
  // NOT `manager.rawQuery`, which addresses the main database.

  /**
   * Run a read-only aggregate against the LLM logs database.
   *
   * Returns `fallback` when the DB is degraded/uninitialized or the query
   * throws — a diagnostic report must never fail because its own source of
   * numbers is unavailable.
   */
  private aggregate<R>(
    sql: string,
    params: unknown[],
    context: string,
    fallback: R[],
  ): R[] {
    if (isLLMLogsDegraded()) {
      return fallback;
    }
    const db = getRawLLMLogsDatabase();
    if (!db) {
      return fallback;
    }
    try {
      return db.prepare(sql).all(...(params as never[])) as R[];
    } catch (error) {
      logger.warn('LLM logs aggregate query failed', {
        context,
        error: error instanceof Error ? error.message : String(error),
      });
      return fallback;
    }
  }

  /** Does the table carry the 4.9 profile-attribution columns yet? */
  hasProfileAttributionColumns(): boolean {
    const rows = this.aggregate<{ name: string }>(
      `PRAGMA table_info("llm_logs")`,
      [],
      'llm-logs.hasProfileAttributionColumns',
      [],
    );
    return rows.some(r => r.name === 'connectionProfileId');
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
    const placeholders = profileIds.map(() => '?').join(', ');
    const rows = this.aggregate<{
      toolCount: number | null;
      toolCalls: string | null;
      finishReason: string | null;
      error: string | null;
      content: string | null;
    }>(
      `WITH recent AS MATERIALIZED (
         SELECT "request", "response", "createdAt"
         FROM "llm_logs"
         WHERE "connectionProfileId" IN (${placeholders})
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
      [...profileIds, NATIVE_TOOL_SCAN_ROWS, limit],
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
  async getStatsByType(userId: string): Promise<LLMLogTypeStatsRow[]> {
    return this.aggregate<LLMLogTypeStatsRow>(
      `SELECT
         "type"                                                        AS type,
         COUNT(*)                                                      AS requests,
         ${USAGE_AGGREGATE_COLUMNS}
       FROM "llm_logs"
       WHERE "userId" = ?
       GROUP BY "type"
       ORDER BY requests DESC`,
      [userId],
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
    userId: string,
    groupBy: ProfileGroupBy,
    options: { type?: LLMLogType | readonly LLMLogType[] } = {},
  ): Promise<LLMLogProfileStatsRow[]> {
    const { keyExpr, notNullClause } = profileKey(groupBy);
    // One type or several (image spend is `IMAGE_SPEND_LOG_TYPES`, bug 196).
    const types: readonly LLMLogType[] = options.type === undefined
      ? []
      : typeof options.type === 'string' ? [options.type] : options.type;
    const typeClause = types.length > 0
      ? `AND "type" IN (${types.map(() => '?').join(', ')})`
      : '';
    const params: unknown[] = [userId, ...types];

    return this.aggregate<LLMLogProfileStatsRow>(
      `SELECT
         ${keyExpr}                                                    AS key,
         "provider"                                                    AS provider,
         "modelName"                                                   AS modelName,
         COUNT(*)                                                      AS requests,
         ${USAGE_AGGREGATE_COLUMNS}
       FROM "llm_logs"
       WHERE "userId" = ? ${typeClause}
         ${notNullClause}
       GROUP BY key, "provider", "modelName"
       ORDER BY requests DESC`,
      params,
      `llm-logs.getStatsByProfile:${groupBy}`,
      [],
    );
  }

  /**
   * Median measured `durationMs` per attribution key.
   *
   * SQLite has no percentile aggregate, so this walks the ordered rows with a
   * window function and picks the middle one. Kept separate from
   * {@link getStatsByProfile} because the window pass is the expensive half.
   */
  async getMedianDurationByProfile(
    userId: string,
    groupBy: ProfileGroupBy,
  ): Promise<Array<{ key: string; medianDurationMs: number }>> {
    const { keyExpr, notNullClause } = profileKey(groupBy);
    return this.aggregate<{ key: string; medianDurationMs: number }>(
      `WITH measured AS (
         SELECT ${keyExpr} AS key, "durationMs" AS d,
                ROW_NUMBER() OVER (PARTITION BY ${keyExpr} ORDER BY "durationMs") AS rn,
                COUNT(*)    OVER (PARTITION BY ${keyExpr})                        AS n
         FROM "llm_logs"
         WHERE "userId" = ?
           AND "durationMs" IS NOT NULL AND "durationMs" > 0
           ${notNullClause}
       )
       SELECT key, AVG(d) AS medianDurationMs
       FROM measured
       WHERE rn IN ((n + 1) / 2, (n + 2) / 2)
       GROUP BY key`,
      [userId],
      `llm-logs.getMedianDurationByProfile:${groupBy}`,
      [],
    );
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
    userId: string,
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
       WHERE "userId" = ?
         AND "cacheUsage" IS NOT NULL
         AND "${groupBy}" IS NOT NULL
       GROUP BY key
       ORDER BY rowsWithCacheUsage DESC`,
      [userId],
      `llm-logs.getCacheStats:${groupBy}`,
      [],
    );
  }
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

/** One row of {@link LLMLogsRepository.getCacheStats}. */
export interface LLMLogCacheStatsRow {
  key: string;
  rowsWithCacheUsage: number;
  rowsWithCacheRead: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  promptTokens: number;
}
