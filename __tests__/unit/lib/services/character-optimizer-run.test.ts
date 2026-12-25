/**
 * runCharacterOptimizer — the grounds a refinement works from.
 *
 * Covers the memories / instructions / both choice: an instructions-only run
 * never touches the Commonplace Book, a thin dossier with instructions carries
 * on rather than stopping, and every LLM call carries the instructions.
 */

import { optimizerAnswerTokens, runCharacterOptimizer } from '@/lib/services/character-optimizer.service';
import type { OptimizerProgressEvent } from '@/lib/services/character-optimizer.service';
import { PHYSICAL_PROMPT_LIMITS } from '@/lib/characters/physical-description-limits';
import { createLLMProvider } from '@/lib/llm';
import { REASONING_HEADROOM_TOKENS } from '@/lib/llm/reasoning-headroom';
import { isPluginSystemInitialized } from '@/lib/startup';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { logLLMCall } from '@/lib/services/llm-logging.service';
import { createMockCharacter, createMockMemory } from '../fixtures/test-factories';
import { answerAsStream, streamingProvider } from '@/__tests__/helpers/cheap-llm-stream';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';

jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }));
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(() => Promise.resolve(null)) }));
jest.mock('@/lib/startup', () => ({ initializePlugins: jest.fn(), isPluginSystemInitialized: jest.fn() }));
jest.mock('@/lib/plugins/provider-registry', () => ({ providerRegistry: { isInitialized: jest.fn() } }));
jest.mock('@/lib/embedding/embedding-service', () => ({
  generateEmbeddingForUser: jest.fn(),
  isEmbeddingAvailable: jest.fn().mockResolvedValue(false),
}));
jest.mock('@/lib/memory/index-store', () => ({ memoryIndex: { search: jest.fn() } }));
jest.mock('@/lib/mount-index/database-store', () => ({ writeDatabaseDocument: jest.fn() }));
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

const USER_ID = 'user-1';
const CHARACTER_ID = 'char-1';
const PROFILE_ID = 'profile-1';

const ANALYSIS_JSON = JSON.stringify({
  behavioralPatterns: [{ pattern: 'Runs a bookshop', evidence: 'instruction', frequency: "Author's instruction" }],
  summary: 'The author moves her to Bath.',
});

// Every pass quotes the analysis; the analysis call itself does not.
const isAnalysis = (instruction: string) => !instruction.includes('=== Behavioural Analysis ===');

function makeRepos(memories = [] as ReturnType<typeof createMockMemory>[], fields: Record<string, unknown> = {}) {
  const character = createMockCharacter({ id: CHARACTER_ID, scenarios: [], systemPrompts: [], ...fields } as never);
  return {
    characters: { findById: jest.fn().mockResolvedValue(character) },
    memories: {
      findByCharacterAboutCharacter: jest.fn().mockResolvedValue(memories),
      searchByContentAboutCharacter: jest.fn().mockResolvedValue(memories),
    },
    connections: {
      findById: jest.fn().mockResolvedValue({ id: PROFILE_ID, userId: USER_ID, provider: 'TEST', modelName: 'm' }),
      findApiKeyByIdAndUserId: jest.fn(),
    },
    wardrobe: { findByCharacterId: jest.fn().mockResolvedValue([]) },
  } as unknown as RepositoryContainer;
}

function reinforced(n: number) {
  return Array.from({ length: n }, (_, i) =>
    createMockMemory({ id: `m-${i}`, characterId: CHARACTER_ID, content: `Memory ${i}`, reinforcementCount: 3 }),
  );
}

