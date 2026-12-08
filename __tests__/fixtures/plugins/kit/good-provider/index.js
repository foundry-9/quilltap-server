'use strict';

// A built plugin bundle, written by hand: a fixture for quilltap plugins validate
// (packages/quilltap/lib/__tests__/plugin-commands.test.js).
// Contract 1 lends zod; requiring it proves the lending works from a checkout.
const { z } = require('zod');

const Models = z.array(z.string());

exports.plugin = {
  metadata: { providerName: 'KIT_MODELS', displayName: 'Kit Models', description: 'A fixture provider.', abbreviation: 'KM' },
  config: { requiresApiKey: true, requiresBaseUrl: false },
  validateApiKey: async () => true,
  text: {
    createProvider: () => ({}),
    getAvailableModels: async () => Models.parse(['kit-small', 'kit-large']),
    capabilities: { webSearch: false },
    attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'None' },
  },
};
