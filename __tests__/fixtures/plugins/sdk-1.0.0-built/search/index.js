'use strict';

// A plugin bundle as esbuild writes one for a search plugin built on
// defineSearchProvider against @quilltap/plugin-sdk 1.0.0, whose request()
// takes three parameters (1.0.0 passed no base URL), with
// HOST_PROVIDED_MODULES external. Written by hand; see
// __tests__/unit/lib/plugins/sdk-100-plugins-compat.test.ts.
const runtime = require('@quilltap/plugin-sdk/runtime');

const API_URL = 'https://search.gearworks.example/find';

exports.plugin = runtime.defineSearchProvider({
  pluginName: 'qtap-plugin-gearworks-search',
  apiName: 'Gearworks Search',
  metadata: { providerName: 'GEARWORKS_SEARCH', displayName: 'Gearworks Search', description: 'Searches the Gearworks index.', abbreviation: 'GWS' },
  config: { requiresApiKey: true, apiKeyLabel: 'Gearworks Search Key', requiresBaseUrl: false },
  request: (query, maxResults, apiKey) => ({
    url: API_URL + '?q=' + encodeURIComponent(query) + '&n=' + maxResults,
    method: 'GET',
    headers: { 'X-Gear-Key': apiKey },
  }),
  parse: (json, maxResults) => (json.hits || []).slice(0, maxResults),
  statusMessages: { 401: 'The Gearworks key was refused.' },
});
