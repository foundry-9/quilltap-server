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
import { deleteInstanceSettingSync, readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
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
  jest.mocked(rewriteCommonplaceMirror).mockResolvedValue({ written: 1, failed: 0, waiting: 0 });
});

it('visits each holder once with all its subjects and records the pass', async () => {
  expect(await rewriteCommonplaceMirrorsOnce()).toEqual({ alreadyDone: false, holders: 2, written: 2, failed: 0 });
  expect(jest.mocked(rewriteCommonplaceMirror).mock.calls.map((c) => c.slice(0, 2))).toEqual([['a', ['x', 'a']], ['b', ['x']]]);
  expect(writeInstanceSettingTextSync).toHaveBeenCalledWith('commonplace_mirrors_rewritten_v2', 'true');
});

it('leaves the pass unrecorded when a file could not be written', async () => {
  jest.mocked(rewriteCommonplaceMirror).mockResolvedValueOnce({ written: 0, failed: 1, waiting: 0 });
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
    return { written: 1, failed: 0, waiting: 0 };
  });
  await rewriteCommonplaceMirrorsOnce();
  expect(writeInstanceSettingTextSync).not.toHaveBeenCalled();
});

describe('the files that are owed', () => {
  const OWED = 'commonplace_files_owed_v1';
  const settings = (rows: Record<string, string>) =>
    jest.mocked(readInstanceSettingTextSync).mockImplementation((key) => rows[key] ?? null);

  it('are written though the pass was recorded, by holder', async () => {
    settings({ commonplace_mirrors_rewritten_v2: 'true', [OWED]: '[["a","gone"],["b","x"],["a","x"]]' });
    expect(await rewriteCommonplaceMirrorsOnce()).toMatchObject({ alreadyDone: true });
    expect(jest.mocked(rewriteCommonplaceMirror).mock.calls).toEqual([['a', ['gone', 'x']], ['b', ['x']]]);
  });

  it('make the pass due after a restore of an archive that had some, whatever its marker says', () => {
    const marker = { key: 'commonplace_mirrors_rewritten_v2', value: 'true' };
    expect(requireCommonplaceMirrorRewrite([marker, { key: OWED, value: '[]' }])).toBe(false);
    expect(requireCommonplaceMirrorRewrite([marker, { key: OWED, value: '[["a","x"]]' }])).toBe(true);
  });
});

it('answers that nothing was cleared when no database is open', () => {
  jest.mocked(deleteInstanceSettingSync).mockReturnValueOnce(false);
  expect(requireCommonplaceMirrorRewrite([])).toBe(false);
});

it('reads no digest once it is recorded', async () => {
  jest.mocked(readInstanceSettingTextSync).mockReturnValue('true');
  expect(await rewriteCommonplaceMirrorsOnce()).toMatchObject({ alreadyDone: true });
  expect(findDigestBuckets).not.toHaveBeenCalled();
});
