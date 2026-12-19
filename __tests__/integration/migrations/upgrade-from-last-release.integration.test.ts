/**
 * An instance at the schema the last release shipped upgrades to the current
 * schema, and has nothing left to do at the start after that.
 *
 * The snapshot a new instance is created from
 * (`migrations/bootstrap/current-schema.generated.json`) is, in the last
 * release's tree, the schema every instance of that release has once its
 * repositories have been used. This suite creates an instance from that copy,
 * with the migrations the release knew recorded as settled, and starts the
 * current code on it. The migrations added since then run over it as they do
 * on a real upgrade: against tables the repositories have already made, and
 * not in the middle of a chain that began at the 2.8 schema, which is the only
 * place the other suites run them.
 *
 * It fails when a migration fails, is deferred or cannot answer; when the
 * upgraded schema of any of the three databases differs from the snapshot new
 * instances are created from; and when a second start runs anything or
 * changes the schema. The tables are empty, so it says nothing about what a
 * migration does to rows.
 *
 * The release is the one `scripts/last-release-tag.sh` names;
 * `UPGRADE_FROM_REF=<commit or tag>` starts from another. Without a released
 * snapshot to read (a shallow clone, or a release from before #712) the suite
 * is skipped and says why; with `UPGRADE_FROM_REF` set, that is a failure.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));
// The bootstrap creates the instance from the last release's snapshot instead
// of today's. It then settles the migrations that snapshot lists and leaves
// the newer ones to run, which is an upgrade from that release.
jest.mock('@/migrations/bootstrap/current-schema.generated.json', () => {
  const released = require('../../helpers/released-schema').findReleasedSchema();
  return released.found
    ? released.snapshot
    : jest.requireActual('@/migrations/bootstrap/current-schema.generated.json');
});

import type { Database as DatabaseType } from 'better-sqlite3';
import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { findReleasedSchema } from '../../helpers/released-schema';
import { getLLMLogsDatabasePath, getMountIndexDatabasePath, getSQLiteDatabasePath } from '@/lib/paths';
import { MAIN_SNAPSHOT_EXCLUDED_TABLES } from '@/migrations/bootstrap';
import { readSchema, type DatabaseSchema, type SchemaSnapshot } from '@/migrations/bootstrap/schema-snapshot';
import { openEncryptedSqlite } from '@/migrations/lib/database-utils';
import { migrations } from '@/migrations/scripts';
import { loadMigrationState } from '@/migrations/state';
import type { MigrationRunResult } from '@/migrations/types';

const released = findReleasedSchema();
const CURRENT = jest.requireActual<SchemaSnapshot>('@/migrations/bootstrap/current-schema.generated.json');

const DATABASES: Array<{ key: keyof SchemaSnapshot['databases']; label: string; file: () => string }> = [
  { key: 'main', label: 'main', file: getSQLiteDatabasePath },
  { key: 'mountIndex', label: 'mount-index', file: getMountIndexDatabasePath },
  { key: 'llmLogs', label: 'llm-logs', file: getLLMLogsDatabasePath },
];

/** A schema as sorted lines. The order objects were created in is not part of it. */
function linesOf(label: string, schema: DatabaseSchema): string[] {
  return [
    `${label} user_version ${schema.userVersion}`,
    ...schema.objects.map((object) => `${label} ${object.type} ${object.name} on ${object.table}: ${object.sql}`),
  ].sort();
}

function snapshotLines(snapshot: SchemaSnapshot): string[] {
  return DATABASES.flatMap(({ key, label }) => linesOf(label, snapshot.databases[key]));
}

/** The three databases of the running instance, read as the snapshot's generator reads them. */
function instanceLines(): string[] {
  return DATABASES.flatMap(({ key, label, file }) => {
    const db: DatabaseType = openEncryptedSqlite(file());
    try {
      return linesOf(label, readSchema(db, key === 'main' ? MAIN_SNAPSHOT_EXCLUDED_TABLES : new Set()));
    } finally {
      db.close();
    }
  });
}

