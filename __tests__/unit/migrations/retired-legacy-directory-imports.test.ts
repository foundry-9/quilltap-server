/**
 * The two migrations that imported data from outside the instance are retired
 * (#736): each keeps its id and its place in the dependency order, records
 * itself once, and reads neither the working directory nor the home folder.
 *
 * Guards: migrations/scripts/migrate-to-centralized-data-dir.ts and
 * migrations/scripts/migrate-legacy-jsonl-files.ts
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: jest.fn(() => true),
}));

import { migrateToCentralizedDataDirMigration } from '../../../migrations/scripts/migrate-to-centralized-data-dir';
import { migrateLegacyJsonlFilesMigration } from '../../../migrations/scripts/migrate-legacy-jsonl-files';
import { migrations } from '../../../migrations/scripts';

const RETIRED = [
  { migration: migrateToCentralizedDataDirMigration, dependsOn: ['create-mount-points-v1'] },
  { migration: migrateLegacyJsonlFilesMigration, dependsOn: ['migrate-to-centralized-data-dir-v1'] },
];

describe.each(RETIRED)('$migration.id', ({ migration, dependsOn }) => {
  it('keeps its id, its place in the order and its registry entry', () => {
    expect(migration.dependsOn).toEqual(dependsOn);
    expect(migration.description).toMatch(/^Retired: /);
    expect(migrations.find((m) => m.id === migration.id)).toBe(migration);
  });

  it('records itself once and copies nothing from a working directory that holds legacy data', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-legacy-import-'));
    const instance = fs.mkdtempSync(path.join(os.tmpdir(), 'retired-legacy-instance-'));
    const previousCwd = process.cwd();
    const previousDataDir = process.env.QUILLTAP_DATA_DIR;
    try {
      // Another instance's data, where the old migrations looked for it.
      fs.mkdirSync(path.join(cwd, 'data'), { recursive: true });
      fs.writeFileSync(path.join(cwd, 'data', 'quilltap.db'), 'not ours');
      fs.writeFileSync(path.join(cwd, 'data', 'quilltap-mount-index.db'), 'not ours');
      fs.mkdirSync(path.join(cwd, 'public', 'data', 'files', 'storage'), { recursive: true });
      fs.writeFileSync(path.join(cwd, 'public', 'data', 'files', 'files.jsonl'), '{"id":"file-1"}\n');
      process.chdir(cwd);
      process.env.QUILLTAP_DATA_DIR = instance;

      expect(await migration.shouldRun()).toBe(true);
      const result = await migration.run();

      expect(result).toMatchObject({ success: true, itemsAffected: 0 });
      expect(result.message).toMatch(/^Retired without running: /);
      expect(fs.readdirSync(instance)).toEqual([]);
      expect(fs.existsSync(path.join(cwd, 'data', '.MIGRATED'))).toBe(false);
    } finally {
      process.chdir(previousCwd);
      if (previousDataDir === undefined) delete process.env.QUILLTAP_DATA_DIR;
      else process.env.QUILLTAP_DATA_DIR = previousDataDir;
      fs.rmSync(cwd, { recursive: true, force: true });
      fs.rmSync(instance, { recursive: true, force: true });
    }
  });
});
