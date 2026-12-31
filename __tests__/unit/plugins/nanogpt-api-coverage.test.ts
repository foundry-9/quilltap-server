/**
 * NanoGPT API surface the plugin picked up in 1.2.26:
 *
 *   1. Native web search — `web_search` rides only when the host asks for it,
 *      and the two profile option keys that shape it never leak into the body.
 *   2. Sampling controls — the documented extras travel verbatim; a blank
 *      editor value is omitted.
 *   3. Catalog pricing — `pricing.prompt` / `pricing.completion` (USD per
 *      million tokens) become `ModelInfo.pricing`; anything partial is unknown.
 *   4. Key validation — NanoGPT's model listing answers 200 for any key, so a
 *      key is checked against a route that reads it.
 *   5. Image quality — sent only for a model whose catalog entry lists the tier.
 */

import { NanoGPTProvider, buildWebSearchOption } from '@/plugins/dist/qtap-plugin-nanogpt/provider';
import { plugin } from '@/plugins/dist/qtap-plugin-nanogpt/index';
import { mapNanoGPTEntry } from '@/plugins/dist/qtap-plugin-nanogpt/model-catalog';
import { validateNanoGPTApiKey } from '@/plugins/dist/qtap-plugin-nanogpt/api-key';
import { qualityTiers } from '@/plugins/dist/qtap-plugin-nanogpt/image-provider';
import { NANOGPT_BASE_URL } from '@/plugins/dist/qtap-plugin-nanogpt/models';
import { moderationPlugin } from '@/plugins/dist/qtap-plugin-nanogpt/moderation-provider';

jest.mock('openai', () => {
  const create = jest.fn();
  return {
    __esModule: true,
    default: jest.fn().mockImplementation(() => ({
      chat: { completions: { create } },
      models: { list: jest.fn() },
    })),
  };
});

import OpenAI from 'openai';

