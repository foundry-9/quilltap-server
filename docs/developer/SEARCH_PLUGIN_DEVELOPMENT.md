# Quilltap Search Provider Plugin Development Guide

A search provider plugin supplies the backend for Quilltap's built-in `search_web` tool. The tool is part of Quilltap; your plugin says how to ask a search API and how to read its answer. This guide covers plugin contract 1 (Quilltap 4.17 and later). It starts from the plugin kit in the `quilltap` command line and then explains the interface.

Related guides: [Tool plugins](TOOL_PLUGIN_DEVELOPMENT.md), [Provider plugins](PROVIDER_PLUGIN_DEVELOPMENT.md), [System prompt plugins](SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md), the [manifest reference](PLUGIN_MANIFEST.md), the [SDK README](../../packages/plugin-sdk/README.md), the user-facing [Plugins from the Command Line](../../help/cli-plugins.md) and [Web Search Provider](../../help/web-search-provider.md).

## Moving a plugin from @quilltap/plugin-types / plugin-utils to contract 1

| Was | Now |
|---|---|
| `@quilltap/plugin-types` (types) and `@quilltap/plugin-utils` (helpers) | `@quilltap/plugin-sdk` as a devDependency; import from `@quilltap/plugin-sdk` and `@quilltap/plugin-sdk/runtime` |
| Bundle your own copy, or mark the packages external and hope | Mark `HOST_PROVIDED_MODULES` (and Node built-ins) external; Quilltap lends them. `zod` is lent, so input validation can use it |
| React lent by the host | Not lent. Contract 1 has no React surface; bundle anything else you import |
| `compatibility.quilltapVersion` | Delete it; the build stamps `contract` and `sdkVersion` (`stampManifest`, `stampPackageJson`) |
| A tool's `validateInput(input)` | `validateInput(input, toolName)` |
| `renderIcon`, `colors` | `icon` (`PluginIconData`) |
| Legacy tool methods (`getToolDefinition`, `execute`, `getMultipleToolDefinitions`) | `getToolDefinitions` + `executeByName` |
| Undeclared tool effects | `getToolEffects` for every tool |
| A flat `TextProviderPlugin` (`createProvider`, `createImageProvider`, `createEmbeddingProvider`, `toolFormat`, …) | `ProviderPlugin` with `text`, `image` and `embedding` parts (`defineProvider` builds one) |
| `PluginError`, `ApiKeyError`, `RateLimitError`, … | `pluginError(code, message)` with `PLUGIN_ERROR_CODES` |
| Copying into `plugins/installed` or `plugins/site` | `quilltap plugins link <dir>` |
| Hand-rolled tests | `node --test` with `@quilltap/plugin-sdk/testing`, then `quilltap plugins validate` |

Search plugins have no tool methods, so most rows do not apply to them; the ones that do are the package change, the stamp, the lent modules and the tests. As of 4.17 Quilltap loads only stamped plugins. An unstamped one shows "Not loaded" on its card in Settings > Plugins.

## Start from the kit

```sh
npx quilltap plugins create search ./qtap-plugin-search-example
cd qtap-plugin-search-example
npm install
npm test
npx quilltap plugins validate .
npx quilltap plugins link . --instance <name>
```

The plugin name must be `qtap-plugin-<words>` or `@scope/qtap-plugin-<words>`. The kit writes:

| File | What it is |
|---|---|
| `package.json` | devDependencies `@quilltap/plugin-sdk`, `zod`, `esbuild`, `typescript`; scripts `build`, `typecheck`, `test`, `validate`; keyword `quilltap-plugin`; `files` lists what gets published |
| `manifest.json` | name, version, `main: "index.js"`, `capabilities: ["SEARCH_PROVIDER"]`, `searchProviderConfig`, `permissions` |
| `src/index.ts` | the plugin |
| `build.mjs` | esbuild, then the two stamps |
| `test/plugin.test.mjs` | `node --test` against the built bundle |
| `tsconfig.json`, `README.md`, `.gitignore` | as named |

### manifest.json

