/**
 * The one rule for "something still points at this `files` row", shared by
 * startup reconciliation and the `files/` watcher.
 */

import {
  hasOwnerLinks,
  isFileRecordReferenced,
  loadCharacterFileReferences,
} from '@/lib/file-storage/record-references';

const source = (rows: unknown[]) => ({ characters: { findAllRaw: jest.fn().mockResolvedValue(rows) } });

describe('loadCharacterFileReferences', () => {
  it('collects every column that names a file', async () => {
    const refs = await loadCharacterFileReferences(
      source([
        { defaultImageId: 'avatar-1' },
        { avatarOverrides: [{ imageId: 'override-1' }, { imageId: null }, {}, { imageId: 'override-2' }] },
        { archiveFileId: 'bundle-1', archivedAvatarFileId: 'tombstone-1' },
        { defaultImageId: null, avatarOverrides: null, archiveFileId: null, archivedAvatarFileId: null },
        {},
      ]) as never,
    );

    expect([...refs].sort()).toEqual(['avatar-1', 'bundle-1', 'override-1', 'override-2', 'tombstone-1']);
  });

  it('reads raw rows, so a character with a broken vault still counts', async () => {
    const repos = source([{ defaultImageId: 'avatar-1' }]);

    await loadCharacterFileReferences(repos as never);

    expect(repos.characters.findAllRaw).toHaveBeenCalledTimes(1);
  });

  it('throws when the characters cannot be read, rather than answering "nothing is referenced"', async () => {
    const repos = { characters: { findAllRaw: jest.fn().mockRejectedValue(new Error('no such table')) } };

    await expect(loadCharacterFileReferences(repos as never)).rejects.toThrow('no such table');
  });
});

describe('isFileRecordReferenced', () => {
  const refs = new Set(['avatar-1']);

  it('is true for a row a character names', () => {
    expect(isFileRecordReferenced({ id: 'avatar-1', linkedTo: [] }, refs)).toBe(true);
  });

  it('is true for a row linked to an owner', () => {
    expect(isFileRecordReferenced({ id: 'other', linkedTo: ['message-1'] }, refs)).toBe(true);
    expect(hasOwnerLinks({ linkedTo: ['message-1'] })).toBe(true);
  });

  it.each([[[]], [null], [undefined]])('is false for an unnamed row whose linkedTo is %j', (linkedTo) => {
    expect(isFileRecordReferenced({ id: 'other', linkedTo }, refs)).toBe(false);
    expect(hasOwnerLinks({ linkedTo })).toBe(false);
  });
});
