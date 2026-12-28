/**
 * sendLoggedLLMMessage — one provider call, recorded in the LLM log.
 */

import {
  LOGGED_SEND_FIRST_CHUNK_TIMEOUT_MS,
  loggedSendBudget,
  rawProviderUsageOf,
  sendLoggedLLMMessage,
} from '@/lib/llm/logged-send';
import { DEFAULT_IDLE_CHUNK_TIMEOUT_MS, LLMStreamStalledError } from '@/lib/llm/stream-watchdog';
import { allowRunsAfterUnlock, runStoppable, RunStoppedError, stopRunsForLock } from '@/lib/process/stoppable-runs';
import type { LLMParams, StreamChunk } from '@/lib/llm/base';
import { streamingProvider } from '@/__tests__/helpers/cheap-llm-stream';
import { logLLMCall } from '@/lib/services/llm-logging.service';

jest.mock('@/lib/services/llm-logging.service', () => ({ logLLMCall: jest.fn(() => Promise.resolve(null)) }));
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

const PARAMS = {
  model: 'm-1',
  messages: [{ role: 'user' as const, content: 'the whole instruction' }],
  maxTokens: 900,
  temperature: 0.4,
};

describe('sendLoggedLLMMessage', () => {
  beforeEach(() => jest.mocked(logLLMCall).mockClear());

  it('sends the params as given and records the call with the request and answer figures', async () => {
    const sendMessage = jest.fn().mockResolvedValue({
      content: 'abcdefghij',
      finishReason: 'length',
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      cacheUsage: { cacheReadInputTokens: 3 },
      raw: { usage: { input_tokens: 10 } },
    });

    const { response } = await sendLoggedLLMMessage(streamingProvider(sendMessage), PARAMS, 'key', {
      userId: 'u-1',
      type: 'AI_IMPORT',
      provider: 'TEST',
      connectionProfileId: 'p-1',
      characterId: 'c-1',
      messages: [{ role: 'user', content: '[elided]' }],
      responseContentLimit: 4,
      label: 'test',
    });

    expect(sendMessage).toHaveBeenCalledWith(PARAMS, 'key');
    // A truncated answer is still the caller's to judge.
    expect(response.finishReason).toBe('length');
    expect(logLLMCall).toHaveBeenCalledTimes(1);
    expect(jest.mocked(logLLMCall).mock.calls[0][0]).toMatchObject({
      userId: 'u-1',
      type: 'AI_IMPORT',
      provider: 'TEST',
      connectionProfileId: 'p-1',
      characterId: 'c-1',
      modelName: 'm-1',
      request: { messages: [{ role: 'user', content: '[elided]' }], temperature: 0.4, maxTokens: 900 },
      response: { content: 'abcd', finishReason: 'length' },
      usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
      cacheUsage: { cacheReadInputTokens: 3 },
      rawProviderUsage: { input_tokens: 10 },
    });
  });

  it("passes on the plugin's account of the attachments it sent", async () => {
    const attachmentResults = { sent: [], failed: [{ id: 'a-1', error: 'Unsupported image type' }] };
    const sendMessage = jest.fn().mockResolvedValue({ content: 'ok', finishReason: 'stop', attachmentResults });
    const { response } = await sendLoggedLLMMessage(streamingProvider(sendMessage), PARAMS, 'key', null);
    expect(response.attachmentResults).toEqual(attachmentResults);
  });

  it('records nothing without a log, and a failed record never fails the call', async () => {
    const sendMessage = jest.fn().mockResolvedValue({ content: 'ok' });
    await sendLoggedLLMMessage(streamingProvider(sendMessage), PARAMS, 'key', null);
    expect(logLLMCall).not.toHaveBeenCalled();

    jest.mocked(logLLMCall).mockRejectedValueOnce(new Error('db gone'));
    const { response } = await sendLoggedLLMMessage(streamingProvider(sendMessage), PARAMS, 'key', {
      userId: 'u-1', type: 'CHARACTER_WIZARD', provider: 'TEST', messages: [], label: 'test',
    });
    expect(response.content).toBe('ok');
  });

  it('a provider error propagates unrecorded', async () => {
    const sendMessage = jest.fn().mockRejectedValue(new Error('rate limited'));
    await expect(
      sendLoggedLLMMessage(streamingProvider(sendMessage), PARAMS, 'key', {
        userId: 'u-1', type: 'CHARACTER_WIZARD', provider: 'TEST', messages: [], label: 'test',
      }),
    ).rejects.toThrow('rate limited');
    expect(logLLMCall).not.toHaveBeenCalled();
  });
});

