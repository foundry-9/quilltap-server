# Quilltap Tool Plugin Development Guide

A tool plugin gives the model tools it can call during a chat: fetch a page, look something up, run a calculation, talk to another system. This guide covers plugin contract 1 (Quilltap 4.17 and later). It starts from the plugin kit in the `quilltap` command line, then explains the interface behind what the kit writes.

Related guides: [Provider plugins](PROVIDER_PLUGIN_DEVELOPMENT.md), [Search plugins](SEARCH_PLUGIN_DEVELOPMENT.md), [System prompt plugins](SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md), the [manifest reference](PLUGIN_MANIFEST.md), the [SDK README](../../packages/plugin-sdk/README.md), and the user-facing [Plugins from the Command Line](../../help/cli-plugins.md).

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

As of 4.17 Quilltap loads only plugins that carry the contract-1 stamp. An unstamped plugin shows "Not loaded" on its card in Settings > Plugins, with a message telling you to rebuild it against `@quilltap/plugin-sdk`.

## Start from the kit

```sh
npx quilltap plugins create tool ./qtap-plugin-word-count
cd qtap-plugin-word-count
npm install
npm test
npx quilltap plugins validate .
npx quilltap plugins link . --instance <name>
```

The plugin name must be `qtap-plugin-<words>` or `@scope/qtap-plugin-<words>`. For a tool, the kit also derives a tool name from it (`qtap-plugin-word-count` becomes `word_count`). The command writes:

| File | What it is |
|---|---|
| `package.json` | devDependencies `@quilltap/plugin-sdk`, `zod`, `esbuild`, `typescript`; scripts `build`, `typecheck`, `test`, `validate`; keyword `quilltap-plugin`; `files` lists what gets published (`index.js`, `manifest.json`, `README.md`) |
| `manifest.json` | name, version, `main: "index.js"`, `capabilities: ["TOOL_PROVIDER"]`, `toolConfig`, `permissions` |
| `src/index.ts` | the plugin, a working one-tool example |
| `build.mjs` | esbuild, then the two stamps |
| `test/plugin.test.mjs` | `node --test` against the built bundle |
| `tsconfig.json`, `README.md`, `.gitignore` | as named |

### src/index.ts

```ts
import type { ToolExecutionResult, ToolPlugin, UniversalTool } from '@quilltap/plugin-sdk';
import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';

const TOOL_NAME = 'word_count';
const logger = createPluginLogger('qtap-plugin-word-count');

const definition: UniversalTool = {
  type: 'function',
  function: {
    name: TOOL_NAME,
    description: 'Count the words in a piece of text. Use it when asked how long a passage is.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string', description: 'The text to count' } },
      required: ['text'],
    },
  },
};

function isInput(input: unknown): input is { text: string } {
  return typeof input === 'object' && input !== null && typeof (input as { text?: unknown }).text === 'string';
}

export const plugin: ToolPlugin = {
  metadata: { toolName: TOOL_NAME, displayName: 'Word Count', description: 'Counts the words in a piece of text.' },
  getToolDefinitions: async () => [definition],
  getToolEffects: () => ({ [TOOL_NAME]: 'none' }),
  validateInput: (input) => isInput(input),
  executeByName: async (toolName, input): Promise<ToolExecutionResult> => {
    if (toolName !== TOOL_NAME) return { success: false, error: 'Unknown tool: ' + toolName };
    if (!isInput(input)) return { success: false, error: 'text must be a string' };
    const trimmed = input.text.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    logger.debug('Counted words', { words });
    return { success: true, result: { words } };
  },
  formatResults: (result) =>
    result.success ? 'The text has ' + (result.result as { words: number }).words + ' words.' : 'Error: ' + result.error,
};
```

The module exports `plugin`. One module provides one family: a plugin is a provider, a tool, a search provider or a system prompt, not a mix.

### manifest.json

