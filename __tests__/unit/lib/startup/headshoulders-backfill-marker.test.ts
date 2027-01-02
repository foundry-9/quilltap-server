/** The head-and-shoulders pass is recorded as done for the data it read, and for no other (refactor 5.1, S15.P3). */

jest.mock('@/lib/instance-settings/raw-sync', () => ({
  readInstanceSettingTextSync: jest.fn(() => null),
  writeInstanceSettingTextSync: jest.fn(),
  deleteInstanceSettingSync: jest.fn(),
}));

import { useFakeRepositories } from '../../../helpers/fake-repositories';
import { noteDataChange } from '@/lib/instance-settings/data-changes';
import { readInstanceSettingTextSync, writeInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { enqueueHeadShouldersBackfill } from '@/lib/startup/enqueue-headshoulders-backfill';

beforeEach(() => jest.clearAllMocks());

it('is recorded once every character was looked at', async () => {
  useFakeRepositories({ characters: { findAll: async () => [] } });
  await enqueueHeadShouldersBackfill();
  expect(jest.mocked(writeInstanceSettingTextSync).mock.calls).toEqual([['headshoulders_backfill_enqueued_v1', 'true']]);
});

it('is not recorded when a restore replaced the characters meanwhile', async () => {
  useFakeRepositories({ characters: { findAll: async () => { noteDataChange(); return []; } } });
  await enqueueHeadShouldersBackfill();
  expect(writeInstanceSettingTextSync).not.toHaveBeenCalled();
});

describe('a start after the pass has run', () => {
  const settings = new Map<string, string>();
  const read = jest.mocked(readInstanceSettingTextSync);
  const owed = () => JSON.parse(settings.get('headshoulders_owed_v1') ?? '[]') as string[];
  beforeEach(() => {
    settings.clear();
    settings.set('headshoulders_backfill_enqueued_v1', 'true');
    settings.set('headshoulders_owed_v1', '["gone","unread","done"]');
    read.mockImplementation((key) => settings.get(key) ?? null);
    jest.mocked(writeInstanceSettingTextSync).mockImplementation((key, value) => { settings.set(key, value); return true; });
  });

  it('keeps on the list a character that cannot be read now, and no other', async () => {
    useFakeRepositories({ characters: { readEvery: async () => ({
      rows: [{ id: 'done', characterDocumentMountPointId: 'vault', physicalDescription: null }, { id: 'otto' }],
      skipped: [{ id: 'unread', reason: 'store-unreadable', issues: [] }],
    }) } } as never);
    expect(await enqueueHeadShouldersBackfill()).toMatchObject({ scanned: 1, enqueued: 0, alreadyDone: false });
    expect(owed()).toEqual(['unread']);
  });

  it('queues nobody when the marker cannot be read: that is not "never run"', async () => {
    const repos = useFakeRepositories();
    read.mockImplementation(() => { throw new Error('database is locked'); });
    await expect(enqueueHeadShouldersBackfill()).rejects.toThrow('database is locked');
    expect(repos.mocks.characters.findAll).not.toHaveBeenCalled();
  });
});
