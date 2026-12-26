/**
 * #1080: a failed read of the saved plugin settings is not "nothing saved".
 *
 * The real `PluginConfigRepository` over a collection whose `find` throws:
 * `loadSavedToolConfigs` rejects, and each of its three callers (a turn's
 * offer, a tool call, the tool list) then calls no plugin at all, since a
 * plugin handed its defaults acts as if nothing had been saved.
 */

import type { ToolPlugin } from '@quilltap/plugin-sdk';
import { getServerSession } from '@/lib/auth/session';
import { executeToolCallWithContext } from '@/lib/chat/tool-executor';
import { getDatabaseAsync } from '@/lib/database/manager';
import { PluginConfigRepository } from '@/lib/database/repositories/plugin-config.repository';
import { createLLMProvider } from '@/lib/llm';
import { loadSavedToolConfigs } from '@/lib/plugins/tool-configs';
import { toolRegistry } from '@/lib/plugins/tool-registry';
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory';
import { buildTools } from '@/lib/services/chat-message/streaming.service';
import { OPERATOR_TOOL_OFFER } from '@/lib/tools/effects';
import { GET as listTools } from '@/server/routes/v1/tools/route';
import { createMockRepositoryContainer, setupAuthMocks } from '../fixtures/mock-repositories';

// One set of spies for every service logger, so a warning can be looked for.
jest.mock('@/lib/logging/create-logger', () => {
  const shared: Record<string, jest.Mock> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  shared.child = jest.fn(() => shared);
  return { createServiceLogger: () => shared, createLogger: () => shared };
});
jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }));

const { createServiceLogger } = jest.requireMock('@/lib/logging/create-logger') as {
  createServiceLogger: () => { warn: jest.Mock };
};

const SAVED = { port: 'Gullhaven' };
const ROW = {
  id: '11111111-1111-4111-8111-111111111111',
  pluginName: 'qtap-plugin-tide-tables',
  enabled: true,
  config: SAVED,
  createdAt: '2026-12-10T00:00:00.000Z',
  updatedAt: '2026-12-10T00:00:00.000Z',
};

let failure: Error | null;
/** Every call into the plugin: the function, and the configuration it was given. */
let calls: Array<{ fn: string; config: unknown }>;

function recordingPlugin(): ToolPlugin {
  const seen = <T>(fn: string, answer: T) => (config: unknown) => {
    calls.push({ fn, config });
    return answer;
  };
  return {
    metadata: { toolName: 'tide_tables', displayName: 'Tide tables', description: 'Tides', category: 'utility' },
    getDefaultConfig: () => ({ port: '' }),
    isConfigured: seen('isConfigured', true),
    getToolDefinitions: seen('getToolDefinitions', [
      { type: 'function', function: { name: 'tide_high', description: 'High tide', parameters: { type: 'object', properties: {} } } },
    ]),
    getToolEffects: seen('getToolEffects', { tide_high: 'read' }),
    getToolHierarchy: seen('getToolHierarchy', [{ toolId: 'tide_high', subgroupId: 'tides' }]),
    executeByName: async (_name: string, _input: unknown, context: { toolConfig: unknown }) => {
      calls.push({ fn: 'executeByName', config: context.toolConfig });
      return { success: true, result: { ok: true } };
    },
    validateInput: () => true,
    formatResults: () => 'done',
  } as unknown as ToolPlugin;
}

beforeEach(async () => {
  jest.clearAllMocks();
  failure = null;
  calls = [];
  jest.mocked(getDatabaseAsync).mockResolvedValue({
    getCollection: () => ({
      find: async () => {
        if (failure) throw failure;
        return [ROW];
      },
    }),
  } as never);
  const repos = { ...createMockRepositoryContainer(), pluginConfigs: new PluginConfigRepository() };
  jest.mocked(getRepositories).mockReturnValue(repos as never);
  jest.mocked(getRepositoriesSafe).mockResolvedValue(repos as never);
  setupAuthMocks(jest.mocked(getServerSession) as never, repos as never);
  jest.mocked(createLLMProvider).mockResolvedValue({ supportsWebSearch: false } as never);

  toolRegistry.reset();
  const plugin = recordingPlugin();
  await toolRegistry.initialize([plugin], new Map([[plugin, ROW.pluginName]]));
  calls = [];
});

afterAll(() => toolRegistry.reset());

const failTheRead = () => {
  failure = new Error('database is locked');
};

/** A turn's tools, with one tool switched off so that the hierarchy is wanted too. */
const turnTools = () =>
  buildTools({
    connectionProfile: {
      id: 'profile-1',
      provider: 'OLLAMA',
      modelName: 'some-unknown-9b',
      baseUrl: 'http://localhost:11434',
      pseudoToolMode: 'native',
      allowToolUse: true,
      maxContext: 200000,
    } as never,
    userId: 'user-1',
    disabledTools: ['whisper'],
  });

const names = (tools: unknown[]) => tools.map((t) => (t as { function: { name: string } }).function.name);

const callTool = () =>
  executeToolCallWithContext(
    { name: 'tide_high', arguments: {} },
    { chatId: 'chat-1', userId: 'user-1', toolOffer: OPERATOR_TOOL_OFFER },
  );

const listedTools = async () => {
  const res = await listTools({ url: 'http://localhost/api/v1/tools', method: 'GET', headers: new Headers() } as never);
  const body = (await res.json()) as { tools: Array<{ id: string }> };
  return { status: res.status, ids: body.tools.map((t) => t.id) };
};

describe('saved plugin settings that cannot be read (#1080)', () => {
  it('loadSavedToolConfigs rejects', async () => {
    expect([...(await loadSavedToolConfigs())]).toEqual([['tide_tables', SAVED]]);
    failTheRead();
    await expect(loadSavedToolConfigs()).rejects.toThrow('database is locked');
  });

  it('a turn goes without plugin tools, says so in the log, and calls no plugin', async () => {
    failTheRead();
    const built = await turnTools();

    expect(calls).toEqual([]);
    expect(names(built.tools)).not.toContain('tide_high');
    expect(names(built.tools)).toContain('rng');
    expect(built.pluginToolEffects.size).toBe(0);
    expect(createServiceLogger().warn).toHaveBeenCalledWith(
      'Failed to load plugin tool configs; plugin tools left out of this turn',
      expect.objectContaining({ error: 'database is locked' }),
    );
  });

  it('the next turn, whose read works, has them again under the saved settings', async () => {
    failTheRead();
    await turnTools();
    failure = null;
    const built = await turnTools();

    expect(names(built.tools)).toContain('tide_high');
    expect(new Set(calls.map((c) => c.fn))).toEqual(
      new Set(['isConfigured', 'getToolDefinitions', 'getToolHierarchy', 'getToolEffects']),
    );
    for (const { config } of calls) expect(config).toEqual(SAVED);
  });

  it('a tool call answers that the settings could not be read, and calls no plugin', async () => {
    failTheRead();
    const result = await callTool();

    expect(calls).toEqual([]);
    expect(result).toEqual({
      toolName: 'tide_high',
      success: false,
      result: null,
      error: "The saved settings for plugin tools could not be read, so 'tide_high' was not run. Try again.",
    });
  });

  it('the tool list keeps its built-in tools and calls no plugin', async () => {
    expect((await listedTools()).ids).toContain('tide_high');
    calls = [];
    failTheRead();
    const { status, ids } = await listedTools();

    expect(status).toBe(200);
    expect(ids).toContain('rng');
    expect(ids).not.toContain('tide_high');
    expect(calls).toEqual([]);
  });
});
