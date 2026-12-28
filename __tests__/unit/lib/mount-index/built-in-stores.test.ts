/**
 * The door for the three built-in stores (`lib/mount-index/built-in-stores.ts`;
 * refactor 5.1, S15.P1): it is the parent's alone, and nothing else outside the
 * migrations and a restore writes the pointers. What it does to a real
 * instance is `__tests__/integration/lib/backup/built-in-stores-after-wipe.integration.test.ts`.
 */

jest.mock('@/lib/process/runtime', () => ({
  ...jest.requireActual('@/lib/process/runtime'),
  isJobChild: () => true,
}));

import { getRepositories } from '@/lib/repositories/factory';
import { rawQuery } from '@/lib/database/manager';
import { InstanceSettingsWriteInChildError, setBuiltInStorePointer } from '@/lib/instance-settings';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { defineFence } from '../../../helpers/fence';

describe('in the job child', () => {
  it('makes nothing, since its writes would wait for the end of the job', async () => {
    jest.mocked(getRepositories).mockClear();
    await expect(ensureBuiltInStores()).rejects.toThrow('parent process only');
    expect(getRepositories).not.toHaveBeenCalled();
  });

  it('writes no pointer', async () => {
    await expect(setBuiltInStorePointer('generalMountPointId', 'a-store')).rejects.toThrow(InstanceSettingsWriteInChildError);
    expect(rawQuery).not.toHaveBeenCalled();
  });
});

defineFence({
  name: 'the pointer setter',
  door: 'ensureBuiltInStores (lib/mount-index/built-in-stores.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/mount-index/built-in-stores.ts', 'server/main.ts'],
  find: /\bsetBuiltInStorePointer\b/,
  allowed: {
    'lib/instance-settings/index.ts': 'defines the setter',
    'lib/mount-index/built-in-stores.ts': 'the door itself',
  },
  catches: ["await setBuiltInStorePointer('generalMountPointId', id)"],
  passes: ['await ensureBuiltInStores()'],
});

defineFence({
  name: 'built-in store pointers written as plain settings',
  door: 'ensureBuiltInStores (lib/mount-index/built-in-stores.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/mount-index/built-in-stores.ts', 'server/main.ts'],
  find: /\bwrite(?:Setting|InstanceSettingTextSync)\(\s*(?:['"](?:general|userUploads|lanternBackgrounds)MountPointId['"]|KEY_(?:GENERAL|USER_UPLOADS|LANTERN_BACKGROUNDS)_MOUNT_POINT_ID)/,
  catches: ["writeInstanceSettingTextSync('generalMountPointId', id)", 'writeSetting(KEY_USER_UPLOADS_MOUNT_POINT_ID, id)'],
  passes: ['writeSetting(KEY_LAST_MAINTENANCE_SWEEP_AT, now)'],
});
