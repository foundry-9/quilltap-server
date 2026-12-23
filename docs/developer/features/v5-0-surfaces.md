# 5.0 spec 3 — The surfaces

**Status:** Proposed 2026-12-21, written against `HEAD` = 1d9cf53c1 (4.21.0-dev.15). Not started. Part of the [5.0 set](v5-0.md); run by [the runbook](v5-0-runbook.md). Needs [spec 2](v5-0-angular.md) through A8.

Every screen and dialog family of the React app is ported to Angular here, one **lane** per surface. A lane is one cloud session and one pull request (D15). The lanes are independent by construction: each owns its own React files, writes its own Angular directory, and edits no file another lane edits.

## 1. What is wanted

- All 27 tab kinds in `TAB_KINDS` and every dialog reachable from them, in Angular, doing what React does with the same words (D8, D10).
- Each lane finished by its gates and its census, mergeable on its own, usable the day it merges through `QUILLTAP_UI=angular`.
- No React file left unported or unaccounted for.

## 2. Out of scope

- Redesign, new features, the phone and tablet interface.
- Fixing React bugs in React. A bug found while porting is filed; the Angular surface reproduces the behaviour unless the bug cannot survive a port (a React-only race, say), in which case the lane records the difference.
- Deleting React. That is [spec 4](v5-0-cutover.md) C3.

## 3. Known state

Sizes are lines of TypeScript and TSX without tests, counted 2026-12-21. "Donor" is the directory under `apps/web/src/app/` in the shelved port, at baseline `624d0d25c`; "none" means the surface did not exist then; "reference" means it existed but the React side was rebuilt since, so the donor shows how something was done in Angular and is not a draft.

The largest masses: `components/chat` 33.6k, `components/settings` 21.0k, `app/salon` 17.3k, `components/tools` 10.0k, `components/wardrobe` 9.0k, `components/characters` 8.7k, `components/theme-editor` 7.3k, `components/custom-tools` 7.1k, `app/aurora` 6.7k.

## 4. The rules every lane keeps

### 4.1 Ownership

- **`web/port/lanes.json`** (written in spec 2 A2, deleted in C3) assigns every file under `components/`, `hooks/`, `lib/hooks/` and non-API `app/` to exactly one of: a lane here, a foundation phase of spec 2, or `not-ported` with a reason (a legacy redirect stub, dead code with its proof). A test fails on an unassigned file and on a file assigned twice. Directories are assigned by the table in §5; the loose files of `components/chat/` and `app/salon/[id]/` are assigned one by one in A2, by the lane definitions here, and the owner sees that assignment in A2's report.
- **A lane writes only** `web/src/app/surfaces/<its directories>/`, `web/e2e/<lane>/`, and `web/port/<lane>/` (its `divergences.md`). Its view files already exist: A6 creates `web/src/app/surfaces/<kind>/view.ts` for every tab kind as the not-ported pane, and the lane replaces its own.
- **A lane does not edit** the runbook, `docs/CHANGELOG.md`, `lanes.json`, `web/src/app/ui/`, `web/src/app/data/`, `web/src/app/workspace/` or anything outside `web/`, with two exceptions below. The coordinator marks the ledger and writes the changelog on `main` after the merge.
- **Exception: a missing shared piece.** A primitive or read function a lane needs and spec 2 did not build goes in its own small pull request first ("foundation fix: …"), which any waiting lane then merges from `main`.
- **Exception: pure logic in a React file.** Moved to `lib/` in its own behaviour-neutral pull request first (spec 2 §5.4), for the same reason.

### 4.2 The method

