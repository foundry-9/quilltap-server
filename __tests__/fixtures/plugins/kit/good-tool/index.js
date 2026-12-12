'use strict';

// A built plugin bundle, written by hand: a fixture for quilltap plugins validate
// (packages/quilltap/lib/__tests__/plugin-commands.test.js).
const { createPluginLogger } = require('@quilltap/plugin-sdk/runtime');

const logger = createPluginLogger('qtap-plugin-kit-tool');

const definition = {
  type: 'function',
  function: {
    name: 'kit_tally',
    description: 'Count the words in a text.',
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
};

exports.plugin = {
  metadata: { toolName: 'kit_tally', displayName: 'Tally', description: 'Counts words.' },
  getToolDefinitions: async () => [definition],
  getToolEffects: () => ({ kit_tally: 'none' }),
  validateInput: (input) => typeof input === 'object' && input !== null && typeof input.text === 'string',
  executeByName: async (toolName, input) => {
    logger.debug('Tallying', { toolName });
    return { success: true, result: { words: String(input.text).split(/\s+/).filter(Boolean).length } };
  },
  formatResults: (result) => JSON.stringify(result.result),
};
