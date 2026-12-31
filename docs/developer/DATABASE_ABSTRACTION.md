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
| `SQLITE_WAL_MODE` | `true` enables WAL mode; otherwise each database uses a single-file `truncate` journal. Every connection that writes follows it, the migrations' included (`applyJournalMode`, `lib/database/backends/sqlite/journal-mode.ts`) | `false` |
| `SQLITE_BUSY_TIMEOUT` | Maximum wait time for database locks (milliseconds) | `5000` |
| `ENCRYPTION_MASTER_PEPPER` | Database encryption key (base64, auto-managed via `.dbkey` file) | Auto-provisioned |

The three database files — `quilltap.db`, `quilltap-llm-logs.db`, `quilltap-mount-index.db` — always live in the instance's `data/` folder (`lib/paths.ts` getters); `QUILLTAP_DATA_DIR` / `--data-dir` / `--instance` move the whole instance. The per-file variables `SQLITE_PATH`, `SQLITE_LLM_LOGS_PATH` and `SQLITE_MOUNT_INDEX_PATH` are retired (#405): `assertNoRetiredDatabasePathOverrides()` (`lib/database/config.ts`) refuses one that points elsewhere — at startup, before anything opens a database, and in every config loader — and warns about one that names exactly the default file.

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
├── tables/                 # The table registry: every table, its columns and their codecs
├── unit-of-work.ts         # unitOfWork: one synchronous transaction on any of the three databases
├── async-transaction.ts    # withAsyncTransaction: one held open around awaited calls (job applier, overwriting import)
├── connection-turn.ts      # withConnectionTurn: one holder at a time per connection
├── table.ts                # Table: typed synchronous reads and writes of one registered table
├── table-sql.ts            # What a filter means, and the SQL of a Table and of a collection
├── heavy-columns.ts        # HEAVY_COLUMNS and lightColumns, read from the registry
├── table-codec.ts          # How a column is stored and read back: strictly for a Table, leniently for a collection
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
│       ├── snapshot.ts           # snapshotDatabase: the one copy of an open database to a file
│       ├── json-columns.ts       # JSON utilities
│       └── query-translator.ts   # A collection's filters and updates in the terms of table-sql.ts
└── repositories/
    ├── base.repository.ts          # Abstract base class (main database)
    ├── select-columns.ts           # Rows that hold only the columns asked for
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

What a filter or an update may hold is checked before any SQL runs. A `QueryTranslationError` names the table and the field, and a repository's fallback never hides it:

| Shape | Answer |
|---|---|
| `undefined` as a value, at any depth, or as the whole filter | refused; `null` is the null test, `{}` is every row |
| `{ $or: [] }`, `{ field: { $in: [] } }` | no row |
| `{ field: [] }`, a field of an object list included | refused |
| A list, an object or a `Date` as the operand of `$eq`, `$ne`, `$gt`, `$gte`, `$lt`, `$lte`, or inside an `$in` list | refused; pass a date as its ISO string |
| `$in` or `$nin` without a list; `$nin` on a JSON column | refused |
| A list against a column that holds no list, or against a nested field of a JSON column | refused |
| A list whose items are not text; `$like` or `$contains` with something other than text | refused |
| `$expr` with no comparison, or more than one | refused |
| An operator that is not one of these: `$eq`, `$ne`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$nin`, `$exists`, `$like`, `$contains`, `$or`, `$expr` in a filter; `$set`, `$inc` in an update | refused |
| A field that is not a column, in a filter, a sort or an update | refused; the columns are read from the live table |
| `null` against a field of an object list (`participants.characterId`) | refused |
| `updateOne` whose filter matches two rows | refused before anything is written |
| `insertMany` rows with different keys | one statement for each set of keys, in one transaction |

#### UnitOfWork and Table

The synchronous layer that replaces the collection. The collection already builds its SQL and its rows with it. Of the repositories, only the reads that name their columns go through a `Table` so far ([below](#reading-named-columns)); the rest move over in the 5.1 refactor ([spec](features/refactor-5-1-database-layer.md)).

```typescript
import { unitOfWork } from '@/lib/database/unit-of-work';
import { chats, chatMessages } from '@/lib/database/tables/chats';

