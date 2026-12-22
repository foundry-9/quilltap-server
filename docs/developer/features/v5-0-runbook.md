# Quilltap 5.0: the runbook

**Status:** Proposed 2026-12-21, written against `HEAD` = 1d9cf53c1 (4.21.0-dev.15). Started 2026-12-21; the ledger in [§4](#4-the-queue) says what has landed.

This is the order in which the [5.0 set](v5-0.md) is carried out. The four specs hold 54 phases and lanes; here they are one queue with three opening rows, each row with what it needs and where it stops for the owner. This file is also the ledger: a row is marked here when it lands. How the job runs (briefing a subtask, starting a lane, checking work, when it stops and asks) is in the [`/port-5-0`](../../../.claude/commands/port-5-0.md) command.

## 1. Starting the job

In a session opened on this repository, run `/port-5-0`. It reads this file, finds the first open row, and posts the checkpoint for that row's stage: the rows it is about to run, the choices that come due in them, and the stops inside. Nothing changes until the owner answers. `/port-5-0 status` reports where the queue stands and changes nothing.

Stages 0 to 3 are one coordinator working one row at a time on `main`, handing each row to a subagent and checking what comes back. Stage 4 is different: the coordinator starts cloud sessions, one per lane, each of which opens a pull request; the coordinator checks each pull request and the owner merges it. A session can end at any point; the next `/port-5-0` resumes from this ledger.

## 2. Reading the queue

**A row is one phase of one spec, or one lane.**

| Prefix | Spec |
|---|---|
| R | this runbook (the opening rows) |
| V | [The server leaves Next.js](v5-0-server.md) |
| A | [The Angular app](v5-0-angular.md) |
| L | [The surfaces](v5-0-surfaces.md) |
| C | [Cutover](v5-0-cutover.md) |

**The order rule.** The next row is the first row, reading down the queue, that is not done and whose Needs are all done. A row that is waiting on the owner is passed over and picked up when its wait ends. In stage 4, every lane whose Needs are done may run, up to the limit in [§5](#5-the-lanes-in-groups).

**Flags.**

| Flag | Meaning |
|---|---|
| `B` | Changes what a user, an API caller, a plugin author or someone running the server sees. It needs its changelog entry and, where a user sees it, help pages. |
| `n` | Behaviour-neutral. The proof is the existing tests passing unedited, except where the phase names the tests it re-points. |
| `H` | Has a step only the owner can take ([§6](#6-steps-only-the-owner-can-take)). |
| `R` | Tied to a release. |
| `!` | High risk, by the spec's own account. It gets a second review and the owner's look at the diff before it lands. |
| `PR` | Lands as a pull request from a cloud session, merged by the owner. |

**Done** is blank, or the date and the commit or pull request.

## 3. The stages

| # | Stage | Rows | Where it runs | Stops inside, besides the checkpoint and the commits |
|---|---|---|---|---|
| 0 | Opening | R0.1–R0.3 | `main` | the version change is the owner's commit |
| 1 | The server leaves Next | V1–V4 | `main` | two high-risk rows (V3, V4) |
| 2 | Vite, the package, Jest | V5–V8 | `main` | a spike that picks the dev mechanism (V5); a desktop-shell run (V6) |
| 3 | The Angular foundation | A1–A8 | `main`, or pull requests beside stage 2 | one high-risk row (A7) |
| 4 | The surfaces | L1–L32 | cloud sessions, one pull request each | the owner merges every pull request; a real conversation in the Angular Salon before L3 merges |
| 5 | Cutover | C1–C6 | `main` | the audit's three owner steps; the owner's word before the deletion; the release |

Stage 3 needs only V4. It may start as soon as stage 1 is done and run beside stage 2, as pull requests from cloud sessions, if the owner wants the time. Two jobs must not write the same files: stage 2 owns `server/`, `scripts/`, the build and Jest configuration; stage 3 owns `web/`, `angular.json` and the gates. `package.json` and `package-lock.json` are touched by both; the second to land rebases.

## 4. The queue

### Stage 0 — Opening

| Row | What | Needs | Flags | Done |
|---|---|---|---|---|
| R0.1 | **The version.** `scripts/update_version.sh --set 5.0.0-dev.0`; the changelog's section heading becomes `5.0-dev` with the 4.21-dev entries kept under it. The first commit of the port. | — | `H` | 2026-12-21, d53551c42 |
| R0.2 | **The freeze.** D16 becomes a rule in CLAUDE.md ("Rules for every task") and `docs/developer/rules/frontend.md`. [§9](#9-the-react-drift-list) opens. A check in `npm run lint` (`scripts/check-react-freeze.mjs`) fails when the working tree or the last commit touches `components/`, `hooks/`, `lib/hooks/` or non-API `app/` without a new line in §9. (The roadmap and #710's spec were updated when this set was written.) | R0.1 | `B` | 2026-12-21, 1b08d2c0b |
| R0.3 | **The donor.** `scripts/fetch-donor.sh` clones `foundry-9/quilltap-v5` at `c456013d8` into `.donor/`, which is added to `.gitignore`. Proof: it runs in a cloud session. If the session cannot reach the repository, stop: the owner decides between allowing it and committing the donor's `apps/web/src` under a folder that lint and the builds ignore. | R0.1 | `H` | 2026-12-21, 4dd59eaa5: the script, proved in the owner's checkout. The cloud fetch failed, so the owner chose the committed archive: 2026-12-22, 4efcdff12 ([log](#10-log)). |

### Stage 1 — The server leaves Next

| Row | What | Needs | Flags | Done |
|---|---|---|---|---|
| V1 | Web-standard handlers | R0.2 | `n` | 2026-12-21, 02a85345e |
| V2 | The router and the bridge, not yet wired | V1 | `n` | 2026-12-21, 810341c00 |
| V3 | The flip: `app/api` moves to `server/routes`; the server answers `/api` itself; `proxy.ts` goes | V2 | `B` `!` | 2026-12-21, dc3a36ba9 |
| V4 | Start-up moves out of `instrumentation.ts` | V3 | `!` | 2026-12-21, 0196c1ab6 |

### Stage 2 — Vite, the package, Jest

| Row | What | Needs | Flags | Done |
|---|---|---|---|---|
| V5 | Vite: the spike, the dev runner, the production build | V4 | `!` | 2026-12-21, f7527179d |
| V6 | The package: tarball, Docker, CI, the start check | V5 | `H` `!` | 2026-12-22, 1c5f23bae |
| V7 | Jest off `next/jest` | V1 | `n` | 2026-12-22, c9831a942 |
| V8 | Rules and leftovers | V6, V7 | `n` | 2026-12-22, 13333ebe3 |

### Stage 3 — The Angular foundation

| Row | What | Needs | Flags | Done |
|---|---|---|---|---|
| A1 | The project, serving, `QUILLTAP_UI` | V4, R0.3 | `n` | 2026-12-22, pull request 784 (a36c43548) |
| A2 | Gates, `lanes.json`, the census | A1 | `n` | 2026-12-22, pull request 787 (fbe89bdb0) |
| A3 | Data | A1 | `n` | 2026-12-22, pull request 785 (e299f05ac) |
| A4 | Primitives, dialogs and feedback | A2, A3 | `n` | 2026-12-22, pull request 788 (e6cdda3ec) |
| A5 | Start-up, unlock and first run | A4 | `n` | 2026-12-22, pull request 789 (77f7600f2) |
| A6 | The workspace shell | A4 | `n` | 2026-12-22, pull request 790 (8fea1784e) |
| A7 | The editor and Markdown | A4 | `!` | |
| A8 | The end-to-end harness | A5, A6 | `n` | |

A5 and A6 are flagged `n` because nothing a user sees changes while `QUILLTAP_UI` defaults to `react`.

### Stage 4 — The surfaces

Every lane needs A1 to A8. The Needs column lists lanes only. Every row is flagged `PR`.

| Row | Surface | Size | Needs | Extra flags | Done |
|---|---|---|---|---|---|
| L1 | Home | S | — | | |
| L2 | The chat list and New Chat | M | — | | |
| L3 | The Salon: transcript, stream and composer | XL | — | `!` `H` | |
| L4 | The Salon: participants and the room | L | L3 | | |
| L5 | The Salon: announcements and the Staff | L | L3 | | |
| L6 | The Salon: tools and agent runs | M | L3 | | |
| L7 | The Salon: settings, history and housekeeping | L | L3 | | |
| L8 | Document Mode | L | L18 | `!` | |
| L9 | Terminals | S | — | | |
| L10 | Aurora: the list and groups | M | — | | |
| L11 | The character page | L | L18 | | |
| L12 | New character and the generators | M | L18 | | |
| L13 | The Wardrobe | L | L14 | | |
| L14 | The item browser and the Inventory | M | — | | |
| L15 | The Atlas | M | L14 | | |
| L16 | Disguises | M | L14 | | |
| L17 | Prospero | M | L18 | | |
| L18 | The Library browser, Files and Photos | L | — | | |
| L19 | The Scriptorium | M | L18 | | |
| L20 | Scenarios and the Scenario Builder | M | L14 | | |
| L21 | Settings: the page, the registry and appearance | M | — | | |
| L22 | Settings: providers, profiles and plugins | L | L21 | | |
| L23 | Settings: chat, memory, the Concierge and the system | XL | L21 | | |
| L24 | Backup, restore, import and export | M | L21 | `!` | |
| L25 | The setup wizard in Settings | M | L22 | | |
| L26 | The Brahma Console | M | L6 | | |
| L27 | Pascal's Workbench | L | L6 | | |
| L28 | Calliope: specimens and the inspector | M | — | | |
| L29 | Calliope's Atelier | L | L28 | | |
| L30 | The Generate Image studio | S | — | | |
| L31 | Help | M | L3 | | |
| L32 | Search & Replace, Profile and About | S | — | | |

L8 and L24 are flagged `!` because they write the user's files and restore the user's data.

### Stage 5 — Cutover

| Row | What | Needs | Flags | Done |
|---|---|---|---|---|
| C1 | The audit | every L row, V8 | `H` | |
| C2 | The switch of default | C1 | `B` `H` | |
| C3 | The deletion of React and Next | C2 and the owner's word | `B` `!` | |
| C4 | The final package | C3 | `H` `!` | |
| C5 | Documents | C3 | `n` | |
| C6 | The release | C4, C5 | `H` `R` | |

## 5. The lanes in groups

At most **six** lanes run at once, unless the owner raises it at the stage 4 checkpoint. A slot that empties is filled by the next lane whose Needs are done, in this order:

1. **First:** L3, L14, L18, L21 (seventeen other lanes need one of them), then L28 and L10.
2. **Then, as their Needs land:** L4, L5, L6, L7 (after L3); L13, L15, L16, L20 (after L14); L8, L11, L12, L17, L19 (after L18); L22, L23, L24 (after L21).
3. **Then:** L25 (after L22), L26, L27 (after L6), L29 (after L28), L31 (after L3).
4. **Any free slot, any time:** L1, L2, L9, L30, L32.

A lane that needs a shared piece spec 2 did not build opens a "foundation fix" pull request for it first ([spec 3](v5-0-surfaces.md#41-ownership)); the coordinator checks and the owner merges those ahead of lane pull requests.

## 6. Steps only the owner can take

| Row | Step |
|---|---|
| R0.1 | The commit that sets the version, on `main`. |
| R0.3 | If a cloud session cannot fetch the donor: allow it, or choose to commit the donor. |
| V6 | Run a locally built tarball in the desktop shell. |
| L3 | Hold a real conversation in the Angular Salon on V4test before the merge. |
| every L row | Merge the pull request. |
| C1 | Restore the upgrade test instance to 4.20 and open it with 5.0; run the built tarball in the desktop shell; read the combined divergence list. |
| C2 | Say when the Angular app has been the default for long enough. |
| C4 | Run the final tarball in the desktop shell. |
| C6 | The release checklist and the tag. |
| any | Every commit on `main`, unless a standing instruction for the stage covers it; every push; every issue filed. |

## 7. Releases

- **No release is cut from `main` between 4.20 and 5.0.0.** Fixes to the released line go to `bugfix` as 4.20.x. A fix made on `bugfix` that touches the React UI is added to the drift list when it is merged forward.
- Dev tags from `main` during the port build the tree as it is: React by default until C2. Whether to push one is the owner's call, as always.
- 5.0.0 is released only after C5.

## 8. Choices that come due, by stage

The checkpoint of each stage asks these. The spec's choice is the recommendation; the owner can change any of them then.

| Stage | Choice (spec section) |
|---|---|
| 1 | `app/api` moves to `server/routes` (spec 1 §8); the route table is generated; a response's own header wins; no body size limit; `CONTRACT_VERSION` stays 1 |
| 2 | ES module output; one external list; the dev fallback, once V5's spike reports |
| 3 | `web/` with one `package.json`; `QUILLTAP_UI`; shared CSS until C3; the editor's recorder; specs must pass on React to count |
| 4 | Six lanes at once; the lane model; the group order |
| 5 | How long C2 lasts; the mobile specs re-pointed and not rewritten |

## 9. The React drift list

Opened by R0.2. One line for every change to `components/`, `hooks/`, `lib/hooks/` or non-API `app/` after R0.2 lands: the date, the commit, the files, what it fixed, the lane that owns those files, and **carried** with the Angular commit or pull request once the Angular side has it. C1 requires every line to be carried. This section is deleted in C3.

| Date | Commit | Files | What | Lane | Carried |
|---|---|---|---|---|---|
| 2026-12-22 | fix: character refinement keeps image prompts within their limits | `components/characters/optimizer/components/SuggestionCard.tsx` | Edit & Accept on an image prompt shows a character count and cannot be accepted over the field's limit (`suggestionTextLimit`) | L12 |  |
| 2026-12-22 | "The Angular data layer (5.0 Angular, A3)" | `components/agent-stream/parse-agent-stream.ts` | No behaviour change. `splitSseBuffer`, `parseAgentSseLine`, `AgentStreamEvent` and the frame loop moved to `lib/chat/frame-stream.ts` (`readFramesWith`, which takes its parser); the file re-exports them and `readFrameStream` passes the server's `parseFrame` as before. | A3 | A3, in the same pull request |
| 2026-12-22 | "The Angular data layer (5.0 Angular, A3)" | `lib/hooks/use-draft.ts` | No behaviour change. `jsonEqual` and the rule for when a draft takes the server's value (`draftAdoptsServerValue`) moved to `lib/query/draft.ts`; the hook calls it. | A3 | A3, in the same pull request |
| 2026-12-22 | "The Angular data layer (5.0 Angular, A3)" | `lib/hooks/use-instance-ready.ts` | No behaviour change. `UNLOCK_STATE_URL`, `INSTANCE_READY_POLL_MS`, `isInstanceReadyState` and the polling rule (`pollUntilInstanceReady`) moved to `lib/query/instance-ready.ts`; the hook re-exports the first three. | A3 | A3, in the same pull request |
| 2026-12-22 | "The Angular data layer (5.0 Angular, A3)" | `lib/hooks/use-profiles.ts`, `lib/hooks/use-characters-list.ts`, `lib/hooks/use-document-stores.ts`, `lib/hooks/use-tags.ts`, `lib/hooks/use-plugins.ts`, `lib/hooks/use-owner-store-links.ts` | No behaviour change. The row and response types, the option type, the character list's filter and address helpers, the plugin error helpers, the providers' load-failure sentence and the owner-store key and address moved to `lib/query/entity-lists.ts`; each hook imports and re-exports its own. | A3 | A3, in the same pull request |
| 2026-12-22 | "The Angular data layer (5.0 Angular, A3)" | `hooks/useChatSettingsQuery.ts`, `hooks/useChatSettingsMutation.ts`, `components/settings/chat-settings/types.ts` | No behaviour change. The `ChatSettings` row type, the address, the read, the write (`putChatSettings`) and the save-failure sentence moved to `lib/settings/chat-settings-row.ts`; the hooks call them and `types.ts` re-exports the type. | A3 | A3, in the same pull request |
| 2026-12-22 | "The Angular data layer (5.0 Angular, A3)" | `lib/hooks/use-patch-chat.ts` | No behaviour change. `PatchChatMessages` and the rule for which caches a chat write touches (`chatUpdateTouches`) moved to `lib/chat/patch-chat.ts`; the hook calls it. | A3 | A3, in the same pull request |
| 2026-12-22 | "The Angular primitives and the dialog and feedback doors (5.0 Angular, A4)" | `components/ui/dialog-routing.ts`, `components/ui/floating-layer.ts`, `components/ui/activate-on-key.ts` | No behaviour change. The three modules moved whole to `lib/ui/dialog-routing.ts`, `lib/ui/floating-layer.ts` and `lib/ui/activate-on-key.ts` (`activateOnKey` now takes a structural key event); the files re-export them. | A4 | A4, in the same pull request |
| 2026-12-22 | "The Angular primitives and the dialog and feedback doors (5.0 Angular, A4)" | `components/ui/BaseModal.tsx`, `components/ui/WizardModal.tsx` | No behaviour change. `MODAL_ATTR`, `ModalNestNode`, `moveToTop`, `aModalIsAbove` and `anotherDialogOwns` moved to `lib/ui/dialog-stack.ts`, and `wizardStep` to `lib/ui/wizard-step.ts`; the shells import them and `WizardModal` re-exports `wizardStep`. | A4 | A4, in the same pull request |
| 2026-12-22 | "The Angular primitives and the dialog and feedback doors (5.0 Angular, A4)" | `hooks/usePersistentState.ts`, `hooks/useAnchorReveal.ts`, `hooks/useFixedMenu.ts`, `hooks/useNow.ts`, `hooks/useCopyToClipboard.ts` | No behaviour change. The pure halves moved to `lib/ui/`: the codec type and `booleanCodec` (`persistent-state.ts`), `REVEAL_EVENT` and `revealAnchor` (`anchor-reveal.ts`), the fixed-menu placement arithmetic (`fixed-menu.ts`), the shared clock tickers (`now-ticker.ts`) and `copyText` (`copy-text.ts`); each hook calls them and re-exports what it exported. | A4 | A4, in the same pull request |
| 2026-12-22 | "The Angular primitives and the dialog and feedback doors (5.0 Angular, A4)" | `components/ui/SegmentedRadioGroup.tsx`, `components/ui/ProfileOption.tsx`, `components/settings/model-selector.tsx` | No behaviour change. `segmentedButtonClass` moved to `lib/ui/segmented.ts`; `ProviderKeyRow`, `keylessProviderNames` and `NO_KEYLESS` to `lib/ui/keyless-providers.ts`; the types `ModelWarning` and `ModelInfo` to `lib/ui/model-info.ts`. The files import and re-export them. | A4 | A4, in the same pull request |
| 2026-12-22 | "The Angular primitives and the dialog and feedback doors (5.0 Angular, A4)" | `components/ui/Avatar.tsx`, `components/ui/AvatarStack.tsx` | No behaviour change. The avatar types, `SIZE_CONFIGS` and `getAvatarSrc`, and the stack's `AvatarStackEntity` and size table (now `STACK_SIZE_CONFIGS`, with a type `AvatarStackSize`), moved to `lib/ui/avatar.ts`; the files import and re-export them. | A4 | A4, in the same pull request |
| 2026-12-22 | "The Angular primitives and the dialog and feedback doors (5.0 Angular, A4)" | `components/ui/glyph.tsx`, `components/ui/glyph-editor.tsx`, `components/ui/emoji-field.tsx` | No behaviour change. `GlyphSize`, `isMaskGlyph` (with its cache), `GlyphDrawMode` and `glyphDrawMode` moved to `lib/ui/glyph-draw-mode.ts`; `GlyphEditorValue`, `glyphSvgRefusal`, `looksLikeSvg`, `readAsText` and `KB` to `lib/glyph/editor.ts`; `MENU_LIMIT`, `ActiveTrigger`, `textBeforeCaret` and `convertWholeShortcode` to `lib/char-insert/field.ts`. The files import and re-export them. | A4 | A4, in the same pull request |
| 2026-12-22 | "The Angular primitives and the dialog and feedback doors (5.0 Angular, A4)" | `components/providers/ProviderIcon.tsx`, `components/providers/find-provider.ts`, `hooks/useProviders.ts` | No behaviour change. `findProvider` moved to `lib/ui/find-provider.ts`; `PluginIconData`, `ProviderMark`, `isDrawable`, `ProviderInfo`, `mapProviders` and `EMPTY_PROVIDERS` to `lib/ui/provider-mark.ts`. The files import and re-export them. The first two files moved from L22 to A4 in `web/port/lanes.json`: the provider-and-model badge draws the icon. | A4 (`hooks/useProviders.ts`: A3) | A4, in the same pull request |
| 2026-12-22 | "The Angular primitives and the dialog and feedback doors (5.0 Angular, A4)" | `components/chat/lexical/typeahead/MenuPortal.tsx`, `components/chat/lexical/typeahead/types.ts` | No behaviour change. `typeaheadOptionId` and `TypeaheadRow` moved to `lib/ui/typeahead.ts`, the row type now generic in its glyph (`TypeaheadRow<Glyph = string>`; React's is `TypeaheadRow<ReactNode>`, the same type as before). The files import and re-export them. The Angular menu is `web/src/app/ui/typeahead-menu.ts`, written by A4 for the emoji field; L3 reuses it. | L3 | A4, in the same pull request |
| 2026-12-22 | "fix(a11y): a settings card's result detail has full contrast, and a typeahead option is named by what it shows" | `components/ui/SettingsCard.tsx` | The detail after a connection test's result lost `opacity-75`, which left it at 3.33:1 against its background (WCAG 1.4.3 asks 4.5:1). | A4 | carried in the same commit (`web/src/app/ui/settings-card.ts`) |
| 2026-12-22 | "fix(a11y): a settings card's result detail has full contrast, and a typeahead option is named by what it shows" | `components/chat/lexical/typeahead/MenuPortal.tsx` | A typeahead option lost its `aria-label`, which named it by its label alone while it also showed its detail (WCAG 2.5.3); it is now named by the text it shows. | L3 | carried in the same commit (`web/src/app/ui/typeahead-menu.ts`) |
| 2026-12-22 | "Start-up, unlock and first run in Angular (5.0 Angular, A5)" | `components/setup-wizard/key-validation.ts`, `components/setup-wizard/quick-setup-plan.ts`, `components/setup-wizard/recovery-key-file.ts`, `components/setup-wizard/user-profile.ts`, `components/setup-wizard/FirstRunStep.tsx`, `app/setup/page.tsx` | No behaviour change. The four modules moved whole to `lib/ui/first-run/` (same file names) and the files re-export them; the step count and the "Step N of 3" line (`firstRunStepLine`) moved to `lib/ui/first-run/first-run-step.ts`, and the passphrase rule (`passphraseError`) to `lib/ui/first-run/passphrase.ts`. | A5 | A5, in the same pull request |
| 2026-12-22 | "Start-up, unlock and first run in Angular (5.0 Angular, A5)" | `components/setup-wizard/profile-plan.ts`, `components/setup-wizard/save-configuration.ts`, `components/setup-wizard/wizard-api.ts`, `components/setup-wizard/useProviderWizardState.ts` | No behaviour change. The first three modules moved whole to `lib/ui/first-run/` (same file names) and the files re-export them; the wizard state's types that the save reads (`ProviderInfo`, `ChatConfig`, `CheapConfig`, `EmbeddingConfig`, `ImageConfig`, `EXISTING_KEY_MASK`, and the two field types now named `ExistingProfiles` and `TakenProfileNames`) moved to `lib/ui/first-run/types.ts`, and the state file imports and re-exports them. Quick Setup (A5) and the first-run provider step save through them. | L25 | A5, in the same pull request |
| 2026-12-22 | "Start-up, unlock and first run in Angular (5.0 Angular, A5)" | `lib/hooks/use-provider-models.ts` | No behaviour change. The two requests (`requestProviderModels`, `requestProviderProbe`) and their types moved to `lib/ui/provider-models.ts`; the hook file imports and re-exports them. | L22 | A5, in the same pull request |
| 2026-12-22 | "Start-up, unlock and first run in Angular (5.0 Angular, A5)" | `components/loading/StartupProgress.tsx`, `hooks/useHealthCheck.ts` | No behaviour change. The status's types, the poll's pace, the gate's stop rule (`gateInterval`), the phase headlines and `formatTier` moved to `lib/ui/startup/startup-status.ts`, with two new names for expressions the file held inline (`startupIsSettling`, `startupHeadline`); the health poller moved whole to `lib/ui/startup/health-check.ts`, and the hook reads it through `useSyncExternalStore` as before. | A5 | A5, in the same pull request |
| 2026-12-22 | "Start-up, unlock and first run in Angular (5.0 Angular, A5)" | `components/startup/startup-notices.ts`, `components/startup/plugin-upgrade-notifier.tsx`, `components/startup/migration-warning-notifier.tsx`, `components/startup/plugin-initializer.tsx`, `components/providers/auto-lock-provider.tsx` | No behaviour change. `createStartupNotifier` moved whole to `lib/ui/startup/startup-notices.ts`, with the two notifiers' addresses, timings, response types and wording rules (`migrationWarningsToShow`, `pluginUpdateNotice`); `initializePlugins` and its once-per-page guard moved to `lib/ui/startup/plugin-initializer.ts`; the auto-lock's storage keys, warning text, timing and shared activity clock (`readSharedActivity`, `writeSharedActivity`) moved to `lib/ui/startup/auto-lock.ts`. The files import them. | A5 | A5, in the same pull request |
| 2026-12-22 | "Start-up, unlock and first run in Angular (5.0 Angular, A5)" | `components/providers/theme/theme-utils.ts`, `components/providers/theme/types.ts`, `components/providers/theme/ThemeProvider.tsx`, `components/providers/theme/ThemeFallbackNotice.tsx`, `components/providers/theme/use-theme-heading-fonts.ts`, `components/providers/theme/useSubsystemInfo.ts`, `components/providers/theme/useSubsystemBackgroundStyle.ts` | No behaviour change. `theme-utils.ts` moved whole to `lib/ui/theme/theme-client.ts` and re-exports it; the response and summary types moved to `lib/ui/theme/types.ts`; the fallback notice's wording, its once-per-switch guard and the save-failure sentence to `lib/ui/theme/fallback-notice.ts`; `headingFontFacesCss` to `lib/ui/theme/heading-fonts.ts`; the subsystem resolvers and the background style to `lib/ui/theme/subsystem-info.ts`. The files import and re-export them. | A5 | A5, in the same pull request |
| 2026-12-22 | "Start-up, unlock and first run in Angular (5.0 Angular, A5)" | `app/globals.css` | No change: the compiled stylesheet is byte-for-byte the same. The font faces moved to `app/styles/_app-fonts.css`, the base layer to `app/styles/_app-base.css`, and the toast animation, the named highlights and the narrow-viewport rule to `app/styles/_app-rules.css`; `globals.css` imports each where its rules stood, and the Angular stylesheet (`web/src/styles.css`) imports the same three files. | A5 | A5, in the same pull request |
| 2026-12-22 | "Workspace logic both UIs share moves to lib/ (5.0 Angular, A6)" | `components/providers/workspace-provider.tsx`, `components/workspace/workspace-tab-context.tsx` | No behaviour change. `HOME_TAB_ID`, `PERSIST_DEBOUNCE_MS`, the types `TabCloseGuard` and `OpenTabOptions`, the list of tabs a close takes with it (`tabsClosedWith`) and `portalKey` moved to `lib/workspace/workspace-store.ts`, and `readScopedLayout` to `lib/workspace/workspace-persistence.ts`; the files import them and re-export what they exported. | A6 | A6, in the same pull request |
| 2026-12-22 | "Workspace logic both UIs share moves to lib/ (5.0 Angular, A6)" | `components/workspace/WorkspaceDeadChatTabs.tsx` | No behaviour change. `chatIdOfTab`, the restored-chat list, the existence check's address and the list of dead tabs moved to `lib/workspace/dead-chat-tabs.ts`; the component calls them and re-exports `chatIdOfTab`. | A6 | A6, in the same pull request |
| 2026-12-22 | "Workspace logic both UIs share moves to lib/ (5.0 Angular, A6)" | `components/workspace/WorkspaceAddress.tsx`, `components/workspace/open-href-in-workspace.ts` | No behaviour change. `openHrefInWorkspace` and the rule that turns an intent into an open tab (`applyWorkspaceIntent`, was `applyIntent`) moved to `lib/ui/workspace-navigation.ts`; `TRAVERSAL_MARK_MAX_AGE_MS`, `currentWorkspaceAddress` and `documentLoadedByTraversal` to `lib/navigation/workspace-address.ts`. The files import them, and `open-href-in-workspace.ts` re-exports the function. | A6 | A6, in the same pull request |
| 2026-12-22 | "Workspace logic both UIs share moves to lib/ (5.0 Angular, A6)" | `components/workspace/workspace-backdrop.tsx` | No behaviour change. The choice of which pane's background shows (`arbitrateBackdrop`) and its entry type moved to `lib/workspace/backdrop.ts`; the component calls it. | A6 | A6, in the same pull request |
| 2026-12-22 | "Queue, room-readout and search logic both UIs share moves to lib/; workspace specs (5.0 Angular, A6)" | `components/layout/queue-status-badges.tsx` | No behaviour change. The queue-change event and `notifyQueueChange`, the polling and pulse constants, the count types, `coerceCounts`, `hasActivity` and `chipSummary` moved to `lib/background-jobs/queue-status.ts`; the file imports them and re-exports `chipSummary` and `notifyQueueChange`. | A6 | A6, in the same pull request |
| 2026-12-22 | "Queue, room-readout and search logic both UIs share moves to lib/; workspace specs (5.0 Angular, A6)" | `components/layout/autonomous-room-badges.tsx` | No behaviour change. The budget readout and its formatting (`abbreviate`, `trimZero`, `formatTokens`, `formatTime`, `timeRemainingMs`, `selectBudgetReadout`, `buildLabel`, `buildTooltip`, the type `BudgetReadout`) moved to `lib/chat/autonomous-room-readout.ts`; the file imports what it uses. | A6 | A6, in the same pull request |
| 2026-12-22 | "Queue, room-readout and search logic both UIs share moves to lib/; workspace specs (5.0 Angular, A6)" | `components/tools/tasks-queue/job-status.ts`, `components/tools/tasks-queue/types.ts`, `components/tools/tasks-queue/TaskKindFilter.tsx`, `components/tools/tasks-queue/TaskDetails.tsx` | No behaviour change. `jobStatusColor` moved to `lib/background-jobs/job-status-color.ts`, the queue types to `lib/background-jobs/tasks-queue-types.ts`, `KindFilter` and `kindFilterFrom` to `lib/background-jobs/activity-kind-filter.ts`, and the hold labels to `lib/background-jobs/job-hold-labels.ts`; the files import them and re-export what they exported. | A6 | A6, in the same pull request |
| 2026-12-22 | "Queue, room-readout and search logic both UIs share moves to lib/; workspace specs (5.0 Angular, A6)" | `components/search/types.ts`, `components/search/use-result-navigation.ts`, `components/search/conversation-matches.tsx`, `components/search/search-dialog.tsx`, `lib/hooks/use-open-document-from-search.ts` | No behaviour change. The result type tables (`TYPE_ICONS`, `TYPE_LABELS`, `TYPE_LABELS_PLURAL`), `searchOptionId`, `formatWhen`, `searchUrl` and `isModifiedClick` moved to `lib/ui/search.ts`; the files import them and re-export what they exported. `isModifiedClick` now takes the five fields it reads rather than React's event type. | A6 | A6, in the same pull request |
| 2026-12-22 | "fix(a11y): the shell's chips, profile button, search list, shortcut list and clear button meet WCAG" | `components/layout/queue-status-badges.tsx`, `components/layout/left-sidebar/profile-menu.tsx` | An activity chip's accessible name now starts with the text it shows ("Mem 2, Memory: 2 running"), and the profile button is named "Profile menu" where it was "User menu" beside the visible label "Profile" (WCAG 2.5.3). | A6 | carried in the same commit (`web/src/app/workspace/queue-status-badges.ts`, `left-sidebar.ts`) |
| 2026-12-22 | "fix(a11y): the shell's chips, profile button, search list, shortcut list and clear button meet WCAG" | `components/search/search-bar.tsx`, `components/search/search-dialog.tsx` | The result list is a listbox only while it holds an option (an empty one has no valid children), and the search bar's clear button is 24 pixels square where it was 20 (WCAG 2.5.8). | A6 | carried in the same commit (`web/src/app/workspace/search/search-bar.ts`, `search-dialog.ts`) |
| 2026-12-22 | "fix(a11y): the shell's chips, profile button, search list, shortcut list and clear button meet WCAG" | `components/keyboard/ShortcutsDialog.tsx` | The shortcut list takes focus, so the keyboard can scroll it (WCAG 2.1.1). | A6 | carried in the same commit (`web/src/app/workspace/shortcuts-dialog.ts`) |

## 10. Log

*Checkpoint answers, changed decisions, rows struck and why, and anything waiting on the owner, by date.*

- 2026-12-21: the set was written. Seventeen decisions from the owner are in [the index](v5-0.md#decisions).
- 2026-12-21: stage 0 checkpoint. As written. Standing instruction from the owner for stage 0: commit each row once its checks pass.
- 2026-12-21: R0.3 landed with its proof run in the owner's checkout only: `scripts/fetch-donor.sh` fetched the donor over HTTPS, and lint, tsc and both Jest configurations skip `.donor/`. **Waiting on the owner:** the cloud-session proof. The donor repository is private, and a cloud session starts from the pushed `main`, so it cannot run until the owner pushes `main` and a cloud session is given access to `foundry-9/quilltap-v5`. It must pass before A1 starts in a cloud session or any lane starts; if a cloud session cannot be given access, the owner chooses whether to commit the donor's `apps/web/src` (§6). Stages 1 and 2 do not need it.
- 2026-12-21: stage 1 checkpoint. As written: all five choices of §8 stand. Standing instruction from the owner for stage 1: commit each row once its checks pass. V3 and V4 are flagged `!` and still wait for the owner's look at the diff.
- 2026-12-21: V3 built and checked; it waits for the owner's look at the diff (`!`). The second review found that unlocking a start that stopped at the passphrase no longer ran start-up (the unlock route called `instrumentation.ts`'s `register()`, which acts only inside Next's bundles); fixed in the row, with the dev logger's env files and one grep-test's walk. Proofs run: the gate; on V4test a streamed turn, a stopped turn, a 1.5 GB restore upload, both WebSockets and the before-and-after comparison of every route; on a scratch instance a locked start and an unlock. Not run: the production tarball, Docker, the desktop shell (V6). **For the owner:** `npm run dev` no longer reloads API code on save until V5; the spec did not say.
- 2026-12-21: V3 landed on the owner's word (dc3a36ba9), with dev left as `tsx server/main.ts` and no reload of API code until V5.
- 2026-12-21: V4 built and checked; it waits for the owner's look at the diff (`!`). The second review found nothing to fix. Proofs run: the gate; a cold boot and a boot with a pending (retired, no-op) migration on V4test; a passphrase-locked boot and an unlock on a scratch instance; each logged the phases it logged before, with the listener opening after start-up. Two pieces did not land: `lib/env.ts` keeps its Next build check until C3 (Next's page build still imports it), and `scripts/check-react-freeze.mjs` keeps its `app/api/` exemption until V5 (the check judges the last commit, which is still V3's).
- 2026-12-21: V4 landed on the owner's word (0196c1ab6). Stage 1 is done.
- 2026-12-21: stage 2 checkpoint. As written: ES module output with a CommonJS `server.js`, and one external list. The dev fallback is asked only if V5's spike fails the module runner. Standing instruction from the owner for stage 2: commit each row once its checks pass; V5 and V6 are flagged `!` and still wait for the owner's look. Stage 3 stays on `main` after stage 2 unless the owner pushes `main` and opens the donor to a cloud session.
- 2026-12-21: the owner pushed `main` through V4 (0196c1ab6) and asked for A1 in a cloud session beside V5. A1 runs on spec 2's choices as written (those marked "overrule before A1"); the rest of the stage 3 checkpoint (A3 onward, the editor's recorder, the end-to-end reference rule, commits) is still owed before A2. A1's session also carries R0.3's open cloud proof: its first act is `scripts/fetch-donor.sh`.
- 2026-12-21: R0.3's cloud proof failed. In A1's cloud session `scripts/fetch-donor.sh` exited 3 (`could not read Username for 'https://github.com'`): cloud sessions are scoped to this repository and cannot read the private donor. Not worked around; A1 was built without the donor. **Waiting on the owner (§6):** give cloud sessions access to `foundry-9/quilltap-v5`, or commit the donor's `apps/web/src` under a folder that lint and the builds ignore. Needed before A4 (the first row that harvests) and every lane.
- 2026-12-21: A1 is open as pull request 784 (`claude/v5-a1-project`), CI running; the coordinator's check and the V4test proof are still to do.
- 2026-12-21: V5 built and checked; it waits for the owner's look at the diff (`!`). The spike passed, so the mechanism of spec 1 §5.7 stands and the fallback was not needed. The second review found the dev watcher's ignore list hiding `lib/plugins/` and four other server directories from reload (fixed, with a test over the real tree), a supervisor that restarted the server when told to stop mid-restart (fixed), a job-child restart on save that cost jobs their retry attempts (now waits for the child to be idle and returns anything in flight to the queue), and a silent fallback in zod lending (now warns). Proofs run: the gate; on V4test a route edit and a `lib/plugins/` edit served without a restart, a restart-list edit restarting the server, a streamed chat turn, both WebSockets, a clean stop. Not run: the real tarball, Docker, the desktop shell (V6). Pull request 784 (A1) has green CI; it conflicts with V5 in `server/main.ts`, `server/http/pages.ts`, `package.json` and the lockfile, so the coordinator's advice is to land and push V5 first and have A1's session merge `main` into its branch.
- 2026-12-21: the owner's choice for R0.3 (§6): the donor's `apps/web/src` at `c456013d8` is committed as one archive, `scripts/donor-src-c456013d8.tar.gz` (SHA-256 `56d56936c74a7e9dad830d459562d18096871fb05a8423a6cb5186ef47793cde`, checked equal to the pinned commit's tree), and `scripts/fetch-donor.sh` extracts it into the ignored `.donor/apps/web/src/`. The owner read the scan (no secrets; one fixture character named "Friday", the owner's username in a path example) and said to publish it as it is. The coordinator lands it as its own commit once V6 has landed, since V6 is writing in the checkout.
- 2026-12-21: V5 landed on the owner's word (f7527179d) and the owner pushed it. A1's session merged `main` into its branch; pull request 784 is mergeable again.
- 2026-12-21: V6 built and checked; it waits for the owner's run in the desktop shell (§6) and look at the diff (`!`). The second review found nothing to change in the code. Proofs run by the coordinator: the gate; `npm run build:standalone`; the start check, 26 of 26 steps, on the tarball built from the tree. By the subagent: the same check in Linux containers (arm64 and emulated x86-64) and both Docker images built and started. Found on the way: V5 broke `npm run build` (a plain `next build` is Turbopack, which could not resolve the job child's entry; `build:next` is now `next build --webpack`), and `help/`, the changelog and the release notes had stopped shipping at V3/V4 (staged by name now). The owner approved two changes to `release.yml` beyond build steps: the start check runs on the packed tarball before anything publishes, and both Docker jobs wait for the tarball job. Not run: either workflow, Windows, the desktop shell. Follow-ups outside the row: one lazy door for `sharp` (172 of 173 routes import it statically, as at 4.20.0), and the launcher's `resolveModuleDir` for packages whose `exports` hide `package.json` (a `packages/quilltap` change).
- 2026-12-22: the owner ran the V6 tarball in the desktop shell (4.2.12) on V4test: start, version, chat turn, background job, Help and quit all passed, and `sharp`, canvas and SQLite load under the shell's runtime. A terminal failed to open; the cause is the shell's library validation refusing node-pty's binary, it fails the same way on the 4.21 servers, and it is filed as foundry-9/quilltap-shell#2. The owner looked at the diff and gave the word to commit V6.
- 2026-12-22: V6 landed on the owner's word (1c5f23bae). R0.3 closed: `scripts/donor-src-c456013d8.tar.gz` is committed and `scripts/fetch-donor.sh` now checks it against its SHA-256 and extracts it into `.donor/apps/web/src/`, with no network. Only `apps/web/src` of the donor is available to a lane. Proved in a scratch folder: a fresh extraction matches the pinned checkout file for file, `--check` answers both ways, and a corrupted archive is refused.
- 2026-12-22: the owner pushed `main` through R0.3 (4efcdff12). A1's session was asked to merge `main` again (pull request 784 conflicts with V6) and to run `scripts/fetch-donor.sh` as the archive's cloud proof.
- 2026-12-22: V7 landed under the stage 2 instruction. Same counts before and after (36,249 unit, 609 integration); the coverage run completes. No version bump: nothing shipped changed. `npm run build` was not run locally with the new root `.swcrc`; CI's Build and Start check jobs cover it on the next push.
- 2026-12-22: R0.3's cloud proof passed: in A1's cloud session `scripts/fetch-donor.sh` extracted the archive's 1,646 files into `.donor/apps/web/src/`. The session first had to remove the `.donor/` its failed network fetch had left, which the script will not overwrite.
- 2026-12-22: V8 landed under the stage 2 instruction; stage 2 is finished. The coordinator undid the subagent's one comment edit under `packages/` and fixed one leftover phrase in the README. Found and not changed: `rules/api-and-security.md` and `rules/platform.md` disagree on whether NanoGPT's and Z.AI's image downloads still pass the address-check guard; `BACKGROUND_JOBS_CHILD.md` gives the handler count as 24 in one place and 18 in two.
- 2026-12-22: A1's session merged `main` (through R0.3) into its branch (9414ad49d). The coordinator read its changes to the shared server files and found nothing to change. V7 and V8 conflict with it again (the Jest configs, `package.json`, the rules files), so it merges once more after the owner's push; the V4test proof follows that merge.
- 2026-12-22: the coordinator's check of pull request 784 at 9414ad49d, in a scratch worktree (since removed): CI green, the Start check included; the shared server files read; `npm run test:web` (5 tests) and `npm run build:web` pass; a production start on V4test with `QUILLTAP_UI=angular` serves the shell with the tightened policy, deep links fall back to the page, traversal attempts get 400 or 404, the API and the origin gate answer as before; unset, the React app loads and a chat turn streams. Found: the Angular CLI refuses Node below 24.15.0, and the repository still says Node 24.0.0 or later (`engines`, `DEVELOPMENT.md`); sent back to the lane. Not run: the development pair (`ng serve` behind `npm run dev`), deferred to the checkout after the merge.
- 2026-12-22: the owner pushed `main` through V8 (13333ebe3); A1's session was asked to merge it and to raise the Node minimum to 24.15.0.
- 2026-12-22: stage 3 checkpoint. As written: `inject…` read functions in `web/src/app/data/`, pure logic moves to `lib/` first, the not-ported pane, ProseMirror with Prism for code, the recorder pins the editor only, end-to-end specs must pass on React. The rows run in cloud sessions, one pull request each; A2 and A3 start side by side once pull request 784 is merged, and A6 and A7 may run side by side.
- 2026-12-22: pull request 784 at 8697bef07: `main` (V7, V8) merged in and the Node floor raised to 24.15.0 (root `engines`, README, DEVELOPMENT.md; `packages/quilltap` keeps its own floor). The coordinator read both new commits: the Jest configs are `main`'s plus the two `web/` ignore lines, and nothing else outside A1's files changed. CI green. Put to the owner to merge.
- 2026-12-22: the owner merged pull request 784 (a36c43548); A1 is done. In the owner's checkout, on V4test: `npm run dev:web` beside `QUILLTAP_UI=angular npm run dev` (launch entries `quilltap-ng-serve` and `quilltap-v4test-angular`, the first on Node 24.19.0 from nvm because the default Node is below Angular's floor) serves the shell with its policy, deep links fall back, and a saved edit to `web/src/app/app.ts` shows without a manual reload. A2 and A3 started in cloud sessions.
- 2026-12-22: the owner asked the coordinator to push `main` itself when cloud sessions need it. Two bug fixes landed on `main` (ecbc20f4a, 2e0dbf588; the second adds the drift list's first row); A2's and A3's sessions were asked to merge them.
- 2026-12-22: the coordinator's check of pull request 785 (A3) at 3fc578e1f: CI green; the thirteen frozen React files read (each move is the same code in a new home, re-exported); the `stream-frames.ts` split read; in a scratch worktree on V4test, `npm run test:web` (111 tests) and both builds pass, the Angular shell lists the characters over one socket, and with `QUILLTAP_UI` unset the React app loads and a chat turn streams. The row's proof as worded does not hold, and not because of A3: no character create, delete or rename refreshes a character list through realtime in either UI; the list caught up after a reconnect. Filed as issue 786. For the owner: `DataFeedback` has no default provider until A4 gives it one. Put to the owner to merge.
- 2026-12-22: the owner accepted `DataFeedback` with no default provider until A4 supplies one.
- 2026-12-22: the owner merged pull request 785; A3 is done. A2's session was asked to merge `main` again.
- 2026-12-22: the coordinator's check of pull request 787 (A2) at cb7e60f5c, with `main` through A3 merged in: CI green. In a scratch worktree on the default Node (24.13.1): `npm run lint` passes in 55 s and the 149 gate tests pass. Violations planted by the coordinator were each caught: a Node built-in import, component `styles` and a `document.title` read (the source gates), an empty button (ESLint), an unnamed button and input (`lint:web`), and an undefined `qt-*` class (`check-qt-classes`, once the file is tracked: the markup gates read `git ls-files`, as they do for React). Open for the owner, from the lane's findings: what A5's third step shows while `ProviderWizard` (L25) is not ported; who owns `components/settings/model-selector.tsx` (L22 by the table, A4 by its list); and that a React fix which adds, moves or deletes a file must now also edit `web/port/lanes.json`. Put to the owner to merge.
- 2026-12-22: the owner merged pull request 787 (fbe89bdb0); A2 is done. A4 started in a cloud session. The coordinator's call on a detail the lane table left double-booked: the model selector is A4's (several lanes need it), and A4 moves `components/settings/model-selector.tsx` to its own entry in `web/port/lanes.json`. A4 also provides `DataFeedback` with its toast service. Still open for the owner before A5: what first run's third step shows while `ProviderWizard` (L25) is not ported.
- 2026-12-22: the owner's ruling for A5: first run's third step is a minimal provider step built inside A5 (only what creating one working connection profile needs); L25 replaces it with the full `ProviderWizard`. A5's proof, that first run completes in Angular and the instance then opens in React, holds as written.
- 2026-12-22: A4's pull request 788 (head d6c2b7fb9) checked. CI green. In a scratch worktree on Node 24.19.0: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, `npm run test:web` (71 files, 987 tests), `npm run build:web`, `npm run build` and `scripts/port-census.ts A4 --check` (clean, 3 recorded lines) all pass. The 23 frozen React files read as same-code moves into `lib/ui/`, with 8 drift rows; no existing test was edited. On V4test from a production build: the gallery (`/?gallery`, Angular) opens a modal (focus goes in, Escape closes, focus returns to the opener), a confirmation, a slide-over and toasts, under the tightened policy; the React UI loads, a chat turn streams and a modal opens and closes. Open for the owner: two axe findings in markup React also has (settings-card detail text contrast 3.33:1; typeahead options' `aria-label` omits the visible shortcode); the plugin SVG is drawn with a sanitizer bypass, as React draws it; `ProviderIcon` moved from L22 to A4; spec files now run isolated (about 30 s). Waiting for the merge.
- 2026-12-22: the owner merged pull request 788 (e6cdda3ec); A4 is done. The owner asked for the two accessibility findings A4 reported to be fixed in both UIs as a separate change.
- 2026-12-22: A5, A6 and A7 requested as cloud sessions (branches `claude/v5-a5-startup`, `claude/v5-a6-workspace`, `claude/v5-a7-editor`), cut from `main` at 86c6de188. A5's brief carries the minimal-provider-step ruling; A7's asks for a byte-for-byte round-trip corpus. The two accessibility findings from A4 are fixed in both UIs in the working tree, waiting for the owner's word to commit.
- 2026-12-22: A7's session reported early, before any pull request, that spec 2 §3's "the ProseMirror editor carries over with little change" does not hold for the donor's Markdown bridge: over a 200-document corpus, today's Lexical editor leaves 157 byte-identical and the donor's bridge (markdown-it in, prosemirror-markdown out) disagrees with Lexical on 65, so the pin cannot be met with it. The route it proposes and is building: ProseMirror stays the editor (D14) with a schema that mirrors Lexical's tree, and Markdown is converted by `@lexical/markdown` with `COMPOSER_TRANSFORMERS` in a view-less Lexical editor, moved to `lib/` as one copy; it reports 200 of 200 untouched saves equal to Lexical's bytes. Cost: `lexical`, `@lexical/markdown` and the node packages (not `@lexical/react`) stay as dependencies after cutover, against spec 4's removal list. The figures are the session's own, not yet checked by the coordinator. Put to the owner as a decision.
- 2026-12-22: the owner's ruling on A7's finding: "Keep Lexical". ProseMirror stays the editor on screen; Markdown is converted by `@lexical/markdown` in a view-less Lexical editor shared from `lib/`; `lexical`, `@lexical/markdown` and the node packages stay after cutover and `@lexical/react` goes. Spec 2 §3 and §5.7, spec 4's removal list and D14's row in the index are amended to say so. The hand port of the converter is not part of the port.
- 2026-12-22: A5's pull request 789 (head 4d897cce2), A6's 790 (head 975020471) and A7's 791 (head bcc0f5ec1) are open with green CI. A5 checked. In a scratch worktree on Node 24.19.0: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, `npm run test:web` (96 files, 1,217 tests), 101 Jest suites under the set-up wizard, start-up, providers, profiles and `app`, `npm run build:web`, `npm run build` and `scripts/port-census.ts A5 --check` (clean, 15 recorded lines) all pass. From a production build on a fresh scratch data directory, Angular: `/` went to `/setup`; a passphrase was set; the recovery key screen, the profile step and the minimal provider step (the OpenAI-Compatible provider against a local stand-in: validate, pick a model, Save & Complete) completed and the shell listed the new character; a theme preference saved through the API showed on the next load; after a lock, `/` went to `/unlock`, a wrong passphrase said "Incorrect passphrase" and the right one opened the app with the theme. The same directory then opened in React: unlock, the home tab, the theme, and the profile the Angular step made as the default. On V4test: the Angular gate opens to the shell; React loads with the same compiled stylesheet name as before the `globals.css` split, and a chat turn streams. A5 has no router (the gate picks the page from the address; moves are full page loads); accepted, A6 registers the pages as routes. Waiting for the merge of 789; A6 and A7 are checked next, A6 after it merges `main` with A5 in it.
- 2026-12-22: A7's pull request 791 (head bcc0f5ec1) checked, first round. In a scratch worktree on Node 24.19.0: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, the pin recorder (record current), `npm run test:web` (101 files, 2,897 tests), 304 related Jest suites, `npm run build:web`, `npm run build` and the A7 census (clean) pass. On V4test from a production build: in the gallery's editor, Enter at the end of a list item and typed text added one line to the Markdown it saves; React sends and renders a formatted message. **The second review (a fresh reviewer, given the diff and the row) does not pass it.** Proved against Lexical 0.54's own commands: a hard line break inside a quote is lost on an untouched save (the tree map drops `mdHardLineBreak`); the `_x_` shortcut deletes punctuation before it; a plain-text paste drops blank lines; copy and paste inside the editor loses fences, check marks, list starts and markers; Shift+Tab on a middle item changes its siblings' list type; and seven lesser differences in list commands, shortcuts inside quotes, code and links, Enter in a code block, Backspace at a block's start and toggling bold on a partly bold selection. The tree map is otherwise exact (about 340,000 generated documents and 60,000 one-character edits compared), the pin is honest, the React moves are same-code and no HTML safety problem was found. Sent back to the session with each case and a request for a second pin that drives Lexical's commands. Round one of two.
- 2026-12-22: the owner merged pull request 789 (77f7600f2); A5 is done. The owner said not to remove the footer the cloud sessions' GitHub access adds to pull request descriptions. A6's session is asked to merge `main` and put A5's gate and pages on its router.
- 2026-12-22: the owner asked for the 55 axe findings A6 reported in the shell (activity chips and the drawer's profile button named without their visible text; the search listbox with no option when it shows "No results found"; the shortcut dialog's scrollable body not focusable; the search box's clear button under the target size) to be fixed in both UIs as a separate change, as A4's two were. Queued for the coordinator on `main` once pull request 790 has merged, since the Angular half is not on `main` before then.
- 2026-12-22: A6's pull request 790 checked at head 986871c89 (main with A5 merged in; A5's gate is outermost in `app.ts` around the router outlet, A5's pages are routes above the redirects, A5's files untouched). CI green. In a scratch worktree on Node 24.19.0: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, `npm run test:web` (145 files, 1,818 tests), 84 related Jest suites, `npm run build:web`, `npm run build` and the A6 and A5 censuses pass. On V4test from a production build, one origin: a layout saved by React (Home, Characters, Settings) opened in Angular with the same tabs, each showing the not-ported pane; the Library menu opened, moved by keyboard and opened Files; `/foundry/lantern` became the Settings tab on the Lantern; `/gallery` shows the gallery; Cmd+K searched and listed results; the layout Angular then saved (four tabs) opened in React, where a chat turn streams. On a fresh scratch directory, `/` and `/workspace?open=about` both show set-up with no shell. Not walked by hand: split panes, the narrow drawer, the shortcut dialog, the Tasks Queue. Waiting for the merge; the shell's accessibility fixes follow it.
- 2026-12-22: A7's pull request 791, second round, head 6a0f323ce. In a scratch worktree: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, both pin recorders (records current), `npm run test:web` (128 files, 3,631 tests), 304 related Jest suites, both builds and the census pass; in the gallery on V4test, `_x_` after punctuation keeps the punctuation and a plain-text paste keeps its blank lines. A fresh reviewer ran React's plugins and the Angular spec's own action runner side by side: every first-round finding is fixed, all 302 recorded scenarios reproduce, and 60,000 untouched documents and 60,000 one-character edits match exactly. **It does not pass.** Blocking: a heading or quote button also converts the block after a selection that ends at that block's start; Enter (and a list button, heading button, Tab or a multi-line paste) drops the active bold or italic; and one finding kept private under `.claude/plans/`. Lesser: delete or Enter over a selection spanning blocks gives the wrong block type; Tab in a table leaves the editor; the pin's paste step bypasses the view's paste path; a pasted tab inside inline code or a link; block buttons losing inline formats; undeclared small departures; the spec harness's plugin list is a hand copy of the editor's. The row has now failed its checks twice after rework: a stop for the owner.
- 2026-12-22: the owner merged pull request 790 (8fea1784e); A6 is done. A8 is unblocked (A5 and A6 are in). The shell's accessibility fixes are next on `main`.
- 2026-12-22: A8 proposed as a cloud session card for the owner to start (a session cannot be started on a turn another session's message began). The shell's five accessibility fixes are made in both UIs in the working tree: `npx tsc`, `npm run typecheck:tests`, `npm run lint`, `npm run test:web` (1,818 tests) and 345 component Jest suites pass; the jsdom axe spec lost its two rows; the browser run was not repeated. Waiting for the owner's word to commit, and for a decision on A7's third round.
- 2026-12-22: the owner said to commit the shell's accessibility fixes (e2f2181d8, pushed, version 5.0.0-dev.60) and approved a third round for A7. A7's session was sent the second review's findings case by case, the private one included by message only, with a request to widen the action pin and to merge `main`.
- 2026-12-22: the owner started A8 as a cloud session (branch `claude/v5-a8-e2e`, cut from `main` at or after e2f2181d8).
