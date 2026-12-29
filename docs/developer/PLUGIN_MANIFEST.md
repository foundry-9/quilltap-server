# Plugin Manifest Reference (contract 1)

Every Quilltap plugin has a `manifest.json` in its root folder. It names the plugin, says which capabilities it provides, carries the settings the host shows for it, and records the plugin contract the plugin was built against.

**The schema is the source of truth.** It is a Zod schema, `PluginManifestSchema`, in `packages/plugin-sdk/src/contract/manifest.ts`, published as `@quilltap/plugin-sdk`. The host validates every manifest with it, the `PluginManifest` type is inferred from it, and `public/schemas/plugin-manifest.schema.json` is generated from it (`npm run generate:schemas`; `npm run lint` fails when the file is stale). The tables below are written by hand from the schema; when they and the schema disagree, the schema wins. Set `"$schema"` to the JSON schema's URL for editor completion.

Related guides: [PROVIDER_PLUGIN_DEVELOPMENT.md](PROVIDER_PLUGIN_DEVELOPMENT.md), [TOOL_PLUGIN_DEVELOPMENT.md](TOOL_PLUGIN_DEVELOPMENT.md), [SEARCH_PLUGIN_DEVELOPMENT.md](SEARCH_PLUGIN_DEVELOPMENT.md), [SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md](SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md), [PLUGIN_INITIALIZATION.md](PLUGIN_INITIALIZATION.md) (how the host loads a plugin), and the [SDK README](../../packages/plugin-sdk/README.md).

## How the host reads a manifest