const removed = unitOfWork('main', 'Harbor clean-up', (tx) => {
  const lines = tx.table(chatMessages).deleteWhere({ chatId, isSilentMessage: true });
  tx.table(chats).updateById(chatId, { updatedAt: now });
  tx.afterCommit(() => announce(chatId));
  return lines;
});
```

| Method of a `Table` | Answer |
|---|---|
| `get(id)` | the row or null |
| `getStored(id)` | the row without its damaged columns, and those columns |
| `select(where, { columns, orderBy, limit, offset, flags, onUnreadable })` | the rows, with the named columns only, and whether each condition in `flags` holds for the row. `orderBy` is a list of columns or an order from `whereSql` |
| `count(where)` | a number |
| `insert(row)`, `insertAll(rows)` | nothing; the number inserted |
| `updateById(id, set)`, `increment(id, by, set)`, `deleteById(id)` | whether the row was there |
| `updateWhere(where, set)`, `deleteWhere(where)` | the number of matching rows |

| Test in a `Where` | On |
|---|---|
| a value, `$in`, `$nin`, `$ne`, `$lt`, `$lte`, `$gt`, `$gte`, `$contains` | a column that holds one value |
| `$hasAny`, `$contains` | a JSON list of values |
| `$hasMatch` | a JSON list of objects |
| `null`, `$ne: null`, `$exists` | any column |
| `$or`, `$sql` | the whole filter |

`tables/` says which codec a column has. Reading is strict: damaged JSON, compressed text or vector bytes are an `UnreadableColumnError`, which names the table, the column and the row and never the value. A filter that would be answered wrongly is a `QueryTranslationError`, as in the collection. The rules are in [data-and-jobs.md](rules/data-and-jobs.md#transactions).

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

### Reading Named Columns

`selectColumns` and `readInBatches` are protected methods of the base repository. A finder calls them with the columns it needs:

```typescript
import { lightColumns } from '@/lib/database/heavy-columns';
import { memories } from '@/lib/database/tables/memory';

// In MemoriesRepository. Each row has these three columns, in its type too.
const rows = await this.selectColumns(['id', 'summary', 'updatedAt'], { characterId }, { orderBy: { updatedAt: 'desc' }, limit: 20 });

