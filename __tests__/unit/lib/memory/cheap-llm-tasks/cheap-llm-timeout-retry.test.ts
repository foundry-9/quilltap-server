/**
 * Unit tests for the cheap-LLM same-route timeout retry (bug 107).
 *
 * A timed-out cheap pass used to be permanently lost. The SDK is handed
 * `maxRetries: 0` so a provider that gives up on its own budget arrives here as
 * a single failed attempt; nothing downstream re-queues the work; and the job
 * that asked for it went on to report a clean finish. Across 60 hours on a live
 * instance that was 81 lost passes, every one of them `Request timed out.`
 *
 * Two behaviours make that recoverable and, failing recovery, visible:
 *
 *  1. one more attempt at a fresh socket, but only for a timeout — a refusal or
 *     a bad key would fail identically the second time,
 *  2. `timedOut` on the result, so a caller can tell "this pass never happened"
 *     apart from "this pass disappointed me".
 *
 * The provider is stubbed; nothing here touches a network.
 */

jest.mock('@/lib/logger', () => {
  const makeLogger = (): any => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

const mockSendMessage = jest.fn();
const mockStreamMessage = jest.fn();

// A background attempt is read as a stream, an interactive one as a plain
// request. Unless a test gives `mockStreamMessage` its own stream, the stream
// is `mockSendMessage`'s answer as one final chunk, so one stub drives both.
function asStream(args: any[]): AsyncGenerator<any> {
  if (mockStreamMessage.getMockImplementation()) return mockStreamMessage(...args);
  const { answerAsStream } = jest.requireActual('../../../../helpers/cheap-llm-stream');
  return answerAsStream(mockSendMessage(...args));
}

jest.mock('@/lib/llm', () => ({
  createLLMProvider: jest.fn(async () => ({
    sendMessage: (...args: any[]) => mockSendMessage(...args),
    streamMessage: (...args: any[]) => asStream(args),
  })),
}));

jest.mock('@/lib/services/api-key.service', () => ({
  resolveCheapLLMApiKey: jest.fn(async () => ({ ok: true, apiKey: 'sk-test' })),
}));

jest.mock('@/lib/services/llm-logging.service', () => ({
  logLLMCall: jest.fn(async () => undefined),
}));

jest.mock('@/lib/background-jobs/activity-registry', () => ({
  trackActivity: (_kind: string, fn: () => unknown) => fn(),
}));

// No fallback chain in these tests: the point is what the *primary* route does
// on its own, before any stand-in is considered.
jest.mock('@/lib/memory/cheap-llm-tasks/fallback', () => ({
  buildCheapFallbackSelections: jest.fn(async () => []),
}));

import {
  executeCheapLLMTask,
  CheapLLMTimeoutError,
  CHEAP_LLM_STREAM_CEILING_MS,
} from '@/lib/memory/cheap-llm-tasks/core-execution';
import { LLMStreamStalledError } from '@/lib/llm/stream-watchdog';
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm';

const selection = {
  provider: 'NANOGPT',
  modelName: 'deepseek-v4-flash',
  isLocal: false,
  connectionProfileId: 'profile-1',
} as CheapLLMSelection;

const answered = { content: '{"ok":true}', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
const parse = (content: string) => JSON.parse(content) as { ok: boolean };

const run = (taskType = 'memory-extraction-self', options?: { latency?: 'background' | 'interactive' }) =>
  executeCheapLLMTask(
    selection,
    [{ role: 'user', content: 'go' }],
    'user-1',
    parse,
    taskType,
    'chat-1',
    undefined,
    undefined,
    undefined,
    undefined,
    options,
  );

describe('the same-route timeout retry', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSendMessage.mockReset();
    mockStreamMessage.mockReset();
  });

  it('tries the same route once more when the provider times out', async () => {
    mockSendMessage
      .mockRejectedValueOnce(new Error('Request timed out.'))
      .mockResolvedValueOnce(answered);

    const result = await run();

    expect(mockSendMessage).toHaveBeenCalledTimes(2);
    expect(result.success).toBe(true);
    expect(result.result).toEqual({ ok: true });
    expect(result.timedOut).toBeUndefined();
  });

  it('gives up after the second timeout and says the pass was lost', async () => {
    mockSendMessage.mockRejectedValue(new Error('Request timed out.'));

    const result = await run();

    expect(mockSendMessage).toHaveBeenCalledTimes(2);
    expect(result.success).toBe(false);
    // The flag is the whole point: without it a caller cannot tell this apart
    // from a refusal, and reports a clean finish over a hole in the data.
    expect(result.timedOut).toBe(true);
  });

  it('does not retry an ordinary provider failure', async () => {
    // A 401 would be a 401 the second time too. The old behaviour — one
    // attempt, then the chain — is right for everything that is not a timeout.
    mockSendMessage.mockRejectedValue(new Error('401 Unauthorized'));

    const result = await run();

    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(false);
    expect(result.timedOut).toBe(false);
  });

  it('does not spend a second budget while the operator is waiting', async () => {
    // The inline compression path: doubling the wait to rescue an optimisation
    // nobody would have noticed missing is the wrong trade. The turn goes out
    // uncompressed instead.
    mockSendMessage.mockRejectedValue(new Error('Request timed out.'));

    const result = await run('compress-conversation-history', { latency: 'interactive' });

    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(result.timedOut).toBe(true);
  });

  it('still retries compression on the pre-computed path', async () => {
    mockSendMessage
      .mockRejectedValueOnce(new Error('Request timed out.'))
      .mockResolvedValueOnce(answered);

    const result = await run('compress-conversation-history', { latency: 'background' });

    expect(mockSendMessage).toHaveBeenCalledTimes(2);
    expect(result.success).toBe(true);
  });

  it('leaves the inline recap on the tighter budget with no retry', async () => {
    // `summarizeMemoryRecap` declares itself interactive at the task, because
    // it has exactly one caller and that caller is always a visible turn.
    mockSendMessage.mockRejectedValue(new Error('Request timed out.'));

    const result = await run('memory-recap-summarization', { latency: 'interactive' });

    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(result.timedOut).toBe(true);
  });

  it('hands the provider a budget inside our own deadline while the operator waits', async () => {
    mockSendMessage.mockResolvedValue(answered);

    await run('compress-conversation-history', { latency: 'interactive' });

    const [params] = mockSendMessage.mock.calls[0] as any[];
    // The provider should give up first, so the failure arrives as an ordinary
    // provider error with the socket closed rather than as our deadline firing
    // while an orphaned request runs on.
    expect(params.requestTimeoutMs).toBeGreaterThan(0);
    expect(params.requestTimeoutMs).toBeLessThan(75_000);
  });

  it('hands the provider the stream ceiling on a background attempt', async () => {
    // Some providers hold a stream's whole body to `requestTimeoutMs`, so the
    // first-chunk wait would cut a long answer off there.
    mockSendMessage.mockResolvedValue(answered);

    await run('memory-extraction-other');

    const [params] = mockSendMessage.mock.calls[0] as any[];
    expect(params.requestTimeoutMs).toBe(CHEAP_LLM_STREAM_CEILING_MS);
  });
});

