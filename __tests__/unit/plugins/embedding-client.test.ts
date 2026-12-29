/**
 * The SDK's shared embedding client, `createOpenAIStyleEmbeddingProvider`
 * (refactor-4-17-first-party-plugins.md §5.8, §7 Phase 9), and NanoGPT on it.
 *
 * Every request carries `Content-Type`, `Authorization` and the Quilltap
 * User-Agent and is bounded by the call-budget table; every vector is checked
 * for NaN and Infinity; a refusal is an error with the contract's code and
 * the message NanoGPT's own client gave ("NanoGPT embedding failed: …").
 */

import { PLUGIN_ERROR_CODES } from '@quilltap/plugin-sdk';
import { callBudgetMs, createOpenAIStyleEmbeddingProvider, getQuilltapUserAgent } from '@quilltap/plugin-sdk/runtime';
import { createNanoGPTEmbeddingProvider } from '@/plugins/dist/qtap-plugin-nanogpt/embedding-provider';
import { NANOGPT_BASE_URL, STATIC_EMBEDDING_MODELS } from '@/plugins/dist/qtap-plugin-nanogpt/models';

interface Sent {
  url: string;
  init: RequestInit;
}

let sent: Sent[];
let answer: (url: string) => Response | Promise<Response>;
let timeouts: number[];
const originalFetch = global.fetch;
const realTimeout = AbortSignal.timeout.bind(AbortSignal);

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, statusText: `S${status}`, headers: { 'content-type': 'application/json', ...headers } });
}

beforeEach(() => {
  sent = [];
  timeouts = [];
  answer = () => json(200, { data: [{ embedding: [0.1, 0.2, 0.3] }], usage: { prompt_tokens: 4, total_tokens: 4 } });
  global.fetch = jest.fn(async (input: unknown, init?: RequestInit) => {
    sent.push({ url: String(input), init: init ?? {} });
    return answer(String(input));
  }) as unknown as typeof fetch;
  jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    timeouts.push(ms);
    return realTimeout(ms);
  });
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

const client = (extra: Partial<Parameters<typeof createOpenAIStyleEmbeddingProvider>[0]> = {}) =>
  createOpenAIStyleEmbeddingProvider({
    providerName: 'Acme',
    pluginName: 'qtap-plugin-acme',
    baseUrl: 'https://embed.example.test/v1',
    ...extra,
  });

