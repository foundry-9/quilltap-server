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
import { readSourceFiles, stripComments } from '../../../helpers/source-tree';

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

describe('one door', () => {
  const files = readSourceFiles({ roots: ['lib', 'server'] }).map((file) => ({ rel: file.rel, text: stripComments(file.text) }));
  const naming = (pattern: RegExp) => files.filter((file) => pattern.test(file.text)).map((file) => file.rel);

  it('is the only caller of the pointer setter', () => {
    expect(naming(/\bsetBuiltInStorePointer\b/).sort()).toEqual(['lib/instance-settings/index.ts', 'lib/mount-index/built-in-stores.ts']);
  });

  it('has no writer beside it', () => {
    const bypass = /\bwrite(?:Setting|InstanceSettingTextSync)\(\s*(?:['"](?:general|userUploads|lanternBackgrounds)MountPointId['"]|KEY_(?:GENERAL|USER_UPLOADS|LANTERN_BACKGROUNDS)_MOUNT_POINT_ID)/;
    expect(naming(bypass)).toEqual([]);
    expect(bypass.test("writeInstanceSettingTextSync('generalMountPointId', id)")).toBe(true);
    expect(bypass.test("writeSetting(KEY_LAST_MAINTENANCE_SWEEP_AT, now)")).toBe(false);
  });
});
