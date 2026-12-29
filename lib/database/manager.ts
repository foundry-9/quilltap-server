/**
 * Database Manager
 *
 * Singleton orchestrator for the database abstraction layer.
 * Handles backend initialization, collection management, and provides
 * the main entry point for database operations.
 */

import { z } from 'zod';
import { DatabaseBackend, DatabaseCollection, DatabaseCapabilities } from './interfaces';
import { getDatabaseConfig, DatabaseBackendType } from './config';
import { createSQLiteBackend, SQLiteBackend } from './backends/sqlite';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import { DatabaseUnavailableError } from './repository-errors';

// ============================================================================
// Global State Persistence
// ============================================================================

// Extend globalThis type for our database manager state
// This ensures state persists across dev-server module reloads
declare global {
  var __quilltapDatabaseBackend: DatabaseBackend | undefined;
  var __quilltapDatabaseInitPromise: Promise<DatabaseBackend> | undefined;
  var __quilltapDatabaseInitialized: boolean | undefined;
}

/**
 * Get database backend from global state
 */
function getDatabaseBackend(): DatabaseBackend | null {
  return global.__quilltapDatabaseBackend ?? null;
}

/**
 * Set database backend in global state
 */
function setDatabaseBackend(backend: DatabaseBackend | null): void {
  global.__quilltapDatabaseBackend = backend ?? undefined;
}

/**
 * Get initialization promise from global state
 */
function getInitPromise(): Promise<DatabaseBackend> | null {
  return global.__quilltapDatabaseInitPromise ?? null;
}

/**
 * Set initialization promise in global state
 */
function setInitPromise(promise: Promise<DatabaseBackend> | null): void {
  global.__quilltapDatabaseInitPromise = promise ?? undefined;
}

/**
 * Check if database is initialized (from global state)
 */
function isDbInitialized(): boolean {
  return global.__quilltapDatabaseInitialized ?? false;
}

/**
 * Set initialization status in global state
 */
function setDbInitialized(initialized: boolean): void {
  global.__quilltapDatabaseInitialized = initialized;
}

// ============================================================================
// Backend Factory
// ============================================================================

/**
 * Create the SQLite backend
 */
async function createBackend(backendType: DatabaseBackendType): Promise<DatabaseBackend> {
  logger.info('Creating database backend', { type: backendType });

  if (backendType === 'sqlite') {
    return createSQLiteBackend();
  }

  throw new Error(`Unknown database backend: ${backendType}`);
}

// ============================================================================
// Initialization
// ============================================================================

/**
 * Initialize the database backend
 * This is idempotent - calling multiple times returns the same backend
 */
export async function initializeDatabase(): Promise<DatabaseBackend> {
  // Return existing backend if already initialized
  const existingBackend = getDatabaseBackend();
  if (isDbInitialized() && existingBackend) {
    return existingBackend;
  }

  // Return existing promise if initialization is in progress
  const existingPromise = getInitPromise();
  if (existingPromise) {
    return existingPromise;
  }

  // Start initialization
  const initPromise = (async () => {
    try {
      const config = getDatabaseConfig();
      const backend = await createBackend(config.backend);

      // Register known BLOB columns before exposing the backend.
      // This ensures all collections created via getCollection() will
      // correctly serialize/deserialize Float32 embeddings as BLOBs,
      // regardless of which repository is accessed first.
      if (backend instanceof SQLiteBackend) {
        backend.registerBlobColumns('memories', ['embedding']);
        backend.registerBlobColumns('conversation_chunks', ['embedding']);
        // The rendered interchange text is a second copy of the transcript
        // and is never SQL-searched — only fetched by id/chatId or ranked by
        // embedding similarity. Raw SQL that measures or reads it must go
        // through qt_text(); see reconcile-conversation-rendering.ts.
        backend.registerCompressedColumns('conversation_chunks', ['content']);
        backend.registerBlobColumns('help_docs', ['embedding']);
        backend.registerBlobColumns('help_doc_chunks', ['embedding']);
        // The transcript itself — the largest text in the schema. `content`
        // is the one column here that is SQL-searched, and only became safe
        // to compress once `create-chat-message-fts-v1` replaced the LIKE
        // scan with an FTS5 index that tokenizes through qt_text(). Raw SQL
        // that reads inside any of the three must wrap it in qt_text();
        // see lib/database/backends/sqlite/chat-message-fts.ts. The fourth
        // column `compress-chat-message-text-v1` compressed, `context`, held
        // only the retired `context-summary` rows, which
        // `delete-context-summary-rows-v1` removed: it stays in the table,
        // empty, and is neither registered nor written.
        backend.registerCompressedColumns('chat_messages', [
          'content',
          'opaqueContent',
          'description',
        ]);
      }

      setDatabaseBackend(backend);
      setDbInitialized(true);

      logger.info('Database backend initialized', {
        type: backend.type,
        capabilities: backend.capabilities,
      });

      return backend;
    } catch (error) {
      logger.error('Failed to initialize database backend', {
        error: getErrorMessage(error),
      });
      throw error;
    } finally {
      setInitPromise(null);
    }
  })();

  setInitPromise(initPromise);
  return initPromise;
}

