/**
 * Two trigger phrases in one reply in an autonomous room (#967): state is
 * written whole and the job child only buffers the write, so the second tool
 * has to see what the first one left. The runner, the run service, the core,
 * the applier, the state cascade and the child's repository proxy are real.
 */

jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/database/repositories', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/mount-index/general-state', () => ({
  readGeneralStateTier: jest.fn(async () => ({ state: {}, readable: true })),
  writeGeneralState: jest.fn(),
}));
jest.mock('@/lib/pascal/custom-tools', () => ({
  ...jest.requireActual('@/lib/pascal/custom-tools'),
  resolveCustomToolRoster: jest.fn(),
}));
jest.mock('@/lib/services/pascal/writer', () => ({
  buildPascalResultContent: jest.fn(() => ({ content: 'x', opaqueContent: 'x' })),
  postPascalResult: jest.fn(async () => ({ id: 'message-1' })),
}));
jest.mock('@/lib/services/prospero-notifications/writer', () => ({ postProsperoCustomToolError: jest.fn() }));

import {
  __resetProxyCacheForTesting,
  flushPendingWrites,
  getChildRepositoriesProxy,
  runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { getRepositories as realRepositories } from '@/lib/database/repositories';
import { resolveCustomToolRoster } from '@/lib/pascal/custom-tools';
import { QtapCustomToolSchema } from '@/lib/pascal/custom-tool.types';
import { runTriggeredCustomTools } from '@/lib/pascal/trigger-runner';

const tool = (name: string, phrase: string, target: string, value: unknown) => ({
  definition: QtapCustomToolSchema.parse({
    name, description: 'x', triggers: [phrase], roll: { min: 0.5, max: 0.5 },
    outcomes: [{ when: true, message: 'ok', state: 'success' }], effects: [{ target, value }],
  }),
  tier: 'project', mountPointId: 'store-1', mountName: 'Store', definitionPath: name,
});

/** Fires a tool per target in one buffered job; returns the state each `update` on `repoKey` carries. */
async function fireBoth(
  repoKey: 'chats' | 'projects' | 'groups',
  stored: { chat?: object; project?: object; group?: object },
  targets: [string, string],
) {
  jest.mocked(realRepositories).mockReturnValue({
    characters: {
      findById: async () => ({ id: 'char-1', name: 'Ottoline', metadata: {}, characterDocumentMountPointId: 'vault-1' }),
    },
    chats: { findById: async (id: string) => ({ id, projectId: 'project-1', state: structuredClone(stored.chat ?? {}) }), update: jest.fn() },
    projects: { findById: async (id: string) => ({ id, state: structuredClone(stored.project ?? {}) }), update: jest.fn(), assertUpdatable: async () => undefined },
    groups: { findById: async (id: string) => ({ id, name: 'The Guild', state: structuredClone(stored.group ?? {}) }), update: jest.fn(), assertUpdatable: async () => undefined },
    groupCharacterMembers: { findByCharacterId: async () => [{ groupId: 'group-1' }] },
  } as never);
  const pair = [tool('a', 'pays the toll', targets[0], 9), tool('b', 'looses an arrow', targets[1], 4)];
  jest.mocked(resolveCustomToolRoster).mockResolvedValue({
    tools: new Map(pair.map((t) => [t.definition.name, t])), errors: [], droppedForCap: [],
  } as never);

  return runWithJobScope('job-1', async () => {
    const posted = await runTriggeredCustomTools({
      userId: 'user-1', chatId: 'chat-1', content: 'She pays the toll and looses an arrow.',
      speaker: { participantId: 'seat-1', characterId: 'char-1' }, projectId: 'project-1',
      chatSettings: { customTools: true, customToolTriggers: true } as never,
    });
    expect(posted).toHaveLength(2);
    return flushPendingWrites()
      .filter((write) => write.method === `${repoKey}.update`)
      .map((write) => (write.args[1] as { state: unknown }).state);
  });
}

beforeEach(() => {
  process.env.QUILLTAP_JOB_CHILD = '1';
  __resetProxyCacheForTesting();
  jest.requireMock('@/lib/repositories/factory').getRepositories.mockImplementation(() => getChildRepositoriesProxy());
});
afterEach(() => {
  delete process.env.QUILLTAP_JOB_CHILD;
});

it.each([
  ['chat', 'chats'],
  ['project', 'projects'],
  ['group', 'groups'],
] as const)('keeps the first tool\'s change to %s state when the second writes', async (tier, repoKey) => {
  const written = await fireBoth(repoKey, { [tier]: { gold: 10, arrows: 5, mood: 'dour' } }, ['state.gold', 'state.arrows']);
  expect(written).toEqual([
    { gold: 9, arrows: 5, mood: 'dour' },
    { gold: 9, arrows: 4, mood: 'dour' },
  ]);
});

it('keeps both changes under one top-level key', async () => {
  const written = await fireBoth('chats', { chat: { party: { gold: 10, arrows: 5 } } }, ['state.party.gold', 'state.party.arrows']);
  expect(written).toEqual([{ party: { gold: 9, arrows: 5 } }, { party: { gold: 9, arrows: 4 } }]);
});
