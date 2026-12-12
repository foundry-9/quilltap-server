/**
 * Database Configuration Module
 *
 * Handles configuration for the database abstraction layer,
 * including backend selection, connection settings, and path defaults.
 */

import { z } from 'zod';
import { logger } from '@/lib/logger';
import path from 'path';
import fs from 'fs';
import {
  getDataDir,
  getSQLiteDatabasePath,
  getLLMLogsDatabasePath,
  getMountIndexDatabasePath,
  isDockerEnvironment,
} from '@/lib/paths';
import { getErrorMessage } from '@/lib/error-utils';

// ============================================================================
// Configuration Schema
// ============================================================================

/**
 * Database backend type
 */
export const DatabaseBackendTypeSchema = z.enum(['sqlite']);
export type DatabaseBackendType = z.infer<typeof DatabaseBackendTypeSchema>;

/**
 * SQLite-specific configuration
 */
export const SQLiteConfigSchema = z.object({
  /** Path to the SQLite database file */
  path: z.string().min(1),
  /**
   * Enable WAL (Write-Ahead Logging) mode.
   *
   * Defaults to false. WAL keeps a separate `.db-wal` (and `.db-shm`) file
   * alongside the main database; if those files sync to a cloud provider
   * (iCloud Drive, Dropbox, OneDrive, Google Drive) out of order with the
   * main `.db`, the database can become corrupt or lose recent writes. Since
   * many users put their Quilltap data directory inside a synced folder,
   * single-file journal modes are the safe default.
   *
   * Set the SQLITE_WAL_MODE=true env var to opt back into WAL — appropriate
   * when the data directory lives on a fast local SSD that is not synced.
   */
  walMode: z.boolean().default(false),
  /** Busy timeout in milliseconds */
  busyTimeout: z.int().positive().default(5000),
  /** Enable foreign key constraints */
  foreignKeys: z.boolean().default(true),
  /**
   * Journal mode used when walMode is false.
   *
   * `truncate` keeps the rollback journal in a single auxiliary file that
   * is truncated to zero on each commit, avoiding the multi-file sync
   * hazard of WAL while staying faster than `delete` on most filesystems.
   */
  journalMode: z.enum(['delete', 'truncate', 'persist', 'memory', 'off']).default('truncate'),
  /** Synchronous mode */
  synchronous: z.enum(['off', 'normal', 'full', 'extra']).default('full'),
  /** Cache size in KB (negative for KB, positive for pages) */
  cacheSize: z.int().default(-64000), // 64MB
});
export type SQLiteConfig = z.infer<typeof SQLiteConfigSchema>;


/**
 * Complete database configuration
 */
export const DatabaseConfigSchema = z.object({
  /** Which backend to use */
  backend: DatabaseBackendTypeSchema,
  /** SQLite configuration (required) */
  sqlite: SQLiteConfigSchema,
}).refine(
  (data) => {
    if (!data.sqlite) {
      return false;
    }
    return true;
  },
  {
      error: 'SQLite configuration must be provided'
}
);
export type DatabaseConfig = z.infer<typeof DatabaseConfigSchema>;

// ============================================================================
// Path Resolution
// ============================================================================

/**
 * Get the default data directory based on environment
 *
 * Uses centralized path resolution from lib/paths.ts which provides:
 * - Platform-specific defaults (Linux: ~/.quilltap, macOS: ~/Library/Application Support/Quilltap, etc.)
 * - QUILLTAP_DATA_DIR environment variable override
 * - Docker detection (/app/quilltap/data)
 */
export function getDefaultDataDirectory(): string {
  return getDataDir();
}

/**
 * Get the default SQLite database path
 *
 * Uses centralized path resolution from lib/paths.ts
 */
export function getDefaultSQLitePath(): string {
  return getSQLiteDatabasePath();
}

/**
 * Ensure the data directory exists
 */
export function ensureDataDirectoryExists(dataDir?: string): void {
  const dir = dataDir || getDefaultDataDirectory();
  if (!fs.existsSync(dir)) {
    logger.info('Creating data directory', { path: dir });
    fs.mkdirSync(dir, { recursive: true });
  }
}

// ============================================================================
// Environment Variable Loading
// ============================================================================

/**
 * Detect the appropriate backend based on environment variables
 * Always returns 'sqlite' as MongoDB support has been removed.
 */
export function detectBackend(): DatabaseBackendType {
  return 'sqlite';
}

// ============================================================================
// Retired per-file path overrides (#405)
// ============================================================================

/**
 * The three variables that once moved a single database file. Only the
 * server's own connections ever honoured them: migrations, encryption
 * conversion, the Almanack, the instance lock, the backups and the CLI all
 * used the files in the data directory, so a moved file was half-served.
 * `QUILLTAP_DATA_DIR` (or `--data-dir` / `--instance`) is the one way to put
 * the data somewhere else; these are now refused rather than ignored, because
 * ignoring them would boot a new, empty database at the default location.
 */
