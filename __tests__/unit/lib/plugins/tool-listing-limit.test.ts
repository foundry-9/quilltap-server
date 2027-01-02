/**
 * #1685: a plugin's listing of its tools has a limit.
 *
 * A reply, a tool call and the tool list wait at most 30 seconds for the
 * plugins to list their tools (`getToolDefinitions`, `getToolEffects` and
 * `getToolHierarchy` together) and then go on without the tools of a plugin
 * that has not finished. Its listing is left running: whoever asks next joins
 * it, and an answer that comes late serves a later reply. Stop ends the wait.
 *
 * The real registry, tool builder, executor and route, on a clock moved by hand.
 */

import type { ToolPlugin } from '@quilltap/plugin-sdk';
import { getServerSession } from '@/lib/auth/session';
import { executeToolCallWithContext } from '@/lib/chat/tool-executor';
import { runWithTurnControl, stopActiveTurns } from '@/lib/chat/turn-control';
import type { PluginConfig } from '@/lib/schemas/types';
import { createLLMProvider } from '@/lib/llm';
import { toolRegistry } from '@/lib/plugins/tool-registry';
import { allowRunsAfterUnlock, runStoppable, stopRunsForLock } from '@/lib/process/stoppable-runs';
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory';
import { buildTools, type BuildToolsOptions } from '@/lib/services/chat-message/streaming.service';
import { OPERATOR_TOOL_OFFER } from '@/lib/tools/effects';
import { GET as listTools } from '@/server/routes/v1/tools/route';
import { fakeRepositories } from '../../../helpers/fake-repositories';
import { DEFAULT_MOCK_USER } from '../fixtures/mock-repositories';

jest.mock('@/lib/llm', () => ({ createLLMProvider: jest.fn() }));

const LIMIT = 30_000;
const never = () => new Promise<never>(() => {});
const after = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

const definition = (name: string) => ({
  type: 'function' as const,
  function: { name, description: 'x', parameters: { type: 'object', properties: {} } },
});

/** A plugin `key` with one tool, `<key>_tool`, unless `extra` says otherwise. */
function plugin(key: string, extra: object = {}): ToolPlugin {
  return {
    metadata: { toolName: key, displayName: `The ${key}`, description: key, category: 'utility' },
    getToolDefinitions: async () => [definition(`${key}_tool`)],
    executeByName: async () => ({ success: true, result: 'ok' }),
    validateInput: () => true,
    formatResults: () => `formatted by ${key}`,
    ...extra,
  } as unknown as ToolPlugin;
}
const stuck = (key = 'stuck') => plugin(key, { getToolDefinitions: jest.fn(never) });

/** The saved settings rows, as the database gives them. */
let rows: PluginConfig[];
const saveSettings = (pluginName: string, config: Record<string, unknown>) => {
  rows = [{
    id: '11111111-1111-4111-8111-111111111111', pluginName, enabled: true, config,
    createdAt: '2026-12-10T00:00:00.000Z', updatedAt: '2026-12-10T00:00:00.000Z',
  }];
};

const turn = async (options: Partial<BuildToolsOptions> = {}): Promise<string[]> => {
  const built = await buildTools({
    connectionProfile: {
      id: 'profile-1', provider: 'OLLAMA', modelName: 'some-unknown-9b', baseUrl: 'http://localhost:11434',
      pseudoToolMode: 'native', allowToolUse: true, maxContext: 200000,
    } as never,
    userId: 'user-1',
    ...options,
  });
  return built.tools.map((t) => (t as { function: { name: string } }).function.name);
};

const call = (name: string) =>
  executeToolCallWithContext({ name, arguments: {} }, { chatId: 'chat-1', userId: 'user-1', toolOffer: OPERATOR_TOOL_OFFER });

/** Where a promise stands, without waiting for it. */
function watch<T>(promise: Promise<T>): { value?: T; done: boolean } {
  const seen: { value?: T; done: boolean } = { done: false };
  promise.then((value) => { seen.value = value; seen.done = true; }, () => { seen.done = true; });
  return seen;
}
const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms);
/** What `promise` comes to within `ms`; fails when it takes longer. */
async function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  const seen = watch(promise);
  await pass(ms);
  expect(seen.done).toBe(true);
  return promise;
}