```json
{
  "name": "qtap-plugin-word-count",
  "title": "Word Count",
  "version": "0.1.0",
  "main": "index.js",
  "capabilities": ["TOOL_PROVIDER"],
  "category": "TOOLS",
  "toolConfig": {
    "toolName": "word_count",
    "displayName": "Word Count",
    "description": "Counts the words in a piece of text.",
    "requiresConfiguration": false,
    "enabledByDefault": true
  },
  "permissions": { "network": [], "fileSystem": [], "environment": [], "database": false, "userData": false },
  "keywords": ["quilltap", "quilltap-plugin", "tool"]
}
```

There is no `compatibility` block; the build adds `"contract": 1` and `"sdkVersion"`. `permissions` is a declaration: it is not enforced and the app does not show it; `quilltap plugins validate` prints it, and your README should repeat it. `toolConfig.toolName` must match `^[a-z][a-z0-9_]*$`. The full field list is in the [manifest reference](PLUGIN_MANIFEST.md).

### build.mjs

It bundles `src/index.ts` to `index.js` (CommonJS, Node 20) with `HOST_PROVIDED_MODULES`, `zod/*` and Node built-ins marked external, then writes the stamps with `stampManifest` and `stampPackageJson`. Quilltap lends `@quilltap/plugin-sdk`, `@quilltap/plugin-sdk/runtime`, `@quilltap/plugin-sdk/openai-compatible` and `zod` to every plugin, always its own copy. Everything else you import is bundled. React is not lent.

## The interface

`ToolPlugin` is defined in `packages/plugin-sdk/src/contract/plugins/tool.ts`.

