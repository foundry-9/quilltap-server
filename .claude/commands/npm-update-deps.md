# Update npm dependencies across all packages and plugins

Update dependencies in the root project and the CLI, then rebuild the bundled plugins and the plugin SDK, which take their dependencies from the root.

**A version bump records a change in what ships.** A dependency update does not change what a package publishes, so this routine bumps nothing. The rule and its reasons are in [workflow.md](../../docs/developer/rules/workflow.md#packages-changes). Bundled plugins have no version of their own: the build stamps them with the host's.

## Step 1: What gets updated

- **The root project**, which also carries the bundled plugins' dependencies and the plugin SDK's build tools and peers.
- **The CLI**: `packages/quilltap`.

`packages/plugin-sdk` has no dependencies, lockfile or `node_modules` of its own: it builds with the root's `tsup` and `tsc` and compiles against the root's `zod`, `openai` and `@types/node`. Never run `npm install` or `npm update` there (`scripts/check-no-local-deps.mjs` fails `npm run lint` if it gets its own `zod` or `openai`). The bundled plugins in `plugins/dist/` have no `package.json`. The third-party packages they bundle (`openai`, `@anthropic-ai/sdk`, `@modelcontextprotocol/sdk`, `html-to-text`) are root dependencies, so the root update moves them.

## Step 2: Update

Run these with the default `npm` on `PATH` (`/usr/local/bin/npm`; the nvm npm 11.8 strips `libc` from the lockfile):

- **Root project and `packages/quilltap`:** `npm update -S`. These ship their dependencies — the app and the CLI install them, the bundled plugins inline theirs — so `package.json` records the versions in use.

## Step 3: Check that the plugin SDK still builds

In `packages/plugin-sdk` run `npm run typecheck` and `npm run build`. The update can move the build tools and the types the SDK compiles against, and this is where that shows.

- **Both pass:** nothing more to do. Do not bump its version or add a changelog entry.
- **Either fails:** fix the SDK's source. That is a real change to what it publishes: bump its version by semver ([workflow.md](../../docs/developer/rules/workflow.md#packages-changes)) and record it in `docs/CHANGELOG.md`. It publishes at release (`release.yml`); never `npm publish` by hand.

Do not bump `packages/quilltap` or the root project here. `scripts/update_version.sh` stamps both at commit.

## Step 4: Rebuild the bundled plugins

```
npm run build:plugins
```

The build type-checks every plugin against the updated packages and bundles them from the root `node_modules`. Commit the rebuilt `plugins/dist/*/index.js` with the lockfile; `npm run lint` fails on a stale bundle. No plugin version is bumped.

## Step 5: Report

List the notable version changes and which plugin bundles the rebuild changed. Say plainly that nothing was bumped — or, if Step 3 forced a source fix, the SDK's old and new version.
