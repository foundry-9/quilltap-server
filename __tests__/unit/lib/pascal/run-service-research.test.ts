/**
 * `runCustomTool` and the researched consult / the `file` effect: what the
 * run hands the invoker, what the applier is told about the run, and what the
 * roll record keeps.
 *
 * The execution core stays real; the invoker builder, the applier and the
 * writers are mocked so what crosses each seam can be read.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

jest.mock('@/lib/repositories/factory');

jest.mock('@/lib/state/state-cascade', () => ({
  resolveStateCascade: jest.fn(),
}));

jest.mock('@/lib/pascal/side-effects', () => ({
  applyCustomToolEffects: jest.fn(),
}));

jest.mock('@/lib/pascal/llm-consult', () => ({
  buildCustomToolLlmInvoker: jest.fn(),
}));

jest.mock('@/lib/services/pascal/writer', () => ({
  buildPascalResultContent: jest.fn(({ toolTitle, message }: any) => ({
    content: `${toolTitle} — ${message}`,
    opaqueContent: `${toolTitle} — ${message}`,
  })),
  postPascalResult: jest.fn(),
}));

import { consultContextOf, runCustomTool, type RunCustomToolParams } from '@/lib/pascal/run-service';
import { QtapCustomToolSchema } from '@/lib/pascal/custom-tool.types';
import type { DiscoveredCustomTool } from '@/lib/pascal/custom-tools';
import { resolveStateCascade } from '@/lib/state/state-cascade';
import { applyCustomToolEffects } from '@/lib/pascal/side-effects';
import { buildCustomToolLlmInvoker } from '@/lib/pascal/llm-consult';
import { postPascalResult } from '@/lib/services/pascal/writer';

const cascadeMock = resolveStateCascade as jest.Mock;
const applyMock = applyCustomToolEffects as jest.Mock;
const invokerMock = buildCustomToolLlmInvoker as jest.Mock;
const postMock = postPascalResult as jest.Mock;

const CHAT_ID = 'chat-1';
const SEAT = '22222222-2222-4222-8222-222222222222';

/** The spec's own tool: the dice decide how good the answer is; the worst band calls no model. */
function archive(roll: number, research: 'chat' | 'instance' | undefined = 'instance') {
  return QtapCustomToolSchema.parse({
    name: 'archive_query',
    title: 'The Meridian Archive',
    description: 'Put a question to the Meridian Archive terminal.',
    parameters: { query: { type: 'string', default: '' } },
    roll: { min: roll, max: roll },
    outcomes: [
      { when: { gt: 7 }, message: '{{llm}}', state: 'success' },
      { when: { gt: 2 }, message: '{{llm}}', state: 'partial' },
      { when: true, message: 'ACCESS DENIED.', state: 'failure' },
    ],
    llm: {
      ...(research ? { research } : {}),
      prompt: 'You are the Archive. {{character}} typed: {{params.query}}',
      errorMessage: 'The terminal shows only static.',
    },
    effects: [
      {
        when: { outcome: { eq: 'success' }, llm: { ok: true } },
        file: { store: 'project', folder: 'Archive Answers', title: '{{params.query}}', content: '{{llm}}' },
      },
    ],
  });
}

function entryOf(definition: ReturnType<typeof archive>): DiscoveredCustomTool {
  return {
    definition,
    tier: 'project',
    mountPointId: 'mp-1',
    mountName: 'Project Store',
    definitionPath: 'Tools/archive-query.tool.json',
  } as DiscoveredCustomTool;
}

function params(overrides: Partial<RunCustomToolParams> = {}): RunCustomToolParams {
  return {
    userId: 'user-1',
    chatId: CHAT_ID,
    chat: { id: CHAT_ID, title: 'Night Shift', projectId: 'proj-1' } as never,
    entry: entryOf(archive(9)),
    parameters: { query: 'Who signed the charter?' },
    private: undefined,
    characterId: 'char-riya',
    characterName: 'Riya',
    metadata: {},
    whisperTargetIds: null,
    invokedBy: 'llm',
    mayHold: false,
    callerParticipantId: SEAT,
    ...overrides,
  };
}

let invoke: jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  cascadeMock.mockResolvedValue({ merged: {}, chatState: {}, projectState: {}, groupState: {}, generalState: {}, unreadableTiers: [] });
  applyMock.mockResolvedValue([]);
  postMock.mockResolvedValue({ id: 'pascal-msg' });
  invoke = jest.fn(async () => ({
    ok: true as const,
    output: 'Three signatures, one of them forged.',
    provider: 'anthropic',
    model: 'big-model',
    research: { reach: 'instance' as const, toolsExecuted: 5 },
  }));
  invokerMock.mockReturnValue(invoke);
});

