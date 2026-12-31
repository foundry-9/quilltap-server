/**
 * The job child's read-your-writes overlay for persistent state (#967): state
 * is written whole, so a second change to a chat's, project's or group's state
 * in one job has to start from the first one's buffered write. A character's
 * fact sheet (`metadata`) is written whole too, and answered the same way (#1045).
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

const chatRepo = () => ({
  findById: jest.fn(async (id: string) => (id === 'gone' ? null : { id, title: 'Stored', state: { old: 1 }, equippedInventory: {} })),
  update: jest.fn(),
});

const repo = () => ({ ...chatRepo(), assertUpdatable: async () => undefined });

const characterRepo = () => ({
  findById: jest.fn(async (id: string) => (id === 'gone' ? null : { id, name: 'Ottoline', metadata: { lockpicks: 3 } })),
  update: jest.fn(),
  assertUpdatable: async () => undefined,
});

const stateRepo = (key: string) => (getChildRepositoriesProxy() as unknown as Record<string, StateRepo>)[key];

beforeEach(() => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  process.env.QUILLTAP_JOB_CHILD = '1';
  jest.mocked(mockedRealRepositories).mockReturnValue({ chats: { ...chatRepo(), setEquippedInventory: jest.fn() }, projects: repo(), groups: repo(), characters: characterRepo() } as never);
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

describe('characters: the fact sheet (#1045)', () => {
  interface SheetRepo {
    findById: (id: string) => Promise<{ name: string; metadata: Record<string, any> } | null>;
    update: (id: string, patch: Record<string, unknown>) => Promise<unknown>;
  }
  const characters = () => (getChildRepositoriesProxy() as unknown as { characters: SheetRepo }).characters;

  it('a later read sees the sheet this job wrote, on that character alone', async () => {
    await runWithJobScope('job-1', async () => {
      await characters().update('char-1', { metadata: { lockpicks: 2 } });
      expect(await characters().findById('char-1')).toEqual({ id: 'char-1', name: 'Ottoline', metadata: { lockpicks: 2 } });
      expect((await characters().findById('char-2'))!.metadata).toEqual({ lockpicks: 3 });
      expect(await characters().findById('gone')).toBeNull();
    });
  });

  it('keeps the overlay and the buffered write apart from what callers hold', async () => {
    await runWithJobScope('job-1', async () => {
      const written = { progressions: { lantern: { name: 'Lantern' } } };
      await characters().update('char-1', { metadata: written });
      (await characters().findById('char-1'))!.metadata.progressions.lantern.name = 'Snuffed';
      expect((await characters().findById('char-1'))!.metadata).toEqual({ progressions: { lantern: { name: 'Lantern' } } });
      expect(flushPendingWrites()).toEqual([
        { method: 'characters.update', args: ['char-1', { metadata: { progressions: { lantern: { name: 'Lantern' } } } }] },
      ]);
    });
  });

  it('an update that carries no sheet leaves the read alone, and nothing reaches the next job', async () => {
    await runWithJobScope('job-1', async () => {
      await characters().update('char-1', { state: { lockpicks: 0 }, name: 'Renamed' });
      expect((await characters().findById('char-1'))!.metadata).toEqual({ lockpicks: 3 });
      await characters().update('char-1', { metadata: { lockpicks: 1 } });
    });
    await runWithJobScope('job-2', async () => {
      expect((await characters().findById('char-1'))!.metadata).toEqual({ lockpicks: 3 });
    });
  });
});