describe('requests', () => {
  it('sends the three headers, the model and the input, bounded by the embedding budget', async () => {
    await client().generateEmbedding('hello', 'embed-1', 'key-1');
    expect(sent[0].url).toBe('https://embed.example.test/v1/embeddings');
    expect(sent[0].init.method).toBe('POST');
    expect(sent[0].init.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: 'Bearer key-1',
      'User-Agent': getQuilltapUserAgent(),
    });
    expect(JSON.parse(String(sent[0].init.body))).toEqual({ model: 'embed-1', input: 'hello' });
    expect(sent[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(timeouts).toEqual([callBudgetMs('embedding')]);
    expect(callBudgetMs('embedding')).toBe(120_000);
  });

  it('sends the batch as one request with the same headers, and dimensions only when asked', async () => {
    answer = () => json(200, { data: [{ embedding: [1, 2] }, { embedding: [3, 4] }] });
    const results = await client().generateBatchEmbeddings!(['a', 'b'], 'embed-1', 'key-1', { dimensions: 2 });
    expect(JSON.parse(String(sent[0].init.body))).toEqual({ model: 'embed-1', input: ['a', 'b'], dimensions: 2 });
    expect((sent[0].init.headers as Record<string, string>)['User-Agent']).toBe(getQuilltapUserAgent());
    expect(results).toEqual([
      { embedding: [1, 2], model: 'embed-1', dimensions: 2, usage: undefined },
      { embedding: [3, 4], model: 'embed-1', dimensions: 2, usage: undefined },
    ]);
  });

  it('adds extra headers and takes another path', async () => {
    await client({ embeddingsPath: '/x/embed', extraHeaders: { 'X-Title': 'Quilltap' } }).generateEmbedding('hi', 'm', 'k');
    expect(sent[0].url).toBe('https://embed.example.test/v1/x/embed');
    expect((sent[0].init.headers as Record<string, string>)['X-Title']).toBe('Quilltap');
  });
});

describe('answers', () => {
  it('returns the vector, its length and the usage', async () => {
    await expect(client().generateEmbedding('hello', 'embed-1', 'k')).resolves.toEqual({
      embedding: [0.1, 0.2, 0.3],
      model: 'embed-1',
      dimensions: 3,
      usage: { promptTokens: 4, totalTokens: 4 },
    });
  });

  it('refuses a vector holding NaN or Infinity, or none at all', async () => {
    answer = () => new Response('{"data":[{"embedding":[0.1,1e999]}]}', { status: 200 });
    await expect(client().generateEmbedding('x', 'm', 'k')).rejects.toThrow('Acme returned a non-finite (NaN/Inf) embedding');
    answer = () => json(200, { data: [] });
    await expect(client().generateEmbedding('x', 'm', 'k')).rejects.toThrow('No embedding returned from Acme');
  });
});

describe('refusals carry the contract’s codes and the provider’s message', () => {
  it.each([
    [401, PLUGIN_ERROR_CODES.AUTH],
    [403, PLUGIN_ERROR_CODES.AUTH],
    [404, PLUGIN_ERROR_CODES.MODEL_NOT_FOUND],
    [429, PLUGIN_ERROR_CODES.RATE_LIMIT],
  ])('%i is %s', async (status, code) => {
    answer = () => json(status, { error: { message: 'nope' } });
    const error = (await client().generateEmbedding('x', 'm', 'k').catch((e: unknown) => e)) as Error & { code?: string };
    expect(error.message).toBe('Acme embedding failed: nope');
    expect(error.code).toBe(code);
  });

  it('reads Retry-After on a rate limit', async () => {
    answer = () => json(429, { error: { message: 'slow down' } }, { 'retry-after': '7' });
    const error = (await client().generateBatchEmbeddings!(['x'], 'm', 'k').catch((e: unknown) => e)) as Error & {
      code?: string;
      retryAfterMs?: number;
    };
    expect(error.message).toBe('Acme batch embedding failed: slow down');
    expect(error.retryAfterMs).toBe(7000);
  });

  it('gives any other status no code, and the status text when the body has no message', async () => {
    answer = () => new Response('not json', { status: 500, statusText: 'Internal Server Error' });
    const error = (await client().generateEmbedding('x', 'm', 'k').catch((e: unknown) => e)) as Error & { code?: string };
    expect(error.message).toBe('Acme embedding failed: Internal Server Error');
    expect(error.code).toBeUndefined();
  });

  it('calls a request that never reached the server NETWORK', async () => {
    answer = () => {
      throw new TypeError('fetch failed');
    };
    const error = (await client().generateEmbedding('x', 'm', 'k').catch((e: unknown) => e)) as Error & { code?: string };
    expect(error.message).toBe('Acme embedding failed: fetch failed');
    expect(error.code).toBe(PLUGIN_ERROR_CODES.NETWORK);
  });

  it.each([
    [
      'a connect timeout',
      Object.assign(new Error('Connect Timeout Error (attempted addresses: 192.0.2.1:443)'), { code: 'UND_ERR_CONNECT_TIMEOUT' }),
      'fetch failed (UND_ERR_CONNECT_TIMEOUT: Connect Timeout Error (attempted addresses: 192.0.2.1:443))',
    ],
    ['every address refused', Object.assign(new AggregateError([]), { code: 'ECONNREFUSED' }), 'fetch failed (ECONNREFUSED)'],
    ['a cause that says nothing', {}, 'fetch failed'],
  ])('says why the server was not reached: %s', async (_name, cause, reason) => {
    answer = () => {
      throw new TypeError('fetch failed', { cause });
    };
    const error = (await client().generateEmbedding('x', 'm', 'k').catch((e: unknown) => e)) as Error & { code?: string };
    expect(error.message).toBe(`Acme embedding failed: ${reason}`);
    expect(error.code).toBe(PLUGIN_ERROR_CODES.NETWORK);
  });
});

describe('an answer of 200 that holds no usable vectors is a failure (refactor 5.1, S12.P39)', () => {
  type Failure = Error & { code?: string; retryAfterMs?: number };
  const failureOf = (call: Promise<unknown>) => call.then(() => undefined, (e: unknown) => e as Failure);
  const single = () => failureOf(client().generateEmbedding('x', 'm', 'k'));
  const batch = (texts = ['x', 'y']) => failureOf(client().generateBatchEmbeddings!(texts, 'm', 'k'));

  it.each<[string, unknown, string | undefined, string]>([
    ['a rate limit', { code: 429, message: 'Rate limited' }, PLUGIN_ERROR_CODES.RATE_LIMIT, 'Rate limited'],
    ['a status sent as text', { code: '401', message: 'No such key' }, PLUGIN_ERROR_CODES.AUTH, 'No such key'],
    ['a code in words', { code: 'server_error', message: 'Upstream fell over' }, undefined, 'Upstream fell over'],
    ['an error that is only text', 'Upstream fell over', undefined, 'Upstream fell over'],
    ['an error with no words', { code: 500 }, undefined, 'the service reported an error and gave no details'],
  ])('%s in the body: thrown with its words and its code', async (_what, error, code, words) => {
    answer = () => json(200, { error });
    const one = await single();
    expect(one?.message).toBe(`Acme embedding failed: ${words}`);
    expect(one?.code).toBe(code);
    const many = await batch();
    expect(many?.message).toBe(`Acme batch embedding failed: ${words}`);
    expect(many?.code).toBe(code);
  });

  it('reads Retry-After beside such a rate limit', async () => {
    answer = () => json(200, { error: { code: 429, message: 'Rate limited' } }, { 'retry-after': '7' });
    expect((await batch())?.retryAfterMs).toBe(7000);
  });

  it.each<[string, unknown]>([['an empty object', {}], ['null', null], ['data that is no list', { data: 'none' }]])(
    '%s: says that the answer held no embeddings',
    async (_what, body) => {
      answer = () => json(200, body);
      expect((await single())?.message).toBe('Acme embedding failed: the answer held no embeddings');
      expect((await batch())?.message).toBe('Acme batch embedding failed: the answer held no embeddings');
    },
  );

  it.each([[1], [3]])('refuses a batch of two answered with %i vectors, which would be filed under the wrong texts', async (count) => {
    answer = () => json(200, { data: Array.from({ length: count }, () => ({ embedding: [1, 2] })) });
    expect((await batch())?.message).toBe(`Acme batch embedding failed: 2 texts were sent and ${count} embeddings came back`);
  });

  it('takes a null error for no error, and an empty batch for an empty answer', async () => {
    answer = () => json(200, { error: null, data: [{ embedding: [1, 2] }] });
    await expect(client().generateEmbedding('x', 'm', 'k')).resolves.toMatchObject({ embedding: [1, 2] });
    answer = () => json(200, { data: [] });
    await expect(client().generateBatchEmbeddings!([], 'm', 'k')).resolves.toEqual([]);
  });
});

describe('model listing', () => {
  it('has no listing unless given one', () => {
    expect(client().getAvailableModels).toBeUndefined();
  });

  it('lists through the path with the key and User-Agent, bounded by the modelList budget, filtered', async () => {
    answer = () => json(200, { data: [{ id: 'embed-a' }, { id: 'chat-b' }, { id: 'embed-c' }] });
    const provider = client({ listModels: { path: '/models', filter: (id) => id.startsWith('embed') } });
    await expect(provider.getAvailableModels!('k')).resolves.toEqual(['embed-a', 'embed-c']);
    expect(sent[0].url).toBe('https://embed.example.test/v1/models');
    expect(sent[0].init.headers).toEqual({ Authorization: 'Bearer k', 'User-Agent': getQuilltapUserAgent() });
    expect(timeouts).toEqual([callBudgetMs('modelList')]);
  });

  it('answers the fallback on a refusal, an empty list or a failure', async () => {
    const provider = client({ listModels: { path: '/models', fallbackModelIds: ['fallback-1'] } });
    answer = () => json(500, {});
    await expect(provider.getAvailableModels!('k')).resolves.toEqual(['fallback-1']);
    answer = () => json(200, { data: [] });
    await expect(provider.getAvailableModels!('k')).resolves.toEqual(['fallback-1']);
    answer = () => {
      throw new TypeError('fetch failed');
    };
    await expect(provider.getAvailableModels!('k')).resolves.toEqual(['fallback-1']);
  });

  it('throws without a fallback', async () => {
    const provider = client({ listModels: { path: '/models' } });
    answer = () => json(503, {});
    await expect(provider.getAvailableModels!('k')).rejects.toThrow('Acme embedding model listing failed: HTTP 503');
  });

  it('is available with a key and models, not without a key', async () => {
    const provider = client({ listModels: { path: '/models', fallbackModelIds: ['f'] } });
    await expect(provider.isAvailable!()).resolves.toBe(false);
    answer = () => json(200, { data: [{ id: 'm' }] });
    await expect(provider.isAvailable!('k')).resolves.toBe(true);
  });
});

describe('NanoGPT on the shared client', () => {
  it('embeds at the gateway, or at the profile’s Base URL', async () => {
    await createNanoGPTEmbeddingProvider().generateEmbedding('hi', 'text-embedding-3-small', 'k');
    await createNanoGPTEmbeddingProvider('https://proxy.example.test/api/v1').generateEmbedding('hi', 'text-embedding-3-small', 'k');
    expect(sent.map((s) => s.url)).toEqual([`${NANOGPT_BASE_URL}/embeddings`, 'https://proxy.example.test/api/v1/embeddings']);
  });

  it('keeps its error message', async () => {
    answer = () => json(400, { error: { message: 'bad model' } });
    await expect(createNanoGPTEmbeddingProvider().generateEmbedding('hi', 'x', 'k')).rejects.toThrow('NanoGPT embedding failed: bad model');
  });

  it('lists from /embedding-models and falls back to the curated models', async () => {
    answer = () => json(200, { data: [{ id: 'qwen3-embedding' }] });
    await expect(createNanoGPTEmbeddingProvider().getAvailableModels!('k')).resolves.toEqual(['qwen3-embedding']);
    expect(sent[0].url).toBe(`${NANOGPT_BASE_URL}/embedding-models`);
    answer = () => json(401, {});
    await expect(createNanoGPTEmbeddingProvider().getAvailableModels!('k')).resolves.toEqual(STATIC_EMBEDDING_MODELS.map((m) => m.id));
  });
});