const RETIRED_PATH_OVERRIDES = [
  { env: 'SQLITE_PATH', defaultPath: getSQLiteDatabasePath },
  { env: 'SQLITE_LLM_LOGS_PATH', defaultPath: getLLMLogsDatabasePath },
  { env: 'SQLITE_MOUNT_INDEX_PATH', defaultPath: getMountIndexDatabasePath },
] as const;

/** One retired variable that names somewhere other than its database's default file. */
export interface RetiredPathOverride {
  env: (typeof RETIRED_PATH_OVERRIDES)[number]['env'];
  /** What the variable is set to. */
  value: string;
  /** Where that database lives: in the data directory. */
  defaultPath: string;
}

/**
 * Thrown when a retired per-file path variable points away from the data
 * directory. The message tells the operator how to move the data instead.
 */
export class RetiredDatabasePathOverrideError extends Error {
  constructor(public readonly overrides: RetiredPathOverride[]) {
    super(describeRetiredOverrides(overrides));
    this.name = 'RetiredDatabasePathOverrideError';
  }
}

function describeRetiredOverrides(overrides: RetiredPathOverride[]): string {
  const names = overrides.map((o) => o.env).join(', ');
  const settings = overrides
    .map((o) => `${o.env}=${o.value} (this instance expects ${o.defaultPath})`)
    .join('; ');
  return (
    `Quilltap will not start: ${names} ${overrides.length === 1 ? 'is' : 'are'} no longer supported, ` +
    `and starting anyway would open a new, empty database in ${getDataDir()}. Found: ${settings}. ` +
    `Either move each file to the path in parentheses, or move the whole instance (its data, files ` +
    `and logs folders) to one directory and point QUILLTAP_DATA_DIR (or --data-dir, or --instance) at it. ` +
    `Then unset ${names} and start Quilltap again.`
  );
}

/** Retired variables already warned about in this process. */
const warnedRetiredOverrides = new Set<string>();

/** Whether two paths name the same file, however each is spelled. */
function samePath(a: string, b: string): boolean {
  return path.resolve(a) === path.resolve(b);
}

/**
 * Refuse a retired per-file path variable that points anywhere but its
 * database's file in the data directory. Startup calls this before anything
 * opens a database, and every config loader calls it, so nothing behind a
 * refused start can open an empty database at the default path either.
 *
 * A variable set to exactly the default path changes nothing, so it is
 * accepted with a deprecation warning (once per variable per process). Empty
 * counts as unset, as it always did.
 *
 * @throws {RetiredDatabasePathOverrideError} naming every offending variable
 */
export function assertNoRetiredDatabasePathOverrides(): void {
  const refused: RetiredPathOverride[] = [];

  for (const { env, defaultPath } of RETIRED_PATH_OVERRIDES) {
    const value = process.env[env];
    if (!value) continue;

    const expected = defaultPath();
    if (samePath(value, expected)) {
      if (!warnedRetiredOverrides.has(env)) {
        warnedRetiredOverrides.add(env);
        logger.warn(`${env} is no longer supported; it names the default location, so it changes nothing. Remove it`, {
          env,
          value,
          relocateWith: 'QUILLTAP_DATA_DIR',
        });
      }
      continue;
    }
    refused.push({ env, value, defaultPath: expected });
  }

  if (refused.length > 0) {
    const error = new RetiredDatabasePathOverrideError(refused);
    logger.error('Refusing to open the databases: a retired database path variable is set', {
      overrides: refused,
      dataDir: getDataDir(),
    });
    throw error;
  }

  logger.debug('No retired database path variables point away from the data directory');
}

/**
 * The journal settings every Quilltap connection that writes uses, whichever
 * file it opens: WAL only when SQLITE_WAL_MODE is exactly "true", otherwise
 * the schema's single-file default. Read by the three file loaders below and
 * by the migration layer, through `applyJournalMode`
 * (`lib/database/backends/sqlite/journal-mode.ts`), which opens its own
 * connections without a full file config.
 */
export function loadJournalSettings(): Pick<SQLiteConfig, 'walMode' | 'journalMode'> {
  return SQLiteConfigSchema.pick({ walMode: true, journalMode: true }).parse({
    walMode: process.env.SQLITE_WAL_MODE === 'true',
  });
}

/**
 * What differs between the three database files' configuration. Everything
 * else — WAL mode, busy timeout, synchronous, cache size — is read from the
 * same environment variables for all three.
 */
interface DatabaseFileSpec {
  /** The file, in the data directory (`lib/paths.ts`): the only place it lives. */
  path: () => string;
  /** The `foreignKeys` setting this database's connections are opened with. */
  foreignKeys: boolean;
}

/**
 * Load one database file's SQLite configuration from the environment.
 *
 * @throws {RetiredDatabasePathOverrideError} when a retired path variable
 *   points away from the data directory
 */