function mockChat(): jest.Mock {
  const create = jest.fn().mockResolvedValue({
    choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
  (OpenAI as unknown as jest.Mock).mockImplementation(() => ({
    chat: { completions: { create } },
    models: { list: jest.fn() },
  }));
  return create;
}

async function sentBody(params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const create = mockChat();
  await new NanoGPTProvider().sendMessage(
    { model: 'openai/gpt-5-mini', messages: [{ role: 'user', content: 'hi' }], ...params } as never,
    'test-key'
  );
  return create.mock.calls[0][0];
}

const originalFetch = global.fetch;
let fetchMock: jest.Mock;

function respond(status: number, body: unknown = {}): void {
  fetchMock.mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    statusText: 'status text',
    json: async () => body,
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  fetchMock = jest.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
});

afterAll(() => {
  global.fetch = originalFetch;
});

describe('NanoGPT web search', () => {
  it('declares the capability on the plugin and the provider', () => {
    expect(plugin.text?.capabilities.webSearch).toBe(true);
    expect(new NanoGPTProvider().supportsWebSearch).toBe(true);
  });

  it('sends no web_search unless the host asks for it', async () => {
    const body = await sentBody({ profileParameters: { webSearchProvider: 'tavily', webSearchDepth: 'deep' } });
    expect(body).not.toHaveProperty('web_search');
    expect(body).not.toHaveProperty('webSearchProvider');
    expect(body).not.toHaveProperty('webSearchDepth');
  });

  it('sends the bare switch when the profile names no engine', async () => {
    const body = await sentBody({ webSearchEnabled: true });
    expect(body.web_search).toEqual({ enabled: true });
  });

  it('carries the engine and depth, and keeps the option keys out of the body', async () => {
    const body = await sentBody({
      webSearchEnabled: true,
      profileParameters: { webSearchProvider: 'tavily', webSearchDepth: 'deep' },
    });
    expect(body.web_search).toEqual({ enabled: true, provider: 'tavily', depth: 'deep' });
    expect(body).not.toHaveProperty('webSearchProvider');
    expect(body).not.toHaveProperty('webSearchDepth');
  });

  it('asks for a deep search only of an engine that has one', () => {
    expect(buildWebSearchOption({ webSearchDepth: 'deep' })).toEqual({ enabled: true, depth: 'deep' });
    expect(buildWebSearchOption({ webSearchProvider: 'kagi', webSearchDepth: 'deep' })).toEqual({
      enabled: true,
      provider: 'kagi',
    });
    expect(buildWebSearchOption({ webSearchProvider: 'native', webSearchDepth: 'deep' })).toEqual({
      enabled: true,
      provider: 'native',
    });
  });

  it('drops an engine the editor does not offer', () => {
    expect(buildWebSearchOption({ webSearchProvider: 'altavista' })).toEqual({ enabled: true });
  });

  it('offers exactly the engines the request builder accepts', () => {
    const field = plugin.text
      ?.getProviderOptionsSchema?.()
      ?.groups.flatMap((g) => g.fields)
      .find((f) => f.key === 'webSearchProvider');
    expect(field?.enumValues?.length).toBeGreaterThan(1);
    for (const { value } of field?.enumValues ?? []) {
      if (value === '') continue;
      expect(buildWebSearchOption({ webSearchProvider: value }).provider).toBe(value);
    }
  });
});

describe('NanoGPT sampling controls', () => {
  it('forwards the documented extras and omits blanks', async () => {
    const body = await sentBody({
      profileParameters: { repetition_penalty: 1.1, top_k: 40, min_p: 0.05, seed: 7, frequency_penalty: '' },
    });
    expect(body).toMatchObject({ repetition_penalty: 1.1, top_k: 40, min_p: 0.05, seed: 7 });
    expect(body).not.toHaveProperty('frequency_penalty');
  });

  it('offers a field for every sampling key it forwards', () => {
    const keys = plugin.text?.getProviderOptionsSchema?.()?.groups.flatMap((g) => g.fields).map((f) => f.key) ?? [];
    for (const key of ['repetition_penalty', 'frequency_penalty', 'presence_penalty', 'top_k', 'min_p', 'seed']) {
      expect(keys).toContain(key);
    }
  });
});

describe('NanoGPT catalog pricing', () => {
  it('maps per-million prompt and completion prices', () => {
    const info = mapNanoGPTEntry({
      id: 'anthropic/claude-sonnet-5.5',
      pricing: { prompt: 2, completion: 10, unit: 'per_million_tokens' },
    });
    expect(info.pricing).toEqual({ input: 2, output: 10 });
  });

  it('keeps a free model free rather than unknown', () => {
    expect(mapNanoGPTEntry({ id: 'free', pricing: { prompt: 0, completion: 0 } }).pricing).toEqual({
      input: 0,
      output: 0,
    });
  });

  it('leaves pricing unknown when a side is missing or the unit is unfamiliar', () => {
    expect(mapNanoGPTEntry({ id: 'a' }).pricing).toBeUndefined();
    expect(mapNanoGPTEntry({ id: 'b', pricing: { prompt: 1 } }).pricing).toBeUndefined();
    expect(mapNanoGPTEntry({ id: 'c', pricing: { prompt: 1, completion: null } }).pricing).toBeUndefined();
    expect(
      mapNanoGPTEntry({ id: 'd', pricing: { prompt: 1, completion: 2, unit: 'per_request' } }).pricing
    ).toBeUndefined();
  });
});

describe('NanoGPT key validation', () => {
  it('asks the usage route on the direct API host', async () => {
    respond(200);
    await expect(validateNanoGPTApiKey('key')).resolves.toBe(true);
    expect(NANOGPT_BASE_URL).toBe('https://api.nano-gpt.com/api/v1');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.nano-gpt.com/api/v1/usage');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer key');
  });

  it('rejects a key NanoGPT turns away, through the provider and the plugin', async () => {
    respond(401);
    await expect(validateNanoGPTApiKey('bad')).resolves.toBe(false);
    await expect(new NanoGPTProvider().validateApiKey('bad')).resolves.toBe(false);
    await expect(plugin.validateApiKey?.('bad')).resolves.toBe(false);
  });

  it('does not fail a key over a rate limit or an outage', async () => {
    respond(429);
    await expect(validateNanoGPTApiKey('key')).resolves.toBe(true);
    respond(503);
    await expect(validateNanoGPTApiKey('key')).resolves.toBe(true);
  });

  it('fails an empty key without a request, and an unreachable NanoGPT', async () => {
    await expect(validateNanoGPTApiKey('')).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockRejectedValue(new Error('offline'));
    await expect(validateNanoGPTApiKey('key')).resolves.toBe(false);
  });

  it('bounds the check with a deadline, and honours a profile Base URL', async () => {
    respond(200);
    await validateNanoGPTApiKey('key', 'https://proxy.example/v1/');
    expect(fetchMock.mock.calls[0][0]).toBe('https://proxy.example/v1/usage');
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
  });
});

