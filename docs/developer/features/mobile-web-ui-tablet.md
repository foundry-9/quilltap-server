# Mobile web interface 4 — Tablets

**Status:** Designed 2026-12-16. Not built. **To be re-read against the Angular app before it is started:** the file and component names below are the React app's, deleted in 5.0; [the doors in the Angular app](mobile-web-ui.md#the-doors-in-the-angular-app) gives the new ones. Tracked by #710. Part of the [mobile web interface set](mobile-web-ui.md); read its vocabulary and rules first. Needs the [foundations](mobile-web-ui-foundations.md). T1 and T2 need nothing from the phone specs except the tab switcher (spec 2, S2) and the compact chat controls (spec 3, P2 and P3); if tablets come first, those pieces are built here instead.

A tablet gets every surface (owner's decision 5). It keeps the desktop's shape: the rail, the page toolbar, the tab strip, dialogs as boxes where there is room. What changes is that everything must work with a finger, with an on-screen keyboard that covers a third of the screen, and at a width where two panes do not fit.

Two cases, by the index's rule 1:

- **Medium width** (640 to 1,023 px): a tablet held upright. Layout changes: one pane at a time, a tighter toolbar.
- **A coarse pointer at any width**: a tablet either way up, a phone. Control changes: targets, fields, tooltips, sheets for menus, the chat's compact controls. The foundations did most of this; this spec does what is left, surface by surface.

A tablet on its side is wide with a coarse pointer: the desktop's layout, touch controls.

## What is wanted

- At 768 × 1024, one pane 712 pixels wide instead of two of 352.
- A chat on a tablet with the composer visible above the keyboard, controls a finger can hit, and a message row that keeps its portrait column when there is room.
- Every authoring and administration surface usable by touch: no overflow, no control too small or hidden, forms that stack when their container is narrow.
- A terminal that can be driven from a touch keyboard.
- The stray breakpoints gone: every width in the stylesheets named.

## Out of scope

- A second layout of any surface just for tablets. A tablet uses the desktop's layout or, in a narrow pane, the phone's.
- Hover previews, drag-to-split and the other mouse conveniences: they stay for a mouse and each has its touch control from the foundations.
- Detecting a hardware keyboard. With one attached, an iPad still reports a coarse pointer; the touch-Return setting is how the operator says what Return does.
- Pen input.

## Known state (surveyed 2026-12-16)

Measured at 768 × 1024 (the index has the numbers): a restored split is two 352 px panes; rail 56, toolbar 60, strip 56, footer 53; 285 of 292 controls under 44 px; the composer's Open document button missing (#707). That emulation reported a fine pointer, so nothing touch-specific has been observed at all.

The stray breakpoints, and where each goes:

| Stray | What it does | Becomes |
|---|---|---|
| `_surfaces.css`, `max-width: 640px` | Hides the Console's writing-switch label | The narrow query (it is off by one today) |
| `_settings.css`, `min-width: 768px`, three times | The settings rail beside the cards, or a select above them | `@container qt-pane (min-width: 48rem)` (T5) |
| `_layout.css`, `min-width: 768px`, four `.qt-navbar-*` rules | The old navbar's dropdown and submenu | Check they are still used (the rail replaced the navbar); delete if not |
| `_layout.css`, `min-width: 768px`, `.qt-page-toolbar-left` | Reserves the toolbar's left width | The medium-and-wide query (T1) |
| `_layout.css`, `min-width: 640px` and `1024px`, `.qt-card-grid-2` / `-3` | Card columns by the viewport | `@container qt-pane` (T1) |
| `_disguise-salon.css`, `min-width: 768px` | The disguise dialog's two columns | The dialog's container (spec 3, P4) |
| `_chat.css`, `max-width: 1025px` | Hides Open document | Deleted (F7) |
| `globals.css`, `max-width: 768px` | `overflow-x: clip` on `html`, `body`, `main` | Every width: the page never scrolls sideways |
| `search-bar.tsx`, `innerWidth >= 768` and `md:` classes | The inline search field or an icon | `useWidthClass()`: an icon when narrow, the field otherwise (T1) |
| `content-width-provider.tsx`, 1,000 px | Whether the content-width toggle is offered | `useWidthClass() === 'wide'` (T1) |

When T1 to T6 are done, `layout-queries.test.ts`'s baseline of strays is empty.

Per surface, the surveys' findings are listed in each phase below with the change.

## Design

### T1. The shell at medium width and by touch

**One pane at a time** (choice C14). `WorkspaceHost` draws both panes of a split only when the width class is wide. At medium, as when narrow, it draws the focused pane, keeps the other mounted and hidden, and does not change the saved layout. `isTabShown(state, tabId, onePane)` takes the same flag for both. Widening the window restores the split as it was.

**Reaching the other pane's tabs.** The tab strip stays at medium and shows the focused pane's tabs. At its end, on medium width and on any coarse pointer, is an **All tabs** button with the count. It opens the tab switcher's list (spec 2, S2: the same component, here a menu through `useFixedMenu` instead of a screen): both panes' tabs, a chat's documents under it, choose one and its pane comes to the front. No separate pane switch.

**The strip by touch.** A tab is as tall as the touch target; its close button has the target's hit area; the active tab shows its menu button (F7), which is how a tab is moved, split off or closed without a drag. The strip scrolls sideways by touch as it does by wheel.

**The rail** keeps its width. Its buttons have the touch target (F3). Its flyouts open on a tap, as now, and place themselves by `visibleViewportRect()` instead of `window.innerHeight`.

**The page toolbar** at medium is one row. Between 640 and 767 px its right group can overflow today, so at medium width the queue chips and room badges collapse into one **Activity** button (the activity dot and a count) that opens the two list sections built for the phone's drawer (spec 2, S3) as a popover. At wide they are chips as now, each with the target's hit area. The search field is inline at medium and wide; its dropdown is `min(24rem, 100%)` of the toolbar's centre instead of a fixed `w-96`.

**The footer** is not drawn on a coarse pointer (choice C5; the rule is in `_touch.css` from spec 2, S1). **The Console launcher** stays at medium and wide, offset by the safe areas; its window follows F6.

**Card grids.** `.qt-card-grid-2` and `.qt-card-grid-3` count columns by their pane (`@container qt-pane`), so a list page in half of a split is not laid out as if it had the whole window.

### T2. The chat by touch

**Controls follow the pointer** (choice C15). On a coarse pointer, at any width, the chat uses:

- the compact message actions (spec 3, P2): the pager, More, and Copy and Regenerate on the latest reply;
- the compact composer (spec 3, P3): Tools, the editor, the action slot; the turn strip on one line; the chips in one scrolling row; the one-row formatting toolbar.

The rules are the ones the `qt-salon` container query already applies to a narrow chat, repeated under `@media (pointer: coarse)` in `_touch.css` (CSS cannot join a media query and a container query in one rule; a test added in this phase compares the two blocks' declarations so they cannot drift).

**Layout still follows width.** In a chat wider than 639 px the message row keeps the desktop's portrait column, on a tablet as on a desktop.

**Participants.** At medium width the participant column opens over the chat (the overlay the narrow layout uses), and the collapsed strip stays as its handle; inline beside the chat it would leave the chat narrower than a phone. At wide it is inline as now, and its resizer drags by touch (F7).

**The keyboard.** With F2 the layout shrinks to the visible height on a tablet too, so the composer stays above the keyboard; `useAutoScroll`'s re-pin (P3) keeps the latest message in view. The composer is not focused unasked on a coarse pointer (P3).

**Return.** On a tablet Return adds a line by default, as on a phone (the touch-Return setting). An operator with a hardware keyboard switches it in Settings; `help/phones-and-tablets.md` says so.

**Documents and the terminal** open as tabs in the other pane: side by side at wide, behind All tabs at medium.

### T3. Characters and objects

Each line is a finding and its change. Layout changes answer to the container named.

| Where | Today | Change |
|---|---|---|
| Character page header, `CharacterHeader.tsx` | Sticky at every size; in a pane under 640 px it grows past the pane | Spec 3, P6 handles a narrow pane. In a wider pane it stays sticky only when the pane is at least 40rem tall; otherwise it scrolls with the page |
| Sticky editor toolbars, `.qt-doc-toolbar-sticky` | `top: 0`, so they slide under the sticky header | `top` is the header's height, from a variable the header sets |
| New character, `NewCharacterView.tsx` | Create and Cancel at the end of a long form; the title row does not wrap | The two buttons in a foot fixed to the pane's bottom; the title row wraps |
| AI Wizard, Optimizer, Progression editor | A step indicator wider than its dialog; two date fields side by side; a fixed `grid-cols-3` | The compact indicator (spec 2, S4); `qt-form-grid-2` / `-3` (F5) |
| Wardrobe dialog and tab, `wardrobe-control-dialog.tsx` | `md:grid-cols-2` by the viewport: one very long column below 768, two cramped ones above | By its container. Under 56rem the browser and the outfit pane (Live outfit, Outfit Builder, History) are two tabs of one column, not one after the other |
| Item browsers, `FolderBrowserShell.tsx`, `ItemControlDialogShell.tsx` | A list capped at `55cqh` inside a scrolling tab; a header select capped at `max-w-md` | The cap applies only inside a dialog or a card; as a tab the page scrolls. The select takes the row in a narrow container |
| Wardrobe rows, `wardrobe-item-row.tsx` | Wear, Try on and a slot menu beside a two-line title | In a row under 28rem they move into the row's menu |
| Item editors, the browsers' search fields | `qt-input-sm` at 12 px | 16 px on a coarse pointer (F3) |
| A wardrobe item's picture history, `WardrobeItemImageSection.tsx` | Make current and Delete appear on hover and take a tap while invisible | Visible (F4); Delete asks as now |
| Import from image, the import wizard | "Click to select or drag and drop" | On a coarse pointer the words are "Choose a file" (`useCoarsePointer()`); the file input is unchanged |
| Memory list and card, `memory-list.tsx`, `memory-card.tsx` | A header row that does not wrap; a search field with `min-w-[200px]`; a sort toggle that shows only an arrow | The row wraps; the field takes the row in a narrow container; the toggle has its words |
| Maintenance and Rename/Replace dialogs | Tables in a short scroller; `grid-cols-3` statistics | Tables scroll sideways inside their own box with `overscroll-behavior: contain`; statistics by container |
| Character list card, Scenarios card, Prompt list | Icon-only buttons explained only by `title` | Each gets a `Tooltip` (so a long press names it) beside its `aria-label` |
| Tag editor's suggestions | `absolute`, `whitespace-nowrap`, not fitted | Through `useFixedMenu` (F5) |

### T4. The library and documents

| Where | Today | Change |
|---|---|---|
| Scriptorium list card, `DocumentStoreCard.tsx` | A `grid-cols-3` statistics strip; icon-only Edit and Delete; scan and conversion errors only in `title` | Statistics by container; `Tooltip`s; an error is a visible line on the card |
| Directory picker | Browses the server's folders with no word about whose they are | Its heading says "Folders on the machine that runs Quilltap" (rule 9) |
| Project page, `FilesCard` | A file list capped at `55cqh` in a card; Browse All Files with `min-h-[400px]` | Kept in the card; the minimum height goes in a narrow dialog |
| Library grid and rows | Spec 3, P6 for a narrow pane | At medium and wide by touch: the ⋮ targets (F3), the status mark at every width, the select bar padded by the safe area |
| Photo gallery dialog, `PhotoGalleryModal.tsx` | Thumbnail sizes and the container's width computed in pixels; Save, Download and Delete on hover | Sizes by container; the buttons visible (F4) |
| Picture viewers | Spec 3, P2 | The same gestures on a tablet; nothing more |
| Document Mode toolbar | Wraps into rows when its pane is narrow; at the top of the pane | One scrolling row whenever it would wrap (`@container qt-pane`). On a coarse pointer it is docked at the pane's foot, over the on-screen keyboard, at any width |
| Document Mode header | 28 px buttons | The touch target (F3) |
| `SplitLayout`, `RightPaneVerticalSplit`, `useResizableDivider.ts` | Dividers that drag by mouse events; chat and document minimum widths of 320 and 360 px | Check whether anything inside the workspace still renders `SplitLayout`. If nothing does, delete it and its CSS. If something does, its dividers move to pointer events |
| Code editor | Tab and Shift+Tab only; problem tooltips on hover (a list below covers them) | Indent and Outdent buttons (F7) |
| PDF and file preview | Spec 3, P5 | The same on a tablet |
| Generate Image dialog | Unconditional `grid-cols-2` three times | `qt-form-grid-2` |
| Search dialog | Key hints in its footer | Not drawn on a coarse pointer (spec 3, P7) |

### T5. Settings, profiles and first run

| Where | Today | Change |
|---|---|---|
| Settings layout, `SettingsView.tsx`, `_settings.css` | A rail beside the cards at a 768 px viewport, a select below it | By the pane: the rail at 48rem and up, the select below. In half of a split on a wide screen it is the select |
| Persona chips | Fourteen chips wrapping into rows; each chip's description only in `title` | One scrolling row below 48rem (spec 2, S4); the description is shown as the heading's subtitle when a persona is chosen |
| Plugins, Tags, Roleplay templates, AI import, Theme preview | Fixed `grid-cols-2`, `-3`, `-5`; a `min-w-[200px]` field; a select whose options are very long | Columns by container; the field takes the row; the select's options are shortened to a name, with the long text under the select once chosen |
| Range sliders, `.qt-range` | The native thumb at the browser's size | A 28 px thumb with the target's hit area on a coarse pointer; each slider keeps or gains a number field beside it for an exact value |
| Tasks Queue, `TaskItem.tsx`, `TaskDetails.tsx` | 24 px action buttons; a time column that cannot wrap; `grid-cols-2` | `qt-button-icon`; the time under the title in a narrow row; by container |
| LLM logs card | A 300 px scroll box inside the scrolling page | `overscroll-behavior: contain` (F2), so a finger that reaches its end does not scroll the page |
| Backup, restore, import | "Click to select or drag and drop"; `accept` lists with custom extensions (`.qtap`, `.qtap-theme`) | The words by pointer. Check on an iPhone whether the file picker greys out those extensions; if it does, drop `accept` on a coarse pointer and check the name after the file is chosen |
| API keys, `ApiKeyModal.tsx`, `ApiKeyEntryStep.tsx` | A password field a manager may offer to save | `secretField()` (F3) |
| Model selector, `ModelPicker`, `ModelManagerModal` | An `absolute` dropdown driven by keys | Through `useFixedMenu`: a fitted menu, a sheet in a narrow container |
| Profile editors, `ProfileEditorShell.tsx`, `ConnectionProfileFields.tsx` | `grid-cols-2` for name and provider, key and address; three sliders in `grid-cols-3`, about 85 px each in a narrow dialog | `qt-form-grid-2` / `-3`: one column in a narrow dialog |
| A profile's base URL | The placeholder `http://localhost:11434` | A line under the field: "An address as the Quilltap server reaches it, not as this device does" (rule 9) |
| Setup pages, `WizardLayout.tsx`, `app/setup/`, `QuickSetup.tsx` | `min-h-screen p-4`; a navigation row that does not wrap; key rows with a fixed `w-32` label that leave the field about 80 px | The visible height and the safe areas; the row wraps; under 30rem a key row is the label over the field. `passphraseField('new')` |
| Recovery key screen | Download builds a file | F8's rule: on iOS in the installed app, the share sheet |
| Start-up gates | Commands and environment variables with no word about where | Spec 3, P7 |

### T6. The studio tools and the terminal

**Pascal's Workbench** (`WorkbenchEditor.tsx`). The form and the Proving Bench sit side by side with the bench at a fixed 20rem. Under 56rem of pane the bench goes below the form (spec 2, S4 does this much, as part of the floor); this phase makes it a panel that opens from a **Proving Bench** button fixed at the pane's foot, so a test run does not need a scroll past the whole form. The gate and outcome rows' fixed-width selects (`w-20` to `w-32`) become minimum widths. Remove buttons drawn at 12 px become `qt-button-icon`. JSON mode's textarea is 16 px on a coarse pointer (F3).

**Calliope's Atelier** (`DraftEditor.tsx`, `CalliopePanel.tsx`). Its panes already answer to their container.

- Below `@4xl` an open Calliope replaces the editor with no sign of where the editor went. A two-way switch, **Editor** and **Calliope**, heads the pane there.
- The live preview is the rest of the app wearing the draft, which one pane cannot show beside the editor. A **Preview** button in the draft's header opens the specimen gallery tab; at wide it offers **Preview beside** as well, which splits with the gallery (the reducer's `MOVE_TAB` into the other pane).
- The toolbar (the level switch, search, Undo, Redo, Open and Close all) is sticky and wraps into three or four rows in a narrow pane. It is sticky only while it fits on one row.
- Token fields: number fields get `decimalField()`; text fields get `enterKeyHint="done"`, since they commit on Enter.
- "Mend the files at" and a path: the sentence says the path is on the machine that runs Quilltap.

**The inspector** (`components/theme-inspect/`). Its outline follows `pointermove`, which a finger produces only while it is down, and it swallows pointer and touch events while it is on.

- A one-finger drag scrolls the page while inspecting; only the tap that ends without moving is taken as a choice.
- The outline follows a finger while it is down, so a slow drag still previews.
- The hint is worded by the pointer: "Tap anything to inspect it. Tap Inspect again to stop."
- At narrow and medium width the panel is a sheet along the bottom, half the visible height at most, in place of a 24rem card that covers a phone; its `75vh` becomes the visible height.

**The terminal** (`components/terminal/Terminal.tsx`, `TerminalEmbed`, `app/salon/[id]/components/TerminalPane.tsx`). xterm takes keys from a hidden textarea, and a touch keyboard has no Esc, Ctrl, Tab or arrows.

- **The key bar.** On a coarse pointer, while the terminal has focus, a row sits over the keyboard: Esc, Tab, Ctrl, Alt, the four arrows, Home, End, Page Up, Page Down, and `|`, `~`, `/`, `-`. Ctrl and Alt are sticky: pressed once, they apply to the next key. Each key writes its bytes to the session the way a typed key does. The row scrolls sideways.
- **No focus on mount** on a coarse pointer (`term.focus()` today raises the keyboard); a tap in the terminal focuses it.
- **Copy and Paste** buttons in the terminal's header: Copy takes the selection, or the visible screen when nothing is selected (the serialize add-on is loaded); Paste reads the clipboard through `lib/clipboard-utils.ts` and is hidden where the browser will not allow it.
- `TerminalEmbed`'s fixed 360 px height becomes `min(360px, 50%)` of the visible height.
- **Leave terminal** is F7's button.

The key bar is keyed to the pointer, so a phone gets it too. The terminal is still limited on a phone: 80 columns do not fit.

**The specimen gallery** needs no layout change; a few specimens have fixed widths (15rem, 18rem) that fit a tablet.

## What it touches

UI. Help: `help/tabbed-workspace.md` (All tabs, one pane at medium), `help/settings.md`, `help/wardrobe.md`, `help/pascals-workbench.md`, `help/theme-editor.md` (Preview, the inspector by touch) and `help/ariel.md` (the key bar); `help/phones-and-tablets.md` gains a tablets section. Developer docs: `frontend.md` (one pane below wide; controls follow the pointer), `themes.md`, `tools-and-consoles.md` if the terminal section there describes focus. New theme hooks with specimens: the All tabs button, the toolbar's Activity button, the terminal's key bar and its keys, the inspector's sheet form, the Atelier's Editor and Calliope switch. No schema, route, prompt, plugin or package change.

## Phases

| Phase | What lands | Needs |
|---|---|---|
| T1 | One pane below wide, All tabs, the strip by touch, the toolbar's Activity button, the search field by width class, the card grids by container, the strays in the shell | F1, F3, F5, F7; the tab switcher's list (S2) |
| T2 | The chat's compact controls on every coarse pointer, Participants as an overlay at medium | F2, F3; P2 and P3's compact forms |
| T3 | Characters and objects | F3, F4, F5 |
| T4 | The library and documents; `SplitLayout` checked and removed or fixed | F3, F4, F5, F7 |
| T5 | Settings, profiles, first run | F3, F5 |
| T6 | The Workbench, the Atelier, the inspector, the terminal | F3, F5, F7, F8 |

T1 changes what a medium-width window shows on a desktop too: a split becomes one pane with All tabs. The rest change behaviour only on a coarse pointer or in a narrow container.

## Tests and verification

**Unit.**

- T1: `WorkspaceHost` at medium draws one pane and keeps the other mounted (extends `workspace-host-keepalive.test.tsx`); at wide it draws two. `isTabShown` by the flag. All tabs lists both panes. The search bar reads the width class. `layout-queries.test.ts`'s stray baseline shrinks by the shell's entries.
- T2: the two blocks of compact-chat rules (the container query and the coarse-pointer query) declare the same things. At medium the sidebar is in overlay mode.
- T3: the wardrobe dialog's body by container width; a wardrobe row under 28rem puts Wear in its menu; the import dialog's words by pointer.
- T4: the Document Mode toolbar's class when its pane is narrow and when the pointer is coarse. If `SplitLayout` is deleted, the dead-code report's entry goes with it.
- T5: the settings layout by pane width; the profile editor's grid utilities; a slider has a number field.
- T6: the key bar's keys write the expected bytes (Esc is `\x1b`, Ctrl then `c` is `\x03`, Up is `\x1b[A`); Ctrl is sticky for one key. The terminal does not focus on mount with a coarse pointer. The inspector takes a tap and lets a drag scroll.

**By hand**, at 768 × 1024 and 1024 × 768 on V4test with touch emulation, then on an iPad both ways up and an Android tablet if one is to hand. Run the measuring snippet on each surface: no overflow, `under44` 0 apart from links in text, `fieldsUnder16` 0.

- [ ] Open a layout with a split on a tablet held upright: one pane, 712 px wide. All tabs lists both panes' tabs. Turn the tablet: the split is back as it was.
- [ ] Split, move a tab across and unsplit with a finger, from a tab's menu.
- [ ] A chat, upright and on its side: focus the composer and the keyboard does not cover it; the latest message stays in view; Tools opens the sheet; More on a message opens its sheet.
- [ ] With a hardware keyboard on the iPad: shortcuts work; Return follows the setting.
- [ ] Participants at medium opens over the chat; at wide it sits beside it and its edge drags by touch.
- [ ] A character page in a full pane and in half of a split: the header never covers the page.
- [ ] Create a character, add a wardrobe item with a picture, build an outfit, all by touch.
- [ ] Upload a file to a store, move it to a folder, open a PDF, edit a document with the toolbar over the keyboard.
- [ ] Settings in a full pane and in half of a split. Edit a connection profile; drag a slider and type its value; add an API key.
- [ ] First-run setup on a tablet (a scratch instance): every step fits, the passphrase field works with a password manager.
- [ ] The Workbench: edit a tool and run it on the Proving Bench.
- [ ] The Atelier: change a colour, open Preview, inspect an element with a tap, scroll while inspecting.
- [ ] A terminal: run `ls`, press Up to recall it, Ctrl then C to cancel a running command, Tab to complete a name, copy the screen.
- [ ] A desktop window narrowed to 800 px: one pane and All tabs, with mouse-sized controls. Widened: as before.
- [ ] All six bundled themes at 768 × 1024.

## Open questions

- Is anything inside the workspace still rendered through `SplitLayout`? (T4.)
- Are the `.qt-navbar-*` rules in `_layout.css` dead? (T1.)
- Does iOS's file picker grey out `.qtap` and `.qtap-theme` when `accept` names them? (T5.)
- Does xterm's hidden textarea take composition input (predictive text, a swipe keyboard) correctly on iOS and Android? If it does not, the terminal's field needs `autocorrect`, `autocapitalize` and `spellcheck` turned off on that textarea. Check before T6.
- Should a tablet on its side with a pane narrower than 640 px (each half of a split at 1,024 px is 480) show the phone's Chats list and character page layouts, as the container rule says? This spec says yes; the owner may prefer that a split on a tablet is simply not offered below, say, 1,280 px.

## Decisions of record

The owner's answers and the numbered choices are in the [index](mobile-web-ui.md#decisions-of-record). Decision 5 is this spec's scope. Choices C14 and C15 are decided by its phases.
