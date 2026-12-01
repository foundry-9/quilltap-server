# Database Abstraction Layer

This document describes Quilltap's SQLite-based data storage and the database abstraction layer that supports it.

## Overview

Quilltap uses **SQLite** as its database backend. SQLite provides:
- Lightweight embedded database with zero external dependencies
- Single-file storage for easy deployment and backup
- ACID transactions and reliable data persistence
- Full query support through the abstraction layer

## Encryption

All databases are encrypted at rest with **ChaCha20-Poly1305** (the default cipher of SQLite3 Multiple Ciphers) via the `better-sqlite3-multiple-ciphers` package. The encryption key (pepper) is managed through `.dbkey` files in the data directory. For full details on the encryption architecture, key management, startup lifecycle, and API endpoints, see [Database Encryption](DATABASE_ENCRYPTION.md).

## Configuration

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `SQLITE_PATH` | Path to main SQLite database file | `~/.quilltap/data/quilltap.db` or `/app/quilltap/data/quilltap.db` (Docker) |
| `SQLITE_LLM_LOGS_PATH` | Path to LLM logs database file | `~/.quilltap/data/quilltap-llm-logs.db` |
| `SQLITE_WAL_MODE` | Enable WAL mode for SQLite | `true` |
| `SQLITE_BUSY_TIMEOUT` | Maximum wait time for database locks (milliseconds) | `5000` |
| `ENCRYPTION_MASTER_PEPPER` | Database encryption key (base64, auto-managed via `.dbkey` file) | Auto-provisioned |

> **Note:** SQLite is the only supported database backend. The `ENCRYPTION_MASTER_PEPPER` environment variable is normally managed automatically by the `.dbkey` file system — see [Database Encryption](DATABASE_ENCRYPTION.md) for details.

## Docker Deployment

Run Quilltap with a persistent data volume:
```bash
docker run -d --name quilltap -p 3000:3000 -v /path/to/data:/app/quilltap foundry9/quilltap
```

The SQLite database is stored at `/app/quilltap/data/quilltap.db` inside the container.

## Architecture

### Directory Structure

```
lib/database/
├── index.ts                 # Main exports
├── interfaces.ts           # Core type definitions
├── config.ts               # Configuration management
├── manager.ts              # Backend orchestration
├── schema-translator.ts    # Zod to SQL conversion
├── backends/
│   └── sqlite/
│       ├── index.ts
│       ├── backend.ts            # SQLite backend implementation
│       ├── client.ts             # Main DB better-sqlite3 singleton
│       ├── sibling-database.ts   # Mount index + LLM logs specs and their globalThis state
│       ├── sibling-client.ts     # createSiblingClient: open / retry / degrade / close for both siblings
│       ├── prepare-connection.ts # prepareConnection: key, SQL functions, verify probe
│       ├── database-protection.ts # createDatabaseProtection: integrity check + checkpoints, all three DBs
│       ├── llm-logs-client.ts    # LLM logs connection (instance of sibling-client)
│       ├── mount-index-client.ts # Mount index connection (instance of sibling-client)
│       ├── llm-logs-guard.ts     # requireLLMLogsDb (over sibling-database)
│       ├── mount-index-guard.ts  # requireMountIndexDb (over sibling-database)
│       ├── protection.ts         # Main DB protection (instance of database-protection)
│       ├── llm-logs-protection.ts # LLM logs protection (instance of database-protection)
│       ├── mount-index-protection.ts # Mount index protection (instance of database-protection)
│       ├── readonly-query-client.ts # Read-only connections for run_sql
│       ├── physical-backup.ts    # Hot backups for all three databases
│       ├── json-columns.ts       # JSON utilities
│       └── query-translator.ts   # Query conversion
└── repositories/
    ├── base.repository.ts          # Abstract base class (main database)
    └── dedicated-db.repository.ts  # Base for tables in the mount-index / LLM-logs databases
```

### Key Interfaces

#### DatabaseBackend

The main interface that all backends implement:

```typescript
interface DatabaseBackend {
  readonly type: 'sqlite';
  readonly capabilities: DatabaseCapabilities;
  readonly state: ConnectionState;

  connect(): Promise<void>;
  disconnect(): Promise<void>;
  isConnected(): Promise<boolean>;
  getCollection<T>(name: string): DatabaseCollection<T>;
  ensureCollection(name: string, schema: z.ZodSchema): Promise<void>;
  healthCheck(): Promise<HealthCheckResult>;
}
```