beforeEach(() => {
  jest.useFakeTimers();
  rows = [];
  const { container } = fakeRepositories({
    pluginConfigs: { findAllOrThrow: async () => rows },
    users: { findById: async () => DEFAULT_MOCK_USER as never },
  });
  jest.mocked(getRepositories).mockReturnValue(container);
  jest.mocked(getRepositoriesSafe).mockResolvedValue(container);
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: DEFAULT_MOCK_USER.id } } as never);
  jest.mocked(createLLMProvider).mockResolvedValue({ supportsWebSearch: false } as never);
  toolRegistry.reset();
});
afterEach(() => {
  jest.useRealTimers();
  toolRegistry.reset();
});

describe("a turn's offer", () => {
  it('waits 30 seconds for a plugin that never lists its tools, then goes ahead with the others', async () => {
    await toolRegistry.initialize([stuck(), plugin('calm')]);
    const offer = watch(turn());
    await pass(LIMIT - 100);
    expect(offer.done).toBe(false);
    await pass(200);
    expect(offer.value).toContain('calm_tool');
    expect(offer.value).toContain('rng');
  });

  it('waits once for two such plugins, not once for each', async () => {
    await toolRegistry.initialize([stuck('first'), stuck('second'), plugin('calm')]);
    expect(await within(LIMIT + 100, turn())).toContain('calm_tool');
  });

  it.each(['getToolEffects', 'getToolHierarchy'])('leaves out a plugin that never answers %s', async (method) => {
    await toolRegistry.initialize([plugin('half', { [method]: never }), plugin('calm')]);
    // A switched-off tool makes the offer read the hierarchy, too.
    const offered = await within(LIMIT + 100, turn({ disabledTools: ['whisper'] }));
    expect(offered).toContain('calm_tool');
    expect(offered).not.toContain('half_tool');
  });

  it('counts the three listing calls together', async () => {
    const slow = plugin('slow', {
      getToolDefinitions: () => after(20_000, [definition('slow_tool')]),
      getToolEffects: () => after(20_000, { slow_tool: 'read' }),
      getToolHierarchy: () => after(20_000, []),
    });
    await toolRegistry.initialize([slow]);
    expect(await within(LIMIT + 100, turn({ disabledTools: ['whisper'] }))).not.toContain('slow_tool');
  });

  it('offers nothing of a plugin that is not set up, and still lets it see its settings', async () => {
    const getToolEffects = jest.fn(async () => ({}));
    const unset = plugin('unset', { isConfigured: () => false, getToolDefinitions: jest.fn(), getToolEffects });
    await toolRegistry.initialize([unset]);
    expect(await within(0, turn())).not.toContain('unset_tool');
    expect(unset.getToolDefinitions).not.toHaveBeenCalled();
    // The MCP connector closes the connections of a removed server at any call.
    expect(getToolEffects).toHaveBeenCalledTimes(1);
  });

  it('does not wait at all on a surface that is offered no plugin tools', async () => {
    const hung = stuck();
    await toolRegistry.initialize([hung]);
    await within(0, turn({ onlyTools: [] }));
    await within(0, turn({ pluginToolAllowlist: [] }));
    expect(hung.getToolDefinitions).not.toHaveBeenCalled();
  });
});

describe('Stop ends the wait', () => {
  it("while a turn's offer is built", async () => {
    await toolRegistry.initialize([stuck()]);
    void runWithTurnControl('chat-1', () => turn());
    await pass(10);
    expect(await within(0, stopActiveTurns('chat-1', { settleTimeoutMs: 1000 }))).toEqual({ stopped: 1, settled: true });
  });

  it('while an offer is built in a run that the lock stops', async () => {
    await toolRegistry.initialize([stuck()]);
    const run = watch(runStoppable('one-shot', () => turn()));
    await pass(10);
    try {
      await within(0, stopRunsForLock(1000));
      expect(run.done).toBe(true);
    } finally {
      allowRunsAfterUnlock();
    }
  });

  it('while the result of a finished tool call waits to be formatted', async () => {
    let listings = 0;
    await toolRegistry.initialize([plugin('calm', {
      getToolDefinitions: () => (listings++ === 0 ? Promise.resolve([definition('calm_tool')]) : never()),
    })]);
    const answer = watch(runWithTurnControl('chat-1', () => call('calm_tool')));
    await pass(10);
    expect(answer.done).toBe(false);
    await within(0, stopActiveTurns('chat-1', { settleTimeoutMs: 1000 }));
    expect(answer.value).toMatchObject({ success: true });
  });
});

