/**
 * The job child's read-your-writes overlay for persistent state (#967): state
 * is written whole, so a second change to a chat's, project's or group's state
 * in one job has to start from the first one's buffered write.
 */

jest.mock('@/lib/database/repositories', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

import { getRepositories as mockedRealRepositories } from '@/lib/database/repositories';
import {
  runWithJobScope,
  flushPendingWrites,
  getChildRepositoriesProxy,
  __resetProxyCacheForTesting,
} from '@/lib/background-jobs/child/child-repositories-proxy';

type Row = { id: string; title?: string; state: Record<string, any>; equippedInventory?: Record<string, string[]> };
interface StateRepo {
  findById: (id: string) => Promise<Row | null>;
  update: (id: string, patch: Record<string, unknown>) => Promise<unknown>;
}

const repo = () => ({
  findById: jest.fn(async (id: string) => (id === 'gone' ? null : { id, title: 'Stored', state: { old: 1 }, equippedInventory: {} })),
  update: jest.fn(),
  setEquippedInventory: jest.fn(),
});

const stateRepo = (key: string) => (getChildRepositoriesProxy() as unknown as Record<string, StateRepo>)[key];

beforeEach(() => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  process.env.QUILLTAP_JOB_CHILD = '1';
  jest.mocked(mockedRealRepositories).mockReturnValue({ chats: repo(), projects: repo(), groups: repo() } as never);
});
afterAll(() => {
  delete process.env.QUILLTAP_JOB_CHILD;
});

describe.each(['chats', 'projects', 'groups'])('%s', (key) => {
  it('a later read sees the state this job wrote, on that row alone', async () => {
    await runWithJobScope('job-1', async () => {
      await stateRepo(key).update('row-1', { state: { old: 1, tolls: 2 } });
      expect(await stateRepo(key).findById('row-1')).toMatchObject({ title: 'Stored', state: { old: 1, tolls: 2 } });
      expect((await stateRepo(key).findById('row-2'))!.state).toEqual({ old: 1 });
      expect(await stateRepo(key).findById('gone')).toBeNull();
    });
  });
});

it('keeps rows of different repositories apart', async () => {
  await runWithJobScope('job-1', async () => {
    await stateRepo('chats').update('same-id', { state: { chat: true } });
    expect((await stateRepo('projects').findById('same-id'))!.state).toEqual({ old: 1 });
  });
});

it('a caller changing what it wrote or read alters neither the overlay nor the buffered write', async () => {
  await runWithJobScope('job-1', async () => {
    const written = { party: { gold: 9 } };
    await stateRepo('chats').update('row-1', { state: written });
    const read = (await stateRepo('chats').findById('row-1'))!;
    read.state.party.gold = 0;
    expect((await stateRepo('chats').findById('row-1'))!.state).toEqual({ party: { gold: 9 } });
    expect(flushPendingWrites()).toEqual([{ method: 'chats.update', args: ['row-1', { state: { party: { gold: 9 } } }] }]);
  });
});

it('an update that carries no state leaves the read alone', async () => {
  await runWithJobScope('job-1', async () => {
    await stateRepo('chats').update('row-1', { title: 'Renamed' });
    expect((await stateRepo('chats').findById('row-1'))!.state).toEqual({ old: 1 });
  });
});

it('answers together with the carried-inventory overlay', async () => {
  await runWithJobScope('job-1', async () => {
    const { chats } = getChildRepositoriesProxy();
    await chats.setEquippedInventory('row-1', 'char-1', ['lantern']);
    await stateRepo('chats').update('row-1', { state: { lit: true } });
    expect(await stateRepo('chats').findById('row-1')).toMatchObject({
      state: { lit: true },
      equippedInventory: { 'char-1': ['lantern'] },
    });
  });
});

it('nothing reaches the next job', async () => {
  await runWithJobScope('job-1', () => stateRepo('chats').update('row-1', { state: { tolls: 2 } }));
  await runWithJobScope('job-2', async () => {
    expect((await stateRepo('chats').findById('row-1'))!.state).toEqual({ old: 1 });
  });
});