describe('sendLoggedLLMMessage — how long an answer may take (#1065)', () => {
  const MINUTE = 60_000;
  const DONE: StreamChunk = {
    content: '',
    done: true,
    usage: { promptTokens: 1, completionTokens: 2, totalTokens: 3 },
    rawResponse: { choices: [{ finish_reason: 'stop' }], usage: { from: 'raw' } },
  };

  beforeEach(() => {
    jest.mocked(logLLMCall).mockClear();
    jest.useFakeTimers();
  });
  afterEach(() => jest.useRealTimers());

  /** A provider whose stream runs `script`; 'silence' never settles. */
  function provider(script: Array<number | 'silence' | StreamChunk>) {
    const streamMessage = jest.fn(async function* (_params: LLMParams, _apiKey: string): AsyncGenerator<StreamChunk> {
      for (const step of script) {
        if (step === 'silence') await new Promise(() => {});
        else if (typeof step === 'number') await new Promise((resolve) => setTimeout(resolve, step));
        else yield step;
      }
    });
    return { streamMessage };
  }
  const text = (content: string): StreamChunk => ({ content, done: false });
  const LOG = { userId: 'u-1', type: 'CHARACTER_OPTIMIZER' as const, provider: 'TEST', messages: [], label: 'test' };

  /** Start the call; `outcome()` is undefined until it settles. */
  function start(stub: ReturnType<typeof provider>, params: LLMParams = PARAMS, log = LOG) {
    let settled: unknown;
    sendLoggedLLMMessage(stub, params, 'key', log).then(
      ({ response }) => { settled = response; },
      (error) => { settled = error; },
    );
    return () => settled;
  }

  it('reads an answer that takes longer than five minutes to its end, asking once', async () => {
    const stub = provider([...Array.from({ length: 9 }, (_, i) => [MINUTE, text(`${i}`)]).flat(), DONE]);
    const outcome = start(stub);
    await jest.advanceTimersByTimeAsync(9 * MINUTE);
    expect(outcome()).toMatchObject({ content: '012345678', finishReason: 'stop', usage: { totalTokens: 3 } });
    expect(stub.streamMessage).toHaveBeenCalledTimes(1);
    // No total-time budget is handed to the provider's client.
    expect(stub.streamMessage.mock.calls[0][0].requestTimeoutMs).toBeUndefined();
    expect(jest.mocked(logLLMCall).mock.calls[0][0]).toMatchObject({
      response: { content: '012345678' },
      rawProviderUsage: { from: 'raw' },
      durationMs: 9 * MINUTE,
    });
  });

  it('gives up on a provider that never answers, asking once', async () => {
    const stub = provider(['silence']);
    const outcome = start(stub);
    await jest.advanceTimersByTimeAsync(LOGGED_SEND_FIRST_CHUNK_TIMEOUT_MS - 1);
    expect(outcome()).toBeUndefined();
    await jest.advanceTimersByTimeAsync(1);
    expect(outcome()).toBeInstanceOf(LLMStreamStalledError);
    expect(stub.streamMessage).toHaveBeenCalledTimes(1);
    expect(logLLMCall).not.toHaveBeenCalled();
  });

  it('gives up on a provider that goes silent mid-answer', async () => {
    const outcome = start(provider([text('half'), 'silence']));
    await jest.advanceTimersByTimeAsync(DEFAULT_IDLE_CHUNK_TIMEOUT_MS);
    expect(outcome()).toBeInstanceOf(LLMStreamStalledError);
  });

  it('waits as long as a local profile asks for the first chunk', async () => {
    const outcome = start(provider([25 * MINUTE, text('late'), 1, DONE]), {
      ...PARAMS,
      profileParameters: { request_timeout_seconds: 1800 },
    });
    await jest.advanceTimersByTimeAsync(26 * MINUTE);
    expect(outcome()).toMatchObject({ content: 'late' });
  });

  it('abandons a stream that never ends', async () => {
    const outcome = start(provider(Array.from({ length: 40 }, () => [MINUTE, text('x')]).flat()));
    await jest.advanceTimersByTimeAsync(40 * MINUTE);
    expect(outcome()).toMatchObject({ message: expect.stringContaining('still writing after 15 minutes') });
  });

  const NO_USAGE = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  const unstopped = { type: 'message', stop_reason: null, content: [{ type: 'text', text: 'half an ans' }] };

  it.each<[string, string, StreamChunk[]]>([
    ['no final chunk', 'TEST', []],
    ["OpenAI's placeholder final chunk", 'OPENAI', [{ content: '', done: true, usage: NO_USAGE }]],
    ["Grok's placeholder final chunk", 'GROK', [{ content: '', done: true, usage: NO_USAGE }]],
    ['no finish reason from OpenRouter (#1091)', 'OPENROUTER', [{ ...DONE, rawResponse: { choices: [{ finish_reason: null }] } }]],
    ['no finish reason from llama.cpp (#1091)', 'LLAMA_CPP', [{ ...DONE, rawResponse: { choices: [{ finish_reason: null }] } }]],
    ['no finish reason from Ollama', 'OLLAMA', [{ ...DONE, usage: undefined, rawResponse: { choices: [{ finish_reason: null }] } }]],
    ['an Anthropic message with no stop reason', 'ANTHROPIC', [{ ...DONE, rawResponse: unstopped }]],
  ])('refuses an answer whose stream ended with %s', async (_what, providerName, ending) => {
    const outcome = start(provider([text('half an ans'), ...ending]), PARAMS, { ...LOG, provider: providerName });
    await jest.advanceTimersByTimeAsync(0);
    expect(outcome()).toMatchObject({ message: expect.stringContaining('closed the connection') });
    expect(logLLMCall).not.toHaveBeenCalled();
  });

  // The plugin contract makes `rawResponse` optional; the CLI's own plugin
  // scaffold ends its stream without one.
  it.each<[string, StreamChunk]>([
    ['usage and no raw response', { content: '', done: true, usage: DONE.usage }],
    ['neither usage nor a raw response', { content: '', done: true }],
    ['zero usage and no raw response', { content: '', done: true, usage: NO_USAGE }],
    ['a raw response that states no finish reason', { ...DONE, rawResponse: { choices: [{ finish_reason: null }] } }],
  ])('accepts and records an answer whose final chunk has %s', async (_what, done) => {
    const outcome = start(provider([text('the whole answer'), done]));
    await jest.advanceTimersByTimeAsync(0);
    expect(outcome()).toMatchObject({ content: 'the whole answer', finishReason: null });
    expect(logLLMCall).toHaveBeenCalledTimes(1);
  });

  it("prefers the final chunk's own usage object for the record", async () => {
    start(provider([text('ok'), { ...DONE, rawProviderUsage: { from: 'chunk' } }]));
    await jest.advanceTimersByTimeAsync(0);
    expect(jest.mocked(logLLMCall).mock.calls[0][0].rawProviderUsage).toEqual({ from: 'chunk' });
  });

  it('stops waiting when the lock stops the run it is inside', async () => {
    const run = runStoppable('test run', () => sendLoggedLLMMessage(provider(['silence']), PARAMS, 'key', LOG));
    const stopped = expect(run).rejects.toBeInstanceOf(RunStoppedError);
    await jest.advanceTimersByTimeAsync(0);
    try {
      await stopRunsForLock();
      await stopped;
    } finally {
      allowRunsAfterUnlock();
    }
  });
});

