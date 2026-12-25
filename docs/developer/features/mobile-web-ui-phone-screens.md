# Mobile web interface 3 — The phone's screens

**Status:** Designed 2026-12-16. Not built. **To be re-read against the Angular app before it is started:** the file and component names below are the React app's, deleted in 5.0; [the doors in the Angular app](mobile-web-ui.md#the-doors-in-the-angular-app) gives the new ones. Tracked by #710. Part of the [mobile web interface set](mobile-web-ui.md); read its vocabulary and rules first. Needs the [foundations](mobile-web-ui-foundations.md) and the [phone shell](mobile-web-ui-phone-shell.md) S1.

A phone is a chat companion (owner's decision 2). This spec lays out the screens that job uses: the list of chats, starting one, the chat itself and what opens from it, a document, a character, pictures and files, Help, search, the Console, and unlock. Everything else is limited on a phone and is spec 4's.

Two rules from the index decide where each layout rule is written:

- **Layout follows the tab's width.** A screen's phone layout is keyed to its container (`@container qt-pane (max-width: 639px)`, or `qt-salon` inside a chat), so a 480-pixel pane on a tablet gets it too.
- **Controls follow the pointer.** The compact message actions and the Tools-sheet composer also apply on any coarse pointer, at any width (spec 4, T2, switches that on; this spec builds them).

## What is wanted

- The chat: at 375 × 812, 600 pixels or more of messages with the keyboard down and 250 or more with it up; a composer one line tall at rest; every per-message action a labelled row away.
- No keyboard rising unasked.
- A document that opens to be read, and can be edited with a toolbar that sits over the keyboard.
- A character page that reads top to bottom, with Start Chat first.
- Pictures that pinch, pan and swipe.
- No sideways scroll on any full screen.

## Out of scope

- Swiping a message to change its alternate reply; swiping down to close a picture or a sheet.
- Virtualizing the Chats list.
- A table editor, find and replace in a document.
- Phone layouts for the Wardrobe, Inventory and Atlas **tabs**, for creating a character, and for the LLM Inspector. Their dialogs inside a chat are covered (P4).
- The terminal's key bar (spec 4, T6).

## Known state (surveyed 2026-12-16)

Measurements are in the index. The files:

| Screen | Where | As it stands at phone width |
|---|---|---|
| Chats list | `app/salon/SalonListView.tsx`, `components/chat/ChatCard.tsx` | A column of cards. Each: a 96 px story thumbnail or an avatar stack, a title, badges that wrap, a project chip, a 24 px copy-link button, a 40 px delete. Cards overflow (#706). Three header buttons. No search, no paging |
| New Chat | `components/new-chat/` (`NewChatModal`, `NewChatForm`, `CharacterPickerPanel`, `AutonomousRoomCard`) | A `BaseModal` whose columns answer to the viewport (`md:`, `lg:`), with fixed `w-32` / `w-40` fields |
| Message row | `app/salon/[id]/components/message-row/`, `_narrow.css` | Stacked: portrait, name, what the character carries and the model badge on a header line, then the body |
| Message actions | `message-row/MessageActionBar.tsx`, `_chat.css` | Always drawn, wrapping: copy, save image, view source, edit, delete, regenerate, try uncensored, re-attribute, close the scene here, dismiss everything before, LLM logs, resend, the alternate-reply pager, the time, the token badge. Each target about 28 px. A dead hover rule (`.qt-chat-message:hover .qt-chat-message-actions`) remains in `_chat.css` |
| Editing a message | `message-row/MessageEditor.tsx` | In place: notices, a textarea of 3 to 16 rows, Save and Cancel |
| Composer | `app/salon/[id]/components/ChatComposer.tsx`, `ComposerToolsSheet.tsx` | 179 px at rest, under a 56 px turn strip in a chat of several characters: the Tools button, the editor (`min-h-12 max-h-48`, 14 px), a column of Send, raise-hand and Stop. Send is disabled while a reply streams (`sendBlocked = isGenerating \|\| streamInFlight`); raise-hand and Stop are disabled when none does. Above it: the turn strip, then chips that wrap. In composition mode `FormattingToolbar` sits above and wraps |
| Typeahead | `components/chat/lexical/typeahead/MenuPortal.tsx` | Flips by `window.innerHeight` |
| Focus and scroll | `SalonView.tsx`, `app/salon/[id]/hooks/useAutoScroll.ts`, `VirtualizedMessageList.tsx` | The composer is focused on mount and after each reply. The list scrolls to the bottom on send and on load; nothing re-pins it when its height shrinks |
| Participants | `components/chat/ChatSidebar.tsx`, `ParticipantCard.tsx` | A full-pane overlay when narrow; cards with 12 px selects |
| Chat windows | `components/ui/FloatingDialog.tsx` and its callers | Mail, announcement, Inform, voice: wider than a phone |
| Chat dialogs | `components/wardrobe/wardrobe-control-dialog.tsx`, `components/item-browser/ItemControlDialogShell.tsx`, `FolderBrowserShell.tsx`, `_disguise-salon.css`, the storyteller board, Pascal's hold dialog, the scene-close dialog | `BaseModal`s up to `4xl`; two-column bodies keyed to the viewport at 768 px; a list capped at `max-h-[55cqh]` inside a scrolling body |
| Picture viewers | `components/images/FullScreenImageViewer.tsx`, `hooks/useImageNavigation.ts`, `components/images/image-detail/ImageDetailModal.tsx`, `components/chat/ImageModal.tsx`, `components/library/PhotoDetailModal.tsx` | A plain `<img max-w-[90vw] max-h-[90vh]>`; arrow buttons; no gesture. `ImageDetailModal`'s metadata panel is clipped on a phone. The diagram lightbox (`components/chat/diagrams/DiagramLightbox.tsx`) has pinch, pan and wheel zoom |
| Document | `components/chat/DocumentPane.tsx`, `FormattingToolbar.tsx`, `components/files/FilePreview/MarkdownDocumentView.tsx`, `components/workspace/StandaloneDocumentView.tsx` | A header of 28 px buttons, a URI row, a toolbar that wraps into two or three rows, the editor, a status bar. A Read toggle shows the rendered document (built in 4.20-dev for #704) |
| File preview | `components/library/DocumentViewer.tsx`, `components/files/FilePreview/` | A `4xl` dialog with a one-row footer. The PDF view scales once, ignores `devicePixelRatio`, and its toolbar is about 400 px wide |
| Characters | `app/aurora/AuroraView.tsx`, `app/aurora/[id]/CharacterPage.tsx`, `CharacterHeader.tsx`, `sections/` | Seven toolbar buttons in four rows; a sticky header 504 px tall; six section tabs that wrap |
| Photos and files | `components/library/LibraryBrowser.tsx`, `components/item-browser/` (`FolderBrowserShell`, `ItemFolderBar`, `ItemSelectBar`, `ItemActionMenu`), `components/library/DocumentRow.tsx`, `DocumentTile.tsx` | Works by touch (select mode, Move to…, Upload). A two-across grid; a tile's ⋮ about 20 × 24 px; status badges hidden below `sm` |
| Help | `components/help-chat/` | A floating window 480 px wide; its composer sends on Enter whatever the touch-Return setting says |
| Unlock | `app/unlock/page.tsx` | No `<form>`; a 14 px password field with no `autoComplete` |

## Design

### P1. The Chats list and New Chat (fixes #706)

**The list**, in a narrow pane:

```text
┌──────────────────────────────┐
│ Chats                     (?)│
│ [        New Chat          ] │
├──────────────────────────────┤
│ ▢  A long chat title that e… │
│    Two names · 14 Dec    ⋯   │
│    ▤ Project name   💬 29    │
├──────────────────────────────┤
│ ▢  Another chat              │
│    One name · 12 Dec     ⋯   │
└──────────────────────────────┘
```

- `ChatCard`'s row gets `min-w-0`, so the title's `truncate` works, and the import highlight arrow is drawn inside the card. That alone closes #706 at every width.
- A card in a narrow pane is three lines: the title on one line; the participants and the date on one line; the project and the message count on a third when there is a project. The thumbnail is 3rem square. The memory and document counts and the copy-link and delete buttons are not drawn on the card.
- One **More** button per card opens an action sheet: Open, Copy link, Delete chat (the existing confirmation). The card is still one big button that opens the chat.
- **New Chat** is the page's one header button. Import SillyTavern Chat and New Autonomous Room are tab actions (the More sheet) in a narrow pane and stay buttons in a wide one.
- The hidden-rooms notice stays.

**New Chat** is a screen in a narrow container. Top to bottom: who is in it (a search field, then portraits three across with names; the chosen ones as chips above the grid); who the operator chats as; then one **Options** disclosure, closed, holding the scenario, the project, the connection profile and the rest; **Start** in the screen's fixed foot. The form's `md:` and `lg:` column classes become container variants, and `AutonomousRoomCard`'s fixed-width fields take the row. Nothing about what the form sends changes.

### P2. The chat: reading

```text
┌──────────────────────────────┐
│ ☰  Chat title          ▣3 ⋯ │  48
├──────────────────────────────┤
│ (o) Name · title       2:14  │
│ The message, the full width  │
│ of the pane, at body size.   │
│                    ‹ 2/3 ›  ⋯│
│                              │
│ (o) Name               2:15  │
│ The latest reply…            │
│            ⧉   ↻   ‹ 1/1 ›  ⋯│  Copy and Regenerate on the latest reply
├──────────────────────────────┤
│ Name's turn             Skip │  44
│ 🛠  [ message…          ] ➤ │  44, plus padding and the safe area
└──────────────────────────────┘
```

**The header line** of a row in a narrow chat: a 2.5rem portrait, the name, the title if there is room, and the time at the end. The model badge, the token badge and the line of what the character carries are not drawn there; they are in the message sheet.

**Actions** (choice C10). `MessageActionBar` builds one list of actions for a message, each `{ id, label, icon, onSelect, disabled, tone }`, and draws it in one of two forms:

- **The row**, as today: every action an icon button. Used in a wide chat with a fine pointer.
- **The compact form**, used when the chat is narrow (`@container qt-salon`) or the pointer is coarse: the alternate-reply pager when the message has alternates, and a **More** button. The latest reply also shows **Copy** and **Regenerate**. Nothing else.

More opens the **message sheet**: at its top the message's details (the full time, the model, the tokens, what the character carries), then every action as a labelled row, Delete last and red. Delete still asks. There is one sheet per chat, mounted by `SalonView` and opened with a message's id, not one per row. Both forms are in the markup and CSS draws one (rule 5), so the virtualizer's `ResizeObserver` measures whichever is shown.

The pager's two buttons have the touch target. The dead hover rule in `_chat.css` is removed.

**Editing a message** in a narrow chat opens `MessageEditor` in a screen: the notices, the textarea filling the body, Cancel at the header's start and Save at its end. In place editing stays in a wide chat.

**Content.** Already safe and kept: code blocks wrap; tables, maths and diagrams scroll inside the message; pictures are capped at the body's width. Two changes: a thinking block is the full width in a narrow chat (85% today); a tool message's provider and model, shown only on hover today, are a line of text inside its disclosure.

**Text in a message stays selectable.** Nothing in the chat uses a long press, so the system's own selection and copy work.

**The picture viewer** (choice C11). `FullScreenImageViewer` is the one frame for a full-screen picture, and gains:

- pinch to zoom between 1× and 5×, drag to pan while zoomed, double tap to switch between 1× and 2.5×, using the geometry helpers the diagram lightbox already has (extracted to a shared module if they are private to it);
- a sideways swipe at 1× for the previous or next picture, through `useImageNavigation`; the arrow buttons stay;
- the picture sized to `--qt-visible-height` and the full width, not 90vw by 90vh;
- its actions in a bar at the foot, padded by the safe area, each with its label on a coarse pointer: Save, Download, Copy (hidden when `canCopyImage()` is false), Share (hidden when `canShareFile` is false), Delete where the caller offers it;
- **Details** as a sheet over the picture, where a caller has metadata.

`ImageDetailModal` and the chat's `ImageModal` become callers of the frame, which is what `frontend.md` already asks of a new viewer; the clipped metadata panel becomes the Details sheet. The viewer closes by its ✕, a tap on the backdrop, Escape, and Back (spec 2, S5).

### P3. The chat: writing

**The composer row** in the compact form:

- **Tools** (44 px), the editor, and one action slot.
- The editor is one line at rest (a 44 px minimum), grows to `min(12rem, 40%)` of the pane's visible height, then scrolls. Its text is 16 px on a coarse pointer (F3). It carries `enterKeyHint` (F3).
- **The action slot.** Send is never usable while a reply streams, and raise-hand and Stop are never usable when none does, so the slot shows **Send** at rest and **Stop** while generating, with **Raise hand** to Stop's left when the chat has more than one character (`canRaiseHand`). All three buttons stay in the markup; the composer's root carries `data-generating`, and the compact form's CSS draws by it. The wide form keeps its column of three.
- The row's bottom padding adds `--qt-safe-bottom`.

**The turn strip** ("…'s turn — type as them, or skip…") is one line in the compact form: the name's turn, ending in an ellipsis, and **Skip**. A tap on the text opens it to its full sentence.

**The chips** above the composer (attachments, pending tool results, the raised hand, Deus Ex Machina, Inform) are one row that scrolls sideways instead of wrapping. A chip's ✕ has the touch target. A pending result's full text, shown only in a tooltip today, opens in a small sheet on a tap.

**The Tools sheet** already holds every tool. In this phase each tool is a tile, its icon over its name, four across, since a phone shows no tooltips; the "speaking as" portrait and the established-fact toggle head the sheet with their labels. Open document is in it at every width (F7, #707). The dice and speaker popovers opened from it are sheets (F5), replacing the sheet under them rather than stacking.

**Attaching.** The file input has no `capture` attribute, so iOS and Android offer the camera, the photo library and files; nothing changes. To verify on an iPhone: a photo taken in HEIC arrives as JPEG (iOS converts when `accept` does not list HEIC), and the server takes it.

**Composition mode's toolbar** above the composer is one row that scrolls sideways, its buttons at the touch target, in the compact form. Its buttons keep the editor's focus with `onMouseDown` today; on a touch screen that arrives after the tap has already moved focus, so the handler moves to `onPointerDown`. To verify on a phone: tapping Bold does not drop the keyboard.

**Typeahead** (`@` mentions, `#` documents, `/` commands, `:` emoji). In the composer a menu opens upward, docked to the composer's top edge, the chat's width less its margins, as tall as the room above allows (`visibleViewportRect()`), its rows at the touch target. Elsewhere (a document) it flips by the visible viewport.

**Focus** (choice C12). On a coarse pointer `SalonView` does not focus the composer when a chat opens or when a reply ends, and does not scroll it into view. A tap in the composer focuses it; sending leaves the focus where it is.

**Scrolling with the keyboard.** `useAutoScroll` watches the scroller's height. When it shrinks while the list was within its bottom threshold, it scrolls to the bottom again, so opening the keyboard keeps the latest message in view. "Jump to latest" (`VirtualizedMessageList`) has the touch target and sits above the composer.

### P4. Around the chat

- **Participants** opens from the More sheet (spec 2, S1) as the full-pane overlay it is today. Each card shows the portrait, the name and its status at rest, with the profile, the model and the other settings under a disclosure; its selects are 16 px (F3).
- **The cost**, **the project**, **the story background** and **the Concierge's state** are tab actions with a `detail` (S1). The story background opens in the picture viewer. The Concierge row opens what its tooltip said as a small sheet.
- **The LLM Inspector** is a tab action. It is a developer's tool and gets no phone layout; it is full width as today.
- **Mail, announcement, Inform and voice** are screens (F6).
- **Dialogs a chat cannot go on without** must be usable on a phone, and each is checked by hand in this phase: Pascal's hold dialog, the storyteller board (its drag already works by touch), the scene-close dialog, Deus Ex Machina, a Concierge prompt, Run Tool. Each becomes a sheet or a screen by F5; this phase fixes any body that still overflows.
- **Wardrobe, Inventory and Disguises opened from a chat** are screens. Their two-column bodies (`md:grid-cols-2`; `.qt-disguise-dialog-columns` at a 768 px viewport) answer to the dialog's width instead, so they are one column in a screen. `FolderBrowserShell`'s `max-h-[55cqh]` list is uncapped in a narrow dialog, so the body is the only scroller. The Wear, Try on and slot buttons on a wardrobe row move into the row's More sheet when the row is narrow.
- **A chat's terminal** is limited (the index's table).
- **An autonomous room** is read, not typed into; its pause and resume are tab actions.

### P5. Documents

**In a narrow pane** `DocumentPane`'s own header row and its URI row are not drawn. The bar shows the title (spec 2), and the document's controls are tab actions: Edit or Read, Rename, Share (when the browser can), Copy link, Delete document, Close document. The status bar stays at the foot with the type, the word count, the save mark, and an **Edit** / **Done** button at its end.

**A document opens to be read** (choice C13). On a narrow viewport a Markdown document opens in the reading view (`showRead`, `MarkdownDocumentView`); no keyboard rises. Edit leaves it for the editor; Done returns. A JSON, CSS or plain-text document, which has no reading view, opens in its editor without focus.

A character's `doc_focus` request waits for the editor, as built for #704. On a phone the document is usually in Read, so when a request arrives in Read the pane shows one line, "A passage has been pointed out", with **Show**, which leaves Read and lets `DocumentFocusPlugin` do its work. Check the plugin's mount before the phase.

**Editing.** The formatting toolbar sits at the pane's foot, directly over the keyboard, as one row that scrolls sideways with its buttons at the touch target; Read and Source are at its end. The emoji and symbol pickers are sheets (F5). The Source textarea is 16 px. Indent and Outdent are buttons (F7). Saving on a hidden page is F8 (#709).

**The document picker** (`DocumentPickerModal`) is a screen; its two steps already stack.

**The file preview** (`DocumentViewerModal`) is a screen. Its footer's path line is not drawn in a narrow dialog (the path is a row under Details); Download and Share stay. In it:

- **PDF**: the page is drawn at `devicePixelRatio`; it refits the width when its container resizes (a rotation); the toolbar is Previous, "3 / 12", Next, at the touch target; the zoom buttons are not drawn on a coarse pointer, because the page can be pinch-zoomed (rule 8); the `min-h-[400px]` goes in a narrow dialog.
- **A picture** opens in the picture viewer on a tap.
- **Text**: `.qt-file-preview-scroll`'s `70vh` becomes the visible height.

### P6. Characters, photos and files

**The character list** in a narrow pane: a search field; **Create Character** as the one button (it leads to a limited page); the other six toolbar buttons as tab actions (Show Archived, Disguises, Create Group, Import from SillyTavern, Summon From Lore, Reset Built-in Characters). A card is the portrait, the name on up to two lines and the title; its three toggles (favourite, Carina, played by you) show as small marks and are changed from the card's More sheet.

**The character page** in a narrow pane (keyed to `qt-pane`, which also fixes the 1,500 px header in a 352 px pane on a tablet):

```text
┌──────────────────────────────┐
│ ‹ Characters                 │
│ (portrait)  Name of the      │
│   5rem      character        │
│             Title            │
│ [        Start Chat        ] │
│ ☆   Saved ●               ⋯  │
│ 12 memories · 3 chats · … →  │
├──────────────────────────────┤
│ Details | Prompts | Appea… → │
├──────────────────────────────┤
│ section cards, one column    │
└──────────────────────────────┘
```

- The header is not sticky. `useAvatarEdge`'s measuring is skipped and the portrait is a fixed 5rem; the name wraps between words at heading size.
- **Start Chat** is the full row. The favourite star and the save status sit under it, and **More** holds the rest as tab actions: the avatar menu (Choose from photos, Upload, Generate portrait), the Generate menu, Archive, Delete. The AI Wizard, the Optimizer, Import, Rename/Replace, memory maintenance and the metadata editor carry the "larger screen" mark; they open and work.
- The ten or so statistics are one row of chips that scrolls sideways.
- The six section tabs are one scrolling row (S4's fix to `EntityTabs`).
- Section cards' `scroll-mt-48` assumed a sticky header; it becomes a variable that is zero when the header is not sticky.
- Fields autosave as now. The dossier's editors use the one-row formatting toolbar. `PronounsField`'s three columns and the History section's unwrapped toolbar (search, Refresh Conversation Archive, New Chat) stack.
- A memory card's badges wrap under its title; its importance, in `title` today, is a badge with a number.

**Photos and files** (`LibraryBrowser`) in a narrow pane:

- The picture grid is three across with square tiles. A tile's and a row's ⋮ have the touch target and open a sheet (F3, F5).
- The breadcrumb is the parent as a back link and the current folder's name; the full path opens on a tap.
- When the browser is the page (not inside a card or a dialog) its list is not capped at `55cqh`: the page scrolls, and the select bar is fixed at the foot, padded by the safe area.
- A file's status (converting, conversion failed, hard-linked), hidden below `sm` today, is an icon at the row's end, with its words in the row's sheet.
- **Upload here** is a full-width button at the foot. In a picture view it accepts `image/*`, for which a phone offers its camera.
- Rename in place uses a 16 px field.
- `PhotoDetailModal` is a screen: the picture first, its details under it; a tap on the picture opens the picture viewer; previous and next have the touch target. The album select takes the row.

### P7. Help, search, the Console, unlock

- **Help** is a screen on a phone (F6). `HelpChatComposer` follows the touch-Return setting through `TouchReturnProvider`, as the chat's composer does, and its field is 16 px. Past conversations: F4's visible, confirmed delete.
- **Search** (`SearchDialog`) is a screen; its field uses `searchField()`; its footer of key hints is not drawn on a coarse pointer; a result row has the touch target.
- **The Console** (`brahma`, `BrahmaConsoleView`): the composer as Help's; `ModelPicker` a sheet (F5); past chats a tab action that opens them as a sheet; a tool call's table scrolls inside its message.
- **Scenarios, Profile, About**: run the measuring snippet and fix what it reports.
- **Unlock**: the field and its button are a `<form>`; the field uses `passphraseField('current')` and is 16 px; the page's height is the visible height and it pads by the safe areas; the line about `ENCRYPTION_MASTER_PEPPER` begins "On the machine that runs Quilltap:". `autoFocus` stays: the page has one job.
- **The start-up gates** (limited): each instruction says where it is to be run, and commands wrap (S4).

## What it touches

UI. Help, wherever a control this spec moves is described: `help/chat-participants.md`, `help/chat-settings-composer.md`, `help/chat-message-actions.md`, `help/chat-gallery.md`, `help/document-editing-tools.md`, `help/file-search-preview.md`, `help/photo-gallery.md`, `help/character-editing.md`, `help/help-chat.md`, `help/search.md`, `help/brahma-console.md`; `help/phones-and-tablets.md` (S6) gains a section per phase. Developer docs: `frontend.md` (the message action list and its two forms, the picture viewer's gestures, the composer's action slot), `salon-turn.md` only if a turn's code is touched (none is expected). New theme hooks with specimens: the compact message actions, the message sheet, the composer's compact action slot, the one-row formatting toolbar, the picture viewer's action bar, the chat card's compact form, the character header's narrow form.

Nothing a model is sent changes. No route changes.

## Phases

| Phase | What lands | Needs |
|---|---|---|
| P1 | `ChatCard`'s overflow fix and compact form, the card sheet, the list's header; New Chat as a screen with container columns. Fixes #706 | S1, F5 |
| P2 | The header line, the action list with its two forms, the message sheet, editing in a screen, the thinking block and tool message changes, the picture viewer's gestures and bar, `ImageDetailModal` and `ImageModal` folded into the frame | S1, F5 |
| P3 | The compact composer and its action slot, the turn strip, the chip row, Tools tiles, the one-row formatting toolbar, typeahead placement, no unasked focus, re-pinning on resize | P2, F3, F5 |
| P4 | Participants cards, the chat's tab actions with details, the hold, board, scene-close and Run Tool dialogs checked, the wardrobe, inventory and disguise dialogs by container | P3, F6 |
| P5 | `DocumentPane` in a narrow pane, opening in Read, the `doc_focus` line, the docked toolbar, the picker and the preview as screens, the PDF view | S1, S2, F7, F8 |
| P6 | The character list and page in a narrow pane; `LibraryBrowser`, the item browser's shell and `PhotoDetailModal` in a narrow pane | S1, S4 |
| P7 | Help, search, the Console, the three pages that already fit, unlock | F3, F6 |

Every phase changes behaviour only in a narrow container or on a coarse pointer, except P1's overflow fix and P2's folding of two viewers into one, which must look the same on a desktop.

## Tests and verification

**Unit.**

- P1: `ChatCard` with a long title in a 300 px container does not exceed it (a class assertion: the row has `min-w-0`; fails on `main`). The card sheet's Delete asks. New Chat's Start sends the same body as before for the same choices.
- P2: `MessageActionBar` builds the same list for both forms; the compact form shows the pager and More, and Copy and Regenerate only on the latest reply; the sheet lists every action the row has and Delete asks. Editing in a narrow chat opens a dialog and Save writes the same edit. `FullScreenImageViewer`: geometry tests for pinch, pan limits and double tap (pure functions); a swipe past the threshold calls next; Copy is absent when `canCopyImage()` is false.
- P3: with `data-generating` the action slot's classes change and the buttons' `disabled` states are as before. On a coarse pointer the composer is not focused on mount or after a reply (fails on `main`); on a fine pointer it is. `useAutoScroll` re-pins when the scroller shrinks at the bottom and does not when the operator has scrolled up. `MenuPortal` opens upward when the caret is in the composer and fits above a mocked keyboard.
- P4: the wardrobe dialog's body is one column in a narrow dialog container.
- P5: on a narrow viewport a Markdown document mounts with Read on; a JSON document mounts its editor unfocused. A `doc_focus` request in Read shows the line, and Show leaves Read.
- P6: the character header does not call `useAvatarEdge`'s measurement in a narrow pane; `EntityTabs` does not wrap. `DocumentRow` renders a status mark at every width.
- P7: `HelpChatComposer` inserts a line on Enter with a coarse pointer and the default setting (fails on `main`). The unlock page submits by its form.

**By hand**, at 375 × 812 and 812 × 375 on V4test, then on the phones in the index. Run the measuring snippet on each full screen; it passes as the index defines.

- [ ] Chats list with a 60-character title: an ellipsis, no sideways scroll, More opens the sheet.
- [ ] Start a chat from New Chat with two characters and a scenario.
- [ ] A chat, keyboard down: the message list is at least 600 px tall. Keyboard up: at least 250 px, and the latest message is in view.
- [ ] Opening a chat does not raise the keyboard; neither does a reply ending.
- [ ] Type three lines; Return adds lines; Send sends; while the reply streams the slot is Stop (and Raise hand in a chat of two); Stop stops.
- [ ] More on a message: copy, edit (a screen), regenerate, the pager, delete (asks). On the latest reply Copy and Regenerate are also on the row.
- [ ] `@`, `#`, `/` and `:` each open a menu above the composer, fully visible with the keyboard up.
- [ ] Tools: every tool is a named tile and works; a dice roll becomes a chip; Open document opens the picker.
- [ ] Attach a photo from the camera and one from the library.
- [ ] Tap a picture: pinch, pan, double tap, swipe to the next, Save, Share, close.
- [ ] A chat held by Pascal: the hold dialog can be read and answered. A storyteller round: the board can be reordered and run.
- [ ] Change a character's outfit from the chat's wardrobe dialog.
- [ ] Open a document from the chat: it opens rendered, with no keyboard. Edit: the toolbar is over the keyboard and scrolls; type; Done; the text is saved. Back returns to the chat.
- [ ] A PDF in the file preview is sharp, fits the width, turns pages, and refits when the phone turns.
- [ ] A character page: the header is under 300 px tall; Start Chat starts a chat; a dossier field edits and saves; the tabs scroll.
- [ ] Photos: three across; upload from the camera; select two and move them.
- [ ] Help: ask a question; Return adds a line; delete a past conversation (it asks).
- [ ] Unlock a locked instance from the phone, with a password manager filling the field.
- [ ] A 480 px pane on a desktop (a split): the chat, a document and a character page take their narrow layouts, with mouse-sized controls.
- [ ] A desktop at full width: the chat, the picture viewers and the Chats list look as before.
- [ ] All six bundled themes on the chat and the character page.

## Open questions

- Does the virtualizer keep its place when the scroller's height changes and the list is **not** at the bottom (the operator is reading back and the keyboard opens)? It should stay on the same message. Check before P3.
- Does `onPointerDown` on a formatting button keep Lexical's selection on iOS Safari, or does the editor need `inputmode` handling as well? Check on an iPhone before P3.
- Should the turn strip's Skip have a confirmation on a phone, where a stray thumb is likelier? Left as it is; the owner may say otherwise.
- The Chats list has no search or paging and draws every chat. On a phone with hundreds of chats that is slow to scroll. Out of scope here; a candidate for its own issue once P1 shows how it feels.

## Decisions of record

The owner's answers and the numbered choices are in the [index](mobile-web-ui.md#decisions-of-record). Decision 2 is this spec's scope, and decision 6 the reason the header line, the action row and the turn strip lose what they lose. Choices C10 to C13 are decided by its phases.
