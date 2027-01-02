/**
 * A tool plugin is given its own saved settings, or its own defaults when it
 * has none saved, and never another plugin's. Saved settings can hold tokens
 * and addresses (MCP's server list), so every path that calls into a plugin
 * with a configuration is checked here by what each plugin's functions were
 * called with: executing a tool, the search for the tool's owner, the turn's
 * offer and effects, and the tool list (`GET /api/v1/tools`).
 */

import type { ToolPlugin } from '@quilltap/plugin-sdk';
import { getRepositories, getRepositoriesSafe } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { toolRegistry } from '@/lib/plugins/tool-registry';
import { executeToolCallWithContext } from '@/lib/chat/tool-executor';
import { OPERATOR_TOOL_OFFER } from '@/lib/tools/effects';
import { loadSavedToolConfigs } from '@/lib/plugins/tool-configs';
import { GET as listTools } from '@/server/routes/v1/tools/route';
import { createMockRepositoryContainer, setupAuthMocks } from '../fixtures/mock-repositories';

// `getRepositories` is mocked for every suite in jest.setup.ts; each case sets it.

/** Every configuration a plugin's code was handed, by function. */
type Seen = Array<{ fn: string; config: unknown }>;

/** A tool plugin that records the configuration each of its functions is called with. */
function recordingPlugin(
  toolName: string,
  tools: string[],
  defaults?: Record<string, unknown>,
): { plugin: ToolPlugin; seen: Seen } {
  const seen: Seen = [];
  const plugin = {
    metadata: { toolName, displayName: toolName, description: 'Records its configuration', category: 'utility' },
    getToolDefinitions: async (config: unknown) => {
      seen.push({ fn: 'getToolDefinitions', config });
      return tools.map((name) => ({
        type: 'function' as const,
        function: { name, description: name, parameters: { type: 'object', properties: {} } },
      }));
    },
    isConfigured: (config: unknown) => {
      seen.push({ fn: 'isConfigured', config });
      return true;
    },
    getToolEffects: async (config: unknown) => {
      seen.push({ fn: 'getToolEffects', config });
      return Object.fromEntries(tools.map((name) => [name, 'read']));
    },
    getToolHierarchy: async (config: unknown) => {
      seen.push({ fn: 'getToolHierarchy', config });
      return tools.map((name) => ({ toolId: name, subgroupId: toolName, subgroupDisplayName: toolName }));
    },
    executeByName: async (_name: string, _input: unknown, context: { toolConfig: unknown }) => {
      seen.push({ fn: 'executeByName', config: context.toolConfig });
      return { success: true, result: { ok: true } };
    },
    validateInput: () => true,
    formatResults: () => 'done',
    ...(defaults ? { getDefaultConfig: () => ({ ...defaults }) } : {}),
  } as unknown as ToolPlugin;
  return { plugin, seen };
}

/** The `plugin_configs` rows, for the tool-config reader and the route's repositories. */
function savedRows(rows: Array<{ pluginName: string; config: Record<string, unknown> }>) {
  const findAllOrThrow = jest.fn(async () => rows.map((row) => ({ ...row, enabled: true })));
  const findByPlugin = jest.fn(async (name: string) => {
    const row = rows.find((r) => r.pluginName === name);
    return row ? { ...row, enabled: true } : null;
  });
  return { findAllOrThrow, findByPlugin };
}

/** Each distinct configuration a plugin was handed. */
function configsSeen(seen: Seen): unknown[] {
  const distinct: unknown[] = [];
  for (const { config } of seen) {
    if (!distinct.some((c) => JSON.stringify(c) === JSON.stringify(config))) distinct.push(config);
  }
  return distinct;
}

const context = { chatId: 'chat-1', userId: 'user-1', toolOffer: OPERATOR_TOOL_OFFER };
const TIDE_SECRET = { token: 'tide-secret', endpoint: 'https://tides.example.test' };
const LANTERN_DEFAULTS = { wick: 'cotton' };

let tides: ReturnType<typeof recordingPlugin>;
let lantern: ReturnType<typeof recordingPlugin>;

beforeEach(async () => {
  jest.clearAllMocks();
  toolRegistry.reset();
  // Tides has saved settings; the lantern has none and declares defaults.
  tides = recordingPlugin('tide_tables', ['tide_high', 'tide_low']);
  lantern = recordingPlugin('lantern', ['lamp_light', 'lamp_dim'], LANTERN_DEFAULTS);
  await toolRegistry.initialize(
    [tides.plugin, lantern.plugin],
    new Map<object, string>([
      [tides.plugin, 'qtap-plugin-tide-tables'],
      [lantern.plugin, 'qtap-plugin-lantern'],
    ]),
  );
  jest
    .mocked(getRepositories)
    .mockReturnValue({ pluginConfigs: savedRows([{ pluginName: 'qtap-plugin-tide-tables', config: TIDE_SECRET }]) } as never);
});