/**
 * Get the initialized database backend
 * Throws if not initialized - use initializeDatabase() first
 */
export function getDatabase(): DatabaseBackend {
  const backend = getDatabaseBackend();
  if (!isDbInitialized() || !backend) {
    throw new DatabaseUnavailableError('Database not initialized. Call initializeDatabase() first.');
  }
  return backend;
}

/**
 * Get the database backend, initializing if necessary
 * This is the recommended way to get the database in most cases
 *
 * @throws DatabaseUnavailableError when it cannot be opened, whatever the
 *   reason, so that a read through it is a failed read and not a mistake in
 *   the code
 */
export async function getDatabaseAsync(): Promise<DatabaseBackend> {
  const backend = getDatabaseBackend();
  if (isDbInitialized() && backend) {
    return backend;
  }
  try {
    return await initializeDatabase();
  } catch (error) {
    throw new DatabaseUnavailableError(getErrorMessage(error), { cause: error });
  }
}

// ============================================================================
// Suspend / Resume
// ============================================================================

/**
 * Close every live database handle while keeping the backend instance cached.
 *
 * This is the chokepoint for any code that needs the database *files* to sit
 * untouched for a moment — first-run encryption conversion, auto-lock — and
 * then wants the app to keep working afterwards. It exists because closing a
 * client out-of-band (calling `closeSQLiteClient()` directly) leaves the
 * backend holding a shut handle and the manager handing that backend out
 * forever, which wedges every repository call until the process restarts
 * (bug 64).
 *
 * Deliberately *keeps* the cached backend rather than dropping it the way
 * `closeDatabase()` does. Repositories remember, per instance, that they have
 * already run `ensureCollection` for their table; the resulting JSON / array /
 * boolean column maps live on the backend. Swapping in a fresh backend would
 * leave those maps empty for every already-initialized repository, and their
 * structured columns would silently start round-tripping as raw strings.
 * Same instance in, same instance out — only the handles are recycled.
 *
 * The instance lock is NOT released, and its heartbeat keeps beating: the
 * process is still running and still owns the data directory. A locked
 * instance that gave up its lock let a second Quilltap claim the directory,
 * and open and migrate the databases, beside it (#422). Only `closeDatabase()`
 * and the process teardown release the lock.
 *
 * Pair every call with `resumeDatabase()` when `suspended` is true.
 *
 * `closeFailures` names any database whose close failed. Its handle was let
 * go of but may still be open on the file, so a caller about to replace the
 * files (encryption conversion) must not: a write through that handle would
 * land in the replaced file and be lost. The close itself never throws, so the
 * process teardown that shares it always runs to the end.
 */
export async function suspendDatabase(): Promise<DatabaseSuspension> {
  const backend = getDatabaseBackend();
  if (!backend) {
    logger.debug('No database backend to suspend');
    return { suspended: false, closeFailures: [] };
  }

  // A suspend is a pause, not an exit: the instance lock and its heartbeat
  // stay, so no other Quilltap can claim the data directory while this
  // process sits locked (#422).
  logger.debug('Suspending the database: closing the handles, keeping the instance lock');
  const { closeFailures } = await backend.disconnect({ keepInstanceLock: true });
  if (closeFailures.length > 0) {
    logger.warn('Database suspended, but not every database closed cleanly', { closeFailures });
  } else {
    logger.info('Database suspended (backend retained, instance lock kept)');
  }
  return { suspended: true, closeFailures };
}

