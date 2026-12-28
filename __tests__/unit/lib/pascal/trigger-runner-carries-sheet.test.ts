/**
 * Two trigger phrases in one message: the fact sheet is written whole, so each
 * tool has to start from the sheet the one before it left. The runner, the run
 * service, the execution core and the effect applier are real.
 */

jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/state/state-cascade', () => ({
  resolveStateCascade: jest.fn(async () => ({
    merged: {}, chatState: {}, projectState: {}, groupState: {}, generalState: {},
    groupTier: { status: 'none', candidates: [] }, unreadableTiers: [],
  })),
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

import { runTriggeredCustomTools } from '@/lib/pascal/trigger-runner';
import { resolveCustomToolRoster } from '@/lib/pascal/custom-tools';
import { QtapCustomToolSchema } from '@/lib/pascal/custom-tool.types';

const NOW = Date.parse('2026-06-01T12:00:00.000Z');
const reload = {
  name: 'Reload', timeIncrement: 'minute', startTime: '2026-06-01T11:00:00.000Z', endTime: '2026-06-01T13:00:00.000Z',
};

const tool = (name: string, phrase: string, target: string, value: unknown) => ({
  definition: QtapCustomToolSchema.parse({
    name, description: 'x', triggers: [phrase], roll: { min: 0.5, max: 0.5 },
    outcomes: [{ when: true, message: 'ok', state: 'success' }], effects: [{ target, value }],
  }),
  tier: 'project', mountPointId: 'store-1', mountName: 'Store', definitionPath: name,
});

/** Fires two tools at one sheet. `findById` always answers the first sheet, as a read in the job child does. */
async function fireBoth(first: ReturnType<typeof tool>, second: ReturnType<typeof tool>, sheet: Record<string, unknown>) {
  const update = jest.fn<Promise<void>, [string, { metadata: Record<string, any> }]>(async () => undefined);
  jest.requireMock('@/lib/repositories/factory').getRepositories.mockReturnValue({
    characters: {
      findById: async () => ({ id: 'char-1', name: 'Ada', metadata: sheet, characterDocumentMountPointId: 'vault-1' }),
      // No vault, so the applier's check of `metadata.json` finds no file.
      findByIdRaw: async () => ({ id: 'char-1' }),
      update,
    },
    chats: { findById: async () => ({ id: 'chat-1' }), update: jest.fn() },
  });
  (resolveCustomToolRoster as jest.Mock).mockResolvedValue({
    tools: new Map([first, second].map((t) => [t.definition.name, t])), errors: [], droppedForCap: [],
  });
  const posted = await runTriggeredCustomTools({
    userId: 'user-1', chatId: 'chat-1', content: 'She pays the toll and looses an arrow.',
    speaker: { participantId: 'seat-1', characterId: 'char-1' }, projectId: null,
    chatSettings: { customTools: true, customToolTriggers: true } as any,
  });
  expect(posted).toHaveLength(2);
  return update.mock.calls.map(([, patch]) => patch.metadata);
}

// The job child, where a write is still buffered when the next tool reads.
beforeEach(() => {
  process.env.QUILLTAP_JOB_CHILD = '1';
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
});
afterEach(() => {
  delete process.env.QUILLTAP_JOB_CHILD;
  jest.restoreAllMocks();
});

it('keeps the first tool\'s fact-sheet change when the second writes', async () => {
  const written = await fireBoth(
    tool('a', 'pays the toll', 'metadata.gold', 9),
    tool('b', 'looses an arrow', 'metadata.arrows', 4),
    { gold: 10, arrows: 5 },
  );
  expect(written).toEqual([{ gold: 9, arrows: 5 }, { gold: 9, arrows: 4 }]);
});

it('keeps the first tool\'s progression change when the second writes the sheet', async () => {
  const written = await fireBoth(
    tool('a', 'pays the toll', 'progress.reload.endTime', "'2026-06-01T15:00:00.000Z'"),
    tool('b', 'looses an arrow', 'metadata.arrows', 4),
    { arrows: 5, progressions: { reload } },
  );
  const last = written.at(-1)!;
  expect(last.arrows).toBe(4);
  expect(Date.parse(last.progressions.reload.endTime)).toBe(Date.parse('2026-06-01T15:00:00.000Z'));
});
