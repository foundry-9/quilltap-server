/**
 * A cheap-LLM task whose prompt will not fit the profile's stated Max Context
 * is not sent (#770). A lenient local server would otherwise cut the front
 * off the prompt, instructions first, and answer from what was left.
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

jest.mock('@/lib/llm', () => ({
  createLLMProvider: jest.fn(async () => ({
    sendMessage: (...args: any[]) => mockSendMessage(...args),
    streamMessage: (...args: any[]) => {
      const { answerAsStream } = jest.requireActual('../../../../helpers/cheap-llm-stream');
      return answerAsStream(mockSendMessage(...args));
    },
  })),
}));

jest.mock('@/lib/services/api-key.service', () => ({
  getApiKeyForCheapLLMSelection: jest.fn(async () => 'sk-test'),
}));

jest.mock('@/lib/services/llm-logging.service', () => ({
  logLLMCall: jest.fn(async () => undefined),
}));

jest.mock('@/lib/background-jobs/activity-registry', () => ({
  trackActivity: (_kind: string, fn: () => unknown) => fn(),
}));

jest.mock('@/lib/memory/cheap-llm-tasks/fallback', () => ({
  buildCheapFallbackSelections: jest.fn(async () => []),
}));

import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution';
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm';

const answered = { content: '{"ok":true}', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } };
const parse = (content: string) => JSON.parse(content) as { ok: boolean };

function selection(contextWindow?: number): CheapLLMSelection {
  return {
    provider: 'OLLAMA',
    modelName: 'some-unknown-9b',
    isLocal: true,
    connectionProfileId: 'profile-1',
    contextWindow,
  } as CheapLLMSelection;
}

const run = (sel: CheapLLMSelection, prompt: string) =>
  executeCheapLLMTask(sel, [{ role: 'user', content: prompt }], 'user-1', parse, 'memory-extraction-self', 'chat-1');

// Far more than an 8,192-token window holds.
const HUGE = 'word '.repeat(20_000);

describe('cheap-LLM tasks and the context window', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSendMessage.mockResolvedValue(answered);
  });

  it('does not send a prompt larger than the stated window', async () => {
    const result = await run(selection(8192), HUGE);
    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.error).toContain('context window');
  });

  it('sends a prompt that fits', async () => {
    const result = await run(selection(8192), 'a short prompt');
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
  });

  it('sends as before when the profile states no window', async () => {
    const result = await run(selection(undefined), HUGE);
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
  });
});
