/**
 * The Almanack — Phase 6, "Reading the wire records".
 *
 * The llm-logs database: what was asked of which model, how long it took, what
 * it cost in tokens, and how much of the prompt the provider served from cache.
 *
 * Three honesty constraints shape this whole phase:
 *
 *  1. **Attribution.** Before 4.9 no row recorded which profile served it, so
 *     older rows can only be grouped by `(provider, modelName)` — which cannot
 *     separate two profiles sharing a pair. The section says "approximate" when
 *     that fallback is in use rather than presenting a guess as a fact.
 *  2. **Denominators.** `durationMs` is null on a great many historical rows,
 *     so every latency figure carries the count it was averaged over.
 *  3. **Availability.** Every read of this database fails soft by default, so
 *     a damaged one reads as an empty one. `available` says whether it could be
 *     read at all. It can also be counted and still fail a sum (a count does
 *     not look inside the rows), so each read here goes through `readOrNull`,
 *     and one that failed is `null`, never zero or an empty table.
 *
 * @module lib/tools/almanack/phase6-wire-records
 */

import { truncateText } from '@/lib/utils/truncate-text';
import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { getErrorMessage } from '@/lib/error-utils';
import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { IMAGE_SPEND_LOG_TYPES } from '@/lib/schemas/llm-log.types';
import { mainRows, num } from './db';
import { PROFILE_USAGE_COUNTER_FIELD_NAMES, readProfileUsage, tallyTokens, type ProfileUsageCounters } from '@/lib/llm/profile-usage';
import type { CacheRow, ProfileLifetimeRow, ProfileWindowRow, WireRecordsInfo } from './types';
import { getInstanceSettings } from '@/lib/instance-settings';

const moduleLogger = logger.child({ module: 'almanack:wire-records' });

/** How many profiles each windowed table lists. */
const PROFILE_ROW_LIMIT = 20;

function ratio(numerator: number, denominator: number): number {
  return denominator > 0 ? numerator / denominator : 0;
}

/**
 * Lifetime usage ledgers carried on the `connection_profiles` rows themselves
 * (chat and automatic, `lib/llm/profile-usage.ts`), most calls first.
 */
async function collectProfileLifetime(userId: string): Promise<ProfileLifetimeRow[]> {
  const columns = PROFILE_USAGE_COUNTER_FIELD_NAMES.map((field) => `COALESCE("${field}", 0) AS "${field}"`).join(', ');
  const rows = await mainRows<{ id: string; name: string; provider: string; modelName: string } & ProfileUsageCounters>(
    `SELECT "id", "name", "provider", "modelName", ${columns}
     FROM "connection_profiles"
     WHERE "userId" = ?`,
    [userId],
    'wire.profileLifetime',
  );

  return rows
    .map(r => {
      const usage = readProfileUsage(r);
      return { id: r.id, name: r.name, provider: r.provider, modelName: r.modelName, chat: usage.chat, automatic: usage.automatic };
    })
    .sort((x, y) => (y.chat.calls + y.automatic.calls) - (x.chat.calls + x.automatic.calls));
}

/**
 * Wire records that could not be read, under the default logging settings
 * (enabled, 30-day retention) — what the section reads as when the collector
 * fails.
 */
export function emptyWireRecords(): WireRecordsInfo {
  return {
    available: false,
    totalEntries: 0,
    logEntries: 0,
    tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
    loggingEnabled: true,
    retentionDays: 30,
    exactProfileAttribution: false,
    byType: [],
    connectionProfileLifetime: [],
    connectionProfileWindow: [],
    connectionMediansRead: false,
    imageProfileWindow: [],
    imageMediansRead: false,
    cacheByProvider: [],
    cacheByProfile: [],
  };
}

/**
 * How many LLM logs there are, or null when their database cannot be read
 * (degraded, not open, or its table damaged). The strict count: the plain one
 * answers 0 for all of those.
 */
