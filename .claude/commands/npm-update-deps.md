# Update npm dependencies across all packages and plugins

Update dependencies in the root project and the packages, then rebuild the bundled plugins, which take their dependencies from the root.

**A version bump records a change in what ships.** The hand-published packages (`packages/plugin-types`, `packages/plugin-utils`) are **never bumped by this routine**. A dependency update does not change what they publish, and every bump of one costs the human a manual `npm publish` and then a bump of everything that depends on it. The rule and its reasons are in [workflow.md](../../docs/developer/rules/workflow.md#packages-changes). Bundled plugins have no version of their own: the build stamps them with the host's.

## Step 1: Discover packages

- **Hand-published packages**: every subdirectory of `packages/` that contains a `package.json`, except `packages/quilltap`
- **The CLI**: `packages/quilltap`

The bundled plugins in `plugins/dist/` have no `package.json`. The third-party packages they bundle (`openai`, `@anthropic-ai/sdk`, `@google/genai`, `@modelcontextprotocol/sdk`, `@openrouter/sdk`, `html-to-text`) are root dependencies, so the root update moves them.

## Step 2: Update

Run these (in parallel where possible), with the default `npm` on `PATH` (`/usr/local/bin/npm`; the nvm npm 11.8 strips `libc` from the lockfile):

- **Root project and `packages/quilltap`:** `npm update -S`. These ship their dependencies — the app and the CLI install them, the bundled plugins inline theirs — so `package.json` records the versions in use.
- **Each hand-published package:** `npm update`, **without `-S`**. That moves `node_modules` and the tracked `package-lock.json` to the newest versions the existing ranges allow and leaves `package.json` alone. `-S` would rewrite the floor of every range, dev dependencies included, and a rewritten `package.json` is what used to set off a bump and a publish.

## Step 3: Check that the hand-published packages still build

In each hand-published package run `npm run typecheck` and `npm run build`. The update can move the build tools and the SDK types the package compiles against, and this is where that shows.

- **Both pass:** nothing more to do for that package. Do not bump its version, do not add an entry to its `CHANGELOG.md`, do not ask for a publish. Its lockfile change is committed as it is.
- **Either fails:** fix the package's source. That is a real change to what it publishes: bump its version, record it in the package's `CHANGELOG.md`, then stop and ask the human to `npm publish` before installing it anywhere (the `packages/` hard stop in [CLAUDE.md](../../CLAUDE.md)).

Do not bump `packages/quilltap` or the root project here. `scripts/update_version.sh` stamps both at commit.

## Step 4: Rebuild the bundled plugins

```
npm run build:plugins
```

The build type-checks every plugin against the updated packages and bundles them from the root `node_modules`. Commit the rebuilt `plugins/dist/*/index.js` with the lockfile; `npm run lint` fails on a stale bundle. No plugin version is bumped.

## Step 5: Report

List the notable version changes and which plugin bundles the rebuild changed. Say plainly that no package needs publishing — or, if Step 3 forced a source fix, name the package, its old and new version, and that it is waiting on `npm publish`.
