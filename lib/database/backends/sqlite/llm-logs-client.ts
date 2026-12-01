/**
 * LLM Logs SQLite Client Module
 *
 * The dedicated singleton connection for the LLM logs database
 * (quilltap-llm-logs.db). This isolates high-churn debug data from the main
 * database so corruption in the logs DB can never threaten characters, chats,
 * messages, or memories.
 *
 * An instance of the shared sibling client (`sibling-client.ts`), which holds
 * the open / retry / degrade / close logic; the logs' particulars are
 * `LLM_LOGS_DATABASE` in `sibling-database.ts` — among them the `regexp` SQL
 * function every connection to this database registers.
 *
 * @module lib/database/backends/sqlite/llm-logs-client
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { SQLiteConfig } from '../../config';
import { createSiblingClient } from './sibling-client';
import { LLM_LOGS_DATABASE, getRawSiblingDatabase, isSiblingDegraded } from './sibling-database';
import { stopLLMLogsPeriodicCheckpoints, runLLMLogsShutdownCheckpoint } from './llm-logs-protection';

const client = createSiblingClient(LLM_LOGS_DATABASE, {
  stopPeriodicCheckpoints: () => stopLLMLogsPeriodicCheckpoints(),
  runShutdownCheckpoint: (db) => runLLMLogsShutdownCheckpoint(db),
});

/**
 * Initialize and return the LLM logs database connection.
 *
 * @param config - SQLite config (path should point to quilltap-llm-logs.db)
 * @returns The database instance, or null if opening failed (degraded mode)
 */
export function getLLMLogsSQLiteClient(config: SQLiteConfig): DatabaseType | null {
  return client.open(config);
}

/**
 * Close the LLM logs database connection.
 *
 * Stops periodic checkpoints, runs a TRUNCATE checkpoint, optimizes, and
 * closes the connection. Never throws.
 *
 * @returns false when the close failed (logged), true otherwise
 */
export function closeLLMLogsSQLiteClient(): boolean {
  return client.close();
}

/**
 * Get the raw LLM logs database instance for backup / protection access.
 *
 * @returns The database handle, or null if not initialized or degraded
 */
export function getRawLLMLogsDatabase(): DatabaseType | null {
  return getRawSiblingDatabase(LLM_LOGS_DATABASE);
}

/**
 * Check whether the LLM logs database is in degraded mode.
 *
 * When degraded, the repository will throw on getCollection() and all
 * safeQuery fallbacks will kick in (returning empty arrays, 0 counts, etc.).
 */
export function isLLMLogsDegraded(): boolean {
  return isSiblingDegraded(LLM_LOGS_DATABASE);
}