describe('a background attempt read as a stream', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSendMessage.mockReset();
    mockStreamMessage.mockReset();
  });

  it('puts the chunks together and reads the usage and finish reason off the last one', async () => {
    const { logLLMCall } = jest.requireMock('@/lib/services/llm-logging.service') as { logLLMCall: jest.Mock };
    mockStreamMessage.mockImplementation(async function* () {
      yield { content: '', done: false, reasoningContent: 'thinking' };
      yield { content: '{"ok"', done: false };
      yield { content: ':true}', done: false };
      yield { content: '', done: true, usage: answered.usage, rawResponse: { choices: [{ finish_reason: 'stop' }] } };
    });

    const result = await run();

    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(result.success).toBe(true);
    expect(result.result).toEqual({ ok: true });
    expect(result.usage).toEqual(answered.usage);
    expect(logLLMCall.mock.calls[0][0]).toMatchObject({
      response: { content: '{"ok":true}', finishReason: 'stop' },
      usage: answered.usage,
    });
  });

  it('retries the same route once when the stream stalls, and says the pass was lost', async () => {
    mockStreamMessage.mockImplementation(async function* () {
      throw new LLMStreamStalledError(60_000, 3, 'NANOGPT', 'deepseek-v4-flash');
    });

    const result = await run();

    expect(mockStreamMessage).toHaveBeenCalledTimes(2);
    expect(result.success).toBe(false);
    expect(result.timedOut).toBe(true);
  });

  it('does not send the same request again when it was still answering at the ceiling', async () => {
    // The same prompt on the same model would run just as long.
    mockStreamMessage.mockImplementation(async function* () {
      throw new CheapLLMTimeoutError(CHEAP_LLM_STREAM_CEILING_MS, 'memory-extraction-self');
    });

    const result = await run();

    expect(mockStreamMessage).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(false);
    expect(result.timedOut).toBe(true);
  });

  it('abandons a stream that is still sending past the ceiling', async () => {
    const realNow = Date.now;
    let now = 1_000_000;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
    let closed = false;
    mockStreamMessage.mockImplementation(async function* () {
      try {
        for (;;) {
          now += 200_000;
          yield { content: 'x', done: false };
        }
      } finally {
        closed = true;
      }
    });

    try {
      const result = await run();

      expect(result.success).toBe(false);
      expect(result.timedOut).toBe(true);
      // Not retried on the same route, and the provider's stream was closed.
      expect(mockStreamMessage).toHaveBeenCalledTimes(1);
      expect(closed).toBe(true);
    } finally {
      nowSpy.mockRestore();
      expect(Date.now).toBe(realNow);
    }
  });

  it('reads an interactive attempt as a plain request', async () => {
    mockSendMessage.mockResolvedValue(answered);

    const result = await run('memory-recap-summarization', { latency: 'interactive' });

    expect(result.success).toBe(true);
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(mockStreamMessage).not.toHaveBeenCalled();
  });
});

describe('LLM log rows for the cheap route', () => {
  const { logLLMCall } = jest.requireMock('@/lib/services/llm-logging.service') as { logLLMCall: jest.Mock };

  beforeEach(() => {
    jest.clearAllMocks();
    mockSendMessage.mockReset();
    mockStreamMessage.mockReset();
  });

  it('records every attempt, the failed one with its error, against the chat', async () => {
    mockSendMessage
      .mockRejectedValueOnce(new Error('Request timed out.'))
      .mockResolvedValueOnce({ ...answered, finishReason: 'stop', cacheUsage: { cacheReadInputTokens: 1 } });

    await run();

    expect(logLLMCall).toHaveBeenCalledTimes(2);
    expect(logLLMCall.mock.calls[0][0]).toMatchObject({
      chatId: 'chat-1',
      type: 'MEMORY_EXTRACTION',
      response: { content: '', error: 'Request timed out.' },
    });
    expect(logLLMCall.mock.calls[1][0]).toMatchObject({
      chatId: 'chat-1',
      response: { content: '{"ok":true}', finishReason: 'stop' },
      cacheUsage: { cacheReadInputTokens: 1 },
    });
  });
});
