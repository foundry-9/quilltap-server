/**
 * Tests for the output-token ceiling learned from providers and applied to
 * every text provider the registry creates.
 */

jest.mock('@/lib/logger', () => {
  const noop = { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...noop, child: () => noop } };
});

const mockPlugins: Array<{ manifest: { providerConfig?: { providerName: string; maxOutputTokens?: number } } }> = [];
jest.mock('@/lib/plugins/registry', () => ({
  getPluginsByCapability: () => mockPlugins,
}));

const mockLookupLiveModelEntry = jest.fn();
jest.mock('@/lib/llm/model-catalog', () => ({
  lookupLiveModelEntry: (...args: unknown[]) => mockLookupLiveModelEntry(...args),
}));

import {
  clearOutputCeilingCache,
  resolveOutputCeiling,
  withOutputCeiling,
  roomForOutput,
  estimateInputTokens,
  FAILED_LOOKUP_RETRY_MS,
  LOCAL_FAILED_LOOKUP_RETRY_MS,
  LEARNED_LIMITS_TTL_MS,
  LOCAL_LEARNED_LIMITS_TTL_MS,
  CATALOG_LOOKUP_TIMEOUT_MS,
  CONTEXT_MARGIN_MIN_TOKENS,
  MIN_OUTPUT_ROOM_TOKENS,
} from '@/lib/llm/output-ceiling';
import type { LLMParams, TextProvider } from '@quilltap/plugin-sdk';
import { scanBundledLocalProviders } from '../../../helpers/bundled-local-providers';

function params(maxTokens?: number): LLMParams {
  return { messages: [{ role: 'user', content: 'hi' }], model: 'glm-5.3-flash', maxTokens } as LLMParams;
}

function fakeProvider() {
  const sendMessage = jest.fn(async (_p: LLMParams) => ({ content: 'ok' }));
  const streamMessage = jest.fn(async function* (_p: LLMParams) { yield { content: 'a' }; });
  const provider = {
    sendMessage,
    streamMessage,
    validateApiKey: jest.fn(async () => true),
    getAvailableModels: jest.fn(async () => ['glm-5.3-flash']),
  } as unknown as TextProvider;
  return { provider, sendMessage, streamMessage };
}

// Which providers run locally is read from the scanned plugin manifests;
// this file scans none, so it is told what the bundled ones declare.
beforeAll(() => {
  scanBundledLocalProviders();
});

beforeEach(() => {
  clearOutputCeilingCache();
  mockPlugins.length = 0;
  mockLookupLiveModelEntry.mockReset();
  mockLookupLiveModelEntry.mockResolvedValue(null);
});