describe('the listing is left running', () => {
  it('is joined by the replies that come while it runs, never started again beside itself', async () => {
    const hung = stuck();
    await toolRegistry.initialize([hung]);
    await within(LIMIT + 100, turn());
    await within(LIMIT + 100, turn());
    await within(LIMIT + 100, Promise.all([turn(), turn()]));
    expect(hung.getToolDefinitions).toHaveBeenCalledTimes(1);
  });

  it('serves the reply that joined it, each reply having its own 30 seconds', async () => {
    await toolRegistry.initialize([plugin('slow', { getToolDefinitions: () => after(45_000, [definition('slow_tool')]) })]);
    expect(await within(LIMIT + 100, turn())).not.toContain('slow_tool');
    expect(await within(LIMIT, turn())).toContain('slow_tool');
  });

  it('serves a later reply with an answer that came while nobody waited, even to a plugin that is always slow', async () => {
    await toolRegistry.initialize([plugin('slow', { getToolDefinitions: () => after(45_000, [definition('slow_tool')]) })]);
    expect(await within(LIMIT + 100, turn())).not.toContain('slow_tool');
    await pass(60_000);
    expect(await within(LIMIT + 100, turn())).toContain('slow_tool');
  });

  it('does not keep a late answer once the plugin has answered in time', async () => {
    const waits = [45_000, 0, 200_000];
    await toolRegistry.initialize([plugin('slow', { getToolDefinitions: () => after(waits.shift()!, [definition('slow_tool')]) })]);
    await within(LIMIT + 100, turn());
    await pass(60_000);
    expect(await within(100, turn())).toContain('slow_tool');
    expect(await within(LIMIT + 100, turn())).not.toContain('slow_tool');
  });

  it('a late rejection is not an unhandled one, and the next reply asks again', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const failing = plugin('failing', {
        getToolDefinitions: jest.fn(() => after(45_000, null).then(() => { throw new Error('the harbor is shut'); })),
      });
      await toolRegistry.initialize([failing]);
      await within(LIMIT + 100, turn());
      await pass(60_000);
      jest.useRealTimers();
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
      jest.useFakeTimers();
      await within(LIMIT + 100, turn());
      expect(failing.getToolDefinitions).toHaveBeenCalledTimes(2);
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('asks afresh when the settings changed, and never uses a list made from the old ones', async () => {
    const configured = plugin('mill', {
      getToolDefinitions: (config: { site?: string }) =>
        config.site === 'new' ? Promise.resolve([definition('new_mill')]) : after(45_000, [definition('old_mill')]),
    });
    await toolRegistry.initialize([configured], new Map([[configured, 'qtap-plugin-mill']]));
    saveSettings('qtap-plugin-mill', { site: 'old' });
    await within(LIMIT + 100, turn());
    saveSettings('qtap-plugin-mill', { site: 'new' });
    expect(await within(0, turn())).toContain('new_mill');
    await pass(60_000);
    const offered = await within(0, turn());
    expect(offered).toContain('new_mill');
    expect(offered).not.toContain('old_mill');
  });

  it('asks afresh after the plugins were reloaded', async () => {
    const hung = stuck();
    await toolRegistry.initialize([hung]);
    await within(LIMIT + 100, turn());
    await toolRegistry.initialize([hung]);
    await within(LIMIT + 100, turn());
    expect(hung.getToolDefinitions).toHaveBeenCalledTimes(2);
  });
});

describe('a tool call', () => {
  it("of another plugin is run, and its result formatted, within the limit", async () => {
    await toolRegistry.initialize([stuck(), plugin('calm')]);
    expect(await within(LIMIT + 100, call('calm_tool'))).toMatchObject({
      success: true, result: { formattedText: 'formatted by calm' },
    });
  });

  it('of another plugin does not wait again for a listing that has already outlived a wait', async () => {
    await toolRegistry.initialize([stuck(), plugin('calm')]);
    await within(LIMIT + 100, turn());
    expect(await within(0, call('calm_tool'))).toMatchObject({ success: true });
  });

  it('goes to the plugin registered first when two have a tool of that name', async () => {
    const ran: string[] = [];
    const twin = (key: string, ms: number) => plugin(key, {
      getToolDefinitions: () => after(ms, [definition('twin_tool')]),
      executeByName: async () => { ran.push(key); return { success: true }; },
    });
    await toolRegistry.initialize([twin('first', 5_000), twin('second', 0)]);
    await within(LIMIT, call('twin_tool'));
    expect(ran).toEqual(['first']);
  });

  it('whose owner cannot be told says which plugin did not answer, and not that there is no such tool', async () => {
    await toolRegistry.initialize([stuck(), plugin('calm')]);
    const answer = await within(LIMIT + 100, call('stuck_tool'));
    expect(answer.success).toBe(false);
    expect(answer.error).toContain("'stuck_tool' was not run");
    expect(answer.error).toContain('The stuck did not list its tools within 30 seconds');
  });
});

describe('GET /api/v1/tools', () => {
  const list = async () => {
    const res = await listTools({ url: 'http://localhost/api/v1/tools', method: 'GET', headers: new Headers() } as never);
    return ((await res.json()) as { tools: Array<{ id: string }> }).tools.map((t) => t.id);
  };

  it.each(['getToolDefinitions', 'getToolHierarchy'])('answers without the plugin that never answers %s', async (method) => {
    await toolRegistry.initialize([plugin('stuck', { [method]: never }), plugin('calm')]);
    const ids = await within(LIMIT + 100, list());
    expect(ids).toContain('calm_tool');
    expect(ids).toContain('rng');
    expect(ids).not.toContain('stuck_tool');
  });
});

describe("the plugin's card", () => {
  const MISSED = expect.stringContaining('within 30 seconds');

  it('says that the plugin did not answer in time, until it does', async () => {
    const waits = [45_000, 0];
    const slow = plugin('slow', { getToolDefinitions: () => after(waits.shift()!, [definition('slow_tool')]) });
    const calm = plugin('calm');
    await toolRegistry.initialize([slow, calm]);
    await within(LIMIT + 100, turn());
    expect(toolRegistry.getErrorsForPlugin(slow)).toEqual([MISSED]);
    expect(toolRegistry.getErrorsForPlugin(calm)).toEqual([]);

    // A late answer is still a late one; the next that comes in time clears it.
    await pass(60_000);
    expect(toolRegistry.getErrorsForPlugin(slow)).toEqual([MISSED]);
    await within(100, turn());
    expect(toolRegistry.getErrorsForPlugin(slow)).toEqual([]);
  });

  it('says nothing of a wait that Stop ended', async () => {
    const hung = stuck();
    await toolRegistry.initialize([hung]);
    void runWithTurnControl('chat-1', () => turn());
    await pass(10);
    await within(0, stopActiveTurns('chat-1', { settleTimeoutMs: 1000 }));
    await pass(LIMIT * 2);
    expect(toolRegistry.getErrorsForPlugin(hung)).toEqual([]);
  });

  it('is not marked by a listing that began before the plugins were reloaded', async () => {
    const before = plugin('mill', { getToolDefinitions: () => after(45_000, [definition('rng')]) });
    await toolRegistry.initialize([before]);
    await within(LIMIT + 100, turn());
    const reloaded = plugin('mill');
    await toolRegistry.initialize([reloaded]);
    await pass(60_000);
    expect(toolRegistry.getErrorsForPlugin(reloaded)).toEqual([]);
    expect(await within(0, turn())).toContain('mill_tool');
  });
});

it('start-up asks no plugin for its tools', async () => {
  const hung = stuck();
  await toolRegistry.initialize([hung]);
  expect(hung.getToolDefinitions).not.toHaveBeenCalled();
});
