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

/**
 * What differs between the three database files' configuration. Everything
 * else — WAL mode, busy timeout, synchronous, cache size — is read from the
 * same environment variables for all three.
 */
interface DatabaseFileSpec {
  /** The environment variable that overrides where the file lives. */
  pathEnv: 'SQLITE_PATH' | 'SQLITE_LLM_LOGS_PATH' | 'SQLITE_MOUNT_INDEX_PATH';
  /** Where the file lives when that variable is unset or empty. */
  defaultPath: () => string;
  /** The `foreignKeys` setting this database's connections are opened with. */
  foreignKeys: boolean;
}

/**
 * Load one database file's SQLite configuration from the environment.
 */
function loadDatabaseFileConfig(spec: DatabaseFileSpec): SQLiteConfig {
  const dbPath = process.env[spec.pathEnv] || spec.defaultPath();

  // Ensure the parent directory exists
  const dbDir = path.dirname(dbPath);
  ensureDataDirectoryExists(dbDir);

  return SQLiteConfigSchema.parse({
    path: dbPath,
    walMode: process.env.SQLITE_WAL_MODE === 'true',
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
 * Load SQLite configuration from environment
 *
 * Uses SQLITE_PATH env var or the default path. Foreign keys are on unless
 * SQLITE_FOREIGN_KEYS is exactly "false".
 */
export function loadSQLiteConfig(): SQLiteConfig {
  return loadDatabaseFileConfig({
    pathEnv: 'SQLITE_PATH',
    defaultPath: getDefaultSQLitePath,
    foreignKeys: process.env.SQLITE_FOREIGN_KEYS !== 'false',
  });
}

/**
 * Load SQLite configuration for the dedicated LLM logs database.
 *
 * Uses SQLITE_LLM_LOGS_PATH env var or the default path from lib/paths.ts.
 * Same defaults as the main DB except `foreignKeys` is false (the logs DB
 * has no inter-table relationships), whatever SQLITE_FOREIGN_KEYS says.
 *
 * `false` means the connection issues no `foreign_keys` pragma, not that it
 * issues `OFF`: the driver is built with foreign keys on by default, so the
 * logs connection enforces them all the same. See `sibling-client.ts`.
 */
export function loadLLMLogsConfig(): SQLiteConfig {
  return loadDatabaseFileConfig({
    pathEnv: 'SQLITE_LLM_LOGS_PATH',
    defaultPath: getLLMLogsDatabasePath,
    foreignKeys: false,
  });
}

/**
 * Load SQLite configuration for the dedicated mount index database.
 *
 * Uses SQLITE_MOUNT_INDEX_PATH env var or the default path from lib/paths.ts.
 * Same defaults as the main DB — foreign keys are enabled since the mount
 * index has inter-table relationships (chunks → files → mount points),
 * whatever SQLITE_FOREIGN_KEYS says.
 */
export function loadMountIndexConfig(): SQLiteConfig {
  return loadDatabaseFileConfig({
    pathEnv: 'SQLITE_MOUNT_INDEX_PATH',
    defaultPath: getMountIndexDatabasePath,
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
      error: error instanceof Error ? error.message : String(error),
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
