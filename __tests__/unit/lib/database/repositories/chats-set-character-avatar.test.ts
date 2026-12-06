/**
 * @jest-environment node
 *
 * `ChatsRepository.setCharacterAvatar` binds one character's avatar in a chat
 * by merging that one key into the stored `characterAvatars` map. Two avatar
 * jobs for one chat (a held refresh releases several at once) each buffer
 * their own key; the parent replays them in turn against the live row, so the
 * second leaves the first's binding in place.
 */

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});

import { ChatsRepository } from '@/lib/database/repositories/chats.repository';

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

function entry(imageId: string) {
  return { imageId, generatedAt: '2026-12-05T00:00:00.000Z', afterMessageCount: 3 };
}

describe('ChatsRepository.setCharacterAvatar', () => {
  it('keeps both bindings when two jobs bind different characters in one chat', async () => {
    const repo = new ChatsRepository();
    const collection = fakeCollection({ id: 'chat-1', characterAvatars: {} });
    jest.spyOn(repo as any, 'getCollection').mockResolvedValue(collection);

    await repo.setCharacterAvatar('chat-1', 'char-a', entry('img-a'));
    await repo.setCharacterAvatar('chat-1', 'char-b', entry('img-b'));

    expect(collection.row?.characterAvatars).toEqual({
      'char-a': entry('img-a'),
      'char-b': entry('img-b'),
    });
  });

  it('replaces only its own key, reading a JSON-string column', async () => {
    const repo = new ChatsRepository();
    const collection = fakeCollection({
      id: 'chat-1',
      characterAvatars: JSON.stringify({ 'char-a': entry('old-a'), 'char-b': entry('img-b') }),
    });
    jest.spyOn(repo as any, 'getCollection').mockResolvedValue(collection);

    const written = await repo.setCharacterAvatar('chat-1', 'char-a', entry('new-a'));

    expect(written).toBe(true);
    expect(collection.row?.characterAvatars).toEqual({
      'char-a': entry('new-a'),
      'char-b': entry('img-b'),
    });
  });

  it('writes nothing for a chat that is gone', async () => {
    const repo = new ChatsRepository();
    const collection = fakeCollection(null);
    jest.spyOn(repo as any, 'getCollection').mockResolvedValue(collection);

    expect(await repo.setCharacterAvatar('chat-1', 'char-a', entry('img-a'))).toBe(false);
    expect(collection.updateOne).not.toHaveBeenCalled();
  });
});
