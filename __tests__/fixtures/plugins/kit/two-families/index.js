'use strict';

// A built plugin bundle, written by hand: a fixture for quilltap plugins validate
// (packages/quilltap/lib/__tests__/plugin-commands.test.js).
exports.plugin = {
  metadata: { toolName: 'kit_both', displayName: 'Both', description: 'Two families.' },
  config: { requiresApiKey: false, requiresBaseUrl: false },
  getToolDefinitions: async () => [],
  getToolEffects: () => ({}),
  executeByName: async () => ({ success: true }),
  validateInput: () => true,
  executeSearch: async (query) => ({ success: true, results: [], totalFound: 0, query }),
  formatResults: () => '',
};
