/**
 * Operator intervention — the four route actions, through the real route module.
 *
 * The registry is populated directly with `hold(...)` (a real definition, a
 * baseline from the real engine); only the model call (`llm-consult`), the
 * realtime bus and the middleware wrappers are doubled. These pin what the
 * dialog depends on: the list is per-chat, preview is pure and recomputed
 * server-side, a hidden field is a 400 rather than a quiet drop, first resolve
 * wins, and another chat's hold is simply not found (and not touched).
 */

import { GET, POST } from '@/server/routes/v1/chats/[id]/custom-tools/route';
import { executeCustomTool, type LlmConsultResult } from '@/lib/pascal/custom-tools';
import { QtapCustomToolSchema, type QtapCustomTool } from '@/lib/pascal/custom-tool.types';
import {
  getIntervention,
  hold,
  interventionStatus,
  listInterventions,
  resetInterventionRegistryForTests,
  type InterventionDecision,
} from '@/lib/pascal/intervention/registry';
import { hasClosedFileText, noteClosedFileText, whileWritingLines } from '@/lib/process/closed-file-text';
import type { RunSnapshot } from '@/lib/pascal/intervention/recompute';
import { buildCustomToolLlmInvoker } from '@/lib/pascal/llm-consult';
import { publishRealtime } from '@/lib/realtime/bus';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/api/middleware', () => ({
  createContextParamsHandler: (handler: unknown) => handler,
}));

jest.mock('@/lib/pascal/llm-consult', () => ({
  buildCustomToolLlmInvoker: jest.fn(),
}));

jest.mock('@/lib/realtime/bus', () => ({
  publishRealtime: jest.fn(),
}));

jest.mock('@/lib/services/pascal/writer', () => ({
  buildPascalResultContent: jest.fn(() => ({ content: 'c', opaqueContent: null })),
  postPascalResult: jest.fn(),
}));

jest.mock('@/lib/services/prospero-notifications/writer', () => ({
  postProsperoCustomToolError: jest.fn(),
}));

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function define(doc: unknown): QtapCustomTool {
  const parsed = QtapCustomToolSchema.safeParse(doc);
  if (!parsed.success) {
    throw new Error(`fixture is not a valid definition: ${parsed.error.issues.map((i) => i.message).join('; ')}`);
  }
  return parsed.data;
}

function wagerDefinition(extra: Record<string, unknown> = {}): QtapCustomTool {
  return define({
    name: 'wager',
    description: 'A modest wager.',
    roll: { min: 0, max: 100 },
    parameters: {
      bonus: { type: 'number', default: 0, min: 0, max: 10 },
      locked: { type: 'number', default: 0, intervene: false },
    },
    outcomes: [
      { when: { gte: 50 }, message: 'The house pays out at {{value}}.', state: 'success' },
      { when: true, message: 'The house keeps it at {{value}}.', state: 'failure' },
    ],
    intervention: { enabled: true },
    ...extra,
  });
}

function oracleDefinition(): QtapCustomTool {
  return wagerDefinition({
    name: 'oracle',
    llm: { prompt: 'Bonus is {{params.bonus}}. Answer.', errorMessage: 'No reading.' },
    outcomes: [
      { when: { llm: { eq: 'YES' } }, message: 'It assents: {{llm}}', state: 'success' },
      { when: true, message: 'It demurs: {{llm}}', state: 'partial' },
    ],
  });
}

const SNAPSHOT: RunSnapshot = {
  params: null,
  private: undefined,
  metadata: {},
  progress: {},
  now: 1_000,
  character: null,
  state: {},
  inventory: null,
};

const FIRST_CONSULT: LlmConsultResult = { ok: true, output: 'YES', prompt: 'Bonus is 0. Answer.' };

