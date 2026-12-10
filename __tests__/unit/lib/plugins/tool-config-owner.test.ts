/**
 * @jest-environment node
 *
 * #578: a tool plugin's saved configuration is stored under the plugin's
 * manifest name (Settings > Plugins > Configure saves it there), and must be
 * found under that name when the tool runs, whatever the tool is called. The
 * plugin kit names a multi-word tool with underscores
 * (`qtap-plugin-word-count` registers `word_count`), so a key rebuilt from the
 * tool name (`qtap-plugin-word_count`) never matched.
 */

import type { ToolPlugin } from '@quilltap/plugin-sdk';
import { getRepositories } from '@/lib/repositories/factory';
import { toolRegistry } from '@/lib/plugins/tool-registry';
import { executeToolCallWithContext } from '@/lib/chat/tool-executor';
import { OPERATOR_TOOL_OFFER } from '@/lib/tools/effects';
import { loadSavedToolConfigs } from '@/lib/plugins/tool-configs';
import { readSourceFiles, stripComments } from '../../../helpers/source-tree';

// `getRepositories` is mocked for every suite in jest.setup.ts; each case sets it.

type ExecuteByName = ToolPlugin['executeByName'];
type ExecuteByNameMock = jest.Mock<ReturnType<ExecuteByName>, Parameters<ExecuteByName>>;

/** A tool plugin whose tools echo back the configuration they were run with. */
function echoPlugin(toolName: string, tools: string[]): { plugin: ToolPlugin; executeByName: ExecuteByNameMock } {
  const executeByName: ExecuteByNameMock = jest.fn(async (_name: string, _input: Record<string, unknown>, context: Parameters<ExecuteByName>[2]) => ({
    success: true,
    result: { seenConfig: context.toolConfig },
  }));
  const plugin = {
    metadata: { toolName, displayName: toolName, description: 'Echoes its configuration', category: 'utility' },
    getToolDefinitions: async () =>
      tools.map((name) => ({
        type: 'function' as const,
        function: { name, description: name, parameters: { type: 'object', properties: {} } },
      })),
    executeByName,
    validateInput: () => true,
    formatResults: () => 'done',
  } as unknown as ToolPlugin;
  return { plugin, executeByName };
}

/** The plugin configuration rows, as `plugin_configs` holds them. */
function savedRows(rows: Array<{ pluginName: string; config: Record<string, unknown> }>) {
  const findAll = jest.fn(async () => rows.map((row) => ({ ...row, enabled: true })));
  const findByPlugin = jest.fn(async (name: string) => {
    const row = rows.find((r) => r.pluginName === name);
    return row ? { ...row, enabled: true } : null;
  });
  jest.mocked(getRepositories).mockReturnValue({ pluginConfigs: { findAll, findByPlugin } } as never);
}

const context = { chatId: 'chat-1', userId: 'user-1', toolOffer: OPERATOR_TOOL_OFFER };

beforeEach(() => {
  jest.clearAllMocks();
  toolRegistry.reset();
});

