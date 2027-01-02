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
  resolveCheapLLMApiKey: jest.fn(async () => ({ ok: true, apiKey: 'sk-test' })),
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

const mockLearnedWindow = jest.fn(async (..._args: unknown[]): Promise<number | null> => null);
jest.mock('@/lib/llm/output-ceiling', () => ({
  ...jest.requireActual('@/lib/llm/output-ceiling'),
  resolveLearnedContextWindow: (...args: unknown[]) => mockLearnedWindow(...args),
}));

import { executeCheapLLMTask } from '@/lib/memory/cheap-llm-tasks/core-execution';
import { drainWindowSkips } from '@/lib/llm/window-skips';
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
    mockLearnedWindow.mockResolvedValue(null);
    drainWindowSkips();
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

  it('sends as before when no window is stated and the server gives none', async () => {
    const result = await run(selection(undefined), HUGE);
    expect(mockLearnedWindow).toHaveBeenCalledWith('OLLAMA', 'some-unknown-9b', 'sk-test', undefined);
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(result.success).toBe(true);
  });

  it('refuses on the window the live catalog gives when the selection states none (#772)', async () => {
    mockLearnedWindow.mockResolvedValue(8192);
    const result = await run(selection(undefined), HUGE);
    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(result.success).toBe(false);
    expect(result.error).toContain('8192');
  });

  it('does not ask the live catalog when the selection states a window', async () => {
    await run(selection(8192), 'a short prompt');
    expect(mockLearnedWindow).not.toHaveBeenCalled();
  });

  it('notes a skipped task for its chat, and nothing for a task that was sent (#772)', async () => {
    await run(selection(8192), 'a short prompt');
    expect(drainWindowSkips()).toEqual([]);

    await run(selection(8192), HUGE);
    const skips = drainWindowSkips();
    expect(skips).toHaveLength(1);
    expect(skips[0]).toMatchObject({
      chatId: 'chat-1',
      taskType: 'memory-extraction-self',
      modelName: 'some-unknown-9b',
      connectionProfileId: 'profile-1',
      contextWindow: 8192,
    });
    expect(skips[0].estimatedInputTokens).toBeGreaterThan(8192);
    // Collected once.
    expect(drainWindowSkips()).toEqual([]);
  });
});
