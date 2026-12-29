/**
 * The AI Wizard — field calls run side by side.
 *
 * The name must finish first (every other field's context carries it). The
 * fields after it read the context and nothing of one another, so their calls
 * run together, capped by the instance's character-generation setting. The
 * physical description is six calls, each counted against the cap.
 */

import {
  FIELD_PROMPTS,
  HEAD_AND_SHOULDERS_PHYSICAL_PROMPT,
  runCharacterWizard,
  runCharacterWizardStreaming,
  type WizardProgressEvent,
  type WizardRequest,
} from '@/lib/services/character-wizard.service';
import { WARDROBE_ITEMS_GENERATION_PROMPT } from '@/lib/wardrobe/generated-items';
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
const PHYSICAL_VARIANTS = 6;

/** Fields after the name, in request order. Each is one call but the physical description. */
const FIELDS = ['identity', 'description', 'personality', 'physicalDescription', 'wardrobeItems', 'properties'];
const FIELD_CALLS = FIELDS.length - 1 + PHYSICAL_VARIANTS;

function makeRepos() {
  return {
    connections: {
      findById: jest.fn().mockResolvedValue({ id: PROFILE_ID, userId: USER_ID, provider: 'TEST', modelName: 'm' }),
    },
    characters: { findById: jest.fn() },
  } as unknown as RepositoryContainer;
}

function makeRequest(fieldsToGenerate: string[]): WizardRequest {
  return {
    primaryProfileId: PROFILE_ID,
    sourceType: 'skip',
    characterName: '',
    existingData: {},
    background: 'A bookseller in Bath.',
    fieldsToGenerate,
  } as unknown as WizardRequest;
}

