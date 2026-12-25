/**
 * #786: a character list in another window follows a create and a delete.
 *
 * Every way a character is made or removed ends in the repository's
 * `afterCreate` / `afterDelete` hooks, so that is where the collection-wide
 * `characters` hint is published. (A rename is a row hint from the route,
 * which the topic map carries to the lists; see `topic-map.test.ts`.)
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

const mockReconcileStoreNames = jest.fn();
jest.mock('@/lib/mount-index/reconcile-store-names', () => ({
  reconcileStoreNames: (...args: unknown[]) => mockReconcileStoreNames(...args),
}));

import { CharactersRepository } from '@/lib/database/repositories/characters.repository';
import { queryKeys } from '@/lib/query/keys';
import { queryKeysForTopic } from '@/lib/realtime/topic-map';

const ID = '11111111-1111-4111-8111-111111111111';

/** Whether the hint just published makes every character list stale. */
function lastHintReachesTheLists(): boolean {
  const [topic, id] = mockPublishRealtime.mock.calls.at(-1) as [string, string | undefined];
  const list = JSON.stringify(queryKeys.characters.list());
  return queryKeysForTopic(topic, id).some((key) => list.startsWith(JSON.stringify(key).slice(0, -1)));
}

describe('CharactersRepository realtime hints', () => {
  beforeEach(() => {
    mockPublishRealtime.mockReset();
    mockReconcileStoreNames.mockReset().mockResolvedValue(undefined);
  });

  it('publishes a collection-wide hint once a character is created', async () => {
    const repo = new CharactersRepository();

    await (repo as any).afterCreate({ id: ID, name: 'Tess' });

    expect(mockPublishRealtime).toHaveBeenCalledTimes(1);
    expect(mockPublishRealtime).toHaveBeenCalledWith('characters');
    expect(lastHintReachesTheLists()).toBe(true);
  });

  it('publishes a collection-wide hint when a character is deleted', async () => {
    const repo = new CharactersRepository();
    (repo as any)._delete = jest.fn().mockResolvedValue(true);

    await expect(repo.delete(ID)).resolves.toBe(true);

    expect(mockPublishRealtime).toHaveBeenCalledTimes(1);
    expect(mockPublishRealtime).toHaveBeenCalledWith('characters');
    expect(lastHintReachesTheLists()).toBe(true);
  });

  it('publishes nothing when there was no row to delete', async () => {
    const repo = new CharactersRepository();
    (repo as any)._delete = jest.fn().mockResolvedValue(false);

    await expect(repo.delete(ID)).resolves.toBe(false);

    expect(mockPublishRealtime).not.toHaveBeenCalled();
  });

  it('still publishes when the store-name reconcile fails', async () => {
    mockReconcileStoreNames.mockRejectedValue(new Error('disk full'));
    const repo = new CharactersRepository();

    await (repo as any).afterCreate({ id: ID, name: 'Tess' });

    expect(mockPublishRealtime).toHaveBeenCalledWith('characters');
  });
});
