# Refactor 4.17 — Gates and tooling

**Status:** Complete 2026-12-12 (Phases 1–6 landed 2026-12-07; Phase 7, the burn-down, 2026-12-12, in ten parts). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). Puts every test suite and both type-checks into the gates that are supposed to run them, makes one script the only stamp for the three version fields, gives the grep-tests one file walker, and removes scripts and dependencies nothing uses. Fixes #525, #526, #527 and #529, and wires the check that [the first-party plugins spec](refactor-4-17-first-party-plugins.md) designs for #528.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

A developer or a cloud session is told the gates check more than they do. The tree is green, and five things are missing from what "green" means.

| Gate | What the docs say | What runs (verified 2026-12-07) |
|---|---|---|
| `npx tsc` | "checks tests" (`next.config.js:6-8`, `docs/changes/CHANGELOG_V4.11.md:27`) | `tsconfig.json` excludes `__tests__` and `scripts`. The program has 6,992 files: the 228 test files colocated in `__tests__/` folders under `lib/` (204), `components/` (22) and `app/` (2), 4 helper files from the root `__tests__/`, none from `scripts/`. The 1,765 `.ts`/`.tsx` files under the root `__tests__/` are checked by nothing; Jest's SWC transform strips types without checking them. |
| CI | — | No workflow runs `npx tsc`. `next build` uses `tsconfig.build.json`, which excludes every test. So even the 228 colocated test files are type-checked only on a developer's machine. |
| Integration suites | `TESTING_GUIDE.md` lists `npm run test:integration` | 29 suites (296 tests, 14 of them migration suites) are matched only by `jest.integration.config.ts`. CI's Test job runs `npm run test:coverage` (unit config), `/commit` step 7 runs `npm run test:unit`, the release checklist runs `npm run test:unit`. Nothing runs the integration config (#526). |
| Pull requests | `/commit` step 7: "CI runs the full suite on the PR" | The Test job carries `if: github.event_name == 'push' && (…main… \|\| …bugfix…)` since commit `2aca093c0` (2026-11-20). A pull request runs lint and build only; a failing test first shows on `main` after the merge (#529). Pushes to any other branch start no workflow at all: the push trigger lists `main, bugfix, master, develop`, and `master` and `develop` do not exist. |
| CLI version | `scripts/update_version.sh` stamps root, CLI and README badge | Only `/commit` calls it. The release procedure (`.claude/commands/tag-for-release.md`) edits root `package.json` and the badge by hand and stages a list without `packages/quilltap/package.json`. Tag `4.16.0` holds CLI `4.16.0-dev.66`; tag `4.15.0` holds `4.15.0-dev.177`; `main` today holds root `4.17.0-dev.0` beside CLI `4.16.0-dev.66`. The Docker image copies `packages/quilltap` from the tagged tree, so its `quilltap --version` reports the dev string (#527). `release.yml` checks only the root version. |
| Pre-commit hook | `TESTING_GUIDE.md` "Pre-commit Hook": runs ESLint, all unit tests, `npx tsc`, builds plugins, runs a full Next.js build | `.githooks/pre-commit` has four steps: stop the repo's Node processes, remove `.next`, stop watchman, and a last step that regenerates the plugin manifest schema, rebuilds the plugins and stages the lock, version and plugin files. No lint, test or type-check. `.githooks/README.md` and `workflow.md` say so correctly. |

Two committed generated files have no check: `app/styles/qt-components/_icons.css` (from `scripts/generate-icon-css.ts`) and `public/schemas/plugin-manifest.schema.json` (from `scripts/generate-plugin-manifest-schema.ts`, kept fresh only by the local hook). Both are in sync today (regenerated into a scratch folder and compared).

**The grep-tests each walk the tree their own way.** 42 test files under `__tests__/unit/` list repository files themselves to assert that a door has no second copy: 39 with a private recursive walk, 2 with a one-directory listing, 1 (`lib/navigation/single-source.test.ts`) through `git ls-files`. Their skip lists differ: some skip `__tests__` and `node_modules`, some only `node_modules`, some also `.next` or `dist`, some skip dot-directories, some strip comments before matching and most do not. A fence with a narrower walk is weaker than the next one, and nothing shows it. [The layering spec](refactor-4-17-layering.md) and [the shared-utilities spec](refactor-4-17-shared-utilities.md) each add more grep-tests.

**Dead weight.** Twelve scripts have no caller but an npm script, a startup message or a person running them by hand (§5.7). Root `dependencies` carry `node-fetch`, whose only import (`lib/images-v2.ts:7`) is unused. `ts-node` and `@types/adm-zip` serve nothing. The Bug issue form requires two answers, "Provenance" and "v5 status", about a native port that was cancelled on 2026-11-30, and `workflow.md` tells people to fill them in.

## 2. Goal

- `npm run typecheck:tests` (its own command, run by `/commit`, CI and the release checklist) type-checks `__tests__/` and `scripts/` through a second TypeScript project, `tsconfig.tests.json`, against a baseline that may only shrink. CI also runs `npx tsc`.
- `/commit`, the release checklist and CI run the integration suites. Pull requests into `main` or `bugfix` run the unit and integration suites without coverage; pushes to `main` and `bugfix` keep the coverage run.
- `scripts/update_version.sh` is the only thing that writes the version into root `package.json`, `packages/quilltap/package.json` and the README badge, at every commit and in every release step. `release.yml` refuses a tag that any of the three disagrees with.
- `__tests__/helpers/source-tree.ts` is the one file walker for grep-tests, with one ignore rule and one baseline shape for fences that tolerate known violations.
- Every gate, including the ones sibling specs add, has one row in one table (`docs/developer/rules/workflow.md`, "Gates") that says what runs it and where.
- The scripts, dependencies and form fields in §5.7 and §5.8 are gone, and the docs describe what the tooling does.

## 3. Non-goals

- How plugins are built, locked and rebuilt: [the first-party plugins spec](refactor-4-17-first-party-plugins.md). This spec wires its drift check only.
- The layer rule and its baseline: [the layering spec](refactor-4-17-layering.md). The generated CLI core: [the instance-core spec](refactor-4-17-instance-core.md). The generated API reference: [the API contract spec](refactor-4-17-api-contract.md). `quilltap plugins validate`: [the plugin contract spec](refactor-4-17-plugin-contract.md). Each owns its design; §5.6 owns where it runs.
- npm workspaces: settled, not adopted.
- A single runner for the custom lint scripts that reports every failure instead of stopping at the first. The ten non-ESLint gates take about 3.5 seconds together; the `&&` chain stays.
- A shared repository-mock kit for tests (`makeRepos` is redefined in 69 files). A follow-up, not part of the baseline burn-down.
- Tests for `scripts/last-release-tag.sh`.

## 4. Known state

**Verified** (read, or run on 2026-12-07 on a 14-core Mac):

- The `tsconfig.json` and `tsconfig.build.json` exclusions and the file counts in §1 (`npx tsc --listFilesOnly`, `git ls-files`).
- A scratch config adding `__tests__/**`, `scripts/**`, `jest.setup.ts` and `types/*.d.ts` reports 1,974 errors in 301 files in 24.3 seconds, as first measured. With the configuration in §5.1 it reports **1,400 errors in 262 files**, all in `__tests__/` and `scripts/`: cold 22.8 s, warm (incremental, nothing changed) 3.6 s. The difference of 574: 494 errors were jest-dom matchers missing from `@jest/globals`'s `expect`, 72 came from test files without an `import` or `export` sharing one script scope, 4 from not loading `lib/themes/*.d.ts`, and 4 went with the `@quilltap/plugin-*` path mapping.
- The 1,400 are identical, file by file and code by code, in a copy of the tree without any `plugins/dist/*/node_modules` (rsync to a scratch folder, root `node_modules` linked). The copy adds 6 errors inside `plugins/dist/*` sources (unresolved `@anthropic-ai/sdk`, `@google/genai`, `html-to-text`), which §5.1 does not count.
- 6 of the errors are in `scripts/`: 2 in `scripts/build-help-index.ts` (`HelpBundle` no longer exported from `lib/help-search.types`), 4 in `scripts/theme-probe/run.ts` (`playwright-core` is loaded from outside the repository on purpose, so its type and three callback parameters are untyped).
- Timings: `npm run test:integration` 1.8 s wall, 29 suites, 296 tests; `npm run test:unit` 33.4 s wall, 1,979 suites (1 skipped), 27,164 tests; `npm run lint` 44.8 s; `npx tsc` 3.2 s warm, 15.7 s cold. CI runner times were not measured.
- `scripts/update_version.sh` on a branch named `release` sets the base version and a green badge, and it already writes all three files. `scripts/build-quilltap-package.ts` does the root-to-CLI copy again and has no caller but the `build:package` npm script.
- Both Jest configs load under Node 24's native type stripping (`node -e "import('./jest.config.ts')"`); `jest-config` uses `ts-node` only as a fallback when that fails.
- `jest.integration.config.ts` matches `__tests__/unit/**/*.integration.test.*` and `__tests__/integration/**`, so an `*.integration.test.ts` colocated under `lib/` would be ignored by both configs (none exists today), and it has none of the unit config's agent-worktree exclusions.
- `openai` (35 MB in `node_modules`) is imported today by tests (mapped to `__mocks__/openai.ts`), by `plugins/dist/qtap-plugin-{grok,nanogpt,z-ai}/image-provider.ts` as `openai/resources` types, and by `scripts/build-help-index.ts`; no host source imports it. It stays in `dependencies`: [the first-party plugins spec](refactor-4-17-first-party-plugins.md) makes the host lend it to plugins at run time.
- `scripts/migrate-to-single-user.ts` and `scripts/fix-api-keys.ts` read `api_keys.ciphertext`, `iv` and `authTag`, columns that migration `drop-api-key-encryption-columns-v1` renames or drops. `lib/startup/enforce-single-user.ts` prints `npx ts-node scripts/migrate-to-single-user.ts` in its startup error.

**Traced, not reproduced** (each gets its check in the phase named, and leaves the spec if the check shows otherwise):

- Removing `ts-node` leaves both Jest configs loading (Phase 6: uninstall, run both suites).
- Each grep-test scans the same files through the shared walker as through its own (Phase 3 compares the two lists per test before deleting the old walker).
- With agent worktrees present, `npm run test:integration` in the main checkout picks up their copies (Phase 1 adds the exclusions either way; they are harmless when nothing is there).

## 5. Design

### 5.1 `tsconfig.tests.json` and the baseline

At the repository root:

```json
{
  "extends": "./tsconfig.json",
  "compilerOptions": {
    "incremental": true,
    "tsBuildInfoFile": "./tsconfig.tests.tsbuildinfo",
    "plugins": [],
    "moduleDetection": "force",
    "paths": {
      "@/*": ["./*"],
      "@quilltap/plugin-utils": ["./packages/plugin-utils/src/index.ts"],
      "@quilltap/plugin-utils/*": ["./packages/plugin-utils/src/*"],
      "@quilltap/plugin-types": ["./packages/plugin-types/src/index.ts"],
      "@quilltap/plugin-types/*": ["./packages/plugin-types/src/*"]
    }
  },
  "include": ["next-env.d.ts", "jest.setup.ts", "types/**/*.d.ts", "lib/**/*.d.ts",
              "__tests__/**/*.ts", "__tests__/**/*.tsx", "scripts/**/*.ts"],
  "exclude": ["node_modules"]
}
```

- `paths` repeats `@/*` because an extending config replaces the base's `paths`. The two `@quilltap/plugin-*` entries are the ones Jest's `moduleNameMapper` already uses, so tests are checked against the SDK source they run against. Third-party SDKs are not mapped to `__mocks__`: tried, it breaks the types of `lib/` code that imports `better-sqlite3`.
- `moduleDetection: "force"` treats every test file as a module. It changes nothing at runtime (SWC compiles each file on its own).
- `tsconfig.tests.tsbuildinfo` is covered by the existing `*.tsbuildinfo` ignore.
- New `types/jest-dom-globals.d.ts`, one line: `import '@testing-library/jest-dom/jest-globals'`. It declares on `@jest/globals`'s `expect` the matchers `jest.setup.ts` already installs at runtime. It is also in the main program (`types/**` is not excluded) and changes nothing there.

`scripts/typecheck-tests.mjs`, run as `npm run typecheck:tests`:

1. Runs `node_modules/typescript/bin/tsc -p tsconfig.tests.json --pretty false` and parses each `file(line,col): error TSnnnn: message` line.
2. Keeps the diagnostics in files under `__tests__/` and `scripts/`. Others are printed under a "not counted" heading and do not fail: `lib/` is `npx tsc`'s job, and plugin sources are checked by `npm run build:plugins` and resolve differently with and without plugin installs (§4).
3. Counts by file and code and compares with `scripts/typecheck-tests.baseline.json`: an object of `{ "<repo-relative file>": { "TSnnnn": count } }`, keys sorted, no line numbers (they drift).
4. The check passes only when the counts equal the baseline. Above it, the script prints, for each file and code that rose, `baseline N, now M` and every diagnostic of that code in that file, then: "Fix the new error. The baseline only shrinks." Below it, the script lists what fell and says to run `npm run typecheck:tests -- --update` and commit the baseline. Both exit 1.
5. `--update` rewrites the baseline with lowered counts and removed entries, and refuses (exit 1, nothing written) if any count would rise or a new file or code would appear. Raising an entry means editing the JSON by hand, visible in review; the only accepted reason is a moved test file, whose entry moves with it in the same commit.

The check is its own command, not part of `npm run lint` (owner decision, 2026-12-07): `/commit` step 7, CI's Lint job (a step after `npx tsc`) and the release checklist's verify step each name `npm run typecheck:tests`. Cost on the measuring machine: about 23 seconds cold, as in CI, and about 4 seconds warm.

### 5.2 Burning the baseline down

Starting baseline: the 1,400 above minus the 6 fixed in Phase 4, so about 1,394 errors in 260 files (re-measured when written). They are concentrated: the 10 worst files hold 424 errors, the worst 50 hold 963.

| Code | Count | What it is, and the usual fix |
|---|---|---|
| TS2345 | 361 | Argument type: untyped `jest.fn()` passed where a typed function is wanted (`UnknownFunction` 47, `never` 31, `Mock<UnknownFunction>` 13); plain strings where a UUID template type is wanted (39); `Float32Array<ArrayBufferLike>` (43). Type the mock (`jest.fn<typeof fn>()`), build fixtures with the factories. |
| TS2554 | 216 | Wrong argument count, mostly route handlers called with three arguments where they take two: `wardrobe-route-factory.test.ts` 68, `scenario-item-route-factory.test.ts` 29, `documents/route.test.ts` 37. Call the current signature. |
| TS2322 | 209 | Assigned value: plain strings for literal unions (54 in one backup test), stale fixture shapes. |
| TS2339 | 120 | Property missing: `mockResolvedValue` on a function not typed as a mock, fields that were removed. |
| TS2352 | 117 | A cast between unrelated types. Fix the fixture; `as unknown as` only where the test means it. |
| TS2741 / 2739 / 2740 / 2353 | 177 | Fixture objects with missing or extra fields (`intervalMinutes` missing 24 times). |
| Other (33 codes) | 200 | Mostly single digits. |

| Directory under `__tests__/unit/` | Errors | Files | Leading codes |
|---|---|---|---|
| `app/` | 153 | 31 | TS2554 87, TS2345 30, TS2698 17 |
| `lib/services/` | 143 | 23 | TS2339 45, TS2345 33, TS2322 21 |
| `lib/mount-index/` | 141 | 11 | TS2352 60, TS2345 44, TS2554 34 |
| `lib/backup/` | 129 | 11 | TS2322 55, TS2345 40, TS2300 16 |
| `lib/wardrobe/` | 121 | 20 | TS2554 71, TS2322 19, TS2345 16 |
| top-level `*.test.ts` | 98 | 22 | TS18046 17, TS2741 14, TS2345 13 |
| `lib/api/` | 59 | 5 | TS2322 48 |
| `components/` | 54 | 24 | TS2353 15, TS2345 11, TS2741 9 |
| `lib/background-jobs/` | 53 | 8 | TS2352 20, TS2345 17 |
| `lib/tools/` | 52 | 8 | TS2345 34 |
| `lib/chat/` | 47 | 12 | TS2741 25 |
| the other 35, with `__tests__/eval/` and `scripts/` | 350 | 87 | each under 40 |

Burn-down rule: one pull request per directory (or per pair of small ones), fixing every error in it and running `--update`. The tests' behaviour must not change: the same tests pass, and a test that turns out to assert on a mock of a call that no longer exists is rewritten against the real signature, not deleted. Order: the directories the large refactors touch first, so they gain the check before they move code: `app/` and `lib/api/` (the API contract spec), `lib/mount-index/` (file identity), `lib/backup/` (settings and data-model specs), `lib/services/`, `lib/wardrobe/`; then the rest in any order. Nothing in this spec or a sibling waits for the burn-down to finish.

### 5.3 The integration suites and the pull-request test run

`test:unit` stays the unit config only and the gates call two commands: `npm run test:unit` and `npm run test:integration`. One command running both configs would break `npm run test:unit -- <path>` (the second config would get the path too), and Jest `projects` would fold the integration suites into the coverage run. `npm test` (both, through `test:all`) is unchanged.

`jest.integration.config.ts`: `testMatch` becomes `'**/__tests__/integration/**/*.test.{js,jsx,ts,tsx}'` and `'**/*.integration.test.{js,jsx,ts,tsx}'`; it gains the unit config's `isAgentWorktree`-aware `/\\.claude/` entries in `testPathIgnorePatterns` and `modulePathIgnorePatterns`.

`.github/workflows/ci.yml`, before and after:

| Part | Before | After |
|---|---|---|
| Triggers | `push` and `pull_request` on `[ main, bugfix, master, develop ]` | `push` and `pull_request` on `[ main, bugfix ]` |
| Lint job | one step, "Run ESLint and the spelling sweep": `npm run lint` | the step renamed "Run the lint chain": `npm run lint`; new step "Type-check the application and colocated tests": `npx tsc`; from Phase 4, new step "Type-check tests and scripts against the baseline": `npm run typecheck:tests` |
| Test job `if` | `github.event_name == 'push' && (github.ref_name == 'main' \|\| github.ref_name == 'bugfix')` | none: the triggers already limit the workflow to pushes to and pull requests into `main` and `bugfix` |
| Test job steps | zsh install; `npm run test:coverage`; upload coverage; coverage summary | first, "Detect a docs-only pull request" (`id: scope`): on `pull_request` only, lists the changed files against the base (`git diff --name-only` over the merge base; checkout with enough history to reach it) and sets `docs_only=true` when every one is under `docs/` or ends in `.md` outside `help/` and `plugins/`; then zsh install and the test steps, each also `if: steps.scope.outputs.docs_only != 'true'`: "Run unit tests with coverage" `if: github.event_name == 'push'`, `npm run test:coverage`; "Run unit tests" `if: github.event_name == 'pull_request'`, `npm run test:unit`; "Run integration tests" `if: ${{ !cancelled() }}`, `npm run test:integration`; upload and summary `if: github.event_name == 'push'`. A docs-only run ends with a step that prints "Docs-only pull request: suites skipped", so the job still reports `success` |
| Comment above Test | "The full suite runs only for commits that land on the protected branches … the suite runs once the work is merged." | "Pushes to main and bugfix run the unit suite under coverage; pull requests into them run it without coverage. Both run the integration suites, even when the unit run failed. A pull request that changes only docs (files under docs/, or .md files outside help/ and plugins/) skips the suites; the job still succeeds." |
| CI Summary | Test may be `success` or `skipped` | Lint, Build and Test must all be `success`; the "skipped by design" comment goes |

A docs-only pull request skips the suites (owner decision, 2026-12-07). The skip is a step inside the Test job, not a workflow `paths-ignore` or a job-level `if`, so the Test check always reports and CI Summary keeps requiring `success`. Docs-only means every changed file is under `docs/` or is a `.md` file outside `help/` and `plugins/`: help pages and the plugins' prompt files ship in the app and have tests (`plugins/` added during the run, 2026-12-07: the default-system-prompts plugin reads `prompts/*.md` at run time and a unit test checks them). Pushes to `main` and `bugfix` never skip. The Lint job runs on every pull request and still sweeps docs for the project's spelling. `concurrency` already cancels a superseded pull-request run.

`.claude/commands/commit.md` step 7, before:

> 7. If you have not already done so, it is worth running the following commands before the commit just to be sure it won't trip you up. **In a cloud session, run what the change calls for** — you decide how far-reaching the tests are (the spelling sweep alone for docs, `npx tsc` plus the related tests for a contained change); CI runs the full suite on the PR:
> - `npm run lint` - …
> - `npx tsc`
> - `npm run test:unit` - …

After:

> 7. If you have not already done so, run these before the commit. **In a cloud session, run what the change calls for** — the spelling sweep alone for docs; `npx tsc`, `npm run typecheck:tests` and the related tests for a contained change. The pull request's CI then runs lint, both type-checks, the whole unit suite and the integration suites before it can merge (a docs-only pull request skips the suites); coverage runs after the merge.
> - `npm run lint` - this must run for all the source. Fix all warnings and errors that you find, regardless of whether you think you caused them.
> - `npx tsc`
> - `npm run typecheck:tests` - the type-check of `__tests__/` and `scripts/` against its baseline, which may only shrink. If it says the baseline is stale, run `npm run typecheck:tests -- --update` and commit the baseline.
> - `npm run test:unit` - this must run for all the testable source. Fix all test failures, regardless of whether you think you caused them.
> - `npm run test:integration` - the real-SQLite suites, migrations among them.

The release checklist:

| File | Before | After |
|---|---|---|
| `.claude/release-checklist/tests.md` step 3 | `npm run test:unit` | `npm run test:unit` and `npm run test:integration`; the Report ends with both results |
| `.claude/release-checklist/verify.md` step 1 | `npm run lint`, `npx tsc`, `npm run test:unit` | the same plus `npm run test:integration` (and, from Phase 4, `npm run typecheck:tests`); the Goal names "the integration suites" |
| `.claude/release-checklist/deps.md` step 2 | `npx tsc`, `npm run test:unit` | the same plus `npm run test:integration` |
| `.claude/commands/release-checklist.md` | table row 11: "first full run of the unit suite"; `verify` paragraph: "it runs lint, `npx tsc` and the full unit suite" | "first full run of the unit and integration suites"; "it runs lint, `npx tsc`, the test type-check, the full unit suite and the integration suites" |
| `docs/developer/DEVELOPMENT.md` checklist item 14 | "Run lint, the type-check and the full unit suite" | "Run lint, both type-checks, the full unit suite and the integration suites" |

### 5.4 One stamp for the version

`scripts/update_version.sh` is the door. It gains one form, `scripts/update_version.sh --set <version>`, accepting `X.Y.Z`, `X.Y.Z-dev.N` or `X.Y.Z-bugfix.N` (anything else exits 1 having written nothing). It writes that version into root `package.json` and `packages/quilltap/package.json` and the README badge (green for `X.Y.Z`, yellow otherwise), skipping the branch and commit-count logic. The no-argument form is unchanged. Neither form touches `package-lock.json`; the release steps keep their `npm install`, and the pre-commit hook keeps `npm install --package-lock-only`. `scripts/build-quilltap-package.ts` and the `build:package` npm script are deleted: a second writer is what let the CLI drift.

`.claude/commands/tag-for-release.md`:

| Step | Before | After |
|---|---|---|
| top note | do not `sed` with backreferences; "use the Edit tool to modify `package.json`, `README.md`" | the same warning; version fields are written only by `scripts/update_version.sh --set`, everything else with the Edit tool |
| main 1, bugfix 1 | "Edit `package.json`: change … to `X.Y.0`"; `npm install`; "Edit `README.md`: change the badge … green" | `scripts/update_version.sh --set NEWRELEASE && npm install` (after NEWRELEASE is worked out from the dev or bugfix version) |
| main 6 | edit `package.json` to `X.(Y+1).0-dev.0`, `npm install`, edit badge | `scripts/update_version.sh --set NEWDEVVERSION-dev.0 && npm install` |
| main 9, bugfix 6 | edit `package.json` to `X.Y.(Z+1)-bugfix.0`, `npm install`, edit badge | `scripts/update_version.sh --set X.Y.(Z+1)-bugfix.0 && npm install` |
| every `git add` (main 4, 8, 9; bugfix 4, 6) | `package.json package-lock.json README.md …` | adds `packages/quilltap/package.json` |

`.github/workflows/release.yml`, job `build-app`, step "Validate tag": after the format check it compares the tag with `package.json` and with `packages/quilltap/package.json`, and checks that `README.md` holds `badge/version-<tag with - written as -->-`. Any disagreement fails with `::error::Tag '<tag>' does not match <file> ('<version>'). Run scripts/update_version.sh --set <tag> and re-tag.` The existing comment block gains one sentence: the Docker image copies `packages/quilltap` from the tagged tree, so its version must be the tag too. `publish-npm`'s `npm version "$GITHUB_REF_NAME" --allow-same-version` stays, now a no-op.

New test `__tests__/unit/scripts/update-version.test.ts`: in a temporary directory with `git init` and fixture copies of the three files, `--set 4.2.0-dev.0` writes all three with a yellow badge; `--set 4.1.0` writes a green badge; `--set 4.1` and `--set v4.1.0` exit non-zero and leave the files byte-identical; the no-argument form on a branch named `release` writes the base version.

### 5.5 One walker for the grep-tests

`__tests__/helpers/source-tree.ts`:

```ts
export const REPO_ROOT: string
export interface SourceQuery {
  roots: readonly string[]                  // repo-relative dirs or files: ['lib', 'app', 'server.ts']
  extensions?: readonly string[]            // default ['.ts', '.tsx']
  includeTests?: boolean                    // default false
  exclude?: readonly (string | RegExp)[]    // repo-relative prefixes, or patterns tested against the path
}
export interface SourceFile { rel: string; abs: string; text: string }
export function listSourceFiles(q: SourceQuery): string[]           // sorted, repo-relative, '/' separators
export function readSourceFiles(q: SourceQuery): SourceFile[]
export function stripComments(text: string): string
export function compareWithBaseline(
  found: Record<string, number>, baseline: Record<string, number>,
): { added: string[]; grown: string[]; shrunk: string[]; gone: string[] }
```

- **Listing:** one `git ls-files -z --cached --others --exclude-standard` per Jest worker, memoized, filtered to the roots and extensions and to files that exist on disk. The ignore rules are `.gitignore`'s, so `node_modules`, `.next`, `coverage`, plugin installs and agent worktrees never appear, and a new file that is not yet staged is still scanned. This is what `lib/navigation/single-source.test.ts` and four of the lint scripts already do.
- **Tests:** with `includeTests: false` a path is dropped if a segment is `__tests__` or `__mocks__`, or the name matches `*.test.*` or `*.spec.*`.
- **`stripComments`:** removes `//` and `/* */` comments outside string and template literals, replacing them with spaces and keeping newlines, so a failure can still cite a line number.
- **`compareWithBaseline`:** the one shape for a fence that tolerates known violations. The test computes `{ file: count }`, keeps its baseline as a literal object in the test file, and fails on any non-empty list, with a message naming the files: new or grown violations are fixed; shrunk or gone ones are removed from the baseline in the same commit. Like §5.1, the baseline always equals the tree.

All 42 tests in §1 move onto the helper and keep only their roots, allowlists and patterns:

| Where (under `__tests__/unit/`) | Files |
|---|---|
| top level, `app/`, `components/`, `background-jobs/`, `plugins/` | `api-route-versioning`, `app/aurora/character-page-save-model`, `components/theme-editor/container-layout`, `background-jobs/job-lanes-guard`, `background-jobs/schedulers-instance-settings`, `plugins/host-services-contract`, `plugins/plugin-utils-sdk-free-entries`, `plugins/openrouter-no-callmodel` |
| `lib/` top level and `lib/{agent-runs,api,brahma-console,characters,dynamic-backgrounds,memory,navigation,pascal,paths,process,repositories,wardrobe}/` | `fs-boundary-chokepoint`, `share-chokepoint`, `toast-stacking`, `agent-runs/no-silent-loop-chokepoint`, `api/content-disposition-chokepoint`, `api/delete-action-dispatch`, `api/file-op-failure`, `brahma-console/never-invents`, `characters/kind-chokepoint`, `characters/vault-chokepoint`, `dynamic-backgrounds/dangerous-chat-exception`, `memory/memory-index-and-retire`, `memory/scoring/scoring-chokepoint`, `navigation/single-source`, `pascal/custom-tool-definition`, `paths/containment-chokepoint`, `process/child-env-chokepoint`, `repositories/job-write-return-chokepoint`, `repositories/method-classification-guard`, `wardrobe/equip-chokepoint-fence`, `wardrobe/outfit-history-fence` |
| `lib/chat/`, `lib/database/`, `lib/documents/`, `lib/mount-index/` | `chat/labelled-transcript`, `chat/opening/opening-chokepoints`, `chat/stream-frames-chokepoint`, `chat/tool-permit-chokepoint`, `database/backends/sqlite/journal-mode-chokepoint`, `database/retired-path-overrides`, `documents/core-chokepoint`, `mount-index/{blob-facade,delete-path,mount-chunk-text,reach,store-ref,store-write-guard}-chokepoint` |

Tests that walk a temporary directory (`sync/walk-disk`, `store-write-guard-entry-points` and the like) are not grep-tests and stay as they are. The helper's own test, `__tests__/unit/helpers/source-tree.test.ts`, carries the grep-test that keeps the walker single: no file under `__tests__/unit/` other than the helper may both call `readdirSync` and read a path under `lib/`, `app/`, `components/`, `hooks/`, `migrations/`, `packages/` or `plugins/` with `readFileSync`, except an allowlist of the temporary-directory tests above. `TESTING_GUIDE.md` gains a "Grep-tests" section: name the file `*-chokepoint.test.ts`, `*-fence.test.ts` or `*-guard.test.ts`, list files through `source-tree.ts`, strip comments with its `stripComments` when a comment could match, and use `compareWithBaseline` for a ratchet.

### 5.6 The gates, in one table

`docs/developer/rules/workflow.md` gets a "Gates" section (after "The commit command and the pre-commit hook") holding this table. A spec or change that adds a gate adds its row and wires it where the row says, in the same pull request. A generator's `--check` goes into the `npm run lint` chain before `typecheck:tests`, which stays last.

| Gate | Command | Runs in | Cost measured 2026-12-07 |
|---|---|---|---|
| ESLint, spelling, CSS, modal, theme gates, CLI theme-engine and migrations `--check` | `npm run lint` (existing chain) | `/commit`; CI Lint (PR and push); release verify | 44.8 s |
| Icon CSS current (new, Phase 5) | `tsx scripts/generate-icon-css.ts --check` | lint chain | under 1 s |
| Plugin manifest schema current (new, Phase 5) | `tsx scripts/generate-plugin-manifest-schema.ts --check` | lint chain; the pre-commit hook still regenerates it | under 1 s |
| CLI core bundle current ([instance core](refactor-4-17-instance-core.md)) | `node scripts/build-cli-core.mjs --check` | lint chain | set by that spec |
| API reference current ([API contract](refactor-4-17-api-contract.md)) | `tsx scripts/generate-api-reference.ts --check` | lint chain | set by that spec |
| Tests and scripts type-check (§5.1) | `npm run typecheck:tests` | `/commit` step 7; CI Lint job; release checklist verify | 23 s cold, 4 s warm |
| Application type-check | `npx tsc` | `/commit`; CI Lint (new step); release verify and deps | 15.7 s cold, 3.2 s warm |
| Layer ratchet ([layering](refactor-4-17-layering.md)) | ESLint `no-restricted-imports` rule; a Jest architecture test on `source-tree.ts` | inside `npm run lint` and `npm run test:unit` | part of those |
| Unit suite | `npm run test:unit` / `npm run test:coverage` | `/commit`; CI PR (plain), push (coverage); release tests, verify, deps | 33.4 s locally (plain) |
| Integration suites | `npm run test:integration` | `/commit`; CI PR and push; release tests, verify, deps | 1.8 s |
| Build | `npm run build:plugins && npx next build --webpack` | CI Build | not measured |
| Plugin bundles match the committed ones ([first-party plugins](refactor-4-17-first-party-plugins.md), #528) | `tsx scripts/build-plugins.ts --check` | lint chain; `release.yml` `build-app` before "Build plugins" | set by that spec |
| Plugins validate ([plugin contract](refactor-4-17-plugin-contract.md)) | `quilltap plugins validate` on the bundled plugins and the sample | CI Build, from that spec's Phase 9 | set by that spec |
| Tag matches all three versions (§5.4) | "Validate tag" step | `release.yml` `build-app` | seconds |

The plugin-bundle row lands in the first-party plugins spec's in-tree build phase, not before: on today's unlocked per-plugin installs a rebuild could differ from the committed bundle because of a registry release nobody chose. That spec also adds the plugins' SDKs to the root `devDependencies` and removes `plugins/dist/*/node_modules`, which leaves the test type-check's counts unchanged (§4).

### 5.7 Scripts nothing calls

Callers searched with `git grep` over the whole tree outside the changelogs, release notes and finished specs.

| Script | Callers | Decision |
|---|---|---|
| `scripts/tag-release.sh` | the owner, by hand | Kept (owner decision, 2026-12-07). It tags `HEAD` with the root version and pushes the tag; it is how the owner chooses which dev commits start the release workflow. `release.yml`'s "Validate tag" (§5.4) catches a tag whose three version fields disagree. |
| `scripts/build-help-index.ts` | none | Delete. `@deprecated` since 2.15 and does not compile (2 of the 6 script errors). |
| `scripts/cleanup-old-files.ts` + `oneoff:cleanup-old-files-v1.6` | the npm script only | Delete both. A 1.6 storage cleanup. |
| `scripts/migrate-to-single-user.ts` | the startup error in `lib/startup/enforce-single-user.ts` | Delete, and drop the two lines of that error that name it. It was the 2.8 upgrade step and reads `api_keys` columns current databases no longer have. |
| `scripts/fix-api-keys.ts` | none | Delete. Same columns. |
| `scripts/ecs-logs.sh` | none | Delete. Reads a CloudWatch log group for hosting that no longer exists. |
| `scripts/audit-mount-blob-sha256.mjs` | none | Delete. A one-off check of migration `repair-mount-blob-sha256-from-bytes-v1`, which has its own integration suite, now in every gate. |
| `scripts/theme-fit-report.ts` | none | Delete. It produced the tables of a finished Calliope spec. |
| `scripts/upgrade-dependencies.sh` + `update:npm` | the npm script only | Delete both. It runs `npm upgrade` in the hand-published packages, which `/npm-update-deps` forbids. |
| `scripts/build-quilltap-package.ts` + `build:package` | the npm script only | Delete both (§5.4). |
| `scripts/concierge-three-state-test.sh`, `scripts/delete-test-characters.sh` | none (run by hand) | Keep. Listed in `TESTING_GUIDE.md` under a new "Hand-run scripts" heading so the next sweep finds a caller. |
| `scripts/theme-probe/run.ts` | `knip.json`, its README | Keep; fix its 4 type errors with a local type for the part of `playwright-core` it uses, in place of `typeof import('playwright-core')`. |

`build:docker`, `start:docker` and their scripts stay (`DEVELOPMENT.md`, `CLI.md`, `DOCKER_TEST_PLAN.md`).

### 5.8 Dependencies, the bug form and native-port leftovers

| Item | Change |
|---|---|
| `openai` | Unchanged, in `dependencies` (§4). |
| `node-fetch` | Delete `import fetch from 'node-fetch'` in `lib/images-v2.ts` and the dependency. The function uses `safeFetch`. |
| `ts-node` | Delete the devDependency, the `"ts-node"` block in `tsconfig.json`, the `knip.json` ignore entry; the usage comment in `migrations/scripts/reencrypt-api-keys.ts` says `npx tsx`. |
| `@types/adm-zip` | Delete; nothing imports `adm-zip`. |
| `docs/developer/DEAD_CODE_REPORT.md` | Its dependency section records the three removals. |
| `.github/ISSUE_TEMPLATE/bug.yml` | Remove the `provenance-class` and `v5-status` dropdowns. The "How it was found" hint becomes "e.g. using Quilltap, code reading, a test, a spec review." Issues already filed keep their text. |
| `docs/developer/rules/workflow.md`, "Filing bugs" | Before: "…writing the form's headings into the body: Severity, Who it bites, Provenance (Original to v4 / Pinned / Faithful / Inert), How it was found, v5 status, Symptom, Root cause (file and line), Why it survived, Fix site, How to verify." After: "…writing the form's headings into the body: Severity, Who it bites, How it was found, Symptom, Root cause (file and line), Why it survived, Fix site, How to verify." |
| `.qt-oracle-mirror` | Remove its entries from `eslint.config.mjs`, `jest.config.ts` (both pattern lists) and `.gitignore`. |
| `lib/char-insert/**` ESLint contract | Keep the rule; reword the three comments in `eslint.config.mjs` so they no longer cite v5. Same for the `v1` file-name comments in `scripts/generate-emoji-index.ts` and `scripts/generate-unicode-index.ts` (file names unchanged). |

CLAUDE.md's "Filing bugs" names no form fields and needs no change.

### 5.9 Documents

| File | Change |
|---|---|
| CLAUDE.md, "Before committing" | Before: "Check TypeScript with **`npx tsc`**, not `npm run build`. Lint with **`npm run lint`**." After: "Check TypeScript with **`npx tsc`**, not `npm run build`, and `__tests__/` and `scripts/` with **`npm run typecheck:tests`** (against a baseline that may only shrink). Lint with **`npm run lint`**." |
| `TESTING_GUIDE.md` | Overview: drop "CI integration via pre-commit hooks that run tests"; say what `/commit` and CI run. NPM Scripts: `npm test` runs unit and integration, not "all unit tests"; add `test:unit`. Replace "Pre-commit Hook" with what `.githooks/pre-commit` does (four steps) and a pointer to `/commit` and the Gates table. New sections: "Type-checking tests" (§5.1, the update command, the moved-file rule), "Grep-tests" (§5.5), "Hand-run scripts" (§5.7). |
| `DEVELOPMENT.md` | "Type Checking" adds `npm run typecheck:tests`; "Testing Your Changes" and "Contributing" step 5 add `npm run test:integration`; checklist item 14 per §5.3. |
| `next.config.js` comment | "`npx tsc` against tsconfig.json is what checks them" becomes: colocated tests by `npx tsc`, `__tests__/` and `scripts/` by `npm run typecheck:tests`. |
| `docs/changes/CHANGELOG_V4.11.md` | Unchanged: it records what was believed at 4.11. |
| `.claude/commands/update-documentation.md` | Lists the new TESTING_GUIDE sections if it lists sections. |

No help page changes: nothing here is visible to a Quilltap user. Each phase adds its `docs/CHANGELOG.md` entry.

## 6. Phases

Phases 1–3 are cheap and should land before the large refactors start; Phase 3 must land before the layering and shared-utilities specs write their grep-tests. Phase 7 runs alongside everything else and blocks nothing. No phase changes a schema or a plugin; Phase 2 changes the CLI's `package.json` version only, which publishes at release (the CLAUDE.md `packages/quilltap` exception).

1. **Integration suites and pull-request tests** (#526, #529). `ci.yml` per §5.3, including the `npx tsc` step and the docs-only skip; `jest.integration.config.ts`; `commit.md` step 7 (without the `typecheck:tests` mentions); the four checklist files and `DEVELOPMENT.md` item 14; the "Gates" section in `workflow.md` with the rows that exist. Before: nothing. Verified by `npm run test:integration` green locally, and by a pull request to `main` whose CI shows the Test job running `test:unit` and `test:integration`; the same pull request carrying, on a throwaway commit, a failing assertion in one integration suite shows Test and CI Summary red; and a docs-only change shows Test green with the suites skipped. Behaviour-neutral for the app.
2. **One version stamp** (#527). `update_version.sh --set`; `tag-for-release.md`; `release.yml` "Validate tag"; delete `build-quilltap-package.ts` and `build:package` (`tag-release.sh` stays, owner decision 2026-12-07); the new test. Its own commit on `main` runs `update_version.sh`, which brings `packages/quilltap/package.json` back to the root version. Verified by the test, by a dry read of `tag-for-release.md` with `--set`, and after the next release by `git show <tag>:packages/quilltap/package.json`. Behaviour-neutral.
3. **Shared walker**. `__tests__/helpers/source-tree.ts` and its test; the 42 grep-tests moved onto it; `TESTING_GUIDE.md` "Grep-tests". Before deleting each old walker, the implementer prints both file lists once and confirms the new one is equal, or a superset that still passes; a test whose list would shrink keeps its scope through `exclude`/`roots` until it matches. Verified by the full unit suite and, for three fences chosen at random, a deliberate violation that still fails. Behaviour-neutral.
4. **Type-check tests and scripts** (#525). `tsconfig.tests.json`, `types/jest-dom-globals.d.ts`, `scripts/typecheck-tests.mjs`, the baseline, `typecheck:tests` as its own command, named in `commit.md` step 7, CI's Lint job and `verify.md`; delete `scripts/build-help-index.ts` and fix `scripts/theme-probe/run.ts`, so `scripts/` has no entry in the baseline; CLAUDE.md, `commit.md`, `TESTING_GUIDE.md`, `DEVELOPMENT.md`, `next.config.js` per §5.9. Verified: `npx tsc -p tsconfig.tests.json --listFilesOnly | ggrep -c '/__tests__/unit/'` reports 1,748 on `HEAD` (the same count for `tsconfig.json` is 1); adding a wrong argument count to a test under `__tests__/unit/` fails `npm run typecheck:tests` with the message in §5.1; fixing one error and running it reports a stale baseline; the check gives the same result with and without `plugins/dist/*/node_modules`. Behaviour-neutral.
5. **Generated-file checks**. `--check` for `generate-icon-css.ts` and `generate-plugin-manifest-schema.ts` in the style of `build-cli-migrations.mjs` (compare, print which file is stale and the command that refreshes it, exit 1; write nothing); both join the lint chain; Gates rows. Verified by editing `_icons.css` by hand and seeing lint fail. Behaviour-neutral.
6. **Dead weight**. §5.7 deletions (except the three Phases 2 and 4 already made), §5.8 dependency changes with the lockfile, the bug form, `workflow.md`, the native-port leftovers, `DEAD_CODE_REPORT.md`. Before: Phase 4, so the baseline has no `scripts/` entries for the deleted files. Verified: `git grep` for each deleted name returns only changelogs and release notes; with `ts-node` uninstalled both Jest configs run; `npm run build` passes without `node-fetch`; `npm run lint`, `npx tsc`, both suites. Touches `lib/` (two files) and root dependencies, so the commit on `main` bumps the version.
7. **Burn-down**, one pull request per directory per §5.2, each with `--update`. Behaviour-neutral; each is verified by the unit suite passing with the same test count.

The plugin-bundle, CLI-core, API-reference, layer and plugin-validate gates are wired in their own specs' phases, following §5.6. The layering spec asks for its architecture tests in the unit suite and its ESLint blocks in `npm run lint`, both of which run on pull requests and in `/commit` after Phase 1.

## 7. Tests and gates

- Phase 2: `__tests__/unit/scripts/update-version.test.ts`.
- Phase 3: `__tests__/unit/helpers/source-tree.test.ts` (listing honours roots, extensions, `includeTests`, `exclude` and `.gitignore`; sees an untracked file; `stripComments` keeps strings like `'http://x'` and line count; `compareWithBaseline` reports each of the four lists), plus the grep-test in §5.5 that keeps the walker single.
- Phase 4: the `typecheck:tests` gate itself; a small test, `__tests__/unit/scripts/typecheck-tests.test.ts`, feeding the parser and comparer canned `tsc` output (rise, fall, equal, a diagnostic outside `__tests__/` and `scripts/`, `--update` refusing a rise).
- Phase 5: the two `--check`s, exercised on every lint run.
- What keeps things single afterwards: `release.yml`'s three-way version check (one stamp), the source-tree grep-test (one walker), the lint-chain baseline (no new type errors), the CI Summary requiring Test on every pull request.
- Nothing to check by hand on V4test: no phase changes what a running instance does, apart from the startup error text in Phase 6, which appears only with `AUTH_DISABLED=false`.

## 8. Decisions

**Decided by the owner (2026-12-07):**

- (At the stage 2 checkpoint, 2026-12-07.) The test type-check is its own command, `npm run typecheck:tests`, named in `/commit`, CI's Lint job and the release checklist; it is not part of `npm run lint`. Replaces settled point 3.
- (At the stage 2 checkpoint, 2026-12-07.) A docs-only pull request (every changed file under `docs/` or a `.md` file outside `help/` and `plugins/`) skips the test suites, by a step inside the one Test job so the check still reports `success`. Replaces the docs-only part of settled point 5.
- (At the stage 2 checkpoint, 2026-12-07.) `scripts/tag-release.sh` stays: it is how the owner chooses which commits are tagged for the release workflow. `build-quilltap-package.ts` and `build:package` are still deleted, since no CI job uses them. Amends settled point 6.
- Pull requests into `main` or `bugfix` run the unit and integration tests without coverage; the coverage run stays on pushes to `main` and `bugfix`; `/commit` and the release checklist also run the integration suites. This brings back the cheaper run that commit `2aca093c0` took off pull requests, not the coverage run.
- No npm workspaces.
- 2026-12-11: Phase 7, the burn-down, is not part of 4.17.0; it goes on in 4.18, a directory at a time as §5.2 says.

**Settled in this spec:**

1. The second project is `tsconfig.tests.json` with the contents in §5.1, including the `@quilltap/plugin-*` paths, `moduleDetection: "force"` and the jest-dom globals declaration: it checks what Jest runs, and those settings remove 574 errors that come from configuration, not from test drift. Overrule before Phase 4.
2. The baseline is per file and per error code, must equal the tree exactly, and counts only `__tests__/` and `scripts/`: a per-directory count lets a new error hide behind a fixed one, and exactness stops a stale higher count from absorbing a regression. Overrule before Phase 4.
3. *(Overruled by the owner, 2026-12-07: a separate command; see above.)* CI gains a separate `npx tsc` step: CI type-checked no file before.
4. Two commands (`test:unit`, `test:integration`), not one: it keeps `test:unit -- <path>` working and keeps the integration suites out of the coverage run. Overrule before Phase 1.
5. One Test job with event-conditioned steps, no job-level `if`, and `master`/`develop` dropped from the triggers: one check name and one zsh install. *(The docs-only skip was overruled by the owner, 2026-12-07; see above.)* Overrule before Phase 1.
6. `scripts/update_version.sh --set` is the one stamp, and `build-quilltap-package.ts` is deleted rather than adopted (`tag-release.sh` kept, owner decision above): the shell script already stamps all three fields and the badge colour on every commit. Overrule before Phase 2.
7. The release workflow also checks the README badge: it costs one `grep`, and the badge is one of the three stamped fields. Overrule before Phase 2.
8. The shared walker lists files through `git ls-files --cached --others --exclude-standard`: `.gitignore` becomes the one ignore list, untracked new files are still scanned, and four lint scripts already do it. Overrule before Phase 3.
9. A tolerant grep-test keeps its baseline as a literal in the test file and must match the tree exactly, the same rule as the type-check baseline. The one exception is a baseline that another tool reads as well: the layering spec keeps its in `architecture/baseline.json`, because its ESLint blocks are generated from the same list. The equality rule is the same. Overrule before Phase 3 (the layering spec depends on it).
10. `openai` stays in `dependencies`, against the first reading that it was unused: the first-party plugins spec lends it to plugins at run time, and tests resolve it today. Overrule with that spec.
11. `migrate-to-single-user.ts`, `fix-api-keys.ts`, `audit-mount-blob-sha256.mjs`, `theme-fit-report.ts`, `ecs-logs.sh`, `cleanup-old-files.ts` and `upgrade-dependencies.sh` are deleted; the two acceptance scripts and the theme probe stay. Overrule before Phase 6.
12. The bug form loses both v5 fields, its example list names no instance, and filed issues keep their text. Overrule before Phase 6.
13. The `lib/char-insert/**` framework-free rule stays with reworded comments; the `.qt-oracle-mirror` ignores go. Overrule before Phase 6.
14. `CHANGELOG_V4.11.md` is left as written. Overrule before Phase 4.

## 9. Outcome

### Phase 1 (S14.P1), 2026-12-07

Landed as §5.3 describes, with the owner's docs-only skip (§8). `ci.yml`: triggers `main` and `bugfix`; the Lint job's `npx tsc` step; one Test job with a `scope` step that skips the suites for a docs-only pull request and still reports success; unit (coverage on push, plain on pull requests) and integration steps; CI Summary requires Lint, Build and Test. `jest.integration.config.ts` matches colocated `*.integration.test.*` files and ignores agent worktrees. `/commit` step 7, the four checklist files, `DEVELOPMENT.md` item 14 and a Gates section in `workflow.md` name the integration suites. Locally, `npm run test:integration` ran 29 suites, 296 tests, green.

CI proof: throwaway pull request #531, from `origin/main` plus only `ci.yml`, `jest.integration.config.ts` and one deliberately failing integration test. Its Test job detected `docs_only=false`, ran `test:unit` (27,162 passed) and `test:integration`, which failed on the throwaway test; Test and CI Summary were red, Lint and Build green. Closed unmerged, branch deleted. The third check, a docs-only pull request showing Test green with the suites skipped, can only run once the new `ci.yml` is on `main` on GitHub (a pull request runs the base branch merged with its head); it waits on the owner's push (runbook §9).

Departures:

- **`plugins/` is not docs-only either** (during the run, 2026-12-07). The default-system-prompts plugin reads `plugins/dist/qtap-plugin-default-system-prompts/prompts/*.md` at run time and a unit test checks them, the same reason the owner gave for excluding `help/`.
- The Gates section lists only the rows that exist after this phase; the `typecheck:tests` row arrives with Phase 4.
- `.claude/commands/release-checklist.md`'s `deps` paragraph and `verify.md`'s wording were brought in line with the new steps, beyond the rows §5.3 names.
- The docs-only proof ran after the owner pushed `main`: throwaway pull request #532 (one new file under `docs/`) detected `docs_only=true`, skipped every suite, and Test passed in 13 s. Closed unmerged, branch deleted.

### Phase 2 (S14.P2), 2026-12-07

Landed as §5.4 describes, with the owner's decision to keep `scripts/tag-release.sh`. `update_version.sh --set <version>` writes the three fields through one `write_version` function that the no-argument form now shares; `tag-for-release.md` stamps with it and stages `packages/quilltap/package.json` in every version commit; `release.yml`'s "Validate tag" compares the tag with all three fields; `build-quilltap-package.ts` and `build:package` are gone (no workflow, script or live doc used them). `__tests__/unit/scripts/update-version.test.ts` covers the cases §5.4 lists and more. Release rule 6 (runbook §7) is now in play.

Departures:

- **The badge check decodes the badge** and compares versions exactly, rather than §5.4's substring test, which would pass a release tag `4.1.0` against a dev badge `4.1.0--dev.3`.
- **`update_version.sh` refuses any argument other than `--set`.** It used to ignore arguments, so `update_version.sh 4.1.0` silently did a dev bump. `/commit` passes none.
- `tag-for-release.md`: bugfix step 5's conflict list names `packages/quilltap/package.json`; the hand-escaping note for the badge went, since the script escapes.
- **`DEVELOPMENT.md`'s "Git and Github release instructions"** (a site §5.4 missed) held a second, stale hand-run release procedure that wrote the version with `sed` and never touched `packages/quilltap/package.json`, the same drift as #527. Its body is replaced by a pointer to `/tag-for-release`, the stamp rule, and what `tag-release.sh` is for.

### Phase 3 (S14.P3), 2026-12-07

Landed as §5.5 describes: `__tests__/helpers/source-tree.ts` lists files once per worker with `git ls-files --cached --others --exclude-standard`, with `roots`, extensions, `includeTests`, `exclude`, `stripComments` and `compareWithBaseline`; its own test also holds the single-walker fence. Before each old walker was deleted, its file list was compared with the new one as sets: every test's list was equal (none shrank, none grew), several keeping their scope through `exclude` or `includeTests`. No assertion or baseline changed; a few `expect` lines changed only to read the helper's `{ rel, text }` shape. A deliberate violation still failed `blob-facade-chokepoint`, `store-ref-chokepoint` and `host-services-contract`.

Departures:

- **43 grep-tests, not 42.** `__tests__/unit/lib/mount-index/sync/disk-boundary.test.ts` walked `lib/mount-index/sync/*.ts` and was missed by §4's list; it moved too, same 9 files.
- Eleven tests that carried their own comment-stripping regex use `stripComments`; four that read named files (containment, delete-path, mount-chunk-text, store-ref) keep their own stripper, so a named-file check sees exactly what it saw.
- The single-walker fence allowlists four tests that walk non-source directories (a temp lock directory, built plugin bundles, a temp output directory, the default-system-prompts Markdown files), each with its reason.

### Phase 4 (S14.P4), 2026-12-07

Landed as §5.1 describes, with the owner's decision that `npm run typecheck:tests` is its own command: `/commit` step 7, CI's Lint job (after `npx tsc`) and the release checklist's verify step run it; `npm run lint` does not. Starting baseline: **1,394 errors in 260 files**, none in `scripts/` (`build-help-index.ts` deleted, `theme-probe/run.ts` fixed). `tsconfig.tests.json` lists 1,763 files under `__tests__/unit/` (`tsconfig.json`: 1). A new wrong-argument-count error failed the check with the §5.1 message; fixing an existing error reported a stale baseline; the counted diagnostics were byte-identical with and without `plugins/dist/*/node_modules` (checked on a copy of the tree, so the running dev server kept its plugins). Cold run about 23 s, warm about 4 s.

Departures:

- One error from a test S13.P1 had added that morning (a `fetchJson` mock missing `status`) was fixed rather than baselined.
- `scripts/typecheck-tests.mjs` also fails on a `tsc` line that is not a file diagnostic (a broken config), on a missing baseline file, and on a non-zero `tsc` exit with no output, so a broken setup cannot pass as zero errors. It exports its parser and comparer; the test runs it in a plain Node child because Jest cannot transform `import.meta`.
- The first baseline was written by a one-off call to the script's own functions, since `--update` refuses to add entries.
- `TESTING_GUIDE.md` got the whole §5.9 row (Overview, NPM Scripts, the Pre-commit Hook section rewritten from `.githooks/pre-commit`, which runs no tests). `DEVELOPMENT.md`'s "Testing Your Changes" and "Contributing" name `npm run test:integration` (missed in Phase 1) and `npm run typecheck:tests`.
- §2 Goal still described the check as part of `npm run lint`; corrected to the owner's decision.
- Follow-up in S1.P3's commit: the count depended on the gitignored `next-env.d.ts` (it makes `process.env.NODE_ENV` read-only), so CI saw two errors fewer than a dev checkout and called the baseline stale. The two assignments in `__tests__/unit/env.test.ts` now type-check either way; baseline 1,392 errors in 259 files.

### Phase 5 (S14.P5), 2026-12-07

Landed as §5.6 describes: `generate-icon-css.ts --check` and `generate-plugin-manifest-schema.ts --check` compare the generated string with the committed file and, when it differs, name the file and its refresh command and exit 1 without writing; both join the end of `npm run lint`. A one-space edit to `_icons.css` and to `plugin-manifest.schema.json` each failed lint with the right message; both committed files were current. No departures; `rules/themes.md` says nothing about regenerating the icon CSS, so it needed no change.

### Phase 6 (S14.P6), 2026-12-07

Landed as §5.7 and §5.8 describe, with the owner's answers at the checkpoint (settled points 10–13). Deleted: `migrate-to-single-user.ts`, `fix-api-keys.ts`, `audit-mount-blob-sha256.mjs`, `theme-fit-report.ts`, `ecs-logs.sh`, `cleanup-old-files.ts`, `upgrade-dependencies.sh`, and the npm scripts `oneoff:cleanup-old-files-v1.6` and `update:npm`. Removed `node-fetch`, `ts-node` and `@types/adm-zip` with `npm uninstall` (npm 11.21.0, `/usr/local/bin/npm`; 21 packages left the lockfile, no `libc` line changed); the `ts-node` block in `tsconfig.json`, its `knip.json` ignore and the `import fetch` in `lib/images-v2.ts` went too, and the `reencrypt-api-keys.ts` usage comment says `npx tsx`. The startup error in `enforce-single-user.ts` no longer names the script. The bug form lost both v5 fields and its "How it was found" hint names no instance; `workflow.md` lists the new headings. `.qt-oracle-mirror` is out of ESLint, both Jest pattern lists and `.gitignore`; the `lib/char-insert/**` rule stays with reworded comments, as do the two `v1` comments in the index generators. `DEAD_CODE_REPORT.md` has a 2026-12-07 section. The baseline held no entry for a deleted file.

Verified: `git grep` for each deleted name finds only changelogs, release notes and the 4.17 refactor specs; with `ts-node` uninstalled both Jest configs load and run; `npm run build` passed on a copy of the tree without `node-fetch` (a copy, so the running dev server's `.next` was left alone); `npm run lint`, `npx tsc`, `npm run typecheck:tests` (1,366 errors in 256 files, equal to the baseline), `npm run test:unit` (2,031 suites, 27,645 tests) and `npm run test:integration` (31 suites, 303 tests) pass.

Departures:

- Both Jest configs and the build were checked with `ts-node` gone from `node_modules`, not by a separate uninstall step.
- The `v1` comments in the index generators now say that other code and tests refer to the asset by file name, since the "byte-identical copy" they gave as the reason belonged to the native port.
- `docs/developer/features/complete/refactor-4-17-data-model-leftovers.md` and the runbook still name some deleted scripts; they are planning documents for this refactor and were left as written.

### Phase 7 (S14.P7), part 1, 2026-12-12

`__tests__/unit/app/` (131 errors, 28 files) and `__tests__/unit/lib/api/` (57 errors, 4 files) are clean: the baseline fell from 1,323 errors in 245 files to 1,135 in 213. The two directories ran 213 suites and 2,116 tests before and after. No application source changed.

Departures:

- Parts land as commits on `main`, not one pull request per directory: the owner's checkout commits on `main` under stage 14's standing instruction.
- Five route tests (`system/home`, `system/dynamic-backgrounds`, `system/restore`, `documents`, `chats/[id]/qtap-target`) mock `@/lib/api/middleware`, so the exported handler takes the request context the real handler type does not have. Each keeps one local cast of the route export describing the mock's signature. A typed middleware mock in `__tests__/helpers/` would remove the five casts; it belongs with the shared repository-mock kit follow-up (§3).
- Stale fixtures brought up to date with the real shapes, found once the types were checked: API-key fixtures use `key_value`, tag fixtures `nameLower` and `quickHide`; file and character fixtures come from `createMockFileEntry` and `createMockCharacter`; the pause-sync test no longer passes `triggerContinueModeRef`, which `useChatControls` stopped taking.

### Phase 7 (S14.P7), part 2, 2026-12-12

`__tests__/unit/lib/mount-index/` (140 errors, 10 files) is clean: the baseline fell from 1,135 errors in 213 files to 995 in 203. The same tests ran and passed before and after. No application source changed.

Departures:

- `scenario-item-route-factory.test.ts` mocks `@/lib/api/middleware` too; it keeps one local helper typing the handlers as the mock leaves them, as part 1's five route tests do.
- Stale fixtures given the fields their types gained: `DocMountPoint` fixtures gained `formerNames`, the three counters and the timestamps (and lost their `as DocMountPoint` casts); `enqueueEmbeddingGenerate` results gained `jobId`. Query vectors in `document-search.test.ts` are real `Float32Array`s.

### Phase 7 (S14.P7), part 3, 2026-12-12

`__tests__/unit/lib/backup/` (126 errors, 11 files) is clean: the baseline fell from 995 errors in 203 files to 869 in 192. The directory's 34 suites and 414 tests passed before and after. No application source changed.

Departures:

- `restore-field-fidelity.test.ts` and `restore-embedding-reconcile.test.ts` call `restore()` with `mode: 'merge'`, a mode `RestoreOptions` no longer has; `restore()` skips both its branches for it, so these tests exercise a no-wipe, no-remap path no caller reaches. Changing the mode would change what they test, so each file types the value once as `LEGACY_MERGE_MODE`, with a comment. Filed as #662 to move them onto the real modes.
- Four files called `restore(userId, path, opts)`; the current signature is `(path, opts)`. `disguise-ledger-backup.test.ts` had its import block twice. `uuid-remapper.test.ts` types its `randomUUID` mock as returning a plain string, since it hands out placeholder ids on purpose.
- Fixtures given their real shapes: the `backup-parser` count test's messages use `role: 'USER'`, `createdAt` and `attachments`, and its manifest counts gained `llmLogs`; a mocked library write gained `linkId`. The legacy-shape fixtures in `mount-index-coercion.test.ts` were left as they were.

### Phase 7 (S14.P7), part 4, 2026-12-12

`__tests__/unit/lib/services/` (132 errors, 22 files) is clean: the baseline fell from 869 errors in 192 files to 737 in 170. The directory's 116 suites and 1,739 tests passed before and after. No application source changed.

Departures:

- Fixtures moved onto the current types where they had drifted: LLM-log call types (`'CHAT_MESSAGE'`), timestamp formats (`'ISO8601'`), seat status (`'absent'`, which replaced `'departed'`), file-attachment fallback results (`textContent`, `imageDescription`, `'unsupported'`), `userCharacter` for `persona`, search results with `snippet`, and the tool-option flags added since. Connection and image profiles in `provider-routing.test.ts` now come from the factories.
- `auto-configure.test.ts` keeps one value the types forbid on purpose: a failed web search with `results: null`, which the service tolerates. It is typed once as `FAILED_SEARCH_WITH_NULL_RESULTS`, with a comment.
- Four helpers build deliberately partial objects (`providerWith`, `makeChat`, `characterMap`, `charactersOf`) and cast them once, with a comment.
- `markdown-renderer.service.test.ts` builds its `+…+` pattern with `new RegExp`: the tests' tsconfig targets ES2017, which rejects a named group in a regex literal. The pattern is unchanged.
- Left as found: a second `buildTools` mock in `turn-tools.test.ts` passes `offer: { kind: 'all' } as never`, not a real `ToolOffer` kind; the cast was already there and the test passes.

### Phase 7 (S14.P7), part 5, 2026-12-12

`__tests__/unit/lib/wardrobe/` (116 errors, 20 files) is clean: the baseline fell from 737 errors in 170 files to 621 in 150. The directory's 57 suites and 805 tests passed before and after. No application source changed. This finishes the directories §5.2 names first.

Departures:

- `routes/wardrobe-route-factory.test.ts` mocks `@/lib/api/middleware` and keeps its three-argument handler calls, through one local `asMocked()` helper, as parts 1 and 2 did.
- Wardrobe item fixtures written before folders gained `folder: ''`, and some `replace: false`. `ForeignWardrobeImageError` is built with its real two arguments; a `DatabaseStoreError` code `'IO_ERROR'`, no longer a code, became `'CONFLICT'` (the code under test reads only the message).
- `folder-filing.test.ts` keeps an outfit typed `['top', 'bottom', 'head']`; `'head'` is not a current slot, and filing never reads the types. Typed once as `HEAD_TYPE`, with a comment.

### Phase 7 (S14.P7), part 6, 2026-12-12

`__tests__/unit/components/` and `__tests__/unit/lib/tools/` (103 errors, 32 files) are clean: the baseline fell from 621 errors in 150 files to 518 in 118. The two directories' 371 suites and 3,874 tests passed before and after. No application source changed.

Departures:

- Fixtures given the fields their types gained since they were written (homepage chat, project and character cards, inventory `showInAvatar`, image-profile `parameters`, theme drafts' `styles`, wardrobe `folder`, history `actorToolName`); fields the types dropped were removed where no assertion read them. `help-search-handler.test.ts` mocked `extractSearchTerms` with a shape the source no longer returns; it now returns the real one.
- Three stale values kept, each typed once with a named constant and a comment: a `'help'` workspace tab kind (`qtap-link-provider.test.ts`), a `{ chatId }` dialog context (`disguises-library.test.tsx`) and a `'personas'` export type (`useExportData.test.ts`).
- `doc-edit-policy-gates.test.ts` had four `beforeEach(() => jest.clearAllMocks())` arrows returning `jest`; they are block bodies now.

### Phase 7 (S14.P7), part 7, 2026-12-12

`__tests__/unit/lib/chat/` and `__tests__/unit/lib/background-jobs/` (93 errors, 20 files) are clean: the baseline fell from 518 errors in 118 files to 425 in 98. The two directories' 121 suites and 1,584 tests passed before and after. No application source changed.

Departures:

- `established-fact-leaks.test.ts` called `attributeMessagesForCharacter` with four arguments cast `as never`; it now passes the current `(messages, participantId, names)`, with the same assertions. `NoWardrobeImageProfileError` is built with no arguments, as the class takes none.
- Fixtures moved onto the current types: 24 `TimestampConfig` literals gained `intervalMinutes`; four hand-rolled `makeCharacter` fixtures in the turn-manager tests dropped fields `Character` no longer has and gained the ones it requires; a cheap-LLM selection and a connection profile took their current shapes; seat status `'departed'` became `'absent'`, as in part 4. The shared factory in `__tests__/unit/lib/fixtures/test-factories.ts` is itself in the baseline, so these fixtures could not use it yet; the repository-mock kit follow-up (§3) should give the tests one character factory.
- `scene-state-tracking.test.ts` mocks `resolveUncensoredCheapLLMSelection` to return `null` by default, which the function never does (it falls back to the standard selection). Kept, typed once as `NO_UNCENSORED_SELECTION` with a comment; a stale default in the test, not a bug in the handler.

### Phase 7 (S14.P7), part 8, 2026-12-12

`__tests__/unit/lib/pascal/`, `lib/import/` and `lib/workspace/` (105 errors, 9 files) are clean: the baseline fell from 425 errors in 98 files to 320 in 89. The three directories' 82 suites and 1,844 tests passed before and after. No application source changed.

Departures:

- `export-format-parser.test.ts`, "should accept data with populated arrays", passed a `data` option `createMockQuilltapExport` does not take, so it was validating the factory's default export. It now spreads the populated `data` over the factory's result, so it checks the data it names; it still passes.
- The "custom manifest metadata" test keeps `exportedBy` and `exportedAt`, which `QuilltapExportManifest` no longer has: the test checks that the parser passes extra manifest keys through. Typed once with a comment.
- `quilltap-import-service.test.ts` reads `characters.create` and `memories.create` through two local views typed with the real `(data, { id })` signature; the shared mock in `mock-repositories.ts` is itself in the baseline and still types one parameter (the repository-mock kit follow-up, §3).
- Fixtures moved onto the current types: `EffectSubjects` gained `now`, gate conditions `subject`, draft effects come from `newDraftEffect('write')`, and `createMockRoleplayTemplate` lost the `pluginName` the type dropped.

### Phase 7 (S14.P7), part 9, 2026-12-12

The rest of `__tests__/unit/lib/` (177 errors, 54 files) is clean, with the shared fixtures: the baseline fell from 320 errors in 89 files to 143 in 35. The directory's 1,243 suites and 17,937 tests passed before and after, and the whole unit suite (34,218 passed, 2 skipped) and the integration suites (567) are unchanged. No application source changed.

Departures:

- `__tests__/unit/lib/fixtures/test-factories.ts` and `mock-repositories.ts` match the current domain types. The persona factories and the `personas` mock repository went with the `Persona` type; nothing used them but unused imports. Character, chat, chat-participant, memory, connection-profile, image-profile, embedding-profile and roleplay-template factories gained their required fields with neutral defaults, and no existing default changed. Where a field had no default before (so a test read `undefined`), the factory uses the falsy value rather than the schema default, to keep behaviour: `courierDeltaMode`, `normalizeL2` and `markdownAsterisks` are `false` in the factories though the schema defaults them to `true`.
- `chat-utils.test.ts` iterated four Concierge states of which three are gone; it now uses the current three and keeps `'uncensored'` as a named legacy fourth case, which the transforms pass through.
- Fixtures moved onto current shapes where no assertion reads the field (physical descriptions, wardrobe items, atlas views, help contexts, conversation matches, fold results, recall inputs, memory makers, a disguise seat). `photos/chat-gallery.test.ts` uses `'UPLOADED'` for the retired `'UPLOAD'` source; the gallery treats every non-generated source alike. `operator-doc-view-targets.test.ts` calls `writeDocumentFile` with its real two arguments.
- Left as found: `logging/create-logger.test.ts` guards its child-logger check with `if (typeof logger.child === 'function')`, and the mocked logger has no `child`, so the check's body probably never runs; the call inside it now uses the real signature.

### Phase 7 (S14.P7), part 10, 2026-12-12

The rest (143 errors, 35 files: the top-level `__tests__/unit/*.test.ts` files, `hooks/`, `services/`, `plugins/`, `image-gen/`, `background-jobs/`, `api/`, `mount-index/` and `__tests__/eval/`) is clean. **The baseline is empty**: `scripts/typecheck-tests.baseline.json` is `{}`, every test file type-checks, and any new error fails the check. The whole unit suite (34,218 passed, 2 skipped) and the integration suites (567) were the same before and after. No application source and no shared fixture changed. The eval test (`memory-consent`) was type-checked only; it skips itself without `MEMORY_CONSENT_EVAL_MODEL`.

Departures:

- Fixtures moved onto the shared factories where they had drifted (`cascade-delete`, `context-management`, the cheap-LLM and attachment-support profile helpers) or gained their single missing field (danger-category labels, plugin-manifest `keywords`, `markdownAsterisks`, `formerNames`, `allowCheapFallback`, a stored blob's `linkId`).
- `context-management.test.ts` passed `maxMemories: 1` to `buildContext` in six tests about other things (inter-character memories, disguises, the established-fact reminder, digests, persona seating, trailing sections); the option no longer exists and was ignored, so it was removed. No test there claims to cap memories.
- Three values the types forbid, kept on purpose and typed once with a comment: a profile with no parameters blob (`llm-cheap-llm.test.ts`), an unrecognised image quality forwarded untouched (`openai-image-provider-params.test.ts`), and a free-text style outside the SDK's union (`openrouter-image-provider.test.ts`).
- Left as found: `web-search-tool.test.ts`'s "type guard behavior" test narrows through `validateWebSearchInput`'s return value and still skips its assertions if it returns `null`.

Outcome of Phase 7: 1,323 errors in 245 files on 2026-12-12 (about 1,394 when §5.2 was written) to none, in ten commits on `main`, each with the same tests passing. Findings filed: #662 (two restore suites run under a removed mode). The shared repository-mock kit (§3) remains a follow-up; the factories in `__tests__/unit/lib/fixtures/` now match the domain types, so it can start from them.
