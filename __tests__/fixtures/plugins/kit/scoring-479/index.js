'use strict';

// A built plugin bundle, written by hand: a fixture for quilltap plugins validate
// (packages/quilltap/lib/__tests__/plugin-commands.test.js).
// Issue #479: contract 0 documented a scoring export the host never read.
exports.scoringPlugin = {
  metadata: { providerName: 'KIT_SCORE', displayName: 'Kit Scoring', description: 'Scores.', abbreviation: 'KSC' },
  config: { requiresApiKey: false, requiresBaseUrl: false },
  score: async () => ({ score: 0 }),
};
