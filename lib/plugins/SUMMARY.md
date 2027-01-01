# lib/plugins: summary

The host side of Quilltap's plugin system, in brief. The module map is in [README.md](README.md); how a load goes is in [PLUGIN_INITIALIZATION.md](../../docs/developer/PLUGIN_INITIALIZATION.md).

## What it does

- **Plugin contract 1.** A plugin is a folder with a `manifest.json` and a built main file, written against `@quilltap/plugin-sdk`. Its build stamps the manifest and `package.json` with `contract` and `sdkVersion`; `assessContract` decides whether this Quilltap can run it. The manifest schema is `packages/plugin-sdk/src/contract/manifest.ts`; see [PLUGIN_MANIFEST.md](../../docs/developer/PLUGIN_MANIFEST.md).
- **Three sources.** Bundled (`plugins/dist/`), npm (`<data>/plugins/npm/`), and linked for development (`<data>/plugins/dev/`, the only folder where symlinks are followed).
- **One loader.** `loader.ts` scans, applies saved on/off choices, requires each plugin module once, and fills every capability registry through one table. Until the instance is unlocked and its database migrations have run, or when the saved on/off choices cannot be read, it loads themes only; plugin modules load after that. Install, upgrade, uninstall, the switch and `quilltap plugins link` all call `reloadPlugins()`: no restart.
- **Eight capabilities.** `LLM_PROVIDER`, `EMBEDDING_PROVIDER`, `IMAGE_PROVIDER`, `TOOL_PROVIDER`, `SEARCH_PROVIDER`, `MODERATION_PROVIDER`, `SYSTEM_PROMPT`, `API_ROUTES`. A declared capability whose export is missing is a load error.
- **Lent modules.** The SDK's three entries and `zod` always resolve to Quilltap's copy (`lib/cli-core/plugins/load-module.ts`).
- **Refusals are visible.** A plugin built for an older contract (no stamp), for another contract, or for a newer SDK is not loaded, and Settings > Plugins shows a "Not loaded" card with the reason.
- **Safe installs.** The installer checks a download against the registry's integrity value before unpacking it, stages it beside the working copy, swaps it in by rename, reloads, and puts the old copy back if the new one fails to load. `published-versions.ts` picks the newest published version whose `package.json` stamp passes, from the npm packument, before anything is downloaded; the update check uses the same rule.
- **Cleanup.** An export that leaves a registry (switched off, uninstalled, replaced) has its optional `dispose()` called.

## Files

`loader.ts`, `manifest-loader.ts`, `registry.ts`, `enablement.ts`, `route-loader.ts`, `host-services.ts`, `plugin-logger-bridge.ts`, the registries (`provider-`, `tool-`, `search-provider-`, `moderation-provider-`, `system-prompt-registry.ts` and three base classes), `search-base-url.ts`, `tool-configs.ts`, `provider-validation.ts`, `provider-target.ts`, `model-matchers.ts`, `config-secrets.ts`, `installer.ts`, `registry-client.ts`, `published-versions.ts`, `version-checker.ts`, `site-plugins.ts`, `index.ts`. See [README.md](README.md) for what each does.

## Where to look next

- Writing a plugin: [plugins/README.md](../../plugins/README.md) and the guides it links.
- The decisions behind contract 1: [refactor-4-17-plugin-contract.md](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/refactor-4-17-plugin-contract.md).
