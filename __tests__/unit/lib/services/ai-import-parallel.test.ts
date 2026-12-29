/**
 * runAIImportStreaming — the content steps run side by side.
 *
 * Character Basics must finish first (every later step needs the name). The
 * steps after it read the source and the name and nothing of one another, so
 * they run together, capped by the instance's character-generation setting,
 * and assembly waits for all of them.
 */

import { runAIImportStreaming } from '@/lib/services/ai-import.service';
import type { AIImportProgressEvent } from '@/lib/services/ai-import.service';
import { createLLMProvider } from '@/lib/llm';
import { isPluginSystemInitialized } from '@/lib/startup';
import { providerRegistry } from '@/lib/plugins/provider-registry';
import { getCharacterGenerationSettings } from '@/lib/instance-settings';
import { readError } from '@/__tests__/helpers/sqlite-fault';
import { streamingProvider } from '@/__tests__/helpers/cheap-llm-stream';
import type { RepositoryContainer } from '@/lib/repositories/factory';

jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }));
jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(() => Promise.resolve(null)) }));
jest.mock('@/lib/startup', () => ({ initializePlugins: jest.fn(), isPluginSystemInitialized: jest.fn() }));
jest.mock('@/lib/plugins/provider-registry', () => ({ providerRegistry: { isInitialized: jest.fn() } }));
jest.mock('@/lib/services/file-content-extractor', () => ({ extractFileContent: jest.fn() }));
jest.mock('@/lib/instance-settings', () => ({ getCharacterGenerationSettings: jest.fn() }));
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

const USER_ID = 'user-1';
const PROFILE_ID = 'profile-1';

const CONTENT_STEPS = [
  'first_message',
  'system_prompts',
  'physical_descriptions',
  'wardrobe_items',
  'pronouns',
  'memories',
  'chats',
];

function makeRepos() {
  return {
    connections: {
      findById: jest.fn().mockResolvedValue({ id: PROFILE_ID, userId: USER_ID, provider: 'TEST', modelName: 'm' }),
    },
  } as unknown as RepositoryContainer;
}

describe('runAIImportStreaming — parallel content steps', () => {
  let inFlight: number;
  let peak: number;
  let calls: number;
  /** In-flight count seen by the Character Basics call when it started and finished. */
  let basicsCompany: number[];

  beforeEach(() => {
    inFlight = 0;
    peak = 0;
    calls = 0;
    basicsCompany = [];

    const sendMessage = jest.fn(async () => {
      const n = ++calls;
      inFlight++;
      peak = Math.max(peak, inFlight);
      try {
        if (n === 1) {
          basicsCompany.push(inFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          basicsCompany.push(inFlight);
          return { content: JSON.stringify({ name: 'Ada Marsh' }), finishReason: 'stop' };
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { content: '{}', finishReason: 'stop' };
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
    const events: AIImportProgressEvent[] = [];
    await runAIImportStreaming(
      {
        profileId: PROFILE_ID,
        sourceFileIds: [],
        sourceText: 'Ada Marsh keeps a bookshop in Bath.',
        includeMemories: true,
        includeChats: true,
      } as never,
      USER_ID,
      makeRepos(),
      (e) => events.push(e),
    );
    return events;
  }

  const indexOfEvent = (events: AIImportProgressEvent[], type: string, step: string) =>
    events.findIndex((e) => e.type === type && e.step === step);

  it('runs Character Basics alone, then the content steps up to the cap', async () => {
    await run(4);
    expect(basicsCompany).toEqual([1, 1]);
    expect(peak).toBe(4);
    expect(calls).toBe(1 + CONTENT_STEPS.length);
  });

  it('goes on at the default cap when the setting cannot be read (S1.P14)', async () => {
    await run(null);
    expect(peak).toBe(4);
  });

  it('runs strictly one at a time at a cap of 1', async () => {
    await run(1);
    expect(peak).toBe(1);
    expect(calls).toBe(1 + CONTENT_STEPS.length);
  });

  it('never opens more calls than there are content steps', async () => {
    await run(16);
    expect(peak).toBe(CONTENT_STEPS.length);
  });

  it('starts every content step after basics and settles each before assembly', async () => {
    const events = await run(4);
    const basicsDone = indexOfEvent(events, 'step_complete', 'character_basics');
    const assemblyStart = indexOfEvent(events, 'step_start', 'assembly');
    expect(basicsDone).toBeGreaterThan(-1);
    expect(assemblyStart).toBeGreaterThan(basicsDone);

    for (const step of CONTENT_STEPS) {
      const started = indexOfEvent(events, 'step_start', step);
      const settled = events.findIndex(
        (e) => (e.type === 'step_complete' || e.type === 'step_error') && e.step === step,
      );
      expect(started).toBeGreaterThan(basicsDone);
      expect(settled).toBeGreaterThan(started);
      expect(settled).toBeLessThan(assemblyStart);
    }
  });

  it('shows several steps in progress at once', async () => {
    const events = await run(4);
    // Four step_start events arrive before any content step settles.
    const firstSettled = events.findIndex(
      (e) => (e.type === 'step_complete' || e.type === 'step_error') && CONTENT_STEPS.includes(e.step as string),
    );
    const startedBefore = events
      .slice(0, firstSettled)
      .filter((e) => e.type === 'step_start' && CONTENT_STEPS.includes(e.step as string));
    expect(startedBefore).toHaveLength(4);
  });

  it('marks the example chat failed when the model wrote no usable line of it', async () => {
    const events = await run(4);
    expect(indexOfEvent(events, 'step_complete', 'chats')).toBe(-1);
    expect(indexOfEvent(events, 'step_error', 'chats')).toBeGreaterThan(-1);
    const done = events.find((e) => e.type === 'done')!;
    expect(done.errors).toHaveProperty('chats');
    expect(done.stepResults?.chats).toBeUndefined();
  });
});
