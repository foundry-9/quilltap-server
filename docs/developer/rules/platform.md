# Platform and stack

Read before adding a dependency or native module, changing the build, the standalone tarball or Docker, or reaching for a Next.js convention. Part of the [rules index](README.md); the rules that apply to every task are in [CLAUDE.md](../../../CLAUDE.md).

## Technology stack

- **Framework / language:** React via Next.js, TypeScript, npm.
- **Testing:** Jest (native coverage).
- **Data:** SQLite with ChaCha20-Poly1305 encryption at rest (SQLite3 Multiple Ciphers' default cipher — not SQLCipher, despite identifiers like `applySqlcipherKey`) via `better-sqlite3-multiple-ciphers`, **aliased as `better-sqlite3`** in the root `package.json`. Runtime and tests `require('better-sqlite3')`, not the native name (which only resolves where a sub-package declares it directly). Tests needing both should fall back `better-sqlite3-multiple-ciphers` → `better-sqlite3`. Models are TS interfaces with Zod schemas.
- **File storage:** local filesystem only.
- **LLM providers:** OpenAI, Anthropic, Grok (xAI), Google, Ollama, llama.cpp, OpenRouter, any OpenAI-compatible endpoint.
- **"Is this provider local?" has one answer:** `isLocalProvider` in `lib/llm/local-providers.ts` (Ollama, llama.cpp). Local means free, slow and serving whatever model is loaded; it decides cheap-LLM routing, deadlines and pricing. Never compare against `'OLLAMA'` for this. Local does **not** mean keyless — a `llama-server` may require a key — so key decisions go through `requiresApiKey` / `acceptsApiKey` (`lib/plugins/provider-validation.ts`).
- **Asking a provider's own server to download, load, unload or delete a model has one door:** `lib/llm/model-management.ts`. A plugin that can do it sets `modelManagement` (`ProviderModelManager`, in `@quilltap/plugin-types` since 2.16.0; llama.cpp in router mode is the bundled one). That module is the only code that reads it, and `POST /api/v1/models?action=…` is the only route that calls the module.
- **Design docs:** the theme specimen gallery (`components/theme-specimens/`, the Atelier's **Open the gallery**). **User docs:** `/help/`, searchable via MessagePack.
- **Electron shell:** separate repo ([quilltap-shell](https://github.com/foundry-9/quilltap-shell)); this repo produces the standalone tarball it consumes.
- **Native modules:** `better-sqlite3` (Node-API, bundled per-platform prebuilds — nothing compiles; Linux needs glibc ≥ 2.35) and `sharp` (platform binaries). Both need special handling in standalone/Docker builds. **Until the Electron shell ships driver v13, server code must not call v13-only driver API (`db.explain()`, `Statement.prototype.toString()`)** — a 4.2.x shell injects its v12 build under this server. (`@types/better-sqlite3` stays: v13's own `index.d.ts` is hidden by its `exports` map, and the v12-shaped types keep that rule compile-checked.) New native modules → update `next.config.js` (`serverExternalPackages` + `outputFileTracingIncludes`).
- **Background jobs:** forked child process; parent is the only DB writer. See [Background jobs](data-and-jobs.md#background-jobs).

## The filesystem boundary

**Feature code never imports `fs`.** It goes through the file provider (`lib/file-storage/`), the document core (`lib/documents/core/`), the mount-index store primitives, or `lib/paths.ts`. Only provider implementations, on-disk store backends and disk infrastructure (database engine, backup/restore, job host, plugins, themes, terminals, logging) may import `fs` / `fs/promises`. A ratchet grep-test, `__tests__/unit/lib/fs-boundary-chokepoint.test.ts`, holds the allowlist for `lib/`, `app/` and `packages/` (the CLI excepted): a new importer fails it, and so does an entry that no longer imports `fs`. Add a file there only if it *is* a provider or disk infrastructure, under the heading that says why.

## Next.js 16

**Next.js (16+) — don't reach for old-version patterns:** App Router only (`app/`, no `pages/` dir). There's no `middleware.ts`; cross-cutting request handling lives in `proxy.ts` — the request-origin gate (*not* auth, which is single-user); static security headers (CSP and friends) live in `next.config.js` `headers()`. Request APIs are async: `await cookies()` / `await headers()`, and route `params` / `searchParams` are Promises (`await params`). Don't write the old synchronous forms or look for conventions that moved.

## Plugin on/off state

**Whether a plugin is on is decided in one place**, `lib/plugins/enablement.ts`. The manifest's `enabledByDefault` is the default; the operator's choice from Settings > Plugins is stored in `plugin_configs.enabled` (null = no choice) and wins. `persistPluginEnablement` is the only writer of that choice and `applyStoredPluginEnablement` (called from `initializePlugins`) the only reader. Never flip `pluginRegistry.enable()` / `disable()` for a user-facing switch without saving through it, or the change is lost at the next restart. While the database is locked (`startupState.isLockedMode()`) the choices cannot be read, so `applyStoredPluginEnablement` records them as owed instead of reading (a failed read looks like no rows, which would put every plugin at its manifest default), and `settleDeferredPluginEnablement` applies them to the live registry on the first `initializePlugins()` after the unlock. Never read `plugin_configs` for enablement before the unlock.