```json
{
  "name": "qtap-plugin-search-example",
  "title": "Search Example",
  "version": "0.1.0",
  "main": "index.js",
  "capabilities": ["SEARCH_PROVIDER"],
  "category": "INTEGRATION",
  "searchProviderConfig": {
    "providerName": "SEARCH_EXAMPLE",
    "displayName": "Search Example",
    "description": "Web search through Search Example, for the search_web tool.",
    "abbreviation": "SEA",
    "requiresApiKey": true,
    "apiKeyLabel": "Search Example API Key",
    "requiresBaseUrl": false
  },
  "permissions": { "network": ["api.example.com"], "fileSystem": [], "environment": [], "database": false, "userData": false },
  "keywords": ["quilltap", "quilltap-plugin", "search"]
}
```

`providerName` is upper-case letters, digits and underscores, starting with a letter. `abbreviation` is 2 to 4 upper-case characters and is drawn on the default icon. `permissions` is a declaration: it is not enforced and the app does not show it; `quilltap plugins validate` prints it, and your README should repeat it. There is no `compatibility` block; the build adds `"contract": 1` and `"sdkVersion"`.

### src/index.ts

The kit's example calls a placeholder API with `fetch`:

```ts
import type { SearchOutput, SearchProviderPlugin, SearchResult } from '@quilltap/plugin-sdk';
import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';

export const plugin: SearchProviderPlugin = {
  metadata: { providerName: 'SEARCH_EXAMPLE', displayName: 'Search Example', description: '…', abbreviation: 'SEA' },
  config: { requiresApiKey: true, apiKeyLabel: 'Search Example API Key', requiresBaseUrl: false },

  executeSearch: async (query, maxResults, apiKey): Promise<SearchOutput> => {
    // call the API; on success:
    return { success: true, results: [/* SearchResult[] */], totalFound: 0, query };
    // on failure: { success: false, error: 'Search answered 401', totalFound: 0, query }
  },

  formatResults: (results) =>
    results.map((r, i) => '[' + (i + 1) + '] ' + r.title + '\n' + r.url + '\n' + r.snippet).join('\n\n'),
};
```

The module exports `plugin`. One module provides one family (a search provider is not also a tool or a provider).

## The interface

`SearchProviderPlugin` is defined in `packages/plugin-sdk/src/contract/plugins/search-provider.ts`.

| Member | Required | Purpose |
|---|---|---|
| `metadata` | yes | `providerName`, `displayName`, `description`, `abbreviation` |
| `config` | yes | `requiresApiKey`, `apiKeyLabel?`, `requiresBaseUrl`, `baseUrlDefault?` |
| `executeSearch(query, maxResults, apiKey, baseUrl?)` | yes | Run the search; answer a `SearchOutput` |
| `formatResults(results)` | yes | The text the model reads |
| `validateApiKey(apiKey, baseUrl?)` | no | Cheap call that answers whether the key works |
| `icon` | no | `PluginIconData` (SVG). Without one, Quilltap draws the abbreviation |
| `dispose()` | no | Release what the plugin holds; called when the plugin leaves the registries; 5-second limit |

A `SearchResult` is `{ title, url, snippet, publishedDate? }`. A `SearchOutput` is `{ success, results?, error?, totalFound, query }`: set `results` when `success` is true and `error` (a message a user can act on) when it is false.

### The shortcut: `defineSearchProvider`

Most search APIs are one HTTP request and a JSON answer. `defineSearchProvider` (from `@quilltap/plugin-sdk/runtime`) builds the whole plugin from four things: how to make the request, how to read the answer, and what to tell the user when the API refuses. It supplies `executeSearch` with the SDK's 30-second `search` budget and one error envelope, a `validateApiKey` that runs a one-result search under the 15-second `keyCheck` budget, and a `formatResults` that numbers each result with its date, title, URL and summary. The bundled Brave plugin (`plugins/dist/qtap-plugin-search-brave/index.ts`) is built this way:

