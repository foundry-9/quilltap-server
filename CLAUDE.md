# CLAUDE.md

Guidance for Claude Code in this repository. This file is loaded on every turn, so it holds only what applies to every task. Everything else is in [docs/developer/rules/](docs/developer/rules/README.md), one file per area — **read the file for an area before changing code in it.**

## Project

Quilltap is a self-hosted AI workspace for writers, worldbuilders and roleplayers: characters with real personalities and memory, projects with persistent files, any LLM provider. One user per instance; there is no login.

- **What exists:** [README](README.md), [docs/FEATURES.md](docs/FEATURES.md). **Roadmap and specs:** `enhancement` issues and `docs/developer/features/` (finished work in `complete/`).
- **Stack:** our own Node server built and served by Vite (`vite.config.mts`) + the Angular app in `web/`, the default UI (`QUILLTAP_UI=react` serves the old one, React on Next.js 16, until the 5.0 cutover deletes it) + TypeScript, npm, Jest, TanStack Query; encrypted SQLite through `better-sqlite3`; local-filesystem storage; background jobs in a forked child process. Details: [platform.md](docs/developer/rules/platform.md).

## Rules for every task

### Spelling — non-negotiable

The project is **"Quilltap"** (quill + tap), **never** "Quilttap" (quilt + tap). An ESLint rule enforces this in JS/TS, and `npm run lint` also sweeps every other tracked file — docs included. Never write "quilttap" anywhere.

### Writing voice

- **User-facing** writing (UI, prompts, migration loading-screen labels) is in the style of *steampunk + Roaring 20s + Great Gatsby + Wodehouse + Lemony Snicket*.
- **Two exceptions, both plain modern American English with no house voice:** `docs/CHANGELOG.md` (terse and direct) and the help pages in `help/*.md` (clear, accurate user documentation written for someone new to AI chat — [rules](docs/developer/rules/help-docs.md)).

### The React freeze (5.0 port)

