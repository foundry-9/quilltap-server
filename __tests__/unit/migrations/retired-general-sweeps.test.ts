/**
 * The 4.4 `_general/` sweeps are retired (#720): each keeps its id and its
 * place in the dependency order, records itself once, and touches nothing.
 *
 * Guards: migrations/lib/retired.ts and the retired sweeps under
 * migrations/scripts/.
 */

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: jest.fn(() => true),
}));

import type { Migration } from '../../../migrations/types';
import { retiredMigration } from '../../../migrations/lib/retired';
import { baselineReason } from '../../../migrations/lib/baseline';
import { migrateGeneralStoryBackgroundsToMountMigration } from '../../../migrations/scripts/migrate-general-story-backgrounds-to-mount';
import { migrateCharacterAvatarsToVaultsMigration } from '../../../migrations/scripts/migrate-character-avatars-to-vaults';
import { migrateRemainingGeneralToUploadsMigration } from '../../../migrations/scripts/migrate-remaining-general-to-uploads';
import { migrations } from '../../../migrations/scripts';

/** Each retired sweep, with the migrations it must still be ordered after. */
const RETIRED_SWEEPS: Array<[Migration, string[]]> = [
  [
    migrateGeneralStoryBackgroundsToMountMigration,
    ['provision-lantern-backgrounds-mount-v1', 'relink-files-to-mount-blobs-v1'],
  ],
  [
    migrateCharacterAvatarsToVaultsMigration,
    [
      'add-character-document-mount-point-field-v1',
      'convert-project-files-to-document-stores-v1',
      'relink-files-to-mount-blobs-v1',
    ],
  ],
  [
    migrateRemainingGeneralToUploadsMigration,
    [
      'provision-user-uploads-mount-v1',
      'migrate-general-story-backgrounds-to-mount-v1',
      'migrate-character-avatars-to-vaults-v1',
    ],
  ],
];

describe('retiredMigration', () => {
  it('builds a migration that records itself once and does nothing', async () => {
    const migration = retiredMigration({
      id: 'example-v1',
      description: 'Move the furniture',
      introducedInVersion: '1.2.0',
      dependsOn: ['earlier-v1'],
      reason: 'the room is gone',
    });

    expect(migration.id).toBe('example-v1');
    expect(migration.description).toBe('Retired: Move the furniture');
    expect(migration.dependsOn).toEqual(['earlier-v1']);
    expect(migration.resumable).toBeUndefined();
    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();
    expect(result).toMatchObject({ id: 'example-v1', success: true, itemsAffected: 0 });
    expect(result.message).toContain('the room is gone');
  });
});

describe.each(RETIRED_SWEEPS)('retired sweep %#', (migration, dependsOn) => {
  it(`${migration.id} keeps its id, order and 4.4.0 label, and does nothing`, async () => {
    expect(migration.dependsOn).toEqual(dependsOn);
    expect(migration.introducedInVersion).toBe('4.4.0');
    expect(migration.description).toMatch(/^Retired: /);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();
    expect(result.success).toBe(true);
    expect(result.itemsAffected).toBe(0);
    expect(result.message).toMatch(/^Retired without running: /);
  });

  it(`${migration.id} would also be settled by the baseline on a database born after 4.4`, () => {
    const reason = baselineReason(migration, {
      freshDatabase: false,
      bornVersion: '4.8.1',
      isSettled: () => true,
    });
    expect(reason).toMatch(/introduced in 4\.4\.0/);
  });
});

describe('the registry', () => {
  it('still lists all three sweeps, and the Uploads store they sat behind keeps its 4.4.0 label', () => {
    const byId = new Map(migrations.map((m) => [m.id, m]));
    for (const [migration] of RETIRED_SWEEPS) {
      expect(byId.get(migration.id)).toBe(migration);
    }
    expect(byId.get('provision-user-uploads-mount-v1')?.introducedInVersion).toBe('4.4.0');
  });
});