describe('the AI Wizard — parallel field calls', () => {
  let inFlight: number;
  let peak: number;
  let calls: number;
  /** In-flight count seen by the name call when it started and finished. */
  let nameCompany: number[];
  /** A call with this user prompt fails. */
  let failOn: string | null;

  beforeEach(() => {
    inFlight = 0;
    peak = 0;
    calls = 0;
    nameCompany = [];
    failOn = null;

    const sendMessage = jest.fn(async (params: { messages: Array<{ role: string; content: string }> }) => {
      const prompt = params.messages[1].content;
      calls++;
      inFlight++;
      peak = Math.max(peak, inFlight);
      try {
        if (prompt === FIELD_PROMPTS.name) {
          nameCompany.push(inFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          nameCompany.push(inFlight);
          return { content: 'Ada Marsh', finishReason: 'stop' };
        }
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (prompt === failOn) throw new Error('rate limited');
        // Valid for the JSON fields (wardrobe, properties) and harmless as prose.
        return { content: '[]', finishReason: 'stop' };
      } finally {
        inFlight--;
      }
    });
    jest.mocked(createLLMProvider).mockResolvedValue(streamingProvider(sendMessage) as never);
    jest.mocked(isPluginSystemInitialized).mockReturnValue(true);
    jest.mocked(providerRegistry.isInitialized).mockReturnValue(true);
  });

  async function runStreaming(maxParallelCalls: number | null, fields: string[] = ['name', ...FIELDS]) {
    if (maxParallelCalls === null) jest.mocked(getCharacterGenerationSettings).mockRejectedValue(readError('instance_settings'));
    else jest.mocked(getCharacterGenerationSettings).mockResolvedValue({ maxParallelCalls });
    const events: WizardProgressEvent[] = [];
    await runCharacterWizardStreaming(makeRequest(fields), USER_ID, makeRepos(), (e) => events.push(e));
    return events;
  }

  const settledIndex = (events: WizardProgressEvent[], field: string) =>
    events.findIndex((e) => (e.type === 'field_complete' || e.type === 'field_error') && e.field === field);
  const count = (events: WizardProgressEvent[], type: string, field: string) =>
    events.filter((e) => e.type === type && e.field === field).length;

  it('runs the name alone, then the field calls up to the cap', async () => {
    await runStreaming(4);
    expect(nameCompany).toEqual([1, 1]);
    expect(peak).toBe(4);
    expect(calls).toBe(1 + FIELD_CALLS);
  });

  it('goes on at the default cap when the setting cannot be read (S1.P14)', async () => {
    await runStreaming(null);
    expect(peak).toBe(4);
  });

  it('runs strictly one at a time at a cap of 1', async () => {
    await runStreaming(1);
    expect(peak).toBe(1);
    expect(calls).toBe(1 + FIELD_CALLS);
  });

  it('counts each physical description variant against the cap', async () => {
    await runStreaming(16, ['physicalDescription']);
    expect(calls).toBe(PHYSICAL_VARIANTS);
    expect(peak).toBe(PHYSICAL_VARIANTS);

    peak = 0;
    await runStreaming(2, ['physicalDescription']);
    expect(peak).toBe(2);
  });

  it('starts every field after the name, once, and settles each before done', async () => {
    const events = await runStreaming(4);
    const nameDone = settledIndex(events, 'name');
    const done = events.findIndex((e) => e.type === 'done');
    expect(nameDone).toBeGreaterThan(-1);
    expect(done).toBe(events.length - 1);

    for (const field of FIELDS) {
      const started = events.findIndex((e) => e.type === 'field_start' && e.field === field);
      expect(started).toBeGreaterThan(nameDone);
      expect(settledIndex(events, field)).toBeGreaterThan(started);
      expect(count(events, 'field_start', field)).toBe(1);
      expect(count(events, 'field_complete', field)).toBe(1);
    }
  });

  it('shows several fields in progress at once', async () => {
    const events = await runStreaming(4);
    const firstSettled = events.findIndex(
      (e) => (e.type === 'field_complete' || e.type === 'field_error') && FIELDS.includes(e.field as string),
    );
    const startedBefore = events
      .slice(0, firstSettled)
      .filter((e) => e.type === 'field_start' && FIELDS.includes(e.field as string));
    expect(startedBefore.length).toBeGreaterThan(1);
  });

  it('returns the fields in the order requested, whichever finished first', async () => {
    const events = await runStreaming(4);
    const done = events[events.length - 1];
    expect(Object.keys(done.fullContent as object)).toEqual(['name', ...FIELDS]);
    expect(done.errors).toBeUndefined();
  });

  it('a failed field costs only itself', async () => {
    failOn = WARDROBE_ITEMS_GENERATION_PROMPT;
    const events = await runStreaming(4);
    const done = events[events.length - 1];
    expect(done.errors).toEqual({ wardrobeItems: 'rate limited' });
    expect(Object.keys(done.fullContent as object)).toEqual(
      ['name', ...FIELDS].filter((field) => field !== 'wardrobeItems'),
    );
    expect(count(events, 'field_error', 'wardrobeItems')).toBe(1);
    expect(count(events, 'field_complete', 'wardrobeItems')).toBe(0);
    expect(calls).toBe(1 + FIELD_CALLS);
  });

  it('fails the physical description once and skips its variants not yet started', async () => {
    failOn = HEAD_AND_SHOULDERS_PHYSICAL_PROMPT;
    const events = await runStreaming(1, ['physicalDescription', 'identity']);
    const done = events[events.length - 1];
    expect(count(events, 'field_error', 'physicalDescription')).toBe(1);
    expect(count(events, 'field_complete', 'physicalDescription')).toBe(0);
    expect(Object.keys(done.fullContent as object)).toEqual(['identity']);
    expect(done.errors).toEqual({ physicalDescription: 'rate limited' });
    // One variant ran and failed; the other five were skipped; identity ran.
    expect(calls).toBe(2);
  });

  it('the non-streaming run uses the same pool', async () => {
    jest.mocked(getCharacterGenerationSettings).mockResolvedValue({ maxParallelCalls: 3 });
    const result = await runCharacterWizard(makeRequest(['name', ...FIELDS]), USER_ID, makeRepos());
    expect(nameCompany).toEqual([1, 1]);
    expect(peak).toBe(3);
    expect(calls).toBe(1 + FIELD_CALLS);
    expect(Object.keys(result.generated)).toEqual(['name', ...FIELDS]);
    expect(result.errors).toBeUndefined();
  });

  it('the non-streaming run reports a failed field in errors and throws a fatal one', async () => {
    jest.mocked(getCharacterGenerationSettings).mockResolvedValue({ maxParallelCalls: 2 });
    failOn = FIELD_PROMPTS.description;
    const result = await runCharacterWizard(makeRequest(['identity', 'description']), USER_ID, makeRepos());
    expect(result.success).toBe(true);
    expect(Object.keys(result.generated)).toEqual(['identity']);
    expect(Object.keys(result.errors ?? {})).toEqual(['description']);

    const repos = makeRepos();
    jest.mocked(repos.connections.findById).mockResolvedValue(null);
    await expect(runCharacterWizard(makeRequest(['identity']), USER_ID, repos)).rejects.toThrow('Primary profile not found');
  });
});
