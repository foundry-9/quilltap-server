/**
 * State and the fact sheet are written whole, and a held roll can wait for
 * hours (#929): what someone else changed in the meantime has to survive the
 * run's own write. The core, the applier, the cascade and the hold are real,
 * over stores held in memory.
 */

jest.mock('@/lib/logger', () => {
  const mock: Record<string, jest.Mock> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});
jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/instance-settings', () => ({
  ...jest.requireActual('@/lib/instance-settings'),
  getInstanceSettings: jest.fn(async () => ({ customTools: true, customToolIntervention: true })),
}));
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }));
jest.mock('@/lib/mount-index/general-state', () => ({ readGeneralStateTier: jest.fn(), writeGeneralState: jest.fn() }));
jest.mock('@/lib/pascal/llm-consult', () => ({ buildCustomToolLlmInvoker: jest.fn() }));
jest.mock('@/lib/services/pascal/writer', () => ({
  buildPascalResultContent: jest.fn(() => ({ content: 'x', opaqueContent: 'x' })),
  postPascalResult: jest.fn(async () => ({ id: 'message-1' })),
}));

import { readGeneralStateTier, writeGeneralState } from '@/lib/mount-index/general-state';
import type { DiscoveredCustomTool } from '@/lib/pascal/custom-tools';
import { QtapCustomToolSchema } from '@/lib/pascal/custom-tool.types';
import { recomputeRun } from '@/lib/pascal/intervention/recompute';
import { listInterventions, resetInterventionRegistryForTests, settleIntervention } from '@/lib/pascal/intervention/registry';
import { buildCustomToolLlmInvoker } from '@/lib/pascal/llm-consult';
import { runCustomTool } from '@/lib/pascal/run-service';

const mockGetRepositories = jest.requireMock('@/lib/repositories/factory').getRepositories as jest.Mock;

type Sheet = Record<string, unknown>;
let stores: { chat: Sheet; project: Sheet; sheet: Sheet };
let chatFindById: jest.Mock;
let characterFindById: jest.Mock;
let projectFindById: jest.Mock;
let groupFindById: jest.Mock;
let groupUpdate: jest.Mock;
let memberships: Array<{ groupId: string }>;

const DEFINITION = {
  name: 'climb',
  description: 'Climb the wall.',
  intervention: { enabled: true },
  roll: { min: 0.2, max: 0.2 },
  outcomes: [{ when: true, message: 'Up you go.', state: 'success' }],
  effects: [
    { target: 'state.climbs', value: 1 },
    { target: 'state.height', value: 30 },
    { target: 'metadata.tired', value: true },
  ],
};

const run = (definition: object = DEFINITION) =>
  runCustomTool({
    userId: 'user-1',
    chatId: 'chat-1',
    chat: { id: 'chat-1', chatType: 'salon', projectId: 'project-1', state: structuredClone(stores.chat) } as never,
    entry: {
      definition: QtapCustomToolSchema.parse(definition),
      tier: 'project', mountPointId: 'store-1', mountName: 'Store', definitionPath: 'Tools/climb.tool.json',
    } as DiscoveredCustomTool,
    parameters: null,
    private: undefined,
    characterId: 'char-1',
    characterName: 'Ottoline',
    metadata: structuredClone(stores.sheet),
    whisperTargetIds: null,
    invokedBy: 'llm',
    mayHold: true,
    callerParticipantId: null,
  });

