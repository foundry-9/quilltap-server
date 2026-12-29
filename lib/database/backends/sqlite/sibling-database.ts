/**
 * The sibling databases: the mount index and the LLM logs.
 *
 * Both sit beside the main database in their own files so that corruption in
 * one can never threaten characters, chats, messages or memories, and both
 * may run *degraded*: if one cannot be opened, or fails its integrity check,
 * the app carries on without it and its repositories refuse to answer.
 *
 * They are one implementation. This module says what the two are (a
 * {@link SiblingDatabaseSpec} each) and owns their state — the open handle
 * and the degraded flag, kept on `globalThis`. Opening and closing is
 * `sibling-client.ts`; the checkpoints are `database-protection.ts`. The
 * per-database modules (`mount-index-client.ts`, `llm-logs-guard.ts`, …) are
 * instances of those, exported under the names their callers use.
 *
 * Deliberately light: no driver, no logger. The guards and the read-only
 * query connection import it without pulling a connection layer behind them.
 *
 * @module lib/database/backends/sqlite/sibling-database
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { DatabaseProtectionSpec } from './database-protection';
import { LLM_LOGS_CONNECTION, MOUNT_INDEX_CONNECTION, type ConnectionSpec } from './prepare-connection';
import { DatabaseUnavailableError } from '../../repository-errors';

// ============================================================================
// HMR-Safe Global State
// ============================================================================

// Module-local state is lost when the dev server re-runs a file, and is
// duplicated when the same source compiles into more than one server bundle;
// `globalThis` keeps one handle and one flag per database across both. Tests
// assign these names directly; never rename them.
declare global {
  var __quilltapMountIndexDatabase: DatabaseType | undefined;
  var __quilltapMountIndexDegraded: boolean | undefined;
  var __quilltapLLMLogsDatabase: DatabaseType | undefined;
  var __quilltapLLMLogsDegraded: boolean | undefined;
}

// ============================================================================
// The Two Specs
// ============================================================================

/**
 * Everything that differs between the two sibling databases, apart from
 * where the file is and how it is tuned — that is the `SQLiteConfig` each
 * one's loader produces (`loadMountIndexConfig`, `loadLLMLogsConfig`),
 * foreign keys included.
 */
export interface SiblingDatabaseSpec extends ConnectionSpec {
  /** The database's name as it reads inside a log line. */
  readonly label: string;
  /** The same name where it starts a log line or an error message. */
  readonly title: string;
  /** The `module` field on the client's log lines. */
  readonly clientLogModule: string;
  /** The `module` field on the protection log lines. */
  readonly protectionLogModule: string;
  /** The `globalThis` slots this database's state lives in. */
  readonly globals: {
    readonly database: '__quilltapMountIndexDatabase' | '__quilltapLLMLogsDatabase';
    readonly degraded: '__quilltapMountIndexDegraded' | '__quilltapLLMLogsDegraded';
    readonly checkpointInterval: '__quilltapMountIndexCheckpointInterval' | '__quilltapLLMLogsCheckpointInterval';
  };
}

/** The mount index: document stores, their files, chunks and blobs. */
export const MOUNT_INDEX_DATABASE: SiblingDatabaseSpec = {
  label: 'mount index',
  title: 'Mount index',
  clientLogModule: 'database:mount-index-client',
  protectionLogModule: 'database:mount-index-protection',
  globals: {
    database: '__quilltapMountIndexDatabase',
    degraded: '__quilltapMountIndexDegraded',
    checkpointInterval: '__quilltapMountIndexCheckpointInterval',
  },
  ...MOUNT_INDEX_CONNECTION,
};

/** The LLM logs: `llm_logs` and the characters' `log_entries`. */
export const LLM_LOGS_DATABASE: SiblingDatabaseSpec = {
  label: 'LLM logs',
  title: 'LLM logs',
  clientLogModule: 'database:llm-logs-client',
  protectionLogModule: 'database:llm-logs-protection',
  globals: {
    database: '__quilltapLLMLogsDatabase',
    degraded: '__quilltapLLMLogsDegraded',
    checkpointInterval: '__quilltapLLMLogsCheckpointInterval',
  },
  // `log_grep` and `run_sql` search `log_entries` with REGEXP.
  ...LLM_LOGS_CONNECTION,
};

const SIBLING_DATABASES: readonly SiblingDatabaseSpec[] = [MOUNT_INDEX_DATABASE, LLM_LOGS_DATABASE];

// ============================================================================
// State
// ============================================================================

/**
 * The sibling's open handle — read-write in the parent, read-only in the job
 * child — or null when it is not open (never initialized, closed, or failed
 * to open).
 */
export function getRawSiblingDatabase(spec: SiblingDatabaseSpec): DatabaseType | null {
  return globalThis[spec.globals.database] ?? null;
}

/** Record the sibling's open handle, or forget it with `undefined`. */
export function setSiblingDatabase(spec: SiblingDatabaseSpec, db: DatabaseType | undefined): void {
  globalThis[spec.globals.database] = db;
}

/**
 * Whether the sibling is in degraded mode. When it is, its repositories
 * throw rather than answer and every `safeQuery` fallback takes over.
 */
export function isSiblingDegraded(spec: SiblingDatabaseSpec): boolean {
  return globalThis[spec.globals.degraded] ?? false;
}

/**
 * Set or clear the sibling's degraded flag. Set when it cannot be opened or
 * fails its integrity check; cleared only by a successful open.
 */
export function setSiblingDegraded(spec: SiblingDatabaseSpec, degraded: boolean): void {
  globalThis[spec.globals.degraded] = degraded;
}

/**
 * The sibling whose handle this is, or null when it is neither's
 * (the main database, a migration's connection, a test's).
 */
export function siblingSpecForHandle(db: DatabaseType): SiblingDatabaseSpec | null {
  return SIBLING_DATABASES.find((spec) => getRawSiblingDatabase(spec) === db) ?? null;
}

// ============================================================================
// Protection
// ============================================================================

/**
 * The protection spec for a sibling. A failed integrity check is reported
 * here, to the owner of the degraded flag, rather than the protection code
 * reaching for the flag itself.
 */
export function siblingProtectionSpec(spec: SiblingDatabaseSpec): DatabaseProtectionSpec {
  return {
    logModule: spec.protectionLogModule,
    label: spec.label,
    intervalKey: spec.globals.checkpointInterval,
    onIntegrityFailure: () => setSiblingDegraded(spec, true),
  };
}

// ============================================================================
// Guard
// ============================================================================

/**
 * Return a sibling's raw connection, or throw when the sibling is degraded
 * or was never initialized. A degraded database is a known-partial one, and
 * the danger is that it still answers: the check comes before the handle is
 * even looked at.
 *
 * The two accessors are passed in, from the sibling's client module, because
 * that module is the seam its repositories' tests replace.
 */
export function requireSiblingDatabase(
  spec: SiblingDatabaseSpec,
  isDegraded: () => boolean,
  getRaw: () => DatabaseType | null,
): DatabaseType {
  if (isDegraded()) {
    throw new DatabaseUnavailableError(`${spec.title} database is in degraded mode`);
  }

  const db = getRaw();
  if (!db) {
    throw new DatabaseUnavailableError(`${spec.title} database not initialized`);
  }

  return db;
}
