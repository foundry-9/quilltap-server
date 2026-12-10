# Refactor 4.17: the runbook

**Status:** In progress (stages 9 and 9a done; stage 10 is next). Written 2026-12-07 against `HEAD` = db061c67a (4.17.0-dev.0).

This is the order in which the [4.17 refactor set](refactor-4-17.md) is carried out. The fourteen specs hold 134 phases; here they are one queue, each row with what it needs, what it closes and where it stops for the owner. This file is also the ledger: a row is marked here when it lands. How the job runs (briefing a subtask, checking its work, when it stops and asks) is in the [`/refactor-4-17`](../../../.claude/commands/refactor-4-17.md) command.

## 1. Starting the job

In a session opened on this repository, run `/refactor-4-17`. It reads this file, finds the first open row, and posts the checkpoint for that row's stage: the rows it is about to run, the choices that come due in them, and the stops inside. Nothing changes until the owner answers. `/refactor-4-17 status` reports where the queue stands and changes nothing.

The job is one coordinator working one row at a time. It hands each row to a subagent, checks what comes back against the spec, and then stops or carries on as the row's flags say. A session can end at any point; the next `/refactor-4-17` resumes from this ledger.

## 2. Reading the queue

**A row is one phase of one spec.** `S3.P4` is spec 3, Phase 4. The spec's §6 entry for that phase is the row's brief.

| | Spec | | Spec |
|---|---|---|---|
| S1 | [Plugin contract](refactor-4-17-plugin-contract.md) | S8 | [Data-model leftovers](refactor-4-17-data-model-leftovers.md) |
| S2 | [First-party plugins](refactor-4-17-first-party-plugins.md) | S9 | [API contract](refactor-4-17-api-contract.md) |
| S3 | [Instance core](refactor-4-17-instance-core.md) | S10 | [Layering](refactor-4-17-layering.md) |
| S4 | [CLI surface](refactor-4-17-cli-surface.md) | S11 | [Shared utilities](refactor-4-17-shared-utilities.md) |
| S5 | [Profile kernel](refactor-4-17-profile-kernel.md) | S12 | [Workspace navigation](refactor-4-17-workspace-navigation.md) |
| S6 | [Settings and inheritance](refactor-4-17-settings-and-inheritance.md) | S13 | [Dialogs, feedback and wording](refactor-4-17-dialogs-feedback-wording.md) |
| S7 | [File identity and the Library](refactor-4-17-file-identity-and-library.md) | S14 | [Gates and tooling](refactor-4-17-gates-and-tooling.md) |

**The order rule.** The next row is the first row, reading down the queue, that is not done and whose Needs are all done. A row that is waiting (on a release, on the owner) is passed over and picked up when its wait ends.

**Needs** lists the rows that must have landed first. `shipped` after a row means a release containing it must be out: its commit is an ancestor of the tag that `scripts/last-release-tag.sh` prints.

**Flags.**