1. Run `scripts/port-census.ts <lane> --inventory` for the list of React files, actions, keys, hooks, strings and shortcuts the lane owns.
2. Read `docs/developer/rules/frontend.md`, `themes.md` and the rules file for the surface's area (CLAUDE.md's table).
3. Fetch the donor with `scripts/fetch-donor.sh` (it extracts the committed archive of the shelved app's `apps/web/src` at commit `c456013d8` into the ignored `.donor/apps/web/src/`; only that folder of the donor is there). For each donor component that enters, do the five steps of spec 2 §5.10. If the script fails, port from React alone and say so in the pull request.
4. Port from **today's React**. The donor is a draft; React is the specification.
5. Write the end-to-end flows the lane's row names, make them pass on the `react` project, then on `angular`.
6. Run the gates and the census. Record every remaining census line in `divergences.md` with one of the three accepted reasons.

### 4.3 Done

A lane's pull request is ready when:

- `npm run lint`, `npx tsc`, `npm run test:web` and the end-to-end job pass;
- `scripts/port-census.ts <lane> --check` is clean against its `divergences.md`;
- every spec brought from the donor passes, and new components have specs for their logic;
- its flows pass on both Playwright projects, and the axe project passes on its main states;
- the description lists: donor files harvested, files ported from React alone, each divergence, each bug filed, and anything left for a named later lane.

The coordinator checks the diff stays inside the lane's directories, runs the census itself, and opens the surface on V4test before asking the owner to merge.

### 4.4 Where two lanes meet

When one surface embeds a component another lane owns (the character page shows a Wardrobe card; a project shows an Atlas card), **the embedding lane owns the slot and the embedded lane owns the component.** Whichever merges second wires the two together. Until then the slot shows nothing and the embedding lane's `divergences.md` names the missing component; the census holds both lanes open on it, so it cannot be forgotten.

### 4.5 Drift

Before a lane opens its pull request it reads the [drift list](v5-0-runbook.md#9-the-react-drift-list) for React fixes to its files since it started, and applies them. A fix that lands after the lane merged is the coordinator's to carry over.

## 5. The lanes

Size: S under 2k lines of React, M 2k to 5k, L 5k to 12k, XL above. Needs lists lanes that must have merged first; every lane needs spec 2 complete.

### The Salon

| Lane | Surface | React source | Donor | Size | Needs |
|---|---|---|---|---|---|
| L1 | **Home.** The bands, the resume card, dynamic backgrounds. Tab `home`. | `components/homepage`, `components/dashboard`, `hooks/useDynamicBackground.ts` | `screens/home` (reference: rebuilt as bands) | S | — |
| L2 | **The chat list and New Chat.** The list, the four-question dialog, chat as characters or an autonomous room, casting defaults. Tab `salon-list`. | `app/salon/SalonListView.tsx`, `app/salon/new`, `components/new-chat` | `screens/salon` (list), `screens/new-chat` (reference: a screen there, a dialog here) | M | — |
| L3 | **The Salon: transcript, stream and composer.** The virtualized transcript, message rows, the stream lifecycle, sending, stopping, regenerating and alternates, edit any line with its impact warning, attachments, the composer on the A7 editor with its typeaheads, message navigation, search in a conversation, the narrow chat. Tab `salon`. | `app/salon/[id]/SalonView.tsx` and its `hooks/`, the message, transcript and composer files of `components/chat` and `app/salon/[id]/components`, `components/chat/lexical`, `components/chat/char-insert`, `components/chat/hooks` | `chat/` (transcript, composer, regeneration, render), `screens/salon` | XL | — |
| L4 | **The Salon: participants and the room.** The sidebar and participant cards, the turn strip, Turns mode, raise hand, impersonation, the Green Room, the autonomous-room and seatless notices, Concepts Named. | the sidebar, participant, turn and Green Room files of `components/chat` and `app/salon/[id]/components` | `chat/sidebar`, `chat/cast`, `autonomous/` | L | L3 |
| L5 | **The Salon: announcements and the Staff.** Announcement chips and groups, the Call Board and its dialog, whisper visibility, Carina's answers, the Concierge's retry, Pascal's interventions, the Storyteller, mail. | `app/salon/[id]/announcement-render-items.ts` and the announcement, Call Board, intervention and Storyteller files | `chat/storyteller`, the announcement parts of `chat/` | L | L3 |
| L6 | **The Salon: tools and agent runs.** The Tools dialog and "(no room)" marks, Run Tool, the custom-tools popup, dice and state, the agent-run log. | `components/chat/run-tool`, `components/agent-stream`, `components/state`, the tool files of `components/chat` | `chat/tools`, `chat/custom-tools` | M | L3 |
| L7 | **The Salon: settings, history and housekeeping.** The chat settings dialog with inherited-value labels, scene closing and running history, rename, tags, summary, merge, export, search and replace in a chat, the memory sidebar, the chat gallery, quick-hide. | `components/chat/scene-close`, `components/history`, `components/memory`, `components/tools/search-replace`, `components/quick-hide`, the settings and export files of `components/chat` | `chat/gallery`, `memory/`, `quick-hide/`, `search/` | L | L3 |
| L8 | **Document Mode.** The document and standalone-document tabs, the one autosave and conflict machine, the Read view, the diagram editor, JSON and CSS files in the code editor that spec 2 A7 builds, opening opposite the chat. Tabs `document`, `document-standalone`. | `components/markdown-editor`, the document files of `components/chat` and `app/salon/[id]/components`, `components/chat/diagrams` | `documents/` | L | L18 |
| L9 | **Terminals.** The terminal tab, the embedded terminal and its dialog. Tab `terminal`. | `components/terminal`, `app/salon/[id]/terminal` | `terminal/` | S | — |

### Characters and what they own

| Lane | Surface | React source | Donor | Size | Needs |
|---|---|---|---|---|---|
| L10 | **Aurora: the list and groups.** Character cards, filters, tags, groups and the group editor, delete with its cascade preview. Tab `aurora`. | `app/aurora` (list and `groups`), the list files of `components/characters`, `components/tags`, `components/character-delete-dialog.tsx` | `screens/characters/list`, `screens/groups` | M | — |
| L11 | **The character page.** One page with autosave: sections, cards, prompts and subprompts, the vault's health and repair, birthdays, progressions, public identity. Tab `character`. | `app/aurora/[id]`, the page files of `components/characters`, `components/character`, `components/subprompts`, `components/prompt-fields` | `screens/characters/view` and `edit` (reference: merged into one page), `subprompts/`, `progressions/` | L | L18 |
| L12 | **New character and the generators.** The new-character tab, the wizard, AI import, the optimizer, Summon From Lore. Tab `character-new`. | the generator files of `components/characters`, `components/settings/ai-import`, `components/import` | `screens/characters/new` and generators | M | L18 |
| L13 | **The Wardrobe.** Tiers, sets and pieces, wearing, image prompts, import from an image and from instructions, pronoun guidance. Tab `wardrobe`. | `components/wardrobe` | `wardrobe/` | L | L14 |
| L14 | **The item browser and the Inventory.** The browser the Wardrobe, the Atlas, Disguises and scenarios are all built on, and the Inventory itself. Tab `inventory`. **Four lanes need it; it goes first.** | `components/item-browser`, `components/inventory` | `item-browser/`, `inventory/` | M | — |
| L15 | **The Atlas.** The browser, entries, pictures, the lore wizard, the chips beside announcements. Tab `atlas`. | `components/atlas`, `lib/hooks/use-atlas.ts` | none | M | L14 |
| L16 | **Disguises.** The library, the editor, wearing and the ledger. | `components/disguises` | none | M | L14 |

### Projects and files

| Lane | Surface | React source | Donor | Size | Needs |
|---|---|---|---|---|---|
| L17 | **Prospero.** The project list and a project's page with its cards. Tab `prospero`. | `app/prospero`, `components/projects` | `screens/prospero` | M | L18 |
| L18 | **The Library browser, Files and Photos.** The one browser and its saved views, the pickers (`LibraryPickerModal`, `AvatarPicker`), the picture viewers, deleting with a list of uses, stray files. Tabs `files`, `photos`. **Many lanes need its pickers; it goes first.** | `components/library`, `components/files`, `components/images` except `generator`, `app/files`, `app/photos` | `images/`, `screens/files`, `screens/photos`, `document-browser/` (reference: replaced by the Library) | L | — |
| L19 | **The Scriptorium.** The store list, a store's page, managing stores, the previews (text, Markdown, PDF, Word, diagrams). Tab `scriptorium`. | `app/scriptorium` | `screens/scriptorium` | M | L18 |
| L20 | **Scenarios and the Scenario Builder.** Tab `scenarios`. | `components/scenarios`, `components/scenario`, `components/scenario-builder`, `app/scenarios` | `scenario/`, `scenario-builder/`, `screens/scenarios` | M | L14 |

### Settings

| Lane | Surface | React source | Donor | Size | Needs |
|---|---|---|---|---|---|
| L21 | **Settings: the page, the registry and appearance.** The page built from `lib/settings/registry.ts`, groups, search, the attention strip, section links, appearance and themes, tags. Tab `settings`. Its card slots are filled by L22 to L24. | `app/settings`, `components/settings/cards*`, `AttentionStrip.tsx`, `PersonaBadge.tsx`, `appearance`, `tags-tab.tsx` | `screens/settings` (reference: rebuilt on a registry) | M | — |
| L22 | **Settings: providers, profiles and plugins.** The one profile editor for connection, image and embedding profiles, API keys, the model manager, Auto-Configure, web search, the Plugins card. | `components/profiles`, `components/image-profiles`, `components/web-search`, and under `components/settings`: `connection-profiles`, `embedding-profiles`, `api-keys`, `plugins`, `model-selector.tsx`; the non-context files of `components/providers` | `screens/settings/providers`, `images` (reference: one editor now); plugins: none | L | L21 |
| L23 | **Settings: chat, memory, the Concierge and the system.** Every remaining card. | under `components/settings`: `chat-settings`, `concierge-settings`, `core-whisper`, `history`, `prompts`, `roleplay-templates`, `calliope`, the lock and passphrase cards; under `components/tools`: the memory cards, the autonomous-rooms, delete-data, summary-regenerate, LLM-logs and capabilities-report cards | `screens/settings/chat`, `concierge`, `memory`, `system`, `templates`; `almanack/` | XL | L21 |
| L24 | **Backup, restore, import and export.** | under `components/tools`: the backup, restore, import and export dialogs and cards, `import-export`, `restore`; `components/qtap` | `screens/settings/system` | M | L21 |
| L25 | **The setup wizard in Settings.** Tab `settings-wizard`. | `components/setup-wizard` | `screens/settings/wizard` | M | L22 |

### Studio tools and the rest

| Lane | Surface | React source | Donor | Size | Needs |
|---|---|---|---|---|---|
| L26 | **The Brahma Console.** Including the Writing Assistant, attachments, SQL cards and the context dialog. Tab `brahma`. | `components/brahma-console` | `brahma/` | M | L6 (the agent-run log) |
| L27 | **Pascal's Workbench.** Tab `custom-tools`. | `components/custom-tools`, `app/custom-tools` | `screens/custom-tools`; `pascal/` and `progressions/` are twins and become imports | L | L6 |
| L28 | **Calliope: specimens and the inspector.** Every catalogued hook has a specimen, and the coverage test runs against Angular. Tab `theme-specimens`. | `components/theme-specimens`, `components/theme-inspect` | none | M | — |
| L29 | **Calliope's Atelier.** Drafts, live preview, the token controls, fonts, images, icons and the manifest, custom CSS, export and import, and Calliope the assistant. Tab `theme-editor`. | `components/theme-editor`, `app/calliope` | none | L | L28 |
| L30 | **The Generate Image studio.** Tab `generate-image`. | `components/images/generator`, `app/generate-image` | `screens/generate-image` (reference: rebuilt as a studio) | S | — |
| L31 | **Help.** The help dialog and tab, the Guide, the topic reader, help chats. | `components/help-chat` | `help/` | M | L3 (it shares the stream reader and message rows) |
| L32 | **Search & Replace, Profile and About.** Tabs `search-replace`, `profile`, `about`. | `components/tools/global-search-replace`, `app/search-replace`, `components/profile`, `app/profile`, `app/about` | `screens/profile`, `screens/about`; Search & Replace: none | S | — |

### Flows each lane proves end to end

A lane writes at least these, by role and name, passing on both Playwright projects. A lane may add more.

| Lane | Flows |
|---|---|
| L1 | Home shows recent chats; a resume card opens its chat |
| L2 | Start a chat with one character; start one as two characters; start an autonomous room |
| L3 | Send and receive a streamed reply; stop a turn; regenerate and switch alternates; edit a line; attach a file; a failed send shows its reason beside Resend |
| L4 | Add and remove a participant; change Turns mode; raise a hand; set what a character carries in the Green Room |
| L5 | An announcement chip opens; the Call Board appears above 960 pixels and folds; an intervention is answered |
| L6 | Run a tool from the dialog; a tool loop shows its run log; roll dice |
| L7 | Change a chat setting and see where an inherited one comes from; close a scene; export a chat; search and replace in a chat |
| L8 | Open a document opposite a chat; edit, autosave and reload; a conflict is offered; a diagram file draws |
| L9 | Open a terminal, run a command, close it |
| L10 | Filter the list; make a group; delete a character and see the cascade |
| L11 | Edit a field and see it saved without a button; repair a vault; add a subprompt |
| L12 | Create a character by hand; import one from a card |
| L13 | Make a piece, wear it, wear a set |
| L14 | Add an item, give it to a character |
| L15 | Make an entry, attach a picture, find it from a chat's chip |
| L16 | Make a disguise, wear it in a chat, read the ledger |
| L17 | Make a project, add a character and a store, open its chats |
| L18 | Upload, move and delete a file; pick an avatar; view a picture full-screen |
| L19 | Make a store, preview a Markdown file and a PDF, rename the store |
| L20 | Make a scenario; build one with the Scenario Builder |
| L21 | Search settings; follow a `?section=` link; switch a theme |
| L22 | Make a connection profile and test it; add an API key; switch a plugin off and on |
| L23 | Change a memory setting; change a Concierge setting; open the capabilities report |
| L24 | Back up; restore the backup into a fresh instance; export and import a character |
| L25 | Run the wizard to a working profile |
| L26 | Ask the Console a question; attach a file; save a writing output |
| L27 | Make a custom tool, run it, see its effect on state |
| L28 | The specimen gallery shows every hook; inspect mode names one |
| L29 | Make a draft, change a colour, see the preview change, export it, install it |
| L30 | Generate a picture from options; find it in the attempt log |
| L31 | Search help; open a topic; ask a help chat |
| L32 | Preview and run a global replace; edit the profile; read About |

## 6. Order

The lanes with no Needs can start the day spec 2 finishes: L1, L2, L3, L9, L10, L14, L18, L21, L28, L30, L32. **L3, L14, L18 and L21 are the four that unblock the most and go in the first group whatever else does.** The runbook's stage 4 lists the groups. No more than six lanes run at once unless the owner raises it.

L3 is the one XL lane whose shape is risk and not volume. It gets a second review from a fresh reader, and the owner uses the Angular Salon on V4test for a real conversation before it merges.

## 7. Verification

§4.3 for each lane. For the set: `scripts/port-census.ts --all --check`, the completeness test over `lanes.json`, and both Playwright projects, all in [spec 4](v5-0-cutover.md) C1.

## 8. Decisions

**From the owner** ([the index](v5-0.md#decisions)): D7, D8, D10, D15, D16.

**Settled in this spec.** Each stands unless overruled before the lanes start.

| Choice | Why |
|---|---|
| One lane is one pull request from one cloud session | D15; small enough to review, large enough to be a whole surface |
| Every React UI file is assigned in `lanes.json` and a test holds it | "Everything 4.21 has" needs a list that cannot leak |
| A lane writes only its own directories; shared pieces go in their own pull request first | Thirty parallel sessions with no merge conflicts |
| The embedding lane owns the slot, the embedded lane the component | No lane waits on another for a card |
| The donor is fetched at a pinned commit into an ignored folder | A cloud session has no sibling checkout; the donor never enters this repository's history in bulk |
| A React bug is ported as it is, and filed | D8: there must always be a reference to compare against |
| At most six lanes at once | Review capacity and usage limits; the owner can raise it |
| Lanes run on a model below the coordinator's | The work is well specified; the coordinator keeps the stronger model for checking |

## 9. What landed

*One line per lane as it merges: the date, the pull request, the divergences count, and anything handed to another lane.*
- **L28** (2026-12-22, pull request 793): `web/src/app/surfaces/theme-specimens/`. The gallery, all 251 specimens, the inspector (`InspectService`, layer, panel, toggle) and the open-gallery button. Left for L31: the help button beside the heading. Left for L29: the paths that need an open draft are covered by unit specs only; use `InspectService.registerEditor`, `qt-inspect-toggle`, `qt-open-gallery-button` and `injectOpenSpecimenGallery()`. For L3: `web/src/app/ui/quill-animation.ts` is the thinking mark; reuse it. React behaviour ported as it is: with the inspector panel open, choosing a second element and pressing "Write CSS for this" writes the first element's selector; an element with two hooks is named by the first in the catalogue; the gallery says "wearing default" for the house theme. Known audit rows, all in React's specimen markup: tab-strip specimens (`aria-required-children`, `aria-required-parent`), the rail-label specimen's link name, and on Linux only two specimens overflowing their stage.
- **L14** (2026-12-22, pull request 794): `web/src/app/surfaces/item-browser/` and `web/src/app/surfaces/inventory/`. The shared item browser (list, editor frame, image viewer, folder browser state) and the Inventory tab and dialog. Left for L18: the full-screen image frame (`FULL_SCREEN_IMAGE_FRAME`). Left for L3: the save-image dialog (`SAVE_IMAGE_DIALOG`) and opening the Inventory from the Salon. Left for L11: opening it from a character's page. Both call the root service `InventoryDialog`.
- **L21** (2026-12-22, pull request 795): `web/src/app/surfaces/settings/`. The Settings page shell, its registry, and the cards `setup-wizard`, `providers` (shell), `appearance`, `tags` and `tasks-queue`; `ui/tag-badge.ts`. Left: every other card body through `SETTINGS_CARD_VIEWS` (L22 to L27), the Providers card's parts (`PROVIDERS_CARD_PARTS`, L22), help buttons (L31).
- **L18** (2026-12-22, pull request 795): `web/src/app/surfaces/library/`, tabs `files` and `photos`. Lists and tiles, folders, uploads, previews, the full-screen viewer, albums, the avatar picker, the chat gallery modal; `ui/hidden-image-tile.ts`; the preview language map moved to `lib/library/text-preview.ts`. Left: Generate with AI (`ImageGenerationDoor`, L30), diagrams (L8), `qtap://` links (L24), the gallery's enlarged picture (L7) and save dialog (L3), `IMAGES_HIDDEN` (L7).
- **L10** (2026-12-22, pull request 795): `web/src/app/surfaces/aurora/`, tab `aurora`. The Characters list, groups, the page's actions and imports. A character card opens a `character` tab; React draws the character page in place inside the Characters tab, which L11 restores.
- **L1** (2026-12-22, pull request 802): `web/src/app/surfaces/home/`, tab `home`. Home, its bands and portrait cards, the dynamic background (`injectDynamicBackground`, for L11 and L17), and the rail's Theme and Quick-hide panels. `HIDES_BY_TAGS` reads `QuickHideState` (`data/quick-hide.ts`), which L7 provides; until then Home hides nothing. Left: the Create Project dialog (L17), the Concierge mark (L5).
- **L2** (2026-12-22, pull request 802): `surfaces/salon-list/` and `surfaces/new-chat/`, tab `salon-list`. The chat list, the chat card (`qt-chat-card`, for L11 and L17), New Chat (`NewChatDialogs`, `injectNewChatDialog()`), Edit Enclave (`qt-edit-enclave-modal`), `ui/chat-actions.ts`. One provider for the subsystem backdrop in `app.config.ts`. Left as marked slots in the form: outfits (L13), scenarios (L20), Arrives as (L16), the image profile (L22), date and time (L23), subprompts (L11), import (L12), the Concierge mark (L5), `ChatVisibility` (L7).
- **L9** (2026-12-22, pull request 802): `surfaces/terminal/`, tab `terminal`. The terminal, its pane, embed, dialog launcher, session picker and `TerminalMode`. Nothing in Angular opens a terminal until the Salon does: its flows are `notPortedYet('L3')`. L3 provides `TerminalMode`, draws the pane only once the tab's element exists, and deletes those marks. L5 embeds the dialog launcher in the Call Board; L8 uses `qt-tab-portal-host`.
- **L15** (2026-12-22, pull request 802): `surfaces/atlas/`, tab `atlas`. The Atlas browser, editor, lore wizard, lorebook import and transfer; the root service `AtlasDialog`; `qt-atlas-panel` (L17), `qt-atlas-alias-input` (L16). Shared: `data/agent-stream-run.ts`, `ui/agent-run-progress.ts`, `ui/thinking-block.ts`, and `ITEM_PICTURE_FRAME`, which joins the item browser to the full-screen viewer (the Inventory provides it too). Left: the chips and the Salon's Atlas button (L3 to L5), the Markdown toolbar (L8).
- **L30** (2026-12-22, pull request 802): `surfaces/generate-image/`, tab `generate-image`. The studio, its session and attempt log, the Salon's dialog and the quick Generate with AI dialog (`ImageGenerationDialogs`, which fills L18's door). Shared: `ui/image-profile-picker.ts` and `ui/provider-options-panel.ts` (React files of L22's, ported here), `lib/schemas/participant-seats.ts`. The e2e provider stand-in answers image requests. Left: `PICTURE_MODAL` and opening the Salon dialog (L3).
- **L32** (2026-12-22, pull request 802): `surfaces/search-replace/`, `surfaces/profile/`, `surfaces/about/`. Second review of Search and Replace found no way to send an unconfirmed replace. Left: help buttons (L31).
- **L11** (2026-12-23, pull request 805): `surfaces/character/`. The character page, drawn in place inside the Characters tab (an address `/aurora/<id>` opens a `character` tab). Offers `qt-character-page`, `qt-subprompt-picker`, `qt-pronouns-field`, the facts and dossier fields, `ProseEditor`, `qt-section-card`. Shows what was typed where React's `useHeldValue` does not (issue 803). Left: the kind picker, AI Wizard and optimizer (L12), memories and the log viewer (L7).
- **L12** (2026-12-23, pull request 810): `surfaces/character-new/`, tab `character-new`. The New Character form and kind picker, the AI Wizard, the optimizer, Summon From Lore, the SillyTavern chat import; `data/event-stream.ts` (`postEventStream`) for generators that send their own event types. Asks before replacing what was written and repeats no write, where React does not (issue 811). `qt-summon-from-lore-modal` waits for the Salon's Add Character dialog (L4).
- **L13** (2026-12-23, pull request 805): `surfaces/wardrobe/`, tab `wardrobe`. The Wardrobe over the item browser; the root service `WardrobeDialog`; `qt-outfit-selector` (in New Chat), `qt-outfit-slots-preview` (L4), `qt-wardrobe-reference-picker` (L27). Left: the in-a-chat flow (L4).
- **L16** (2026-12-23, pull request 805): `surfaces/disguises/`. The library (`DisguisesDialog`, `qt-disguises-panel`), `qt-disguise-selector` (in New Chat; L4 and L7 use it), `qt-change-of-face-dialog` and `DISGUISE_OVERLAY` for the Salon (L3 to L5).
- **L17** (2026-12-23, pull request 805): `surfaces/prospero/`, tab `prospero`. The Projects list, the project page and its cards, the root service `NewProjectDialog` (Home opens it). Left: tool settings and state dialogs (L6), History (L7).
- **L19** (2026-12-23, pull request 805): `surfaces/scriptorium/`, tab `scriptorium`. Stores, their pages over the library browser, create, edit, convert and deconvert; `qt-directory-picker`.
- **L20** (2026-12-23, pull request 805): `surfaces/scenarios/`, tab `scenarios`. The manager, editor, select, browser and Scenario Builder; in New Chat, on a group's page and on a project's. The Salon's `ChatScenarioControl` is L3's to assemble from them.
- **L21 to L23** (2026-12-23, pull request 805): every Settings card. L22: `surfaces/settings-providers/` (API keys, connection, image and embedding profiles, plugins, web search; `qt-profile-editor-host`; `provider-models.ts` for L25). L23: `surfaces/settings-cards/` (55 cards; `qt-timestamp-config-card`, `qt-aesthetic-editor-field`, `qt-inline-brahma-profile-select`). Still empty in `SETTINGS_CARD_PARTS`: `logViewer` and `maintenanceDialog` (L7), `stateEditor` (L6).
- **L24** (2026-12-23, pull request 805): `surfaces/settings-data/` and `surfaces/qtap-links/`. Backup, restore, import, export; `QtapLinks` and `dressQtapLinks`. Independently reviewed. Stricter than React on purpose (issue 804). The wizard modal has a `guarded` primary action. Left: `ChatDocumentOpener` (L8), `ChatImageViewer` (L3).
- **L29** (2026-12-23, pull request 805): `surfaces/theme-editor/`, tab `theme-editor`. The Atelier and Calliope's panel. Shared console pieces for L26 and L31: `data/console-stream.ts`, `data/console-attachments.ts`, `ui/help-chat-composer.ts`, `ui/console-model-picker.ts`.
- **L25** (2026-12-23, pull request 808): `surfaces/settings-wizard/`, tab `settings-wizard`. The provider setup wizard (`qt-provider-wizard`, `mode="setup"` or `"settings"`); first run's third step is this wizard, as in React, and the minimal step A5 built is gone. Its shared state is `lib/ui/first-run/wizard-state.ts`.
- **L3** (2026-12-23, pull request 814): `surfaces/salon/`, tab `salon`. The chat itself: loading a chat, the transcript (`qt-message-row`), the composer on the Lexical editor, send, stream, Stop, regenerate, edit, delete, Resend, re-attribute, and updates arriving from elsewhere. Terminals (L9), the Atlas chip (L15), Generate Image (L30), disguises (L16) and `qtap://` links are connected. A line's actions wait until the line is saved; a line sent while a turn is closing goes when it has closed; the newest message is in view when a chat's tab comes back. Left for L4: the sidebar and participant controls, and what resumes a paused room. For L5: Staff announcements. For L6: tool results. For L7: memories, the gallery and quick-hide. Document Mode has joined it (L8). The owner's own conversation in it (runbook §6) was held by the coordinator on V4test under the owner's hand-off of 2026-12-22. React faults it does not copy are in issue 807.
- **L8** (2026-12-23, pull request 813): `surfaces/document/`. The document pane, the standalone document tab, the picker, diagrams (`DIAGRAM_FILE_DRAWER`, `DOCUMENT_EMBEDS`), and a chat's documents (`ChatDocuments`, `qt-chat-document-panes`, `ChatDocumentOpener`). One formatting toolbar (`qt-formatting-toolbar`) and one Markdown field (`web/src/app/ui/markdown-field.ts`), used by the character page, scenarios, the Atlas, projects, groups, New Chat, Settings cards and the Wardrobe. In both UIs a save refused because the file changed elsewhere writes nothing until the person keeps their text, takes the other version, or keeps both under a copy name; `write-document` has `createOnly`. It is joined to the Salon's view by `qt-salon-documents` and `surfaces/document/salon-pieces.ts` (the toolbar over the composer, the panes beside the chat, the picker, the file-conflict dialog, a `qtap://` link to a document, a message's diagrams). React faults it does not copy are in issue 806.
- **L31** (2026-12-23, pull request 824): `surfaces/help/`. The help dialog with its Guide and Ask tabs, the topic reader and help chats; there is no Help tab, as in React. `HelpChat` provides `HelpTopics` and `HelpChatDoor`, so every "open Help at this topic" button other lanes left works. It reuses `qt-message-body` (L3) and `qt-help-chat-composer` (L29), and adds `ui/console-bubble.ts` for L26. A real tool call in a help chat is not proven end to end: the stand-in could not make one when the lane ran (L6 has since taught it to). React faults it does not copy are in issue 822.
- **L5** (2026-12-23, pull request 833): `surfaces/salon-staff/`. The Call Board, announcement chips and groups, the Courier's bubble, the Concierge's mark, badge and retries (`SalonSession.retryPicture`, `retryBackground`, `retryRefusal`), Inform, the whisper dialog (`SalonDialogs.open('whisper', { participantId })`), Insert Announcement, Compose Mail, the Storyteller board, and the held-roll dialog. New in `ui/` and the gallery: `qt-seat-thumb`, `qt-custom-tool-params-form` (space it with `gap`; its host is `display: contents`), `qt-voice-rewrite-review-panel`, `[qtShownValue]`. Left for L6: the agent-run log in a held roll and the tool card on the Call Board. For L7: scene dividers in a notice-tail row and after a chip group. React faults it does not copy are in issue 826.
- **L6** (2026-12-23, pull request 830): `surfaces/salon-tools/`. Tool calls and results in the transcript (`qt-tool-message`), pending tool calls, Run Tool with its schema form (`qt-schema-form`), the custom-tools button and dialog, dice, the tool settings with their "(no room)" marks (`qt-project-tool-settings`), the state editor (`qt-state-editor`, `applyStateEdit`), and the agent-run log (`qt-agent-run-log` with `[scope]` and `[variant]`, `injectAgentRuns(scope)`). "Try uncensored", the run log in a held roll and the tool card on the Call Board are connected to L5. The end-to-end provider stand-in can answer with tool calls. Left for L4: the sidebar's Tools, Run Tool and State buttons (`SalonDialogs.open('tool-settings' | 'run-tool' | 'state-editor')`). For L27: the `custom-tools` tab. React faults it does not copy are in issue 825.
- **L27** (2026-12-23, pull request 840): `surfaces/custom-tools/`, tab `custom-tools`. Pascal's Workbench: the library, the editor with its destination picker, the builder form (parameters, roll, oracle, trigger phrases, gate, outcomes, side effects), condition chips, the proving bench, and saving, renaming and conflicts. Shared logic is in `lib/ui/custom-tools/`; `lib/pascal/workbench.types.ts` and `run-result.types.ts` keep server code out of the web build. In both UIs a numeric parameter whose default is drawn from `$state` or `$inventory` is judged by its fallback (`lib/pascal/tool-draft.ts`). No slots left. React faults it does not copy are in issue 841.
- **L26** (2026-12-23, pull request 842): `surfaces/brahma/`, tab `brahma`. The Console as a tab and as the floating dialog with its launcher (`BrahmaConsoleDoor`), past conversations, SQL cards (display only), attachments, the Writing Assistant's output card with saving to a document store, and the context bar and dialog. It reuses the shared composer, `data/console-stream.ts`, the model picker, `qt-console-bubble` and `qt-message-body`; it mounts no `qt-agent-run-log`, as React mounts none there. The destination pickers of L14 and L18 gain `highlightChanged` and `destinationChanged`. `web/src/app/ui/keep-newest-in-view.ts` keeps the end of the Console's, Help's and Calliope's transcripts in view. A waiting picture's thumbnail is a data URL in both UIs (`lib/console-engine/picture-preview.ts`, issue 844). React faults it does not copy are in issue 843.
- **L7** (2026-12-23, pull request 837): `surfaces/salon-keeping/`, quick-hide's state in `ui/quick-hide.ts`. The chat's settings, history and housekeeping: the gallery, scene closing, search and replace in a chat, memory upkeep and its rehearsal, the copy-chat-id button and quick-hide. `SALON_PIECE_PROVIDERS` is what `salon-pieces.ts` exports now. The sidebar that opens most of these is L4's; `web/e2e/l7/sidebar.spec.ts` is declared for L4 until it lands. On the way it fixed a settings card's lazily drawn part reaching the page before its inputs (L23), and the shared audit helper now waits for scrolling to stop.
- **L4** (2026-12-23, pull request 848): `surfaces/salon-room/`. The chat's sidebar and its folded strip, participant cards, turn order and the queue, the speaker selector and Speak as, raised hands, pause and resume, Add Character, Create New NPC, the LLM-profile and all-paused dialogs, In Their Own Words, the Green Room, Concepts Named and the autonomous-room notices. A change to the chat made in this Salon goes through `SalonChatData.changing()` (`session.change()`), so a read already under way does not put old fields back. The sidebar is drawn with the chat (`view.ts` uses it directly, not through a slot). `lib/ui/first-field.ts` and `lib/ui/salon/seat-face-label.ts` are shared with React. With L4 no spec is marked `notPortedYet`, and every lane is on `main`.