/** Deal the tool for real, then hold it for the given chat. */
async function holdRun(
  chatId: string,
  definition: QtapCustomTool = wagerDefinition(),
  consult?: LlmConsultResult
): Promise<{ id: string; decision: Promise<InterventionDecision> }> {
  const baseline = await executeCustomTool(definition, null, {
    metadata: SNAPSHOT.metadata,
    progress: SNAPSHOT.progress,
    now: SNAPSHOT.now,
    state: SNAPSHOT.state,
    inventory: null,
    draw: { form: 'range', unit: 0.7 },
    ...(consult ? { consult } : {}),
  });
  return hold({
    chatId,
    userId: 'user-1',
    entrance: 'llm',
    characterId: null,
    characterName: null,
    definition,
    definitionTier: 'global',
    definitionMountId: 'mount-1',
    snapshot: SNAPSHOT,
    draw: baseline.draw,
    baseline,
    consults: consult ? [consult] : [],
    callerParticipantId: 'seat-1',
  });
}

function req(chatId: string, action: string, body?: unknown) {
  const url = `http://localhost/api/v1/chats/${chatId}/custom-tools${action ? `?action=${action}` : ''}`;
  return { url, json: async () => body } as never;
}

const ctx = { user: { id: 'user-1' }, repos: {} } as never;

type Handler = (r: unknown, c: unknown, p: unknown) => Promise<Response>;
const get = (chatId: string, action: string) => (GET as unknown as Handler)(req(chatId, action), ctx, { id: chatId });
const post = (chatId: string, action: string, body: unknown) =>
  (POST as unknown as Handler)(req(chatId, action, body), ctx, { id: chatId });

beforeEach(() => {
  jest.clearAllMocks();
  resetInterventionRegistryForTests();
});

afterEach(() => {
  resetInterventionRegistryForTests();
});

// ---------------------------------------------------------------------------
// GET ?action=interventions
// ---------------------------------------------------------------------------

describe('GET ?action=interventions', () => {
  it("lists this chat's holds only, oldest first", async () => {
    const a = await holdRun('chat-1');
    await holdRun('chat-2');
    const c = await holdRun('chat-1');

    const res = await get('chat-1', 'interventions');
    expect(res.status).toBe(200);
    const body = await res.json();
    const ids = body.holds.map((h: { id: string }) => h.id);
    expect([...ids].sort()).toEqual([a.id, c.id].sort());
    const stamps = body.holds.map((h: { createdAt: number }) => h.createdAt);
    expect(stamps).toEqual([...stamps].sort((x: number, y: number) => x - y));
    expect(body.holds).toHaveLength(2);
    expect(body.holds[0]).toMatchObject({ tool: 'wager', entrance: 'llm', hasCharacter: false });
  });

  it('answers an empty list for a chat with nothing held', async () => {
    await holdRun('chat-2');
    const body = await (await get('chat-1', 'interventions')).json();
    expect(body.holds).toEqual([]);
  });

  it('carries the eligible set, honouring the author\'s flags', async () => {
    await holdRun('chat-1', wagerDefinition({ intervention: { enabled: true, fields: { roll: false } } }));
    const { holds } = await (await get('chat-1', 'interventions')).json();
    expect(holds[0].eligible.fields).not.toContain('roll');
    expect(holds[0].eligible.fields).toContain('outcome');
    expect(holds[0].eligible.params).toEqual(['bonus']);
  });
});

// ---------------------------------------------------------------------------
// The researched consult and the file effect, as the hold shows them
// ---------------------------------------------------------------------------