/** What `suspendDatabase()` did. */
export interface DatabaseSuspension {
  /** A backend was cached and its handles closed; pair with `resumeDatabase()`. */
  suspended: boolean;
  /** Databases whose close failed; their files must not be replaced until a restart. */
  closeFailures: string[];
}

/**
 * Reopen the handles closed by `suspendDatabase()`. The backend's `connect()`
 * takes the instance lock again, which for the record this process kept
 * through the suspend is a re-entry of its own lock, never a refusal.
 *
 * Returns null when no backend was cached — the caller never suspended one,
 * so normal lazy initialization still applies and forcing it here would race
 * whatever startup path owns it.
 */
export async function resumeDatabase(): Promise<DatabaseBackend | null> {
  const backend = getDatabaseBackend();
  if (!backend) {
    return null;
  }

  logger.debug('Resuming the database: reopening the handles under the instance lock this process kept');
  await backend.connect();
  setDbInitialized(true);
  logger.info('Database resumed');
  return backend;
}

// ============================================================================
// Shutdown
// ============================================================================

/**
 * Close the database connection and clean up
 */
export async function closeDatabase(): Promise<void> {
  const backend = getDatabaseBackend();
  if (!backend) {
    return;
  }

  try {
    await backend.disconnect();
    setDatabaseBackend(null);
    setDbInitialized(false);
    setInitPromise(null);

    logger.info('Database connection closed');
  } catch (error) {
    logger.error('Error closing database connection', {
      error: getErrorMessage(error),
    });
    throw error;
  }
}

// ============================================================================
// Collection Access
// ============================================================================

/**
 * Get a collection from the database
 * Initializes the database if not already initialized
 */
export async function getCollection<T = unknown>(name: string): Promise<DatabaseCollection<T>> {
  const backend = await getDatabaseAsync();
  return backend.getCollection<T>(name);
}

/**
 * Ensure a collection exists with the specified schema
 */
export async function ensureCollection(name: string, schema: z.ZodType): Promise<void> {
  const backend = await getDatabaseAsync();
  await backend.ensureCollection(name, schema);
}

/**
 * Register columns that should be stored/hydrated as Float32 BLOBs.
 * Must be called before using getCollection for the table.
 */
export async function registerBlobColumns(tableName: string, columns: string[]): Promise<void> {
  const backend = await getDatabaseAsync();
  if (backend instanceof SQLiteBackend) {
    backend.registerBlobColumns(tableName, columns);
  }
}

// ============================================================================
// Capabilities
// ============================================================================

/**
 * Get the current backend type
 */
export function getBackendType(): DatabaseBackendType | null {
  return getDatabaseBackend()?.type || null;
}

/**
 * Check if the current backend supports a specific capability
 */
export function supportsCapability(capability: keyof DatabaseCapabilities): boolean {
  const backend = getDatabaseBackend();
  if (!backend) {
    return false;
  }
  return Boolean(backend.capabilities[capability]);
}

// ============================================================================
// Raw Query Access
// ============================================================================

/**
 * Execute a raw query on the database
 * Use with caution - this bypasses the abstraction layer
 */
export async function rawQuery<R = unknown>(query: string, params?: unknown[]): Promise<R> {
  const backend = await getDatabaseAsync();
  return backend.rawQuery<R>(query, params);
}

// ============================================================================
// Transaction Support
// ============================================================================

/**
 * Execute a function within a transaction
 */
export async function withTransaction<T>(
  fn: (getCollection: <C>(name: string) => DatabaseCollection<C>) => Promise<T>
): Promise<T> {
  const backend = await getDatabaseAsync();

  if (!backend.beginTransaction) {
    // Backend doesn't support transactions, run without
    logger.warn('Backend does not support transactions, running without');
    return fn(<C>(name: string) => backend.getCollection<C>(name));
  }

  const transaction = await backend.beginTransaction();

  try {
    const result = await fn(<C>(name: string) => transaction.getCollection<C>(name));
    await transaction.commit();
    return result;
  } catch (error) {
    await transaction.rollback();
    throw error;
  }
}

// ============================================================================
// Testing Support
// ============================================================================

/**
 * Reset the database manager (for testing only)
 */
export function _resetForTesting(): void {
  setDatabaseBackend(null);
  setInitPromise(null);
  setDbInitialized(false);
}
