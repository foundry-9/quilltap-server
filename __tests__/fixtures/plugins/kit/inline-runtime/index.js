'use strict';

// A built plugin bundle, written by hand: a fixture for quilltap plugins validate
// (packages/quilltap/lib/__tests__/plugin-commands.test.js).
// What a bundle that carries the SDK inline holds: the SDK's own host-service
// lookup (packages/plugin-sdk/src/contract/host-services.ts).
const HOST_SERVICE_GLOBALS = { createLogger: '__quilltap_logger_factory' };
const readFactory = () => globalThis[HOST_SERVICE_GLOBALS.createLogger];
readFactory();

exports.plugin = {
  metadata: { pluginId: 'kit-inline', displayName: 'Kit Inline' },
  prompts: [{ name: 'KIT', content: 'You are {{char}}.', modelHint: 'ANY', category: 'CREATIVE' }],
};