describe('resolveOutputCeiling', () => {
  it('uses the ceiling the manifest declares when there is no catalog', async () => {
    mockPlugins.push({ manifest: { providerConfig: { providerName: 'Z_AI', maxOutputTokens: 131072 } } });
    await expect(resolveOutputCeiling('Z_AI', 'glm-5.3-flash', 'key')).resolves.toBe(131072);
  });

  it('takes the lower of the catalog limit and the declared ceiling', async () => {
    mockPlugins.push({ manifest: { providerConfig: { providerName: 'Z_AI', maxOutputTokens: 131072 } } });
    mockLookupLiveModelEntry.mockResolvedValue({ id: 'glm-5.3-flash', name: 'x', maxOutputTokens: 65536 });
    await expect(resolveOutputCeiling('Z_AI', 'glm-5.3-flash', 'key')).resolves.toBe(65536);
  });

  it('is null when the provider says nothing', async () => {
    await expect(resolveOutputCeiling('OPENAI', 'gpt-5', 'key')).resolves.toBeNull();
  });

  it('asks the catalog once while what it learned is fresh', async () => {
    mockLookupLiveModelEntry.mockResolvedValue({ id: 'm', name: 'm', maxOutputTokens: 8000 });
    await resolveOutputCeiling('NANOGPT', 'm', 'key');
    await resolveOutputCeiling('NANOGPT', 'm', 'key');
    await Promise.all([resolveOutputCeiling('NANOGPT', 'm', 'key'), resolveOutputCeiling('NANOGPT', 'm', 'key')]);
    expect(mockLookupLiveModelEntry).toHaveBeenCalledTimes(1);
  });

  it('retries a failed catalog read only after the retry window', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    mockLookupLiveModelEntry.mockRejectedValueOnce(new Error('offline'));
    mockLookupLiveModelEntry.mockResolvedValueOnce({ id: 'm', name: 'm', maxOutputTokens: 8000 });

    await expect(resolveOutputCeiling('NANOGPT', 'm', 'key')).resolves.toBeNull();
    await expect(resolveOutputCeiling('NANOGPT', 'm', 'key')).resolves.toBeNull();
    expect(mockLookupLiveModelEntry).toHaveBeenCalledTimes(1);

    now.mockReturnValue(1_000_000 + FAILED_LOOKUP_RETRY_MS + 1);
    await expect(resolveOutputCeiling('NANOGPT', 'm', 'key')).resolves.toBe(8000);
    expect(mockLookupLiveModelEntry).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });

  // #993: a local server is often started after Quilltap.
  it('retries a local server that did not answer sooner than a hosted provider', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    mockLookupLiveModelEntry.mockRejectedValue(new Error('connection refused'));
    for (const provider of ['LLAMA_CPP', 'NANOGPT']) await resolveOutputCeiling(provider, 'm', '');
    expect(mockLookupLiveModelEntry).toHaveBeenCalledTimes(2);

    now.mockReturnValue(1_000_000 + LOCAL_FAILED_LOOKUP_RETRY_MS + 1);
    for (const provider of ['LLAMA_CPP', 'NANOGPT']) await resolveOutputCeiling(provider, 'm', '');
    expect(mockLookupLiveModelEntry).toHaveBeenCalledTimes(3);
    expect(mockLookupLiveModelEntry.mock.calls[2][0].provider).toBe('LLAMA_CPP');
    now.mockRestore();
  });

  // #444: a local server restarted with a bigger -c must not stay clamped to
  // the old window until Quilltap restarts.
  it('looks a local server up again after the short local window, with a fresh catalog', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(5_000_000);
    mockLookupLiveModelEntry.mockResolvedValueOnce({ id: 'g', name: 'g', contextWindow: 4096 });
    mockLookupLiveModelEntry.mockResolvedValueOnce({ id: 'g', name: 'g', contextWindow: 32768 });
    const { provider, sendMessage } = fakeProvider();
    const wrapped = withOutputCeiling('LLAMA_CPP', 'http://localhost:8080', provider);
    const ask = { ...params(16000), model: 'g' } as LLMParams;

    await wrapped.sendMessage(ask, '');
    expect(sendMessage.mock.calls[0][0].maxTokens).toBeLessThan(4096);
    expect(mockLookupLiveModelEntry.mock.calls[0][1]).toEqual({
      timeoutMs: CATALOG_LOOKUP_TIMEOUT_MS,
      maxAgeMs: LOCAL_LEARNED_LIMITS_TTL_MS,
    });

    now.mockReturnValue(5_000_000 + LOCAL_LEARNED_LIMITS_TTL_MS - 1);
    await wrapped.sendMessage(ask, '');
    expect(mockLookupLiveModelEntry).toHaveBeenCalledTimes(1);

    now.mockReturnValue(5_000_000 + LOCAL_LEARNED_LIMITS_TTL_MS + 1);
    await wrapped.sendMessage(ask, '');
    expect(mockLookupLiveModelEntry).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[2][0].maxTokens).toBe(16000);
    now.mockRestore();
  });

  it('keeps a hosted provider\'s limits for the longer window', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(9_000_000);
    mockLookupLiveModelEntry.mockResolvedValue({ id: 'm', name: 'm', maxOutputTokens: 8000 });
    await resolveOutputCeiling('NANOGPT', 'm', 'key');
    expect(mockLookupLiveModelEntry.mock.calls[0][1]).toEqual({
      timeoutMs: CATALOG_LOOKUP_TIMEOUT_MS,
      maxAgeMs: LEARNED_LIMITS_TTL_MS,
    });

    now.mockReturnValue(9_000_000 + LOCAL_LEARNED_LIMITS_TTL_MS + 1);
    await resolveOutputCeiling('NANOGPT', 'm', 'key');
    expect(mockLookupLiveModelEntry).toHaveBeenCalledTimes(1);

    now.mockReturnValue(9_000_000 + LEARNED_LIMITS_TTL_MS + 1);
    await resolveOutputCeiling('NANOGPT', 'm', 'key');
    expect(mockLookupLiveModelEntry).toHaveBeenCalledTimes(2);
    now.mockRestore();
  });
});