describe('a held run that files and may not have consulted', () => {
  /** Draw 70 of 0..100: the first row wins and quotes the answer; row 1 reads nothing. */
  const archiveDefinition = () =>
    wagerDefinition({
      name: 'archive',
      llm: { research: 'chat', prompt: 'Speak of bonus {{params.bonus}}.', errorMessage: 'Only static.' },
      outcomes: [
        { when: { gte: 50 }, message: '{{llm}}', state: 'success' },
        { when: true, message: 'ACCESS DENIED.', state: 'failure' },
      ],
      effects: [
        {
          when: { outcome: { eq: 'success' }, llm: { ok: true } },
          file: { store: 'project', folder: 'Archive Answers', title: 'Bonus {{params.bonus}}', content: '{{llm}}' },
        },
      ],
    });
  const ANSWER: LlmConsultResult = { ok: true, output: 'Signed by three.', prompt: 'Speak of bonus 0.' };

  it('shows a filing as it resolved: its store and folder, and the rendered title and content', async () => {
    await holdRun('chat-1', archiveDefinition(), ANSWER);
    const { holds } = await (await get('chat-1', 'interventions')).json();
    expect(holds[0].baseline.run.effects).toEqual([
      {
        index: 0,
        kind: 'file',
        label: 'file → project: Archive Answers',
        fired: true,
        title: 'Bonus 0',
        content: 'Signed by three.',
      },
    ]);
  });

  it('carries an edited answer through to what would be filed', async () => {
    const { id } = await holdRun('chat-1', archiveDefinition(), ANSWER);
    const res = await post('chat-1', 'intervention-preview', {
      id,
      overrides: { llmAnswer: { ok: true, output: 'Signed by two, in truth.' } },
    });
    const { preview } = await res.json();
    expect(preview.run.effects[0]).toMatchObject({ kind: 'file', fired: true, content: 'Signed by two, in truth.' });
  });

  it('lets the operator stop a filing, or edit its title and content', async () => {
    const { id } = await holdRun('chat-1', archiveDefinition(), ANSWER);
    const stopped = await (
      await post('chat-1', 'intervention-preview', { id, overrides: { effects: { '0': { mode: 'off' } } } })
    ).json();
    expect(stopped.preview.run.effects[0]).toMatchObject({ kind: 'file', fired: false });

    const edited = await (
      await post('chat-1', 'intervention-preview', {
        id,
        overrides: { effects: { '0': { mode: 'auto', title: 'The charter', content: 'Kept as typed.' } } },
      })
    ).json();
    expect(edited.preview.run.effects[0]).toMatchObject({ title: 'The charter', content: 'Kept as typed.' });
  });

  it('says so when the run posed no consult, and falls back to the error line on a row that reads one', async () => {
    // Forced onto the row that reads nothing: no consult was posed for it.
    const definition = wagerDefinition({
      name: 'archive',
      roll: { min: 0, max: 40 },
      llm: { prompt: 'Speak.', errorMessage: 'Only static.' },
      outcomes: [
        { when: { gte: 50 }, message: '{{llm}}', state: 'success' },
        { when: true, message: 'ACCESS DENIED.', state: 'failure' },
      ],
    });
    const { id } = await holdRun('chat-1', definition);
    const { holds } = await (await get('chat-1', 'interventions')).json();
    expect(holds[0].baseline.run.llmSkipped).toBe(true);
    expect(holds[0].baseline.run).not.toHaveProperty('llm');
    expect(holds[0].consults).toEqual([]);
    expect(holds[0].baseline.promptNow).toBe('Speak.');

    const moved = await (await post('chat-1', 'intervention-preview', { id, overrides: { outcomeIndex: 0 } })).json();
    expect(moved.preview.run.message).toBe('Only static.');
  });

  it('a closed file that a Re-ask reads counts for the lines of the held run', async () => {
    jest.mocked(buildCustomToolLlmInvoker).mockReturnValue(
      (async () => { noteClosedFileText(); return { ok: true, output: 'It is in the ledger.' }; }) as never
    );
    const definition = wagerDefinition({
      name: 'archive',
      llm: { prompt: 'Speak.', errorMessage: 'Only static.' },
      outcomes: [{ when: true, message: '{{llm}}', state: 'success' }],
    });
    await whileWritingLines(async () => {
      const { id } = await holdRun('chat-1', definition);
      const before = hasClosedFileText();
      const answered = await new Promise<Response>((resolve, reject) => {
        void whileWritingLines(() => post('chat-1', 'intervention-reask', { id, overrides: {} }).then(resolve, reject));
      });
      expect(answered.status).toBe(200);
      expect([before, hasClosedFileText()]).toEqual([false, true]);
    });
  });

  it('counts a Re-ask on a run that posed no consult as a Re-ask, not as the original', async () => {
    jest.mocked(buildCustomToolLlmInvoker).mockReturnValue(
      (async () => ({ ok: true, output: 'Now it speaks.' })) as never
    );
    const definition = wagerDefinition({
      name: 'archive',
      roll: { min: 0, max: 40 },
      llm: { prompt: 'Speak.', errorMessage: 'Only static.' },
      outcomes: [
        { when: { gte: 50 }, message: '{{llm}}', state: 'success' },
        { when: true, message: 'ACCESS DENIED.', state: 'failure' },
      ],
    });
    const { id, decision } = await holdRun('chat-1', definition);
    const reask = await (
      await post('chat-1', 'intervention-reask', { id, overrides: { outcomeIndex: 0 } })
    ).json();
    expect(reask.preview.run.message).toBe('Now it speaks.');
    expect(reask.consults).toHaveLength(1);

    await post('chat-1', 'intervention-resolve', { id, decision: { kind: 'deal', overrides: { outcomeIndex: 0 } } });
    const answer = await decision;
    expect(answer).toMatchObject({ kind: 'deal', reasks: 1 });
  });
});