describe('NanoGPT image quality tiers', () => {
  it('reads both shapes the catalog uses', () => {
    expect(qualityTiers({ id: 'a', supported_parameters: { quality: ['low', 'high'] } })).toEqual(['low', 'high']);
    expect(
      qualityTiers({ id: 'b', supported_parameters: { quality: { values: ['low', 'medium'], default: 'medium' } } })
    ).toEqual(['low', 'medium']);
  });

  it('is empty for a model that lists none', () => {
    expect(qualityTiers(undefined)).toEqual([]);
    expect(qualityTiers({ id: 'c', supported_parameters: { resolutions: ['1024x1024'] } })).toEqual([]);
  });
});

describe('NanoGPT moderation', () => {
  const answer = (body: unknown, status = 200) =>
    fetchMock.mockResolvedValue({
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    });

  it('posts the content to the moderations route and maps categories with scores', async () => {
    answer({
      id: 'modr_1',
      model: 'some-moderation-model',
      results: [{
        flagged: true,
        categories: { sexual: true, violence: false },
        category_scores: { sexual: 0.92, violence: 0.03 },
      }],
    });

    const result = await moderationPlugin.moderate('some text', 'key');

    expect(fetchMock.mock.calls[0][0]).toBe('https://api.nano-gpt.com/api/v1/moderations');
    expect(fetchMock.mock.calls[0][1].method).toBe('POST');
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer key');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ input: 'some text' });
    expect(result.flagged).toBe(true);
    expect(result.categories).toEqual([
      { category: 'sexual', flagged: true, score: 0.92 },
      { category: 'violence', flagged: false, score: 0.03 },
    ]);
  });

  it('scores a category by its flag when the model sends no scores', async () => {
    answer({ results: [{ flagged: true, categories: { hate: true, violence: false } }] });
    const result = await moderationPlugin.moderate('text', 'key');
    expect(result.categories).toEqual([
      { category: 'hate', flagged: true, score: 1 },
      { category: 'violence', flagged: false, score: 0 },
    ]);
  });

  it.each([[{ results: [] }], [{}], [{ results: [{}] }], [{ results: [{ categories: {} }] }], [{ results: [{ flagged: 'maybe' }] }]])('throws when the answer holds no result, which is not a clean one: %j', async (body) => {
    answer(body);
    await expect(moderationPlugin.moderate('text', 'key')).rejects.toThrow('NanoGPT moderation returned no result');
  });

  it('reads a flag written as text, and one that is missing by its categories', async () => {
    answer({ results: [{ flagged: 'true' }] });
    await expect(moderationPlugin.moderate('text', 'key')).resolves.toEqual({ flagged: true, categories: [] });

    answer({ results: [{ categories: { hate: true } }] });
    await expect(moderationPlugin.moderate('text', 'key')).resolves.toEqual({
      flagged: true, categories: [{ category: 'hate', flagged: true, score: 1 }],
    });
  });

  it('throws on an API error', async () => {
    answer({ error: { message: 'Insufficient balance' } }, 402);
    await expect(moderationPlugin.moderate('text', 'key')).rejects.toThrow('402');
  });

  it('bounds the call with a deadline and says so when it passes', async () => {
    answer({ results: [{ flagged: false }] });
    await moderationPlugin.moderate('text', 'key', 'https://proxy.example/v1/');
    expect(fetchMock.mock.calls[0][0]).toBe('https://proxy.example/v1/moderations');
    expect(fetchMock.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);

    fetchMock.mockRejectedValue(new DOMException('The operation was aborted due to timeout', 'TimeoutError'));
    await expect(moderationPlugin.moderate('text', 'key')).rejects.toThrow(
      'NanoGPT moderation did not answer within 15 seconds'
    );
  });

  it('is named for the NanoGPT connection profiles whose key it borrows', () => {
    expect(moderationPlugin.metadata.providerName).toBe('NANOGPT');
  });
});