describe('runCharacterOptimizer — memories and instructions', () => {
  let sendMessage: jest.Mock;

  beforeEach(() => {
    jest.mocked(logLLMCall).mockClear();
    sendMessage = jest.fn(async (req: { messages: Array<{ content: string }> }) => {
      const instruction = req.messages[2].content;
      return {
        content: isAnalysis(instruction) ? ANALYSIS_JSON : '[]',
        usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
        cacheUsage: { cacheCreationInputTokens: 0, cacheReadInputTokens: 5000 },
        raw: { usage: { input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 20 } },
      };
    });
    jest.mocked(createLLMProvider).mockResolvedValue(streamingProvider(sendMessage) as never);
    jest.mocked(isPluginSystemInitialized).mockReturnValue(true);
    jest.mocked(providerRegistry.isInitialized).mockReturnValue(true);
  });

  async function run(repos: RepositoryContainer, options: Parameters<typeof runCharacterOptimizer>[5]) {
    const events: OptimizerProgressEvent[] = [];
    await runCharacterOptimizer(CHARACTER_ID, PROFILE_ID, USER_ID, repos, (e) => events.push(e), options);
    return events;
  }

  it('refuses a run with neither memories nor instructions', async () => {
    const events = await run(makeRepos(), { useMemories: false, instructions: '   ' });
    expect(events.at(-1)?.type).toBe('error');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('refuses an archived character before any call or vault write', async () => {
    const repos = makeRepos(reinforced(5));
    jest.mocked(repos.characters.findById).mockResolvedValue(
      createMockCharacter({ id: CHARACTER_ID, userId: USER_ID, archivedAt: '2026-01-01T00:00:00.000Z' } as never) as never,
    );
    const events = await run(repos, { useMemories: false, instructions: 'She now runs a bookshop in Bath.', outputMode: 'suggestions-file' } as never);
    const last = events.at(-1) as { type: string; error?: string; message?: string };
    expect(last.type).toBe('error');
    expect(JSON.stringify(last)).toMatch(/archived/);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(jest.mocked(writeDatabaseDocument)).not.toHaveBeenCalled();
  });

  it('an instructions-only run never reads the Commonplace Book and carries the instructions to every call', async () => {
    const repos = makeRepos(reinforced(5));
    const events = await run(repos, { useMemories: false, instructions: 'She now runs a bookshop in Bath.' });

    expect(repos.memories.findByCharacterAboutCharacter).not.toHaveBeenCalled();
    expect(events.find((e) => e.type === 'step_complete' && e.step === 'loading')?.memoryCount).toBe(0);
    expect(events.at(-1)?.type).toBe('done');
    expect(sendMessage.mock.calls.length).toBeGreaterThan(1);
    for (const [req] of sendMessage.mock.calls) {
      const user = req.messages[1].content as string;
      expect(user).toContain('She now runs a bookshop in Bath.');
      expect(user).toContain('No memories were consulted for this refinement.');
    }
    // The analysis is the instructions-only reading.
    expect(sendMessage.mock.calls[0][0].messages[2].content).toContain("against the author's instructions");
  });

  it('a memories-only run with too few reinforced memories still stops early', async () => {
    const events = await run(makeRepos(reinforced(1)), { useMemories: true });
    expect(events.at(-1)?.type).toBe('done');
    expect(events.at(-1)?.analysis?.summary).toBe('Not enough reinforced memories to analyze.');
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('a thin dossier with instructions carries on, on the instructions alone', async () => {
    const events = await run(makeRepos(reinforced(1)), { useMemories: true, instructions: 'Soften her temper.' });
    expect(events.find((e) => e.type === 'step_complete' && e.step === 'loading')?.memoryCount).toBe(0);
    expect(sendMessage).toHaveBeenCalled();
    const firstUser = sendMessage.mock.calls[0][0].messages[1].content as string;
    expect(firstUser).toContain('Soften her temper.');
    expect(firstUser).not.toContain('Memory 0');
    expect(events.at(-1)?.type).toBe('done');
  });

  it('sends the shared context as one unchanging message ahead of each pass instruction', async () => {
    await run(makeRepos(reinforced(4)), { useMemories: true, instructions: 'Soften her temper.' });
    const calls = sendMessage.mock.calls.map(([req]) => req.messages as Array<{ role: string; content: string }>);
    expect(calls.length).toBeGreaterThan(2);
    const shared = calls[0][1].content;
    for (const messages of calls) {
      expect(messages.map((m) => m.role)).toEqual(['system', 'user', 'user']);
      // Byte-identical across the run, so a prompt cache can hold it.
      expect(messages[1].content).toBe(shared);
      expect(messages[2].content).not.toContain('Memory 0');
    }
    expect(new Set(calls.map((m) => m[2].content)).size).toBe(calls.length);
  });

  it('logs each call with the provider usage and cache figures', async () => {
    await run(makeRepos(reinforced(4)), { useMemories: true });
    const logged = jest.mocked(logLLMCall).mock.calls.map(([params]) => params);
    expect(logged.length).toBe(sendMessage.mock.calls.length);
    for (const params of logged) {
      expect(params.type).toBe('CHARACTER_OPTIMIZER');
      expect(params.usage).toEqual({ promptTokens: 100, completionTokens: 20, totalTokens: 120 });
      expect(params.cacheUsage).toEqual({ cacheCreationInputTokens: 0, cacheReadInputTokens: 5000 });
      expect(params.rawProviderUsage).toEqual({ input_tokens: 100, cache_read_input_tokens: 5000, output_tokens: 20 });
    }
  });

  it('memories and instructions together put both in front of the model', async () => {
    const events = await run(makeRepos(reinforced(4)), { useMemories: true, instructions: 'Soften her temper.' });
    const firstUser = sendMessage.mock.calls[0][0].messages[1].content as string;
    expect(firstUser).toContain('Memory 0');
    expect(firstUser).toContain('Soften her temper.');
    expect(firstUser).toContain('the instructions win');
    expect(events.find((e) => e.type === 'step_complete' && e.step === 'loading')?.memoryCount).toBe(4);
  });

  it('fits a physical image prompt to its limit before review, and leaves uncapped text alone', async () => {
    const long = 'auburn hair cut short, grey eyes, '.repeat(60).trim();
    const suggest = (subId: string) => ({
      field: 'physicalDescription', subId, currentValue: '', proposedValue: long, rationale: 'r', significance: 0.5, memoryExcerpts: [],
    });
    const keys = [...Object.keys(PHYSICAL_PROMPT_LIMITS), 'fullDescription'];
    const answer = sendMessage.getMockImplementation()!;
    sendMessage.mockImplementation(async (req: { messages: Array<{ content: string }> }) => {
      const base = await answer(req);
      return req.messages[2].content.includes("Focus solely on the character's PHYSICAL DESCRIPTION")
        ? { ...base, content: JSON.stringify(keys.map(suggest)) }
        : base;
    });

    const events = await run(makeRepos(), { useMemories: false, instructions: 'Give her auburn hair.' });
    const proposed = new Map(events.at(-1)?.suggestions?.map((s) => [s.subId, s.proposedValue]));

    expect(proposed.size).toBe(keys.length);
    for (const [key, limit] of Object.entries(PHYSICAL_PROMPT_LIMITS)) {
      expect(proposed.get(key)!.length).toBeLessThanOrEqual(limit);
      expect(proposed.get(key)).toMatch(/(short|eyes)$/);
    }
    expect(proposed.get('fullDescription')).toBe(long);
  });

  describe('answers that did not finish (#916)', () => {
    const PROMPT = {
      id: 'sp-1', name: 'Default', content: 'You keep the lamp lit. '.repeat(1500), isDefault: true,
      createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
    };
    const PASS = 'System prompt: Default';
    const OPTIONS = { useMemories: false, instructions: 'She now keeps a lighthouse.' };
    const isPromptPass = (instruction: string) => instruction.includes('ID: sp-1');

    type Answer = { content: string; finishReason?: string };
    function answerWhere(matches: (instruction: string) => boolean, answer: Answer) {
      const usual = sendMessage.getMockImplementation()!;
      sendMessage.mockImplementation(async (req: { messages: Array<{ content: string }> }) =>
        matches(req.messages[2].content) ? { ...(await usual(req)), ...answer } : usual(req),
      );
    }
    const repos = () => makeRepos([], { systemPrompts: [PROMPT], characterDocumentMountPointId: 'mp-1' });

    beforeEach(() => jest.mocked(writeDatabaseDocument).mockClear());

    // Cut inside the replacement; closing the brackets makes both parse.
    const SIGNIFICANCE_FIRST = '[{"field":"systemPrompt","subId":"sp-1","significance":0.9,"rationale":"r","currentValue":"old","proposedValue":"You keep the la';
    const SIGNIFICANCE_LAST = '[{"field":"systemPrompt","subId":"sp-1","currentValue":"old","proposedValue":"You keep the la';

    it.each([
      ['max_tokens', 'significance first', SIGNIFICANCE_FIRST],
      ['length', 'significance first', SIGNIFICANCE_FIRST],
      ['max_tokens', 'significance last', SIGNIFICANCE_LAST],
    ])('offers nothing from a pass cut off by %s (%s) and reports it failed', async (finishReason, _order, content) => {
      answerWhere(isPromptPass, { content, finishReason });
      const events = await run(repos(), OPTIONS);

      const done = events.at(-1);
      expect(done?.type).toBe('done');
      expect(done?.suggestions).toEqual([]);
      expect(done?.failedPasses).toEqual([
        { label: PASS, error: expect.stringContaining(`ran out of room before finishing its answer for "${PASS}" (finish reason: ${finishReason})`) },
      ]);
      const pass = events.find((e) => e.type === 'substep_complete' && e.subStep?.label === PASS);
      expect(pass?.partialSuggestions).toEqual([]);
      expect(pass?.failure).toContain('ran out of room');
    });

    it('reports a pass whose answer is not JSON as failed', async () => {
      answerWhere(isPromptPass, { content: 'I would rather not.', finishReason: 'end_turn' });
      const events = await run(repos(), OPTIONS);
      expect(events.at(-1)?.failedPasses).toEqual([{ label: PASS, error: expect.stringContaining('could not be read') }]);
    });

    describe('answers of an unexpected shape (#1066)', () => {
      const suggestion = (proposedValue: string, significance?: unknown) => ({
        field: 'systemPrompt', subId: 'sp-1', currentValue: 'old', proposedValue, rationale: 'r', significance, memoryExcerpts: [],
      });
      const alias = { ...suggestion('Wick', 0.7), field: 'aliases', subId: undefined };

      /** Runs with the prompt pass answering `answer`, and the alias pass with a good suggestion. */
      async function runWith(answer: unknown) {
        answerWhere((instruction) => instruction.includes("Focus solely on the character's ALIASES"), { content: JSON.stringify([alias]) });
        answerWhere(isPromptPass, { content: JSON.stringify(answer) });
        const done = (await run(repos(), OPTIONS)).at(-1);
        expect(done?.type).toBe('done');
        expect(done?.suggestions?.at(-1)).toMatchObject({ field: 'aliases', proposedValue: 'Wick' });
        return { failedPasses: done?.failedPasses ?? [], offered: done?.suggestions?.slice(0, -1) };
      }

      it.each([
        ['an unknown wrapper', { changes: [suggestion('new', 0.8)] }],
        ['a bare string', 'No changes.'],
        ['only entries with no significance', [suggestion('new'), suggestion('newer', 'high'), suggestion('newest', ' '), null]],
      ])('reports a pass that answers with %s as failed, and keeps the others', async (_name, answer) => {
        expect(await runWith(answer)).toEqual({
          failedPasses: [{ label: PASS, error: `The model's answer for "${PASS}" could not be read as suggestions` }],
          offered: [],
        });
      });

      it.each([
        ['an empty array', []],
        ['a wrapper around an empty array', { suggestions: [] }],
        ['an empty object', {}],
        ['only entries below the threshold', [suggestion('new', 0.01)]],
      ])('takes %s as nothing to suggest', async (_name, answer) => {
        expect(await runWith(answer)).toEqual({ failedPasses: [], offered: [] });
      });

      it('reads a quoted significance as a number, and drops only the entries without one', async () => {
        const { failedPasses, offered } = await runWith([suggestion('unrated'), suggestion('quoted', '0.8'), null, suggestion('plain', 0.6)]);
        expect(failedPasses).toEqual([]);
        expect(offered?.map((s) => [s.proposedValue, s.significance])).toEqual([['quoted', 0.8], ['plain', 0.6]]);
      });
    });

    it('names no place on disk in a failure', async () => {
      const usual = sendMessage.getMockImplementation()!;
      sendMessage.mockImplementation(async (req: { messages: Array<{ content: string }> }) => {
        if (isPromptPass(req.messages[2].content)) throw new Error("EACCES: permission denied, open '/Users/someone/quilltap/key'");
        return usual(req);
      });
      const events = await run(repos(), OPTIONS);
      expect(JSON.stringify(events)).not.toContain('/Users/someone');
      expect(events.at(-1)?.failedPasses).toHaveLength(1);
    });

    it('ends in an error when the analysis is cut off', async () => {
      answerWhere(isAnalysis, { content: ANALYSIS_JSON.slice(0, -20), finishReason: 'max_tokens' });
      const events = await run(repos(), OPTIONS);
      expect(events.at(-1)).toMatchObject({ type: 'error', error: expect.stringContaining('ran out of room') });
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it('ends in an error, and files nothing, when every pass fails', async () => {
      answerWhere((instruction) => !isAnalysis(instruction), { content: '[', finishReason: 'max_tokens' });
      const events = await run(repos(), { ...OPTIONS, outputMode: 'suggestions-file' });
      expect(events.at(-1)).toMatchObject({ type: 'error', error: expect.stringContaining('ran out of room') });
      expect(events.some((e) => e.type === 'done')).toBe(false);
      expect(writeDatabaseDocument).not.toHaveBeenCalled();
    });

    it('lists the failed passes in the suggestions file', async () => {
      answerWhere(isPromptPass, { content: SIGNIFICANCE_FIRST, finishReason: 'max_tokens' });
      await run(repos(), { ...OPTIONS, outputMode: 'suggestions-file' });
      const written = jest.mocked(writeDatabaseDocument).mock.calls[0][2] as string;
      expect(written).toContain('## Passes That Did Not Finish');
      expect(written).toContain(`- **${PASS}:** The model ran out of room`);
      expect(written).toContain('The review is incomplete');
      expect(written).not.toContain('_No changes of sufficient significance were proposed._');
    });

    it('a file from a run that finished says nothing of failures', async () => {
      await run(repos(), { ...OPTIONS, outputMode: 'suggestions-file' });
      const written = jest.mocked(writeDatabaseDocument).mock.calls[0][2] as string;
      expect(written).toContain('_No changes of sufficient significance were proposed._');
      expect(written).not.toContain('Did Not Finish');
    });

    it('gives a pass room for twice the text it reviews, and reasoning on top', async () => {
      await run(repos(), OPTIONS);
      const sent = sendMessage.mock.calls.map(([req]) => ({ instruction: req.messages[2].content as string, maxTokens: req.maxTokens as number }));
      expect(sent.find(({ instruction }) => isPromptPass(instruction))?.maxTokens).toBe(
        optimizerAnswerTokens(PROMPT.content) + REASONING_HEADROOM_TOKENS,
      );
      expect(sent.find(({ instruction }) => instruction.includes("Focus solely on the character's ALIASES"))?.maxTokens).toBe(
        6000 + REASONING_HEADROOM_TOKENS,
      );
      expect(sent[0].maxTokens).toBe(8000 + REASONING_HEADROOM_TOKENS);
    });
  });
});

describe('runCharacterOptimizer — a pass on a slow model (#1065)', () => {
  const MINUTE = 60_000;
  const SUGGESTION = JSON.stringify([
    { field: 'description', significance: 0.9, currentValue: '', proposedValue: 'Keeps a lighthouse.', rationale: 'r', memoryExcerpts: [] },
  ]);
  const isSlowPass = (instruction: string) => instruction.includes("Focus solely on the character's ALIASES");

  beforeEach(() => {
    jest.mocked(isPluginSystemInitialized).mockReturnValue(true);
    jest.mocked(providerRegistry.isInitialized).mockReturnValue(true);
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  /** Every call answers at once but one pass, whose stream is `slow`. */
  async function runWith(slow: () => AsyncGenerator<unknown>, minutes: number) {
    const streamMessage = jest.fn((req: { messages: Array<{ content: string }> }) => {
      const instruction = req.messages[2].content;
      if (isSlowPass(instruction)) return slow();
      return answerAsStream({ content: isAnalysis(instruction) ? ANALYSIS_JSON : '[]' });
    });
    jest.mocked(createLLMProvider).mockResolvedValue({ streamMessage } as never);
    const events: OptimizerProgressEvent[] = [];
    const finished = runCharacterOptimizer(CHARACTER_ID, PROFILE_ID, USER_ID, makeRepos(), (e) => events.push(e), {
      useMemories: false,
      instructions: 'She now keeps a lighthouse.',
    });
    await jest.advanceTimersByTimeAsync(minutes * MINUTE);
    await finished;
    const slowCalls = streamMessage.mock.calls.filter(([req]) => isSlowPass(req.messages[2].content));
    return { done: events.at(-1), slowCalls: slowCalls.length };
  }

  it('offers what a pass proposed after more than five minutes of writing, asked for once', async () => {
    const { done, slowCalls } = await runWith(async function* () {
      const size = Math.ceil(SUGGESTION.length / 8);
      for (let at = 0; at < SUGGESTION.length; at += size) {
        await new Promise((resolve) => setTimeout(resolve, MINUTE));
        yield { content: SUGGESTION.slice(at, at + size), done: false };
      }
      yield { content: '', done: true, rawResponse: { choices: [{ finish_reason: 'stop' }] } };
    }, 9);
    expect(done).toMatchObject({ type: 'done' });
    expect(done?.failedPasses ?? []).toEqual([]);
    expect(done?.suggestions).toEqual([expect.objectContaining({ proposedValue: 'Keeps a lighthouse.' })]);
    expect(slowCalls).toBe(1);
  });

  it('reports a pass whose model goes silent as failed, asked for once', async () => {
    const { done, slowCalls } = await runWith(async function* () {
      yield { content: SUGGESTION.slice(0, 40), done: false };
      await new Promise(() => {});
    }, 3);
    expect(done?.type).toBe('done');
    expect(done?.suggestions).toEqual([]);
    expect(done?.failedPasses).toHaveLength(1);
    expect(slowCalls).toBe(1);
  });
});

describe('optimizerAnswerTokens', () => {
  it('never goes below its floor, and grows with the text under review', () => {
    expect(optimizerAnswerTokens('')).toBe(6000);
    expect(optimizerAnswerTokens('Short.')).toBe(6000);
    const long = 'x'.repeat(40_000);
    expect(optimizerAnswerTokens(long)).toBeGreaterThan(20_000);
    expect(optimizerAnswerTokens(long + long)).toBeGreaterThan(optimizerAnswerTokens(long) * 1.8);
  });

  it('allows for a script that takes about a token a character', () => {
    // The current text and its replacement, each about 10,000 tokens.
    expect(optimizerAnswerTokens('灯'.repeat(10_000))).toBeGreaterThan(20_000);
  });
});
