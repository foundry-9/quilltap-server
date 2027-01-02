/**
 * The bootstrap: a new instance's databases, created at the current schema.
 *
 * A new instance used to be built by replaying history: `sqlite-initial-schema-v1`
 * created the 2.8 schema and some 180 migrations then altered it, creating
 * tables that later ones dropped again. The bootstrap creates the main,
 * mount-index and LLM-logs databases directly at the schema that chain ends
 * at, and records the migrations as settled without running them (#712).
 *
 * The schema is `current-schema.generated.json`, a snapshot of the three
 * databases a full chain leaves. It is generated, committed and never edited:
 * `npm run build:schema-bootstrap` rewrites it, and
 * `bootstrap-matches-chain.integration.test.ts` builds one instance each way
 * and fails on any difference between them. A schema change therefore needs
 * its migration (for the instances that exist) and a regenerated snapshot
 * (for the ones that do not yet).
 *
 * What the bootstrap does not settle:
 *
 *   - a migration marked `provisionsNewInstance`, which gives a new instance
 *     rows it needs (the three provisioned document stores). The runner runs
 *     it over the created schema;
 *   - a migration the snapshot does not list, added since it was generated.
 *     It runs as it would on an upgrade, so a stale snapshot still ends at
 *     the right schema.
 *
 * Only a wholly new instance is bootstrapped: an empty ledger, a main
 * database with no tables, and mount-index and LLM-logs files that are absent
 * or empty. Anything else goes through the migration chain as before.
 *
 * @module migrations/bootstrap
 */

import fs from 'fs';
import type { Database as DatabaseType } from 'better-sqlite3';
import { getLLMLogsDatabasePath, getMountIndexDatabasePath } from '../../lib/paths';
import {
  MIGRATION_LEDGER_TABLES,
  ensureSQLiteDataDir,
  isMainDatabaseEmpty,
  openEncryptedSqlite,
  openOrCreateMountIndexDb,
} from '../lib/database-utils';
import { logger } from '../lib/logger';
import { recordCreatedAtCurrentSchema } from '../state';
import type { Migration, MigrationState } from '../types';
import snapshotJson from './current-schema.generated.json';
import { applySchema, hasNoTables, type DatabaseSchema, type SchemaSnapshot } from './schema-snapshot';

/** The committed snapshot the bootstrap creates databases from. */
export const CURRENT_SCHEMA = snapshotJson as unknown as SchemaSnapshot;

export type BootstrapOutcome =
  | {
      created: true;
      /** The ledger, with the settled migrations in it. */
      state: MigrationState;
      /** The migrations recorded as settled without running. */
      settled: string[];
    }
  | {
      created: false;
      /** Why this is not an instance the bootstrap creates. */
      reason: string;
    };

interface Sibling {
  label: string;
  path: string;
  open: () => DatabaseType;
  schema: DatabaseSchema;
}

/**
 * Create the instance's three databases at the current schema and settle the
 * migrations that lead to it, when the instance is wholly new. Answers
 * `created: false` with the reason when it is not, having changed nothing.
 *
 * The mount index and the LLM logs are created first, each in its own
 * transaction; the main database's tables and its ledger rows are written
 * last and together. A run that stops before then leaves a main database
 * that is still empty. If neither sibling was committed, the next boot runs
 * the bootstrap again. If one was, the next boot finds it with tables and
 * declines, and the runner builds the instance with the migration chain,
 * which ends at the same schema and rows (the drift test checks this with
 * both siblings committed).
 * Throws when a database cannot be opened or written.
 */
export function createInstanceAtCurrentSchema(
  state: MigrationState,
  migrations: Migration[],
): BootstrapOutcome {
  if (state.completedMigrations.length > 0) {
    return { created: false, reason: 'the migration ledger already has rows' };
  }
  if (!isMainDatabaseEmpty()) {
    return { created: false, reason: 'the main database already has tables' };
  }
  if (CURRENT_SCHEMA.migrationIds.length === 0 || CURRENT_SCHEMA.databases.main.objects.length === 0) {
    return { created: false, reason: 'the schema snapshot is empty' };
  }

  ensureSQLiteDataDir();
  const llmLogsPath = getLLMLogsDatabasePath();
  const siblings: Sibling[] = [
    { label: 'mount-index', path: getMountIndexDatabasePath(), open: () => openOrCreateMountIndexDb(), schema: CURRENT_SCHEMA.databases.mountIndex },
    { label: 'llm-logs', path: llmLogsPath, open: () => openEncryptedSqlite(llmLogsPath), schema: CURRENT_SCHEMA.databases.llmLogs },
  ];

  const opened: Array<{ sibling: Sibling; db: DatabaseType }> = [];
  try {
    // Both are looked at before either is written: an instance with data in
    // one of them is not new, and its databases are left to the migrations.
    for (const sibling of siblings) {
      const existed = fs.existsSync(sibling.path);
      const db = sibling.open();
      opened.push({ sibling, db });
      if (existed && !hasNoTables(db)) {
        return { created: false, reason: `the ${sibling.label} database already has tables` };
      }
    }

    for (const { sibling, db } of opened) {
      const created = db.transaction(() => applySchema(db, sibling.schema))();
      logger.debug('Created a database at the current schema', {
        context: 'migrations.bootstrap',
        database: sibling.label,
        objects: created,
      });
    }
  } finally {
    for (const { sibling, db } of opened) {
      try {
        db.close();
      } catch (error) {
        logger.warn('Could not close a database after creating its schema', {
          context: 'migrations.bootstrap',
          database: sibling.label,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  const covered = new Set(CURRENT_SCHEMA.migrationIds);
  const settled = migrations
    .filter((migration) => covered.has(migration.id) && !migration.provisionsNewInstance)
    .map((migration) => migration.id);

  const nextState = recordCreatedAtCurrentSchema(state, settled, (db) => {
    const created = applySchema(db, CURRENT_SCHEMA.databases.main);
    logger.debug('Created a database at the current schema', {
      context: 'migrations.bootstrap',
      database: 'main',
      objects: created,
    });
  });

  logger.info('Created the instance at the current schema', {
    context: 'migrations.bootstrap',
    settled: settled.length,
    leftToRun: migrations.length - settled.length,
  });
  return { created: true, state: nextState, settled };
}

/** The ledger tables are the runner's own and are never part of the main snapshot. */
export const MAIN_SNAPSHOT_EXCLUDED_TABLES = MIGRATION_LEDGER_TABLES;