if (!released.found) {
  describe('an instance at the last release\'s schema', () => {
    if (released.requested) {
      it('has a released schema to start from', () => {
        throw new Error(`UPGRADE_FROM_REF: ${released.reason}`);
      });
    } else {
      process.stdout.write(`upgrade-from-last-release: skipped, ${released.reason}\n`);
      it.skip(`upgrades to the current schema (skipped: ${released.reason})`, () => undefined);
    }
  });
} else {
  const releasedIds = new Set(released.snapshot.migrationIds);
  const provisioners = new Set(migrations.filter((m) => m.provisionsNewInstance).map((m) => m.id));
  /** The migrations the release did not have. */
  const added = migrations.filter((migration) => !releasedIds.has(migration.id));

  describe(`an instance at the schema of ${released.ref}`, () => {
    let instance: RealInstance;
    let firstStart: MigrationRunResult;
    let secondStart: MigrationRunResult;
    let afterFirstStart: string[];
    let afterSecondStart: string[];
    let recorded: Set<string>;

    beforeAll(async () => {
      // Throws, naming the migration, if any one failed (deferred or not).
      instance = await startRealInstance('upgrade-from-release', {
        afterMigrations: (_baseDir, result) => {
          firstStart = result;
        },
      });
      // The repositories have been used, as after a real first start.
      afterFirstStart = instanceLines();

      const { migrationRunner } = await import('@/migrations');
      secondStart = await migrationRunner.runMigrations();
      afterSecondStart = instanceLines();
      recorded = new Set((await loadMigrationState()).completedMigrations.map((record) => record.id));

      const ran = new Set(firstStart.results.map((result) => result.id));
      const settled = new Set(firstStart.baselined ?? []);
      process.stdout.write(
        [
          `upgrade-from-last-release: from ${released.ref}, ${added.length} migration(s) the release did not have`,
          ...added.map((migration) => {
            const outcome = ran.has(migration.id)
              ? 'ran'
              : settled.has(migration.id)
                ? 'had nothing to do'
                : recorded.has(migration.id)
                  ? 'recorded'
                  : 'not recorded (waiting)';
            return `  ${migration.id}: ${outcome}`;
          }),
          '',
        ].join('\n'),
      );
    }, 480_000);

    afterAll(async () => {
      await instance?.stop();
    });

    it('was created from the released snapshot, not the current one', () => {
      expect(firstStart.createdAtCurrentSchema).toHaveLength(
        migrations.filter((m) => releasedIds.has(m.id) && !provisioners.has(m.id)).length,
      );
    });

    it('runs only the migrations added since the release, and none fails or cannot answer', () => {
      expect(firstStart.success).toBe(true);
      expect(firstStart.failed ?? []).toEqual([]);
      expect(firstStart.deferred).toBeUndefined();
      expect(firstStart.unanswered).toBeUndefined();
      const allowed = new Set([...provisioners, ...added.map((migration) => migration.id)]);
      expect(firstStart.results.map((result) => result.id).filter((id) => !allowed.has(id))).toEqual([]);
    });

    it('ends at the schema new instances are created at, in all three databases', () => {
      // A difference means a migration added since the release does not do on
      // a released database what it does in the chain, or the committed
      // snapshot is stale (`npm run build:schema-bootstrap`).
      expect(afterFirstStart).toEqual(snapshotLines(CURRENT));
    });

    it('leaves no migration unrecorded unless it waits on a start-up task', () => {
      const unrecorded = migrations
        .filter((migration) => !recorded.has(migration.id) && !migration.skipMeansNotYet)
        .map((migration) => migration.id);
      expect(unrecorded).toEqual([]);
    });

    it('has nothing to run at the next start, which leaves the schema alone', () => {
      expect(secondStart.success).toBe(true);
      expect(secondStart.results.map((result) => result.id)).toEqual([]);
      expect(secondStart.deferred).toBeUndefined();
      expect(secondStart.unanswered).toBeUndefined();
      expect(afterSecondStart).toEqual(afterFirstStart);
    });
  });
}