#### DatabaseCollection

Represents an SQLite table:

```typescript
interface DatabaseCollection<T> {
  findOne(filter: QueryFilter, options?: QueryOptions): Promise<T | null>;
  find(filter: QueryFilter, options?: QueryOptions): Promise<T[]>;
  insertOne(document: T): Promise<InsertResult>;
  updateOne(filter: QueryFilter, update: UpdateSpec<T>): Promise<UpdateResult>;
  deleteOne(filter: QueryFilter): Promise<DeleteResult>;
  countDocuments(filter?: QueryFilter): Promise<number>;
}
```

### SQLite Capabilities

SQLite provides the following capabilities for Quilltap:

| Capability | Support |
|-----------|---------|
| Transactions | ✅ |
| JSON Fields | ✅ (via JSON1 extension) |
| Array Operations | ✅ (application layer) |
| Text Search | ✅ (via FTS5) |
| Nested Field Queries | ✅ (via json_extract) |
| ACID Compliance | ✅ |
| Concurrent Reads | ✅ (WAL mode) |

## Usage

### Initializing the Database

```typescript
import { initializeDatabase, getCollection } from '@/lib/database';

// Initialize on startup
await initializeDatabase();

// Get a collection
const collection = await getCollection<Character>('characters');

// Use collection methods
const character = await collection.findOne({ id: characterId });
```

### Using the Base Repository

```typescript
import { AbstractBaseRepository } from '@/lib/database';
import { CharacterSchema, Character } from '@/lib/schemas/types';

class CharactersRepository extends AbstractBaseRepository<Character> {
  constructor() {
    super('characters', CharacterSchema);
  }

  async findById(id: string): Promise<Character | null> {
    return this._findById(id);
  }

  async findAll(): Promise<Character[]> {
    return this._findAll();
  }

  async create(data: Omit<Character, 'id' | 'createdAt' | 'updatedAt'>): Promise<Character> {
    return this._create(data);
  }

  async update(id: string, data: Partial<Character>): Promise<Character | null> {
    return this._update(id, data);
  }

  async delete(id: string): Promise<boolean> {
    return this._delete(id);
  }
}
```

## Migrations

The migration system handles SQLite schema initialization:

- **SQLite Initial Schema**: On first run, the `sqlite-initial-schema-v1` migration creates all required tables, indexes, and constraints
- **Incremental Migrations**: Additional migrations handle schema updates and data transformations

All migrations are automatically applied on application startup.

## Data Storage

Quilltap stores all application data in SQLite. The database contains tables for all major entities:

- **Users**: User accounts and authentication
- **Characters**: Character definitions and metadata
- **Chats**: Chat metadata and message history
- **Files**: File metadata (actual files stored on local filesystem)
- **Tags**: Tag definitions
- **Memories**: Character memory data and relationships
- **Connection Profiles**: LLM provider configurations
- **Embedding Profiles**: Embedding provider configurations
- **Image Profiles**: Image generation configurations

For data backup and restoration, see [Backup & Restore Guide](BACKUP-RESTORE.md).

## Current Status

### Implemented

- ✅ Database abstraction layer interfaces
- ✅ Configuration management
- ✅ SQLite backend with better-sqlite3
- ✅ Query translation (MongoDB-style to SQL)
- ✅ JSON column support for SQLite
- ✅ Migration system for schema initialization
- ✅ Docker configuration for SQLite
- ✅ All 25 repositories using abstraction layer

## SQLite Considerations

### JSON Columns

Array and object fields are stored as JSON strings in SQLite. The abstraction layer automatically:
- Serializes objects/arrays to JSON on write
- Parses JSON back to objects/arrays on read
- Supports querying within JSON via `json_extract()`

### BLOB Columns

Certain columns (notably vector embeddings) are stored as compact Float32 BLOBs instead of JSON text. This provides ~4-5x storage reduction and eliminates JSON parse/serialize overhead.

**Registration:** Repositories call `registerBlobColumns(tableName, columns)` via the database manager to declare which columns contain BLOB data:

```ts
await registerBlobColumns('memories', ['embedding']);
await registerBlobColumns('conversation_chunks', ['embedding']);
```

**Behavior:**
- On write: `number[]` values in registered blob columns are converted to `Float32Array` Buffers via `embeddingToBlob()`
- On read: Buffers are converted back to `number[]` via `blobToEmbedding()`
- Legacy JSON text is handled gracefully during migration transitions

