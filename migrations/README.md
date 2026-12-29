# Quilltap Migrations System

This directory contains the migration system for Quilltap. Migrations run automatically at server startup **before** any requests are served, ensuring data compatibility.

## Architecture

Migrations run in the server's start-up (`runServerStartup()`, called by `server/main.ts` before the listener opens; the `run-migrations` phase of `lib/startup/phases/server.ts`):

```
Server Start
    │
    ▼
server/main.ts → runServerStartup()
    │
    ├── Run Migrations (must complete)
    │   ├── New instance: create the databases at the current schema (the bootstrap)
    │   ├── Sort by dependencies
    │   ├── Check if each migration should run
    │   ├── Execute pending migrations
    │   └── If failure: process.exit(1)
    │
    ├── Initialize Database (SQLite or legacy MongoDB)
    ├── Initialize Plugins
    └── Initialize File Storage
```

**Critical**: If migrations fail, the server exits immediately. This prevents serving requests with incompatible data formats.

## Database Backend

**Default**: SQLite (zero external dependencies)
- New installations use SQLite by default
- No configuration required
- Migrations run automatically on startup

**Upgrading from legacy versions**: Before 2.8.0, Quilltap stored its data in MongoDB; 2.8.0 made SQLite the only backend and removed MongoDB support. The path from an old installation is:

1. **v2.6.x or earlier → v2.7.x.** Start the installation once with a 2.7 release, which runs the pre-2.7 migrations (2.0.0–2.6.x, including `migrate-json-to-mongodb`). Those migrations are no longer in this codebase.
2. **v2.7.x MongoDB → SQLite.** Run the standalone converter `npx @quilltap/mongodb-to-sqlite --mongo-uri <uri> --output <path>` (source: [foundry-9/quilltap-mongodb-to-sqlite](https://github.com/foundry-9/quilltap-mongodb-to-sqlite); `--dry-run` counts records without writing, `--db-name` defaults to `quilltap`). It writes a 2.8-shape, unencrypted `quilltap.db`.
3. **SQLite → current.** Put that file at `<data dir>/data/quilltap.db` and start the current version. The migrations here bring it forward from 2.8.0, and the start-up encryption converter encrypts it.

Any SQLite database (2.8.0 or later) needs only step 3.

## Directory Structure

```
migrations/
├── index.ts              # MigrationRunner class
├── types.ts              # Migration interfaces
├── state.ts              # Migration state persistence
├── bootstrap/
│   ├── index.ts                       # createInstanceAtCurrentSchema(): a new instance's three databases, and its settled ledger
│   ├── schema-snapshot.ts             # readSchema() / applySchema() / describeSchema()
│   └── current-schema.generated.json  # The snapshot. Generated (npm run build:schema-bootstrap); never edited
├── lib/
│   ├── logger.ts                # Migration logging
│   ├── progress.ts              # reportProgress() for the loading screen
│   ├── compressed-text-gate.ts  # "Does any row still hold uncompressed text?" for the compression passes
│   ├── retired.ts               # retiredMigration(): keeps an id in the registry, records it, does nothing
│   ├── about-character-gate.ts  # When the align-about-character-id repairs may still run
│   ├── retired-columns.ts       # columnRetiredBy() / tableRetiredBy(): an add or create migration stands down once its target is dropped
│   ├── paged-rows.ts            # forEachPageByRowid(): read a table a page at a time instead of in one .all()
│   ├── row-repairs/             # What a restore or an import runs on a file from before a migration (carriedRows)
│   ├── table-rebuild.ts         # judgeTable() / rebuildTable(): bring a table to a frozen statement, one transaction per table
│   ├── legacy-project-files.ts  # Shared by the two legacy project-directory imports: the pre-split gate, exact UTF-8 decoding, archiving what was imported
│   ├── secrets.ts               # Encryption utilities
│   ├── legacy-api-key-crypto.ts # The pre-3.2 per-key API key encryption, for the migrations that undo it
│   ├── database-utils.ts        # SQLite database utilities
│   ├── mount-index-schema.ts    # Mount-index DDL used by migrations
│   └── legacy-wardrobe-rows.ts  # Legacy wardrobe row shapes for migrations
└── scripts/
    ├── index.ts                              # Migration registry
    ├── add-use-native-web-search-field.ts    # v2.7.0
    ├── cleanup-orphan-file-records.ts        # v2.7.0
    ├── create-mount-points.ts                # v2.7.0
    ├── fix-missing-storage-keys.ts           # v2.7.0
    ├── fix-orphan-persona-participants.ts    # v2.7.0 (historical)
    ├── rename-persona-columns.ts             # v4.2.0
    ├── add-llm-logs-collection.ts            # v2.8.0
    ├── migrate-to-centralized-data-dir.ts    # v2.8.0
    ├── per-project-mount-points.ts           # v2.8.0
    ├── sqlite-initial-schema.ts              # v2.8.0
    ├── create-folder-entities.ts             # v2.8.0
    └── remove-auth-tables.ts                 # v2.8.0
```

## New instances (the bootstrap)

A new instance is not built by running the migrations. When the runner finds an empty ledger, a main database with no tables, and mount-index and LLM-logs files that are absent or empty, it creates all three databases directly at the current schema (`migrations/bootstrap/index.ts`) and records the migrations as settled, with the message `Settled without running: the database was created at the current schema`. The `sqlite-initial-schema-v1` row is among them and carries the running version, which is the database's birth release.

The schema comes from `migrations/bootstrap/current-schema.generated.json`: the statements SQLite stored for every table, index, trigger and virtual table of the three databases, plus each `user_version`, read from an instance that was built by the whole chain and whose repositories had all been used once. Replaying the stored statements reproduces the chain's schema exactly, column order included.

- **Regenerate it after any schema change:** `npm run build:schema-bootstrap`. Commit the result. Never edit the file.
- **The drift test** (`__tests__/integration/migrations/bootstrap-matches-chain.integration.test.ts`) builds one instance with the bootstrap and one with the chain and compares every `sqlite_master` row, every table's columns, `user_version`, the rows left behind, and the ledger, across all three databases. It also fails when the committed snapshot is not what the chain produces now. A third instance starts from what an interrupted bootstrap leaves (both sibling databases at the current schema, main empty) and must reach the same schema and rows through the chain.
- **`npm run lint`** runs `scripts/check-schema-bootstrap.mjs`, which fails when the snapshot's list of migrations differs from the registry's.
- **The upgrade test** (`__tests__/integration/migrations/upgrade-from-last-release.integration.test.ts`) creates an instance from the snapshot in the last release's tree (`scripts/last-release-tag.sh`; `UPGRADE_FROM_REF=<commit or tag>` names another), with that release's migrations settled, and starts the current code on it. It fails when a migration added since fails, is deferred or cannot answer, when the upgraded schema differs from the current snapshot in any of the three databases, and when a second start runs anything. Its tables are empty, so it proves the schema and not what a migration does to rows. Without a released snapshot to read (a shallow clone, a release from before #712) it is skipped and says so.
- **`node scripts/compare-instance-schema.mjs --data-dir <instance>`** compares a real instance's three databases with the snapshot, read-only through the CLI: what the instance has that a new one does not, what it lacks, and tables whose columns differ. Tables that differ only in column order are counted, and listed with `--order`. Run it on an upgraded copy of an instance to find what the migrations left behind.
- **What brings an older instance to the snapshot's statements.** Tables an old release created by hand-written DDL, or that later DDL changed, can differ from a new instance's in declared types, NOT NULL and defaults. `normalize-upgraded-schema-v1` (4.20) rebuilds each table it lists to the snapshot's statement when its columns differ (`migrations/lib/table-rebuild.ts`), respells indexes that differ only in spelling, and drops `quilltap_meta` and `idx_doc_mount_folders_mp`. Its statements are frozen copies of the 4.20 snapshot, and its unit test compares them with the current snapshot, so a later change to a listed table fails that test: the change gets its own migration, and the test keeps the 4.20 statements as its expectation. A table an old instance holds in another shape that this migration does not list needs a new migration.

Two kinds of migration still run on a new instance:

- one marked **`provisionsNewInstance: true`**, which gives the instance rows it needs: `provision-general-mount-v1`, `provision-user-uploads-mount-v1` and `provision-lantern-backgrounds-mount-v1`;
- one the snapshot does not list, because it was added after the snapshot was generated. It runs as it would on an upgrade, so a stale snapshot still ends at the right schema.

The main database's tables and its ledger rows are written in one transaction, after the two sibling databases. A start that stops before then leaves a main database that is still empty. If neither sibling database was committed, the next start runs the bootstrap again. If one was, the next start finds it with tables, the bootstrap declines, and the chain builds the instance. The drift test checks that, with both siblings committed, the chain ends at the same schema and rows. If the bootstrap fails, or the instance is not wholly new, the runner logs why and builds the database with the chain. `runMigrations({ replayChain: true })` forces the chain; only the generator and the drift test use it.

## Adding a New Migration

1. **Create the migration file** in `migrations/scripts/`:

```typescript
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { isSQLiteBackend, getSQLiteDatabase } from '../lib/database-utils';

export const myNewMigration: Migration = {
  id: 'my-migration-v1',
  description: 'Description of what this migration does',
  introducedInVersion: '2.9.0',

  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    // Check if migration needs to run
    return true;
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    try {
      const db = getSQLiteDatabase();
      // Migration logic here

      return {
        id: 'my-migration-v1',
        success: true,
        itemsAffected: 0,
        message: 'Migration completed',
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      return {
        id: 'my-migration-v1',
        success: false,
        itemsAffected: 0,
        message: 'Migration failed',
        error: error instanceof Error ? error.message : String(error),
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    }
  },
};
```

2. **Add to the registry** in `migrations/scripts/index.ts`:

```typescript
import { myNewMigration } from './my-new-migration';

export const migrations: Migration[] = [
  // ... existing migrations ...
  myNewMigration,
];
```

3. **If it changes rows that a backup carries, declare `carriedRows`.** A restore and a `.qtap` import run no migrations, so a file from before the migration brings its rows in unchanged. Say what such a file needs:

```typescript
  carriedRows: { repair: myRowRepair },
  // or, when an older file is right as it is:
  carriedRows: { noRepair: 'the column is worked out again when the row is created' },
```

   The repair is a `RowRepair` in `migrations/lib/row-repairs/`, added to its `index.ts` in the order of the migrations. `carried-rows-declared.test.ts` fails without an answer. The rules are in [data-and-jobs.md](../docs/developer/rules/data-and-jobs.md#writing-migrations).

4. **If it changes the schema, regenerate the snapshot** new instances are created from: `npm run build:schema-bootstrap` (see [New instances](#new-instances-the-bootstrap)). Run `npm run build:cli-migrations` as well.

## Migration Dependencies

Migrations can declare dependencies on other migrations:

```typescript
export const myMigration: Migration = {
  id: 'my-migration-v1',
  dependsOn: ['sqlite-initial-schema-v1'],
  // ...
};
```

The MigrationRunner sorts migrations topologically to ensure dependencies run first.

## Migration State

Migration state is stored in SQLite in the `migrations_state` table:

```json
{
  "_id": "migration_state",
  "completedMigrations": [
    {
      "id": "migration-id-v1",
      "completedAt": "2026-01-21T12:00:00.000Z",
      "quilltapVersion": "2.7.0",
      "itemsAffected": 42,
      "message": "Updated 42 documents"
    }
  ],
  "lastChecked": "2026-01-21T12:00:00.000Z",
  "quilltapVersion": "2.7.0"
}
```

## Baseline (skipped migrations that can never have work)

The bootstrap settles every migration it covers on a new instance, so the baseline now matters for what is left: an instance built by the chain (the bootstrap declined or failed, or an older release created it), and a migration newer than the snapshot.

A migration whose `shouldRun()` answers false writes no ledger row, so it is asked again at every boot. That is right while legacy data may still arrive, and wrong when it never can: on a database created this boot the migrations run before the app creates its tables and seeds its rows, so every historical data pass answers "nothing to do" — and a later boot used to find rows written by current code and convert them as if they were legacy (the photo-to-vault pass nulled the seeded avatars; the about-character backfill re-attributed the seeded memories).

So the runner (`migrations/lib/baseline.ts`) writes a skipped migration to the ledger as settled, with a `Baselined without running: …` message and no `run()`, when:

- **the database is fresh** — the run began with an empty ledger and no tables (`isMainDatabaseEmpty`). The runner records that when the run starts (`freshRunVersion` in `migrations_metadata`, holding the running version) and removes it when a run finishes with nothing failed, deferred or unanswered, so a first boot that stops partway is still fresh at the next boot of the same version. A marker left by another version is removed and ignored; or
- **the migration predates the database** — its `introducedInVersion` is strictly older than the release recorded on the `sqlite-initial-schema-v1` ledger row (pre-release tags ignored, so a migration from the birth release itself stays armed).

It never baselines a migration whose `shouldRun()` threw, one deferred this boot, one with a dependency not yet settled, or one marked `skipMeansNotYet: true`.

**Set `skipMeansNotYet: true`** when your `shouldRun()` can answer false because it is waiting on something later in startup (a startup task setting an instance flag, as `drop-wardrobe-items-table-v1` does) rather than because there is nothing to do. Without it, a fresh database settles the migration before it ever gets its turn.

## Idempotency

All migrations must be idempotent:

1. **shouldRun()**: Check if migration actually needs to run
2. **Completion tracking**: Don't re-run completed migrations
3. **Safe operations**: Use `$set` instead of overwriting, check for existing data

## Failure Handling

- If a migration fails, the server **exits with code 1**
- Subsequent migrations are not attempted
- Fix the issue and restart the server
- The failed migration will be retried on next startup
- A migration whose `shouldRun()` **throws** is skipped for that start, written to no ledger and asked again at the next one. The runner raises a start-up warning for the user (`addMigrationWarning`, `migrations/lib/warnings.ts`) and lists the id in `MigrationRunResult.unanswered`. Migrations that depend on it wait with it and are listed in `deferred`, as for a deferred migration (#744), so a `shouldRun()` that threw at every start would hold back everything behind it for good. Guard every table and column a `shouldRun()` names: it must answer, not throw, on any schema it can meet. `__tests__/integration/migrations/should-run-never-throws.integration.test.ts` asks every registered migration against a database at the current schema, empty and with a row in every table
- A ledger that cannot be read fails the start, and so does a migration that ran but whose ledger row could not be written (`migrations/state.ts`)

## Logging

Migrations log extensively to help diagnose issues:

```typescript
logger.info('Migration started', {
  context: 'migration.my-migration',
  migrationId: 'my-migration-v1',
});

logger.debug('Processing documents', {
  context: 'migration.my-migration',
  count: 100,
});

logger.error('Migration failed', {
  context: 'migration.my-migration',
  error: 'Document not found',
});
```

## Testing Migrations

Before a release, the `migrations` step of the [release checklist](../.claude/release-checklist/migrations.md) walks all of this: the suites above, a review of every migration added since the last release, and an upgrade of a copy of a real instance.

1. **Local testing**:
   - Create test data with old format
   - Run `npm run dev`
   - Verify migrations run in logs
   - Check data format after migration

2. **Docker testing**:
   - Build fresh Docker image
   - Start with test data
   - Verify migrations run on startup
   - Restart - verify migrations are skipped

## Current Migrations

Only v2.7.0+ migrations are included in the codebase. Legacy migrations (v2.0.0–v2.6.x) have been removed.

| ID | Version | Description | Dependencies |
|----|---------|----|-----------|
| add-use-native-web-search-field-v1 | 2.7.0 | Add useNativeWebSearch field to connection profiles to decouple tool from native web search (SQLite only - no-op) | None |
| fix-missing-storage-keys-v1 | 2.7.0 | Fix missing storage keys in file records (SQLite only - no-op) | None |
| cleanup-orphan-file-records-v1 | 2.7.0 | Cleanup orphaned file records without mount points (SQLite only - no-op) | None |
| fix-orphan-persona-participants-v1 | 2.7.0 | Fix orphaned PERSONA participants in chats (SQLite only - no-op) | None |
| add-llm-logs-collection-v1 | 2.8.0 | Create llm_logs table with indexes for LLM logging (SQLite only - no-op) | None |
| migrate-to-centralized-data-dir-v1 | 2.8.0 | Retired in 4.20 (#736): it copied a data directory from the working directory or `~/.quilltap` into whatever instance was starting. Does nothing | create-mount-points-v1 |
| sqlite-initial-schema-v1 | 2.8.0 | Create SQLite database schema with all tables and indexes | None |
| create-mount-points-v1 | 2.7.0 | Create mount_points table and migrate files to use mount point system | sqlite-initial-schema-v1 |
| per-project-mount-points-v1 | 2.7.0 | Update schema for per-project mount points (SQLite only - no-op) | None |
| create-folder-entities-v1 | 2.7.0 | Create folder_entities table for folder management (SQLite only - no-op) | None |
| remove-auth-tables-v1 | 2.8.0 | Drop accounts and sessions tables (single-user mode) | None |
| reencrypt-api-keys-v1 | 2.8.0 | Re-encrypt API keys after single-user migration | remove-auth-tables-v1 |
| add-default-image-profile-field-v1 | 2.8.0 | Add defaultImageProfileId field to characters table | sqlite-initial-schema-v1 |
| migrate-user-plugins-to-site-v1 | 2.8.0 | Migrate per-user plugins to site-wide directory (single-user mode) | None |
| migrate-site-plugins-to-data-dir-v1 | 2.8.1 | Move plugins from app directory to data directory for persistence | None |
| drop-sync-tables-v1 | 2.8.0 | Remove all sync-related database tables | sqlite-initial-schema-v1 |
| add-chat-tool-settings-fields-v1 | 2.8.0 | Add tool settings fields to chats table (disabledTools, disabledToolGroups, forceToolsOnNextMessage) | sqlite-initial-schema-v1 |
| add-project-tool-settings-fields-v1 | 2.8.0 | Add default tool settings fields to projects table | sqlite-initial-schema-v1 |
| create-embedding-tables-v1 | 2.8.1 | Create tfidf_vocabularies and embedding_status tables for built-in embedding provider | sqlite-initial-schema-v1 |
| add-state-fields-v1 | 2.9.0 | Add state field to chats and projects tables for persistent JSON state storage | sqlite-initial-schema-v1 |
| add-auto-detect-rng-field-v1 | 2.9.0 | Add autoDetectRng field to chat_settings table for automatic RNG pattern detection | sqlite-initial-schema-v1 |
| add-compression-cache-field-v1 | 2.9.0 | Add compressionCache field to chats table for persistent compression results | sqlite-initial-schema-v1 |
| add-agent-mode-fields-v1 | 2.10.0 | Add agent mode fields to chat_settings, characters, projects, and chats tables | sqlite-initial-schema-v1 |
| add-story-backgrounds-fields-v1 | 2.10.0 | Add story backgrounds fields to chat_settings, chats, and projects tables | sqlite-initial-schema-v1 |
| add-chat-image-profile-field-v1 | 2.10.0 | Add imageProfileId field to chats table (move from per-participant to per-chat) | sqlite-initial-schema-v1 |
| add-dangerous-content-fields-v1 | 2.10.0 | Add dangerous content handling fields to chat_settings, connection_profiles, and image_profiles tables | sqlite-initial-schema-v1 |
| add-chat-danger-classification-fields-v1 | 2.10.0 | Add chat-level danger classification fields to chats table | sqlite-initial-schema-v1, add-dangerous-content-fields-v1 |
| fix-chat-updated-at-timestamps-v2 | 2.10.0 | Reset chat updatedAt and lastMessageAt to last actual message timestamp | sqlite-initial-schema-v1 |
| add-character-aliases-field-v1 | 2.10.0 | Add aliases field to characters table | sqlite-initial-schema-v1 |
| add-character-pronouns-field-v1 | 2.10.0 | Add pronouns field to characters table | sqlite-initial-schema-v1 |
| add-character-clothing-records-field-v1 | 2.10.0 | Add clothingRecords field to characters table | sqlite-initial-schema-v1 |
| fix-chat-message-counts | 2.10.0 | Reset chat messageCount to only count visible message bubbles (USER/ASSISTANT) | sqlite-initial-schema-v1 |
| add-memory-gate-fields-v1 | 2.10.0 | Add memory gate fields (reinforcement tracking, related links) to memories table | sqlite-initial-schema-v1 |
| migrate-legacy-jsonl-files-v1 | 3.0.0 | Retired in 4.20 (#736): it imported `public/data/files/files.jsonl` from the working directory. Does nothing | migrate-to-centralized-data-dir-v1 |
| add-chat-message-missing-columns-v1 | 3.0.0 | Add renderedHtml and dangerFlags columns to chat_messages, fix empty JSON strings | sqlite-initial-schema-v1 |
| normalize-vector-storage-v1 | 3.0.0 | Normalize vector embeddings from JSON text to Float32 BLOBs | sqlite-initial-schema-v1 |
| add-profile-allow-tool-use-field-v1 | 3.0.0 | Add allowToolUse field to connection profiles for master tool use override | sqlite-initial-schema-v1 |
| drop-mount-points-v1 | 3.0.0 | Remove mount points system entirely (tables and columns) | None |
| move-llm-logs-to-separate-db-v1 | 3.1.0 | Move llm_logs table to dedicated quilltap-llm-logs.db file | None |
| add-file-status-field-v1 | 3.1.0 | Add fileStatus field to files table for filesystem sync tracking | sqlite-initial-schema-v1 |
| restructure-file-storage-v1 | 3.1.0 | Restructure file storage from old users/{userId}/... layout to new flat layout | sqlite-initial-schema-v1 |
| restructure-file-storage-cleanup-v1 | 3.1.0 | Cleanup pass for file storage restructure (category dirs, thumbnails, .DS_Store) | None |
| fix-text-embeddings-after-update-v1 | 3.1.0 | Fix TEXT embeddings written by update path (should be Float32 BLOBs) | normalize-vector-storage-v1 |
| rename-persona-columns-v1 | 4.2.0 | Rename personaLinks → partnerLinks in characters, drop personaId from memories | sqlite-initial-schema-v1 |
| add-chat-refusal-ledger-v1 | 4.10.0 | Add the Concierge refusal ledger (moderationRefusalCount, lastModerationRefusalAt) to chats | add-chat-concierge-override-v1 |
| add-chat-concierge-mode-v1 | 4.10.0 | Add conciergeMode / conciergeModeSetBy / conciergeModeReason to chats and backfill them from the legacy Concierge pair (Moderated / Unmoderated / Locked) | add-chat-refusal-ledger-v1 |

**Notes**:
- Minimum supported version for upgrades is v2.7.0
- Total of 47 migrations from v2.7.0 to v4.2.0
- Migrations with no dependencies have no blockers
- Some migrations are no-ops for SQLite (legacy MongoDB support removed)
- See `migrations/scripts/index.ts` for the complete registry

## Previous System

The migration system was previously implemented as the `qtap-plugin-upgrade` plugin. This was changed because:

1. **Race conditions**: Migrations ran via plugin initialization, which happened after the server started accepting requests
2. **Timing issues**: API requests could arrive before migrations completed, causing Zod validation errors
3. **Complex orchestration**: Plugin enable/disable logic was fragile

The new system runs migrations in start-up **before** any requests are served, eliminating these issues.