- The top level is **strict**: a key the schema does not name is an error, and the plugin does not load. Objects inside it (`providerConfig`, `permissions`, and so on) drop unknown keys silently.
- A manifest that carries `contract` is judged by this schema and then by `assessContract` (see [The contract stamp](#the-contract-stamp)). A failure is the plugin's load error, shown on its "Not loaded" card in Settings > Plugins.
- A manifest without `contract` was built for the retired contract 0 and is refused with `CONTRACT_MISSING`, wherever it was found. See [From contract 0](#from-contract-0).
- Capabilities are not decoration: each one is checked against the plugin module's exports at load. See [Capabilities](#capabilities).

## Top-level fields

"Required" means the schema rejects the manifest without it. A field with a default may be left out of `manifest.json`; the host applies the default.

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `$schema` | string | no | | Editor hint only. |
| `contract` | positive integer | no (the build writes it) | | The plugin contract the plugin was built against. Never write it by hand. |
| `sdkVersion` | semver string | no (the build writes it) | | The `@quilltap/plugin-sdk` version the plugin was built against. Never write it by hand. |
| `name` | string | yes | | `qtap-plugin-<lowercase letters, digits, hyphens>`, or `@scope/qtap-plugin-...`. Must equal the `name` in `package.json`. |
| `title` | string | yes | | 1-100 characters. Shown in Settings > Plugins. |
| `description` | string | yes | | 1-500 characters. |
| `version` | semver string | yes | | `1.2.3`, with an optional prerelease (`-beta.1`) and build (`+001`). |
| `author` | string or object | yes | | A string, or `{ name (1-100, required), email?, url? }`. |
| `license` | string | no | `"MIT"` | SPDX identifier. |
| `main` | string | no | `"index.js"` | The built JavaScript file, relative to the plugin folder. It must exist; the host does not compile anything. |
| `homepage` | URL | no | | |
| `repository` | URL or object | no | | A URL, or `{ type, url, directory? }`. |
| `bugs` | URL or object | no | | A URL, or `{ url, email? }`. |
| `capabilities` | array of capability names | no | `[]` | See [Capabilities](#capabilities). |
| `apiRoutes` | array | no | `[]` | Routes for the `API_ROUTES` capability. See [`apiRoutes`](#apiroutes). |
| `configSchema` | array | no | `[]` | The plugin's settings form. See [`configSchema` and `defaultConfig`](#configschema-and-defaultconfig). |
| `defaultConfig` | object | no | `{}` | Default values for the settings, keyed by `configSchema` key. |
| `providerConfig` | object | no | | Identity and requirements of an LLM, image or embedding provider. |
| `toolConfig` | object | no | | Identity of a tool plugin. |
| `searchProviderConfig` | object | no | | Identity of a search provider. |
| `moderationProviderConfig` | object | no | | Identity of a moderation provider. |
| `systemPromptConfig` | object | no | | Summary of a system prompt collection. |
| `permissions` | object | no | all empty or `false` | What the plugin says it needs. See [`permissions`](#permissions). |
| `keywords` | string array | no | `[]` | Search terms. Add `quilltap-plugin` to a published plugin so npm search finds it. |
| `icon` | string | no | | A file path inside the plugin. The host does not read it today; a plugin's runtime icon is the `icon` (`PluginIconData`) on its export. |
| `screenshots` | string array | no | `[]` | URLs or file paths. |
| `category` | enum | no | `"OTHER"` | `PROVIDER`, `THEME`, `TEMPLATE`, `INTEGRATION`, `UTILITY`, `ENHANCEMENT`, `DATABASE`, `STORAGE`, `AUTHENTICATION`, `TOOLS`, `OTHER`. A label for listings; it changes nothing at load. |
| `enabledByDefault` | boolean | no | `false` | Whether the plugin starts switched on. The user's own on/off choice in Settings > Plugins overrides it. |
| `status` | enum | no | `"STABLE"` | `STABLE`, `BETA`, `ALPHA`, `DEPRECATED`. |

The generated JSON schema lists `license`, `main`, `capabilities` and `keywords` as required, because it describes the manifest after defaults are applied. The host accepts a manifest that leaves them out.

### The contract stamp

`contract` and `sdkVersion` are written by the plugin's build, not by its author: `stampManifest` from `@quilltap/plugin-sdk` writes both into `manifest.json`, and `stampPackageJson` writes `"quilltap": { "contract": 1, "sdkVersion": "..." }` into `package.json`. `CONTRACT_VERSION` equals the SDK's major version, so contract 1 means `@quilltap/plugin-sdk` 1.x. The kit's `build.mjs` does both stamps (see [Developing](#developing-and-checking-a-manifest)).

The `package.json` stamp matters as much as the manifest's: when Quilltap installs from npm it reads each published version's `package.json` stamp from the registry before downloading anything, and it picks the newest version that passes.

`assessContract` refuses a plugin with one of these codes; each message is the plugin's load error:

| Code | Cause | Message ends |
|---|---|---|
| `CONTRACT_MISSING` | No stamp | "Rebuild it against @quilltap/plugin-sdk (contract 1)." |
| `CONTRACT_MISMATCH` | A different contract number | "Update Quilltap." when the plugin is newer, "Rebuild it against @quilltap/plugin-sdk 1.x." when older |
| `SDK_TOO_NEW` | Built against a newer SDK than the one Quilltap lends | "Update Quilltap." |

A plugin built against an older SDK of the same major loads: Quilltap 4.17 lends `@quilltap/plugin-sdk` 1.1.0, Quilltap 4.18 lends 1.2.0, Quilltap 5.0.0 lends 1.2.1, Quilltap 5.0.1 lends 1.2.2 and Quilltap 5.1 lends 1.2.3, and a plugin stamped `"sdkVersion": "1.0.0"` loads and runs on any of them, since a minor version only adds. A plugin stamped 1.2.0 is refused (`SDK_TOO_NEW`) by a Quilltap that lends 1.1.0 or 1.0.0. The whole version is compared, patch number included, so a plugin stamped 1.2.1 is refused by a Quilltap that lends 1.2.0.

`compatibility.quilltapVersion` and `quilltapMaxVersion` no longer exist. The stamp replaces them, and the schema rejects `compatibility`.

## Capabilities

`capabilities` lists what the plugin provides. There are eight. For each, the plugin module must export what the host reads (`CAPABILITY_EXPORTS` and `checkExportShape` in the SDK define this, and the loader and `quilltap plugins validate` both apply it).

| Capability | Module export | The export must have | Manifest block | Feeds |
|---|---|---|---|---|
| `LLM_PROVIDER` | `plugin` | `metadata`, `config`, `validateApiKey`, and a `text` part (`createProvider`, `getAvailableModels`) | `providerConfig` | Provider registry (chat models) |
| `EMBEDDING_PROVIDER` | `plugin` | `metadata`, `config`, `validateApiKey`, and an `embedding` part (`createProvider`) | `providerConfig` | Provider registry (embeddings) |
| `IMAGE_PROVIDER` | `plugin` | `metadata`, `config`, `validateApiKey`, and an `image` part (`createProvider`) | `providerConfig` | Provider registry (image generation) |
| `TOOL_PROVIDER` | `plugin` | `metadata`, `getToolDefinitions`, `executeByName`, `validateInput`, `formatResults` (functions) | `toolConfig` | Tool registry |
| `SEARCH_PROVIDER` | `plugin` | `metadata`, `config`, `executeSearch`, `formatResults` | `searchProviderConfig` | Search provider registry (the `search_web` tool's backends) |
| `MODERATION_PROVIDER` | `moderationPlugin` | `metadata`, `config`, `moderate` | `moderationProviderConfig` | Moderation provider registry (the Concierge) |
| `SYSTEM_PROMPT` | `plugin` | `metadata`, `prompts` (an array) | `systemPromptConfig` | System prompt registry |
| `API_ROUTES` | none | `apiRoutes` in the manifest, with each handler file present | `apiRoutes` | Plugin route registry |

Rules the host applies:

- A capability whose export or part is missing is a load error for the plugin.
- A provider part (`text`, `image`, `embedding`) present without its capability flag is ignored, with a warning in the log. `quilltap plugins validate` reports it as an error.
- One module provides one family: provider, tool, search provider, or system prompt. A module may export both `plugin` (a provider) and `moderationPlugin`.
- The export names are `plugin` and `moderationPlugin`; a bundle compiled from ESM may place them on `default`, and the host reads either.
- Any capability export may also have `dispose(): Promise<void>`. The host calls it, with a five-second limit, when the export leaves its registry (the plugin is switched off, uninstalled, or replaced by an upgrade).

There is no `THEME`, `UI_COMPONENTS`, or other capability: the schema's enum has exactly these eight, and a manifest naming another fails validation.

## `providerConfig`

For plugins with `LLM_PROVIDER`, `EMBEDDING_PROVIDER` or `IMAGE_PROVIDER`.

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `providerName` | string | yes | | Internal id: `[A-Z][A-Z0-9_]*`, for example `OPENAI`. |
| `displayName` | string | yes | | 1-100 characters. |
| `description` | string | yes | | 1-500 characters. |
| `abbreviation` | string | yes | | 2-4 characters, `[A-Z0-9]`. Drawn when the provider has no icon. |
| `requiresApiKey` | boolean | no | `true` | A provider with `false` is called with `''` as its key. |
| `acceptsApiKey` | boolean | no | follows `requiresApiKey` | For a provider that may hold a key but does not need one (a self-hosted gateway). |
| `requiresBaseUrl` | boolean | no | `false` | |
| `runsLocally` | boolean | no | `false` | The provider runs on the user's own machine (Ollama, llama.cpp): free, slower, serving whatever model is loaded. Declare it for such a provider. The host reads it from the manifest of every installed plugin at the plugin scan, whether the plugin is switched on or not, and it is the only thing that makes a provider local (`isLocalProvider`, `lib/llm/local-providers.ts`); the host keeps no list of its own. |
| `maxOutputTokens` | positive integer | no | | The most `max_tokens` the provider accepts on any model. The plugin clamps to it, and a startup check warns about connection profiles set above it. Omit when there is no single ceiling. |
| `apiKeyLabel` | string | no | `"API Key"` | 1-100 characters. |
| `baseUrlLabel` | string | no | `"Base URL"` | 1-100 characters. |
| `baseUrlDefault` | URL | no | | |
| `capabilities` | object | no | | `{ chat?, imageGeneration?, embeddings?, webSearch? }`, each a boolean. What the provider supports, for the UI. |
| `attachmentSupport` | object | no | | `{ supported (default false), mimeTypes (default []), description? }`. |

## `toolConfig`

For `TOOL_PROVIDER`. A plugin may provide several tools through `getToolDefinitions`; `toolConfig` describes the plugin as a whole.

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `toolName` | string | yes | | `[a-z][a-z0-9_]*`, at most 50 characters. A tool name the host reserves for a built-in tool is refused when the tool registry loads. |
| `displayName` | string | yes | | 1-100 characters. |
| `description` | string | yes | | 1-1000 characters. |
| `requiresConfiguration` | boolean | no | `false` | The tool needs its settings filled in before use. |
| `enabledByDefault` | boolean | no | `true` | Whether the tool is on when the plugin is installed. Distinct from the top-level `enabledByDefault`. |

## `searchProviderConfig`

For `SEARCH_PROVIDER`.

| Field | Type | Required | Default |
|---|---|---|---|
| `providerName` | string, `[A-Z][A-Z0-9_]*` | yes | |
| `displayName` | string, 1-100 | yes | |
| `description` | string, 1-500 | yes | |
| `abbreviation` | string, 2-4, `[A-Z0-9]` | yes | |
| `requiresApiKey` | boolean | no | `true` |
| `apiKeyLabel` | string, 1-100 | no | |
| `requiresBaseUrl` | boolean | no | `false` |
| `baseUrlDefault` | URL | no | |

## `moderationProviderConfig`

For `MODERATION_PROVIDER`. The fields are the same as `searchProviderConfig`.

## `systemPromptConfig`

For `SYSTEM_PROMPT`. The prompts themselves come from the module's `prompts` array, not the manifest.

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `promptCount` | integer, at least 1 | yes | | How many prompts the plugin provides. |
| `description` | string, at most 500 | no | | |
| `tags` | string array | no | `[]` | |

## `configSchema` and `defaultConfig`

`configSchema` is an array of field definitions. The host renders them as the plugin's settings form in Settings > Plugins and stores the values per plugin; the plugin receives them as the `config` argument its entry points take (a tool's `getToolDefinitions(config)`, for example). `defaultConfig` supplies initial values keyed by field `key`.

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `key` | string | yes | | `[a-z][a-zA-Z0-9]*`. |
| `label` | string | yes | | 1-100 characters. |
| `type` | enum | yes | | `text`, `number`, `boolean`, `select`, `textarea`, `password`, `url`, `email`. |
| `default` | any | no | | |
| `required` | boolean | no | `false` | |
| `description` | string | no | | Help text. |
| `options` | array of `{ label, value }` | no | | For `select`. |
| `pattern` | string | no | | A regular expression the value must match. |
| `min`, `max` | number | no | | For `number`. |
| `secret` | boolean | no | | The value is a credential, or contains one. Use it on a field whose `type` is not `password`. |

Every `password` field and every `secret: true` field is a secret (`lib/plugins/config-secrets.ts`):

- **In the settings form** it is masked as it is typed, with **Show** and **Hide**.
- **Once saved it is not sent back.** `GET /api/v1/plugins/[name]?action=get-config`, and the answer of `?action=set-config`, give the placeholder `__stored_secret__` (`STORED_SECRET_PLACEHOLDER`, `lib/plugins/stored-secret.ts`) in place of a stored value, and the form draws a sealed box with **Replace**. Sent back unchanged, the placeholder keeps the stored value; any other value replaces it whole. A blank value, and one equal to the field's `default`, are answered as they are.
- **It is removed from exports and backups.** When a plugin's manifest cannot be found, its whole stored config is withheld.

The whole field is the secret: the host does not look inside it. A field that mixes credentials with settings a person will want to read or edit one at a time (a JSON list of servers with a token in each) can then only be replaced whole. Give such settings fields of their own where you can.

## `permissions`

A declaration of what the plugin says it needs. It is **not enforced**: a plugin is ordinary code running in Quilltap's process, and nothing sandboxes it. Quilltap does not show it in the app (not on the plugin's card, not in the install result) and does not log it at load. `quilltap plugins validate` prints it, so the author can check it. Declare honestly, and repeat the list in the plugin's own README, which is where a user will look.

| Field | Type | Default | Meaning |
|---|---|---|---|
| `fileSystem` | string array | `[]` | Paths, relative to the data directory. |
| `network` | string array | `[]` | Hosts or URLs the plugin contacts. |
| `environment` | string array | `[]` | Environment variables it reads. |
| `database` | boolean | `false` | It touches the database. |
| `userData` | boolean | `false` | It touches user data. |

## `apiRoutes`

For `API_ROUTES`. Each entry declares one route and its handler file.

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `path` | string | yes | | Must start with `/api/`. |
| `methods` | array | yes | | One or more of `GET`, `POST`, `PUT`, `PATCH`, `DELETE`. |
| `handler` | string | yes | | A file path relative to the plugin folder, exporting a function per method. The file must exist, or the route is skipped with an error in the log. |
| `requiresAuth` | boolean | no | `true` | Quilltap has one user and no login, so nothing is refused; it decides only the `userId` the handler is passed. |
| `description` | string | no | | |

The host serves a declared path `/api/<rest>` at `/api/plugin-routes/<rest>`. Routes are registered again on every plugin reload.

A handler runs only on a started, unlocked instance: until start-up finishes the request waits, while the instance is locked it is answered `423`, and while it needs first-run setup `503`, before the handler is loaded or called. The handler file is a CommonJS module (the same as the main file), required by the plugin loader on the route's first request, so it is lent the same modules as the main file: the SDK's entries and `zod` come from Quilltap, and anything else must be bundled. It is kept until the plugin's version changes (an upgrade is served the new file), or, for a plugin linked with `quilltap plugins link`, until the next reload. Each verb is an export named for it (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`) and is called as `handler(request, context)`: `request` is a web-standard `Request` (since 5.0 it is Node's own `Request`, built by Quilltap's server from the incoming request, not a Next.js `NextRequest`: read its URL with `new URL(request.url)`; `request.nextUrl`, `request.cookies` and `request.geo` do not exist, and its body streams as it arrives), and `context` is `{ params: { path }, plugin, apiPath, userId }`, where `path` is the request path's segments after `/api/plugin-routes/`, `plugin` the manifest name, `apiPath` the declared path, and `userId` the single user's id (an empty string when the route declares `requiresAuth: false`). It returns a `Response`. Quilltap adds its default headers to that answer where it did not set them itself, the page's `Content-Security-Policy` among them (since 5.0 it allows no inline script and no `eval`), so a handler that serves HTML with an inline script sets its own `Content-Security-Policy`. A file that fails to load, or a verb it does not export, is answered `503`; a handler that throws, `500`.

## Examples

A tool plugin (bundled `qtap-plugin-curl`, trimmed):

```json
{
  "$schema": "https://raw.githubusercontent.com/foundry-9/quilltap-server/main/public/schemas/plugin-manifest.schema.json",
  "name": "qtap-plugin-curl",
  "title": "curl Tool",
  "description": "HTTP request tool for LLMs to fetch web content and API responses",
  "version": "4.17.0",
  "author": { "name": "Foundry-9 LLC", "url": "https://github.com/foundry-9" },
  "license": "MIT",
  "main": "index.js",
  "capabilities": ["TOOL_PROVIDER"],
  "category": "TOOLS",
  "enabledByDefault": true,
  "status": "STABLE",
  "toolConfig": {
    "toolName": "curl",
    "displayName": "curl",
    "description": "Make HTTP requests to fetch web content, APIs, or other network resources.",
    "requiresConfiguration": true,
    "enabledByDefault": true
  },
  "configSchema": [
    { "key": "allowedUrlPatterns", "label": "Allowed URL Patterns", "type": "textarea", "default": "" },
    { "key": "maxResponseSize", "label": "Max Response Size (bytes)", "type": "number", "default": 102400, "min": 1024, "max": 1048576 }
  ],
  "permissions": { "network": ["*"] },
  "contract": 1,
  "sdkVersion": "1.2.0"
}
```

A local provider (bundled `qtap-plugin-ollama`, trimmed). It declares two capabilities, so its module's `plugin` export needs `text` and `embedding` parts:

```json
{
  "name": "qtap-plugin-ollama",
  "title": "Ollama Provider",
  "description": "Provides local Ollama LLM models and embeddings",
  "version": "4.17.0",
  "author": { "name": "Foundry-9 LLC" },
  "capabilities": ["LLM_PROVIDER", "EMBEDDING_PROVIDER"],
  "category": "PROVIDER",
  "enabledByDefault": true,
  "providerConfig": {
    "providerName": "OLLAMA",
    "displayName": "Ollama",
    "description": "Local Ollama LLM models for offline AI inference",
    "abbreviation": "OLL",
    "requiresApiKey": false,
    "requiresBaseUrl": true,
    "runsLocally": true,
    "baseUrlLabel": "Ollama Base URL",
    "baseUrlDefault": "http://localhost:11434",
    "capabilities": { "chat": true, "embeddings": true }
  },
  "permissions": { "network": ["localhost:11434"] },
  "contract": 1,
  "sdkVersion": "1.2.0"
}
```

A system prompt plugin (bundled `qtap-plugin-default-system-prompts`, trimmed):

```json
{
  "name": "qtap-plugin-default-system-prompts",
  "title": "Default System Prompts",
  "description": "Built-in system prompt templates",
  "version": "4.17.0",
  "author": { "name": "Foundry-9 LLC" },
  "capabilities": ["SYSTEM_PROMPT"],
  "category": "TEMPLATE",
  "enabledByDefault": true,
  "systemPromptConfig": { "promptCount": 22, "tags": ["companion", "roleplay"] },
  "contract": 1,
  "sdkVersion": "1.2.0"
}
```

## Developing and checking a manifest

- `quilltap plugins create <tool|provider|search|moderation|system-prompt> [dir]` writes a starter manifest, a `build.mjs` that stamps `manifest.json` and `package.json`, and tests.
- `quilltap plugins validate [dir]` checks the manifest against the schema (with the path of each problem), runs `assessContract`, compares the `package.json` stamp with the manifest's, loads the plugin and checks each capability's export. It runs the plugin's code, so use it only on folders you trust.
- In code, `PluginManifestSchema`, `safeValidateManifest`, `stampManifest` and `assessContract` come from `@quilltap/plugin-sdk`.

## From contract 0

A manifest written for `@quilltap/plugin-types` and `@quilltap/plugin-utils` changes like this.

| Was | Now |
|---|---|
| `compatibility.quilltapVersion`, `quilltapMaxVersion`, `nodeVersion` | Delete `compatibility`. The build stamps `contract` and `sdkVersion` (`stampManifest`, `stampPackageJson`). |
| `functionality` (a list of names the host mapped to capabilities) | Delete it. List `capabilities` directly. |
| Capabilities beyond the eight (`THEME`, `UI_COMPONENTS`, `CHAT_COMMANDS`, `DATABASE_BACKEND`, and the rest) | Gone. The schema accepts only the eight. A theme is a `.qtap-theme` bundle, not a plugin. |
| `frontend`, `styling`, `typescript`, `hooks`, `components`, `models`, `sandboxed`, `requiresRestart` | Delete them. A top-level key the schema does not name is an error. Plugins load without a restart. |
| `providerConfig.colors` and other presentation fields | Use the runtime `icon` (`PluginIconData`) on the provider export; `abbreviation` is the fallback. |
| A flat `TextProviderPlugin` export | A `ProviderPlugin` with `text`, `image` and `embedding` parts; `defineProvider` from `@quilltap/plugin-sdk/runtime` builds one. |
| Copying the plugin into `plugins/installed` or `plugins/site` | `quilltap plugins link <dir>`, or install from npm. |

For the code-side changes (imports, tool methods, errors, tests), see the migration table in [PLUGIN_INITIALIZATION.md](PLUGIN_INITIALIZATION.md#moving-a-plugin-from-quilltapplugin-types--plugin-utils-to-contract-1).