describe('what the run hands the invoker', () => {
  it('builds the invoker with the seat, the character, the entrance and the tool', async () => {
    await runCustomTool(params());
    expect(invokerMock).toHaveBeenCalledWith({
      userId: 'user-1',
      chatId: CHAT_ID,
      characterId: 'char-riya',
      callerParticipantId: SEAT,
      invokedBy: 'llm',
      tool: { name: 'archive_query', title: 'The Meridian Archive' },
    });
  });

  it('passes the reach and the cap when it poses the consult', async () => {
    await runCustomTool(params());
    expect(invoke).toHaveBeenCalledTimes(1);
    const [prompt, options] = invoke.mock.calls[0];
    expect(prompt).toBe('You are the Archive. Riya typed: Who signed the charter?');
    expect(options).toEqual({ maxOutputChars: 8000, research: 'instance' });
  });

  it('carries a run nobody made as a null character and seat', () => {
    expect(
      consultContextOf(params({ characterId: null, callerParticipantId: null, invokedBy: 'trigger' }))
    ).toMatchObject({ characterId: null, callerParticipantId: null, invokedBy: 'trigger' });
  });
});

describe('the roll record', () => {
  it('records the research reach and tool count on a researched answer', async () => {
    await runCustomTool(params());
    const meta = postMock.mock.calls[0][0].pascalMeta;
    expect(meta.llm).toEqual({
      ok: true,
      output: 'Three signatures, one of them forged.',
      prompt: 'You are the Archive. Riya typed: Who signed the charter?',
      provider: 'anthropic',
      model: 'big-model',
      research: { reach: 'instance', toolsExecuted: 5 },
    });
  });

  it('carries no llm at all when the run posed no consult', async () => {
    // A roll of 1: ACCESS DENIED quotes nothing, and the filing wants a success.
    await runCustomTool(params({ entry: entryOf(archive(1)) }));
    expect(invoke).not.toHaveBeenCalled();
    const meta = postMock.mock.calls[0][0].pascalMeta;
    expect(meta).not.toHaveProperty('llm');
    expect(meta.state).toBe('failure');
    expect(postMock.mock.calls[0][0].content).toContain('ACCESS DENIED.');
  });

  it('keeps the author\'s errorMessage and the technical reason when the research fails', async () => {
    invoke.mockResolvedValue({ ok: false, reason: 'the research ran past its 300s limit' });
    const outcome = await runCustomTool(params());
    expect(outcome.ok).toBe(true);
    const meta = postMock.mock.calls[0][0].pascalMeta;
    expect(meta.llm).toEqual({
      ok: false,
      output: 'The terminal shows only static.',
      prompt: 'You are the Archive. Riya typed: Who signed the charter?',
      reason: 'the research ran past its 300s limit',
    });
    // The fiction hears the author, never the reason.
    expect(postMock.mock.calls[0][0].content).toContain('The terminal shows only static.');
    expect(postMock.mock.calls[0][0].content).not.toContain('300s');
  });

  it('records a filing the applier reports', async () => {
    applyMock.mockResolvedValue([
      { target: 'file.project', next: 'qtap://The Estate/Archive Answers/2026-11-30 Who signed the charter 3fa9.md' },
    ]);
    await runCustomTool(params());
    expect(postMock.mock.calls[0][0].pascalMeta.effects).toEqual([
      { target: 'file.project', next: 'qtap://The Estate/Archive Answers/2026-11-30 Who signed the charter 3fa9.md' },
    ]);
  });
});

describe('what the applier is told about the run', () => {
  it('hands the filing its context: the title the post wears, the project, the chat, the character', async () => {
    await runCustomTool(params());
    const applied = applyMock.mock.calls[0][0];
    expect(applied.filing).toEqual({
      toolTitle: 'The Meridian Archive',
      projectId: 'proj-1',
      chatTitle: 'Night Shift',
      characterName: 'Riya',
    });
    expect(applied.effects).toEqual([
      {
        index: 0,
        file: {
          store: 'project',
          folder: 'Archive Answers',
          title: 'Who signed the charter?',
          content: 'Three signatures, one of them forged.',
        },
      },
    ]);
  });

  it('files nothing from a failed consult: the condition asked for an answer', async () => {
    invoke.mockResolvedValue({ ok: false, reason: 'gone' });
    await runCustomTool(params());
    expect(applyMock.mock.calls[0][0].effects).toEqual([{ index: 0, skipped: 'condition did not hold' }]);
  });

  it('tells a chat with no project so, and a run nobody made that it has no character', async () => {
    await runCustomTool(
      params({ chat: { id: CHAT_ID, title: 'Loose Ends' } as never, characterId: null, characterName: null })
    );
    expect(applyMock.mock.calls[0][0].filing).toMatchObject({ projectId: null, characterName: null });
  });
});
