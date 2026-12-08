# Release checklist: Plugin Self-Containment

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, audit and fix modes, testing and commits apply.

**Goal:** Plugins should be self-contained or reach Quilltap internals only through the plugin SDK (`@quilltap/plugin-sdk` and its `/runtime` and `/openai-compatible` entries). Even the distributed plugins in `plugins/dist/` must follow this — they're the reference examples independent plugin developers copy. For the bundled plugins the build enforces the import rule itself: `npm run build:plugins` (and its `--check` in `npm run lint`) refuses a bare import that is not a Node built-in, a module the host lends (the SDK entries and `zod`) or a package `VENDOR_PACKAGES` lists for that plugin, and a relative import that leaves the plugin's directory.

## Audit (read-only)

1. Enumerate the distributed plugins:
   ```bash
   ls -d plugins/dist/*/
   ```
2. Confirm the build's guard passes on the tree, and list the plugins changed since the last release (every plugin with `--whole-tree`) for the review below:
   ```bash
   npx tsx scripts/build-plugins.ts --check
   LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
   git diff --name-only "${LAST_TAG}"..HEAD -- 'plugins/**' | sort -u
   ```
   A guard refusal names the plugin and the import. A new entry in `VENDOR_PACKAGES` (`scripts/lib/plugin-build.ts`) since the last release is a finding to review: the package must be a root dependency and belong in that plugin.
3. Confirm each plugin imports Quilltap surfaces via `@quilltap/plugin-sdk` names only (or is fully self-contained); the build refuses `@quilltap/plugin-types` and `@quilltap/plugin-utils`.
4. Check the known pitfalls:
   - Provider plugins must **normalize usage to exclude prompt-cache hits** (see the cache-excluded-tokens convention).
   - New-generation Anthropic model params branch by model-ID prefix — don't regress that.
5. Confirm every bundled plugin's `manifest.json` carries the host version without its prerelease suffix (the build stamps it; `--check` above fails otherwise), and that no plugin directory has a `package.json`, `esbuild.config.mjs` or `tsconfig.json`.

## Fix

1. Refactor each reach-in to go through the sanctioned packages.
2. **For every plugin you change:** rebuild (no version bump; the build stamps the host's version):
   ```bash
   npm run build:plugins
   ```
   The rebuilt `plugins/dist/` artifacts are part of the change.

## Report

Per plugin: **SELF-CONTAINED / USES PLUGIN-UTILS** or **VIOLATION** (the reach-in, `file:line`, and the fix proposed or applied). In fix mode, confirm that `npm run build:plugins` ran clean and `--check` passes after it.
