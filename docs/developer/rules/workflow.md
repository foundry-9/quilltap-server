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

**`plugin-utils` keeps third-party SDKs behind one entry point.** Every plugin bundles its own copy of `@quilltap/plugin-utils`, and a bundler keeps any import whose package is not marked side-effect free — so an SDK import reachable from the package root lands, whole, in every plugin that imports anything from the root. `packages/plugin-utils/src/openai-compatible.ts` is the only file in the package that may import a third-party package, it is published as its own entry (`@quilltap/plugin-utils/openai-compatible`), and no other file in the package may import or re-export it. Every other entry imports only `@quilltap/plugin-types` and Node built-ins. A new SDK-backed helper gets its own entry in `tsup.config.ts` and the `exports` map, never a line in `src/index.ts` or `src/providers/index.ts`. Enforced by `__tests__/unit/plugins/plugin-utils-sdk-free-entries.test.ts`.

## Plugin changes

**Plugin changes:** bump the patch version in `package.json` (and `manifest.json` if needed), then re-run `npm run build:plugins` before staging. That build now typechecks each plugin first (`tsc -p tsconfig.json`, extending [`plugins/tsconfig.base.json`](../../../plugins/tsconfig.base.json)) and fails on any error — the root `npx tsc` excludes `plugins/`, so this is the only thing checking plugin types. A new plugin needs its own `tsconfig.json` extending that base plus a `typecheck` script.

## Help files

**All user-visible changes MUST be documented in `help/*.md`.** Help pages are written in plain modern English, not the house voice, and each needs a `url` frontmatter field and an "In-Chat Navigation" section whose `help_navigate(url: "...")` call matches it. The full rules for voice, accuracy and format are in [help-docs.md](help-docs.md).

## The commit command and the pre-commit hook

Linting, testing, type-checking, and version bumps are handled by the [/commit](../../../.claude/commands/commit.md) command. The `.githooks/pre-commit` hook kills the dev server, cleans `.next`, stops watchman, and stages dependency artifacts.

## Planning large changes

**Planning large changes:** plan with your most capable model and aggressively delegate well-specified subtasks to cheaper agent models (e.g. plan in Opus, delegate to Haiku). Don't use `git stash` or worktrees with agents — it tends to make a mess.
