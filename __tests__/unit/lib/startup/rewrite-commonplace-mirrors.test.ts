/** The one-time Commonplace rewrite is recorded only when every file landed, and never on a failed read. */

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/instance-settings/raw-sync', () => ({
  readInstanceSettingTextSync: jest.fn(),
  writeInstanceSettingTextSync: jest.fn(),
  deleteInstanceSettingSync: jest.fn(() => true),
}));
jest.mock('@/lib/memory/commonplace-mirror', () => ({ rewriteCommonplaceMirror: jest.fn() }));

import { requireCommonplaceMirrorRewrite, rewriteCommonplaceMirrorsOnce } from '@/lib/startup/rewrite-commonplace-mirrors';
import { getRepositories } from '@/lib/repositories/factory';
import { readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { rewriteCommonplaceMirror } from '@/lib/memory/commonplace-mirror';

const findDigestBuckets = jest.fn();
beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(readInstanceSettingTextSync).mockReturnValue(null);
  jest.mocked(getRepositories).mockReturnValue({ memories: { findDigestBuckets } } as never);
  findDigestBuckets.mockResolvedValue([
    { characterId: 'a', aboutCharacterId: 'x' }, { characterId: 'b', aboutCharacterId: 'x' },
    { characterId: 'a', aboutCharacterId: 'a' },
  ]);
  jest.mocked(rewriteCommonplaceMirror).mockResolvedValue({ written: 1, failed: 0 });
});

it('visits each holder once with all its subjects and records the pass', async () => {
  expect(await rewriteCommonplaceMirrorsOnce()).toEqual({ alreadyDone: false, holders: 2, written: 2, failed: 0 });
  expect(jest.mocked(rewriteCommonplaceMirror).mock.calls.map((c) => c.slice(0, 2))).toEqual([['a', ['x', 'a']], ['b', ['x']]]);
  expect(writeInstanceSettingTextSync).toHaveBeenCalledWith('commonplace_mirrors_rewritten_v1', 'true');
});

it('leaves the pass unrecorded when a file could not be written', async () => {
  jest.mocked(rewriteCommonplaceMirror).mockResolvedValueOnce({ written: 0, failed: 1 });
  await rewriteCommonplaceMirrorsOnce();
  expect(writeInstanceSettingTextSync).not.toHaveBeenCalled();
});

it('leaves the pass unrecorded when the digests cannot be read', async () => {
  findDigestBuckets.mockRejectedValue(new Error('disk'));
  await expect(rewriteCommonplaceMirrorsOnce()).rejects.toThrow('disk');
  expect(writeInstanceSettingTextSync).not.toHaveBeenCalled();
});

it('leaves the pass unrecorded when a restore landed while it ran', async () => {
  jest.mocked(rewriteCommonplaceMirror).mockImplementationOnce(async () => {
    requireCommonplaceMirrorRewrite([]);
    return { written: 1, failed: 0 };
  });
  await rewriteCommonplaceMirrorsOnce();
  expect(writeInstanceSettingTextSync).not.toHaveBeenCalled();
});

it('reads nothing once it is recorded', async () => {
  jest.mocked(readInstanceSettingTextSync).mockReturnValue('true');
  expect(await rewriteCommonplaceMirrorsOnce()).toMatchObject({ alreadyDone: true });
  expect(findDigestBuckets).not.toHaveBeenCalled();
});
