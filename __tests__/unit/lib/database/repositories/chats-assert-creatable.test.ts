/**
 * #968: `ChatsRepository.assertCreatable` answers what `create` would refuse,
 * without writing, so an overwriting import can ask before it removes a chat.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));
jest.mock('@/lib/terminal/pty-manager', () => ({ ptyManager: { disposeChatSessions: jest.fn() } }));

import { ChatsRepository } from '@/lib/database/repositories/chats.repository';

function repoWithCollection() {
  const repo = new ChatsRepository() as any;
  const insertOne = jest.fn(async () => undefined);
  repo.getCollection = jest.fn(async () => ({ insertOne }));
  return { repo, insertOne };
}

describe('ChatsRepository.assertCreatable (#968)', () => {
  it('accepts what create accepts, defaults included, and writes nothing', async () => {
    const { repo, insertOne } = repoWithCollection();
    const input = { title: 'The canal' };

    expect(() => repo.assertCreatable(input)).not.toThrow();
    expect(repo.getCollection).not.toHaveBeenCalled();

    await repo.create(input);
    expect(insertOne).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a field of the wrong type', { title: 'The canal', messageCount: 'a great many' }],
    ['a missing title', {}],
  ])('refuses %s, as create does, and writes nothing', async (_what, input) => {
    const { repo, insertOne } = repoWithCollection();

    expect(() => repo.assertCreatable(input)).toThrow();
    expect(repo.getCollection).not.toHaveBeenCalled();

    await expect(repo.create(input)).rejects.toThrow();
    expect(insertOne).not.toHaveBeenCalled();
  });

  it('judges the id it is given', () => {
    const { repo } = repoWithCollection();
    expect(() => repo.assertCreatable({ title: 'The canal' }, { id: 'not-a-uuid' })).toThrow();
  });
});
