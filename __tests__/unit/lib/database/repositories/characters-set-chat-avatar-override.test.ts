/**
 * `CharactersRepository.setChatAvatarOverride` sets one chat's face by merging
 * that one entry into the stored `avatarOverrides` list, so an avatar job that
 * read its character before a long image call cannot put back the face another
 * chat had then (#900). `lib/chat/chat-avatar.ts` writes through it too.
 */

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});

import { CharacterArchivedError, CharactersRepository } from '@/lib/database/repositories/characters.repository';
import { clearChatAvatar, setChatAvatar } from '@/lib/chat/chat-avatar';

const CHAR = 'char-1';

/** A one-row collection that keeps what is written, like the real table. */
function fakeCollection(initial: Record<string, unknown> | null) {
  let row = initial ? { ...initial } : null;
  return {
    get row() {
      return row;
    },
    findOne: jest.fn(async () => (row ? { ...row } : null)),
    updateOne: jest.fn(async (_filter: unknown, update: { $set: Record<string, unknown> }) => {
      if (!row) return { matchedCount: 0 };
      row = { ...row, ...update.$set };
      return { matchedCount: 1 };
    }),
  };
}

function setUp(initial: Record<string, unknown> | null) {
  const repo = new CharactersRepository();
  const collection = fakeCollection(initial);
  jest.spyOn(repo as any, 'getCollection').mockResolvedValue(collection);
  return { repo, collection };
}

describe('CharactersRepository.setChatAvatarOverride', () => {
  it('keeps each chat\'s entry when two chats are set in turn', async () => {
    const { repo, collection } = setUp({ id: CHAR, avatarOverrides: [] });

    expect(await repo.setChatAvatarOverride(CHAR, 'chat-a', 'img-a')).toBe(true);
    expect(await repo.setChatAvatarOverride(CHAR, 'chat-b', 'img-b')).toBe(true);

    expect(collection.row?.avatarOverrides).toEqual([
      { chatId: 'chat-a', imageId: 'img-a' },
      { chatId: 'chat-b', imageId: 'img-b' },
    ]);
  });

  it('replaces only its own chat\'s entry, reading a JSON-string column, and writes one column', async () => {
    const { repo, collection } = setUp({
      id: CHAR,
      avatarOverrides: JSON.stringify([{ chatId: 'chat-a', imageId: 'old' }, { chatId: 'chat-b', imageId: 'img-b' }]),
    });

    await repo.setChatAvatarOverride(CHAR, 'chat-a', 'new');

    expect(collection.row?.avatarOverrides).toEqual([
      { chatId: 'chat-b', imageId: 'img-b' },
      { chatId: 'chat-a', imageId: 'new' },
    ]);
    expect(Object.keys(collection.updateOne.mock.calls[0][1].$set).sort()).toEqual(['avatarOverrides', 'updatedAt']);
  });

  it('removes the entry with null', async () => {
    const { repo, collection } = setUp({
      id: CHAR,
      avatarOverrides: [{ chatId: 'chat-a', imageId: 'img-a' }, { chatId: 'chat-b', imageId: 'img-b' }],
    });

    await repo.setChatAvatarOverride(CHAR, 'chat-a', null);

    expect(collection.row?.avatarOverrides).toEqual([{ chatId: 'chat-b', imageId: 'img-b' }]);
  });

  it('writes nothing when nothing would change, or the character is gone', async () => {
    const same = setUp({ id: CHAR, avatarOverrides: [{ chatId: 'chat-a', imageId: 'img-a' }] });
    expect(await same.repo.setChatAvatarOverride(CHAR, 'chat-a', 'img-a')).toBe(false);
    expect(await same.repo.setChatAvatarOverride(CHAR, 'chat-z', null)).toBe(false);
    expect(same.collection.updateOne).not.toHaveBeenCalled();

    const gone = setUp(null);
    expect(await gone.repo.setChatAvatarOverride(CHAR, 'chat-a', 'img-a')).toBe(false);
    expect(gone.collection.updateOne).not.toHaveBeenCalled();
  });

  it('refuses an archived character', async () => {
    const { repo, collection } = setUp({ id: CHAR, avatarOverrides: [], archivedAt: '2026-12-01T00:00:00.000Z' });

    await expect(repo.setChatAvatarOverride(CHAR, 'chat-a', 'img-a')).rejects.toThrow(CharacterArchivedError);
    expect(collection.updateOne).not.toHaveBeenCalled();
  });

  it('has nothing to refuse when an archived character already has that face', async () => {
    const { repo, collection } = setUp({
      id: CHAR,
      avatarOverrides: [{ chatId: 'chat-a', imageId: 'img-a' }],
      archivedAt: '2026-12-01T00:00:00.000Z',
    });

    expect(await repo.setChatAvatarOverride(CHAR, 'chat-a', 'img-a')).toBe(false);
    expect(await repo.setChatAvatarOverride(CHAR, 'chat-b', null)).toBe(false);
    expect(collection.updateOne).not.toHaveBeenCalled();
  });
});

describe('a hand-set chat avatar keeps what another chat was given meanwhile', () => {
  function handSet() {
    const { repo, collection } = setUp({
      id: CHAR,
      avatarOverrides: [{ chatId: 'chat-a', imageId: 'img-a' }, { chatId: 'chat-b', imageId: 'old-b' }],
    });
    jest.spyOn(repo, 'findById').mockImplementation(async () => ({ ...collection.row }) as any);
    const record = jest.fn(async () => {
      // Another writer changes chat B between the read and the write.
      await repo.setChatAvatarOverride(CHAR, 'chat-b', 'new-b');
    });
    return { collection, record, repos: { characters: repo, avatarTimeline: { record } } as any };
  }

  it('setChatAvatar', async () => {
    const { collection, record, repos } = handSet();
    const outcome = await setChatAvatar(repos, { chatId: 'chat-a', characterId: CHAR, imageId: 'next-a', source: 'operator' });

    expect(outcome).toEqual({ ok: true, previousImageId: 'img-a' });
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ imageId: 'next-a', priorImageId: 'img-a' }));
    expect(collection.row?.avatarOverrides).toEqual([
      { chatId: 'chat-b', imageId: 'new-b' },
      { chatId: 'chat-a', imageId: 'next-a' },
    ]);
  });

  it('clearChatAvatar', async () => {
    const { collection, repos } = handSet();
    const outcome = await clearChatAvatar(repos, { chatId: 'chat-a', characterId: CHAR, source: 'operator-removed' });

    expect(outcome).toEqual({ ok: true, previousImageId: 'img-a' });
    expect(collection.row?.avatarOverrides).toEqual([{ chatId: 'chat-b', imageId: 'new-b' }]);
  });
});
