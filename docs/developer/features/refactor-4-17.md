# Refactor 4.17 — Specs from the deep-refactor audit

**Status:** Complete 2026-12-13: all fourteen specs have landed (ledger: [the runbook](refactor-4-17-runbook.md)). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). This page is the inventory, the decisions, the order, the bug list, and what was examined and left alone. It follows the shape of the 4.13 set (`git show 4.15.0:docs/developer/features/complete/refactor-4-13.md`).

The brief had six parts: find what can move into shared libraries; say whether `@quilltap/plugin-types` and `@quilltap/plugin-utils` are the right way to enable plugins; review the CLI as a tool for LLM agents and for casual use by people; file every bug found; say whether the app looks and acts the way people expect; and point out kinds of data that are nearly the same thing. The owner's questions were to be asked before the specs were written, so that nobody implementing one has to stop and ask.

## How it was done

1. **Eleven audit passes** on 2026-12-07, each over one area: the plugin SDK, the bundled plugins, the CLI's surface, the code the CLI shares with the server, profiles and providers, the data model, small utilities, interface conventions, the API, structure and layering, and tooling. Some passes ran the app or the CLI on a scratch instance; the rest read code.
2. **A second reader for every bug candidate**, told to refute it. Seven candidates were judged not to be bugs and three could not be proven; see [Not filed](#not-filed).
3. **Sixteen decisions from the owner**, asked on 2026-12-07 and listed [below](#decisions). Every other choice is recorded in the spec that makes it, under "Settled in this spec", with the phase it has to be overruled before.
4. **Sixty-one issues filed**, #470 to #530: 1 High, 25 Medium, 35 Low. Three carry the `needs-repro` label.

## What the review found

**Shared libraries.** The duplication is not spread evenly. It sits in six places: the CLI's hand copies of server rules (spec 3); the 17 bundled plugins' copies of each other (spec 2); three profile stacks (spec 5); the action lists of 171 route files (spec 9); about a dozen small helpers written again in each module that needs one (spec 11); and two stores for instance settings (spec 6). No new package is proposed for any of them. The CLI gets the server's own source as a generated bundle; the plugins get a kit in the SDK they already use; the rest are modules with a test that fails when a second copy appears.

**Are `plugin-types` and `plugin-utils` the best way to enable plugins?** Two packages were never the problem. The contract had several sources that nothing compared: a Zod schema in the host, a hand-written manifest type in the SDK that disagrees with it in eight places, hand copies of two plugin interfaces inside the host, no contract version, and about 1,300 lines of SDK surface the host never loads. And the bundled plugins were built like third-party ones, against the *published* packages, so every SDK change needed a hand publish before first-party code could use it. The owner chose one `@quilltap/plugin-sdk` with a clean break, bundled plugins built in-tree, and the SDK runtime lent by the host (specs 1 and 2).

**The CLI.** It is broad and its reads are good, but every subcommand parses its own flags, shapes its own JSON and finds the server its own way. The results an agent or a script meets are a `-i` that means two things (#488), a `--help` that runs the verb (#489), a hard-coded port 3000 (#490), text before the JSON (#493), and no way to list what the tool can do. Spec 4 gives it one parser, one output envelope with an exit-code table, one server client, and one command catalogue that generates the help, the completions, `quilltap commands --json` and, last, an MCP mode. Spec 3 removes the copied logic underneath and, by the owner's decision, the offline store writes that had drifted into data loss (#502).

**Does it look and act the way people expect?** Mostly, and the gaps are specific: every chat tab is called "Conversation" (#470); the address bar never changes; search buries a title match under memories (#472); a chat cannot be used on a phone (#473); a stray click outside a dialog discards what was typed (#516); delete buttons say "Confirm"; the label you click is not the title you land on; errors vanish after three seconds. Specs 12 and 13.

**Kinds of data that are nearly the same thing.**

| Two things that are nearly one | Verdict | Spec |
|---|---|---|
| The `chat_settings` row and the `instance_settings` keys: instance-wide settings in two stores, only one of which exports | Merge into one store | 6 |
| A `files` row and a document-store link: two records and three kinds of id for one stored file | Merge: the link is the identity | 7 |
| Files, My Photos, a character's album, a project's Files card, the Scriptorium and avatar rolls: six doors onto the same storage | One Library browser with saved views | 7 |
| Connection, image and embedding profiles | Keep three tables, one code path (owner's decision) | 5 |
| Seventeen hand-written rules for how a chat inherits a setting | One table and one rule | 6 |
| `ChatMetadataSchema` and `ChatMetadataBaseSchema`: 113 fields declared twice | Derive one from the other | 8 |
| A context summary stored four ways, one of them never read | Drop the unread copy | 8 |
| Prompts, scenarios and subprompts: two identity rules | One rule (a frontmatter `id`) | 8 |
| The legacy `folders` table and store folders | Drop the table | 7 |
| `plugin-types`, `plugin-utils` and the host's copies of the plugin interfaces | One SDK, one contract | 1 |
| The host's manifest schema and the SDK's hand-written manifest type | One (the schema) | 1 |
| The CLI's copies of the lock, key-file, address, connection and file rules | One generated core | 3 |
| Quilltap General, Quilltap Uploads, Lantern Backgrounds | Stay three stores; "general" means one of them | 7 |
| Projects and groups | Stay two: different meanings, and they already share their bases | none |
| A project's roster (a file) and a group's members (a table) | Stay as they are: project counts are small | 8 |
| The avatar, outfit and disguise timelines | Stay three: different cursor rules | none |
| Characters, personas, NPCs, assistants | Already one table with flags | none |

## How to run a spec

To run the whole set in order, use `/refactor-4-17`, which follows [the runbook](refactor-4-17-runbook.md): one queue of all 134 phases, with a checkpoint for the owner before each stage. Each spec is also written to be handed to a model as-is, with CLAUDE.md. Five things hold for all of them:

1. **Line numbers are from the audit and will drift.** Find each site by name.
2. **Each spec separates what was verified from what was only traced.** A traced item gets a failing test before it gets a fix; if the test passes on `HEAD`, strike the item and say so in the spec.
3. **No spec has an open question.** §8 lists the owner's decisions that bind it and the choices the spec made itself, each with the phase it must be overruled before. Read §8 before starting; start only if nothing in it needs overruling.
4. **Each phase is one reviewable change that leaves the tree green and releasable.** A phase says when a CLAUDE.md hard stop applies: a migration, a plugin rebuild, or a step only the human can take.
5. **A newly confirmed bug is filed** (`gh issue create --label bug`, with the human's go-ahead) before it is fixed. Record what landed, and where it departed from the plan, in the spec's §9.

## The specs

| # | Spec | What it removes or settles | Size | Risk | Fixes |
|---|---|---|---|---|---|
| 1 | [One plugin SDK, one contract, one loader](refactor-4-17-plugin-contract.md) | `plugin-types` and `plugin-utils` give way to one `@quilltap/plugin-sdk` whose contract entry is the only thing the host imports. The manifest type comes from the host's schema, and an integer contract version is stamped at build. The host's hand copies of the plugin interfaces, five load blocks and two resolvers go. One loader drives startup, install, upgrade and the on/off switch; install and upgrade never remove a working copy; startup only notifies. Adds `quilltap plugins create / validate / link`. | Large | Medium: the provider reshape touches what the turn path reads; Phase 8 breaks third-party plugins on purpose | #476–#482 |
| 2 | [First-party plugins built in-tree; the provider kit](refactor-4-17-first-party-plugins.md) | The 17 bundled plugins come down to one build script, one lockfile and one gate that checks committed bundles against a rebuild. They move in five batches onto the runtime the host lends. One kit (`defineProvider`, one OpenAI client and stream loop, one embedding client, one search skeleton, a call-budget table) replaces about 1,000 lines of per-provider copies, and the plugins' own URL fetchers give way to one host service. `@openrouter/sdk` is removed. | Large | Medium; High in Phase 9, where the Salon depends on the exact chunk sequence | #483–#487, #528 |
| 3 | [One instance core for the server and the CLI](refactor-4-17-instance-core.md) | The CLI stops re-implementing the server's instance rules. It takes them from one generated bundle of the server's own source, decides "which instance" in one resolver, and stops writing to document stores while the server is down. The lock and key-file rules become one source each. The CLI's server cache becomes one directory per version, in a root the desktop shell does not use. | Large | Medium: the lock-core move and the cache's rename protocol | #502–#510, #530 |
| 4 | [The CLI as a tool for agents and people](refactor-4-17-cli-surface.md) | Twelve flag parsers, about 50 hand-built JSON outputs, 225 `process.exit` calls and 15 hand-built server calls give way to one parser, one output envelope with exit codes 0–8, one server client that checks it reached the right instance, and one command catalogue that generates help, completions, `quilltap commands --json` and `quilltap mcp`. Adds `start`, `status`, `doctor`, `chats ls/show/grep/export`, `characters show`, `settings get`, `jobs` and `profiles ls`. | Large | Medium–High: every exit code and JSON shape changes in one release | #488–#501 |
| 5 | [Profiles: three tables, one code path](refactor-4-17-profile-kernel.md) | The three profile tables stay. Under them go one repository base, one route factory, one editor shell, one name rule, one "make default", one import and restore helper and one key-association loop. Provider facts come from one plugin catalogue and one model-and-probe door, which removes the editor fallbacks, the provider-name branches and the badge tables. A refused native tool call is retried with text tools. | Large | Medium: the turn path, a renaming migration, and the frame of a 1,285-line modal | #511–#513 |
| 6 | [One instance-settings store; one inheritance rule](refactor-4-17-settings-and-inheritance.md) | The `chat_settings` row (37 settings, 89 call sites) becomes 25 `instance_settings` keys behind one reader and one writer, and the Instance Settings export carries every setting. All 17 inherited chat settings sit in one table with one rule: chat, project, character, instance, read live. The characters' Log gets its own retention, unlimited by default. | Large | Medium: the fold migration's choice of row, old backups, and reproducing every ladder | #514 |
| 7 | [One identity for a stored file; one Library browser](refactor-4-17-file-identity-and-library.md) | A stored file has a `files` row as well as its store link and can be named by three ids. Step A rewrites every reference to a link id. Step B moves the remaining metadata beside the link and drops `files` and `folders`. Six doors and two pickers become saved views of one Library browser. Spans releases. | Large | High: the reference migration, and the changes to export, restore and archive bundles | #520 |
| 8 | [Data-model leftovers](refactor-4-17-data-model-leftovers.md) | Removes the second copy of the chat schema, the unread `context-summary` rows, four never-read fields and a deprecated loader. Gives a subprompt a stable id. Takes `userId` out of the one-user data model in four phases. | Large | Medium in the re-home migration and the `userId` sweep; Low elsewhere | none |
| 9 | [The API's contract as data](refactor-4-17-api-contract.md) | The action list of every route becomes one registry. The dispatchers, the type-checker, a completeness test, a generated region of `API.md` and `GET /api/v1/system/api-schema` all read it, and an undeclared `?action=` answers 400 on every verb. Adds a status endpoint the CLI uses to check which instance answered, one error-body rule, and shared response types. | Large | Medium: if the registry misses an action, a real call gets a 400; typed dispatch makes that a compile error | #521–#524 |
| 10 | [Server layering and process state](refactor-4-17-layering.md) | Names six layers (core, data, domain, orchestration, api, ui), held by an architecture test and generated lint rules against a baseline that can only shrink: 257 layer edges, 37 imports of `app/` and 7 cycles today. Breaks the 37-file repository and vault cycle, detaches the UI from the server, and gives `TabView` its views. Process-wide state goes through `processSingleton`, the job-child check through one module, and start-up becomes a 39-row phase table whose order is proven by a trace. | Large | Medium; High in the last phase, the repository cycle | #474, #475 |
| 11 | [Shared utilities](refactor-4-17-shared-utilities.md) | Title sort, keyed lock, single-flight, small cache, error-to-message, truncation, atomic write, JSON parsing, slugs and name folds get one home and one signature each, moved in bounded batches, with a gate behind each whose baseline may only shrink. | Large | Low; Medium in cache eviction, the JSON repair order and prompt truncation | #515 |
| 12 | [Workspace navigation](refactor-4-17-workspace-navigation.md) | Tabs and the browser get one title door. The address bar shows a link to the tab in front (`/workspace?open=…`), written without navigating. Search groups results by type, title matches first, and works from the keyboard. A narrow layout below 640px covers the shell, the Salon, Home and the chat list. Shortcuts go through one door with a registry that generates the shortcut list. | Large | Medium: the address writer against the router, and the narrow layout against the virtualised list | #470–#473, #517–#519 |
| 13 | [Dialogs, feedback and wording](refactor-4-17-dialogs-feedback-wording.md) | One door for destructive confirmation (a red plain verb, Cancel focused) for about 60 flows. A `BaseModal` `dirty` prop that guards typed work. Toasts with a close button, durations and actions, and an inline error on a failed turn. One label table ("Settings · The Foundry"), one term per concept, the New Chat fold, clickable activity chips, help links, and the recovery-key screen. | Large | Medium: the breadth of the confirmation move and the `dirty` wiring in each dialog | #516 |
| 14 | [Gates and tooling](refactor-4-17-gates-and-tooling.md) | The integration suites and both type-checks go into `/commit`, CI and the release checklist; pull requests get the unit and integration runs without coverage. A second TypeScript project checks `__tests__/` and `scripts/` against a baseline, kept per file and error code, that may only shrink. One script stamps every version field, and the release workflow checks all three. Grep-tests share one file walker. Dead scripts, dead dependencies and the bug form's "v5" fields go. | Medium; Large counting the baseline burn-down | Low–Medium: moving 42 grep-tests onto one walker, where a fence could quietly scan less | #525–#527, #529 |

A fifteenth document covers security hardening. It is deliberately **not in a tracked file**: this repository is public and its findings are unfixed. It is at `.claude/plans/refactor-4-17-security-hardening.md` (gitignored). None of its findings was filed as an issue, and none is described in the specs above; where a refactor here happens to close one, the private plan says which. Keep its details out of commits, the CHANGELOG and issue text.

## Decisions

Asked of the owner on 2026-12-07. They bind every spec.

| # | Question | Decision | Specs |
|---|---|---|---|
| 1 | How are the 17 bundled plugins built? | In-tree, against the SDK source, with the SDK runtime lent by the host. The SDK publishes at release, like the CLI. | 1, 2 |
| 2 | What do plugin authors install? | One `@quilltap/plugin-sdk`. A clean break: the two old names are deprecated at once, and every third-party plugin must be rebuilt. | 1 |
| 3 | Plugin updates | Startup only checks and notifies; the user upgrades with a click. | 1 |
| 4 | Tests on pull requests | The unit and integration suites without coverage; the coverage run stays on `main` and `bugfix`. | 14 |
| 5 | The CLI's offline store writes | Removed. Store writes need the running server; reads stay offline. | 3 |
| 6 | Chats in the CLI | Read verbs now (`chats ls/show/grep/export`); sending a message is a later spec. | 4 |
| 7 | MCP | CLI first; `quilltap mcp` is the last phase, read-only unless started with `--allow-writes`. | 4 |
| 8 | `--json` shapes and exit codes | Change now, in one release, noted in the CHANGELOG. No legacy mode. | 4 |
| 9 | Profiles | Three tables, one code path. No table merge. | 5 |
| 10 | Stored files | One identity (the store link), in two steps, and one Library browser. | 7 |
| 11 | Inherited chat settings | Chat, then project, then character, then instance, read live. Values edited on the chat itself are still copied at creation. | 6 |
| 12 | The characters' Log | Its own retention setting, unlimited by default. | 6 |
| 13 | The address bar | Follows the active tab, without navigating. Back and Forward unchanged. Amends ADR-0001. | 12 |
| 14 | Narrow screens | Build a narrow layout: the Salon, Home and the chat list first. | 12 |
| 15 | Labels | Plain first, house name after. Destructive buttons carry a plain red verb; body text keeps the house voice. | 13 |
| 16 | Deletes | Stay permanent. No undo and no Trash; only the confirmations improve. | 13 |

**Choices the specs made that the owner is most likely to want a say in.** Each is recorded in its spec's §8 with its reason and the phase it must be overruled before.

- Spec 1: `TextProviderPlugin` is reshaped into `text` / `image` / `embedding` parts in the same break. React is no longer lent to plugins. `PLUGIN_AUTO_UPDATE` goes with no replacement. Development plugins load only from `<data>/plugins/dev/`.
- Spec 2: bundled plugins lose their own `package.json` and version; they take the host's version, and the per-plugin bump rule in CLAUDE.md is retired. Vendor SDKs become root `devDependencies`.
- Spec 3: the CLI's server cache moves to its own root (`…/Quilltap/cli-standalone/`) and keeps three versions. A registered default instance that cannot be used now prints a warning.
- Spec 4: `stores delete`, `stores rmdir` and `--force` overwrites need `--write`. Off a terminal, a guarded command without `--write` or `--dry-run` exits 2. `--read-only` also refuses exports and `db backup`. No port is ever guessed.
- Spec 5: a migration repairs existing double defaults. `api_keys` stay on the connection-profile repository.
- Spec 6: avatar generation stays copied at creation, because reading it live could start paid generation in existing chats. The story-background image profile is the one setting whose outcome changes: the project now wins over the Story Backgrounds card.
- Spec 7: the table that maps old file ids to link ids is permanent. The avatar picker lists the character's album and Avatar Rolls, not every image in the instance.
- Spec 8: rows that carry a retired user id are re-homed, not deleted. `allowAnyCharacter` defaults to open.
- Spec 9: the old per-endpoint listings in `API.md` are deleted once the generated region lands.
- Spec 11: `compareTitles` covers character names too ("The Doctor" files under D).
- Spec 12: the address is a query on `/workspace`, not a per-surface path. Terminal Mode and tab stepping get new chords; the old ones stay for the desktop app.
- Spec 13: the character delete dialog starts with its cascades unticked. Rail labels that are house names become plain (Console, Atlas, Custom Tools, Theme Editor). The user's own character is "a character you play".

## Suggested order

[The runbook](refactor-4-17-runbook.md) has the order in full: all 134 phases as one queue, each row with what it needs, what it closes and where it stops for the owner. It is also the ledger of what has landed, and `/refactor-4-17` runs it. In short:

| Stage | What | Rows |
|---|---|---|
| 1 | **Urgent fixes.** #477 (High), and the three fixes for lost work or lost files: spec 1 Phase 1, spec 3 Phase 1, spec 13 Phase 1, spec 10 Phase 1. | 4 |
| 2 | **Gates**, before anything large: spec 14 Phases 1–5 (integration suites and pull-request tests, one version stamp, the shared file walker, type-checked tests, generated-file checks), then spec 10 Phase 2, the layer ratchet. | 6 |
| 3 | **Fixes in place.** Every other filed bug whose fix needs nothing built first, Medium before Low: spec 4 Phase 1, spec 2 Phases 1–2, spec 1 Phases 2–3, spec 12 Phases 1 and 3, spec 3 Phases 2–3, spec 5 Phases 1–3, spec 9 Phases 1–2, and the first phases of specs 11, 7 and 6. 46 of the 61 issues are closed when this stage ends. | 17 |
| 4 | **Shared helpers.** Spec 14 Phase 6 (dead weight), then spec 11 Phases 2–11, so later work is written on the helpers. | 11 |
| 5 | **Plugins.** Spec 1 Phases 4–6 (one loader, the SDK in the tree, reserved names) and spec 2 Phases 3–11 (the in-tree build and the five batches), with spec 5 Phase 4 ahead of spec 1 Phase 5. | 13 |
| 6 | **The API registry and the instance core.** Spec 9 Phases 3–6, then spec 3 Phases 4–9. Spec 3 finishes before spec 4 resumes, because both edit `packages/quilltap`. | 10 |
| 7 | **The two breaks.** Spec 4 Phases 2–4 (the CLI's parser, output and guards), then spec 1 Phases 7–9 (the kit, the publish, the clean-up), then spec 4 Phases 5–8 and spec 1 Phase 10. | 11 |
| 8 | **Data.** Spec 8 Phases 1–6, spec 6 Phases 2–6 (the fold, the export, the ladder), spec 8 Phases 7–10 (`userId`). | 15 |
| 9 | **Stored files, step A.** Spec 7 Phases 2–6. | 5 |
| 10 | **The interface.** Spec 13 Phases 2–10 and spec 12 Phases 2 and 4–6. All 61 issues are closed when this stage ends. | 13 |
| 11 | **The profile kernel.** Spec 5 Phases 5–13. | 9 |
| 12 | **Structure.** Spec 9 Phases 7–8, then spec 10 Phases 3–12, the repository cycle last. | 12 |
| 13 | **Last sweeps.** Spec 11 Phase 12 (the error-message codemod) and spec 14 Phase 7 (the burn-down). | 2 |
| 14 | **Later releases.** Spec 6 Phase 7 and spec 7 Phases 7–11, each waiting for a release. | 6 |

Stages 1 to 3 come first, in that order. After them the owner can take the stages in another order; the runbook's Needs column says what a move would break. The release rules (the two breaks shipping together, and the three migrations that wait for a release) and the steps only the owner can take are in the runbook's §6 and §7.

**Outside this repository.** The desktop shell needs two changes of its own, both described in spec 3: a cache root that follows the standalone cache contract, and document-store binds in its Docker mode. Third-party plugins must be rebuilt against the new SDK when spec 1 Phase 8 ships.

## Bugs filed

All were checked by a second reader against the code. An issue says so if it was reproduced on a scratch instance; three were traced and could not be run (`needs-repro`).

| # | Severity | Bug | Spec |
|---|---|---|---|
| #477 | High | A failed plugin upgrade, including the automatic one at startup, leaves the plugin uninstalled | 1 |
| #470 | Medium | Every chat tab in the workspace is titled "Conversation", and every character tab "Character" | 12 |
| #472 | Medium | Global search shows only memories for a common word; the chat whose title matches is pages down | 12 |
| #473 | Medium | A chat cannot be used at phone width: the composer's text box is 51 pixels wide and message text 68 | 12 |
| #474 | Medium | Disabling, moving or deleting a folder-backed document store leaves its file watcher running | 10 |
| #475 | Medium | Log rotation runs several times at once and throws away the newest log history | 10 |
| #476 | Medium | Turning a plugin off or on in Settings > Plugins changes nothing until Quilltap restarts | 1 |
| #482 | Medium | A plugin built as the developer guides say cannot find `@quilltap/plugin-utils` or `zod` once installed from npm | 1 |
| #484 | Medium | Image, embedding, search and key-check calls to a provider have no time limit | 2 |
| #485 | Medium | Checking a Google API key runs a paid generation on a hard-coded model, and reports any failure as a bad key | 2 |
| #488 | Medium | `quilltap memories ... -i <instance>` drops the instance name and reads the default instance | 4 |
| #489 | Medium | `quilltap db <verb> --help` runs the verb instead of printing help, including `db optimize` and `db backup` | 4 |
| #490 | Medium | `docs`, `sync` and `db characters` call the server on port 3000 instead of the port in the named instance's lock | 4 |
| #491 | Medium | `db` verbs swallow the word after a boolean flag and ignore unknown flags, with exit 0 | 4 |
| #493 | Medium | `db integrity`, `db optimize` and `db backup` print text before the JSON when `--json` is given | 4 |
| #498 | Medium | First-run download of the application files has no timeout, so a stalled connection hangs `npx quilltap` forever | 4 |
| #502 | Medium | `quilltap docs copy` with the server down hard-links the file, and `--force` onto the same file deletes it | 3 |
| #507 | Medium | The npx CLI and the desktop app share one single-version server cache and delete each other's copy | 3 |
| #513 | Medium | On Auto tool format, a model without native tool calling loses all its tools every turn | 5 |
| #514 | Medium | The "Instance Settings" export, documented as the way to move your setup, leaves out most settings | 6 |
| #516 | Medium | Clicking outside a form dialog, or pressing Escape, closes it and throws away what was typed | 13 |
| #522 | Medium | docs/developer/API.md documents a rate limiter, a chats tag filter and a files write action that do not exist | 9 |
| #523 | Medium | A character's Conversations tab loads every message of every chat of that character on each page request | 9 |
| #525 | Medium | `npx tsc` does not type-check the `__tests__/` tree or `scripts/`, though the docs say it does | 14 |
| #526 | Medium | The real-SQLite integration suites, including the migration tests, run in neither CI nor `/commit` | 14 |
| #529 | Medium | `/commit` tells cloud sessions that CI runs the full suite on the pull request; CI runs it only after the merge | 14 |
| #471 | Low | The browser's tab title shows a chat's name while a different workspace tab is in front | 12 |
| #478 | Low | A plugin placed where the developer guides say to test it locally is never loaded | 1 |
| #479 | Low | A moderation plugin written to the SDK's recommended `ScoringProviderPlugin` shape is never loaded | 1 |
| #480 | Low | A plugin manifest that type-checks against `@quilltap/plugin-types` is rejected at install | 1 |
| #481 | Low | Provider badges in Quick Setup and the setup wizard have no colour for most providers | 1 |
| #483 | Low | The profile editor never warns about the `[Name]` prefill on a Z.AI thinking profile | 2 |
| #486 | Low | Serper search results with a relative date reach the model as "(Published: Invalid Date)" | 2 |
| #487 | Low | OpenAI single-text embedding requests leave out the Quilltap User-Agent that every other request sends | 2 |
| #492 | Low | `quilltap db --count messages` and `db --count memories` fail with "Unknown db subcommand: --count" | 4 |
| #494 | Low | `-p` / `--port` is rejected by `docs` and by `db` when placed before the subcommand | 4 |
| #495 | Low | CLI output carries ANSI colour codes when piped or redirected, and `NO_COLOR` is ignored | 4 |
| #496 | Low | `quilltap logs --grep` filters only the last 100 lines, so older matches are reported as "No matching log entries" | 4 |
| #497 | Low | `quilltap memories --since` and `--until` accept any string and silently match nothing | 4 |
| #499 | Low | Several CLI messages tell users to run `npm run dev` or open a repository-only doc path | 4 |
| #500 | Low | `quilltap docs scan <mount>` accepts only a store UUID although its help and the README say a name works | 4 |
| #501 | Low | Several statements in the CLI help and README are false or inconsistent | 4 |
| #503 | Low | `quilltap db --llm-logs` queries that use REGEXP fail with "no such function: REGEXP" | 3 |
| #504 | Low | The CLI prints a `qtap://` address that points somewhere else for a document store named "Project" or "General" | 3 |
| #505 | Low | `quilltap themes` ignores the registered default instance that every other subcommand honours | 3 |
| #506 | Low | `QUILLTAP_DATA_DIR=~/...` works for the server but the CLI looks for a folder literally named `~` | 3 |
| #508 | Low | Changing the database passphrase drops `minServerVersion` from `quilltap.dbkey` | 3 |
| #509 | Low | `quilltap maintenance status` counts stale chats against a fixed 30 days, ignoring the instance's retention setting | 3 |
| #510 | Low | `quilltap docs` cannot find a document store by a non-ASCII name typed in another case, though the app can | 3 |
| #511 | Low | A third-party embedding provider is listed in the profile editor, but its profiles cannot be saved | 5 |
| #512 | Low | Importing profiles, or restoring a backup as new data, can leave two default connection, image or embedding profiles | 5 |
| #515 | Low | Wardrobe outfit pull-down, garment picker, subprompt list and custom-tools list still file "The ..." titles under T | 11 |
| #517 | Low | Search help says the arrow keys move through results and Enter opens one, but neither works | 12 |
| #518 | Low | The documented shortcuts Cmd/Ctrl+Shift+T and Cmd+Option+Left/Right are the browser's own tab shortcuts (traced, not reproduced) | 12 |
| #519 | Low | On a Mac the tab strip's Delete key does not close a tab, and Option-key workspace shortcuts likely never match (traced, not reproduced) | 12 |
| #520 | Low | help/navigation.md says the Files page shows every file Quilltap keeps, but it shows only files outside any project | 7 |
| #521 | Low | An unknown ?action= on a POST or PUT route with no actions runs the default handler instead of answering 400 | 9 |
| #524 | Low | Deleting a chat attachment can answer 401 Unauthorized and leave the file in place (traced, not reproduced) | 9 |
| #527 | Low | A release leaves the bundled CLI on the last dev version: `quilltap --version` in the 4.16.0 image says 4.16.0-dev.66 | 14 |
| #528 | Low | Release plugin bundles are rebuilt from an unlocked install and never compared with the committed ones | 2 |
| #530 | Low | With the server down, `quilltap docs write` writes into a store the app would refuse, and overwrites files in place | 3 |

### Not filed

- **Judged not to be bugs by the second reader.** A mistyped `db` verb being run as SQL (the positional argument is SQL by design). A keyless image provider never drawing (the help says local image engines are not supported; spec 5 adds it as a feature). Image and embedding profile names being case-sensitive (a rule difference; spec 5 makes one rule). A character's default roleplay template never being used (dead data since 2.6.0; spec 8 drops the field). A renamed subprompt file dropping out of chats (the help documents the file name as the identity; spec 8 changes the identity). A folder-path check that rejects any name containing two dots (unreachable from the UI; spec 11). A busy-wait sleep on rare startup paths (spec 11).
- **Could not be proven; carried in a spec as a traced item**, each with the failing test that would prove it: module-level lock maps duplicated across server bundles (spec 10), truncation that can split a surrogate pair (spec 11), and a form that would show "Validation error" instead of the server's sentence (spec 9).
- **Belongs to the desktop shell's repository** (`foundry-9/quilltap-shell`), written up but not filed: its Docker mode shares no folder-backed document stores with the container; and its half of #507, the shared server cache. Spec 3 carries the contract the shell is to follow.

## Examined and left alone

- **Packaging.** No npm workspaces, no internal packages, no published core package. The CLI's shared code is a generated bundle; the plugins' is the SDK.
- **Declarative providers.** A manifest-only OpenAI-compatible provider was considered and rejected: `qtap-plugin-openai-compatible` already covers a plain endpoint, and the plugins that subclass the base do so for quirks a manifest cannot express.
- **The API's shape.** No OpenAPI document, no `{data}` wrapper, no URL renames, no v2. Success bodies are inconsistent but stable, and every client reads what its route sends.
- **The lock verdict and the key-file format.** The CLI's copies are pinned to the server's by a shared fixture and a round-trip test and agree. Spec 3 makes them one source; it found no drift in them.
- **People and things.** Disguises, Atlas entries and Staff are not characters for reasons that hold. Item families have been on one kernel since 4.13. `chat_informs` stays apart from messages because it tracks consumption per target.
- **Messages and chats.** One `chat_messages` table and one `chats` table already carry every kind. The `chats` row is wide (119 columns); a side table for autonomous-run state would narrow it, but whole-row updates make that larger than it is worth today.
- **Placeholder syntaxes.** `{{char}}`-style templates and Pascal's `{{inventory.*}}` are separate grammars for separate places; they do not collide.
- **Provider special cases that are right.** The built-in TF-IDF embedder is a host feature; OpenRouter's public catalogue is a legitimate host dataset; the Anthropic prefill rule is deliberate and documented.
- **Migrations.** The private helper copies under `migrations/scripts/` are frozen snapshots by design.
- **Composer and streaming conventions.** Enter and Shift+Enter, the stop and raise-hand buttons, jump-to-latest while streaming, text returned to the composer on a failed send, reduced motion, and light, dark and system modes are all conventional and were left alone.
- **Undo and Trash.** Proposed and declined by the owner (decision 16).
- **Release workflow.** Concurrency, the native arm64 runner, tag validation and the portability assertion are sound. Lint's ten non-ESLint gates take about 3.5 seconds together; nothing to gain there.
