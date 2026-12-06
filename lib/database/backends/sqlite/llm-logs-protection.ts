/**
 * LLM Logs Database Protection Module
 *
 * Integrity checking, periodic WAL checkpoints, and the shutdown and
 * pre-backup checkpoints for quilltap-llm-logs.db: an instance of the shared
 * protection module (`database-protection.ts`).
 *
 * If the integrity check fails, the logs database is marked degraded instead
 * of blocking startup — the main database is never affected.
 *
 * @module lib/database/backends/sqlite/llm-logs-protection
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import { createDatabaseProtection } from './database-protection';
import { LLM_LOGS_DATABASE, siblingProtectionSpec } from './sibling-database';

const protection = createDatabaseProtection(siblingProtectionSpec(LLM_LOGS_DATABASE));

/**
 * Run a quick integrity check on the LLM logs database. A failure marks the
 * logs database degraded, so the repository layer stops using it.
 *
 * @returns true if integrity check passes, false on failure or error
 */
export function runLLMLogsIntegrityCheck(db: DatabaseType): boolean {
  return protection.runIntegrityCheck(db);
}

/** Start periodic PASSIVE WAL checkpoints on the LLM logs database. */
export function startLLMLogsPeriodicCheckpoints(db: DatabaseType): void {
  protection.startPeriodicCheckpoints(db);
}

/** Stop periodic WAL checkpoints for the LLM logs database. */
export function stopLLMLogsPeriodicCheckpoints(): void {
  protection.stopPeriodicCheckpoints();
}

/** Run a TRUNCATE WAL checkpoint on the LLM logs database for clean shutdown. Never throws. */
export function runLLMLogsShutdownCheckpoint(db: DatabaseType): void {
  protection.runShutdownCheckpoint(db);
}

/** Run a PASSIVE WAL checkpoint on the LLM logs database before backups. Never throws. */
export function runLLMLogsBackupCheckpoint(db: DatabaseType): void {
  protection.runBackupCheckpoint(db);
}