Until cutover, the React UI (`components/`, `hooks/`, `lib/hooks/` and `app/`) takes fixes only, never a new UI feature; a server feature ships its UI in Angular only. Every change there adds a row to the [React drift list](docs/developer/features/v5-0-runbook.md#9-the-react-drift-list) in the same commit, and `npm run lint` fails without it. [Details](docs/developer/rules/frontend.md#the-react-freeze-50-port).

### The human's instances stay out of the repo

What happens inside the human's own instances — Friday, Ignite, Lebanon and their backups — is their private life: characters' relationships, pregnancies, marriages, quarrels, anything a chat or memory there says. Never put those details into a tracked file or commit message: not `docs/CHANGELOG.md`, help pages, specs, code comments, test fixtures or issue bodies. Describe a bug by its mechanism and, if an example helps, make up a plausible scenario with invented names that are not taken from any instance (check the name isn't a character there). V4test is a scratch instance, and its contents may be quoted.

### Commits and branches

Check where you are first: `git branch --show-current` (empty means a detached HEAD) and whether this is a cloud session, a worktree (`git rev-parse --git-dir` differs from `--git-common-dir`) or the human's own checkout.

- **On `main` or `bugfix`** (the protected branches, in the human's local checkout): never commit without an explicit instruction — `/commit`, or "commit this" in their own words. A skill or checklist that says "do not commit" means this. When told to commit, commit on that branch itself; don't make a feature branch.
- **On any other branch** (a cloud session, a worktree, a feature branch): commit finished work to *that* branch without waiting to be asked, following [/commit](/.claude/commands/commit.md)'s checks.
- **A cloud session or worktree that finds itself on `main` or `bugfix`** (or detached): make a branch first (`git switch -c claude/<short-topic>`) and commit there. Never commit to, push, or merge into a protected branch from one.
- **Cloud sessions merge by pull request.** Push the branch and open a PR against the branch it was cut from (`main`, or `bugfix` for a fix to the released line) without being asked — unpushed work in a cloud session is lost. Never merge the PR yourself.
- **Version bumps happen only on `main` and `bugfix`.** On any other branch, skip `scripts/update_version.sh` — parallel branches would conflict on `package.json`, the README badge and the CLI version at every merge; the next commit on the protected branch bumps it.
- Never push `main`, `bugfix` or `release`, and never move or create a tag, unless the human says so in this session. Releases and tag clean-up (`/tag-for-release`, `/remove-old-dev-tags`) run only in the human's local checkout.

### Before committing

- Record changes in `docs/CHANGELOG.md` (reverse chronological, plain voice — see above).
- **All user-visible changes MUST be documented in `help/*.md`** ([voice, accuracy and format rules](docs/developer/rules/help-docs.md)).
- Keep the docs listed in [update-documentation](/.claude/commands/update-documentation.md) current; update that file if you add docs. A new rule or chokepoint goes in its area's file under `docs/developer/rules/`, not here.
- Linting, testing, type-checking, and version bumps are handled by the [/commit](/.claude/commands/commit.md) command.
- Check TypeScript with **`npx tsc`**, not `npm run build`, and `__tests__/` and `scripts/` with **`npm run typecheck:tests`** (its baseline is empty, so any test type error fails). Lint with **`npm run lint`**.

### Hard stops (ask first / never work around)

- **`packages/` changes** (to what a package publishes — a dev-dependency or lockfile update is not one): bump the version — `packages/plugin-sdk` by semver when what it publishes changes, a new major only with a new `CONTRACT_VERSION`; `packages/quilltap` (the CLI) synced by `update_version.sh`. Both publish at release (`release.yml`); **never `npm publish` by hand**. [Details](docs/developer/rules/workflow.md#packages-changes).
- **Plugin changes:** change the source, run `npm run build:plugins` and commit the rebuilt bundle with it. No version bump: the build stamps every bundled plugin with the host's version, and `npm run lint` fails on a stale bundle. [Details](docs/developer/rules/workflow.md#plugin-changes).
- **Release (`tag-for-release`):** only after the human confirms they've walked the [release checklist](./docs/developer/DEVELOPMENT.md#checklist-before-release) (`/release-checklist`). Don't initiate it yourself.
- **No stubs or `TODO` code** unless agreed in advance.
- **Database writes via the CLI** use `--write` (lock-gated). Never use `lock override`.

### Filing bugs

New defects are **GitHub issues** (`#N`), filed with the Bug issue form. Filing one is outward-facing — confirm with the human first. "Bug N" (1–269) is the retired in-repo catalogue; never mint a new "bug N" number. Fixing one: `Fixes #N` in the commit message. [Details](docs/developer/rules/workflow.md#filing-bugs).

Planned work is an `enhancement` issue filed with the Enhancement form, which follows the shape of a spec; a design too long for an issue stays a spec file under `docs/developer/features/`, and the issue links to it. [Details](docs/developer/rules/workflow.md#filing-enhancements).

"Since the last release" is answered by `scripts/last-release-tag.sh` — never a dev tag, and never a range from the bare `X.Y.Z` tag. [Details](docs/developer/rules/workflow.md#the-last-release).

### One door per decision

The code is built on chokepoints: for most decisions there is one function allowed to make it, and usually a grep-test that fails when a second appears. Before you write a delete, a fetch, a path join, a prompt section, a tool, a modal or a query, find its door — never bypass one, and never hand-roll a copy beside it.

| Before touching… | Read |
|---|---|
| Memory (`lib/memory/`) | [memory.md](docs/developer/rules/memory.md) |
| Chat creation, a turn, prompt context, streaming, fallback, Carina | [salon-turn.md](docs/developer/rules/salon-turn.md) |
| Tools, tool loops, Run Tool, research, consoles (Brahma, Calliope) | [tools-and-consoles.md](docs/developer/rules/tools-and-consoles.md) |
| Characters, vaults, character fields, system prompts | [characters.md](docs/developer/rules/characters.md) |
| Moderation, refusals, image calls, image bytes, dynamic backgrounds | [concierge-and-images.md](docs/developer/rules/concierge-and-images.md) |
| Documents, stores, what a character can reach | [document-stores.md](docs/developer/rules/document-stores.md) |
| Wardrobe, Inventory, Atlas, scenarios | [item-families.md](docs/developer/rules/item-families.md) |
| API routes, request origin, served bytes, paths, server-side fetches | [api-and-security.md](docs/developer/rules/api-and-security.md) · [API.md](docs/developer/API.md) |
| Schema, migrations, background jobs, realtime, search, search and replace, import / export | [data-and-jobs.md](docs/developer/rules/data-and-jobs.md) · [DDL.md](docs/developer/DDL.md) · [BACKGROUND_JOBS_CHILD.md](docs/developer/BACKGROUND_JOBS_CHILD.md) |
| Client data fetching, modals, settings cards, accessibility | [frontend.md](docs/developer/rules/frontend.md) |
| Themes, CSS classes, CSS variables, `app/styles/` | [themes.md](docs/developer/rules/themes.md) |
| Dependencies, native modules, builds, Next.js conventions, server layers (the layer map and ratchet), the runtime role (am I the job child), process-wide state (`processSingleton`), start-up phases (`lib/startup/phases/`) | [platform.md](docs/developer/rules/platform.md) |
| Help pages (`help/*.md`) | [help-docs.md](docs/developer/rules/help-docs.md) |
| Tests | [TESTING_GUIDE.md](docs/developer/TESTING_GUIDE.md) |

### Conventions

- **Logging:** every new or touched backend path fires debug logs, with appropriate levels elsewhere, via the built-in logging system.
- **API:** new routes only under `/api/v1/` (a `route.ts` under `server/routes/v1/`; then `npm run generate:route-table`), with `?action=` dispatch through the middleware — never read `?action=` by hand.
- **Data/schema changes:** check exports, the export schema, backups and `migrations/`, and keep [DDL.md](docs/developer/DDL.md) current.
- **Job handlers run in a forked child; the parent is the only DB writer.** In a handler, writes are buffered — never assume read-your-writes.
- **UI:** style with `qt-*` classes rather than new Tailwind classes; a modal is `BaseModal`; keep `<img>` (don't swap in Next.js `<Image>`); server state goes through TanStack Query and the `queryKeys` factory.
- **Next.js 16 renders the React pages only** (`QUILLTAP_UI=react`): App Router only; every request goes through `server/main.ts` → `handleRequest` (`server/app.ts`), which holds the origin gate, routes `/api/**` to `server/routes/` and sets the security headers, so there is no `middleware.ts` or `proxy.ts`; `cookies()`, `headers()`, `params` and `searchParams` are async.
- **Principles:** encapsulation, single source of truth (prefer inheritance over duplication), SRP, DRY, KISS, YAGNI.

### Working environment

- Dev runs via `npm run dev` (nearly always running, holds the instance lock) at `http://localhost:3000/`; it starts the Angular dev server itself (`[ng]` lines, 1,200 above its own port, not an address to open), and a save under `web/src` reaches the page; a saved change to a route or `lib/` is served by the next request, and a change to `server/main.ts`, `server/dev.mts`, `vite.config.mts` or `server/externals.json` restarts it. Track it by tailing `logs/combined.log` (UTC timestamps).
- macOS dev: account for BSD tool variants; GNU coreutils and `gnu-sed` are installed under `g`-prefixed names (`gsed`, etc.).
- Plan large changes with your most capable model and delegate well-specified subtasks to cheaper agents. Don't use `git stash` or worktrees with agents.

## House names

Features go by name in conversation, code and docs. Routes, settings links, code locations and the staff senders are in the [glossary](docs/developer/GLOSSARY.md).

| Name | What it is |
|---|---|
| **The Salon** | the chat interface (`/salon`) |
| **Aurora** | characters (`/aurora`) and roleplay templates |
| **Prospero** | agentic / tool-use systems; projects (`/prospero`) |
| **The Scriptorium** | document stores (`/scriptorium`; API `/api/v1/mount-points`) |
| **The Foundry** | the Settings page (`/settings`), plugins, packages |
| **Calliope** | themes, the Atelier theme editor (`/calliope`) and its assistant |
| **The Commonplace Book** | character memory |
| **The Lantern** | story backgrounds and the image subsystem |
| **The Concierge** | refusal failover; per-chat Moderated / Unmoderated / Locked |
| **Pascal the Croupier** | dice, custom tools (Pascal's Workbench), the Inventory |
| **Saquel Ytzama** | encryption, secrets, API keys |
| **The Librarian** | author of Document Mode events and `doc_*` calls |
| **The Host** | author of Salon participation events; the Scenario Builder |
| **Carina** | inline LLM queries (`@Name:` / `@Name?` / `ask_carina`) |
| **Ariel** | terminals in a chat |
| **Suparṇā** | the Post Office: inter-character mail |
| **Brahma** | the Console: a character-less, memory-free model chat |
| **The Atlas** | named things that are not characters |
| **The Almanack** | the system report |

## Instances and the CLI

An **instance** is a self-contained base directory you point Quilltap at, holding `data/`, `files/`, and `logs/` subdirectories. OS defaults: macOS `~/Library/Application Support/Quilltap/`, Linux `~/.quilltap/`, Windows `%APPDATA%\Quilltap\`, Docker `/app/quilltap/`. Override with `QUILLTAP_DATA_DIR`, `--data-dir`/`-d`, `--instance <name>`, or a Docker volume mount.

> When I say I'm "in the `~/iCloud/Quilltap/Friday` instance," the troubleshooting paths are `~/iCloud/Quilltap/Friday/{data,files,logs}/`. Logs there include `combined.log` / `error.log` (auto-rolled every 2–3 MB) plus `quilltap-{stdout,stderr}.log`, `startup.log`, and sometimes `stdout.log`.

**Databases are encrypted (ChaCha20 via SQLite3 Multiple Ciphers — not SQLCipher, despite the identifiers) — the `sqlite3` binary can't open them. Use `npx quilltap`.** Prefer high-level subcommands over raw SQL; they auto-pick the database, resolve names to UUIDs, and are read-only unless you pass `--write`. **Full command reference: [packages/quilltap/README.md](packages/quilltap/README.md)** (developer-only notes in [CLI.md](docs/developer/CLI.md)). Database schema: [DDL.md](docs/developer/DDL.md).