async function countLogEntries(): Promise<number | null> {
  try {
    return await getRepositories().llmLogs.countOrThrow();
  } catch (error) {
    moduleLogger.warn('The LLM logs database could not be read; the report says so instead of giving its figures', {
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * One read of the logs database, or null when its query failed. Read strictly,
 * so a failure is not taken for an empty answer, and caught here, so it costs
 * the report this one figure and not the others.
 */
async function readOrNull<T>(what: string, read: () => Promise<T>): Promise<T | null> {
  try {
    return await withStrictRepositoryFailures(read);
  } catch (error) {
    moduleLogger.warn('A read of the LLM logs database failed; the report says so in place of its figures', {
      what,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/** What makes a stats row and a median row the same one: a profile has a row for each model it has used. */
function windowRowKey(row: { key: string; provider: string; modelName: string }): string {
  return JSON.stringify([row.key, row.provider, row.modelName]);
}

/** The whole wire-records phase. */
export async function collectWireRecords(userId: string): Promise<WireRecordsInfo> {
  const repos = getRepositories().llmLogs;
  const globalRepos = getRepositories();

  let loggingEnabled = true;
  let retentionDays = 30;
  try {
    const chatSettings = await getInstanceSettings();
    loggingEnabled = chatSettings?.llmLoggingSettings?.enabled ?? true;
    retentionDays = chatSettings?.llmLoggingSettings?.retentionDays ?? 30;
  } catch (error) {
    moduleLogger.debug('Failed to read LLM logging settings', { error: getErrorMessage(error) });
  }

  // Null (the check failed) groups by provider and model, which needs no profile column.
  const exactAttribution = await readOrNull('profileColumns', async () => repos.hasProfileAttributionColumns());
  const connectionGroupBy = exactAttribution ? 'connectionProfileId' : 'providerModel';
  const imageGroupBy = exactAttribution ? 'imageProfileId' : 'providerModel';

  const [
    totalEntries,
    logEntries,
    tokenUsage,
    byType,
    lifetime,
    connectionStats,
    connectionMedians,
    imageStats,
    imageMedians,
    cacheByProviderRows,
    cacheByProfileRows,
    profileNames,
    imageProfileNames,
  ] = await Promise.all([
    countLogEntries(),
    readOrNull('logEntries', () => globalRepos.logEntries.countEntries()),
    readOrNull('tokenUsage', () => repos.getTotalTokenUsage()),
    readOrNull('byType', () => repos.getStatsByType()),
    collectProfileLifetime(userId),
    readOrNull('connectionStats', () => repos.getStatsByProfile(connectionGroupBy, {})),
    readOrNull('connectionMedians', () => repos.getMedianDurationByProfile(connectionGroupBy)),
    // Every image-provider call counts, wardrobe pictures included (bug 196).
    readOrNull('imageStats', () => repos.getStatsByProfile(imageGroupBy, { type: IMAGE_SPEND_LOG_TYPES })),
    readOrNull('imageMedians', () => repos.getMedianDurationByProfile(imageGroupBy, { type: IMAGE_SPEND_LOG_TYPES })),
    readOrNull('cacheByProvider', () => repos.getCacheStats('provider')),
    exactAttribution
      ? readOrNull('cacheByProfile', () => repos.getCacheStats('connectionProfileId'))
      : Promise.resolve(exactAttribution === null ? null : []),
    mainRows<{ id: string; name: string }>(
      `SELECT "id", "name" FROM "connection_profiles" WHERE "userId" = ?`,
      [userId],
      'wire.connectionProfileNames',
    ),
    mainRows<{ id: string; name: string }>(
      `SELECT "id", "name" FROM "image_profiles" WHERE "userId" = ?`,
      [userId],
      'wire.imageProfileNames',
    ),
  ]);

  const connectionNameById = new Map(profileNames.map(p => [p.id, p.name]));
  const imageNameById = new Map(imageProfileNames.map(p => [p.id, p.name]));

  /** Turn an attribution key into something a reader recognises. */
  const labelFor = (key: string, names: Map<string, string>): string => {
    if (!exactAttribution) return key; // already `provider/model`
    return names.get(key) ?? `(deleted profile ${truncateText(key, 8, { ellipsis: '' })}…)`;
  };

  const toWindowRows = (
    stats: Awaited<ReturnType<typeof repos.getStatsByProfile>> | null,
    medians: Awaited<ReturnType<typeof repos.getMedianDurationByProfile>> | null,
    names: Map<string, string>,
  ): ProfileWindowRow[] | null => {
    if (stats === null) return null;
    const medianByRow = new Map((medians ?? []).map(m => [windowRowKey(m), num(m.medianDurationMs)]));
    return stats.slice(0, PROFILE_ROW_LIMIT).map(row => ({
      label: labelFor(row.key, names),
      provider: row.provider,
      modelName: row.modelName,
      requests: num(row.requests),
      promptTokens: num(row.promptTokens),
      completionTokens: num(row.completionTokens),
      totalTokens: num(row.totalTokens),
      measuredRequests: num(row.measuredRequests),
      avgDurationMs: row.avgDurationMs === null ? null : num(row.avgDurationMs),
      medianDurationMs: medianByRow.get(windowRowKey(row)) ?? null,
      failures: num(row.failures),
    }));
  };

  const toCacheRows = (
    rows: Awaited<ReturnType<typeof repos.getCacheStats>> | null,
    names?: Map<string, string>,
  ): CacheRow[] | null =>
    rows && rows.map(row => {
      const cacheRead = num(row.cacheReadTokens);
      const cacheCreation = num(row.cacheCreationTokens);
      const promptTokens = num(row.promptTokens);
      // Provider plugins strip cache-read tokens out of `usage.promptTokens`
      // (see the plugin cache-accounting contract), so what remains there is
      // the uncached half and the three add up to the full prompt.
      const totalPrompt = promptTokens + cacheRead;
      return {
        label: names ? labelFor(row.key, names) : row.key,
        rowsWithCacheUsage: num(row.rowsWithCacheUsage),
        rowsWithCacheRead: num(row.rowsWithCacheRead),
        cacheReadTokens: cacheRead,
        cacheCreationTokens: cacheCreation,
        uncachedPromptTokens: promptTokens,
        requestHitRatio: ratio(num(row.rowsWithCacheRead), num(row.rowsWithCacheUsage)),
        tokenHitRatio: ratio(cacheRead, totalPrompt),
      };
    });

  moduleLogger.debug('Wire records collected', {
    available: totalEntries !== null,
    totalEntries,
    connectionRows: connectionStats?.length ?? null,
    imageRows: imageStats?.length ?? null,
  });

  return {
    available: totalEntries !== null,
    totalEntries: totalEntries ?? 0,
    logEntries,
    tokenUsage,
    loggingEnabled,
    retentionDays,
    exactProfileAttribution: exactAttribution,
    byType: byType && byType.map(row => ({
      type: row.type,
      requests: num(row.requests),
      promptTokens: num(row.promptTokens),
      completionTokens: num(row.completionTokens),
      totalTokens: num(row.totalTokens),
      measuredRequests: num(row.measuredRequests),
      avgDurationMs: row.avgDurationMs === null ? null : num(row.avgDurationMs),
      failures: num(row.failures),
    })),
    connectionProfileLifetime: lifetime,
    connectionProfileWindow: toWindowRows(connectionStats, connectionMedians, connectionNameById),
    connectionMediansRead: connectionMedians !== null,
    imageProfileWindow: toWindowRows(imageStats, imageMedians, imageNameById),
    imageMediansRead: imageMedians !== null,
    cacheByProvider: toCacheRows(cacheByProviderRows),
    cacheByProfile: toCacheRows(cacheByProfileRows, connectionNameById),
  };
}
