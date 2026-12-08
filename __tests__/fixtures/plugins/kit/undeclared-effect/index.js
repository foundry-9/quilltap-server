'use strict';

// A built plugin bundle, written by hand: a fixture for quilltap plugins validate
// (packages/quilltap/lib/__tests__/plugin-commands.test.js).
exports.plugin = {
  metadata: { toolName: 'kit_echo', displayName: 'Echo', description: 'Echoes.' },
  getToolDefinitions: async () => [
    { type: 'function', function: { name: 'kit_echo', description: 'Echo the text.', parameters: { type: 'object', properties: {}, required: [] } } },
  ],
  validateInput: () => true,
  executeByName: async (toolName, input) => ({ success: true, result: input }),
  formatResults: (result) => JSON.stringify(result.result),
};
