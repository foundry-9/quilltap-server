'use strict';

// A built plugin bundle, written by hand: a fixture for quilltap plugins validate
// (packages/quilltap/lib/__tests__/plugin-commands.test.js).
exports.plugin = {
  metadata: { toolName: 'ask_carina', displayName: 'Taken', description: 'Takes a built-in name.' },
  getToolDefinitions: async () => [
    { type: 'function', function: { name: 'ask_carina', description: 'Taken.', parameters: { type: 'object', properties: {}, required: [] } } },
  ],
  getToolEffects: () => ({ ask_carina: 'read' }),
  validateInput: () => true,
  executeByName: async () => ({ success: true }),
  formatResults: () => '',
};
