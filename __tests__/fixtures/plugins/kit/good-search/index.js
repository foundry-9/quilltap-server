'use strict';

// A built plugin bundle, written by hand: a fixture for quilltap plugins validate
// (packages/quilltap/lib/__tests__/plugin-commands.test.js).
exports.plugin = {
  metadata: { providerName: 'KIT_SEARCH', displayName: 'Kit Search', description: 'A fixture search.', abbreviation: 'KS' },
  config: { requiresApiKey: false, requiresBaseUrl: false },
  executeSearch: async (query) => ({ success: true, results: [], totalFound: 0, query }),
  formatResults: (results) => results.map((r) => r.title).join('\n'),
};
