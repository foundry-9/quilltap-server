/**
 * runCharacterOptimizer — the suggestion passes run side by side.
 *
 * After the analysis, every pass reads the analysis and nothing of its
 * siblings, so the run makes several model calls at once, capped by the
 * instance's character-generation setting. What must hold: the analysis is
 * alone, the cap is never exceeded, the suggestions come back in the fixed
 * pass order whichever pass answered first, and one failed pass costs nothing
 * but itself.
 */

import { runCharacterOptimizer } from '@/lib/services/character-optimizer.service';
import type { OptimizerProgressEvent } from '@/lib/services/character-optimizer.service';
import { createLLMProvider } from '@/lib/llm';
import { isPluginSystemInitialized } from '@/lib/startup';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { getCharacterGenerationSettings } from '@/lib/instance-settings';
import { readError } from '@/__tests__/helpers/sqlite-fault';
import { createMockCharacter } from '../fixtures/test-factories';
import { streamingProvider } from '@/__tests__/helpers/cheap-llm-stream';
import type { RepositoryContainer } from '@/lib/repositories/factory';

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
jest.mock('@/lib/instance-settings', () => ({ getCharacterGenerationSettings: jest.fn() }));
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

/** Two scenarios and two prompts: 5 fixed passes + 4 per-item passes = 9. */
const PASS_LABELS = [
  'General fields',
  'Scenario: Tea Room',
  'Scenario: Night Train',
  'System prompt: Default',
  'System prompt: Formal',
  'Physical description',
  'Wardrobe',
  'Aliases',
  'Proposed new system prompts',
];

function makeRepos() {
  const now = new Date().toISOString();
  const character = createMockCharacter({
    id: CHARACTER_ID,
    userId: USER_ID,
    scenarios: [
      { id: 'sc-1', title: 'Tea Room', content: 'A tea room.', createdAt: now, updatedAt: now },
      { id: 'sc-2', title: 'Night Train', content: 'A night train.', createdAt: now, updatedAt: now },
    ],
    systemPrompts: [
      { id: 'sp-1', name: 'Default', content: 'You are she.', isDefault: true, createdAt: now, updatedAt: now },
      { id: 'sp-2', name: 'Formal', content: 'You are she, formally.', isDefault: false, createdAt: now, updatedAt: now },
    ],
  } as never);
  return {
    characters: { findById: jest.fn().mockResolvedValue(character) },
    memories: {
      findByCharacterAboutCharacter: jest.fn().mockResolvedValue([]),
      searchByContentAboutCharacter: jest.fn().mockResolvedValue([]),
    },
    connections: {
      findById: jest.fn().mockResolvedValue({ id: PROFILE_ID, userId: USER_ID, provider: 'TEST', modelName: 'm' }),
    },
    wardrobe: { findByCharacterId: jest.fn().mockResolvedValue([]) },
  } as unknown as RepositoryContainer;
}