describe('withOutputCeiling', () => {
  beforeEach(() => {
    mockPlugins.push({ manifest: { providerConfig: { providerName: 'Z_AI', maxOutputTokens: 131072 } } });
  });

  it('clamps sendMessage above the ceiling and leaves smaller requests alone', async () => {
    const { provider, sendMessage } = fakeProvider();
    const wrapped = withOutputCeiling('Z_AI', undefined, provider);

    await wrapped.sendMessage(params(132000), 'key');
    await wrapped.sendMessage(params(4000), 'key');
    await wrapped.sendMessage(params(undefined), 'key');

    expect(sendMessage.mock.calls.map(([p]) => p.maxTokens)).toEqual([131072, 4000, undefined]);
  });

  it('clamps streamMessage and still yields the stream', async () => {
    const { provider, streamMessage } = fakeProvider();
    const wrapped = withOutputCeiling('Z_AI', undefined, provider);

    const chunks = [];
    for await (const chunk of wrapped.streamMessage(params(943718), 'key')) chunks.push(chunk);

    expect(chunks).toEqual([{ content: 'a' }]);
    expect(streamMessage.mock.calls[0][0].maxTokens).toBe(131072);
  });

  it('leaves room in the context window for the input', async () => {
    // NanoGPT lists an output limit ten tokens short of the whole window.
    mockLookupLiveModelEntry.mockResolvedValue({
      id: 'abliterated-model', name: 'x', contextWindow: 262144, maxOutputTokens: 262134,
    });
    const { provider, sendMessage } = fakeProvider();
    const wrapped = withOutputCeiling('NANOGPT', undefined, provider);

    await wrapped.sendMessage(params(262134), 'key');
    await wrapped.sendMessage(params(4000), 'key');

    const [first, second] = sendMessage.mock.calls.map(([p]) => p.maxTokens as number);
    expect(first).toBe(roomForOutput(262144, params(262134)));
    expect(first).toBeLessThanOrEqual(262144 - CONTEXT_MARGIN_MIN_TOKENS);
    expect(second).toBe(4000);
  });

  it('counts messages, tools and attachments as input, and keeps a floor', () => {
    const big = {
      model: 'm',
      messages: [{ role: 'user', content: 'x'.repeat(40000), attachments: [{}] }],
      tools: [{ type: 'function', function: { name: 't', description: 'y'.repeat(4000) } }],
    } as unknown as LLMParams;
    const input = estimateInputTokens(big);
    expect(input).toBeGreaterThan(estimateInputTokens({ model: 'm', messages: big.messages } as LLMParams));
    expect(roomForOutput(100000, big)).toBe(100000 - input - Math.ceil(input * 0.1));
    expect(roomForOutput(2000, big)).toBe(MIN_OUTPUT_ROOM_TOKENS);
  });

  it('does not cap to a window the catalog does not state', async () => {
    mockLookupLiveModelEntry.mockResolvedValue({ id: 'm', name: 'm', maxOutputTokens: 500000 });
    const { provider, sendMessage } = fakeProvider();
    await withOutputCeiling('NANOGPT', undefined, provider).sendMessage(params(400000), 'key');
    expect(sendMessage.mock.calls[0][0].maxTokens).toBe(400000);
  });

  it('passes every other member through', async () => {
    const { provider } = fakeProvider();
    const wrapped = withOutputCeiling('Z_AI', undefined, provider);
    await expect(wrapped.getAvailableModels('key')).resolves.toEqual(['glm-5.3-flash']);
  });
});
