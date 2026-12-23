# L7 — The Salon's settings, history and housekeeping: what the census still lists, where Angular differs from React, and what is left for others

The components are in `web/src/app/surfaces/salon-keeping/`, quick-hide's state in `web/src/app/ui/quick-hide.ts`. The specs are beside them and in `web/e2e/l7/`.

## Census lines

Each line is one the census prints for L7 (`npx tsx scripts/port-census.ts L7`), with its reason (spec 2 §5.9).

Requested by another file of the port, or with the action joined to the address by a helper:

- `api: /api/v1/chats/[id]?action=gallery` — `web/src/app/data/chat-gallery.ts` (L18) asks it; `gallery-dialog.ts` uses that.
- `key: read chats.gallery` — the same file reads it.
- `key: invalidate chats.gallery` — the same file does.
- `api: /api/v1/chats/[id]?action=scene-close-draft` — `scene-close-draft.ts` joins the action to the address. `scene-close.spec.ts`, "drafts part by part, and files what the operator made of it at witnesses only", sees the request.
- `api: /api/v1/chats/[id]?action=scene-close-standing` — the same. `scene-close.spec.ts`, "keeps an edit to them through a step back".
- `api: /api/v1/search-replace?action=preview` — `scoped-search-replace.ts` joins the action to the address. `salon-dialogs.spec.ts`, "goes by no count but that of the words as they stand (#324)".
- `api: /api/v1/search-replace?action=execute` — the same. `salon-dialogs.spec.ts`, "counts what it would change in this chat, and changes it only once told it is understood".

Assembled differently, the same on screen:

- `string: % &middot; from` — `maintenance-report.ts` writes the character, not the entity. `memory.spec.ts`, "rehearses, shows what each phase would do, and forgets it once another run is described", reads the whole line.
- `string: &middot; importance` — the same, and the same test.
- `string: &middot;` — the same, and the same test.
- `string: &bull;` — the same, and the same test.
- `string: s.` — the seconds are written by a function. The same test.
- `string: Rehearsing&hellip;` — the ellipsis is the character. `maintenance-dialog.ts`.
- `string: Choose a character&hellip;` — the ellipsis is the character. `maintenance-dialog.ts`.
- `string: Rehearse first, if you please: a dry run shows what each phase would do and writes not a word. The real run is queued in the background and goes ahead whatever the switches on the settings card say.` — the dialog's `subtitle`, an attribute in the template of `maintenance-dialog.ts`.
- `string: The denser note that took this one&rsquo;s place on the active shelf.` — the digest's `subtitle`, with the character for the entity. `memory-list.ts`.
- `string: A standing fact, set in stone until you yourself chip it out. Whenever its subject is in the room, in the character&apos;s own circle, or is the character themself, it is recalled in full, and no tidying of the Book will ever fold, digest or shelve it. Five to a subject, at most.` — the apostrophe is the character. `memory-editor.ts`.
- `string: &quot;` — the quotation marks round the words sought. `salon-dialogs.spec.ts`, "counts what it would change in this chat, and changes it only once told it is understood", reads them.
- `string: Search &amp; Replace` — the ampersand is the character. `search-replace-modal.ts`.
- `string: 's store.` — part of the sentence that says where the rubric is, written whole in `history-card.ts`.
- `string: in the` — part of the same sentence.

Drawn by another file of the port:

- `string: Image hidden` — `ui/hidden-image-tile.ts`.
- `string: Image hidden:` — `ui/hidden-image-tile.ts`.
- `string: Copied!` — the inline form of `CopyChatIdButton`, which only the breadcrumb uses: `salon/chat-breadcrumb.ts` (L3). The palette form is `copy-chat-id-button.ts`.
- `string: Copy conversation ID` — the same.

Nothing to port, since React never draws it:

- `string: Est. cost:` — `ChatCostSummary` without `compact`, which no caller asks for (`grep -rn "<ChatCostSummary" app components`).
- `string: Loading cost data...` — the same.
- `string: out` — the same.
- `string: cached` — the same.
- `string: cache-written` — the same.
- `string: Input tokens served from the provider's prompt cache, priced at its cache rate` — the same.
- `string: Input tokens written into the provider's prompt cache, priced at its cache-write rate` — the same.
- `string: Source` — `MemoryCard` with `onNavigateToSource`, which no caller passes.
- `string: View source message` — the same.
- `string: Failed to load the digest` — the words for a failure with no message; the only failure there is thrown with one.
- `string: No results available` — the results step with neither a result nor an error, which the wizard cannot reach.
- `string: The entry is at` — `HistoryCard` outside a workspace. Every page of the Angular app is in one, and the entry opens in a tab.

## What a person has written is not lost where React loses it

Each has a spec, named here.

