/**
 * One character whose vault cannot be read costs a list that character's
 * entry at most, never the list. The group and project routes need only the
 * character's row, so they still name it.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/auth/session');
// The route middleware asks whether start-up is over.
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true,
    waitForReady: async () => true,
    areMigrationsComplete: () => true,
    isPepperResolved: () => true,
    getPhase: () => 'complete',
    getPepperState: () => 'resolved',
    getStructuralProblems: () => [],
    getStartupStop: () => null,
  },
}));
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { handleGet as listCharacters } from '@/server/routes/v1/characters/handlers/get';
import { GET as groupGet } from '@/server/routes/v1/groups/[id]/route';
import { GET as groupsGet } from '@/server/routes/v1/groups/route';
import { handleGetDefault, handlePutDefault } from '@/server/routes/v1/projects/[id]/actions/project-crud';
import { handleListCharacters } from '@/server/routes/v1/projects/[id]/actions/roster';
import { handleListChats } from '@/server/routes/v1/projects/[id]/actions/chats';

let instance: RealInstance;
const repos = () => getRepositories();
const ctx = () => ({ user: { id: SINGLE_USER_ID, name: 'Operator' }, repos: repos() }) as any;
const url = (path: string) => `http://localhost/api/v1/${path}`;

beforeAll(async () => { instance = await startRealInstance('broken-vault-lists'); }, 240_000);
afterAll(async () => { await instance?.stop(); });

describe.each(['invalid', 'missing'] as const)('with one %s properties.json', (how) => {
  let broken: { id: string; name: string };
  let sound: { id: string; name: string };

  beforeAll(async () => {
    const made = await repos().characters.create({ name: `Broken ${how}`, controlledBy: 'user' } as any);
    broken = made;
    sound = await repos().characters.create({ name: `Sound ${how}`, defaultPartnerId: made.id } as any);
    const vault = made.characterDocumentMountPointId!;
    if (how === 'invalid') {
      await writeDatabaseDocument(vault, 'properties.json', '{ "title": oops');
    } else {
      const links = await repos().docMountFileLinks.findByMountPointId(vault);
      await repos().docMountFileLinks.delete(links.find((l) => l.relativePath === 'properties.json')!.id);
    }
    // The premise: a read of that character itself does fail.
    await expect(repos().characters.findById(made.id)).rejects.toThrow();
  });

  it('the character list answers, and names the partner', async () => {
    const res = await listCharacters(new Request(url('characters')), ctx());
    expect(res.status).toBe(200);
    const entry = ((await res.json()) as any).characters.find((c: any) => c.id === sound.id);
    expect(entry.defaultPartnerName).toBe(broken.name);
  });

  it('the group routes answer with every member', async () => {
    const group = await repos().groups.create({ name: `Company ${how}`, state: {} } as any);
    await repos().groupCharacterMembers.addMember(group.id, broken.id);
    await repos().groupCharacterMembers.addMember(group.id, sound.id);

    const members = await groupGet(
      new Request(url(`groups/${group.id}?action=members`)),
      { params: Promise.resolve({ id: group.id }) } as any,
    );
    expect(members.status).toBe(200);
    expect(((await members.json()) as any).members.map((m: any) => m.name).sort()).toEqual([broken.name, sound.name]);

    const filtered = await groupsGet(new Request(url(`groups?characterIds=${broken.id}`)));
    expect(filtered.status).toBe(200);
    expect(((await filtered.json()) as any).groups.map((g: any) => g.id)).toEqual([group.id]);

    const scenarios = await groupsGet(new Request(url(`groups?action=scenarios&characterIds=${broken.id},${sound.id}`)));
    expect(scenarios.status).toBe(200);
  });

  it('the project page, its roster, its chats and a save answer with every character', async () => {
    const project = await repos().projects.create({
      name: `Voyage ${how}`, characterRoster: [broken.id, sound.id], state: {},
    } as any);
    const chat = await repos().chats.create({
      title: 'Kettle', projectId: project.id, contextSummary: null, tags: [],
      participants: [broken, sound].map((c, displayOrder) => ({
        id: crypto.randomUUID(), type: 'CHARACTER', characterId: c.id, controlledBy: 'user', displayOrder,
        isActive: true, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      })),
    } as any);
    const names = [broken.name, sound.name];

    const page = await handleGetDefault(project.id, ctx());
    expect(page.status).toBe(200);
    expect(((await page.json()) as any).project.characterRoster.map((c: any) => c.name)).toEqual(names);

    const roster = await handleListCharacters(project.id, ctx());
    expect(((await roster.json()) as any).characters?.map((c: any) => c.name)).toEqual(names);

    const chats = await handleListChats(new Request(url(`projects/${project.id}?action=list-chats`)), project.id, ctx());
    const listed = ((await chats.json()) as any).chats?.find((c: any) => c.id === chat.id);
    expect(listed?.participants.map((p: any) => p.name)).toEqual(names);

    const saved = await handlePutDefault(
      new Request(url(`projects/${project.id}`), { method: 'PUT', body: JSON.stringify({ name: `Homeward ${how}` }) }),
      project.id,
      ctx(),
    );
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as any).project).toMatchObject({ name: `Homeward ${how}` });
  });
});
