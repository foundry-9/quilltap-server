# lib/plugins: the plugin system

This folder is the host side of Quilltap's plugin system: it finds plugins, checks them against the plugin contract, loads them, and holds what they provide in registries the rest of the app reads. The contract itself (the interfaces, the manifest schema, the stamp) is defined once in `@quilltap/plugin-sdk` (`packages/plugin-sdk/`); this folder only implements the host's half of it.

For the walk-through of a load, read [docs/developer/PLUGIN_INITIALIZATION.md](../../docs/developer/PLUGIN_INITIALIZATION.md). For the manifest, [docs/developer/PLUGIN_MANIFEST.md](../../docs/developer/PLUGIN_MANIFEST.md). [SUMMARY.md](SUMMARY.md) is the one-page overview. This file is the module map.

## The one door

Two rules are enforced by tests (`__tests__/unit/lib/plugins/plugin-loader-chokepoint.test.ts`, `lent-modules.test.ts`):

- **`loader.ts` is the only place a capability registry is filled and a plugin module is required.** Start-up, install, upgrade, uninstall, the on/off switch and `quilltap plugins link` all end in `reloadPlugins()`.
- **`lib/cli-core/plugins/load-module.ts` is the only place that patches Node's module resolution** to lend `@quilltap/plugin-sdk` (its three entries) and `zod` to a plugin.

## Module map

### Finding and judging plugins

| File | What it does |
|---|---|
| `manifest-loader.ts` | Scans the three plugin folders (`plugins/dist/` bundled, `<data>/plugins/npm/`, `<data>/plugins/dev/`, where only symlinks to directories are followed). `readManifestData(data, source)` judges a manifest: a stamped one by the contract's schema and `assessContract`; an unstamped one, from any folder, is refused with `CONTRACT_MISSING`. Also `loadPlugin` and `loadPluginManifest(Safe)`. A manifest's `permissions` are a declaration; nothing checks or warns about them. |
| `site-plugins.ts` | The `SITE_PLUGINS_ENABLED` / `SITE_PLUGINS_DISABLED` environment filter the scan applies by plugin name. |

### Loading