```ts
import type { SearchProviderPlugin, SearchResult } from '@quilltap/plugin-sdk';
import { defineSearchProvider } from '@quilltap/plugin-sdk/runtime';

export const plugin: SearchProviderPlugin = defineSearchProvider({
  pluginName: 'qtap-plugin-search-example',
  apiName: 'Example Search API',
  metadata: { providerName: 'SEARCH_EXAMPLE', displayName: 'Search Example', description: '…', abbreviation: 'SEA' },
  config: { requiresApiKey: true, apiKeyLabel: 'Search Example API Key', requiresBaseUrl: false },

  request: (query, maxResults, apiKey) => ({
    url: 'https://api.example.com/search?' + new URLSearchParams({ q: query, count: String(maxResults) }),
    method: 'GET',
    headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
  }),

  parse: (json, maxResults): SearchResult[] =>
    ((json as { results?: Array<{ title?: string; url?: string; snippet?: string }> }).results ?? [])
      .slice(0, maxResults)
      .map((r) => ({ title: r.title ?? '', url: r.url ?? '', snippet: r.snippet ?? '' })),

  statusMessages: {
    401: 'Invalid Search Example API key. Check it in Settings > API Keys.',
    429: 'Search Example rate limit exceeded. Try again later.',
  },
});
```

`parse` does not cut the list to `maxResults` itself; do it. `errorMessage(status, bodyText)` is optional, for APIs that name their errors in the body; it is consulted before `statusMessages`. `request` may be a `GET` or a `POST` (give `body` as an already-serialized string), and `defineSearchProvider` adds Quilltap's User-Agent unless you set one. `request` is called as `request(query, maxResults, apiKey, baseUrl)`, and a key check as `request('test', 1, apiKey, baseUrl)`, where `baseUrl` is the one Quilltap passed to `executeSearch` or `validateApiKey` (see "Base URL" in [How Quilltap calls your plugin](#how-quilltap-calls-your-plugin)), or undefined. To use it, take the fourth parameter and keep a constant as the fallback: `request: (query, maxResults, apiKey, baseUrl) => ({ url: (baseUrl || 'https://api.example.com') + '/search?' + …, … })`. SDK 1.0.0 passed no base URL; a `request` that takes three parameters works as before. If you need something it does not do (a query that takes two calls, say), write `executeSearch` yourself as in the kit's example.

### Writing `executeSearch` yourself

Bound every request. Quilltap abandons a search after 30 seconds, but abandoning does not cancel your request, so put a signal on it:

```ts
import { callSignal } from '@quilltap/plugin-sdk/runtime';

const response = await fetch(url, { headers, signal: callSignal('search') });
```

`callSignal('search')` is the SDK's budget for a search (30 s); `callBudgetMs` and `sdkCallOptions` are the matching helpers. Catch network errors and answer `{ success: false, error, totalFound: 0, query }`, so the caller can try the next provider. Search results are public data, so plain `fetch` to your API is correct; use `hostFetch` only for a URL the user typed.

## How Quilltap calls your plugin

- **Registration.** The provider appears in Settings > API Keys as a provider choice under your `providerName`, and in the Web Search Provider settings.
- **The key.** When `requiresApiKey` is true, Quilltap looks for the user's active API key whose provider equals your `metadata.providerName` and passes it as `apiKey`. A provider with no key is skipped, so installing your plugin never takes web search away from a user who has a key for another provider. A provider with `requiresApiKey: false` is called with `''`. Keys are encrypted at rest and decrypted only for the call.
- **Choosing a backend.** Several search plugins can be installed (Serper and Brave are bundled). A search tries, in order, the chat's choice, the project's, the global choice (Settings > Games & Tools > Web Search Provider), then every other registered provider that can run. The stored selection is your `providerName`, so keep it stable across releases. `resolveSearchProvider` in `lib/tools/handlers/web-search-handler.ts` is the only place that decides.
- **Failure.** If `executeSearch` throws, runs past 30 seconds or answers `success: false`, Quilltap tries the next provider and reports every failure only when all of them fail. Make `error` a message the user can act on.
- **Formatting.** Only the provider that ran the search formats its results with its `formatResults`.
- **Base URL.** Quilltap calls `executeSearch`, and `validateApiKey` when the user tests the key in Settings > API Keys, with your declared default as `baseUrl`: the manifest's `searchProviderConfig.baseUrlDefault`, else `config.baseUrlDefault` in the plugin. It must be an `http` or `https` URL with no user name or password in it; otherwise, or when you declare none, `baseUrl` is undefined. A `localhost` default is rewritten to reach the host machine when Quilltap runs in Docker or a VM. The key test and the search resolve the URL the same way (`resolveSearchBaseUrl` in `lib/plugins/search-base-url.ts`), so both reach the same address. There is no setting yet where a user can enter a search base URL, so `requiresBaseUrl` asks for nothing and does not stop the provider from being tried. Keep a constant as a fallback, as the kit does (`baseUrl || DEFAULT`). `defineSearchProvider` passes `baseUrl` on to `request` (SDK 1.1.0 and later; 1.0.0 passed none).