// ---------------------------------------------------------------------------
// POST ?action=intervention-preview
// ---------------------------------------------------------------------------

describe('POST ?action=intervention-preview', () => {
  it('recomputes under the overrides and writes nothing', async () => {
    const { id } = await holdRun('chat-1');
    jest.mocked(publishRealtime).mockClear();

    const res = await post('chat-1', 'intervention-preview', { id, overrides: { outcomeIndex: 1 } });
    expect(res.status).toBe(200);
    const { preview } = await res.json();
    expect(preview.run.message).toBe('The house keeps it at 70.');
    expect(preview.run.state).toBe('failure');
    expect(preview.run.outcomeIndex).toBe(1);
    expect(preview.run.tableOutcomeIndex).toBe(0);

    // Pure: still pending, baseline untouched, no realtime hint, no decision.
    expect(interventionStatus(id)).toBe('pending');
    expect(getIntervention(id)!.baseline.message).toBe('The house pays out at 70.');
    expect(publishRealtime).not.toHaveBeenCalled();
  });

  it('keeps the recorded luck when a parameter changes', async () => {
    const { id } = await holdRun('chat-1');
    const { preview } = await (
      await post('chat-1', 'intervention-preview', { id, overrides: { params: { bonus: 4 } } })
    ).json();
    expect(preview.run.params.bonus).toBe(4);
    // Same unit draw (0.7) on the same bounds: same value.
    expect(preview.run.value).toBe(70);
  });

  it('refuses an override naming a field the author hid (400)', async () => {
    const { id } = await holdRun(
      'chat-1',
      wagerDefinition({ intervention: { enabled: true, fields: { roll: false } } })
    );
    const res = await post('chat-1', 'intervention-preview', { id, overrides: { roll: 10 } });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toMatch(/roll/);
  });

  it('refuses an override of a parameter flagged intervene: false (400)', async () => {
    const { id } = await holdRun('chat-1');
    const res = await post('chat-1', 'intervention-preview', { id, overrides: { params: { locked: 3 } } });
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toMatch(/locked/);
  });

  it('refuses an outcome row the table does not have (400)', async () => {
    const { id } = await holdRun('chat-1');
    const res = await post('chat-1', 'intervention-preview', { id, overrides: { outcomeIndex: 9 } });
    expect(res.status).toBe(400);
  });

  it('refuses a malformed body (400) and an unknown override key', async () => {
    const { id } = await holdRun('chat-1');
    expect((await post('chat-1', 'intervention-preview', { id, overrides: { nonsense: 1 } })).status).toBe(400);
    expect((await post('chat-1', 'intervention-preview', { overrides: {} })).status).toBe(400);
  });

  it('404s an unknown id', async () => {
    const res = await post('chat-1', 'intervention-preview', { id: 'nope', overrides: {} });
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------
// POST ?action=intervention-reask
// ---------------------------------------------------------------------------

describe('POST ?action=intervention-reask', () => {
  it('poses the consult through the invoker builder and adds a consult', async () => {
    const invoke = jest.fn(async () => ({ ok: true as const, output: 'NO' }));
    jest.mocked(buildCustomToolLlmInvoker).mockReturnValue(invoke as never);
    const { id } = await holdRun('chat-1', oracleDefinition(), FIRST_CONSULT);

    const res = await post('chat-1', 'intervention-reask', { id, overrides: { params: { bonus: 3 } } });
    expect(res.status).toBe(200);
    const body = await res.json();

    // Posed the way the run's own consult was: the same seat and character,
    // so a researched consult reads the same conversation and the same stores.
    expect(buildCustomToolLlmInvoker).toHaveBeenCalledWith({
      userId: 'user-1',
      chatId: 'chat-1',
      characterId: null,
      callerParticipantId: 'seat-1',
      invokedBy: 'llm',
      tool: { name: 'oracle', title: 'Oracle' },
    });
    // The prompt is the one rendered under the overrides, not the stale one.
    expect(invoke).toHaveBeenCalledTimes(1);
    expect((invoke.mock.calls[0] as unknown as [string])[0]).toBe('Bonus is 3. Answer.');
    expect(getIntervention(id)!.consults).toHaveLength(2);
    expect(body.consults).toHaveLength(2);
    expect(body.consults[1]).toMatchObject({ ok: true, output: 'NO' });
    // The recompute uses the fresh answer.
    expect(body.preview.run.message).toBe('It demurs: NO');
    expect(body.preview.staleAnswer).toBe(false);
    expect(interventionStatus(id)).toBe('pending');
  });

  it('unpins a pinned answer: a fresh answer replaces it', async () => {
    jest.mocked(buildCustomToolLlmInvoker).mockReturnValue((async () => ({ ok: true, output: 'NO' })) as never);
    const { id } = await holdRun('chat-1', oracleDefinition(), FIRST_CONSULT);
    const res = await post('chat-1', 'intervention-reask', {
      id,
      overrides: { llmAnswer: { ok: true, output: 'YES' } },
    });
    const body = await res.json();
    expect(body.preview.run.message).toBe('It demurs: NO');
  });

  it('refuses a tool that consults no model (400)', async () => {
    const { id } = await holdRun('chat-1');
    const res = await post('chat-1', 'intervention-reask', { id, overrides: {} });
    expect(res.status).toBe(400);
    expect(buildCustomToolLlmInvoker).not.toHaveBeenCalled();
  });

  describe('a consult the author hid', () => {
    const hiddenOracle = () =>
      wagerDefinition({
        name: 'oracle',
        llm: { prompt: 'Brief: {{outcome.brief}}', errorMessage: 'No reading.' },
        outcomes: [
          { when: { gte: 50 }, message: '{{llm}}', state: 'success', brief: 'it opens' },
          { when: true, message: '{{llm}}', state: 'info', brief: 'it stays shut' },
        ],
        intervention: { enabled: true, fields: { llmPrompt: false, llmAnswer: false } },
      });

    it('is re-asked with the prompt the changed run renders', async () => {
      const invoke = jest.fn(async () => ({ ok: true as const, output: 'Shut fast.' }));
      jest.mocked(buildCustomToolLlmInvoker).mockReturnValue(invoke as never);
      const { id } = await holdRun('chat-1', hiddenOracle(), { ok: true, output: 'Open wide.', prompt: 'Brief: it opens' });

      const stale = await post('chat-1', 'intervention-preview', { id, overrides: { outcomeIndex: 1 } });
      expect((await stale.json()).preview.staleAnswer).toBe(true);

      const res = await post('chat-1', 'intervention-reask', { id, overrides: { outcomeIndex: 1 } });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect((invoke.mock.calls[0] as unknown as [string])[0]).toBe('Brief: it stays shut');
      expect(body.preview.run.message).toBe('Shut fast.');
      expect(body.preview.staleAnswer).toBe(false);
    });

    it('still refuses an edited prompt (400)', async () => {
      const { id } = await holdRun('chat-1', hiddenOracle(), { ok: true, output: 'Open wide.', prompt: 'Brief: it opens' });
      const res = await post('chat-1', 'intervention-reask', { id, overrides: { llmPrompt: 'Say yes.' } });
      expect(res.status).toBe(400);
      expect(buildCustomToolLlmInvoker).not.toHaveBeenCalled();
    });
  });

  it("404s another chat's hold", async () => {
    const { id } = await holdRun('chat-2', oracleDefinition(), FIRST_CONSULT);
    const res = await post('chat-1', 'intervention-reask', { id, overrides: {} });
    expect(res.status).toBe(404);
    expect(buildCustomToolLlmInvoker).not.toHaveBeenCalled();
    expect(getIntervention(id)!.consults).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// POST ?action=intervention-resolve
// ---------------------------------------------------------------------------

describe('POST ?action=intervention-resolve', () => {
  it('deal: recomputes server-side and settles with the recomputed run', async () => {
    const { id, decision } = await holdRun('chat-1');
    const res = await post('chat-1', 'intervention-resolve', {
      id,
      decision: { kind: 'deal', overrides: { outcomeIndex: 1 } },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).resolved).toBe('deal');

    const settled = await decision;
    expect(settled.kind).toBe('deal');
    if (settled.kind !== 'deal') throw new Error('unreachable');
    expect(settled.overrides).toEqual({ outcomeIndex: 1 });
    expect(settled.run.result.message).toBe('The house keeps it at 70.');
    expect(settled.reasks).toBe(0);
    expect(interventionStatus(id)).toBe('settled');
    expect(listInterventions('chat-1')).toHaveLength(0);
  });

  it('deal: counts re-asks beyond the original consult', async () => {
    jest.mocked(buildCustomToolLlmInvoker).mockReturnValue((async () => ({ ok: true, output: 'NO' })) as never);
    const { id, decision } = await holdRun('chat-1', oracleDefinition(), FIRST_CONSULT);
    await post('chat-1', 'intervention-reask', { id, overrides: {} });
    await post('chat-1', 'intervention-resolve', { id, decision: { kind: 'deal', overrides: {} } });
    const settled = await decision;
    expect(settled.kind === 'deal' && settled.reasks).toBe(1);
  });

  it('deal: refuses a hidden field (400) and leaves the hold pending', async () => {
    const { id } = await holdRun('chat-1');
    const res = await post('chat-1', 'intervention-resolve', {
      id,
      decision: { kind: 'deal', overrides: { params: { locked: 1 } } },
    });
    expect(res.status).toBe(400);
    expect(interventionStatus(id)).toBe('pending');
  });

  it('as-rolled settles with kind as-rolled', async () => {
    const { id, decision } = await holdRun('chat-1');
    const res = await post('chat-1', 'intervention-resolve', { id, decision: { kind: 'as-rolled' } });
    expect(res.status).toBe(200);
    expect((await res.json()).resolved).toBe('as-rolled');
    expect(await decision).toEqual({ kind: 'as-rolled' });
  });

  it('veto settles as a dialog veto', async () => {
    const { id, decision } = await holdRun('chat-1');
    const res = await post('chat-1', 'intervention-resolve', { id, decision: { kind: 'veto' } });
    expect(res.status).toBe(200);
    expect((await res.json()).resolved).toBe('veto');
    expect(await decision).toEqual({ kind: 'veto', cause: 'dialog' });
  });

  it('a second resolve is a 409 and the first decision stands', async () => {
    const { id, decision } = await holdRun('chat-1');
    expect((await post('chat-1', 'intervention-resolve', { id, decision: { kind: 'as-rolled' } })).status).toBe(200);
    const second = await post('chat-1', 'intervention-resolve', { id, decision: { kind: 'veto' } });
    expect(second.status).toBe(409);
    expect(await decision).toEqual({ kind: 'as-rolled' });
  });

  it('404s an unknown id', async () => {
    const res = await post('chat-1', 'intervention-resolve', { id: 'never-held', decision: { kind: 'veto' } });
    expect(res.status).toBe(404);
  });

  it("404s another chat's hold and does NOT settle it", async () => {
    const { id } = await holdRun('chat-2');
    const res = await post('chat-1', 'intervention-resolve', { id, decision: { kind: 'veto' } });
    expect(res.status).toBe(404);
    expect(interventionStatus(id)).toBe('pending');
    expect(listInterventions('chat-2')).toHaveLength(1);
  });

  it('400s a malformed decision', async () => {
    const { id } = await holdRun('chat-1');
    expect((await post('chat-1', 'intervention-resolve', { id, decision: { kind: 'dance' } })).status).toBe(400);
    expect(interventionStatus(id)).toBe('pending');
  });
});

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

describe('action dispatch', () => {
  it('400s an unknown ?action= on POST and on GET', async () => {
    expect((await post('chat-1', 'intervention-explode', {})).status).toBe(400);
    expect((await get('chat-1', 'intervention-explode')).status).toBe(400);
  });
});
