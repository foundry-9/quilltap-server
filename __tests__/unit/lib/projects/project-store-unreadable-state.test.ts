/**
 * #700: the store overlay reads an unparseable `state.json` as `{}`; its
 * `readUnreadableState` says so, with the raw text, so the State dialog can
 * show it instead of an empty object a save would write over the file.
 */

import { readDatabaseDocumentIfExists } from '@/lib/mount-index/database-store';
import { readProjectStoreUnreadableState } from '@/lib/projects/project-store/overlay';
import { readGroupStoreUnreadableState } from '@/lib/groups/group-store/overlay';

jest.mock('@/lib/mount-index/database-store', () => ({
  readDatabaseDocumentIfExists: jest.fn(),
  writeDatabaseDocument: jest.fn(),
}));

const mockRead = readDatabaseDocumentIfExists as jest.Mock;
const row = { id: 'x1', officialMountPointId: 'm1' };

describe('readUnreadableState (#700)', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('answers null, reading nothing, for a row with no store', async () => {
    await expect(readGroupStoreUnreadableState({ id: 'x1', officialMountPointId: null })).resolves.toBeNull();
    expect(mockRead).not.toHaveBeenCalled();
  });

  it('answers null for an absent state.json', async () => {
    mockRead.mockResolvedValue(null);
    await expect(readProjectStoreUnreadableState(row)).resolves.toBeNull();
    expect(mockRead).toHaveBeenCalledWith('m1', 'state.json');
  });

  it('answers null for a usable state.json', async () => {
    mockRead.mockResolvedValue('{"lanternOil":12}');
    await expect(readGroupStoreUnreadableState(row)).resolves.toBeNull();
  });

  it('carries the raw text of an unparseable state.json', async () => {
    const raw = '{\n   lanternOil: 12\n}';
    mockRead.mockResolvedValue(raw);
    const found = await readGroupStoreUnreadableState(row);
    expect(found).toEqual({ raw, error: expect.any(String) });
  });

  it('throws when the file cannot be read at all, never answering "fine"', async () => {
    mockRead.mockRejectedValue(new Error('store offline'));
    await expect(readProjectStoreUnreadableState(row)).rejects.toThrow('store offline');
  });
});