| File | What it does |
|---|---|
| `loader.ts` | `initializePlugins`, `reloadPlugins`, `syncRegistries`, `loadPluginModule`, `loadPluginRouteHandler` (an API route's handler file, with the same lending and cache), the capability table (`CAPABILITY_ROWS`), the module cache (by path and version), `dispose()` of exports that left a registry, and reload listeners (the background-job child is told through one). When a plugin's files changed but Node cannot read them again (ES modules and the files they load, native addons, the resolution fields of `package.json`), puts `PLUGIN_RESTART_NOTICE` on the plugin's card or in its load error (#1074). |
| `registry.ts` | `pluginRegistry`: the scanned plugins, the scan errors (`exportState().errors`, which Settings > Plugins draws as "Not loaded" cards) and an index by capability. |
| `enablement.ts` | The saved on/off choice per plugin (`plugin_configs.enabled`): whether it can be read now (not while the instance is locked or this process's start-up has not run its migrations; the loader then loads themes only), applied at load through a read that throws on failure (a failed read loads no plugin module), persisted by the toggle route and by a `.qtap` import that switches a plugin off. |
| `host-services.ts` | The host's implementation of the services the contract defines (logger, app version, reserved tool names, guarded fetch), provided to plugins before any module loads. |
| `plugin-logger-bridge.ts` | The logger a plugin writes through, tagged with the plugin's name. |
| `route-loader.ts` | Registers each enabled plugin's `apiRoutes` (the `API_ROUTES` capability) and matches requests to them (served at `/api/plugin-routes/...`, which requires the handler file through `loader.ts`). |
| `index.ts` | The folder's public exports. |

### Registries (what the rest of the app reads)

| File | Holds |
|---|---|
| `base-registry.ts`, `abstract-map-registry.ts`, `abstract-provider-registry.ts` | The shared bases: HMR-safe global state, item and error maps, registration, lookup, stats. |
| `provider-registry.ts` | Providers (`ProviderPlugin`: `text`, `image`, `embedding` parts), with factories (`createLLMProvider`, `createImageProvider`), metadata and capability queries. |
| `tool-registry.ts` | Tool plugins. Refuses a tool whose name is reserved for a built-in; the error appears on the plugin's card. Records which plugin (manifest name) owns each registered tool plugin. |
| `tool-configs.ts` | `loadSavedToolConfigs`: each tool plugin's saved configuration, found under its owning plugin's name and keyed by its registry key. The only reader for tool calls, a turn's offer and the tool list. Throws when the settings cannot be read; the caller then calls no plugin, never one with an empty map (#1080). |
| `search-provider-registry.ts` | Backends for the `search_web` tool. Records which plugin owns each provider, so the host can read its manifest's base URL default. |
| `search-base-url.ts` | `resolveSearchBaseUrl`: the base URL a search provider is called with (its manifest's default, else its own `config`'s), for a search and for its key test alike. |
| `moderation-provider-registry.ts` | Moderation backends for the Concierge. |
| `system-prompt-registry.ts` | System prompt collections, identified as `pluginShortName/promptName`. |

### Provider helpers

| File | What it does |
|---|---|
| `provider-validation.ts` | Questions about provider configuration answered from the registry (does it need a key or a base URL, test a connection, list embedding models). |
| `provider-target.ts` | Checks a request's provider, stored key and base URL before the host asks a provider anything. |
| `model-matchers.ts` | `appliesToModels` matching (exact id, `*` glob, family prefix); pure so it runs in the browser. |
| `config-secrets.ts` | Which keys of a plugin's stored config are secrets (`type: 'password'` or `secret: true`), and the one redactor used by exports and backups. |

### Installing and updating

| File | What it does |
|---|---|
| `installer.ts` | The staged install, using `createStagedSwap` (`lib/files/staged-swap.ts`): stage beside the working copy, check, swap by rename, reload, roll back on a load error. `recoverInterruptedPluginInstalls()` delegates to `createStagedSwap.recoverInterrupted()` at the start of every load. Also uninstall and the installed-plugin listing. |
| `registry-client.ts` | A small npm registry client: `getPublishedVersions` (every version with the contract stamp from its `package.json`, read from the packument), `getLatestVersion`, and tarball download and extraction; a download must match one of the version's `dist.integrity` entries of its strongest algorithm (sha512 / sha384 / sha256) or, when `integrity` is absent or holds none of those, `dist.shasum`, and is refused before extraction on a mismatch or when no value can be checked. |
| `published-versions.ts` | New in 4.17. Pure functions that judge each published version by its `package.json` `quilltap` stamp (`assessContract`) and pick the newest installable one (`chooseInstallableVersion`). Used by the installer's first step and by the update check. |
| `version-checker.ts` | The update check: offers only a version whose stamp passes, flags ones that need a newer Quilltap, and never installs by itself. An upgrade is `installPlugin` with the version the check offered (the Upgrades view and `quilltap plugins upgrade` both post `?action=install`). It takes effect without a restart, unless it changed files Node cannot read again (see `loader.ts`). |

### Tests

`__tests__/unit/lib/plugins/` and `__tests__/unit/plugins/` hold the tests for this folder (loader, chokepoint, lent modules, installer, update check, registries). `lib/plugins/__tests__/` holds `model-matchers.test.ts`.

## Using the registries

```typescript
import { initializePlugins } from '@/lib/startup/plugin-initialization'
import { createLLMProvider, getProviderMetadata } from '@/lib/plugins/provider-registry'

await initializePlugins() // idempotent

const provider = createLLMProvider('OPENAI')
const metadata = getProviderMetadata('OPENAI')
```

Never import a plugin module directly. A plugin's capability export reaches the app only through its registry.

## Security

A manifest's `permissions` is a declaration, not a sandbox: a plugin is code running in Quilltap's process. What the host does enforce is narrower: the manifest must pass the contract's schema, the contract stamp must pass `assessContract`, a tool may not take a built-in tool's name, and secrets in a plugin's stored config are removed from exports and backups. Install plugins you trust.

## Conventions for code here

- Every new or touched path logs at debug level with a `context`.
- State that must survive HMR or be shared across bundle copies lives in a `processSingleton` or a registry base class, not a module variable.
- A job-child process never writes to the plugin folders; the parent owns them.
- Add a capability to the capability table in `loader.ts` and to the SDK's `CAPABILITY_EXPORTS` together.
