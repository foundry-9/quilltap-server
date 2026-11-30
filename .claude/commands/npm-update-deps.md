# Update npm dependencies across all packages and plugins

Update dependencies in the root project, the packages and the distributed plugins, then bump and rebuild what actually changed.

**A version bump records a change in what ships.** The hand-published packages (`packages/plugin-types`, `packages/plugin-utils`) are **never bumped by this routine**. A dependency update does not change what they publish, and every bump of one costs the human a manual `npm publish` and then a bump of everything that depends on it. The rule and its reasons are in [workflow.md](../../docs/developer/rules/workflow.md#packages-changes).

## Step 1: Discover packages and plugins

- **Hand-published packages**: every subdirectory of `packages/` that contains a `package.json`, except `packages/quilltap`
- **The CLI**: `packages/quilltap`
- **Plugins**: every subdirectory of `plugins/dist/` that contains a `package.json`

## Step 2: Update

Run these (in parallel where possible):

- **Root project, `packages/quilltap` and each plugin:** `npm update -S`. These ship their dependencies — the app and the CLI install them, a plugin bundles them — so `package.json` records the versions in use.
- **Each hand-published package:** `npm update`, **without `-S`**. That moves `node_modules` and the tracked `package-lock.json` to the newest versions the existing ranges allow and leaves `package.json` alone. `-S` would rewrite the floor of every range, dev dependencies included, and a rewritten `package.json` is what used to set off a bump and a publish.

## Step 3: Check that the hand-published packages still build

In each hand-published package run `npm run typecheck` and `npm run build`. The update can move the build tools and the SDK types the package compiles against, and this is where that shows.

- **Both pass:** nothing more to do for that package. Do not bump its version, do not add an entry to its `CHANGELOG.md`, do not ask for a publish. Its lockfile change is committed as it is.
- **Either fails:** fix the package's source. That is a real change to what it publishes: bump its version, record it in the package's `CHANGELOG.md`, then stop and ask the human to `npm publish` before installing it anywhere (the `packages/` hard stop in [CLAUDE.md](../../CLAUDE.md)).

## Step 4: Identify which plugins changed

Run `git diff --name-only` and note which plugin `package.json` files changed.

## Step 5: Bump the changed plugins

For each plugin whose `package.json` changed:

- Bump the patch version in `package.json`
- Bump the patch version in `manifest.json` to match (every plugin has one)

Do not bump `packages/quilltap` or the root project here. `scripts/update_version.sh` stamps both at commit.

## Step 6: Rebuild plugins

If any plugins were changed, run:

```
npm run build:plugins
```

## Step 7: Report

List the notable version changes. Say plainly that no package needs publishing — or, if Step 3 forced a source fix, name the package, its old and new version, and that it is waiting on `npm publish`.
