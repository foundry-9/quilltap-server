/**
 * #866: a chat list and a project list in another window follow a create, a
 * delete and a rename.
 *
 * Every such write ends in `ChatsRepository` or `ProjectsRepository`, so that
 * is where the hints are published. A chat-list hint is its own topic
 * (`chatLists`): the `chats` row hint is published on every message, and the
 * bare `chats` topic would refetch every open Salon tab.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

const mockPublishRealtime = jest.fn();
jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: (...args: unknown[]) => mockPublishRealtime(...args),
}));

jest.mock('@/lib/terminal/pty-manager', () => ({
  ptyManager: { disposeChatSessions: jest.fn() },
}));

let mockRemoved: Record<string, number> | null;
jest.mock('@/lib/database/repositories/main-db', () => ({
  ...jest.requireActual('@/lib/database/repositories/main-db'),
  runAtomicallyOnMainDb: () => mockRemoved,
}));

import { ChatsRepository } from '@/lib/database/repositories/chats.repository';
import { ProjectsRepository } from '@/lib/database/repositories/projects.repository';
import { AbstractStoreBackedRepository } from '@/lib/database/repositories/store-backed.repository';
import { queryKeys } from '@/lib/query/keys';
import { queryKeysForTopic } from '@/lib/realtime/topic-map';

const CHAT = '11111111-1111-4111-8111-111111111111';
const PROJECT = '22222222-2222-4222-8222-222222222222';
const OTHER_PROJECT = '33333333-3333-4333-8333-333333333333';

/** Every key the hints published so far make stale. */
function staleKeys(): string[] {
  return mockPublishRealtime.mock.calls.flatMap(([topic, id]: [string, string | undefined]) =>
    queryKeysForTopic(topic, id).map((key) => JSON.stringify(key).slice(0, -1)),
  );
}

/** Whether a query key is under one of the published hints' prefixes. */
function reached(key: readonly unknown[]): boolean {
  const text = JSON.stringify(key);
  return staleKeys().some((prefix) => text.startsWith(prefix));
}

function chatsRepo(existing: Record<string, unknown> | null) {
  const repo = new ChatsRepository() as any;
  repo.findById = jest.fn().mockResolvedValue(existing);
  repo._create = jest.fn(async (data: Record<string, unknown>) => ({ id: CHAT, ...data }));
  repo._update = jest.fn(async (_id: string, data: Record<string, unknown>) => ({ ...existing, ...data }));
  repo.getCollection = jest.fn();
  mockRemoved = { messages: 1, annotations: 0, documents: 0, waitingJobs: 0 };
  return repo;
}