| Flag | Meaning |
|---|---|
| `B` | Changes what a user, an API caller or a CLI caller sees. It needs its CHANGELOG entry and help pages, and the checkpoint says what changes. |
| `n` | Behaviour-neutral. The proof is the existing tests passing unedited. |
| `M` | A migration. It runs on the next start of every instance on the build, the one behind the owner's dev server included, so the owner gives the go-ahead before the row starts. |
| `P` | Rebuilds plugin bundles (`npm run build:plugins`). Until S2.P3 lands, each changed plugin's patch version is bumped first. |
| `H` | Has a step only the owner can take ([§6](#6-steps-only-the-owner-can-take)). |
| `R` | Tied to a release ([§7](#7-releases)). |
| `!` | High risk, by the spec's own account. It gets a second review and the owner's look at the diff before it lands. |

**Closes** lists the issues the row's commit closes with `Fixes #N`. An issue in parentheses is worked on in the row and closed by a later one.

**Done** is blank, or the date the row landed. A row marked *(parts)* lands as several changes; each part is noted there. A row that turns out not to be needed is marked `struck`, with the reason in [the log](#10-log).

**Changing the order.** Stages 1 to 3 come first, in that order. From stage 4 on, the owner can take the stages in another order; the Needs column is what binds. The queue is written for one job on one checkout. Two jobs on two branches can work two stages at once only where neither stage's rows appear in the other's Needs, and nothing else here plans for that.

## 3. The stages

| # | Stage | Rows | Issues closed | Stops inside, besides the checkpoint and the commits |
|---|---|---|---|---|
| 1 | Urgent fixes | 4 | 6 | none |
| 2 | Gates | 6 | 4 | a throwaway pull request (S14.P1) |
| 3 | Fixes in place | 17 | 36 | one migration (S5.P2) |
| 4 | Shared helpers | 11 | 0 | none |
| 5 | Plugins: the loader, the SDK, the in-tree build | 13 | 2 | local plugin `node_modules` deleted (S2.P3); a desktop-shell run (S2.P6); one high-risk row (S2.P9) |
| 6 | The API registry and the instance core | 10 | 6 | one high-risk row (S3.P8) |
| 7 | The two breaks: the CLI's surface and the plugin SDK | 11 | 3 | `npm publish` and `npm deprecate` (S1.P8); two high-risk rows (S4.P2, S4.P3); two release rules |
| 8 | Data: leftovers, the settings fold, `userId` | 15 | 1 | four migrations |
| 9 | Stored files, step A | 5 | 0 | two migrations, one of them high-risk (S7.P4) |
| 9a | Plugin issues, before 4.17.0 (added 2026-12-10) | 5 | 13 | an SDK version bump (S1.P15); the release publishes it |
| 10 | The interface | 13 | 3 | none |
| 11 | The profile kernel | 9 | 0 | one migration |
| 12 | Structure: the rest of the API contract, then layering | 12 | 0 | one high-risk row (S10.P12) |
| 13 | Last sweeps | 2 | 0 | none |
| 14 | Later releases | 6 | 0 | three migrations; two high-risk rows (S7.P10, S7.P11); each wait is a release |

All 61 issues are closed by the end of stage 10. The one High bug closes in the first row, and 46 of the 61 are closed by the end of stage 3.

## 4. The queue

### Stage 1: urgent fixes

The High bug, and the three fixes for lost work or lost files. Each stands alone.

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S1.P1 | Safe plugin install and upgrade; startup notifies instead of upgrading | | B | #477 | 2026-12-07 |
| S3.P1 | The CLI's store writes need the running server | | B | #502, #530 | 2026-12-07 |
| S13.P1 | A dialog keeps typed work: the `dirty` guard and the confirm options | | B | #516 | 2026-12-07 |
| S10.P1 | A store's watcher stops with its store; one log file transport per process | | B | #474, #475 | 2026-12-07 |

### Stage 2: gates

Cheap, and every later row is safer for them. The integration suites join `/commit` and CI, the tests are type-checked, the grep-tests share one file walker, and the layer ratchet stops new debts. From S14.P1 on, a row's gate includes `npm run test:integration`, and from S14.P4 on, `npm run typecheck:tests`. From S10.P2 on, a row that adds a top-level entry under `lib/` gives it a layer in `architecture/layers.json` in the same change; the architecture test fails until it does.

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S14.P1 | Integration suites in `/commit` and CI; unit and integration tests on pull requests | | n H | #526, #529 | 2026-12-07 |
| S14.P2 | One version stamp for the app, the CLI and the README badge | | n R | #527 | 2026-12-07 |
| S14.P3 | One file walker under the 42 grep-tests | | n | | 2026-12-07 |
| S14.P4 | Type-check `__tests__/` and `scripts/` against a baseline that only shrinks | | n | #525 | 2026-12-07 |
| S14.P5 | `--check` for the generated icon CSS and the plugin-manifest schema | | n | | 2026-12-07 |
| S10.P2 | The layer map and its ratchet | S14.P1, S14.P3 | n | | 2026-12-07 |

### Stage 3: fixes in place

Every other filed bug whose fix needs nothing built first, Medium severity before Low. Three issues are only part-fixed here and close later: #484 at S2.P4, #490 at S4.P5, #519 at S12.P4.

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S4.P1 | The CLI's bug fixes in place | | B | #488, #489, #491, #492, #493, #494, #495, #496, #497, #498, #499, #500, #501, (#490) | 2026-12-07 |
| S2.P1 | Plugin bug fixes in place: Google's key check, Serper's dates, the OpenAI embeddings header, Z.AI thinking | | B P | #483, #485, #486, #487 | 2026-12-07 |
| S2.P2 | A time limit on every non-chat provider call | | B P | (#484) | 2026-12-07 |
| S1.P2 | The plugin on/off switch applies at once | | B | #476 | 2026-12-07 |
| S1.P3 | Fixes for plugin authors: the dev folder, lent `zod`, the guides, the wizard's provider badges | | B | #478, #481, #482 | 2026-12-07 |
| S12.P1 | Tab and browser titles from what is shown; the Mac keys | | B | #470, #471, (#519) | 2026-12-07 |
| S12.P3 | Search: ranked, grouped, with arrow keys and Enter | | B | #472, #517 | 2026-12-07 |
| S3.P3 | A per-version server cache for the CLI, in its own folder | | B | #507 | 2026-12-07 |
| S5.P3 | Turn-time tool support and the text-tool retry | | B | #513 | 2026-12-07 |
| S9.P1 | A character's Conversations tab pages and searches by query; deleting a chat attachment | | B | #523, #524 | 2026-12-07 |
| S9.P2 | `API.md` corrected by hand (docs only) | | | #522 | 2026-12-07 |
| S3.P2 | The key file keeps its fields through a passphrase change; `themes` honours the default instance | | B | #505, #508 | 2026-12-07 |
| S5.P1 | The embedding provider list opens to plugins | | B | #511 | 2026-12-07 |
| S5.P2 | Imports never arrive as the default; double defaults repaired | | B M | #512 | 2026-12-07 |
| S11.P1 | Title order at the four listed sites | | B | #515 | 2026-12-07 |
| S7.P1 | Names for the instance stores; the Files row in the help | | B | #520 | 2026-12-07 |
| S6.P1 | The Log gets its own retention setting; three help corrections | | B | | 2026-12-07 |

### Stage 4: shared helpers

Dead weight out, then spec 11's helpers in, so that later rows are written on them. With the walker from S14.P3 in place, each helper row adds its own block to the gate file, and S11.P11 adds the rest.

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S14.P6 | Dead scripts, unused dependencies and the bug form's stale fields go | S14.P4 | | | 2026-12-07 |
| S11.P2 | Title order in every list a person reads | S11.P1 | B | | 2026-12-07 |
| S11.P3 | One keyed lock | | n | | 2026-12-07 |
| S11.P4 | One single-flight and one cache | | | | 2026-12-07 |
| S11.P5 | One atomic file write | | n | | 2026-12-07 |
| S11.P6 | `truncateText` for text a model reads | | | | 2026-12-07 |
| S11.P7 | `truncateText` for text the UI shows | S11.P6 | | | 2026-12-07 |
| S11.P8 | One safe JSON parse; `parseLLMJson` layered | | | | 2026-12-07 |
| S11.P9 | Slugs and name folds | | | | 2026-12-07 |
| S11.P10 | Small helpers and the error door | | | | 2026-12-07 |
| S11.P11 | Gates for the helpers; the error-message codemod script | S14.P3, S11.P2, S11.P3, S11.P4, S11.P5, S11.P6, S11.P7, S11.P8, S11.P9, S11.P10 | n | | 2026-12-07 |

### Stage 5: plugins (the loader, the SDK and the in-tree build)

Spec 1 up to its error codes, and all of spec 2. From S2.P3 on, a plugin row rebuilds the bundles and bumps no version. S5.P4 sits here because S1.P5 deletes the `colors` field that the last provider badges still read.

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S1.P4 | One plugin loader | S1.P1, S1.P2 | n | | 2026-12-07 |
| S2.P3 | The in-tree plugin build | | n P H | #528 | 2026-12-07 |
| S2.P4 | `@openrouter/sdk` out; dead plugin code | S2.P3 | B P | #484 | 2026-12-07 |
| S2.P5 | One query stop-word list (host only) | | B | | 2026-12-07 |
| S5.P4 | One provider badge | S1.P3 | B | | 2026-12-07 |
| S1.P5 | The SDK in the tree; the host on the contract | S1.P3, S1.P4, S5.P4, S14.P5 | n | (#479, #480) | 2026-12-07 |
| S1.P6 | Reserved tool names and error codes | S1.P5 | B | | 2026-12-07 |
| S2.P6 | The lent runtime; batch A: Default System Prompts, built-in embeddings, Brave, Serper | S2.P3, S1.P5 | n P H | | 2026-12-07 |
| S2.P7 | `safeFetch` as a host service; batch B: curl, MCP | S2.P6, S1.P6 | n P | | 2026-12-08 |
| S2.P8 | `defineProvider`; batch C: llama.cpp, Ollama | S2.P7 | n P | | 2026-12-08 |
| S2.P9 | One stream loop; batch D: OpenAI-compatible, DeepSeek, NanoGPT, Z.AI | S2.P8 | B P ! | | 2026-12-08 |
| S2.P10 | Batch E: OpenAI, Grok, OpenRouter, Anthropic, Google | S2.P9 | n P | | 2026-12-08 |
| S2.P11 | `@google/genai` weighed against recorded fixtures | S2.P10 | n P | | 2026-12-08 |

### Stage 6: the API registry and the instance core

The registry goes in before the stages that add routes, so those routes are born on it and `API.md` is generated from then on. Spec 3 is finished before spec 4 resumes, so only one row at a time edits `packages/quilltap`.

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S9.P3 | The action registry, typed dispatch, and a 400 for an unknown action | S9.P1, S9.P2 | B | #521 | 2026-12-08 |
| S9.P4 | The status endpoint | S9.P3 | | | 2026-12-08 |
| S9.P5 | Registry metadata: summaries, effects, schemas | S9.P3 | n | | 2026-12-08 |
| S9.P6 | The generated API reference and the schema endpoint | S9.P5 | n | | 2026-12-08 |
| S3.P4 | The `lib/cli-core` pipeline, with database connections | S3.P1 | B | #503 | 2026-12-08 |
| S3.P5 | Addresses, store names and retention from the core | S3.P4 | B | #504, #509, #510 | 2026-12-08 |
| S3.P6 | One instance resolver | S3.P4 | B | #506 | 2026-12-08 |
| S3.P7 | `db schema` finds a table itself; the hand table list goes | S3.P4 | B | | 2026-12-08 |
| S3.P8 | The lock core | S3.P4 | n ! | | 2026-12-08 |
| S3.P9 | The key-file and archive-bundle core | S3.P2, S3.P4 | n | | 2026-12-08 |

### Stage 7: the two breaks (the CLI's surface and the plugin SDK)

These change things outside the repository: every `--json` shape and exit code of the CLI, and the package a plugin author builds against. They sit together so one release can carry both ([§7](#7-releases)). S1.P7 follows S4.P4 so the plugin commands are born on the catalogue and the output envelope.

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S4.P2 | The command catalogue, one parser, one dispatcher | S4.P1, S3.P1, S3.P6 | B R ! | | 2026-12-08 |
| S4.P3 | The output envelope and the exit codes | S4.P2 | B R ! | | 2026-12-08 |
| S4.P4 | The command tree and the write guards | S4.P3, S3.P7 | B R | | 2026-12-08 |
| S1.P7 | The plugin kit: `plugins create`, `validate`, `link` | S1.P6, S3.P4, S4.P4 | | | 2026-12-08 |
| S1.P8 | `@quilltap/plugin-sdk` published; the clean break | S1.P7 | B H R | #479, #480 | A 2026-12-08, B 2026-12-08 |
| S1.P9 | The transition removed: the two old packages and the legacy path | S1.P8, S2.P10 | n | | 2026-12-09 |
| S4.P5 | The server client, `status` and `doctor` | S4.P4, S9.P4 | B | #490 | 2026-12-09 |
| S4.P6 | Read verbs: `chats`, `characters`, `settings get`, `jobs`, `profiles ls`, `logs` | S4.P4, S3.P4 | | | 2026-12-09 |
| S4.P7 | Generated shell completions | S4.P6 | n | | 2026-12-09 |
| S4.P8 | `quilltap mcp` | S4.P7 | | | 2026-12-09 |
| S1.P10 | `plugins ls`, `check` and `upgrade`, over the API | S1.P7, S4.P5 | | | 2026-12-09 |

### Stage 8: data (leftovers, the settings fold, `userId`)

Small deletions first, then the fold of `chat_settings` into instance settings, then the removal of `userId`. S6.P3 starts a clock: `chat_settings` is dropped one release later (S6.P7).

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S8.P1 | One chat schema | | n | | 2026-12-09 |
| S8.P2 | The sample-prompts loader goes; `DDL.md` caught up | | n | | 2026-12-09 |
| S8.P3 | The roster default | | B | | 2026-12-09 |
| S8.P4 | No `context-summary` rows | | n M | | 2026-12-09 |
| S8.P5 | Dead fields and columns dropped | | B M | | 2026-12-09 |
| S8.P6 | A subprompt keeps its identity through a rename | | B | | 2026-12-09 |
| S6.P2 | The settings registry, one reader and one writer, still backed by the row | S6.P1 | n | | 2026-12-09 |
| S6.P3 | The fold: the `chat_settings` row becomes `instance_settings` keys | S6.P2 | n M R | | 2026-12-09 |
| S6.P4 | The complete Instance Settings export | S6.P3 | B | #514 | 2026-12-09 |
| S6.P5 | The inheritance ladder, in today's orders | S6.P3 | n | | 2026-12-09 |
| S6.P6 | The rule (chat, project, character, instance) and the source shown | S6.P5 | B | | 2026-12-09 |
| S8.P7 | Rows under a retired user id are re-homed | | B M | | 2026-12-09 |
| S8.P8 | The user-scoped repository layer goes | S8.P7 | n | | 2026-12-09 |
| S8.P9 | `userId` leaves the schemas and the repositories *(parts)* | S8.P8, S6.P3 | n | | 2026-12-09 (one part) |
| S8.P10 | Unused `userId` parameters go *(parts)* | S8.P9 | n | | 2026-12-09 (one part) |

### Stage 9: stored files, step A

Every stored reference becomes a link id, and the browser the six file screens will share gets its core. Step B waits for a release (stage 14).

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S7.P2 | The `folders` table is dropped | | n M | | 2026-12-09 |
| S7.P3 | One resolver; new references are link ids | S7.P1 | B | | 2026-12-09 |
| S7.P4 | Existing references rewritten to link ids; the alias table | S7.P3 | M ! | | 2026-12-10 |
| S7.P5 | The old reference shape is refused | S7.P4 | B R | | 2026-12-10 |
| S7.P6 | The Library browser's core | S7.P1 | n | | 2026-12-10 |

### Stage 9a: the plugin issues, before 4.17.0

Added by the owner on 2026-12-10: the thirteen plugin issues found and filed during the plugin rows are fixed before 4.17.0, since that release already carries the plugin break. They are follow-up phases 11 to 15 of spec 1. None is among the 61 audit issues.

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S1.P11 | The Plugins page says what is true: no restart note, a failed load shown as failed, a failed update check, the missing-stamp message, the Upgrades count | | B | #573, #577, #586, #587 | 2026-12-10 |
| S1.P12 | Version choice: prerelease order, no silent downgrade | | B | #576 | 2026-12-10 |
| S1.P13 | Saved settings reach the plugin: tool settings by owning plugin, a search plugin's base URL | | B | #578, #579 | 2026-12-10 |
| S1.P14 | Loader leftovers: plugin API routes through the loader, the stale startup warnings and restart flag, the uncalled upgrader, the unlink report | | B | #581, #582, #588, #600 | 2026-12-10 |
| S1.P15 | Plugin SDK 1.1.0: the runtime marker, `dispose`, error codes, the provider template, the README, a base URL through `defineSearchProvider` | S1.P14 | B P | #574, #580, (#575) | 2026-12-10 |

### Stage 10: the interface

Spec 13 from its second phase, and the rest of spec 12. The last three open issues close here.

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S13.P2 | One door for destructive confirmation | S13.P1 | B | | |
| S13.P3 | What a delete takes with it | S13.P2 | B | | |
| S13.P4 | Toasts and the inline turn error | S13.P1 | B | | |
| S12.P2 | The address bar follows the active tab | S12.P1 | B | | |
| S12.P4 | One door for keyboard chords; the shortcuts list | S12.P1 | B | #518, #519 | |
| S12.P5 | The narrow shell | S12.P1 | B | (#473) | |
| S12.P6 | The narrow Salon and Return on a touch keyboard | S12.P4, S12.P5 | B | #473 | |
| S13.P5 | Labels: plain first, the house name after | S13.P1, S12.P1 | B | | |
| S13.P6 | Help links | S13.P5 | B | | |
| S13.P7 | One name per concept | S13.P5, S7.P6 | B | | |
| S13.P8 | The New Chat dialog folds its options | S13.P1 | B | | |
| S13.P9 | Activity chips | S13.P1 | B | | |
| S13.P10 | First run | S13.P1 | B | | |

### Stage 11: the profile kernel

One code path under the three profile tables. Its name index must follow S8.P7's re-home.

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S5.P5 | The provider catalogue | S5.P4 | n | | |
| S5.P6 | Keyless providers and the default pick | S5.P5 | n | | |
| S5.P7 | One door for model lists and probes | S5.P5 | | | |
| S5.P8 | One repository base, the name rule, make-default | S5.P2, S8.P7 | B M | | |
| S5.P9 | The profile route factory | S5.P8, S9.P3 | n | | |
| S5.P10 | Import, restore and key association | S5.P8 | B | | |
| S5.P11 | One editor shell | S5.P7 | | | |
| S5.P12 | The order model facts are read in; the hand-written image options panel goes | S5.P5, S2.P10 | B | | |
| S5.P13 | `runsLocally` read from the manifest | S5.P5, S1.P5, S2.P8 | n | | |

### Stage 12: structure (the rest of the API contract, then layering)

Neutral work that the ratchet from S10.P2 has kept from growing. S10.P11 follows S10.P10 directly: nothing that edits `instrumentation.ts` may land between the trace and the table it proves. S10.P12 is best taken when nothing else is in flight.

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S9.P7 | One shape for error bodies | S9.P3 | B | | |
| S9.P8 | Typed responses, a resource at a time *(parts)* | S9.P5 | n | | |
| S10.P3 | The runtime-role module | S10.P1, S10.P2 | n | | |
| S10.P4 | Process-wide state through `processSingleton` | S10.P2, S11.P3, S11.P4 | n | | |
| S10.P5 | The logger's level module and two renames | S10.P3 | n | | |
| S10.P6 | The UI cut, part 1: `lib` stops importing UI | S10.P2 | n | | |
| S10.P7 | The UI cut, part 2: shared `app/` files move to `components/` | S10.P6 | n | | |
| S10.P8 | `TabView` gets its views from a map | S10.P7 | n | | |
| S10.P9 | `lib/services` and the Concierge readers | S10.P2 | n | | |
| S10.P10 | The start-up trace | S10.P3 | n | | |
| S10.P11 | The start-up phase table | S10.P10 | n | | |
| S10.P12 | The repository knot | S10.P2, S8.P8 | n ! | | |

### Stage 13: last sweeps

S11.P12 touches most files in `lib/`, `app/` and `components/`, so it runs after every other row of stages 1 to 12. S14.P7 blocks nothing and can be taken early, a directory at a time, whenever the queue is waiting on the owner or on a release.

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S11.P12 | The error-message codemod, batches 12a to 12e *(parts)* | S11.P11 | n | | |
| S14.P7 | The test type-error burn-down, a directory at a time *(parts)* | S14.P4 | n | | |

### Stage 14: later releases

Each of these waits for a release to be out ([§7](#7-releases)).

| Row | Phase | Needs | Flags | Closes | Done |
|---|---|---|---|---|---|
| S6.P7 | The `chat_settings` table is dropped | S6.P3 shipped | M R | | |
| S7.P7 | Link metadata beside the link | S7.P5 shipped | n M R | | |
| S7.P8 | Readers on the metadata; writers stop writing `files` rows | S7.P7 | n | | |
| S7.P9 | Library views for pictures | S7.P6, S7.P8 | B | | |
| S7.P10 | Export, import, backup and restore on the new shape | S7.P8 | B ! | | |
| S7.P11 | The `files` table is retired | S7.P8 shipped, S7.P10 shipped | M R ! | | |

One commitment is not a row: the CLI's hidden aliases from S4.P4 stay through 4.18.x and are removed in 4.19.0 (spec 4, §8).

## 5. Choices to put to the owner

Each spec's §8 lists the choices it made, with the phase each must be overruled before. At a stage's checkpoint the coordinator lists every one that comes due in the stage. The ones below are the ones it asks about outright, because they change what a user sees, remove something, or cannot be taken back cheaply. The spec's choice is the recommendation in each case; the reasons are in the spec's §8.

| Before | The spec's choice | If the owner says no |
|---|---|---|
| S1.P1 | `PLUGIN_AUTO_UPDATE` is removed with no replacement. Startup only checks for updates, and only when an npm plugin is installed. | The variable stays as an opt-in to automatic upgrades. |
| S13.P1 | A dialog holding typed work ignores a click outside it. Escape and × ask first. Its own Cancel closes without asking. | Cancel asks too, or the outside click asks. |
| S14.P1 | ~~Every pull request runs the unit and integration suites, docs-only ones included.~~ Owner, 2026-12-07: docs-only pull requests (`docs/`, `.md` outside `help/` and `plugins/`) skip the suites. `master` and `develop` leave the workflow triggers. | Docs-only pull requests skip the suites. |
| S14.P2 | `build-quilltap-package.ts` and the `build:package` script are deleted; ~~`tag-release.sh` too~~ owner, 2026-12-07: `tag-release.sh` stays. `update_version.sh --set` is the only version stamp. | One of them stays, calling the stamp. |
| S14.P4 | ~~The test type-check runs inside `npm run lint`.~~ Owner, 2026-12-07: it is a separate command, named in `/commit` and CI. | It is a separate command, named in `/commit` and CI. |
| S10.P2 | The layer map and its baseline live in a new root folder, `architecture/`. Type-only and lazy imports count as crossings. | The files go under `__tests__/`, or type-only imports pass. |
| S4.P1 | `-i` means `--instance` in every command. `memories` keeps ignore-case as `-I` and `--ignore-case`. | `memories -i` stays ignore-case and #488 is fixed another way. |
| S1.P3 | Development plugins load only from `<data>/plugins/dev/`, the one folder where symlinks are followed. The scan of the checkout's `plugins/` folder goes in S1.P4. | That scan stays as well. |
| S12.P1 | The browser title is `<tab title> — Quilltap`, and `Quilltap` alone on Home. | The product name comes first. |
| S12.P3 | Search results come in fixed groups (chats, characters, documents, tags, messages, memories), five to a group. The search API drops `limit` and the flat `results` list. | The flat list stays in the API. |
| S3.P3 | The CLI's server cache moves to its own folder, `cli-standalone`, and keeps the last three versions. | Another count. |
| S5.P3 | On Auto, a model that refuses native tools is switched to Simple JSON, and that is remembered for an hour. | Another period. |
| S9.P1 | The Conversations search matches user and character lines only, ignoring ASCII case, through the indexed query. | Today's wider match stays, with its cost. |
| S5.P2 | A migration clears existing double defaults, keeping the profile that acts as the default today. An overwriting import leaves the existing default alone. | Existing rows are left; only new imports are fixed. |
| S6.P1 | The Log's retention is `characterLog.retentionDays`, 0 to 3650, default 0 (keep everything), on its own card under Context & Memory. | Another range or place. |
| S14.P6 | Seven scripts are deleted (`migrate-to-single-user.ts`, `fix-api-keys.ts`, `audit-mount-blob-sha256.mjs`, `theme-fit-report.ts`, `ecs-logs.sh`, `cleanup-old-files.ts`, `upgrade-dependencies.sh`), unused dependencies go, and the bug form loses its two v5 fields. | The owner names what stays. |
| S11.P2 | Title order (ignoring capitals and a leading "The") applies to every list of names a person wrote, character names included: "The Doctor" files under D. | Character names are exempt. |
| S2.P3 | Bundled plugins lose their own `package.json` and version and take the host's. The per-plugin bump rule leaves CLAUDE.md. Vendor SDKs become root `devDependencies`. `npm run lint` checks the committed bundles. | Plugins keep their own versions and the bump rule stays. |
| S1.P5 | `TextProviderPlugin` is reshaped into `text`, `image` and `embedding` parts in the same break as the new SDK. The SDK the host lends is a committed build under `plugins/dist/_sdk/`. | The flat provider shape stays, and a later break reshapes it. |
| S1.P6 | A plugin tool whose name is a built-in tool's is refused. | Today's handling of the collision stays. |
| S2.P6 | Call budgets by kind: 15 s for key checks and model lists, 30 s for search, 60 s for image downloads, 120 s for embeddings, 300 s for images. A budgeted call is not retried. | Other numbers. |
| S2.P9 | A streamed tool call that arrives with no name is dropped, in every OpenAI-style provider. | Each provider keeps its current handling. |
| S9.P6 | Once the generated region of `API.md` lands, the hand-written per-endpoint listings are deleted. | They stay for a release. |
| S3.P6 | A registered default instance that cannot be used prints a warning before the CLI falls back. Inside the Docker image the CLI ignores `QUILLTAP_DATA_DIR`, as the server does. | The CLI stops instead of falling back. |
| S3.P7 | `db schema` stops printing its hand-made domain groups. | The groups are generated from `DDL.md`. |
| S4.P2 | A command's flags go after its command words; only global flags may go anywhere. A usage error exits 2. | Command flags are accepted anywhere. |
| S4.P3 | One JSON envelope, which also names the command and the instance. One default limit of 50 (`docs find` was 100). Long text is cut at 2,000 characters in lists. | Other limits. |
| S4.P4 | `stores delete`, `stores rmdir` and `--force` overwrites need `--write`. Off a terminal, a guarded command without `--write` or `--dry-run` exits 2. `--read-only` also refuses exports and `db backup`. `-y` and `--yes` mean `--write`. Old spellings stay as hidden aliases through 4.18.x. | The owner names the guard to loosen. |
| S1.P8 | React is no longer lent to plugins. Third-party plugins built on the two old packages stop loading in this release. | React stays lent. |
| S4.P5 | No port is ever guessed. The server is found by `--port`, `--server-url`, `QUILLTAP_URL` or the instance's lock, and its identity is checked. | Port 3000 is tried when no instance is named. |
| S4.P6 | `chats show` and `chats grep` list character-authored lines by default; `--staff` and `--all-rows` widen (`--all` already lifts a list's limit; renamed during the run). | Everything is shown by default. |
| S4.P8 | `quilltap mcp` never serves destructive commands, needs an explicit instance, and has no MCP runtime dependency. | Destructive commands are served under `--allow-writes`. |
| S8.P3 | A project with no roster setting is open to any character. | It is closed. |
| S8.P5 | Dead columns are dropped from their tables, not just unmapped. An API request that still sends a dropped field gets a 400. | The columns stay and the fields are ignored. |
| S6.P3 | Backups stop writing `chat-settings.json`, and the backup format becomes 5. | Both shapes are written for a release. |
| S6.P5 | Avatar generation, disabled tools and composition mode stay copied onto a chat when it is made; they are not read live. | Avatar generation is read live. |
| S6.P6 | For the story-background image profile the project now wins over the Story Backgrounds card, and existing chats follow at once. Where a value comes from is shown on the chat sidebar only. | The old outcome is kept for existing chats. |
| S8.P7 | Rows stored under a retired user id are re-homed, so they become visible again. On a name collision a profile or tag is renamed, and a plugin config is deleted. | The rows are deleted. |
| S7.P4 | The table that maps old file ids to link ids is permanent. A file whose link was never recorded is matched by store, content, name and time. | The table is dropped after a few releases. |
| S7.P5 | Request bodies take `linkId` only. A `fileId` is a 400. | Both are accepted for a release. |
| S1.P12 | An install with no version, when a newer version is installed, is refused with the reason; an explicit version still installs. | The downgrade goes ahead after a confirmation. |
| S1.P14 | The upgrader module with no production caller is deleted. | It is wired in as a second upgrade path. |
| S1.P15 | The SDK becomes 1.1.0 (it adds behavior); the plugin contract stays 1. | 1.0.1. |
| S13.P2 | Red means "this click deletes". A red button outside the three confirmation components fails a gate, and the control that opens a delete is quiet. | Delete triggers stay red. |
| S13.P3 | In the character delete dialog the cascade boxes start unticked, and the button names what will go. | The boxes start ticked, as today. |
| S13.P4 | Toasts last 4 s for success, 5 s for information and 8 s for a warning; errors stay until dismissed. At most five show, and duplicates merge. | Other timings. |
| S12.P2 | The address is `/workspace?open=…`, not a path per screen. Back and Forward change no tab. | Per-screen paths. |
| S12.P4 | Terminal Mode moves to Ctrl+` and tab stepping to Primary+Alt+brackets. The old chords stay in the desktop app. `?` opens the shortcuts list. | Other chords. |
| S12.P6 | On a touch keyboard Return adds a new line and the Send button sends. On by default, remembered per browser. | Off by default. |
| S13.P5 | Rail labels that are house names become plain: Console, Atlas, Custom Tools, Theme Editor. | The owner names what stays. |
| S13.P7 | Terms: "a character you play" and **Played by you**; "document store"; "vault" only for a character's store; "the Scriptorium" only for the store screen; "recovery key". | The owner changes a term. |
| S13.P8 | New Chat shows four fields: the character, the connection profile, Play As and the project. Everything else is under More options, remembered per browser. | Another split. |
| S5.P8 | Image and embedding profile names become unique, ignoring capitals and spaces. Among duplicates the oldest keeps its name and the rest get "(2)", "(3)". API keys stay on the connection-profile repository. | Duplicates are refused from now on and existing names are left. |
| S5.P12 | Grok's prompt guidance moves from 1,000 to 1,200 characters. | It stays at 1,000. |
| S7.P9 | The avatar picker lists the character's album and Avatar Rolls, with an "All photos" choice, not every picture in the instance. | Every picture is listed, as today. |

## 6. Steps only the owner can take

| When | What |
|---|---|
| Every row, on `main` or `bugfix` | The word to commit. The pre-commit hook stops the dev server and clears `.next`, so the owner picks the moment. At a checkpoint the owner may instead give a standing instruction for that stage. |
| After commits | Pushing. An issue closes when its `Fixes #N` commit reaches GitHub; the closing comment on each issue is added afterwards, with the owner's go-ahead. |
| Every `M` row | The go-ahead before it starts, and the dev-server restart that runs the migration on the owner's own instance. |
| S14.P1 | Its CI proof is a throwaway pull request carrying one deliberately failing commit, closed unmerged. The owner opens it, or says the job may push the branch and open it. |
| S2.P3 | Deleting the local `plugins/dist/*/node_modules` folders. The new build refuses to run while they exist. |
| S2.P6 | Running the desktop shell on this row's tarball and confirming the four moved plugins load. |
| S1.P8 | Mid-row, the first `npm publish` of `@quilltap/plugin-sdk` 1.0.0. At the row's end, `npm deprecate` for `@quilltap/plugin-types` and `@quilltap/plugin-utils`, with a message naming the new package. |
| A live pass on V4test | Next allows one dev server per checkout. If the owner's is running from this one, V4test's cannot start: the owner stops theirs for the pass, or says to defer it. |
| A new bug | The go-ahead to file each one. |
| Releases | Cutting them. The job never tags, never pushes a protected branch and never starts a release. |
| Outside this repository | The two desktop-shell changes described in spec 3 (a cache folder of its own, and document-store binds in its Docker mode) are filed and done in the shell's repository. |

## 7. Releases

1. **S4.P2 and S4.P3 ship in one release** (owner decision 8). Once S4.P2 lands, no release is cut until S4.P3 has landed.
2. **The two breaks ship together if they can.** The CLI's output and exit codes (S4.P2 to S4.P4) and the plugin contract (S1.P8) are the first five rows of stage 7. When S4.P2 lands, the coordinator asks whether the next release should wait for S1.P8, so there is one upgrade note. The CHANGELOG says at the top of that release that third-party plugins must be rebuilt.
3. **`chat_settings` is dropped one release after the fold.** S6.P7 waits for the first release that contains S6.P3.
4. **Stored files move in two steps that ship apart.** S7.P7 waits for a release that contains S7.P5. S7.P11 waits for a release that contains S7.P8 and S7.P10, so every instance has written its metadata before the table goes.
5. **Two migrations keep their order.** S8.P7's re-home runs before S5.P8's unique-name index. If both ship in one release, S5.P8's migration depends on `rehome-retired-user-rows-v1`.
6. **After the first release that follows S14.P2**, check that `git show <tag>:packages/quilltap/package.json` carries the release version. It is that row's last proof.

**The releases, by number** (owner, 2026-12-10; rules 3 and 4 kept as written). **4.17.0** is cut when stages 1 to 13 have landed. **4.18.0** carries S6.P7 and S7.P7 to S7.P10, which wait for 4.17.0. S7.P11 waits for 4.18.0 and goes out in the release after it. Only a production release meets a `shipped` need; a dev tag does not. A patch release (4.17.1) is for a fix to the released line on `bugfix` and carries no stage 14 row.

**Before 4.17.0 is cut** (owner, 2026-12-10): once the last row before the release has landed, the coordinator updates dependencies in every `package.json` in the tree (`/npm-update-deps`, which runs `npm update -S` for each), so the images built at release carry current library fixes. It is one commit of its own, with the full gate and a green CI run before the owner starts the release checklist.

When a release is near, `/refactor-4-17 status` lists the rows landed since the last one, with the `B` rows marked for the release notes, and any rule above that is in play.

## 8. Where two specs touch the same thing

The second row to arrive finds the work partly done. Each brief names the ones that apply.

- **Plugin `colors`.** S1.P3 moves the six wizard and Quick Setup badges; S5.P4 moves the rest; S1.P5 then deletes the field. `GET /api/v1/providers` stops returning it at that point, so the "every existing field" that S5.P5 keeps no longer includes it.
- **The manifest-schema generator's `--check`.** S14.P5 adds it. S1.P5 rewrites the generator and keeps the check.
- **`scripts/migrate-to-single-user.ts`.** S14.P6 deletes it; S8.P5 finds it gone.
- **`lib/repositories/user-scoped.ts`.** S8.P8 deletes it; S10.P12 skips the part that names it.
- **`lib/workspace/tab-meta.ts`.** S12.P1 edits it first; S13.P5 extends what it finds.
- **Locks and single-flights.** S11.P3 and S11.P4 move most of them onto the shared helpers; S10.P4 converts what is left and adds the rule and its gate.
- **`sleepSync` in `instance-lock.ts`.** S3.P8 lands before S11.P10, so S11.P10 either moves the private copy onto `lib/utils/sleep.ts` or leaves it on the gate's baseline with the reason.
- **The plugin kit's bundle.** S3.P4's generator exists by S1.P7, so the kit uses it; no `scripts/build-cli-plugin-kit.mjs` is written.
- **`settings get` in the CLI.** S4.P6 reads the `chat_settings` row's columns; S6.P3 switches it to keys only.
- **The CLI's table group for `chat_settings`.** S3.P7 removes the hand table list, so S6.P7 should find no group left to edit.
- **Profile names on import.** S6.P4 matches by today's rule; S5.P8 moves that importer onto the name rule.
- **`failedByKind` in `API.md`.** S9.P6 has generated the reference by S13.P9, so the row adds registry metadata, not prose.
- **The runtime role.** S6.P2's writer detects the job child the way the code does today; S10.P3's sweep moves it with the others.
- **Start-up.** S10.P11 turns `instrumentation.ts` into a phase table. S7.P11 arrives later and removes its subsystem from the table.
- **Image option schemas.** S2.P10 gives Google, Grok and Z.AI an options schema; S5.P12 then deletes the host's hand-written panel.
- **`runsLocally`.** S2.P8 declares it in the two manifests; S5.P13 reads it and deletes `LOCAL_PROVIDERS`, with no plugin change of its own.
- **Generated files.** A row that moves a module the CLI core bundles, or changes slugs the CLI theme engine uses, regenerates; `npm run lint` says which.
- **The status endpoint and the CLI's server check.** S9.P4 serves `lock: null` while a server that booted locked waits for its passphrase (`locked: true`); spec 4 §5.6's client should read that pair as "locked, unlock it", not retry until its time limit.

## 9. Waiting on the owner

- **S3.P3 hand check, after a release.** Start two published CLI versions that both contain S3.P3 on V4test one after the other; both version folders stay under `cli-standalone/`, and the desktop app's `standalone/` is unchanged.
- **Release rule 6 (S14.P2).** After the first release cut from here, check that `git show <tag>:packages/quilltap/package.json` carries the release version.
- **Two releases before the run is complete** (owner, 2026-12-10, replacing the 2026-12-08 note): 4.17.0 once stages 1 to 13 have landed, then 4.18.0 with S6.P7 and S7.P7 to S7.P10. S7.P11 follows 4.18.0. No release before stage 13 is done (and release rules 1, 2 and 5 still hold). The coordinator says so when stage 13's last row lands; the release itself is the owner's (`/release-checklist`, then `/tag-for-release`).

## 10. Log

Decisions made or changed during the run, checkpoints answered, rows struck or added. Newest first.

- 2026-12-10 — S1.P15 landed (#574, #580; #575 closes when 4.17.0 is out); stage 9a complete. `@quilltap/plugin-sdk` is 1.1.0 and `CONTRACT_VERSION` is still 1; the surface gains `errorCodeForStatus` and `retryAfterMsFrom` and loses nothing. The runtime marker is written to a registered symbol on the global object, so it survives esbuild and the SDK's own tsup build, and the kit's inline-SDK check reads it (with the 1.0.0 host-service key as the fallback); `createSystemPromptPlugin` keeps `dispose`; `OpenAICompatibleProvider` sets the contract's code on the OpenAI SDK's own error (401 and 403 `AUTH`, 404 `MODEL_NOT_FOUND`, 429 `RATE_LIMIT` with `retryAfterMs`, a connection failure or timeout `NETWORK`); the kit's provider template throws coded errors and takes its limits from the call-budget table; `defineSearchProvider` passes the base URL as an optional fourth argument; the README says the kit needs Quilltap 4.17. Host decisions that change with the codes, each pinned by a test and none worse: a 403 or a 404 whose message names no key or model now fails over (`auth`, `model-missing`), a 429 worded as a token limit is `rate-limit` after the request-limit recovery has had its turn, a connection error is `network`; a moderation refusal is still checked first. Plugins built on 1.0.0 load and run on the lent 1.1.0 (a tool, a provider on the base class, a three-argument search plugin; tests on the published 1.0.0's own files). The work was paused mid-row at the owner's word and resumed the same day. Owner's decision on resuming (2026-12-10): CI's Sample plugin job installs the published SDK when the tree's SDK version is on npm and otherwise packs the tree's SDK and installs that into the scaffold, in place of staying red until the release; `ci.yml` and `workflow.md` say so, and the unpublished path was rehearsed locally end to end (pack, scaffold, install, 4 of 4 tests, type-check, validate). V4test: all 18 plugins loaded, the npm plugin built on SDK 1.0.0 among them and offered as an image provider, and a chat turn answered through a bundled provider. Not checked live: a coded provider failure, and an image through the npm plugin (V4test has no profile for it). Corrected in passing: `workflow.md` said a dev tag publishes the SDK; only a stable tag does. To be filed: the search and moderation templates still use a fixed 30-second limit, and the base class's missing-key error carries no code.
- 2026-12-10 — S1.P14 landed (#581, #582, #588, #600): a plugin API route's handler is loaded by the plugin loader (`loadPluginRouteHandler`), so it is lent the SDK and `zod` and an upgrade or a re-link serves the new handler; the session call is gone and a handler is passed the single user's id as before; `validatePluginSecurity` and its startup warnings are gone; `lib/plugins/upgrader.ts` is deleted, with `UpgradeResult.requiresRestart` (everything it did already lives in `installPlugin`, which the Upgrades button and the CLI call); `plugins unlink` reports "no longer loads". One rework round: the plugin-routes route applies the readiness gate every `/api/v1/` route gets (`checkServerReadiness`, exported from the middleware and shared, not copied), so it waits for start-up and answers 423 while the instance is locked and 503 while it needs setup, before any plugin route code is looked up or loaded. V4test, with a scratch plugin carrying an API route: the route answered with the lent `zod` and the single user's id, a re-link served the changed handler, no permission warnings were logged, `unlink` printed the new line and the route then answered 404. Not checked live: the 423 (V4test has no passphrase); the tests carry it. Found and filed: #603 (declared permissions are shown nowhere in the app, though the docs say they are). Private findings: see `.claude/plans/`.
- 2026-12-10 — S1.P13 landed (#578, #579): saved tool settings are read through one door (`loadSavedToolConfigs`, `lib/plugins/tool-configs.ts`) by the plugin that owns the tool, never by a name rebuilt from the tool's; nothing was ever saved under a rebuilt name, so no migration. A search provider is called with its declared base URL (the manifest's `searchProviderConfig.baseUrlDefault`, else the plugin's own), checked as plain http or https. One rework round, on a defect the row's report listed as found: the registry guessed whether the settings it was handed were one plugin's or everyone's, so a plugin with none saved was given every other plugin's settings; each plugin now gets its own saved settings or its own defaults on every path (`configFor`), with tests that assert on what each plugin was called with. Fixed by the coordinator during the check: the async result formatter was not awaited, so a plugin's `formatResults` text never reached the model. V4test, with a scratch tool plugin whose tool name differs from its package name: called with `{}` before anything was saved and with exactly its own saved value afterwards, and its formatted text came back in the result. Not checked live: the search base URL (no bundled plugin declares one). For the owner: there is no setting where a user can enter a search base URL, so only a declared default reaches a plugin, and `requiresBaseUrl` with no default can never be met. Added to S1.P15: the SDK's `defineSearchProvider` drops the base URL. Found and filed: #602 (manifest `configSchema` defaults are not applied at call time). Noted, not filed: the search key check passes the request's base URL, not the declared default.
- 2026-12-10 — S1.P12 landed (#576): `compareVersions` (`lib/utils/semver.ts`) orders by semver 2.0.0 precedence, so a prerelease is below its release, and the CLI's own copy is gone (it reads the generated core); a prerelease `latest` no longer ties with its release; an install with no version that would lower the installed version is refused (`WOULD_DOWNGRADE`, HTTP 409), one that would change nothing says so and downloads nothing, and an explicit version still installs exactly. Offered versions: a stable install is offered stable versions up to `latest` and `latest` itself (spec §9, Phase 8); a prerelease install is also offered every version above it; the installed version is always a candidate (departure, so a plugin installed above `latest` is not called a downgrade). Callers of the comparison checked: the migration baseline is unchanged in practice (every `introducedInVersion` is a bare release), and `quilltap doctor` now tells two dev builds of one release apart. V4test: a plain install of the already-newest plugin answered `unchanged` and changed nothing, an explicit same version installed, `plugins upgrade --to` the installed version said so, `doctor` unchanged; a refused downgrade could not be provoked there (the plugin has one contract-1 version), so the tests carry it. Found and filed: #601 (the themes registry's own comparison ignores prereleases).
- 2026-12-10 — S1.P11 landed (#573, #577, #586, #587): the Plugins card's note no longer speaks of a restart or of plugin kinds that are gone; a switched-on plugin whose module did not load shows **Failed to load** with its reason and counts in Errors and in the attention strip; the update check reports the plugins npm could not be asked about (`failed` on `?action=check-upgrades`, a `check-failed` status and `CHECK_FAILED` warning in the CLI) and never reads as up to date for them; a version whose `package.json` lacks the stamp gets its own message, and "Upgrades (N)" counts installable versions only. Coordinator's choice: the route gains the additive `failed` field (both readers changed in the row). All four tests were written first and failed on the commit before. V4test, with a scratch plugin linked through the kit and its entry file broken on purpose: the badge, the reason, Errors 1, "1 plugin needs attention", `plugins ls` showing `failed`; the note's new text; the update check against live npm reading up to date for WaveSpeed 2.0.0; the scratch plugin unlinked afterwards. Not checked live: an unreachable npm (the registry address is a constant, so only the tests cover it) and the missing-stamp message (it needs an installed plugin whose newer version lacks the stamp). Found and filed: #600 (`plugins unlink` warns that the plugin it removed is not loaded), added to S1.P14. Left, from the row's report: `GET /api/v1/system/deployment` has no client left, and the "Breaking Changes Available" banner still fires for a major version that cannot be installed.
- 2026-12-10 — Outside the queue, #598 landed as its own commit: a job held for its chat's next turn has the status `HELD` (the year-9999 `scheduledAt` and its two count filters are gone); migration `convert-held-avatar-jobs-to-held-status-v1` converts rows parked the old way; a held job can no longer be paused and resumed into an early release. The equivalence snapshot gained `backgroundJobs.getStats.held`. On the copy of the owner's instance the migration converted its two parked jobs; the Tasks queue lists them as waiting, the header counts leave them out, and nothing ran them.
- 2026-12-10 — Stage 9a (the plugin issues) checkpoint answered: as written. S1.P12 refuses a plain install that would downgrade; S1.P14 deletes the uncalled upgrader; S1.P15 makes the SDK 1.1.0 with the contract at 1. Standing instruction as for stage 9: commit each stage 9a row on `main` when its checks pass, push, watch CI. It covers stage 9a only; stage 10 has its own checkpoint. #575 closes when 4.17.0 is out (the README reaches npm with the release's publish), so S1.P15 lists it in parentheses.
- 2026-12-10 — S7.P6 landed; stage 9 complete. `components/document-browser/` is `components/library/`: one `LibraryBrowser` with a view (`lib/library/views.ts`: `filesView`, `projectFilesView`, `storeView`) and `useLibrarySource(view)`; Files, a Scriptorium store's page, a project's Browse All dialog, Document Mode's picker and the attachment picker's store step render it; the two wrapper components are gone; a grep-test keeps a second store browser out. Neutral: the moved browser test differs only in names, and a new test that renders the four screens also passes on the commit before the row. Coordinator's choice (spec §6 item 9 and §9): the project Files card's own list, which §5.10 turns into a compact Library list, is a visible change and goes with S7.P9; this row moved only its Browse All dialog. Other departures in spec §9 (layout memory per layout key, store lookups under `components/library/` because of the reach fence, the grep-test's picture clauses left for Phase 9). V4test click-through: Files (rows, the full file menu, Pictures tiles), the Uploads store's Scriptorium page, the project card and its Browse All dialog, and Document Mode's picker (store, Select File, New document here, a file opened); no console or server errors. The Open document button is hidden below 1026 px by an existing rule, so the picker was checked at 1400 px.
- 2026-12-10 — S7.P5 landed: a stored reference resolves only as a link id (the legacy-row branch and the unstored-row fallback are gone; a retired `files.id` still opens at the three text doors through its alias); request bodies take `linkId` / `linkIds` and a `fileId` / `fileIds` is a 400 naming the field; reference writes assert a link; `ID_FIELDS` targets are `docMountFileLink`; restore (both modes) and import leave only link ids behind (`idMaps.storedFiles`, `settleRestoredFileReferences`), which covers the finding S7.P4 carried here. Two rework rounds, the second after an independent review (one blocker, four should-fix, three minor; all fixed) and live passes. What the real-data copy showed that V4test could not: about 95% of `files` rows there record no link, so every listing that hands a row's id to a client (item pictures, the image gallery, `GET /api/v1/files`, Avatar Rolls, project files) had to answer the row's alias link, and a row in hand now reads the alias table (`linkIdsForFileRows`, `findFileRowForId`); two of these faults were already at HEAD from S7.P4 (no current-picture mark, and a delete that moved an item's current picture). Also in the row: rehydrate re-addresses a character's item pictures (planning aliases first for links pruned at archive time), a new-account restore writes aliases under the new row ids and reads only the backup's own aliases, cascade delete finds the row behind an alias-only avatar. Departure from the owner's "`linkId` only": the chat and message `save-image` bodies, an item's `save-to-store` and the Avatar Rolls path segment keep the older id, because the chat gallery still enumerates rows until Phase 9 (spec §9). Left, and to be filed: the `files/[id]` and `chat-files/[id]` deletes and the chat-upload conflict check miss an alias-only row given its link id; the exclusive-chat-image read keeps an alias-only attachment. V4test: old id and link id serve the same bytes; a `fileId` body is a 400; a message with `linkIds` stored the link id and the model described the picture; the image gallery lists links (27 of 27) and an older picture can be set as an avatar. The copy: 4,170 of 4,181 gallery pictures list by link (the other 11 have no bytes), a sample of 60 serve, 305 of 305 wardrobe items report their current picture, set-current of an older picture and set-avatar from the gallery work, 52 of 52 avatars serve, the 20 chats holding dead attachment references load, no server errors. `typecheck:tests` baseline 1338 → 1335. Release rule 4 is now in play: S7.P7 waits for a production release that contains this row (4.17.0).
- 2026-12-10 — `docs/releases/4.17.0.md` is a first draft of the release notes (`draft: true`), written at the owner's word and revised at the end of each stage. On `main` it stays uncommitted, as the release-notes brief says (`/tag-for-release` commits it), so row commits leave it out and an untracked copy in the tree is expected.
- 2026-12-10 — Owner: just before 4.17.0, run `npm update -S` across every `package.json` (`/npm-update-deps`), as its own commit after the last pre-release row. §7 says so.
- 2026-12-10 — Owner: the open plugin issues (#573 to #582, #586 to #588) are fixed before 4.17.0, since that release already carries the plugin break. They become follow-up rows of spec 1, taken as a stage of their own after stage 9, with its own checkpoint; rows and Closes cells are written at that checkpoint. A row that changes what `@quilltap/plugin-sdk` publishes bumps it by semver, and the release publishes it. The owner has republished `@quilltap/qtap-plugin-wavespeed` on contract 1 and deprecated their other external plugins.
- 2026-12-10 — Owner: release rules 3 and 4 stay as written, and the releases are numbered: 4.17.0 after stage 13, 4.18.0 with S6.P7 and S7.P7 to S7.P10, and S7.P11 in the release after 4.18.0. §7 and "Waiting on the owner" say so. Also filed, outside the queue: #598 (a `HELD` job status in place of the year-9999 `scheduledAt` for avatar refreshes held until a chat's next turn); to be done as its own commit after S7.P5.
- 2026-12-10 — S7.P4 run on a copy of one of the owner's instances (their offer; a copy on a local volume, started by the coordinator on port 3007 and stopped afterwards). Eight migrations ran in 2.5 s, none failed. `retarget-file-references-to-links-v1`: 4,234 aliases (214 recorded, 4,020 inferred, none shared), every one to a link holding the row's hash in the row's store, no link aliased twice; 7,631 references rewritten in 1.4 s; old id and link id serve the same bytes on a sample of six. The boot step finished in one pass (6 projects and 508 item pictures rewritten, no errors). Left as they are, as the spec says: 30 attachment references to rows whose bytes are gone, and one message whose `attachments` value is not JSON. The boot step's filing path still has no live run: every disk-keyed row there had no bytes. For S7.P5: after it, those 30 references answer as unknown ids; they already open nothing.
- 2026-12-10 — S7.P4 landed, after the owner's look at the diff and their word to commit and push: the permanent `doc_mount_link_aliases` table (mount index), migration `retarget-file-references-to-links-v1` (resumable; aliases first, then every main-database holder in spec 7 §5.2, one table per transaction; `idx_files_mountLinkId` created last as the finished mark), and the boot step `settleLegacyFileReferences` (waits for the migration's ledger row; files disk-keyed rows into their project's store or Quilltap Uploads `recovered/`, reusing a link that already holds the bytes; rewrites project backgrounds and item pictures through their write doors; sets `fileReferenceRetarget`). Second review by a fresh reviewer: no blocker, and no path found where a reference resolves to different bytes afterwards; ten findings fixed in one rework round (a boot step that could stay unfinished forever, bytes filed twice, a migration that could stop the boot, archived-avatar rows left behind, referenced strays skipped, `deleteMountBlob` not reading aliases, one bad alias row blocking the read, missing tests). Carried to S7.P5: an old backup or import arriving after the migration brings `files.id` references back with nothing to rewrite them; S7.P5 must cover that before it deletes the legacy-row branch. Departures (spec §9): more rows than links share a link; a twin of a recorded row shares its link and is not given a `photos/` copy; the boot step is registered in `instrumentation.ts`; the loose original of a filed row is left as a stray. V4test (all three databases backed up first), before → after: attachment references naming a `files` row 24 → 1 (the one whose bytes were already gone), chat avatars 1 → 0, 30 aliases (3 recorded, 27 inferred, none shared), each to a distinct link holding the same hash in the same store, `files` rows 33 → 33, flag `"done"`; old ids still serve bytes, thumbnails and metadata; 14 ms; no server errors. V4test ran the first version of the migration; the rework changes nothing it would redo.
- 2026-12-09 — S7.P3 landed: `lib/files/stored-file-ref.ts` is the one door from an id to a stored file (a link, else a `files` row through the link that holds its bytes); `resolveCharacterAvatar` and every dual probe in spec 7 §1 are gone behind it; every writer binds or returns the bridge's link id, and API answers and tool results carry link ids (`fileId` beside them where a row exists). The traced item held: the item-picture writer bound a `files.id` on the previous commit. One rework round: the first pass stopped serving rows whose bytes are in no store (disk-keyed rows); they are served from the row again through one fallback in the door module, which S7.P4's boot step retires. Departures (spec §9): the alias step arrives with S7.P4's table, the callers already passing `fromText`; about twenty readers outside §1 look a row up by either id (`files.findByIdOrMountLinkId`, unindexed: S7.P4's migration should add the index); the project-less upload dedupe reuses only a link in Quilltap Uploads; listings still enumerate rows; an avatar cache hit on a roll no link holds is redrawn. Filed: #597 (`DELETE /api/v1/images/[id]` with an album link id deletes nothing; older than this row). V4test: `GET /api/v1/images` lists link ids; an old `files.id` and its link id both serve bytes, thumbnail and metadata; the one row whose bytes are gone is a 404 as before; character avatars load; a fresh chat upload answered a link id, a second upload of the same bytes answered the same id, the message stored it, the row recorded it, and the model described the picture; no server errors. Not checked by hand: the avatar job, a story background, `generate_image`, item pictures and Avatar Rolls (their writer tests assert the link id).
- 2026-12-09 — S7.P2 landed: `drop-legacy-folders-table-v1` drops the table with its five indexes; the two writers (the files watcher's folder record and the story-background job's), `FoldersRepository`, the backup's `folders.json`, the export's `folder` records and the delete-all pass are gone; an older backup or export that carries folders loads and they are ignored with a debug line. Not neutral in the way the row's premise implies: tests that asserted folders were exported, restored or written were changed to assert they are not, and the single-user equivalence snapshot was regenerated because it read the repository (two folder reads, one export record and two counts removed, ids renumbered by one). Departure: the rows are not snapshotted before the drop. V4test (main database backed up first; the table held no rows): the migration ran in 3 ms, `sqlite_master` has no `folders` entry, the chat, file, project and store lists load, no server errors.
- 2026-12-09 — Stage 9 checkpoint answered: as written (S7.P4 the alias table is permanent and unrecorded links are matched by store, content, name and time; S7.P5 request bodies take `linkId` only and a `fileId` is a 400). Both migrations approved by name: `drop-legacy-folders-table-v1` (S7.P2) and `retarget-file-references-to-links-v1` (S7.P4). S7.P4 follows the runbook's Needs (S7.P3 landed, not shipped): on one build the writers produce link ids before the migration runs. Standing instruction as for stage 8: commit each stage 9 row on `main` when its checks pass, push, and watch CI; S7.P4 still stops for the owner's look at its diff.
- 2026-12-09 — S4.P8, owner: `--allow-writes` stays as it landed (twelve write tools that change only the pinned instance's own data). Not widened to `settings set`, `jobs retry` or the spec's "every write-class command".
- 2026-12-09 — S4.P8 hand check struck from "Waiting on the owner", at the owner's word. Verified instead by the coordinator: `quilltap mcp --instance V4test`, run from the checkout, answered `initialize` and `tools/list` (48 tools) and a `chats_grep` call returned a line sent that day, over hand-fed JSON-RPC on stdio. Not done: launching it from a real MCP client's configuration; the conformance test drives it with the SDK's client.
- 2026-12-09 — S8.P10 landed, in one part, and stage 8 is finished: about 260 `userId` parameters the compiler reported unused (635 occurrences of `userId: string` in `lib/` and `app/` before, 377 after) and about 110 unused `user` destructurings are gone, with the argument at every caller; a parameter whose only use was a logger field went with the field. `RestoreOptions.targetUserId`, the `enqueue*` functions, the tier-location resolvers and `ConsolePersona.defaultConnectionProfile` lose theirs. Kept: the request context's `user`, job payload fields, everything under `packages/` and `plugins/` (`ToolExecutionContext.userId` included), and the raw SQL that filters on the column (the Almanack and two reconcile steps), which stays correct while every row holds the single user's id. The equivalence snapshot is unchanged. About 170 test files changed, for call-site arguments and call positions only; three assertions that checked only that a removed id was passed were dropped. The coordinator searched for call sites still passing a user id to any of the 243 changed functions and found none. V4test: one real turn; its seven jobs completed and its three LLM-log rows carry the owner column; no server errors.
- 2026-12-09 — S8.P9 landed, in one part: `userId` is out of every owned schema, `UserOwnedBaseRepository` is gone, the owner methods are renamed per §5.7's table, and the insert builders fill the physical column for the fifteen tables of `LEGACY_OWNER_COLUMN_TABLES`. Not neutral in these ways, all following from the field leaving: about 40 test cases whose premise was a row owned by another user (expecting 404, 403, null or a skip) are deleted with the owner checks they tested; API responses for the owned entities no longer carry `userId` (noted in `API.md`); `folders.findAll()` now also sees a folder still under a retired id (folders were never re-homed). The equivalence snapshot changed in one way and was regenerated: two LLM-log statistics rows that tie on request count swap order, because the query no longer filters by owner and SQLite walks a different index. Departures: `backgroundJobs.findWindow` and LLM-log `findRecent` replace the two paged `findByUserId` reads, so `findAll` keeps meaning every row. Left for S8.P10 or a follow-up: raw SQL that still filters on the column (the Almanack's queries and two reconcile steps), which is correct while every row holds the single user's id. V4test: a tag, API key, character, connection profile, chat, file and six jobs created through the API all carry the single user's id; a new roleplay template and prompt template have a NULL owner; probes deleted afterwards. A turn (LLM-log insert) and a backup and restore were not run by hand; the integration tests cover them on a real instance.
- 2026-12-09 — S8.P8 landed: `lib/repositories/user-scoped.ts` is deleted; its 54 call sites use `getRepositories()`, and the owner stamp and the `userId` drop live on the protected `_create` / `_update` of the user-owned base, on characters, LLM logs and API keys. The equivalence snapshot is byte-identical. **Decision during the run (spec 8 §8 item 16):** the spec's claim that every caller of the scoped `memories.findByCharacterId` had loaded the character was false for backup, the replace-mode delete pass, Delete All and its preview, which read raw rows; the scoped method re-read the vault and threw for a character whose vault cannot be read. The base methods are used at all of them on purpose, so the row is not neutral for that edge: a backup, a replace-mode restore and Delete All no longer fail outright there, and `importMemories` imports onto such a character (what #202's comment and bug 240's test already claimed). Five real-SQLite suites that created rows under an invented owner now use the single user's id. V4test smoke: lists answer, a created tag is owned by the single user, a character export with memories streams.
- 2026-12-09 — S8.P7 landed: `rehome-retired-user-rows-v1` sets the owner of every row in the fourteen main owner tables and `llm_logs` to the single user (user-made templates only; `chat_settings`, `folders` and `users` left out), renaming a colliding connection profile or tag and deleting a duplicate plugin config; `migrateUserId` shares the code. T-a reproduced first. The equivalence test and its snapshot (`single-user-equivalence.integration.test.ts`) are in, generated before any other change: S8.P8 to S8.P10 must leave it unchanged. Release rule 5: S5.P8's unique-name index must depend on this migration (image and embedding profile names that clash are left for it). Departures: a re-homed default profile loses its default flag when the single user already has one; the migration is resumable; `lib/llm/connection-profile-names.ts` is placed in the core layer, with the ESLint layer rule taught to allow one file out of a higher directory. V4test (all three databases backed up first) had no stray rows, so three were seeded: a character and an LLM-log row under a retired id came home and the character is listed again; a duplicate default connection profile was renamed with " (2)" and lost its default flag, the existing default unchanged; the seeded profile was then deleted.
- 2026-12-09 — A unit-gate race fixed on the way (369371dfd): `readSourceFiles` skips a file another suite deleted between the listing and the read. That commit also carried the version files of the S6.P6 bump.
- 2026-12-09 — S6.P6 landed: row 10 (the story-background image profile) is in rule order, chat then project then the Story Backgrounds card then the default profile, resolved at use, so existing chats follow at once; the chat GET answers `inheritedSettings` for the eleven live rows and no longer `resolvedAgentModeEnabled` / `agentModeSource`; the sidebar's Inherit options name the value and its source. Spec 6 is complete except Phase 7 (S6.P7), held until after a release. V4test: on a project chat with no profile the source went default, then instance when the card was set, then project when the project was set, and back; the sidebar read "Inherit (always, from Settings)" and the like; no image was drawn. Choices: the label names the first set rung and the first character seat; agent mode shows a note under its badge.
- 2026-12-09 — S6.P5 landed: `lib/settings/chat-ladder.ts` holds the 17 rows of §5.7 and every resolver reads through it, each in the order its code used before (read from the code row by row; the spec's "today" column matched on all 17). No existing test changed. `chat-ladder-chokepoint.test.ts` holds the door, with known blind spots noted in the spec's §9. V4test smoke: a chat page loads and the agent-mode toggle resolves chat, then instance.
- 2026-12-09 — S6.P4 landed (#514 closed): the Instance Settings export carries every preference and setting key by registry class, never a state or unregistered key, with `refs` naming each profile, template, tag and character it points at; import matches by name and leaves a missing reference at its default with a warning. T-b reproduced first. V4test round trip: 31 keys exported, `timezone` and the Concierge profile's name present, no markers or pointers, re-import wrote 31 with no warnings, settings restored afterwards. Filed #590 (`memoryConsolidation.connectionProfileId` is not a declared id field).
- 2026-12-09 — S6.P3 landed: `fold-chat-settings-into-instance-settings-v1` copies the single user's row into the 25 preference keys; the reader and writer use keys; backups are format 5 without `chat-settings.json`; restore turns either archive shape into keys (T-c and T-d reproduced and fixed). `chat_settings` is frozen: release rule 3's clock starts, and S6.P7 drops the table one release later. V4test (backed up first): 14 keys before, 39 after; the row unchanged; all 37 fields of the settings GET equal the row's; a one-field PUT changed only that field. A backup archive was not made by hand. Departures: `shouldRun` is true while any preference key is absent (not only `display`); a new-account restore writes the backup's preferences for keys the instance has never saved, so a fresh instance takes them all (it kept its own defaults before, because start-up wrote a row); `listPortableInstanceSettings` withholds preference keys until S6.P4.
- 2026-12-09 — S6.P2 landed: `getInstanceSettings()` and `updateInstanceSettings(patch)` over the key registry, still stored in the `chat_settings` row; 88 call sites moved; `settings-store-chokepoint.test.ts` holds the door. Neutral except in the no-row state, which start-up never leaves: 18 existing assertions changed (5 that expected null or a skip with no row now expect defaults, 6 that used the row's user id now use `SINGLE_USER_ID`, 7 that named the old repository call), as §5.2 and §8 item 3 settle. The `data-and-jobs.md` rule landed here, not in Phase 3. A lazy synchronous `require` of the row store passed both suites and failed in the bundled server (found on V4test's live pass); it is a dynamic import now, and V4test read, wrote and restored a setting through the new door.
- 2026-12-09 — S8.P6 landed: a subprompt's id is its frontmatter `id` when valid, else its file name; create and update stamp it, duplicates are separated on every listing, and every lookup goes through the listing. T-c reproduced first. On V4test a subprompt created, then renamed through the files route, kept its id for list, read and delete; the Salon picker and the turn's LLM log were not checked by hand (the unit tests cover the resolve). Departure: the path fallback counts only when the file there resolves to the id asked for.
- 2026-12-09 — S8.P5 landed: `characters.defaultRoleplayTemplateId`, `chats.showSystemEventsOverride` and the six `users` authentication columns are dropped by three migrations, `projects.storyBackgroundsEnabled` leaves the properties schema, and the character API answers 400 for the dropped key. Departure: the chat `PUT`'s `chat` object is not strict and never named `showSystemEventsOverride`, so that key is still stripped rather than refused.
- 2026-12-09 — S8.P4 landed: the fold no longer writes a `context-summary` row, `delete-context-summary-rows-v1` deletes the stored ones, and import and restore skip them through `isRetiredChatEventType`. V4test: 1 such row before, 0 after; `message` (2,867) and `system` (738) rows and the FTS map (1,092) unchanged; backup taken first.
- 2026-12-09 — S8.P3 landed: `DEFAULT_ALLOW_ANY_CHARACTER` (`true`) is the one roster default; T-b reproduced, and on the old code the next property write did save the `false` into the file.
- 2026-12-09 — S8.P2 landed: the sample-prompts loader is deleted and `DDL.md` corrected. The `log_entries` move had already been made by S3.P7; the layer map, its baseline and the `error-message` ratchet each lose the loader's line.
- 2026-12-09 — S8.P1 landed: the chat and participant schemas are declared once. Departure: Zod 4's `.refine` gives the refined schema its own `.shape` record, so the guard test compares field schemas one by one instead of the two `.shape` objects.
- 2026-12-09 — Stage 8 checkpoint answered: as written. All six §5 questions take the spec's choice (S8.P3 open roster, S8.P5 physical drops and a 400, S6.P3 backup format 5, S6.P5 the three copied fields stay copied, S6.P6 project over the Story Backgrounds card with existing chats following, S8.P7 re-home). The four migrations (S8.P4, S8.P5, S6.P3, S8.P7) are approved by name. Standing instruction for stage 8: commit each row on `main` when its checks pass, push, watch CI.
- 2026-12-09 — S1.P10 landed; spec 1 (the plugin contract) and stage 7 complete. `quilltap plugins ls` (what the server has loaded, with state, contract and any known update), `plugins check` (asks npm again; a read) and `plugins upgrade [name] [--to <version>]` (the Upgrades button's own install call, one plugin at a time, so a failed upgrade keeps the installed version) run over the existing routes through the server client; no route action was added. Settled during the run (spec §9): the flag is `--to`, since `--version` is the global `-v`; `upgrade` needs `--write` and has a dry run (a fifth guarded write: it installs third-party code); the plugin list gains `loadErrors`, `contract` and `sdkVersion` so a plugin that is on but failed to load can be told from one that loaded. Live on V4test: the three verbs answered, a bundled plugin was refused with exit 7, `--read-only` refused the upgrade, and an upgrade to a contract-0 version failed with exit 1 and left the installed version loaded. Found, not fixed: Settings > Plugins shows a plugin that failed to load as on with no error; a failed update check reads as "up to date"; `lib/plugins/upgrader.ts` still has no production caller.
- 2026-12-09 — S4.P8 landed; spec 4 (the CLI surface) complete. `quilltap mcp --instance <name> [--allow-writes]` serves the catalogue over stdio as hand-written JSON-RPC (no runtime dependency; the SDK was already a root devDependency and drives the conformance test): 48 read tools, 60 with `--allow-writes`. Tool arguments go through the CLI's own parser and guards, the instance and its key are pinned at start, and a guarded write needs `write: true`. Settled during the run, narrower than §5.9's "every write-class command" and for the owner to widen if wanted (spec §9): over MCP a write changes the pinned instance's own data, through its stores, memories and characters, and nothing else; no tool takes a host file or folder path, changes the instance registry, themes or plugins, or fetches from the internet; `instances`, `plugins`, `memories maintain`, `db backup`, `stores sync` and `stores export` are not served. `stores write` gains `--content <text>`, and a `qtap://` address is accepted only in a store's place. A protocol line is capped at 8 MiB and 64 calls may wait. A second review by a fresh reviewer ran before landing and its findings were fixed. Private findings: see .claude/plans/. Not done: registering the server in a local MCP client (§7's hand check), left to the owner.
- 2026-12-09 — CI: the S4.P7 commit failed the coverage run on Linux (`E2BIG`: the new completion test passed 150 KB of bash as one argument). Fixed in the next commit (the checks run from a file).
- 2026-12-09 — S4.P7 landed: the bash, zsh and fish completion scripts are generated at run time from the catalogue by `lib/cli/completion.js`; the three templates are shell plumbing with the two live lookups (instance names, store names) unchanged. A completion-only `complete` hint on catalogue args and flags says what a value completes to (word lists, paths, folders), and `commands --json` leaves it out. A command's flags are offered only at that command, and hidden entries and old spellings are not offered. `completion-coverage.test.js` is replaced, as the spec says; two other tests changed only where they read the raw bash template (`completion-behavior.test.js`'s harness and one line of `tools-ops-output.test.js` now take the generated script), with no assertion changed. Not run: fish is not installed on this machine (the coverage test checks its syntax where it is), and zsh was checked with `zsh -n` only.
- 2026-12-09 — S4.P6 landed: `chats ls|show|grep|export`, `characters ls|show`, `settings get`, `jobs ls|show`, `profiles ls`, and `logs --level/--since/--until` over the rolled files; `db chats` is a hidden alias of `chats ls` and `db memories` points at `memories ls`. One rule for which chat rows a reader sees, `chatMessageVisibilitySql` (`lib/database/backends/sqlite/chat-message-visibility.ts`), whose `conversation` level is the search index's eligibility, byte for byte; the CLI gets it, the FTS plan and the server's snippet builder (`fts-snippet.ts`, moved out of the search route) through the core bundle (30 inputs). Settled during the run (spec §9): the widest level is `--all-rows`, since `--all` already lifts a list's limit; the three follow-up commands (`settings set`, `jobs retry`, `profiles test`) are hidden entries that refuse with a new exit-2 code, `NOT_AVAILABLE`; `settings get` reads the `chat_settings` row the server reads (the single user's, newest), behind one function for S6.P3 to delete. #561 is fixed for the shared character, chat and project resolvers and stays open for `db find`. Found, not fixed: `chats export --format md` is a second Markdown transcript beside the Salon's `buildMarkdownTranscript`, which cannot honour the levels; `chats show|grep|export` list every swipe variant, as the index holds them.
- 2026-12-09 — S4.P5 landed (#490 closed): `lib/cli/server-client.js` is the CLI's one door to a running server (`--server-url` or `QUILLTAP_URL`, then `--port`, then the lock's port; never a guess), with the identity check against the status endpoint; `quilltap status` and `quilltap doctor` are new; `start -o` waits for the server to answer. `memories-server.js`, `resolveServerPort` and every hand-built URL are gone. Settled during the run (spec §9): a server waiting for its passphrase is a new exit-6 code, `SERVER_LOCKED`; a ready server that reports no lock (#570) is `IDENTITY_UNCHECKED` and the call proceeds; a named instance with no lock whose address answers is `WRONG_INSTANCE`; `needsServer` is enforced where the server is first needed, so previews and dry runs run without one. Live on V4test, stopped and running on 3005: `status` and `doctor` in both states, a store scan through the lock's port, `WRONG_INSTANCE` shown for a temporary instance at `--port 3005`, exit 6 for a dead port. Found, not fixed: `doctor`'s `migrations` check warns about six migrations that a current server never records as applied (`migrations pending` lists the same six).
- 2026-12-09 — S1.P9 committed: `legacy-contract.ts`, `packages/plugin-types/` and `packages/plugin-utils/` deleted, the root dependency and every Jest, tsconfig, ESLint and knip mapping gone; an unstamped manifest is refused from any folder; CI validates every bundled plugin; a grep-test keeps the old names out. The plugin THEME refusal path, reachable only through contract 0, went with it. The owner deprecated `@quilltap/plugin-types` and `@quilltap/plugin-utils` (S1.P8 closed) and published WaveSpeed 2.0.0 on contract 1, which V4test was offered and installed. Not neutral in its tests: 3 deleted, 1 moved, the contract-0 cases and fixtures removed, as the removal forces.
- 2026-12-08 — S1.P8 part B committed (the clean break). The owner published `@quilltap/plugin-sdk` 1.0.0 (`latest`, 27 files, `zod` required peer, `openai` optional). Unstamped npm and linked plugins are refused with `CONTRACT_MISSING` and get a Not loaded card; React is no longer lent; install and the update check read each version's `quilltap` stamp from the full packument (confirmed against the registry: it carries custom fields); a stable release publishes the SDK when its version is new (dev releases never do: the coordinator narrowed the subagent's dev-tag publish after the second review, since a dev build would take a stable number for good); CI's Sample plugin job builds a scaffold against the published SDK. Filed: #576–#582. Waiting on the owner: `npm deprecate` of the two old packages; WaveSpeed needs a contract-1 rebuild.

- 2026-12-08 — S1.P8 part A committed (the row stays open): `@quilltap/plugin-sdk` 1.0.0 is ready for the owner's first `npm publish`. It builds with the root's tools (`tsup` a root devDependency) and has no `node_modules` of its own — a local install gave the in-tree SDK source a second `openai`/`zod` and broke the plugin type-check — guarded by `scripts/check-no-local-deps.mjs` in its `prebuild` and in `npm run lint`; `prepack` builds and runs `check-package.mjs`. The packed tarball (27 files) passed a scaffolded plugin's build, tests, typecheck and `plugins validate` for all five kinds. Filed: #575 (the README names CLI commands that ship with 4.17). Next: the owner publishes; then part B.
- 2026-12-08 — S1.P7 landed: `quilltap plugins create | validate | link | unlink` (catalogue entries with effect classes; `link --force` destructive), the kit's code in `lib/cli-core/plugins/` bundled as a second entry of the core generator (`plugin-kit.generated.js`), `validate` lending the SDK from the plugin's own `node_modules`, and the server's `reload` action. Live: a scaffold built, tested, validated, and linked into running V4test, which reloaded it. Filed: #573, #574.
- 2026-12-08 — S4.P4 landed: the command tree (`start`, `lock`, `db sql|tables|count|repl`, `stores` with `stores sync`, `characters`, `dev`), hidden aliases with notices through 4.18.x (`docs` a permanent alias), effect classes and the guards (`--write`, `--dry-run`, `--read-only`/`QUILLTAP_READONLY`, `--no-input`), and the raw-SQL dry run in a rolled-back transaction (ATTACH, DETACH and VACUUM never previewed, judged from the compiled program). Server strings name the new spellings. Second review: no write lost protection; its findings fixed before landing. Owner: `stores sync` and `memories maintain` stay unguarded, as specced.
- 2026-12-08 — Owner: every finding a row leaves unfixed is filed as an issue (security findings stay in .claude/plans/). Filed now from today's rows: #564–#571 (`db optimize` exit status, `memories find --in` help, `themes registry keygen`/`sign` instance, restore-key's pepper prompt, `memory-diff` stderr colours, route header comments, the status endpoint's `lock: null` after HMR, the missing Phase 7 hand-twin rows); `logs`' hint was already #533.
- 2026-12-08 — S4.P3 landed after the owner's look at the diff: one `--json` envelope (`ok`, `command`, `instance`, `data`, `page`, `warnings` or `error`) and one exit-code table for every CLI command, all output through `lib/cli/output.js`; lists page with `--limit`/`--offset`/`--all`, default 50; `docs status` and `memories status` summarise without a filter (coordinator's detail decisions inside the spec's rule); `commands --json` publishes the exit codes and 82 output schemas. A second review compared 45 commands' JSON with HEAD's; four regressions it and the live pass found (large tables, prompts without their warning, `docs read` buffering, EPIPE traces) were fixed before landing. Release rule 1 is satisfied; the owner's wider hold stands. Found, not fixed: `db optimize` exits 0 on a failed step; `memories find --in` help; `themes registry keygen`/`sign` resolve an unused instance; restore-key's prompt text off a terminal. Filed with the other open findings (owner, 2026-12-08: every finding left unfixed is filed): #564–#571.
- 2026-12-08 — S4.P2 landed after the owner's look at the diff: one catalogue (`packages/quilltap/lib/cli/catalogue/`, 94 entries), one parser (`args.js`) and one dispatcher (`dispatch.js`) replace the twelve parsers and bin's dispatch; help is generated; `start`, `help` and `commands` are new. Breaking: command flags after the command words, usage errors exit 2, ignored input refused. Every documented example reaches its module with the arguments the old parsers gave (fixture from `HEAD`). Second review: nothing blocking; its seven low findings fixed before landing. Release rule 1 now holds (no release until S4.P3), inside the owner's wider hold.
- 2026-12-08 — Owner: S6.P7, S7.P7 and S7.P11 are held until after the release; the queue takes every other row first, and those three follow once a release containing their `shipped` needs is out. No interim release.
- 2026-12-08 — Owner: ideally no release at all until the whole refactor has landed. Recorded under "Waiting on the owner" with the three rows whose Needs require a release in between (S6.P7, S7.P7, S7.P11); the question comes back when the first of them is next.
- 2026-12-08 — Release rule 2 answered ahead of S4.P2 (owner): the next release waits for S1.P8, so the CLI's break (S4.P2–S4.P4) and the plugin SDK's break ship together with one upgrade note; that release's CHANGELOG says at the top that third-party plugins must be rebuilt. No release is cut from `main` until S1.P8 has landed.
- 2026-12-08 — Stage 7 checkpoint answered: as written (S4.P2 flags after command words, usage errors exit 2; S4.P3 one envelope with command and instance, one default limit of 50, text cut at 2,000; S4.P4 the guards as specced, hidden aliases through 4.18.x; S1.P8 React no longer lent, old-package plugins stop loading; S4.P5 no port guessed; S4.P6 character-authored lines by default; S4.P8 no destructive commands over MCP). Standing instruction as for stages 5 and 6: commit each stage 7 row on `main` when its checks pass, push, and watch CI; S4.P2 and S4.P3 still stop for the owner's look at their diffs.
- 2026-12-08 — S3.P9 landed; stage 6 complete. `lib/startup/dbkey-file.ts` (read, write, wrap, unwrap, rewrap) and `lib/characters/archive-format.ts` (the archive bundle's format and crypto) are shared by the server and the CLI through the core bundle (21 inputs, 26 KB); `dbkey.js` is a thin wrapper and the CLI's `tryDecryptArchiveBundle` calls the core. The four gate tests are unedited. Found: the key file is still written in place, not atomically; `restore-key` on a corrupt key file stops with a raw JSON error. Both filed on the owner's word: #562, #563.
- 2026-12-08 — S3.P9 decision (owner): the shared key-file core takes the server's strict unwrap for both sides (a 16-byte GCM tag and the pepper-hash check); a wrong passphrase or damaged key file gives one CLI message. The row is otherwise behaviour-neutral; the coordinator settled the rest (the CLI's read contract kept, the legacy strip in `patchDbKeyFileVersion`, the core's archive errors on damaged bundles). Private findings: see .claude/plans/.
- 2026-12-08 — S3.P8 landed after the owner's look at the diff: `instance-lock-core.ts` holds the lock records, `decideLockClaim`, the file primitives and the claim mutex for both sides; `instance-lock.ts` keeps the server's lifecycle and re-exports the core; the CLI reaches it through the core bundle (18 inputs, 20 KB), and `assessLockRecord` is an adapter over `decideLockClaim` keeping the CLI's wording. The six lock gate files are unedited. Where the two copies differed, the core takes the CLI's tolerance of a missing history and the server's stricter read-back on a filesystem without hard links; a second review found no behaviour change (72,000-input comparison of the old and new verdicts). Private findings: see .claude/plans/.
- 2026-12-08 — S3.P7 landed: `db schema` lists each database's tables from `sqlite_master` and finds a table by looking in main, the LLM logs and the mount index in turn; `DB_DOMAINS`, `TABLE_DB` and `openDbForTable` are gone, and `--json` gives `{ databases }` (the stage 6 answer: no domain groups). `DDL.md` moved `log_entries` under the LLM logs schema.
- 2026-12-08 — S3.P6 landed (#506): one instance resolver, `resolveInstanceRoot` in `lib/paths/instance-root.ts` (in the core bundle, now 17 inputs, 11 KB), behind the CLI's `resolveDataDirAndPassphrase`; `~` in `QUILLTAP_DATA_DIR` resolves under `$HOME` as on the server; a registered default that cannot be used (unknown, or its folder gone) prints one warning and falls back, per the stage 6 answer; inside Docker the CLI ignores `QUILLTAP_DATA_DIR`; `restore-key` needs an explicit target. `platform-paths.js` is gone. Server behaviour unchanged (the `lib/paths` tests pass unedited).
- 2026-12-08 — S3.P5 landed (#504, #509, #510): the CLI finds stores with the server's `matchStoreRef` (one `findStore`), prints addresses with `formatDocStoreUri` (a store named Project, General or Self prints its id), and computes the stale-chat window from the `dataRetention` setting with `staleChatDaysFromSetting` (new `lib/background-jobs/maintenance/retention-windows.ts`); `maintenance status --json` gains `staleChatDays`. The core bundle has 15 pure inputs (8.9 KB). `qtap-uri.js` and `findMountByFormerName` are gone. Found, not fixed: the CLI's character and project lookups still use ASCII-only `LOWER`, the #510 bug for characters; filed on the owner's word as #561.
- 2026-12-08 — S3.P4 landed (#503): `packages/quilltap/lib/cli-core.generated.js` (4.5 KB, nine inputs held exact by `inputs.json`, checked in `npm run lint`) gives the CLI the server's `prepareConnection`; the LLM-logs connection now registers REGEXP, so `db --llm-logs` REGEXP queries work. `prepareConnection` takes an explicit pepper; `text-codec.js` and `memory-diff-command.js`'s own key pragma are gone. `lib/cli-core/index.ts` is placed in orchestration by a path rule (it will re-export from `lib/background-jobs` and `lib/startup` in later phases). Spec conflict from S1.P4 settled: the instance-core §8 item now says `lib/cli-core/` holds the core entry and the plugin kit's shared code under `plugins/`.
- 2026-12-08 — S9.P6 landed: `buildApiSchema(version)` in the contract, `GET /api/v1/system/api-schema` (context-free, like `status`), and `scripts/generate-api-reference.ts`, whose `--check` in `npm run lint` holds the generated region of `API.md` current and refuses hand-written `API.md` or `help/*.md` text naming a path, verb or action the registry lacks. `API.md` went from 8,980 lines to 3,932: the hand-written per-endpoint listings are gone (the stage 6 answer), with prose the tables cannot carry kept as "Notes by resource"; old prose that was wrong was corrected or dropped (spec §9).
- 2026-12-08 — S9.P5 landed: every registry operation (916 on 170 routes) has a `summary` and an `effect`; the nine §4 actions are `agentOnly`; 15 SSE and 14 byte-serving operations declare `returns`; 20 resources carry a `houseName`; 162 body schemas and 79 query schemas are declared, with the Zod constants that could move now in `lib/api/contract/schemas/` (33 files) and those that depend on a module above the data layer left in place (spec §9 lists them). Behavior-neutral; the query-drift test is in. `lib/chat/patch-chat.ts` imports the chat schemas from the contract under one `eslint-disable-next-line` that cites #554, and its two old `app/` baseline entries are gone; the fix for #554 should remove that suppression. Found on the way and filed on the owner's word: #556–#560.
- 2026-12-08 — S9.P4 landed: `GET /api/v1/system/status` (context-free, `no-store`; `service`, `version`, `uptimeSeconds`, `ready`, `locked`, `lock`), with `getInstanceLockOwnership()` in `instance-lock.ts`. `locked` reads `startupState.getPepperState()`, the `.dbkey` state (the spec named the legacy pepper vault's). For spec 4 §5.6: a server that booted locked answers `locked: true, lock: null` until it is unlocked, because start-up claims the instance lock only after the unlock, so the CLI should treat that pair as its own outcome rather than retrying for a lock.
- 2026-12-08 — S9.P3 landed (#521): the API registry in `lib/api/contract/` (169 routes, 385 verbs, 580 actions, 46 resource files and nine families); the dispatch primitives are typed by it, and the context wrappers refuse an undeclared `?action=` with a 400 before the start-up wait and the 423. 114 dispatch calls take their verb's entry and 59 empty-table calls are gone; a ninth bare route (`system/plugins`, off the context wrapper since S1.P1) uses the new `createContextFreeHandler`. A client-caller audit found every action a client sends already declared.
- 2026-12-08 — S2.P6 Docker check done, at `79a8d96af` (all 17 plugins on contract 1): both images built from a clean export and started on scratch data; each loaded 17 of 17 plugins with no errors. Found on the way: the full `Dockerfile` could not build since S1.P5, because `.dockerignore` excluded `packages/plugin-sdk`, which the host and the plugin build compile from; fixed by re-including it. Release images (`Dockerfile.ci`, prebuilt on the runner) were not affected. Filed on the owner's word: #555 (image downloads keep bytes a server compressed anyway).
- 2026-12-08 — Stage 6 checkpoint answered: as written (S9.P6 deletes the hand listings once the generated region lands; S3.P6 warns, then falls back, and ignores `QUILLTAP_DATA_DIR` in Docker; S3.P7 drops the domain groups). Standing instruction as for stage 5: commit each stage 6 row on `main` when its checks pass, push, and watch CI; S3.P8 still stops for the owner's look at its diff. Filed on the owner's word: #554 (the ESLint layer rule's `allowedInside` exceptions never apply under a forbidden parent), found in S1.P6.
- 2026-12-08 — S2.P11 landed; spec 2 (first-party plugins) complete. Google's provider talks to Gemini over `fetch` (`gemini-api.ts`), with `readServerSentEvents` in `/runtime`; `@google/genai` and 30 packages only it used leave the root, and Google's bundle goes from 1.9 MB to 73 KB. Phase 10's fixtures were SDK-object level, so wire-level fixtures were recorded from the real SDK first; the five paths §5.10 names replayed identically, but a sixth, automatic continuation (`CONTINUATION` with a `continuationToken`), did not. Owner, 2026-12-08: port it (spec §8 item 3); with `gemini-continuation.ts` all 47 cases replay as the SDK recorded them. #544 and #545 are reproduced as they were.
- 2026-12-08 — S2.P10 landed: OpenAI, Grok, OpenRouter, Anthropic and Google on contract 1 with `defineProvider`; OpenAI and Grok through `openAIClient` (no plugin bundles `openai`); the shared embedding client for OpenAI and OpenRouter, whose manifest gains `EMBEDDING_PROVIDER`; Google, Grok and Z.AI give `image.getOptionsSchema` (the hand-written panel stays for the profile-kernel spec); the legacy build mode and its paths are gone, so all 17 bundled plugins are contract 1. Parity: 135 recorded stream cases and the five tool-hook sets replay unchanged except the nameless-call cases (§8). Flagged `n`, but existing tests changed for the differences §8 and the phase name (the budget table, nameless calls, the shared embedding client, URL-only images now downloaded, the build without legacy mode), as in S2.P8. `jest.config.ts` keeps the plugin-types and plugin-utils mappings for the frozen packages' own tests until spec 1 Phase 9. Found, left in the fixtures as they were: several stream-handling gaps in OpenAI/Grok (Responses API), Google, Anthropic and OpenRouter, and Google's negative prompt never sent (spec §9 lists them); filed on the owner's word as #541–#553.
- 2026-12-08 — S2.P9 landed after the owner's look at the diff: one OpenAI-style stream loop in `/openai-compatible` (`OpenAICompatibleProvider`, `openAIClient`) and `normalizeCacheUsage`, `createOpenAIStyleEmbeddingProvider`, `downloadImage` and `toModerationRejection` in `/runtime`; OpenAI-compatible, DeepSeek, NanoGPT and Z.AI moved onto them, with `openai` no longer vendored into their bundles. Parity held against streams recorded before the move (61/61 old, 57/57 new bundles). The one intended change: a nameless streamed tool call is dropped, so a turn with only such a call ends empty and takes the empty-reply retry (the spec said no user-visible change; corrected in the CHANGELOG). Left as they were, owner may revisit: OpenAI-compatible still reports no finish reason on every turn (filed as #540 on the owner's word, to be fixed later); image downloads ask for `identity` and safeFetch never decompresses, so a server that gzips anyway would store bad bytes.
- 2026-12-08 — S2.P8 landed: `defineProvider` in `/runtime` fills in a provider's key check, model list and tool hooks; llama.cpp and Ollama moved onto it and declare `runsLocally: true`. Ollama's embedding request takes the table's 120 s (it had Phase 2's interim 300 s), under the stage 5 answer on the budgets. `callSignal` gains an override that can only shorten (llama.cpp's 10 s metadata limit). The coordinator applied the design-forced test edits, among them the S2.P6 budget guard, which now lets a chat call keep the turn's own budget (`buildRequestAbortSignal(params)`) and still flags the interim bound. Found, left: `help/api-keys-settings.md` says key tests stop after five minutes, untrue for the local providers before this row.
- 2026-12-08 — S2.P7 landed: `safeFetch` is a host service (`hostFetch` in `/runtime`, `createTestHost({ safeFetch })`); curl runs every request through it and lost its own address checks; MCP is on contract 1, prefixes around every reserved name with `isReservedToolName`, and closes its servers in `dispose()`. The coordinator applied five design-forced test edits (curl's tests onto the test host; `curl-pinned-fetch.test.ts` deleted as §7 says; the host-services key count; the `/runtime` snapshot). Departure: an MCP tool reserved even with its server prefix is left out with a warning.
- 2026-12-07 — S2.P6 landed: the owner ran the desktop shell on the tarball and every plugin loaded, the four moved ones at 4.17.0; the Docker check is deferred (§9).
- 2026-12-07 — S2.P6 built: contract-1 mode in the plugin build; Default System Prompts, built-in embeddings, Brave and Serper on `@quilltap/plugin-sdk` and `/runtime` (stamped `contract: 1`); `/runtime` gains the call-budget table, `defineSearchProvider` and `formatSearchResults`; `openai` traced into the standalone tree. The coordinator made seven test edits the design forced (the deleted `colors` field in the Brave and Serper tests; the 15 s and 30 s budgets in `metadata-fetch-timeouts`; the SDK entries in `plugin-build`'s tsconfig check) and corrected Default System Prompts' `promptCount` (21 → 22). Tarball check: all 17 plugins load from the tarball's `server.js`, the four through the lent `_sdk`. Waiting on the owner: the Electron shell run on the tarball, and the Docker check (the daemon was not running).
- 2026-12-07 — S1.P6 landed: a plugin tool with a reserved name is dropped and shown in red on its card; `isReservedToolName` is a host service exposed through `/runtime`; `classifyFallbackTrigger` reads `PLUGIN_ERROR_CODES` first; the five typed error classes are gone. The list lives in `lib/constants/reserved-tool-names.ts` (core), not `lib/tools/`, for the layer rules. No bundled or published plugin tool collides; an MCP server tool with one of the 68 names MCP does not yet rename around is now refused (S2.P7 moves MCP onto the check). Found: an ESLint `allowedInside` defect (§9).
- 2026-12-07 — S1.P5 landed: `packages/plugin-sdk/` (1.0.0, unpublished until S1.P8) and its committed host copy `plugins/dist/_sdk/`; the host is on contract 1, with `ProviderPlugin` reshaped into `text`/`image`/`embedding` parts and old flat plugins wrapped by `legacy-contract.ts`; `lib/plugins/interfaces/` deleted; #479 and #480 fixed in source. The reshape reached more direct readers than §5.3's five (three routes, `model-management.ts`, `model-context-data.ts`, `tool-executor.ts`). Fixture edits the reshape forced, approved by the coordinator: `tool-registry`, `model-management`, `provider-availability`, three registry tests, and a `colors` assertion dropped. V4test: 18 of 18 plugins, 0 errors; derived capabilities as before (the npm WaveSpeed plugin through the legacy adapter); OpenRouter lists 462 models; a test message to OpenAI gpt-5 answered.
- 2026-12-07 — S5.P4 landed: `components/providers/ProviderIcon.tsx` (`ProviderIcon`, `ProviderBadge`) on every badge surface; the host tables and `.qt-badge-provider-*` rules are gone; the host reads plugin `colors` nowhere (grep-test). Accepted departures: `GET /api/v1/providers` drops the unread `colors` field (S1.P5 deletes the field anyway); two wizard tests render inside a QueryClient now that the tiles read the catalogue (no assertion changed). Until S5.P5 resolves legacy names, `GOOGLE_IMAGEN` rows show the raw name. V4test: image profile list shows icon-and-name pills.
- 2026-12-07 — S2.P4 landed: `@openrouter/sdk` out of the tree (OpenRouter bundle 2.1 MB → 70 KB); model lists, key checks and embeddings are bounded `fetch` calls at the interim 300 s, no retries; the host's keyed price fetch uses its 3 s limit. Dead MCP and Ollama code removed. V4test pass with a real key: 462 chat models and 42 embedding models listed. Two bugs found and filed on the owner's word: #538 (OpenRouter image model discovery), #539 (a failed OpenRouter price fetch is not retried).
- 2026-12-07 — S2.P3 landed (the owner deleted the local plugin `node_modules` first). Bundled plugins take the host version (4.17.0); vendor SDKs are root devDependencies; lint runs `build-plugins --check`. The first V4test pass caught 16 plugins failing in the job child: under tsx (root `allowJs`), requiring a plugin's `index.js` loaded the sibling `index.ts`, which only worked while per-plugin `node_modules` existed. `load-module.ts` now returns the manifest's main file when tsx resolves it to TypeScript; a forked-tsx regression test covers it. Second V4test pass: 18 of 18, 0 errors. Three version tests the spec did not name (Brave, llama.cpp, MCP) now compare manifests with the host version. Six plugin READMEs still say `npm install <sdk>@latest` (fix on touch).
- 2026-12-07 — S2.P5 landed: `lib/text/stop-words.ts` (`QUERY_STOP_WORDS`, the plugin's 126 words) for fallback search and text recall; `lib/text` joins the core layer. Owner signed off on recapturing the recall probe fixture's slot O4 ("they" no longer counts; text scores rise, rows 6 and 7 swap), committed on its own right after the row.
- 2026-12-07 — S1.P4 landed: `lib/plugins/loader.ts` and `lib/cli-core/plugins/load-module.ts`; every change goes through `reloadPlugins()`; the `<cwd>/plugins/` scan is gone; `cli-core` joins the core layer. The job child hears reloads through a listener. Left for S1.P5: `LoadedPlugin.source` still admits the retired `'git'`/`'manual'` (three test fixtures use `'manual'`). Spec conflict for S3.P4: what `lib/cli-core/` holds. V4test pass: 18 of 18 plugins loaded, 0 errors; Serper toggled off and on through the API, and the job child reloaded each time.
- 2026-12-07 — Stage 5 checkpoint answered: as written (S2.P3 plugins take the host's version; S1.P5 reshapes now; S1.P6, S2.P6's budgets and S2.P9 as specced). Standing instruction: commit each stage 5 row on `main` when its checks pass, push, and watch CI; S2.P9 still stops for the owner's look at its diff. Bug filed on the owner's word: #537 (folder names lose `..`).
- 2026-12-07 — S11.P11 landed; stage 4 complete. `utility-chokepoints.test.ts` holds 16 blocks (three §7 rows split in two: keyed-lock/single-flight, cache/cache-ttl, atomic-write/temp names); the error-message block is tolerant at 1,666 sites in 669 files until the codemod batches (S11.P12). Two model-text cuts missed by S11.P6 sit on the truncate baseline (librarian announcement, Atlas entry block), fix-on-touch.
- 2026-12-07 — S11.P10 landed: the seven private error copies deleted; `getErrorMessage` reads a plain object's `message`; `toError` added; `sleepSync` no longer spins; `validateFolderPath` refuses only a `..` segment. The refusal classifier now sees `String()` text for a thrown number or array (no real provider throws those). Found: `normalizeFolderPath` strips `..` from folder names (§9, to file).
- 2026-12-07 — S11.P9 landed: nine slug sites and the identity folds; ASCII output pinned against the old code. The wardrobe slug (a lookup) keeps its exact output. `slugify` gained three options to keep each site's ASCII output. Left: `lib/research/text.ts`'s private search fold.
- 2026-12-07 — S11.P8 landed, with a change to §5.6 (settled 12 amended during the run): `jsonrepair` turns prose into strings and lists, so the `repaired` stage runs only on text that starts with `{` or `[` with nothing after its outermost value, and keeps only objects and arrays. The tool-call parser uses a tool-call mode that keeps its old reading exactly. The dangerous-content classifier reads only complete replies (`strict`/`escaped`), so a truncated verdict still fails safe.
- 2026-12-07 — S11.P7 landed: 26 files, no test pinned a cut.
- 2026-12-07 — S11.P6 landed. The cut-then-`...` sites move with caps unchanged (settled 10: the ellipsis counts in the cap), so their kept text is three characters shorter, not one as §6 assumed. The wizard and AI-import `getSnippet` progress text goes to S11.P7.
- 2026-12-07 — S11.P5 landed: eight write sites on `writeFileAtomic` / `writeFileAtomicSync`. Crash behaviour only: the plugin registry and the other in-place writers can no longer be left truncated.
- 2026-12-07 — S11.P4 landed. Seven bounded caches (the theme-draft font-facts cache was missed by the audit); FIFO and clear-when-full caches are now LRU. Struck: `ensureHelpDocsSynced` stays module-level (a once-and-keep memo, not a single-flight). The four llm single-flight modules' entry maps stay hand-rolled (fix-on-touch); S11.P11's cache gate lists them.
- 2026-12-07 — S11.P3 landed: ten copies (the plugin install queue arrived after the count). The storyteller round lock's copy left a derived promise unhandled, so a failed round write crashed the server through `handleUnhandledRejection`; moving it onto the helper fixes that inside the row (regression case in `keyed-lock.test.ts`, which fails on the old pattern). Not neutral in that one failure path.
- 2026-12-07 — S11.P2 landed: 48 of the spec's 49 lines, plus 8 lines (4 files) that use other field names (`groupName`, `mountPointName`, workbench destinations, the New Chat picker). S11.P11's title-sort gate must widen its pattern to `\w*(name|title|label)\w*` to see them. Left: `ApiKeyModal`'s provider names (shipped by the code).
- 2026-12-07 — S14.P6 landed. `node-fetch`, `ts-node` and `@types/adm-zip` removed; the Google plugin keeps its own bundled `node-fetch`.
- 2026-12-07 — Stage 4 checkpoint answered: as written (S14.P6 deletes all seven scripts; S11.P2 includes character names). Standing instruction: commit each stage 4 row on `main` when its checks pass, push, and watch CI. Bugs filed on the owner's word: #533 (`logs` default hint), #534 (`archives --json` text), #535 (`themes` global flags), #536 (picker's "General" label).
- 2026-12-07 — S6.P1 landed; stage 3 complete. `characterLog` is a plain key until Phase 2 gives keys classes. A pre-4.17 queued payload's `retentionDays` now governs the LLM logs only. V4test pass: the card sits after Data Retention; 7 saved through the card, 4000 refused with 400, reset to 0. Found on the way: `DDL.md` says `log_entries` is not in logical backups (backups do carry it); the Almanack's settings ledger omits `characterLog`.
- 2026-12-07 — S7.P1 landed. Left for a later wording phase: the attach-from-library picker's source label still says **General** for Quilltap Uploads.
- 2026-12-07 — S11.P1 landed.
- 2026-12-07 — S5.P2 landed. Decision 5 kept, mechanism corrected during the run: for connection profiles the planner (unique name index vs `userId` index, stats, row width) decides which default `findDefault` returns, so the migration runs `findDefault`'s own query instead of keeping the lowest rowid. V4test pass: two doubled defaults seeded, the migration cleared 2 and kept the rows `findDefault` returned before.
- 2026-12-07 — S5.P1 landed. Enum names kept (definitions opened); PUT checks the provider only when the body names one, so a profile whose plugin was removed stays editable.
- 2026-12-07 — S3.P2 landed. `validate` and `create` no longer resolve an instance (they work on given paths). Found on the way, not fixed: `themes` rejects leading global `--passphrase` / `-p` flags (CLI-surface spec).
- 2026-12-07 — S9.P2 landed.
- 2026-12-07 — S9.P1 landed; #524 (traced) reproduced. The spec's "user and character lines" corrected: the kept query matches staff announcements too.
- 2026-12-07 — Follow-up: S5.P3's commit went out with one unit failure the gate had reported (a flaky S10.P1 test whose cleanup raced the log transport creating its directory); fixed in the next commit. The job now checks every gate result before committing.
- 2026-12-07 — S5.P3 landed.
- 2026-12-07 — S3.P3 landed; its two-version hand check waits for a release.
- 2026-12-07 — S12.P3 landed.
- 2026-12-07 — CI: with the type-check and focus fixes in, the coverage run on `main` still failed: the Jest parent ran out of its 8 GB heap merging coverage at the end. Raised to 12 GB (`test:coverage`, with the workflow comment); sharding is the next step if it recurs.
- 2026-12-07 — S12.P1 landed (#519 part-fixed; closes at S12.P4).
- 2026-12-07 — S1.P3 landed, with the fix for two CI failures on `main` (an environment-dependent `typecheck:tests` count; a focus race in confirmations under coverage). From here the owner asked the job to push `main` after each commit and watch CI.
- 2026-12-07 — S1.P2 landed.
- 2026-12-07 — S2.P2 landed (#484 part-fixed; closes at S2.P4).
- 2026-12-07 — S2.P1 landed.
- 2026-12-07 — S4.P1 landed.
- 2026-12-07 — Stage 3 checkpoint answered: as written. Every §5 choice in the stage kept (S4.P1, S1.P3, S12.P1, S12.P3, S3.P3, S5.P3, S9.P1, S5.P2, S6.P1); S5.P2's migration approved by name. Standing instruction: commit each stage 3 row on `main` when its checks pass. Live passes: the owner asked not to be consulted; when the owner's dev server holds this checkout, the pass is deferred and batched, never forced (the job never stops the owner's server).
- 2026-12-07 — S10.P2 landed. Stage 2 complete. From here a row that adds a top-level `lib/` entry gives it a layer in `architecture/layers.json`.
- 2026-12-07 — S14.P5 landed.
- 2026-12-07 — S14.P4 landed; baseline 1,394 errors in 260 files. From here a row's gate includes `npm run typecheck:tests`.
- 2026-12-07 — S14.P3 landed (43 grep-tests moved; one more than §4 listed).
- 2026-12-07 — S14.P2 landed; release rule 6 now in play. The S14.P1 docs-only CI check passed on throwaway PR #532 (closed unmerged). Closing comments and Fix sites added to the eight issues the owner's push closed (#474, #475, #477, #502, #516, #526, #529, #530), at the owner's word.
- 2026-12-07 — S14.P1 landed. CI proof on throwaway PR #531 (closed unmerged). `plugins/` added to the docs-only exclusion during the run.
- 2026-12-07 — Stage 2 checkpoint answered, with three changes: S14.P1, docs-only pull requests skip the suites; S14.P2, `tag-release.sh` stays (`build:package` and `build-quilltap-package.ts` still go); S14.P4, the test type-check is its own command, not in `npm run lint`. Gates spec §5.1, §5.3, §5.7, §5.9, §6 and §8 rewritten; S10.P2 as written. Standing instruction: commit each stage 2 row on `main` when its checks pass. The job may push a throwaway branch and open and close S14.P1's proof pull request.
- 2026-12-07 — S10.P1 landed. Stage 1 complete. Its commit also steadies two S13.P1 focus assertions that raced under load (test-only).
- 2026-12-07 — S13.P1 landed.
- 2026-12-07 — S3.P1 landed. The S1.P1 live round trip was run on V4test with `@quilltap/qtap-plugin-wavespeed` (the owner named it); it passed.
- 2026-12-07 — S1.P1 landed.
- 2026-12-07 — Stage 1 checkpoint answered: as written. S1.P1 removes `PLUGIN_AUTO_UPDATE` with no replacement; S13.P1 keeps the spec's `dirty` behaviour (outside click ignored, Escape and × ask, Cancel does not). Standing instruction: commit each Stage 1 row on `main` when its checks pass.
