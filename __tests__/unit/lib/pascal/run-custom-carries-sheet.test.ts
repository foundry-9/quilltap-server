/**
 * Two custom tools in one autonomous turn, the first a `run_custom` call
 * (#1045): the fact sheet is written whole and the job child only buffers the
 * write, so the second run has to start from the sheet the first one left. The
 * handler, the runner, the run service, the core, the applier and the child's
 * repository proxy are real.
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
import { executeRunCustomTool } from '@/lib/tools/handlers/run-custom-handler';

const PICK_LOCK = { name: 'pick_lock', effects: [{ target: 'metadata.lockpicks', value: 2 }] };
const RELIGHT = {
  name: 'relight',
  triggers: ['relights the lantern'],
  effects: [{ target: 'progress.lantern.startTime', value: "'2026-06-01T12:00:00.000Z'" }],
};

const STORED = {
  lockpicks: 3,
  progressions: {
    lantern: {
      name: 'Lantern', timeIncrement: 'minute',
      startTime: '2026-06-01T11:00:00.000Z', endTime: '2026-06-01T13:00:00.000Z',
    },
  },
};

function deal(...definitions: object[]) {
  const tools = definitions.map((definition) => ({
    definition: QtapCustomToolSchema.parse({
      description: 'x', roll: { min: 0.5, max: 0.5 },
      outcomes: [{ when: true, message: 'ok', state: 'success' }], ...definition,
    }),
    tier: 'project', mountPointId: 'store-1', mountName: 'Store', definitionPath: 'x',
  }));
  jest.mocked(resolveCustomToolRoster).mockResolvedValue({
    tools: new Map(tools.map((t) => [t.definition.name, t])), errors: [], droppedForCap: [],
  } as never);
}

const runCustom = (tool: string) =>
  executeRunCustomTool({ tool }, { userId: 'user-1', chatId: 'chat-1', characterId: 'char-1', callerParticipantId: 'seat-1' });

/** The fact sheets the job's buffered writes carry, in order. */
const sheetsWritten = () =>
  flushPendingWrites()
    .filter((write) => write.method === 'characters.update')
    .map((write) => (write.args[1] as { metadata: typeof STORED }).metadata);

function expectBothChanges(last: typeof STORED | undefined) {
  expect(last?.lockpicks).toBe(2);
  expect(Date.parse(last!.progressions.lantern.startTime)).toBe(Date.parse('2026-06-01T12:00:00.000Z'));
}

/** The sheet as the vault holds it. */
let stored: Record<string, unknown>;

beforeEach(() => {
  stored = STORED;
  process.env.QUILLTAP_JOB_CHILD = '1';
  __resetProxyCacheForTesting();
  jest.requireMock('@/lib/repositories/factory').getRepositories.mockImplementation(() => getChildRepositoriesProxy());
  jest.mocked(realRepositories).mockReturnValue({
    characters: {
      findById: async (id: string) => ({
        id, name: 'Ottoline', metadata: structuredClone(stored), characterDocumentMountPointId: 'vault-1',
      }),
      findByIdRaw: async (id: string) => ({ id, name: 'Ottoline', characterDocumentMountPointId: 'vault-1' }),
      update: jest.fn(),
      assertUpdatable: async () => undefined,
    },
    chats: { findById: async (id: string) => ({ id, state: {} }), update: jest.fn() },
    docMountDocuments: {
      findByMountPointAndPath: async () => ({ content: JSON.stringify(stored), lastModified: '2026-06-01T10:00:00.000Z' }),
    },
    groupCharacterMembers: { findByCharacterId: async () => [] },
  } as never);
});
afterEach(() => {
  delete process.env.QUILLTAP_JOB_CHILD;
});

it('two run_custom calls: the second write holds both changes', async () => {
  deal(PICK_LOCK, RELIGHT);
  await runWithJobScope('job-1', async () => {
    expect((await runCustom('pick_lock')).success).toBe(true);
    expect((await runCustom('relight')).success).toBe(true);
    const sheets = sheetsWritten();
    expect(sheets).toHaveLength(2);
    expectBothChanges(sheets.at(-1));
  });
});

it('the second call is dealt, and worked out, from the sheet the first one left', async () => {
  deal(PICK_LOCK, { name: 'spend', effects: [{ target: 'metadata.lockpicks', value: '{{metadata.lockpicks}} - 1' }] });
  await runWithJobScope('job-1', async () => {
    await runCustom('pick_lock');
    await runCustom('spend');
    expect(jest.mocked(resolveCustomToolRoster).mock.calls.at(-1)![0].metadata).toMatchObject({ lockpicks: 2 });
    expect(sheetsWritten().map((sheet) => sheet.lockpicks)).toEqual([2, 1]);
  });
});

it('a sheet the first call left empty is still the base of the second', async () => {
  stored = { progressions: STORED.progressions };
  deal({ name: 'snuff', effects: [{ target: 'progress.lantern.remove', value: true }] }, PICK_LOCK);
  await runWithJobScope('job-1', async () => {
    await runCustom('snuff');
    await runCustom('pick_lock');
    expect(sheetsWritten()).toEqual([{}, { lockpicks: 2 }]);
  });
});

it('a run_custom call, then a tool fired by a trigger phrase in the same reply', async () => {
  deal(PICK_LOCK, RELIGHT);
  await runWithJobScope('job-1', async () => {
    await runCustom('pick_lock');
    const posted = await runTriggeredCustomTools({
      userId: 'user-1', chatId: 'chat-1', content: 'She relights the lantern.',
      speaker: { participantId: 'seat-1', characterId: 'char-1' }, projectId: null,
      chatSettings: { customTools: true, customToolTriggers: true } as never,
    });
    expect(posted).toHaveLength(1);
    expectBothChanges(sheetsWritten().at(-1));
  });
});
