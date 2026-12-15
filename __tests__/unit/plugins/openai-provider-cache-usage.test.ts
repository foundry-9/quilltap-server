/**
 * Regression for cd4adb4df: OpenAI folds prompt-cache hits (`cached_tokens`)
 * into `input_tokens`, so cached input counted against autonomous-room token
 * budgets and cost. The provider now subtracts cache reads from prompt and
 * total tokens, and still reports them under `cacheUsage` for display.
 */
import { OpenAIProvider } from '@/plugins/dist/qtap-plugin-openai/provider';

jest.mock('openai', () => ({
  __esModule: true,
  default: jest.fn(),
}));

import OpenAI from 'openai';

const MockOpenAI = OpenAI as unknown as jest.Mock;

function respondWith(usage: Record<string, unknown>) {
  const create = jest.fn().mockResolvedValue({ output: [], output_text: 'hello', status: 'completed', usage });
  MockOpenAI.mockImplementation(() => ({ responses: { create } }));
}

const send = () =>
  new OpenAIProvider().sendMessage({ model: 'gpt-4.1', messages: [{ role: 'user', content: 'hi' }] } as any, 'key');

describe('OpenAIProvider usage excludes prompt-cache hits', () => {
  beforeEach(() => jest.clearAllMocks());

  it('subtracts cached tokens from prompt and total, and reports them as cacheUsage', async () => {
    respondWith({ input_tokens: 1000, output_tokens: 50, total_tokens: 1050, input_tokens_details: { cached_tokens: 800 } });
    const response = await send();
    expect(response.usage).toEqual({ promptTokens: 200, completionTokens: 50, totalTokens: 250 });
    expect(response.cacheUsage).toEqual({ cacheReadInputTokens: 800, cachedTokens: 800 });
  });

  it('leaves usage unchanged when nothing was cached', async () => {
    respondWith({ input_tokens: 1000, output_tokens: 50, total_tokens: 1050 });
    const response = await send();
    expect(response.usage).toEqual({ promptTokens: 1000, completionTokens: 50, totalTokens: 1050 });
    expect(response.cacheUsage).toBeUndefined();
  });
});