**Utilities** (in `json-columns.ts`):
- `embeddingToBlob(embedding: number[]): Buffer` — Creates a Float32Array buffer from a number array
- `blobToEmbedding(blob: Buffer): number[]` — Reads Float32Array from buffer back to number array

### WAL Mode

SQLite runs in WAL (Write-Ahead Logging) mode by default, which provides:
- Better concurrent read/write performance
- Crash recovery
- Atomic transactions

### Data Directory

Platform-specific locations:
- Docker: `/app/quilltap/data/quilltap.db` (mounted from host)
- Linux: `~/.quilltap/data/quilltap.db`
- macOS: `~/Library/Application Support/Quilltap/data/quilltap.db`
- Windows: `%APPDATA%\Quilltap\data\quilltap.db`

The data directory is automatically created if it doesn't exist. For Docker, mount a host directory to `/app/quilltap` using `docker run -v /path/to/data:/app/quilltap`.

## Two-Database Architecture

Quilltap uses two separate SQLite database files:

| Database | File | Contents | Purpose |
|----------|------|----------|---------|
| Main | `quilltap.db` | Characters, chats, messages, memories, projects, settings, etc. | Core application data |
| LLM Logs | `quilltap-llm-logs.db` | LLM request/response debug logs | High-churn debug data |

The LLM logs database is isolated to prevent corruption in the high-churn debug data from ever affecting the main application database. Each database has its own WAL, checkpoint lifecycle, integrity checking, and physical backup schedule.

**Graceful degradation**: If the LLM logs database fails to open (corruption, permissions, etc.), the app continues normally with logging silently disabled. All repository operations have safe fallbacks (empty arrays, zero counts).

Repositories whose table lives in a dedicated database — `LLMLogsRepository`, and the mount-index repositories (`doc_mount_*`, `project_doc_mount_links`, `group_doc_mount_links`, `group_character_members`) — extend `AbstractDedicatedDbRepository` (`lib/database/repositories/dedicated-db.repository.ts`) instead of `AbstractBaseRepository`. The constructor takes the connection guard (`requireMountIndexDb` / `requireLLMLogsDb`, which throw while the database is degraded or uninitialized) and the base does the rest: runs the generated DDL once per instance, calls the `onTableEnsured(db)` hook for a subclass's extra indexes / inline `ALTER TABLE` migrations / repair scans, then `afterTableReady(db)` for once-only work that re-enters the repository (the folder backfill), caches the column classification, and builds the `SQLiteCollection`. Raw SQL in a subclass goes through `withRawDb(fallback, fn, errorMessage, context, mode?)` — fallback while the database is unavailable, `safeQuery` around the query — or `ensureRawDb()` when the caller must fail loudly. Every repository declares its `dbTarget` (`'main' | 'mountIndex' | 'llmLogs'`), and a unit test holds the background-job write partitioner's key sets to those declarations.

## Database Protection

Quilltap includes multiple layers of SQLite database protection implemented in modules under `lib/database/backends/sqlite/`:

### Protection Module (`protection.ts`)

Provides database lifecycle protection functions for the main database. All functions accept a `Database` instance as parameter to avoid circular imports. The implementation is `createDatabaseProtection(spec)` in `database-protection.ts`, shared by all three databases; `protection.ts` is the main database's instance and keeps its exported names and its `database:protection` log module.

| Function | When | PRAGMA | Purpose |
|----------|------|--------|---------|
| `runIntegrityCheck(db)` | Startup | `quick_check` | Detects corruption early |
| `startPeriodicCheckpoints(db)` | Startup | `wal_checkpoint(PASSIVE)` every 5 min | Keeps WAL file size bounded |
| `stopPeriodicCheckpoints()` | Shutdown | N/A | Clears the interval |
| `runShutdownCheckpoint(db)` | Shutdown | `wal_checkpoint(TRUNCATE)` | Merges WAL fully into main DB |
| `runBackupCheckpoint(db)` | Before logical backup | `wal_checkpoint(PASSIVE)` | Ensures backup reads consistent data |

The periodic checkpoint interval is stored on `globalThis.__quilltapCheckpointInterval` to survive Next.js hot module replacement. The interval calls `.unref()` so it doesn't prevent process exit.

### Sibling Protection Modules (`llm-logs-protection.ts`, `mount-index-protection.ts`)

The LLM logs and mount index instances of the same `createDatabaseProtection`, built from `siblingProtectionSpec` in `sibling-database.ts`. Same functions with an `LLMLogs` / `MountIndex` prefix. If the integrity check fails, the spec's `onIntegrityFailure` sets that database's degraded flag (`setSiblingDegraded`, `sibling-database.ts`) instead of blocking startup.