## Logging

`createPluginLogger('qtap-plugin-<name>')` writes into Quilltap's own log, tagged with the plugin; outside Quilltap it writes to the console. Log counts, status codes and timings. Never log the API key or the full query text.

## Errors

A search plugin reports failure in its `SearchOutput`, not by throwing. If you throw, the caller treats it as a failure of this provider and moves on. `pluginError` and `PLUGIN_ERROR_CODES` exist for providers whose errors drive model failover; they are not needed here.

## Build, test, link, publish

**Build.** `npm run build` writes `index.js` (CommonJS, Node 20) with `HOST_PROVIDED_MODULES`, `zod/*` and Node built-ins external, then stamps `manifest.json` and `package.json` with `"contract": 1` and `"sdkVersion"`. Quilltap lends `@quilltap/plugin-sdk`, `/runtime`, `/openai-compatible` and `zod`; anything else you import is bundled. React is not lent.

**Test.** The kit's test runs with `node --test` against the built bundle, using `createTestHost()`, `checkExportShape` and `loadManifest` from `@quilltap/plugin-sdk/testing`. The generated test checks the export shape and `formatResults`. To test `executeSearch` without the network, replace `globalThis.fetch` for the duration of the test:

```js
import { mock, test } from 'node:test';

test('maps the API answer', async () => {
  mock.method(globalThis, 'fetch', async () =>
    new Response(JSON.stringify({ results: [{ title: 'The Brass Key', url: 'https://example.com/key', snippet: 'A short history.' }] })));
  const out = await plugin.executeSearch('brass key', 3, 'test-key');
  assert.equal(out.success, true);
  assert.equal(out.results[0].title, 'The Brass Key');
});
```

**Validate.** `npx quilltap plugins validate [dir]` checks the manifest, the stamp (including that `package.json` carries the same one), the main file, loads the plugin and runs `checkExportShape` for `SEARCH_PROVIDER` (`plugin` with `executeSearch` and `formatResults`). A capability flag without its export is an error. Exit code 1 on an error. It runs the plugin's code, so use it only on folders you trust.

**Link.** `npx quilltap plugins link . --instance <name>` validates, symlinks the folder into that instance's `plugins/dev/` and asks a running server to reload; the plugin shows a "Development" badge. It is a write command: on a terminal it asks; in a script pass `--write` (or `--yes`). `--force` replaces a link to another folder. Rebuild and run `link` again after a change. A Docker instance needs the folder bind-mounted into `plugins/dev/`. `quilltap plugins unlink <name>` removes the link. Then add an API key for the provider in Settings > API Keys and pick it under Web Search Provider.

**Publish.** `npm run build`, `npm test`, `npx quilltap plugins validate .`, `npm publish`. Name the package `qtap-plugin-<name>` or `@scope/qtap-plugin-<name>` and keep the `quilltap-plugin` keyword. Quilltap installs the newest version whose `package.json` stamp it can load, so publish after building. Install, upgrade, uninstall and the on/off switch take effect without a restart.

## Troubleshooting

- **"Not loaded" on the card.** Read the message: no stamp means rebuild; "Update Quilltap" means the plugin needs a newer Quilltap.
- **Not in the API key dropdown.** The plugin is off or failed to load, or `searchProviderConfig.providerName` is malformed.
- **"No API key configured".** The key's provider must equal `metadata.providerName` exactly, and the key must be active.
- **Key validation fails.** `validateApiKey` should make the cheapest authenticated call and answer false on any failure; `defineSearchProvider` does this for you.
- **No results.** Return `success: true` with an empty `results` array only when the API really found nothing; otherwise return `success: false` with the reason so the next provider is tried.
