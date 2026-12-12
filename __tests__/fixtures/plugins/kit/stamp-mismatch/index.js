'use strict';

// A built plugin bundle, written by hand: a fixture for quilltap plugins validate
// (packages/quilltap/lib/__tests__/plugin-commands.test.js).
exports.plugin = {
  metadata: { pluginId: 'kit-prompts', displayName: 'Kit Prompts' },
  prompts: [{ name: 'KIT', content: 'You are {{char}}.', modelHint: 'ANY', category: 'CREATIVE' }],
};
