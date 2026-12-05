/**
 * sendLoggedLLMMessage — one provider call, recorded in the LLM log.
 */

import { sendLoggedLLMMessage, rawProviderUsageOf } from '@/lib/llm/logged-send';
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

    const { response } = await sendLoggedLLMMessage({ sendMessage }, PARAMS, 'key', {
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

  it('records nothing without a log, and a failed record never fails the call', async () => {
    const sendMessage = jest.fn().mockResolvedValue({ content: 'ok' });
    await sendLoggedLLMMessage({ sendMessage }, PARAMS, 'key', null);
    expect(logLLMCall).not.toHaveBeenCalled();

    jest.mocked(logLLMCall).mockRejectedValueOnce(new Error('db gone'));
    const { response } = await sendLoggedLLMMessage({ sendMessage }, PARAMS, 'key', {
      userId: 'u-1', type: 'CHARACTER_WIZARD', provider: 'TEST', messages: [], label: 'test',
    });
    expect(response.content).toBe('ok');
  });

  it('a provider error propagates unrecorded', async () => {
    const sendMessage = jest.fn().mockRejectedValue(new Error('rate limited'));
    await expect(
      sendLoggedLLMMessage({ sendMessage }, PARAMS, 'key', {
        userId: 'u-1', type: 'CHARACTER_WIZARD', provider: 'TEST', messages: [], label: 'test',
      }),
    ).rejects.toThrow('rate limited');
    expect(logLLMCall).not.toHaveBeenCalled();
  });
});

describe('rawProviderUsageOf', () => {
  it('reads an object usage and nothing else', () => {
    expect(rawProviderUsageOf({ usage: { a: 1 } })).toEqual({ a: 1 });
    expect(rawProviderUsageOf({ usage: 3 })).toBeNull();
    expect(rawProviderUsageOf(null)).toBeNull();
  });
});