describe('ChatsRepository realtime hints (#866)', () => {
  beforeEach(() => mockPublishRealtime.mockReset());

  it('reaches the chat lists, and no open chat, when a chat is created', async () => {
    await chatsRepo(null).create({ title: 'A walk by the canal' });

    expect(mockPublishRealtime.mock.calls).toEqual([['chatLists']]);
    expect(reached(queryKeys.chats.list({ includeAutonomous: false }))).toBe(true);
    expect(reached(queryKeys.chats.detail(CHAT))).toBe(false);
    expect(reached(queryKeys.chats.state(CHAT))).toBe(false);
  });

  it('reaches the project’s own chat list and the project lists when the chat is in a project', async () => {
    await chatsRepo(null).create({ title: 'A walk by the canal', projectId: PROJECT });

    expect(reached(queryKeys.chats.list())).toBe(true);
    expect(reached(queryKeys.projects.chats(PROJECT))).toBe(true);
    expect(reached(queryKeys.projects.list())).toBe(true);
    expect(reached(queryKeys.projects.chats(OTHER_PROJECT))).toBe(false);
  });

  it('reaches the chat lists when a chat is renamed', async () => {
    await chatsRepo({ id: CHAT, title: 'New chat', projectId: null, updatedAt: 't0' }).update(CHAT, { title: 'The canal' });

    expect(mockPublishRealtime.mock.calls).toEqual([['chatLists']]);
    expect(reached(queryKeys.chats.list())).toBe(true);
  });

  it('reaches both projects when a chat moves from one to the other', async () => {
    await chatsRepo({ id: CHAT, title: 'The canal', projectId: PROJECT, updatedAt: 't0' }).update(CHAT, { projectId: OTHER_PROJECT });

    expect(reached(queryKeys.chats.list())).toBe(true);
    expect(reached(queryKeys.projects.chats(PROJECT))).toBe(true);
    expect(reached(queryKeys.projects.chats(OTHER_PROJECT))).toBe(true);
  });

  it('publishes nothing for an update that changes neither the title nor the project', async () => {
    const repo = chatsRepo({ id: CHAT, title: 'The canal', projectId: PROJECT, updatedAt: 't0' });

    await repo.update(CHAT, { messageCount: 12 });
    await repo.update(CHAT, { title: 'The canal', projectId: PROJECT });
    await repo.update(CHAT, { messageCount: 13, updatedAt: 't1' });

    expect(mockPublishRealtime).not.toHaveBeenCalled();
  });

  it('keeps the stored updatedAt unless one is given, as before', async () => {
    const repo = chatsRepo({ id: CHAT, title: 'New chat', projectId: null, updatedAt: 't0' });

    await repo.update(CHAT, { title: 'The canal' });
    expect(repo._update).toHaveBeenLastCalledWith(CHAT, { title: 'The canal', updatedAt: 't0' });

    await repo.update(CHAT, { title: 'The lock', updatedAt: 't1' });
    expect(repo._update).toHaveBeenLastCalledWith(CHAT, { title: 'The lock', updatedAt: 't1' });
  });

  it('reaches the chat lists when a chat is deleted', async () => {
    await expect(chatsRepo(null).delete(CHAT, { syncVaults: false })).resolves.toBe(true);

    expect(mockPublishRealtime.mock.calls).toEqual([['chatLists']]);
  });

  it('reaches the queue and the open documents when some of them went with the chat', async () => {
    const repo = chatsRepo(null);
    mockRemoved = { messages: 1, annotations: 0, documents: 2, waitingJobs: 1 };

    await repo.delete(CHAT, { syncVaults: false });

    expect(mockPublishRealtime.mock.calls).toEqual([['chatLists'], ['chatDocuments', CHAT], ['jobs']]);
  });

  it('publishes nothing when there was no chat to delete', async () => {
    const repo = chatsRepo(null);
    mockRemoved = null;

    await expect(repo.delete(CHAT, { syncVaults: false })).resolves.toBe(false);

    expect(mockPublishRealtime).not.toHaveBeenCalled();
  });
});

describe('ProjectsRepository realtime hints (#866)', () => {
  beforeEach(() => mockPublishRealtime.mockReset());

  it('publishes a collection-wide hint once a project is created', async () => {
    await (new ProjectsRepository() as any).afterCreate({ id: PROJECT, name: 'Lighthouse' });

    expect(mockPublishRealtime.mock.calls).toEqual([['projects']]);
    expect(reached(queryKeys.projects.list())).toBe(true);
  });

  it('publishes a collection-wide hint when a project is deleted, and none when there was no row', async () => {
    const repo = new ProjectsRepository() as any;
    repo._delete = jest.fn().mockResolvedValue(true);
    await expect(repo.delete(PROJECT)).resolves.toBe(true);
    expect(mockPublishRealtime.mock.calls).toEqual([['projects']]);

    mockPublishRealtime.mockReset();
    repo._delete.mockResolvedValue(false);
    await expect(repo.delete(PROJECT)).resolves.toBe(false);
    expect(mockPublishRealtime).not.toHaveBeenCalled();
  });

  it('publishes a row hint that reaches the lists when a project is updated, and none when it was not found', async () => {
    const update = jest
      .spyOn(AbstractStoreBackedRepository.prototype, 'update')
      .mockResolvedValueOnce({ id: PROJECT, name: 'Lighthouse Keepers' } as never)
      .mockResolvedValueOnce(null);
    try {
      const repo = new ProjectsRepository();

      await repo.update(PROJECT, { name: 'Lighthouse Keepers' });
      expect(mockPublishRealtime.mock.calls).toEqual([['projects', PROJECT]]);
      expect(reached(queryKeys.projects.list())).toBe(true);
      expect(reached(queryKeys.projects.detail(PROJECT))).toBe(true);
      expect(reached(queryKeys.projects.detail(OTHER_PROJECT))).toBe(false);

      mockPublishRealtime.mockReset();
      await repo.update(PROJECT, { name: 'Nobody' });
      expect(mockPublishRealtime).not.toHaveBeenCalled();
    } finally {
      update.mockRestore();
    }
  });
});