describe('a tool call hands each plugin only its own settings', () => {
  it('a multi-tool plugin with nothing saved gets its defaults, never another plugin\'s settings, owner search included', async () => {
    const result = await executeToolCallWithContext({ name: 'lamp_dim', arguments: {} }, context);

    expect(result.success).toBe(true);
    expect(lantern.seen.find((s) => s.fn === 'executeByName')?.config).toEqual(LANTERN_DEFAULTS);
    expect(configsSeen(lantern.seen)).toEqual([LANTERN_DEFAULTS]);
    expect(configsSeen(tides.seen)).toEqual([TIDE_SECRET]);
  });

  it('a plugin whose only row is its on/off switch (no settings) gets its defaults', async () => {
    jest.mocked(getRepositories).mockReturnValue({
      pluginConfigs: savedRows([
        { pluginName: 'qtap-plugin-tide-tables', config: TIDE_SECRET },
        { pluginName: 'qtap-plugin-lantern', config: {} },
      ]),
    } as never);

    await executeToolCallWithContext({ name: 'lamp_light', arguments: {} }, context);

    expect(lantern.seen.find((s) => s.fn === 'executeByName')?.config).toEqual(LANTERN_DEFAULTS);
  });

  it('a multi-tool plugin with saved settings gets exactly them', async () => {
    await executeToolCallWithContext({ name: 'tide_low', arguments: {} }, context);

    expect(tides.seen.find((s) => s.fn === 'executeByName')?.config).toEqual(TIDE_SECRET);
    expect(configsSeen(tides.seen)).toEqual([TIDE_SECRET]);
    expect(configsSeen(lantern.seen).every((c) => JSON.stringify(c) === JSON.stringify(LANTERN_DEFAULTS))).toBe(true);
  });

  it('a static tool\'s settings are not handed to another plugin during the owner search', async () => {
    toolRegistry.reset();
    const wordCount = recordingPlugin('word_count', ['word_count']);
    // Registered first, so the owner search asks the lantern before the word counter.
    await toolRegistry.initialize(
      [lantern.plugin, wordCount.plugin],
      new Map<object, string>([
        [lantern.plugin, 'qtap-plugin-lantern'],
        [wordCount.plugin, 'qtap-plugin-word-count'],
      ]),
    );
    jest
      .mocked(getRepositories)
      .mockReturnValue({ pluginConfigs: savedRows([{ pluginName: 'qtap-plugin-word-count', config: { minimumWords: 7 } }]) } as never);

    await executeToolCallWithContext({ name: 'word_count', arguments: {} }, context);

    expect(wordCount.seen.find((s) => s.fn === 'executeByName')?.config).toEqual({ minimumWords: 7 });
    expect(configsSeen(wordCount.seen)).toEqual([{ minimumWords: 7 }]);
    expect(configsSeen(lantern.seen)).toEqual([LANTERN_DEFAULTS]);
  });
});

describe('the turn\'s offer hands each plugin only its own settings', () => {
  it('definitions, groups and effects', async () => {
    const saved = await loadSavedToolConfigs();

    const listings = await toolRegistry.listPluginTools(saved);

    expect(listings.map((l) => [l.pluginName, l.tools.length, l.hierarchy.length, l.effects.size])).toEqual([
      ['tide_tables', 2, 2, 2],
      ['lantern', 2, 2, 2],
    ]);
    expect(configsSeen(tides.seen)).toEqual([TIDE_SECRET]);
    expect(configsSeen(lantern.seen)).toEqual([LANTERN_DEFAULTS]);
  });
});

describe('the tool list hands each plugin only its own settings', () => {
  it('GET /api/v1/tools', async () => {
    const repos = createMockRepositoryContainer();
    Object.assign(repos.pluginConfigs, savedRows([{ pluginName: 'qtap-plugin-tide-tables', config: TIDE_SECRET }]));
    jest.mocked(getRepositories).mockReturnValue(repos as never);
    jest.mocked(getRepositoriesSafe).mockResolvedValue(repos as never);
    setupAuthMocks(jest.mocked(getServerSession) as never, repos);

    const toolsUrl = new URL('http://localhost/api/v1/tools?includeSchemas=true');
    const res = await listTools({ url: toolsUrl.toString(), method: 'GET', headers: new Headers() } as never);
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.tools.map((t: { id: string }) => t.id)).toEqual(expect.arrayContaining(['tide_high', 'lamp_dim']));
    expect(configsSeen(tides.seen)).toEqual([TIDE_SECRET]);
    expect(configsSeen(lantern.seen)).toEqual([LANTERN_DEFAULTS]);
  });
});