### Sibling Connection Modules

The mount index and LLM logs connections are one implementation. `sibling-database.ts` holds each database's spec (`MOUNT_INDEX_DATABASE`, `LLM_LOGS_DATABASE`: labels, log modules, `globalThis` keys, SQL functions) and is the only reader and writer of the open handle and the degraded flag. `sibling-client.ts` (`createSiblingClient`) opens through the cold-open retry ladder, applies the config's pragmas, degrades on failure and closes. `mount-index-client.ts`, `llm-logs-client.ts`, `mount-index-guard.ts` and `llm-logs-guard.ts` are thin instances under their existing export names. `prepareConnection` (`prepare-connection.ts`) keys a sibling or read-only connection, registers `qt_text` and the spec's SQL functions, and reads page 1 to verify the key; `readonly-query-client.ts` uses it with the matching sibling spec (`siblingSpecForHandle`), so `run_sql` gets the same functions as the database's own connection. The main client and the job child's client (`client.ts`, `child-client.ts`) still key and register by hand.

### Physical Backup Module (`physical-backup.ts`)

Creates hot physical backups with `VACUUM INTO`, which keeps the encryption key. One `BackupSpec` per database drives one filename builder, one parser and one create routine; the per-database exports are wrappers:

- **`createPhysicalBackup(db)`**: Creates a backup at `<data>/data/backups/quilltap-YYYY-MM-DDTHHmmss.db`. Async, non-blocking. Cleans up partial files on failure.
- **`createLLMLogsPhysicalBackup(db)`**: Creates a backup at `<data>/data/backups/quilltap-llm-logs-YYYY-MM-DDTHHmmss.db`. Same behavior.
- **`createMountIndexPhysicalBackup(db)`**: Creates a backup at `<data>/data/backups/quilltap-mount-index-YYYY-MM-DDTHHmmss.db`. Same behavior.
- **`applyRetentionPolicy()`**: Scans the backups directory and applies a tiered retention policy to each database's backups:
  - All backups < 7 days old
  - 1 per week for weeks 1-4
  - 1 per month for months 1-12
  - 1 per year indefinitely

### Startup Sequence

In `SQLiteBackend.connect()`:
1. Initialize main database connection (`getSQLiteClient`)
2. Register shutdown handlers (`setupSQLiteShutdownHandlers`)
3. Run integrity check (synchronous, logs result, doesn't block)
4. Start periodic WAL checkpoints
5. Create physical backup + apply retention (async, non-blocking via `.then()`)
6. Initialize each sibling database, LLM logs then mount index, by looping over `SIBLING_LIFECYCLES` in `backend.ts` (each wrapped in try/catch — failure is non-fatal):
   - Open connection (`getLLMLogsSQLiteClient` / `getMountIndexSQLiteClient`)
   - Run integrity check (sets degraded flag on failure)
   - Start periodic WAL checkpoints
   - Create physical backup (async, non-blocking)

### Shutdown Sequence

In shutdown handlers (`closeSQLiteClient` and signal handlers):
1. Close LLM logs database (stop checkpoints, TRUNCATE checkpoint, optimize, close)
2. Stop main DB periodic checkpoints
3. Run main DB TRUNCATE checkpoint (merges all WAL data)
4. Run `PRAGMA optimize` on main DB
5. Close main database connection

### Configuration

| Setting | Default | Override |
|---------|---------|----------|
| `synchronous` | `FULL` | `SQLITE_SYNCHRONOUS=normal` env var |

The `FULL` synchronous mode ensures writes are flushed to disk before being acknowledged, preventing data loss on power failure.

### Process Safety

The shutdown handlers cover:
- `SIGTERM` / `SIGINT` — graceful shutdown signals
- `uncaughtException` — logs error, closes DB, exits
- `unhandledRejection` — logs reason, closes DB, exits

## Troubleshooting

### SQLite Database Locked

If you see "database is locked" errors:
1. Ensure only one process is accessing the database
2. Check that WAL mode is enabled
3. Increase `SQLITE_BUSY_TIMEOUT` (default: 5000ms)

### Database Not Accessible

If the database cannot be accessed:
1. Verify `SQLITE_PATH` is set correctly and the file exists
2. Check file permissions (read/write access required)
3. Ensure the directory exists and is writable
4. Check application logs for detailed error messages