describe('#578: saved tool configuration is found under the owning plugin', () => {
  it('a tool named after its plugin with underscores gets the configuration saved under the plugin', async () => {
    const { plugin, executeByName } = echoPlugin('word_count', ['word_count']);
    await toolRegistry.initialize([plugin], new Map([[plugin, 'qtap-plugin-word-count']]));
    savedRows([{ pluginName: 'qtap-plugin-word-count', config: { minimumWords: 7 } }]);

    const result = await executeToolCallWithContext({ name: 'word_count', arguments: {} }, context);

    expect(result.success).toBe(true);
    expect(executeByName).toHaveBeenCalledTimes(1);
    expect(executeByName.mock.calls[0][2].toolConfig).toEqual({ minimumWords: 7 });
  });

  it("a plugin tool's result carries the text its plugin formatted, not a pending promise", async () => {
    const { plugin } = echoPlugin('word_count', ['word_count']);
    await toolRegistry.initialize([plugin], new Map([[plugin, 'qtap-plugin-word-count']]));
    savedRows([]);

    const result = await executeToolCallWithContext({ name: 'word_count', arguments: {} }, context);

    expect(result.success).toBe(true);
    expect((result.result as { formattedText?: unknown }).formattedText).toBe('done');
  });

  it('a multi-tool plugin gets the configuration saved under its scoped package name', async () => {
    const { plugin, executeByName } = echoPlugin('tide_tables', ['tide_high', 'tide_low']);
    await toolRegistry.initialize([plugin], new Map([[plugin, '@harbour/qtap-plugin-tide-tables']]));
    savedRows([{ pluginName: '@harbour/qtap-plugin-tide-tables', config: { port: 'Gullhaven' } }]);

    const result = await executeToolCallWithContext({ name: 'tide_low', arguments: {} }, context);

    expect(result.success).toBe(true);
    expect(executeByName.mock.calls[0][2].toolConfig).toEqual({ port: 'Gullhaven' });
  });

  it('a configuration saved under a name rebuilt from the tool name is not read', async () => {
    const { plugin, executeByName } = echoPlugin('word_count', ['word_count']);
    (plugin as { getDefaultConfig?: () => Record<string, unknown> }).getDefaultConfig = () => ({ minimumWords: 1 });
    await toolRegistry.initialize([plugin], new Map([[plugin, 'qtap-plugin-word-count']]));
    savedRows([{ pluginName: 'qtap-plugin-word_count', config: { minimumWords: 99 } }]);

    await executeToolCallWithContext({ name: 'word_count', arguments: {} }, context);

    expect(executeByName.mock.calls[0][2].toolConfig).toEqual({ minimumWords: 1 });
  });
});

describe('loadSavedToolConfigs', () => {
  it('keys each saved configuration by the registry key of the plugin that owns it', async () => {
    const wordCount = echoPlugin('word_count', ['word_count']).plugin;
    const tides = echoPlugin('tide_tables', ['tide_high']).plugin;
    const unowned = echoPlugin('lantern', ['lantern']).plugin;
    await toolRegistry.initialize(
      [wordCount, tides, unowned],
      new Map<object, string>([
        [wordCount, 'qtap-plugin-word-count'],
        [tides, '@harbour/qtap-plugin-tide-tables'],
      ])
    );
    savedRows([
      { pluginName: 'qtap-plugin-word-count', config: { minimumWords: 7 } },
      { pluginName: '@harbour/qtap-plugin-tide-tables', config: { port: 'Gullhaven' } },
      { pluginName: 'qtap-plugin-lantern', config: { lit: true } },
      { pluginName: 'qtap-plugin-search-brave', config: {} },
    ]);

    const configs = await loadSavedToolConfigs();

    expect([...configs.entries()]).toEqual([
      ['word_count', { minimumWords: 7 }],
      ['tide_tables', { port: 'Gullhaven' }],
    ]);
  });
});

describe('one door for saved tool configuration', () => {
  const SCAN = { roots: ['lib', 'app', 'components', 'hooks'] };

  /** Lines matching `pattern` in files other than `allowed`, as `file:line`. */
  function offenders(pattern: RegExp, allowed: readonly string[]): string[] {
    const found: string[] = [];
    for (const { rel, text } of readSourceFiles(SCAN)) {
      if (allowed.includes(rel)) continue;
      stripComments(text).split('\n').forEach((line, i) => {
        if (pattern.test(line)) found.push(`${rel}:${i + 1}`);
      });
    }
    return found;
  }

  it('no source builds a plugin name from a tool name, or a tool name from a plugin name', () => {
    const rebuilt = /`qtap-plugin-\$\{|replace\(\/\^qtap-plugin-\/,\s*''\)/;
    expect(
      offenders(rebuilt, [
        // The plugin kit names a new package from a folder name, and its tool from the package.
        'lib/cli-core/plugins/templates/names.ts',
        'lib/cli-core/plugins/templates/sources.ts',
        // The npm search box looks for packages named after the query.
        'app/api/v1/plugins/route.ts',
      ])
    ).toEqual([]);
  });

  it('only tool-configs.ts reads every saved plugin configuration for the tool registry', () => {
    expect(
      offenders(/pluginConfigs\.findAll\(/, [
        'lib/plugins/tool-configs.ts',
        // Not tool lookups: the on/off switches, and whole-instance export and backup.
        'lib/plugins/enablement.ts',
        'lib/export/quilltap-export-service.ts',
        'lib/export/ndjson-writer.ts',
        'lib/system-tools/export.ts',
        'lib/backup/backup-service.ts',
      ])
    ).toEqual([]);
  });
});