describe('loggedSendBudget', () => {
  it('grows the wait and the ceiling with the answer budget', () => {
    expect(loggedSendBudget({ maxTokens: 900 })).toEqual({
      firstChunkTimeoutMs: 300_000, idleTimeoutMs: DEFAULT_IDLE_CHUNK_TIMEOUT_MS, ceilingMs: 900_000,
    });
    expect(loggedSendBudget({ maxTokens: 18_500 })).toMatchObject({ firstChunkTimeoutMs: 462_500, ceilingMs: 462_500 + 4_625_000 });
  });

  it.each([[900, 900_000], ['900', 900_000], [60, 300_000], ['', 300_000], ['soon', 300_000], [-5, 300_000], [9e9, 2_147_483_647]])(
    'reads a profile timeout of %p',
    (request_timeout_seconds, expected) => {
      expect(loggedSendBudget({ profileParameters: { request_timeout_seconds } }).firstChunkTimeoutMs).toBe(expected);
    },
  );
});

describe('rawProviderUsageOf', () => {
  it('reads an object usage and nothing else', () => {
    expect(rawProviderUsageOf({ usage: { a: 1 } })).toEqual({ a: 1 });
    expect(rawProviderUsageOf({ usage: 3 })).toBeNull();
    expect(rawProviderUsageOf(null)).toBeNull();
  });
});
