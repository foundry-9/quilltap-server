# Workflow: releases, bugs, packages, plugins, help files

Read before working out what changed since a release, filing or fixing a bug, changing anything under `packages/` or `plugins/`, writing a help file, or planning a large change. Part of the [rules index](README.md); the rules that apply to every task are in [CLAUDE.md](../../../CLAUDE.md).

## The last release

"Since the last release" means since the last production release this code descends from — never a dev tag (`4.14.0-dev.67` also matches `[0-9]*.[0-9]*.[0-9]*`). Use **`scripts/last-release-tag.sh`**: on `main` and branches cut from it, the newest `rel/X.Y.Z` anchor (the release's merge back into main); on `bugfix`, the commit where `X.Y.Z` merged in. Never range from the bare `X.Y.Z` tag — the release commit is a squash, so `git log X.Y.Z..main` lists the whole history. `--name` prints the version. It unshallows and fetches tags in a cloud checkout. For a minor release's notes, the base is `rel/X.(Y-1).0`, not the last patch.

## Filing bugs

New defects are **GitHub issues** filed with the Bug issue form
(`.github/ISSUE_TEMPLATE/bug.yml`), referred to as `#N`.

- **Bugs 1–269 are history.** The old in-repo catalogue (`docs/developer/bugs.md`,
  `docs/developer/bugs/`) was removed in 4.13; read it at commit `dd200c695`
  ([bugs.md](https://github.com/foundry-9/quilltap-server/blob/dd200c695d4472ad4a268602b5a57e16dd09ca0d/docs/developer/bugs.md)). "Bug N" always means one of those, so
  existing references stay valid. Never mint a new "bug N" number.
- **File from the CLI** with `gh issue create --label bug`, writing the form's
  headings into the body: Severity, Who it bites, How it was found, Symptom,
  Root cause (file and line), Why it survived, Fix site, How to verify. Filing an issue is
  outward-facing — confirm with the human first.
- **Fixing one:** `Fixes #N` in the commit message, the Fix site filled in on the
  issue, and a closing comment saying what was done. Code comments and
  CHANGELOG entries cite it as `#N`.

## `packages/` changes

**`packages/` changes:** bump the version, then **stop and ask the human to `npm publish`** before installing. In a cloud session or worktree, commit and push the branch first, then pause and ask the human to fetch that branch and publish from it; continue (install the published version, finish, open the PR) once they say it's out. Never hand-copy package contents into place. If publish fails, fix the npm problem — don't work around it. **Exception — `packages/quilltap` (the CLI):** still bump the version (`scripts/update_version.sh` syncs it), but don't ask for a manual `npm publish`; it publishes automatically at release (`release.yml`).

**What counts as a `packages/` change.** The bump-and-publish rule is about what a package *publishes*: the `dist/` it builds, and the `package.json` fields an installing project acts on (`dependencies`, `peerDependencies`, `optionalDependencies`, `exports` and the entry fields, `files`, `engines`). A change to `devDependencies`, to `scripts` or to `package-lock.json` changes nothing a consumer installs: commit it, and do **not** bump the version, add a changelog entry or ask for a publish. A wording fix to the package's README or CHANGELOG likewise waits for the next real release. plugin-utils 2.7.2 through 2.7.10 were nine releases in a row with no code change — each a manual publish, each followed by a bump of every plugin — because the dependency-update routine bumped any package whose `package.json` it had touched.

**The floor of a range is the oldest version the code works with, not the newest that exists.** Do not raise a range in a package's `dependencies` or `peerDependencies` because a newer version came out; a caret range already admits it. Raise the floor only when the package's source needs something the newer version added, or for a new major, which no caret admits. Raising `@quilltap/plugin-types` in plugin-utils from `^2.13.0` to `^2.13.1` is all that plugin-utils 2.7.10 was. For the same reason [/npm-update-deps](../../../.claude/commands/npm-update-deps.md) runs plain `npm update`, with no `-S`, in the hand-published packages: it moves the lockfile and leaves `package.json` alone.

**`plugin-utils` keeps third-party SDKs behind one entry point.** Every plugin bundles its own copy of `@quilltap/plugin-utils`, and a bundler keeps any import whose package is not marked side-effect free — so an SDK import reachable from the package root lands, whole, in every plugin that imports anything from the root. `packages/plugin-utils/src/openai-compatible.ts` is the only file in the package that may import a third-party package, it is published as its own entry (`@quilltap/plugin-utils/openai-compatible`), and no other file in the package may import or re-export it. Every other entry imports only `@quilltap/plugin-types` and Node built-ins. A new SDK-backed helper gets its own entry in `tsup.config.ts` and the `exports` map, never a line in `src/index.ts` or `src/providers/index.ts`. Enforced by `__tests__/unit/plugins/plugin-utils-sdk-free-entries.test.ts`.

**What the host gives a plugin is one contract, defined once.** A plugin is its own module graph, so the host cannot hand it anything through a module variable; the host's services (a logger into Quilltap's own log, the application version, the reserved tool-name check, the guarded fetch `safeFetch`) travel on `globalThis`. The contract — which services exist, their types, the key each travels under — lives in `packages/plugin-sdk/src/contract/host-services.ts` (`QuilltapHostServices`, `provideHostServices`, `readHostServices`); the frozen `packages/plugin-types/src/common/host-services.ts` carries the first two keys for contract-0 plugins until they move (the reserved tool-name check and `safeFetch` are contract 1 only). `lib/plugins/host-services.ts` is the only host code that provides them; the SDK's `/runtime` (and, for contract 0, plugin-utils) reads them and offers plugins the friendly accessors (`createPluginLogger`, `getQuilltapVersion`, `isReservedToolName`, `hostFetch`). The host imports only the SDK's contract entry, never `/runtime`, plugin-types or plugin-utils. **The key names are a wire format:** every plugin already built reads them through the copy of plugin-utils it was bundled with, so a service is added by adding a field and a key, never by renaming one, and a plugin must have a fallback for any service an older host does not provide. Enforced by `__tests__/unit/plugins/host-services-contract.test.ts` and, for the SDK, `sdk-host-services-contract.test.ts` and `host-fetch.test.ts` (the `safeFetch` service), which also pin the key names.

**The plugin SDK (`packages/plugin-sdk/`) has the same one-door rule.** `src/openai-compatible.ts` is the only file that imports a third-party package; the contract (`src/index.ts`, `src/contract/`) imports only `zod`; `/runtime`, `/openai-compatible` and `/testing` import the contract by the package name, never by a relative path, so a process holds one copy of it. Enforced by `__tests__/unit/plugins/sdk-entries-guard.test.ts`. It is unpublished until the clean break (refactor-4-17-plugin-contract.md Phase 8); its version stays `1.0.0` and its major equals `CONTRACT_VERSION` (`sdk-version-major.test.ts`).

## Plugin changes

**Plugin changes:** change the plugin's source, run `npm run build:plugins`, and commit the rebuilt `index.js` (and any manifest it rewrote) with the change. There is no per-plugin version and no bump: a bundled plugin has no `package.json`, and the build stamps each `manifest.json` with the host's version without its prerelease suffix (`4.17.0` all through 4.17-dev). `npm run lint` runs `tsx scripts/build-plugins.ts --check`, which fails and names the files when a committed bundle or manifest differs from a fresh build.

The build is `scripts/lib/plugin-build.ts`, run by `scripts/build-plugins.ts` (`--check` compares and writes nothing; `--only <dir>…` bundles only those plugins). It type-checks every plugin once (`tsc -p plugins/tsconfig.json`; the root `npx tsc` excludes `plugins/`, so this is the only check of plugin types), then bundles them all from the root `node_modules` in one esbuild call. It refuses to run while any `plugins/dist/*/node_modules` exists (`rm -rf plugins/dist/*/node_modules`), because esbuild would resolve from that tree first.

- **Dependencies:** a third-party package a bundled plugin imports is a root `devDependencies` entry (`openai`, which the host needs at run time, stays in `dependencies`), and it is listed for that plugin in `VENDOR_PACKAGES` in `scripts/lib/plugin-build.ts`. No plugin lists `openai`: plugins import it for types only and reach it through `openAIClient` (`openai-client-guard.test.ts`). The build's import guard refuses any other bare import from a plugin's own source except Node built-ins and the contract's host-provided modules (below), names `@quilltap/plugin-types` and `@quilltap/plugin-utils` as retired when a plugin imports them, and refuses a relative import that leaves the plugin's directory.
- **Every bundled plugin is on contract 1** (the legacy SDK mode went in refactor-4-17-first-party-plugins.md Phase 10). It imports `@quilltap/plugin-sdk`, `/runtime` or `/openai-compatible` (never `/testing`) and type-checks against `packages/plugin-sdk/src` through `plugins/tsconfig.json` `paths` (the same mapping `jest.config.ts` uses for those three); the contract's `HOST_PROVIDED_MODULES` (the three SDK entries and `zod`) stay external, so nothing of the SDK is bundled and the host lends its copy (`plugins/dist/_sdk/`) at load; its manifest is stamped with `contract` and `sdkVersion` by the SDK's `stampManifest`. All seventeen are listed in `__tests__/helpers/moved-bundled-plugins.ts`; `bundled-plugin-sdk-imports.test.ts` holds that list equal to the stamped manifests and each plugin to its rules, and every plugin takes non-chat call budgets from `/runtime`'s table (`callSignal`, `sdkCallOptions`, `callBudgetMs`, or `openAIClient`'s call kind; `plugin-call-budgets-guard.test.ts`). A chat turn keeps its own budget: `buildRequestAbortSignal(params, …)` or `buildSdkClientOptions(params)` (an Anthropic chat client) with the turn's `LLMParams`, `openAIClient`'s `{ requestTimeoutMs }`, or the signal `openWithFirstByteTimeout` hands in. A plugin's own limit stays only where the table's would be longer (passed as `callSignal`'s shorter budget, like llama.cpp's 10 s metadata limit) or where the table has no kind for the call (llama.cpp's model-management commands, OpenAI's and NanoGPT's moderation).
- **A provider is built with `defineProvider`** (`/runtime`): it gives its identity, a factory for its text provider, `text.tools.format` and `textMarkers`, and what is really its own; the kit derives `validateApiKey`, `text.createProvider`, `text.getAvailableModels` and the five tool hooks. `provider-boilerplate-guard.test.ts` fails when a provider's `index.ts` writes one of them, except the overrides it lists with their reasons (llama.cpp's key check, which throws a sentence for the profile editor). `provider-tool-hooks-parity.test.ts` holds each provider's hooks to the outputs recorded from its hand-written ones before the move.
- **The built-in embeddings plugin** is also imported by the host directly (the embedding refit job), without the lending resolver, so it imports only types from the SDK; the build fails if its bundle requires the SDK at run time.
- **A new plugin:** a `plugins/dist/qtap-plugin-<name>/` directory with `manifest.json` and `index.ts` (sources one level deep); the build finds it.

## Help files

**All user-visible changes MUST be documented in `help/*.md`.** Help pages are written in plain modern English, not the house voice, and each needs a `url` frontmatter field and an "In-Chat Navigation" section whose `help_navigate(url: "...")` call matches it. The full rules for voice, accuracy and format are in [help-docs.md](help-docs.md).

## The commit command and the pre-commit hook

Linting, testing, type-checking, and version bumps are handled by the [/commit](../../../.claude/commands/commit.md) command. The `.githooks/pre-commit` hook kills the dev server, cleans `.next`, stops watchman, and stages dependency artifacts.

## Gates

Every check that has to pass before work lands has one row here, saying what runs it and where. A spec or change that adds a gate adds its row and wires it where the row says, in the same pull request. A generator's `--check` goes into the `npm run lint` chain.

| Gate | Command | Runs in | Cost measured 2026-12-07 |
|---|---|---|---|
| ESLint, spelling, CSS, modal, theme gates, CLI theme-engine and migrations `--check`, icon CSS, plugin-manifest schema and plugin bundle `--check` | `npm run lint` (one `&&` chain) | `/commit`; CI Lint (pull request and push); release verify | 44.8 s |
| Icon CSS current: `app/styles/qt-components/_icons.css` equals what `scripts/generate-icon-css.ts` generates; refresh with `npm run generate:icon-css` | `tsx scripts/generate-icon-css.ts --check` | in the `npm run lint` chain | about 1 s |
| Plugin bundles current: every `plugins/dist/*/index.js` and stamped `manifest.json` equals a fresh build from the locked root `node_modules` (#528); refresh with `npm run build:plugins` | `tsx scripts/build-plugins.ts --check` | in the `npm run lint` chain; `release.yml` `build-app` before "Build plugins" | about 2 s |
| Plugin manifest schema current: `public/schemas/plugin-manifest.schema.json` equals what `scripts/generate-plugin-manifest-schema.ts` generates from the contract's `PluginManifestSchema` (`packages/plugin-sdk`); refresh with `npm run generate:schemas` (the pre-commit hook still regenerates it) | `tsx scripts/generate-plugin-manifest-schema.ts --check` | in the `npm run lint` chain | about 1 s |
| Lent SDK current: `plugins/dist/_sdk/{index,runtime,openai-compatible}.js` equal a fresh build of `packages/plugin-sdk/src`; refresh with `npm run build:plugin-sdk-host-copy` | `node scripts/build-plugin-sdk-host-copy.mjs --check` | in the `npm run lint` chain | under 1 s |
| The host imports only the plugin contract: no `@quilltap/plugin-sdk/*` subpath and neither old SDK package in `lib/`, `app/`, `components/`, `proxy.ts`, `instrumentation.ts` | ESLint `no-restricted-imports` (`SDK_DOOR_PATTERNS` in `eslint.config.mjs`); `__tests__/unit/plugins/sdk-import-rule.test.ts` | in `npm run lint` and `npm run test:unit` | in the ESLint run |
| Layer ratchet: imports follow `architecture/layers.json`, against `architecture/baseline.json`, which only shrinks ("Layers" in [platform.md](platform.md#layers)) | `__tests__/unit/architecture/layering.test.ts`; the generated ESLint layer blocks | in `npm run test:unit` and `npm run lint` | about 2 s (test file) |
| Tests and scripts type-check: `__tests__/` and `scripts/` through `tsconfig.tests.json`, against `scripts/typecheck-tests.baseline.json`, which only shrinks | `npm run typecheck:tests` | `/commit` step 7; CI Lint job; release checklist verify | 23 s cold, 4 s warm |
| Application type-check | `npx tsc` | `/commit`; CI Lint; release verify and deps | 15.7 s cold, 3.2 s warm |
| Unit suite | `npm run test:unit` / `npm run test:coverage` | `/commit`; CI pull request (plain), push (coverage); release tests, verify, deps | 33.4 s locally (plain) |
| Integration suites | `npm run test:integration` | `/commit`; CI pull request and push; release tests, verify, deps | 1.8 s |
| Build | `npm run build:plugins && npx next build --webpack` | CI Build | not measured |
| Tag matches all three version fields: root `package.json`, `packages/quilltap/package.json`, the README badge | "Validate tag" step | `release.yml` `build-app`, on every pushed tag | seconds |

CI (`.github/workflows/ci.yml`) runs on pushes to and pull requests into `main` and `bugfix`, and its CI Summary needs Lint, Build and Test all to succeed. A pull request whose changed files are all under `docs/` or are `.md` files outside `help/` and `plugins/` skips the unit and integration suites inside the Test job, which still reports success; pushes never skip. The integration suites are every `__tests__/integration/**/*.test.*` and every `*.integration.test.*` (`jest.integration.config.ts`); the unit config ignores the latter, so each suite runs under one config.

## Planning large changes

**Planning large changes:** plan with your most capable model and aggressively delegate well-specified subtasks to cheaper agent models (e.g. plan in Opus, delegate to Haiku). Don't use `git stash` or worktrees with agents — it tends to make a mess.
