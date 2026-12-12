'use strict';

// A built plugin bundle, written by hand: a fixture for quilltap plugins validate
// (packages/quilltap/lib/__tests__/plugin-commands.test.js).
exports.moderationPlugin = {
  metadata: { providerName: 'KIT_MOD', displayName: 'Kit Moderation', description: 'A fixture moderation.', abbreviation: 'KMD' },
  config: { requiresApiKey: false, requiresBaseUrl: false },
  moderate: async () => ({ flagged: false, categories: [] }),
};