1. **The memory editor asks before Escape or its close button drops what was written.** React drops it. `memory.spec.ts`, "asks before Escape drops one half written, where React loses it".
2. **The rename dialog asks before it drops a name not saved.** `salon-dialogs.spec.ts`, "asks before it drops a name not saved".
3. **Closing a scene says so before it leaves out an item half written.** React files only items with both a lead and a text, and leaves the rest out without a word. `scene-close.spec.ts`, "asks before it leaves out an item half written".
4. **Edits to the proposed standing facts survive a step back.** React asks for new proposals on every step forward, and the edits go. Angular asks again only when the items have changed. `scene-close.spec.ts`, "keeps an edit to them through a step back".
5. **A proposal on the history card that is drawn up afresh leaves the operator's own wording in view.** React puts the new proposal in its place and the words are gone. `history-card.spec.ts`, "keeps the operator’s wording when the proposal is drawn up afresh, where React drops it".
6. **"Keep editing" goes back to the words, with the caret where it was.** An editor in a dialog keeps its focus at an Escape (`editor/rich-editor.ts`), and a dialog that closes gives an editor back its selection (`ui/dialog-focus.ts`). React's editor gives up its focus at the Escape, so inside the workspace the dialog does not take the key for its own: no question is asked, and what is typed next goes nowhere. `rich-editor.spec.ts`, "leaves the editor, but not one in a dialog, whose Escape it is"; `dialog-focus.spec.ts`, "hands an editor back its caret as well as its focus"; and `web/e2e/l7/caret.spec.ts` for a letter, a note to the cast and a memory.
7. **An Escape on the heels of a paste is asked about too.** A dialog looks for unsaved words at the moment of the key, not at the last redraw (`ui/modal.ts`), and an editor hands over what is pending first (`editor/rich-editor.ts`). `modal.spec.ts`, "asks when the words are newer than the last redraw, and leaves a press outside alone"; `rich-editor.spec.ts`, "tells its host of words still pending before anything else hears an Escape"; and `web/e2e/l7/caret.spec.ts`, "a paste with an Escape on its heels is asked about, not lost".

## What is written is what was shown

1. **A change to the world taken back amends no standing facts.** React still sends the proposals made for it. `scene-close.spec.ts`, "amends none once the change is taken back".
2. **The last look counts the items that will be filed,** not those that will be left out. `scene-close.spec.ts`, "asks before it leaves out an item half written". The second half of a double click on "Next: confirm" does not press "Close the scene", which comes to stand in its place: the same file, "is not closed by the second half of a double click on Next, where the closing button comes to stand".
3. **"All Chats for Character" with nobody chosen searches nothing.** React goes on searching the current chat, and Replace All rewrites it. `salon-dialogs.spec.ts`, "looks in every chat of a character only once one is chosen".
4. **A replace that failed has the transcript read again,** since part of it may have been done. React goes on showing the old words. `salon-dialogs.spec.ts`, "reads the chat again after a replace that failed, since part of it may have been done".
5. **A line is closed at, or dismissed before, only once it is saved.** React sends the id of a line the server does not know. `scene-close.spec.ts`, "are not made of a line the server does not have yet".
6. **The report of a maintenance run can be scrolled from the keyboard.** In React it cannot (axe, `scrollable-region-focusable`). `web/e2e/l7/keeping.a11y.ts`.
7. **A close's divider is a separator beside its button,** not around it: a separator may hold nothing to press (axe, `nested-interactive`). It looks the same. `web/e2e/l7/keeping.a11y.ts`.
8. **The inspector, while it is shut, is no modal.** React's panel is `aria-modal` even when parked off screen, and a floating dialog leaves an Escape pressed outside it to any modal there is. So in React, Escape does not close Inform or Compose Mail once focus has left the dialog. `ui/slide-over-panel.spec.ts`, "marks the closed panel inert", and `web/e2e/l5/staff.spec.ts`, "is not lost to an Escape".

## Search and Replace is two things

`surfaces/search-replace/` (L32) is the Library-wide page: its own requests (`global-*`), a run with progress and a Stop. The dialog in a chat and on a character's page is another feature in React as well (`components/tools/search-replace/`): one scope, a preview and one request, with nothing to stop. The page cannot be given a chat, on the server or in the client. `qt-search-replace-modal` is the port of the dialog, and both places use it.

## Waiting for another lane

The sidebar that opens most of these is L4's. What it needs is ready:

- `SalonDialogs.open` with `rename`, `gallery`, `merge`, `search-replace` or `chat-project`.
- `SceneCloses.closeThroughLast()` for "Close Scene…", and `ChatUpkeep` for Export, Export Markdown, Rebuild Summary…, Re-extract Memories and Delete Memories. The Salon's view provides both.
- `qt-copy-chat-id-button`, and `inheritOptionLabel`, `inheritedNote` and `onOffText` (`lib/ui/salon/inherited-setting-label.ts`) for the settings that inherit.

`web/e2e/l7/sidebar.spec.ts` presses each of them, and is declared for L4 until then.

## The audits

The known findings are the `KNOWN` table of `web/e2e/l7/keeping.a11y.ts`.
