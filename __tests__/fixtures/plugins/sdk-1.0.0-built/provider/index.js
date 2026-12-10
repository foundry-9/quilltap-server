'use strict';

// A plugin bundle as esbuild writes one for a chat provider built on
// OpenAICompatibleProvider against @quilltap/plugin-sdk 1.0.0, with
// HOST_PROVIDED_MODULES external. Written by hand; see
// __tests__/unit/lib/plugins/sdk-100-plugins-compat.test.ts.
const runtime = require('@quilltap/plugin-sdk/runtime');
const { OpenAICompatibleProvider } = require('@quilltap/plugin-sdk/openai-compatible');

const DEFAULT_BASE_URL = 'https://api.gearworks.example/v1';

class GearworksProvider extends OpenAICompatibleProvider {
  constructor(baseUrl) {
    super({ baseUrl: baseUrl || DEFAULT_BASE_URL, providerName: 'Gearworks', requireApiKey: true });
  }
}

exports.plugin = runtime.defineProvider({
  pluginName: 'qtap-plugin-gearworks',
  metadata: { providerName: 'GEARWORKS', displayName: 'Gearworks', description: 'Chat models from Gearworks.', abbreviation: 'GW' },
  config: { requiresApiKey: true, requiresBaseUrl: false, apiKeyLabel: 'Gearworks API Key', baseUrlDefault: DEFAULT_BASE_URL },
  provider: (baseUrl) => new GearworksProvider(baseUrl),
  text: {
    capabilities: { webSearch: false, toolUse: false },
    attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'No file attachments' },
    tools: { format: 'openai' },
  },
});
