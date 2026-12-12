'use strict';

// A plugin bundle as esbuild writes one for a tool plugin built against
// @quilltap/plugin-sdk 1.0.0 with HOST_PROVIDED_MODULES external: the plugin's
// own code, and require() calls for what Quilltap lends. Written by hand; see
// __tests__/unit/lib/plugins/sdk-100-plugins-compat.test.ts.
const sdk = require('@quilltap/plugin-sdk');
const runtime = require('@quilltap/plugin-sdk/runtime');

const TOOL_NAME = 'cog_count';
const logger = runtime.createPluginLogger('qtap-plugin-cog-count');

exports.plugin = {
  metadata: { toolName: TOOL_NAME, displayName: 'Cog Count', description: 'Counts the cogs in a list.' },
  getToolDefinitions: async () => [
    {
      type: 'function',
      function: {
        name: TOOL_NAME,
        description: 'Count the cogs in a list.',
        parameters: { type: 'object', properties: { cogs: { type: 'array', items: { type: 'string' } } }, required: ['cogs'] },
      },
    },
  ],
  getToolEffects: () => ({ [TOOL_NAME]: 'none' }),
  validateInput: (input) => typeof input === 'object' && input !== null && Array.isArray(input.cogs),
  executeByName: async (toolName, input) => {
    if (toolName !== TOOL_NAME) throw runtime.pluginError(sdk.PLUGIN_ERROR_CODES.MODEL_NOT_FOUND, 'Unknown tool: ' + toolName);
    logger.debug('Counted cogs', { cogs: input.cogs.length });
    return { success: true, result: { cogs: input.cogs.length, lentSdk: sdk.SDK_VERSION } };
  },
  formatResults: (result) => (result.success ? 'There are ' + result.result.cogs + ' cogs.' : 'Error: ' + result.error),
};