async function heldRun() {
  for (let i = 0; i < 50; i++) {
    const [pending] = listInterventions('chat-1');
    if (pending) return pending;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error('the run was never held');
}

/** Someone else's edits while the run waits. */
function editEverything() {
  stores.chat.weather = 'fog';
  stores.project.season = 'autumn';
  stores.sheet.gloves = 'worn';
}

function expectBothKept() {
  expect(stores).toEqual({
    chat: { climbs: 1, weather: 'fog' },
    project: { height: 30, season: 'autumn' },
    sheet: { faction: 'Guild', tired: true, gloves: 'worn' },
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  resetInterventionRegistryForTests();
  stores = { chat: { climbs: 0 }, project: { height: 10 }, sheet: { faction: 'Guild' } };
  chatFindById = jest.fn(async (id: string) => ({ id, chatType: 'salon', projectId: 'project-1', state: structuredClone(stores.chat) }));
  characterFindById = jest.fn(async (id: string) => ({ id, name: 'Ottoline', metadata: structuredClone(stores.sheet) }));
  projectFindById = jest.fn(async (id: string) => ({ id, state: structuredClone(stores.project) }));
  groupFindById = jest.fn(async (id: string) => ({ id, name: 'The Guild', state: { height: 10 } }));
  groupUpdate = jest.fn();
  memberships = [];
  jest.mocked(readGeneralStateTier).mockResolvedValue({ state: {}, readable: true });
  mockGetRepositories.mockReturnValue({
    chats: { findById: chatFindById, update: async (_id: string, patch: { state: Sheet }) => { stores.chat = patch.state; } },
    projects: {
      findById: projectFindById,
      update: async (_id: string, patch: { state: Sheet }) => { stores.project = patch.state; },
    },
    characters: {
      findById: characterFindById,
      findByIdRaw: async (id: string) => ({ id }),
      update: async (_id: string, patch: { metadata: Sheet }) => { stores.sheet = patch.metadata; },
    },
    groups: { findById: groupFindById, update: groupUpdate },
    groupCharacterMembers: { findByCharacterId: async () => memberships },
  });
});
afterEach(() => {
  delete process.env.QUILLTAP_JOB_CHILD;
});

it('keeps what was edited while the roll was held, dealt as rolled', async () => {
  const running = run();
  const pending = await heldRun();
  editEverything();
  settleIntervention(pending.id, { kind: 'as-rolled' });
  expect((await running).ok).toBe(true);
  expectBothKept();
});

it('keeps it when the operator changes the roll too', async () => {
  const running = run();
  const pending = await heldRun();
  editEverything();
  const overrides = { message: 'Up, and swiftly.' };
  const { definition, snapshot, draw } = pending;
  const changed = await recomputeRun({ definition, snapshot, draw, overrides });
  settleIntervention(pending.id, { kind: 'deal', overrides, run: changed, reasks: 0 });
  expect((await running).ok).toBe(true);
  expectBothKept();
});

it('keeps what was edited while the oracle was being asked, with no hold', async () => {
  jest.mocked(buildCustomToolLlmInvoker).mockReturnValue((async () => {
    editEverything();
    return { ok: true, output: 'Climb.' };
  }) as never);
  const outcome = await run({
    ...DEFINITION,
    intervention: { enabled: false },
    llm: { prompt: 'Which way up?', errorMessage: 'Silence.' },
    outcomes: [{ when: true, message: '{{llm}}', state: 'success' }],
  });
  expect(outcome.ok).toBe(true);
  expectBothKept();
});

it('the run is still worked out from what it started with, and its own key wins', async () => {
  const running = run({ ...DEFINITION, effects: [{ target: 'state.climbs', value: '{{state.climbs}} + 1' }] });
  const pending = await heldRun();
  stores.chat.climbs = 40;
  settleIntervention(pending.id, { kind: 'as-rolled' });
  const outcome = await running;
  expect(stores.chat.climbs).toBe(1);
  // The record tells what the store really held.
  expect(outcome.ok === true && outcome.appliedEffects[0]).toMatchObject({ previous: 40, next: 1 });
});

it('applies over the first reading when a store cannot be read again', async () => {
  chatFindById.mockRejectedValue(new Error('store gone'));
  characterFindById.mockResolvedValue(null);
  const outcome = await run({ ...DEFINITION, intervention: { enabled: false } });
  expect(outcome.ok === true && outcome.appliedEffects).toHaveLength(3);
  expect(stores).toEqual({ chat: { climbs: 1 }, project: { height: 30 }, sheet: { faction: 'Guild', tired: true } });
});

it('reads again only what the effects write to', async () => {
  await run({ ...DEFINITION, intervention: { enabled: false }, effects: [{ target: 'state.climbs', value: 1 }] });
  expect(chatFindById).toHaveBeenCalledTimes(1);
  expect(characterFindById).not.toHaveBeenCalled();
});

it('never reads again in the job child', async () => {
  process.env.QUILLTAP_JOB_CHILD = '1';
  expect((await run()).ok).toBe(true);
  expect(chatFindById).not.toHaveBeenCalled();
  expect(characterFindById).not.toHaveBeenCalled();
});

describe('a tier that cannot be read (#1046)', () => {
  const lost = new Error('store gone');

  /** Makes `state.height` live in one tier, and that tier's `nth` reading fail. */
  const failReading: Record<string, (nth: 1 | 2) => void> = {
    project: (nth) => {
      if (nth === 2) projectFindById.mockResolvedValueOnce({ id: 'project-1', state: { height: 10 } });
      projectFindById.mockRejectedValueOnce(lost);
    },
    group: (nth) => {
      stores.project = { season: 'spring' };
      memberships = [{ groupId: 'group-1' }];
      if (nth === 2) groupFindById.mockResolvedValueOnce({ id: 'group-1', name: 'The Guild', state: { height: 10 } });
      groupFindById.mockRejectedValueOnce(lost);
    },
    general: (nth) => {
      stores.project = { season: 'spring' };
      const good = { state: { height: 10 }, readable: true };
      const bad = { state: {}, readable: false };
      jest.mocked(readGeneralStateTier)
        .mockResolvedValue(good)
        .mockResolvedValueOnce(nth === 1 ? bad : good)
        .mockResolvedValueOnce(nth === 1 ? good : bad);
    },
  };

  it.each([
    ['project', 1], ['project', 2], ['group', 1], ['group', 2], ['general', 1], ['general', 2],
  ] as const)('%s, reading %i: its key is written nowhere, and the chat\'s own key still is', async (tier, nth) => {
    failReading[tier](nth);
    const project = structuredClone(stores.project);
    const outcome = await run({ ...DEFINITION, intervention: { enabled: false } });
    expect(outcome.ok === true && outcome.appliedEffects.map((effect) => effect.target)).toEqual(['state.climbs', 'metadata.tired']);
    expect(stores.chat).toEqual({ climbs: 1 });
    expect(stores.project).toEqual(project);
    expect(groupUpdate).not.toHaveBeenCalled();
    expect(writeGeneralState).not.toHaveBeenCalled();
  });
});