| Member | Required | Purpose |
|---|---|---|
| `metadata` | yes | `toolName`, `displayName`, `description`, optional `category` |
| `getToolDefinitions(config)` | yes | The tools, as OpenAI-format `UniversalTool` objects. Async, so a plugin can discover tools at run time. Quilltap waits at most 30 seconds for this call, `getToolEffects` and `getToolHierarchy` together (see [Listing takes at most 30 seconds](#listing-takes-at-most-30-seconds)) |
| `executeByName(toolName, input, context)` | yes | Run one tool. Quilltap waits at most five minutes, or until the user presses Stop; the call is not cancelled, so a plugin should set a shorter limit of its own on anything it waits for |
| `validateInput(input, toolName)` | yes | `true` if the model's arguments are acceptable. Called before `executeByName` |
| `formatResults(result)` | yes | Turn a `ToolExecutionResult` into the text the model reads |
| `getToolEffects(config)` | declare it | Each tool's effect (see below) |
| `isConfigured(config)` | no | Gate: the tool is not offered until it returns true |
| `getDefaultConfig()` | no | Defaults, laid over the manifest's `configSchema` defaults and under the saved configuration |
| `onConfigurationChange(config)` | no | Called when the user saves new configuration |
| `getToolHierarchy(config)` | no | Groups tools by source in the UI (MCP uses it per server) |
| `icon` | no | `PluginIconData`, SVG data |
| `dispose()` | no | Release connections, timers, child processes. Called when the plugin leaves the registries (switched off, uninstalled, replaced); 5-second limit |

The registry keys a tool plugin by `metadata.toolName`; a second plugin with the same one is refused. The older single-tool methods (`getToolDefinition`, `execute`, `getMultipleToolDefinitions`) are gone: even a one-tool plugin returns an array from `getToolDefinitions` and runs it in `executeByName`.

### Listing takes at most 30 seconds

A reply, a tool call and the tool list wait at most 30 seconds for `getToolDefinitions`, `getToolEffects` and `getToolHierarchy` together, and a Stop ends the wait. Quilltap then goes on without any of the plugin's tools, and its card says that the list did not come in time. The calls are not cancelled. While they run, whoever asks next waits for the same answer, and Quilltap does not call the plugin again with the same settings. A late answer is used for a later reply. A plugin that needs longer, because it connects to something, should keep its connection and its list between calls, so that the next listing is quick. Give everything you wait for a limit of its own: a call that never ends keeps your tools out of every reply until the plugins are reloaded or the plugin's settings change.

### Definitions and validation

`parameters` is JSON Schema (`type: 'object'`, `properties`, and a `required` array, which the type requires even when empty). The model fills it in; the schema is a request, not a guarantee, so `validateInput` checks it. A plugin with several tools branches on `toolName`. `zod` is lent, so you can use it:

```ts
import { z } from 'zod';

const schemas: Record<string, z.ZodType> = {
  word_count: z.object({ text: z.string() }),
  line_count: z.object({ text: z.string(), skipBlank: z.boolean().optional() }),
};

validateInput: (input, toolName) => schemas[toolName]?.safeParse(input).success === true,
```

If `validateInput` returns false the registry answers with `Invalid input for tool '<name>'` and never calls `executeByName`.

### Execution

`executeByName` receives a `ToolExecutionContext`: `userId`, `chatId`, `projectId?`, `characterId?`, `callingParticipantId?`, `toolConfig` (this plugin's saved configuration), and `browserUserAgent?`.

Return `{ success: true, result, formattedText?, metadata? }` or `{ success: false, error }`. A thrown error is caught by the registry and returned to the model as a failed result carrying the message, so throwing is safe, but a returned `error` string is clearer. `formatResults` produces the model-facing text; the bundled curl plugin returns `result.formattedText` when it is set.

## Declare each tool's effect

`getToolEffects(config)` maps each tool name to what it does to the world. The host uses it to decide which tools a turn may use: a storyteller turn, or an autonomous room with a destructive-tool policy, offers fewer tools than an ordinary turn.

| Effect | Meaning |
|---|---|
| `none` | Nothing beyond its return value (a calculator, a transform) |
| `read` | Reads stores, the web, a terminal's screen; changes nothing |
| `write` | Changes stored state |
| `destroy` | A write that cannot be undone from inside Quilltap (a deletion) |

A tool with no declared effect counts as `write`, and so does every tool of a plugin without `getToolEffects`. Such a tool works, but it is withheld from turns that may not change anything. `quilltap plugins validate` warns about each undeclared tool. Declare honestly: the host refuses a call whose effect exceeds the turn's allowance, and an understated effect lets a change through where the user asked for none.

When one tool's calls differ (an HTTP tool whose GET reads and whose POST writes), return a `ToolCallEffect` instead of a plain value:

```ts
getToolEffects: () => ({
  http_request: {
    max: 'destroy',                                   // the highest any call can be
    of: (input) => (input.method === 'GET' ? 'read' : input.method === 'DELETE' ? 'destroy' : 'write'),
    notes: { read: 'Only GET requests are allowed this turn.' },
  },
}),
```

`of` must be synchronous and pure. The host calls it before validation, so judge the input as it is and treat anything unexpected as the highest effect; a throw, or an answer that is not an effect, counts as `write`. `notes` lines are appended to the tool's description on a turn whose allowance is below `max`; without a line for a given allowance the tool is not offered on such a turn. The bundled curl plugin (`plugins/dist/qtap-plugin-curl/index.ts`) is the worked example. A plugin whose tools are discovered at run time returns its effects from an async `getToolEffects`; MCP gives every tool the effect configured for its server.

## Configuration

Settings that belong to the user (an allowlist, an API key, a timeout) are declared in the manifest as `configSchema`, an array of fields. Quilltap builds the settings form from it and passes the saved values to the plugin as the `config` argument and as `context.toolConfig`.

```json
"toolConfig": { "toolName": "curl", "displayName": "curl", "description": "…", "requiresConfiguration": true, "enabledByDefault": true },
"configSchema": [
  { "key": "allowedUrlPatterns", "label": "Allowed URL Patterns", "type": "textarea", "default": "" },
  { "key": "defaultTimeout", "label": "Default Timeout (seconds)", "type": "number", "default": 30, "min": 1, "max": 60 },
  { "key": "followRedirects", "label": "Follow Redirects", "type": "boolean", "default": true }
]
```

A field has `key` (starts lower-case, letters and digits), `label`, `type` (`text`, `number`, `boolean`, `select`, `textarea`, `password`, `url`, `email`), and optionally `default`, `required`, `description`, `options` (for `select`), `pattern`, `min` and `max`. A `password` field, or any field marked `"secret": true`, is removed from exports and backups; mark a textarea that holds credentials (MCP's server list does) as `secret`. The manifest may also carry `defaultConfig`, which `quilltap plugins validate` passes to `getToolDefinitions` and `getToolEffects`.

Three code hooks go with it:

- `isConfigured(config)` returns false until the plugin can work. A plugin with `isConfigured` is not offered to the model while it returns false. Curl returns false until at least one URL pattern is saved.
- `getDefaultConfig()` supplies defaults in code.
- `onConfigurationChange(config)` lets a plugin that holds state (connections) rebuild it.

A tool is called with three layers, later over earlier: each `configSchema` field's `default`, then `getDefaultConfig()`, then what the user saved. The settings form shows the same merged values (`effectivePluginConfig`, `lib/plugins/effective-config.ts`).

The configuration is saved under the plugin's package name (the manifest's `name`, scope included) and found under that name when a tool runs, whatever `metadata.toolName` and the tool names are: `qtap-plugin-word-count` with the kit's `word_count` gets its saved values.

## Reserved names

A tool may not be named like one of Quilltap's own tools (`doc_*`, `ask_carina`, `search_web`, and others, including former names of renamed tools). The registry drops a plugin tool with a reserved name, keeps the plugin's other tools, and shows `Tool '<name>' was refused: the name belongs to a built-in Quilltap tool` on the plugin's card. `quilltap plugins validate` reports it as an error before you ever load the plugin.

A plugin that names tools at run time (MCP names them after what a server offers) asks first and renames:

```ts
import { isReservedToolName } from '@quilltap/plugin-sdk/runtime';

const safeName = (name: string, serverName: string) =>
  isReservedToolName(name) ? `${serverName}_${name}` : name;
```

MCP's `tool-generator.ts` also prefixes on a collision with another server's tool. Outside Quilltap (or under an old host) `isReservedToolName` answers false.

## Network access and user-supplied URLs

For an address the plugin chose (its own API), plain `fetch` is fine; bound it with `callSignal` (`@quilltap/plugin-sdk/runtime`), which applies the SDK's per-call time budget. For a URL the model or the user supplied, use `hostFetch`. It goes through Quilltap's guarded fetch, which refuses private and loopback addresses by name, literal and redirect, checks every redirect hop, and caps the body:

```ts
import { hostFetch } from '@quilltap/plugin-sdk/runtime';

const response = await hostFetch(url, {
  maxBytes: 100_000,
  timeoutMs: 20_000,
  overflow: 'truncate',
  allowUrl: (hop) => (isAllowedByUserPatterns(hop) ? null : 'That address is not on the allowed list'),
});
const text = new TextDecoder().decode(response.body);
```

`maxBytes` is required. `allowUrl` is asked before the first request and before every redirect hop; return a string to refuse (the call rejects with code `REFUSED`) or `null` to let the host's own checks decide. A non-2xx status is an answer, not a rejection. A plugin never resolves names or classifies addresses itself. The curl plugin (`curl-handler.ts`) is the full example, with the user's allowlist enforced through `allowUrl`.

## Errors and logging

Report a tool failure as `{ success: false, error }`. If you throw instead, the registry returns the message. Tool errors are not routed through provider failover, so `pluginError(code, message, { cause, retryAfterMs })` and `PLUGIN_ERROR_CODES` (`MODERATION_REJECTED`, `AUTH`, `RATE_LIMIT`, `MODEL_NOT_FOUND`, `NETWORK`) matter mostly when a tool wraps a model call. The old error classes (`PluginError`, `ApiKeyError`, and the rest) are gone.

`createPluginLogger('<name>')` writes into Quilltap's own log, tagged with the plugin; outside Quilltap it writes to the console. Log what the tool did (counts, status codes, timings) and never the user's text or secrets.

## Dynamic tools and `dispose`

`getToolDefinitions` is async, so a tool plugin can discover its tools. MCP (`plugins/dist/qtap-plugin-mcp/index.ts`) connects to the servers in its configuration, offers their tools, reports each tool's effect from the server's configured effect, and groups them with `getToolHierarchy`. The host does not call `onConfigurationChange` when settings are saved, so MCP compares the configuration it is handed at each use and sets its connections up again when any setting changed; the same step retries servers that are down, with back-off. Its `dispose()` closes every connection, so a plugin that is switched off or upgraded does not leave sockets behind. Anything that holds a connection, timer or child process needs a `dispose`.

## Build, test, link, publish

**Build.** `npm run build` writes `index.js` and stamps both `manifest.json` and `package.json` (`"contract": 1`, `"sdkVersion"`). The stamp in `package.json` matters: when Quilltap installs your published package it reads the stamp from the registry's metadata to pick the newest version it can load, so publish only after building.

**Test.** The kit's `test/plugin.test.mjs` runs with `node --test` against the built bundle. `@quilltap/plugin-sdk/testing` provides `createTestHost()` (a stand-in for the host's services: a log that records lines, the reserved-name list, and a `safeFetch` you supply for `hostFetch`), `checkExportShape(capability, module)` (the contract's own check) and `loadManifest(dir)`. Test a tool that fetches by handing the host a fake:

```js
const host = createTestHost({
  reservedToolNames: ['search_web'],
  safeFetch: async (url) => ({ url, status: 200, statusText: 'OK', ok: true, headers: new Headers(), body: new TextEncoder().encode('hello'), truncated: false }),
});
after(() => host.withdraw());
```

**Validate.** `npx quilltap plugins validate [dir]` checks the manifest against the schema, the contract stamp (and that `package.json` carries the same one), the main file, loads the plugin and runs `checkExportShape` per capability, then checks that tool names are unique and not reserved, that every tool declares an effect (a warning), and that no runtime is bundled inline (a warning). It exits 1 on an error. It runs the plugin's code, so use it only on folders you trust.

**Link.** `npx quilltap plugins link . --instance <name>` validates, symlinks the folder into that instance's `plugins/dev/`, and asks a running server to reload. The plugin shows a "Development" badge. It is a write command: on a terminal it asks; in a script pass `--write` (or `--yes`). `--force` replaces a link to another folder. Rebuild and run `link` again to pick up changes. A Docker instance cannot follow a link out of the container; bind-mount the folder into `plugins/dev/` instead. `quilltap plugins unlink <name>` removes the link.

**Publish.** `npm run build`, `npm test`, `npx quilltap plugins validate .`, then `npm publish`. Name the package `qtap-plugin-<name>` or `@scope/qtap-plugin-<name>` and keep the `quilltap-plugin` keyword so Settings > Plugins > Browse finds it. Users install it from there; install, upgrade, uninstall and the on/off switch all take effect without a restart. An upgrade rolls back automatically if the new version fails to load.

If the plugin ships extra files (data, prompts), add them to `files` in `package.json`; the kit lists only `index.js`, `manifest.json` and `README.md`.

## Troubleshooting

- **"Not loaded" on the card.** Read the message. A missing stamp means a rebuild with the SDK's `build.mjs` steps; "Update Quilltap" means the plugin was built against a newer contract or SDK than this Quilltap lends.
- **The tool never appears.** `isConfigured` is returning false, the plugin is switched off, a tool name was refused as reserved, or the plugin does not list its tools within 30 seconds (the card says so for these two).
- **The tool is missing on some turns.** It has no declared effect, or a declared one above that turn's allowance.
- **Saved settings never reach the plugin.** Check that the setting is a `configSchema` field: values for keys the schema does not declare are not saved.
- **Changes do not show.** Rebuild, then run `quilltap plugins link` again.