describe('runCharacterOptimizer — parallel suggestion passes', () => {
  let inFlight: number;
  let peak: number;
  /** In-flight count seen by the analysis call when it started and finished. */
  let analysisCompany: number[];
  let passCalls: number;
  let failPassNumber: number | null;

  beforeEach(() => {
    inFlight = 0;
    peak = 0;
    analysisCompany = [];
    passCalls = 0;
    failPassNumber = null;

    let calls = 0;
    const sendMessage = jest.fn(async () => {
      // The first call of a run is the analysis; every later one is a pass.
      const isAnalysis = ++calls === 1;
      inFlight++;
      peak = Math.max(peak, inFlight);
      try {
        if (isAnalysis) {
          analysisCompany.push(inFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          analysisCompany.push(inFlight);
          return { content: ANALYSIS_JSON };
        }
        // Passes are started in fixed order; the earliest started is the
        // slowest to answer, so completion order is the reverse of pass order.
        const n = ++passCalls;
        // Later calls finish sooner, 25 ms apart: wide enough that a loaded
        // runner staggering the starts cannot reorder the finishes.
        await new Promise((resolve) => setTimeout(resolve, 300 - n * 25));
        if (n === failPassNumber) throw new Error('rate limited');
        return {
          content: JSON.stringify([
            { field: 'description', significance: 0.9, currentValue: '', proposedValue: `from call ${n}`, rationale: 'r', memoryExcerpts: [] },
          ]),
        };
      } finally {
        inFlight--;
      }
    });
    jest.mocked(createLLMProvider).mockResolvedValue(streamingProvider(sendMessage) as never);
    jest.mocked(isPluginSystemInitialized).mockReturnValue(true);
    jest.mocked(providerRegistry.isInitialized).mockReturnValue(true);
  });

  async function run(maxParallelCalls: number | null) {
    if (maxParallelCalls === null) jest.mocked(getCharacterGenerationSettings).mockRejectedValue(readError('instance_settings'));
    else jest.mocked(getCharacterGenerationSettings).mockResolvedValue({ maxParallelCalls });
    const events: OptimizerProgressEvent[] = [];
    await runCharacterOptimizer(CHARACTER_ID, PROFILE_ID, USER_ID, makeRepos(), (e) => events.push(e), {
      useMemories: false,
      instructions: 'She now runs a bookshop in Bath.',
    });
    return events;
  }

  const done = (events: OptimizerProgressEvent[]) => events.find((e) => e.type === 'done');

  it('runs the analysis alone, then the passes up to the cap', async () => {
    const events = await run(4);
    expect(analysisCompany).toEqual([1, 1]);
    expect(peak).toBe(4);
    expect(passCalls).toBe(PASS_LABELS.length);
    expect(done(events)?.suggestions).toHaveLength(PASS_LABELS.length);
  });

  it('names no failed pass when every pass finished', async () => {
    const events = await run(4);
    expect(done(events)).not.toHaveProperty('failedPasses');
    expect(events.some((e) => e.failure !== undefined)).toBe(false);
  });

  it('goes on at the default cap when the setting cannot be read (S1.P14)', async () => {
    await run(null);
    expect(peak).toBe(4);
  });

  it('runs strictly one at a time at a cap of 1', async () => {
    await run(1);
    expect(peak).toBe(1);
    expect(passCalls).toBe(PASS_LABELS.length);
  });

  it('never opens more calls than there are passes', async () => {
    await run(16);
    expect(peak).toBe(PASS_LABELS.length);
  });

  it('returns suggestions in the fixed pass order although the passes finish out of order', async () => {
    const events = await run(9);

    // With every pass in flight together, they complete in reverse.
    const completedOrder = events
      .filter((e) => e.type === 'substep_complete')
      .map((e) => e.subStep?.index);
    expect(completedOrder).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1]);

    // Call n was made for pass n, so the final list reads 1..9.
    expect(done(events)?.suggestions?.map((s) => s.proposedValue)).toEqual(
      PASS_LABELS.map((_, i) => `from call ${i + 1}`),
    );
    const generating = events.find((e) => e.type === 'step_complete' && e.step === 'generating');
    expect(generating?.suggestions).toEqual(done(events)?.suggestions);
  });

  it('labels every start and completion with its place in the fixed order', async () => {
    const events = await run(4);
    const starts = events.filter((e) => e.type === 'substep_start').map((e) => e.subStep);
    expect(starts.map((s) => s?.label)).toEqual(PASS_LABELS);
    expect(starts.map((s) => s?.index)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(starts.every((s) => s?.total === PASS_LABELS.length)).toBe(true);

    const completions = events.filter((e) => e.type === 'substep_complete');
    expect(completions).toHaveLength(PASS_LABELS.length);
    expect(completions.map((e) => e.subStep?.index).sort()).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('a pass that fails costs only its own suggestions', async () => {
    failPassNumber = 3;
    const events = await run(4);
    const suggestions = done(events)?.suggestions ?? [];
    expect(suggestions.map((s) => s.proposedValue)).toEqual(
      [1, 2, 4, 5, 6, 7, 8, 9].map((n) => `from call ${n}`),
    );
    const failed = events.find((e) => e.type === 'substep_complete' && e.subStep?.index === 3);
    expect(failed?.partialSuggestions).toEqual([]);
    expect(failed?.failure).toBe('rate limited');
    expect(events.filter((e) => e.type === 'substep_complete' && e.failure !== undefined)).toHaveLength(1);
    expect(events.at(-1)?.type).toBe('done');
    expect(done(events)?.failedPasses).toEqual([{ label: PASS_LABELS[2], error: 'rate limited' }]);
  });
});
