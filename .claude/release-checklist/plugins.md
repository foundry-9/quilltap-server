# Release checklist: Plugin Self-Containment

A step brief for [/release-checklist](../commands/release-checklist.md). The coordinator's rules on scope, audit and fix modes, testing and commits apply.

**Goal:** Plugins should be self-contained or reach Quilltap internals only through `plugin-types` and `plugin-utils`. Even the distributed plugins in `plugins/dist/` must follow this — they're the reference examples independent plugin developers copy.

## Audit (read-only)

1. Enumerate the distributed plugins:
   ```bash
   ls -d plugins/dist/*/
   ```
2. For each plugin (the ones changed since the last release; every plugin with `--whole-tree`), check for reach-ins to app internals instead of the sanctioned packages:
   ```bash
   LAST_TAG=$(scripts/last-release-tag.sh)  # rel/X.Y.Z on main-line branches, X.Y.Z on bugfix; never a dev tag
   git diff --name-only "${LAST_TAG}"..HEAD -- 'plugins/**' | sort -u
   # Suspicious imports: deep relative paths escaping the plugin, or @/lib app internals
   grep -rnE "from '(\.\./){2,}|from '@/lib|require\('(\.\./){2,}" plugins/dist --include='*.ts' --include='*.js'
   ```
3. Confirm each plugin imports Quilltap surfaces via `@quilltap/plugin-types` and `@quilltap/plugin-utils` (or is fully self-contained).
4. Check the known pitfalls:
   - Provider plugins must **normalize usage to exclude prompt-cache hits** (see the cache-excluded-tokens convention).
   - Plugins that depend on `@quilltap/plugin-utils` must **bundle** it (the Mistral plugin shipped unbundled and broke installs).
   - New-generation Anthropic model params branch by model-ID prefix — don't regress that.
5. For every plugin changed this cycle, check its patch version was bumped and that `manifest.json` and `package.json` carry the same version.

## Fix

1. Refactor each reach-in to go through the sanctioned packages.
2. **For every plugin you change:** bump the patch version in its `package.json` (and `manifest.json`, to match), then rebuild:
   ```bash
   npm run build:plugins
   ```
   The rebuilt `plugins/dist/` artifacts are part of the change.

## Report

Per plugin: **SELF-CONTAINED / USES PLUGIN-UTILS** or **VIOLATION** (the reach-in, `file:line`, and the fix proposed or applied). In fix mode, confirm each version bump and that `npm run build:plugins` ran clean.
