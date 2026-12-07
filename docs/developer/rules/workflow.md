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
  headings into the body: Severity, Who it bites, Provenance (Original to v4 /
  Pinned / Faithful / Inert), How it was found, v5 status, Symptom, Root cause
  (file and line), Why it survived, Fix site, How to verify. Filing an issue is
  outward-facing — confirm with the human first.
- **Fixing one:** `Fixes #N` in the commit message, the Fix site filled in on the
  issue, and a closing comment saying what was done. Code comments and
  CHANGELOG entries cite it as `#N`.

## `packages/` changes

**`packages/` changes:** bump the version, then **stop and ask the human to `npm publish`** before installing. In a cloud session or worktree, commit and push the branch first, then pause and ask the human to fetch that branch and publish from it; continue (install the published version, finish, open the PR) once they say it's out. Never hand-copy package contents into place. If publish fails, fix the npm problem — don't work around it. **Exception — `packages/quilltap` (the CLI):** still bump the version (`scripts/update_version.sh` syncs it), but don't ask for a manual `npm publish`; it publishes automatically at release (`release.yml`).

**What counts as a `packages/` change.** The bump-and-publish rule is about what a package *publishes*: the `dist/` it builds, and the `package.json` fields an installing project acts on (`dependencies`, `peerDependencies`, `optionalDependencies`, `exports` and the entry fields, `files`, `engines`). A change to `devDependencies`, to `scripts` or to `package-lock.json` changes nothing a consumer installs: commit it, and do **not** bump the version, add a changelog entry or ask for a publish. A wording fix to the package's README or CHANGELOG likewise waits for the next real release. plugin-utils 2.7.2 through 2.7.10 were nine releases in a row with no code change — each a manual publish, each followed by a bump of every plugin — because the dependency-update routine bumped any package whose `package.json` it had touched.

**The floor of a range is the oldest version the code works with, not the newest that exists.** Do not raise a range in a package's `dependencies` or `peerDependencies` because a newer version came out; a caret range already admits it. Raise the floor only when the package's source needs something the newer version added, or for a new major, which no caret admits. Raising `@quilltap/plugin-types` in plugin-utils from `^2.13.0` to `^2.13.1` is all that plugin-utils 2.7.10 was. For the same reason [/npm-update-deps](../../../.claude/commands/npm-update-deps.md) runs plain `npm update`, with no `-S`, in the hand-published packages: it moves the lockfile and leaves `package.json` alone.

**`plugin-utils` keeps third-party SDKs behind one entry point.** Every plugin bundles its own copy of `@quilltap/plugin-utils`, and a bundler keeps any import whose package is not marked side-effect free — so an SDK import reachable from the package root lands, whole, in every plugin that imports anything from the root. `packages/plugin-utils/src/openai-compatible.ts` is the only file in the package that may import a third-party package, it is published as its own entry (`@quilltap/plugin-utils/openai-compatible`), and no other file in the package may import or re-export it. Every other entry imports only `@quilltap/plugin-types` and Node built-ins. A new SDK-backed helper gets its own entry in `tsup.config.ts` and the `exports` map, never a line in `src/index.ts` or `src/providers/index.ts`. Enforced by `__tests__/unit/plugins/plugin-utils-sdk-free-entries.test.ts`.

**What the host gives a plugin is one contract, defined once.** A plugin is bundled with its own copy of the SDK, so the host cannot hand it anything through a module variable; the host's services (a logger into Quilltap's own log, the application version) travel on `globalThis`. The contract — which services exist, their types, the key each travels under — lives in `packages/plugin-types/src/common/host-services.ts` (`QuilltapHostServices`, `provideHostServices`, `readHostServices`) and nowhere else. `lib/plugins/host-services.ts` is the only host code that provides them; plugin-utils reads them and offers plugins the friendly accessors (`createPluginLogger`, `getQuilltapVersion`). The host imports plugin-types, never plugin-utils. **The key names are a wire format:** every plugin already built reads them through the copy of plugin-utils it was bundled with, so a service is added by adding a field and a key, never by renaming one, and a plugin must have a fallback for any service an older host does not provide. Enforced by `__tests__/unit/plugins/host-services-contract.test.ts`, which also pins the key names.

## Plugin changes

**Plugin changes:** bump the patch version in `package.json` (and `manifest.json` if needed), then re-run `npm run build:plugins` before staging. That build now typechecks each plugin first (`tsc -p tsconfig.json`, extending [`plugins/tsconfig.base.json`](../../../plugins/tsconfig.base.json)) and fails on any error — the root `npx tsc` excludes `plugins/`, so this is the only thing checking plugin types. A new plugin needs its own `tsconfig.json` extending that base plus a `typecheck` script.

## Help files

**All user-visible changes MUST be documented in `help/*.md`.** Help pages are written in plain modern English, not the house voice, and each needs a `url` frontmatter field and an "In-Chat Navigation" section whose `help_navigate(url: "...")` call matches it. The full rules for voice, accuracy and format are in [help-docs.md](help-docs.md).

## The commit command and the pre-commit hook

Linting, testing, type-checking, and version bumps are handled by the [/commit](../../../.claude/commands/commit.md) command. The `.githooks/pre-commit` hook kills the dev server, cleans `.next`, stops watchman, and stages dependency artifacts.

## Gates

Every check that has to pass before work lands has one row here, saying what runs it and where. A spec or change that adds a gate adds its row and wires it where the row says, in the same pull request. A generator's `--check` goes into the `npm run lint` chain.

| Gate | Command | Runs in | Cost measured 2026-12-07 |
|---|---|---|---|
| ESLint, spelling, CSS, modal, theme gates, CLI theme-engine and migrations `--check`, icon CSS and plugin-manifest schema `--check` | `npm run lint` (one `&&` chain) | `/commit`; CI Lint (pull request and push); release verify | 44.8 s |
| Icon CSS current: `app/styles/qt-components/_icons.css` equals what `scripts/generate-icon-css.ts` generates; refresh with `npm run generate:icon-css` | `tsx scripts/generate-icon-css.ts --check` | in the `npm run lint` chain | about 1 s |
| Plugin manifest schema current: `public/schemas/plugin-manifest.schema.json` equals what `scripts/generate-plugin-manifest-schema.ts` generates; refresh with `npm run generate:schemas` (the pre-commit hook still regenerates it) | `tsx scripts/generate-plugin-manifest-schema.ts --check` | in the `npm run lint` chain | about 1 s |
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