// Everything but the vectors, 200 rows at a time, in id order.
for await (const page of this.readInBatches(lightColumns(memories), { characterId })) use(page);
```

A column that is not named is neither read nor decoded. A row that cannot be decoded or does not validate is left out with a warning, and `onSkipped` is handed its id and what is wrong with it. A failed read throws. The columns that cost the most (`heavy`) are declared with their table. The rules are in [data-and-jobs.md](rules/data-and-jobs.md#repositories).

### When a Read or a Write Fails

A read runs in `safeQuery` and a write in `safeWrite`. `classifyDatabaseError` (`lib/database/sqlite-errors.ts`) says whose fault a failure is:

| Class | What it holds | A read (`safeQuery`) | A write (`safeWrite`) |
|---|---|---|---|
| `environment` | locked, I/O, damaged or full database, a closed handle, `DatabaseUnavailableError`, "no such table", malformed JSON in a column | `RepositoryReadError` with the cause, or the fallback where a method still passes one | thrown as it is |
| `constraint` | `SQLITE_CONSTRAINT_*` | thrown as it is | thrown as it is |
| `programming` | any other `SQLITE_ERROR`, misuse, a value that cannot be bound, `QueryTranslationError`, a `TypeError` | thrown as it is, logged with `programmingError: true` | the same |
| none | anything else, such as a refusal by the domain | thrown as it is | thrown as it is |

A stored row that does not fit its schema is an `InvalidRowError`, which names the table, the id and the fields. Both errors extend `UnreadableError` (`lib/database/repository-errors.ts`), as do the errors of a character's, project's or group's missing store. Each is logged as an error where it is made, through `loggedUnreadable` (`lib/database/log-unreadable.ts`) or, for a failed read, by `safeQuery` itself, and not again by the guards it passes on the way out.

The base finders still answer null, `[]` or 0 for either, unless the repository sets `readFailure = 'throw'`. The rules, and the way to opt out of a failed read (`readOr`), are in [data-and-jobs.md](rules/data-and-jobs.md#repositories).

## Migrations

The migration system handles SQLite schema initialization:

- **New instances**: On first run, the bootstrap (`migrations/bootstrap/`) creates the main, mount-index and LLM-logs databases at the current schema from a generated snapshot, and records the migrations as settled without running them
- **SQLite Initial Schema**: The `sqlite-initial-schema-v1` migration creates the 2.8 schema. It runs only when a database is built by the migration chain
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

For data backup and restoration, see [Backup & Restore Guide](../BACKUP-RESTORE.md).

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

### Codecs

How a column is stored is part of its table's definition in the registry, `lib/database/tables/` (`defineTable`): JSON, list and boolean columns are worked out from the row's schema, and `json`, `booleans`, `blob` and `compressed` name the ones the schema type cannot tell. A repository passes its definition to `super(...)`, with a wider schema for validation where the entity is wider than the row (`ProjectsRepository`, `GroupsRepository`). `SQLiteBackend.getCollection(name)`, a transaction's `getCollection` and `AbstractDedicatedDbRepository.getCollection` all make their collection from the definition (`collectionOf`, in `backend.ts`). Nothing is registered at run time, so the first read on a new backend decodes like any other. Asking the backend for a table that is not registered in the main database, or that has no row schema, throws a `QueryTranslationError`.

A codec is never guessed: a boolean is not known by its name, and bytes in a column that declares none are not taken for an embedding. `table-registry.test.ts` fails on a column whose schema takes a list, an object or a boolean and that has no codec, but for the two whose repositories have one of their own ([data-and-jobs.md](rules/data-and-jobs.md)). `define-table.test.ts` fails on a collection made without a definition.

A collection writes with the codecs of `table-codec.ts`, so a list or an object in a column that has no JSON codec is refused with a `QueryTranslationError`; it used to be stored as JSON text that nothing decoded. A NULL is read as `undefined`, except in a column whose schema refuses `undefined`, where it is `null`. A damaged column is still read as well as it can be, with one warning in the log for each such column of a read. A repository gets the strict reading when it moves to `Table`.

### JSON Columns

Array and object fields are stored as JSON strings in SQLite. The abstraction layer automatically:
- Serializes objects/arrays to JSON on write
- Parses JSON back to objects/arrays on read
- Supports querying within JSON via `json_extract()`

### BLOB Columns

Certain columns (notably vector embeddings) are stored as compact Float32 BLOBs instead of JSON text. This provides ~4-5x storage reduction and eliminates JSON parse/serialize overhead.

**Declaration:** the table's definition names them:

```ts
export const memories = defineTable({
  name: 'memories',
  database: 'main',
  schema: MemorySchema,
  blob: ['embedding'],
});
```

**Behavior:**
- On write: `number[]` and `Float32Array` values in blob columns are converted to Buffers via `embeddingToBlob()`
- On read: Buffers are converted back to a `Float32Array` via `blobToEmbedding()`
- Legacy JSON text is still read

**Utilities** (in `json-columns.ts`):
- `embeddingToBlob(embedding)` — Creates the stored bytes from a `Float32Array` or a number array
- `blobToEmbedding(blob: Buffer): Float32Array` — Reads the vector back, quantized or not

### WAL Mode

WAL (Write-Ahead Logging) is off by default: each database uses a single-file `truncate` journal, which is safer in a cloud-synced data directory. `SQLITE_WAL_MODE=true` turns it on for better concurrent read and write performance.

### Data Directory

Platform-specific locations:
- Docker: `/app/quilltap/data/quilltap.db` (mounted from host)
- Linux: `~/.quilltap/data/quilltap.db`
- macOS: `~/Library/Application Support/Quilltap/data/quilltap.db`
- Windows: `%APPDATA%\Quilltap\data\quilltap.db`

The data directory is automatically created if it doesn't exist. For Docker, mount a host directory to `/app/quilltap` using `docker run -v /path/to/data:/app/quilltap`.

## Three-Database Architecture

Quilltap uses three separate SQLite database files:

| Database | File | Contents | Purpose |
|----------|------|----------|---------|
| Main | `quilltap.db` | Characters, chats, messages, memories, projects, settings, etc. | Core application data |
| LLM Logs | `quilltap-llm-logs.db` | LLM request/response debug logs, and the characters' Log | High-churn debug data |
| Mount index | `quilltap-mount-index.db` | Document stores: links, documents, blobs, folders, chunks | Everything the Scriptorium holds |

The LLM logs database is isolated to prevent corruption in the high-churn debug data from ever affecting the main application database. Each database has its own journal, checkpoint lifecycle, integrity checking, and physical backup schedule.

**Graceful degradation**: If the LLM logs database fails to open (corruption, permissions, etc.), the app continues normally with logging silently disabled. All repository operations have safe fallbacks (empty arrays, zero counts).

Repositories whose table lives in a dedicated database — `LLMLogsRepository`, and the mount-index repositories (`doc_mount_*`, `project_doc_mount_links`, `group_doc_mount_links`, `group_character_members`) — extend `AbstractDedicatedDbRepository` (`lib/database/repositories/dedicated-db.repository.ts`) instead of `AbstractBaseRepository`. The constructor takes the table's definition and the connection guard (`requireMountIndexDb` / `requireLLMLogsDb`, which throw a `DatabaseUnavailableError` while the database is degraded or uninitialized) and the base does the rest: runs the generated DDL once per instance, calls the `onTableEnsured(db)` hook for a subclass's extra indexes / inline `ALTER TABLE` migrations / repair scans, then `afterTableReady(db)` for once-only work that re-enters the repository (the folder backfill), and builds the `SQLiteCollection` with the definition's codecs. Raw SQL in a subclass goes through `withRawDb(fallback, fn, errorMessage, context, mode?)` — fallback while the database is unavailable, `safeQuery` around the query, and a throw for both in `'rethrow'` mode or inside `withStrictRepositoryFailures`; `'write'` mode throws the error unnamed, as `safeWrite` does — or `ensureRawDb()` when the caller must fail loudly. Every repository has a `dbTarget` (`'main' | 'mountIndex' | 'llmLogs'`), which is its table's `database`, and a unit test holds the background-job write partitioner's key sets to those declarations. Three mount-index repositories own raw DDL instead of a generated schema and declare `dbTarget: 'mountIndex'` themselves: `DocMountBlobsRepository` (the `data` BLOB) `DocMountLinkAliasesRepository` (`doc_mount_link_aliases`, keyed by `legacyFileId` rather than `id`; DDL in `lib/database/backends/sqlite/doc-mount-link-aliases-ddl.ts`) and `DocMountLinkMetaRepository` (`doc_mount_link_meta`, keyed by `linkId`, and `doc_mount_link_subjects`, keyed by `(linkId, subjectId)`; DDL in `lib/database/backends/sqlite/doc-mount-link-meta-ddl.ts`).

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

The periodic checkpoint interval is stored on `globalThis.__quilltapCheckpointInterval` to survive the development server re-evaluating the module. The interval calls `.unref()` so it doesn't prevent process exit.

The checkpoints apply only in WAL mode (`SQLITE_WAL_MODE=true`). In the default single-file `truncate` journal there is no write-ahead log: no periodic interval is started, and the shutdown and pre-backup checkpoints are skipped with a debug line ("… WAL checkpoint skipped: not in WAL mode") instead of reporting a checkpoint that did nothing.

### Sibling Protection Modules (`llm-logs-protection.ts`, `mount-index-protection.ts`)

The LLM logs and mount index instances of the same `createDatabaseProtection`, built from `siblingProtectionSpec` in `sibling-database.ts`. Same functions with an `LLMLogs` / `MountIndex` prefix. If the integrity check fails, the spec's `onIntegrityFailure` sets that database's degraded flag (`setSiblingDegraded`, `sibling-database.ts`) instead of blocking startup.

### Sibling Connection Modules

The mount index and LLM logs connections are one implementation. `sibling-database.ts` holds each database's spec (`MOUNT_INDEX_DATABASE`, `LLM_LOGS_DATABASE`: labels, log modules, `globalThis` keys, SQL functions) and is the only reader and writer of the open handle and the degraded flag. `sibling-client.ts` (`createSiblingClient`) opens through the cold-open retry ladder, applies the config's pragmas, degrades on failure and closes. In the job child it opens read-only and leaves the journal mode alone (the parent sets it; changing it takes a write). `mount-index-client.ts`, `llm-logs-client.ts`, `mount-index-guard.ts` and `llm-logs-guard.ts` are thin instances under their existing export names. `prepareConnection` (`prepare-connection.ts`) keys a connection, registers `qt_text` and the spec's SQL functions, and reads page 1 to verify the key; `readonly-query-client.ts` uses it with the matching sibling spec (`siblingSpecForHandle`), so `run_sql` gets the same functions as the database's own connection. The main client and the job child's client (`client.ts`, `child-client.ts`) use it as well, with `MAIN_DATABASE_CONNECTION`, and share one foreign-key rule, `applyMainForeignKeySetting`: `foreign_keys = ON`, or an explicit `OFF` when `SQLITE_FOREIGN_KEYS=false` (the driver is built with foreign keys on, so issuing nothing would leave them on).

### Physical Backup Module (`physical-backup.ts`)

Creates hot physical backups through `snapshotDatabase` (`snapshot.ts`), which uses `VACUUM INTO` and keeps the encryption key. One `BackupSpec` per database drives one filename builder, one parser and one create routine; the per-database exports are wrappers:

- **`createPhysicalBackup()`**: Creates a backup at `<data>/data/backups/quilltap-YYYY-MM-DDTHHmmss.db`, unless the last one is less than 24 hours old. It returns a promise, but `VACUUM INTO` is one synchronous statement: the server's one thread does nothing else until the copy is written. Cleans up partial files on failure.
- **`createLLMLogsPhysicalBackup()`**: Creates a backup at `<data>/data/backups/quilltap-llm-logs-YYYY-MM-DDTHHmmss.db`. Same behavior.
- **`createMountIndexPhysicalBackup()`**: Creates a backup at `<data>/data/backups/quilltap-mount-index-YYYY-MM-DDTHHmmss.db`. Same behavior.
- **`snapshotToNewFolder(databases)`**: Copies the named databases, under their live names, into a new `<data>/data/backups/YYYY-MM-DDTHH-MM-SS/` (UTC), for `quilltap db backup`. Retention leaves these folders alone.
- **`applyRetentionPolicy()`**: Scans the backups directory and applies a tiered retention policy to each database's backups:
  - All backups < 7 days old
  - 1 per week for weeks 1-4
  - 1 per month for months 1-12
  - 1 per year indefinitely

### Startup Sequence

In `SQLiteBackend.connect()` (the parent process):
1. Acquire the instance lock, then initialize the main database connection (`getSQLiteClient`)
2. Register the process teardown: the backend's `closeAll` with the process lifecycle (`registerDatabaseTeardown`), the instance-lock heartbeat's lock-loss exit pointed at the same teardown, and the process's stop and fatal handlers installed (`installProcessLifecycleHandlers`, once per process)
3. Run integrity check (synchronous, logs result, doesn't block)
4. Start periodic WAL checkpoints (WAL mode only)
5. Create physical backup (blocks while the copy is written), then apply retention once it settles
6. Initialize each sibling database, LLM logs then mount index, by looping over `SIBLING_LIFECYCLES` in `backend.ts` (each wrapped in try/catch — failure is non-fatal):
   - Open connection (`getLLMLogsSQLiteClient` / `getMountIndexSQLiteClient`)
   - Run integrity check (sets degraded flag on failure)
   - Start periodic WAL checkpoints (WAL mode only)
   - Create physical backup (blocks while the copy is written)

In the forked job child, `connect()` opens the main database and both siblings read-only and does nothing else: steps 2–5 and the siblings' integrity checks, checkpoints and backups are the parent's alone.

Before any of this, start-up (the `refuse-retired-db-paths` and `claim-instance-lock` phases, `lib/startup/phases/server.ts`) refuses the retired per-file path variables (`assertNoRetiredDatabasePathOverrides`) and claims the instance lock (`claimInstanceLockForStartup`, `lib/startup/instance-lock-conflict.ts`) ahead of encryption conversion, the version guard, the daily optimize and migrations; the migration layer and `connect()` re-claim it (re-entrant). A refusal from any of the three acquisitions goes through `reportInstanceLockConflict`, which logs the holder only for a `held` lock (otherwise the error's kind and message) and records the conflict in the startup state, so the "Database In Use" screen shows. Start-up then stops with the server left up, as the version guard does. A start-up failure that must exit (encryption conversion, migrations) runs the process teardown and releases the lock first.

### Shutdown Sequence

`SQLiteBackend.disconnect()` and the process teardown both run the backend's `closeAll`, so they close in one order:
1. Close the LLM logs database (stop checkpoints, TRUNCATE checkpoint in WAL mode, optimize, close)
2. Close the mount index database (the same steps)
3. Close the main database (`closeSQLiteClient`: stop checkpoints, TRUNCATE checkpoint in WAL mode, `PRAGMA optimize`, close)
4. Release the instance lock

A suspend is the one exception to step 4: `suspendDatabase()` calls `disconnect({ keepInstanceLock: true })`, which closes the three databases in the same order and leaves the instance lock and its heartbeat in place, because the process keeps running (a locked instance, first-run encryption). `resumeDatabase()` then re-enters the same lock record.

No step throws (each close logs its failure and lets go of the handle), so the lock is always released. A failed close is reported instead: each close returns `false`, `disconnect()` resolves to a `DisconnectReport` naming the databases (`closeFailures`), and `suspendDatabase()` passes it on, because a handle whose close failed may still be open on its file and first-run setup must then not replace the files (it leaves encryption to Phase -0.5b at the next start). A read-only connection (the job child's) skips the checkpoint and the optimize. `closeAll` leaves the backend disconnected, so nothing reopens a database after the teardown.

### Configuration

| Setting | Default | Override |
|---------|---------|----------|
| `synchronous` | `FULL` | `SQLITE_SYNCHRONOUS=normal` env var |

The `FULL` synchronous mode ensures writes are flushed to disk before being acknowledged, preventing data loss on power failure.

### Process Safety

How the process stops is `lib/process-lifecycle.ts`, installed by `server/main.ts` before start-up runs (and by `connect()` as a fallback):
- `SIGTERM` / `SIGINT` / `SIGHUP` — drain first: in-flight HTTP requests (`server/main.ts`) and the job child's in-flight jobs plus the parent's apply of their writes (`processor-host.ts`), together, for at most 5 seconds; then the teardown above; then exit (1 if the drain window ran out). A second signal tears down and exits at once, unless either of the two is SIGHUP.
- `uncaughtException` / `unhandledRejection` — recoverable kinds (a client hanging up, a transient network error, a JSON parse of truncated provider content) are logged and the server keeps running; anything else runs the teardown at once (no drain) and exits 1.
- Instance-lock loss — the heartbeat runs the same teardown and exits 1.

## Troubleshooting

### SQLite Database Locked

If you see "database is locked" errors:
1. Ensure only one process is accessing the database
2. If many reads and writes overlap, turn on WAL mode (`SQLITE_WAL_MODE=true`)
3. Increase `SQLITE_BUSY_TIMEOUT` (default: 5000ms)

### Database Not Accessible

If the database cannot be accessed:
1. Verify the data directory (`QUILLTAP_DATA_DIR`, or the platform default) is the one you expect and the file exists in its `data/` folder
2. Check file permissions (read/write access required)
3. Ensure the directory exists and is writable
4. Check application logs for detailed error messages