function loadDatabaseFileConfig(spec: DatabaseFileSpec): SQLiteConfig {
  assertNoRetiredDatabasePathOverrides();
  const dbPath = spec.path();

  // Ensure the parent directory exists
  const dbDir = path.dirname(dbPath);
  ensureDataDirectoryExists(dbDir);

  return SQLiteConfigSchema.parse({
    path: dbPath,
    ...loadJournalSettings(),
    busyTimeout: process.env.SQLITE_BUSY_TIMEOUT
      ? parseInt(process.env.SQLITE_BUSY_TIMEOUT, 10)
      : undefined,
    foreignKeys: spec.foreignKeys,
    synchronous: process.env.SQLITE_SYNCHRONOUS || undefined,
    cacheSize: process.env.SQLITE_CACHE_SIZE
      ? parseInt(process.env.SQLITE_CACHE_SIZE, 10)
      : undefined,
  });
}

/**
 * Load SQLite configuration for the main database: `<data dir>/quilltap.db`.
 * Foreign keys are on unless SQLITE_FOREIGN_KEYS is exactly "false".
 */
export function loadSQLiteConfig(): SQLiteConfig {
  return loadDatabaseFileConfig({
    path: getDefaultSQLitePath,
    foreignKeys: process.env.SQLITE_FOREIGN_KEYS !== 'false',
  });
}

/**
 * Load SQLite configuration for the dedicated LLM logs database:
 * `<data dir>/quilltap-llm-logs.db`.
 *
 * Same defaults as the main DB except `foreignKeys` is false (the logs DB
 * has no inter-table relationships), whatever SQLITE_FOREIGN_KEYS says.
 *
 * `false` means the connection issues no `foreign_keys` pragma, not that it
 * issues `OFF`: the driver is built with foreign keys on by default, so the
 * logs connection enforces them all the same. See `sibling-client.ts`.
 */
export function loadLLMLogsConfig(): SQLiteConfig {
  return loadDatabaseFileConfig({
    path: getLLMLogsDatabasePath,
    foreignKeys: false,
  });
}

/**
 * Load SQLite configuration for the dedicated mount index database:
 * `<data dir>/quilltap-mount-index.db`.
 *
 * Same defaults as the main DB — foreign keys are enabled since the mount
 * index has inter-table relationships (chunks → files → mount points),
 * whatever SQLITE_FOREIGN_KEYS says.
 */
export function loadMountIndexConfig(): SQLiteConfig {
  return loadDatabaseFileConfig({
    path: getMountIndexDatabasePath,
    foreignKeys: true,
  });
}

/**
 * Load complete database configuration from environment
 */
export function loadDatabaseConfig(): DatabaseConfig {
  const backend = detectBackend();

  logger.info('Detected database backend', { backend });

  const config: DatabaseConfig = {
    backend,
    sqlite: loadSQLiteConfig(),
  };

  // Validate the complete configuration
  const validated = DatabaseConfigSchema.parse(config);

  // Log configuration
  logger.info('Database configuration loaded', {
    backend: 'sqlite',
    path: validated.sqlite.path,
    walMode: validated.sqlite.walMode,
  });

  return validated;
}

// ============================================================================
// Singleton Configuration
// ============================================================================

let cachedConfig: DatabaseConfig | null = null;

/**
 * Get the database configuration (cached)
 */
export function getDatabaseConfig(): DatabaseConfig {
  if (!cachedConfig) {
    cachedConfig = loadDatabaseConfig();
  }
  return cachedConfig;
}

/**
 * Reset the cached configuration (for testing)
 */
export function resetDatabaseConfig(): void {
  cachedConfig = null;
}

/**
 * Override the database configuration (for testing)
 */
export function setDatabaseConfig(config: DatabaseConfig): void {
  cachedConfig = DatabaseConfigSchema.parse(config);
}

// ============================================================================
// Validation Helpers
// ============================================================================

/**
 * Validate that the current configuration is ready for use
 */
export function validateDatabaseReady(): { ready: boolean; error?: string } {
  try {
    const config = getDatabaseConfig();
    const dbPath = config.sqlite.path;
    const dbDir = path.dirname(dbPath);

    // Check if directory is writable
    try {
      fs.accessSync(dbDir, fs.constants.W_OK);
    } catch {
      return {
        ready: false,
        error: `SQLite data directory is not writable: ${dbDir}`,
      };
    }

    return { ready: true };
  } catch (error) {
    return {
      ready: false,
      error: getErrorMessage(error),
    };
  }
}

// ============================================================================
// Feature Checks
// ============================================================================

/**
 * Check if the current backend supports a specific feature
 */
export function backendSupports(feature: 'vectorSearch' | 'changeStreams' | 'aggregation'): boolean {
  switch (feature) {
    case 'vectorSearch':
      return false; // Not supported natively in SQLite
    case 'changeStreams':
      return false; // Not supported in SQLite
    case 'aggregation':
      return false; // No pipeline support in SQLite (use SQL)
    default:
      return false;
  }
}
