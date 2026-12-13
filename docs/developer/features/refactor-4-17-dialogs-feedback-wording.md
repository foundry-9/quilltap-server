# Refactor 4.17 — Dialogs, feedback and wording

**Status:** All ten phases landed (Phase 1 2026-12-07, Phases 2 to 10 2026-12-10). Follow-up Phases 11 (S13.P11, #645) and 12 (S13.P12, #649, #650, #651) landed 2026-12-12. Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). Puts every destructive confirmation behind one helper with a plain red verb and Cancel focused, guards typed work in dialogs with a `dirty` prop on the modal shell, gives toasts a close button, durations and an action slot, and makes each destination's rail label, tab title and page heading come from one table. Fixes #516.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

**Dialogs throw typed work away.** `BaseModal` (`components/ui/BaseModal.tsx`) closes on a backdrop click and on Escape unless the caller passes `closeOnClickOutside={false}` / `closeOnEscape={false}`. The prop's own comment says "A form the user is typing into opts out"; nothing checks it. 121 files render a `BaseModal`; 79 of them have an input, select, textarea or editor in the same file; 55 of those never mention `closeOnClickOutside`; 17 files pass the literal `false`. Eight form dialogs were traced from close handler to draft state and each loses the draft (#516): the character system-prompt editor (`closeModal` resets to `INITIAL_FORM_DATA`), the connection profile (`handleClose` → `form.resetForm()`), settings prompt templates (`closeModal` → `form.resetForm()`), the subprompt editor (unmounted on close), the scenario editor on the character page, the wardrobe item editor, the whisper dialog (each mounted only while open) and Create NPC (an effect clears every field on close). A ninth, `app/prospero/components/CreateProjectDialog.tsx`, holds its fields as uncontrolled inputs, and `BaseModal` renders nothing while closed, so they go too. `components/custom-tools/WorkbenchEditor.tsx` hand-rolls its own "Unsaved changes will be lost" ask.

**Destructive confirmations say "Confirm".** `showConfirmation(message)` (`lib/alert.tsx`) always draws Cancel and Confirm, and `components/alert-dialog.tsx` paints the last button `qt-button-primary`. Today:

| Path | Sites | Button | Focus on open |
|---|---|---|---|
| `showConfirmation(message)` direct | 31 calls in 27 files; 28 are destructive | "Confirm", primary colour | the dialog element |
| `requestConfirmation(message)` passed down the item families (Wardrobe, Inventory, Atlas, Disguises, folder delete, outfit history, staged outfits, fitting room) and resolved by `showConfirmation` in `ItemControlDialogShell.tsx` and `WardrobeCard.tsx` | 9 calls | "Confirm" | the dialog element |
| Bespoke dialogs: `character-delete-dialog.tsx`, `MemoryCascadeDialog.tsx`, `DeleteProjectDialog.tsx`, `DeleteDocumentStoreDialog.tsx`, `FileDeleteConfirmation.tsx`, `delete-data-card.tsx`, the Brahma and Calliope delete dialogs | 8 | "Delete Character", "Delete Message", "Delete", "Delete", "Delete Anyway", "Delete Everything", "Delete" with "Keep it", "Delete" | the dialog element |
| `DeleteConfirmPopover` via `components/ui/SettingsCard.tsx` `deleteConfig` (connection, image and embedding profiles, API keys, prompt and roleplay templates) and `tags-tab.tsx` | 7 lists | "Delete", red | Cancel |
| Hand-rolled inline rows: `ProgressionsSection.tsx`, `SubpromptsSection.tsx`, `app/aurora/[id]/cards/ScenariosCard.tsx`; a click-twice arm in `embedded-gallery/GalleryImage.tsx` | 4 | "Delete", red, before Cancel | nothing moves |

The body text ranges from "Are you sure you want to delete this chat?" to "Strike this errand from the queue?" under the same "Confirm". Three flows hide what they take: the character delete dialog starts with **Delete exclusive chats** and **Delete exclusive images** ticked (`useState(true)`, `character-delete-dialog.tsx`); deleting a message deletes every swipe in its group (`app/api/v1/messages/[id]/route.ts`) while the first confirm says only "Are you sure you want to delete this message?" (`useMessageActions.ts`); and the chat card's delete trigger is a filled red 40×40 button (`ChatCard.tsx`, `qt-bg-destructive`), the loudest control on the card, while the button that deletes is a primary "Confirm".

**Feedback disappears.** `lib/toast.tsx` removes every toast after 3,000 ms unless the caller passes a number, has no close button, no hover pause and no action. 379 `showErrorToast` calls exist; one error passes a duration (`SEND_FAILURE_TOAST_MS = 8000`); six other callers pass one for success, info or warning (4 s to 30 s). A failed model call is reported only by a toast (`read-turn-stream.ts` `error` frame, `useSSEStreaming.ts` `onError` and the empty-response path); nothing stays in the transcript beside the Resend button.

**One destination, three names.** The rail label (`lib/navigation/registry.ts`), the tab title (`DEFAULT_TAB_META`, `lib/workspace/tab-meta.ts`) and the page `<h1>` are written separately:

| Clicked | Tab title | Page heading |
|---|---|---|
| Settings | The Foundry (deep link: "The Foundry · Connections") | The Foundry |
| Scenarios | Scenarios | General Scenarios |
| Wardrobe / Inventory | The Wardrobe / The Inventory | none in a tab |
| The Atelier | Calliope's Atelier | Calliope's Atelier |
| Theme Gallery | Calliope's Specimens | Calliope's Specimens |

**One concept, several names.** In `help/*.md` (case-insensitive counts, 2026-12-07; they include unrelated senses of the same word): the user's own character is "your character" (58 hits), "persona" (130, which also covers the Settings staff lenses), "user-controlled" (10), "player character" (10), "your own character" (9), "user character" (2), "operator" (3); the UI adds a **User-controlled** badge and filter. "The Scriptorium" names the document-store screen (`help/mount-points.md`, "The Scriptorium: Document Stores") and also conversation recording and search (`help/scriptorium.md`, "The Scriptorium: Conversations and Search"; 39 links to it under five titles; the chat card's index badge tooltips start "Scriptorium:"). "Mount point" survives in three help sentences.

**Smaller gaps.** The New Chat dialog shows about twelve controls at once, and its date-and-time card is headed "Reality Injection Mode". The five activity chips (`components/layout/queue-status-badges.tsx`, "Mem", "Emb", "Sum", "Dgr", "Img") are `<span>`s with only a `title`; failures show nowhere but a chip on the Settings page. Every settings card names a help page (`help:` in `lib/settings/registry.ts`, 65 cards), and nothing reads it but a test; the help provider has no way to open a given page (`RefusedThemes.tsx`'s "Read the Themes help page" opens the Help dialog at its front page). The first-run screen titled **Setup Complete** (`app/setup/page.tsx`) comes before the profile and AI-setup steps.

## 2. Goal

- One confirmation helper, `showConfirmation`, with an options form (`confirmLabel`, `tone: 'danger'`). Danger confirms draw a red verb ("Delete chat") with Cancel focused; one footer component, `DestructiveActions`, draws those two buttons in every bespoke dialog; `DeleteConfirmPopover` is the one inline form. A grep-test keeps a delete off the plain form and keeps red buttons inside those three.
- `<BaseModal dirty={…}>`: a backdrop click never discards typed work; Escape and the close button ask first. A lint rule makes every input-bearing modal declare `dirty`.
- Toasts with a close button, per-type durations (errors stay until dismissed), hover pause and an action slot. No toast offers "Undo". A failed turn leaves an inline error on the user's message beside Resend.
- One label table, `DEFAULT_TAB_META` in `lib/workspace/tab-meta.ts`: rail label, tab title and page heading for every destination, "plain first, house name after".
- One term per concept in help and UI; the New Chat dialog folded to four fields; five clickable activity chips with a failure state; help links on settings cards and page headers; the first-run key screen retitled "Save your recovery key".

## 3. Non-goals

- **No soft delete, undo or trash** (owner decision 16). Deletes stay permanent; only the confirmations change.
- Tab titles from entities, the browser title, the address bar, search ranking and keys (#517), the narrow layout, keyboard shortcuts (#518, #519): [the workspace-navigation spec](refactor-4-17-workspace-navigation.md). It takes its static labels from §5.5's table.
- The Library browser, the names of its saved views (Files, My Photos, the Scriptorium as a view) and of the three general stores, and the Files help fix (#520): [the file-identity spec](refactor-4-17-file-identity-and-library.md).
- The generated API reference: [the API-contract spec](refactor-4-17-api-contract.md). Grep-test file walking: [the gates spec](refactor-4-17-gates-and-tooling.md).
- Not part of this set: bulk select (chats, characters, memories), branching from a message, continuing a cut-off reply, deleting a single swipe, message edit history, a shortcut sheet, project-page autosave, Cmd/Ctrl+F routed to in-chat search, a print stylesheet.
- The memory-cascade second ask when a deleted message has memories stays as it is.

## 4. Known state

**Verified** (by reading, 2026-12-07):
- `BaseModal` defaults both close flags to true; `useDialogFocus` focuses the dialog element unless something inside (an `autoFocus` control) already holds focus, so `autoFocus` on Cancel works without changing the shell.
- `AlertDialog` already passes `role="alertdialog"` for every alert and confirmation; only the labels, colour and focus are missing.
- `DeleteConfirmPopover` already focuses Cancel and handles Escape. The "SettingsCard" that uses it is `components/ui/SettingsCard.tsx` (a profile or key row), not the registry card on the Settings page, which is `CollapsibleCard` rendered by `app/settings/SettingsView.tsx`. The toggle button of `CollapsibleCard` contains the badge and title, so a help button must be its sibling.
- The 31 direct `showConfirmation` calls and 9 `requestConfirmation` calls listed in §5.2; 27 test files reference `showConfirmation`.
- Swipe totals are on the client: `swipeStates[groupId].total` (`useChatData.ts`).
- The jobs endpoint (`GET /api/v1/system/jobs`) returns `activeByKind` and `startedByKind`, not failures. `JOB_TYPE_ACTIVITY` (`lib/background-jobs/activity-kinds.ts`) maps each job type to a chip kind; the Tasks Queue card (`components/tools/tasks-queue/`) has no kind filter. The settings deep link already threads one extra field, `provider`, from `SettingsTabPayload` to a card body.
- `usePersistentState` with `booleanCodec` (`hooks/usePersistentState.ts`) is the house way to remember a UI toggle.
- `MessageRow` is memoised with a hand-written comparator; a new prop must be added there.
- The first-run routes are `/setup` (key), `/setup/profile`, then `/setup/providers` (the wizard) or `/setup/quick`.

**Traced, not reproduced:** the eight #516 dialogs and `CreateProjectDialog` (each gets a failing test in Phase 1 before its fix). `components/disguises/DisguiseDialog.tsx` was read: it holds a search box and picks, no typed prose; it opts out (§5.3).

## 5. Design

### 5.1 The confirmation helper

In `lib/alert.tsx`:

```ts
export type ConfirmTone = 'default' | 'danger'
export interface ConfirmOptions {
  body: string          // what happens, in the house voice
  confirmLabel: string  // plain verb (+ noun): "Delete chat". Never "Confirm" or "OK".
  cancelLabel?: string  // default "Cancel"
  tone?: ConfirmTone    // default 'default'
}
export function showConfirmation(message: string): Promise<boolean>   // unchanged; non-destructive asks
export function showConfirmation(options: ConfirmOptions): Promise<boolean>
export type ConfirmFn = (options: ConfirmOptions) => Promise<boolean>
```

Resolves true only when the confirm button is pressed; Escape, the backdrop and Cancel resolve false. `AlertDialog` gains `confirmLabel` / `cancelLabel` / `tone`; with `tone: 'danger'` it renders `DestructiveActions`.

`components/ui/DestructiveActions.tsx` (new): `{ confirmLabel, onConfirm, onCancel, cancelLabel = 'Cancel', busy?, busyLabel?, confirmDisabled? }`. Cancel is `qt-button-secondary` with `autoFocus`; the verb is `qt-button-destructive` with `aria-busy`. Existing classes only.

`DeleteConfirmPopover` gets a required `confirmLabel` (replacing its fixed "Delete") and `role="alertdialog"`; `SettingsCardDeleteConfig` gains a required `confirmLabel`.

The item families' `requestConfirmation: (message: string) => Promise<boolean>` props become `ConfirmFn`, so every pass-through carries a label by type.

### 5.2 Who joins, and the verbs

Every destructive flow, after Phase 2–3 (`danger` unless noted):

| Flow (site) | Confirm button |
|---|---|
| Chat (`confirmAndDeleteChat`, `lib/chat-utils.ts`) | Delete chat |
| Rebuild a chat's memories (`confirmAndReextractChatMemories`) | Rebuild memories |
| Message (`useMessageActions.ts`) | Delete message; Delete all N swipes when its group holds N > 1 |
| Message with memories (`MemoryCascadeDialog`) | Delete message |
| A chat's extracted memories (`useMemoryActions.ts`) | Delete memories |
| Memory (`memory-list.tsx`) | Delete memory |
| Document in Document Mode (`DocumentPane.tsx`) | Delete document |
| Running summary (`useSummaryActions.ts`) | Rebuild summary |
| Participant (`useChatControls.ts`) | Remove from chat |
| Character group (`confirm-delete-group.ts`) | Delete group |
| Stray files (`StrayFilesNotice.tsx`) | Discard files |
| Album photo (`PhotosView.tsx`) | Remove from album |
| Local model (`ModelManagerModal.tsx`) | Remove model |
| Item picture (`WardrobeItemImageSection.tsx`, `ItemPicturesSection.tsx`) | Delete picture |
| Capabilities report | Delete report |
| Task (`useTasksQueue.ts`) | Delete task |
| Search and replace run (`useGlobalSearchReplace.ts`) | Replace all |
| Custom tool (`WorkbenchLibrary.tsx`) / its parameter (`BuilderForm.tsx`) | Delete tool / Delete parameter |
| Leave the Workbench editor with changes (`WorkbenchEditor.tsx`) | Discard changes |
| Photo or image (`ImageModal.tsx`, `PhotoGalleryModal.tsx`, `image-gallery.tsx`, `GalleryImage.tsx` arm) | Delete photo / Delete image |
| Missing-image reference (`DeletedImagePlaceholder.tsx`) | Remove reference |
| Store files (`components/library/LibraryBrowser.tsx`, formerly `DocumentStoreBrowser.tsx`) | Delete file; Delete N files |
| Scenario (`ScenariosManager.tsx`, `ScenariosCard.tsx`) | Delete scenario |
| Held letters (`disguise-held-mail.tsx`) | Discard letter; Discard all letters |
| File (`useFileActions.ts`) / file in use (`FileDeleteConfirmation.tsx`) | Delete file |
| Wardrobe item / Inventory object / Atlas entry / Disguise | Delete item / Delete object / Delete entry / Delete disguise |
| Item folder (`useFolderBrowserState.ts`) | Remove folder |
| Staged outfit changes (`outfit-history-tab.tsx`, `useStagedLiveOutfits.ts`) | Discard changes |
| Fitting-room replace (`useFittingRoom.ts`) | Replace outfit |
| Inventory reset (`inventory-control-dialog.tsx`) | Start over |
| Character (`character-delete-dialog.tsx`) | §5.4 |
| Project / document store | Delete project / Delete document store |
| Profile, API key, template, tag rows (popover) | Delete profile / Delete key / Delete template / Delete tag |
| Progression / subprompt rows (popover) | Delete progression / Delete subprompt |
| Brahma or Calliope conversation | Delete conversation (Cancel replaces "Keep it") |
| Delete All Data (`delete-data-card.tsx`) | Delete everything (typed-word step unchanged) |

Non-destructive asks move to the options form with `tone` left default: "Save anyway" (`WorkbenchEditor.tsx`, invalid save), "Detach" (Inventory archetype).

`DeleteProjectDialog` and `DeleteDocumentStoreDialog` hold only a message and two buttons; they become `showConfirmation` calls and the two files are deleted. The character, memory-cascade, file-in-use, delete-data, Brahma and Calliope dialogs carry content the helper does not (checkboxes, lists, typed words, a special overlay layer), so they keep their own `BaseModal` and use `DestructiveActions`. The three hand-rolled rows move onto `DeleteConfirmPopover`; the gallery's click-twice arm becomes a `showConfirmation` call.

New body text, where a flow has none worth keeping, must say what is removed and that it cannot be undone; the implementer writes it in the house voice. Existing house-voice bodies stay.

**Gate:** `__tests__/unit/lib/destructive-confirmation-chokepoint.test.ts` fails when (1) `showConfirmation(` is called with anything but a string or object literal, outside `ItemControlDialogShell.tsx` and `WardrobeCard.tsx` (which forward a `ConfirmFn` value); (2) a string-literal call contains a destructive word (`delete`, `remove`, `discard`, `strike`, `clear`, `burn`, `dissolve`, `for good`, `cannot be undone`, `permanently`); (3) an options literal whose `confirmLabel` starts with Delete, Remove, Discard, Replace, Rebuild or Start over lacks `tone: 'danger'`; (4) `qt-button-destructive` appears outside `DestructiveActions.tsx`, `DeleteConfirmPopover.tsx` and a baseline allowlist kept in the test (each entry with a reason; the list may only shrink, and a stale entry fails); (5) a toast `action` is labelled "Undo". Use the shared grep-test walker from the gates spec if it has landed; otherwise `git ls-files` as the other chokepoint tests do.

### 5.3 `BaseModal` `dirty`

`dirty?: boolean` on `BaseModalProps`. While `dirty` is true:

| Close path | Behaviour |
|---|---|
| Backdrop click | Ignored. Nothing happens. |
| Escape (when `closeOnEscape`) | `showConfirmation({ body, confirmLabel: 'Discard changes', cancelLabel: 'Keep editing', tone: 'danger' })`; Discard calls `onClose`, Keep editing leaves the dialog open with focus inside it. |
| Header close button | Same as Escape. |
| The dialog's own Cancel / footer buttons | Not the shell's; unchanged (Cancel means discard). |
| `busy` | Wins: nothing closes. |

While the discard confirm is open it is the topmost `alertdialog`, so the stack rule already routes Escape and clicks to it. `dirty` false or absent: today's behaviour. A dialog with `dirty` never needs `closeOnClickOutside={false}`; Phase 1 removes that prop from the dialogs it converts. Each dialog computes `dirty` from its draft against its opening value (`jsonEqual` from `lib/hooks/use-draft.ts`, or `useDraft`'s own `dirty`); `CreateProjectDialog` tracks an `onInput` flag. `dirty={false}` is the explicit opt-out for a modal whose inputs hold nothing worth guarding (a picker, a search, a confirmation); `DisguiseDialog` takes it.

**Lint:** `scripts/check-modal-shell.mjs` gains a second rule. A file under `app/` or `components/` that renders `<BaseModal` (or a named variant) and contains `<input`, `<textarea`, `<select` or a `…Editor` element must pass a `dirty` prop to it. Files failing on 2026-12-07 go into `MODAL_DRAFT_BASELINE` in the script; an entry that now passes fails as stale, so the list only shrinks. The rule is a pure `findDraftViolations(files, read)` beside `findViolations`; no Jest test loads these `.mjs` scripts today, so `npm run lint` is its check.

### 5.4 The three flows that hide what they take

- **Character delete:** both cascade boxes start **unticked**. The button names what will go: "Delete character", "Delete character and 3 chats", "Delete character and 12 images", "Delete character, 3 chats and 12 images" (counts from the cascade preview). The always-deleted memories stay in the body text. Footer is `DestructiveActions`.
- **Message delete:** the first confirm reads the group's total from `swipeStates` (passed into `useMessageActions`) and uses "Delete all N swipes" with a body that says every swipe in the group goes.
- **Chat card:** the trigger becomes a quiet icon button (`qt-button-icon qt-button-ghost` with the destructive hover form already defined in `app/styles/qt-components/_utilities.css`, as `ProgressionsSection` uses), keeping the 40×40 hit area, `aria-label="Delete chat"` and the `chat-card__action` class.

### 5.5 Labels: one table

`DEFAULT_TAB_META` (`lib/workspace/tab-meta.ts`) becomes the label table, pure data and client-safe as today:

```ts
export interface TabMeta {
  label: string       // rail text and the first part of every title
  houseName?: string  // shown after: "Settings · The Foundry"
  title: string       // derived: label, or label + TITLE_SEPARATOR + houseName
  icon: string        // canonical icon name, as today
  help?: string       // help slug for the page header's help link (§5.7)
}
export const TITLE_SEPARATOR = ' · '
export const DEFAULT_TAB_META: Record<TabKind, TabMeta>   // built by a small `meta(label, icon, extra?)` helper
```

The table stays where it is, `DEFAULT_TAB_META` in `lib/workspace/tab-meta.ts`, which [the workspace-navigation spec](refactor-4-17-workspace-navigation.md) makes the one source of a tab's static label; this spec adds `label`, `houseName` and `help` to each entry and derives `title`. `settingsTabTitle` uses `DEFAULT_TAB_META.settings.label`. Destination items in `lib/navigation/registry.ts` read `label` from `DEFAULT_TAB_META[tabKind]` (the registry already imports `TabKind` from `lib/workspace/`). `components/layout/PageTitle.tsx` (new) takes a `kind` and renders `<h1>` with the label and, when present, `<span className="qt-page-title-house">· {houseName}</span>`; it takes a `className` so each page keeps its current heading class. The workspace-navigation spec owns the entity kinds (`salon`, `character`, `document`, `terminal`) and `browserTitle`; their rows here are fallbacks only. A house suffix is added only where the destination is the house feature itself.

| Kind | Rail before → after | Tab before → after | Heading before → after | `help` |
|---|---|---|---|---|
| home | Home | Home | greeting (unchanged) | homepage |
| aurora | Characters | Characters → Characters · Aurora | Characters → Characters · Aurora | characters |
| salon-list | Chats | Chats → Chats · The Salon | Chats → Chats · The Salon | chats |
| scenarios | Scenarios | Scenarios | General Scenarios → Scenarios | general-scenarios |
| brahma | Brahma Console → Console | Brahma Console → Console · Brahma | none | brahma-console |
| wardrobe | Wardrobe | The Wardrobe → Wardrobe | none | wardrobe |
| inventory | Inventory | The Inventory → Inventory | none | inventory |
| atlas | The Atlas → Atlas | The Atlas → Atlas | none | atlas |
| custom-tools | Pascal's Workbench → Custom Tools | → Custom Tools · Pascal's Workbench | Pascal's Workbench → Custom Tools · Pascal's Workbench | pascals-workbench |
| prospero | Projects | Projects → Projects · Prospero | Projects → Projects · Prospero | projects |
| files, photos, scriptorium | set by the file-identity spec; this rule applies | | | files / photo-gallery / mount-points |
| search-replace | Search & Replace | Search & Replace | Search & Replace | search-and-replace |
| generate-image | Generate Image | Generate Image | Generate Image | none |
| theme-editor | The Atelier → Theme Editor | Calliope's Atelier → Theme Editor · Calliope's Atelier | same as tab | theme-editor |
| theme-specimens | Theme Gallery | Calliope's Specimens → Theme Gallery · Calliope's Specimens | same as tab | theme-editor |
| settings | Settings | The Foundry → Settings · The Foundry; deep link "The Foundry · Connections" → "Settings · Connections" | The Foundry → Settings · The Foundry | settings |
| profile / about | Profile / About | unchanged | unchanged | profile / none |

Unchanged rows not listed (`character-new`, `settings-wizard`, `document-standalone`) keep their titles. `qt-page-title-house` is defined in `app/styles/qt-components/_typography.css` (muted, normal weight); run `npm run generate:theme-styled-by`.

### 5.6 Toasts

`lib/toast.tsx`:

```ts
export interface ToastAction { label: string; onClick: () => void }
export interface ToastOptions { type?: ToastType; duration?: number | 'sticky'; action?: ToastAction }
export function showToast(message: string, options?: ToastOptions): string
export function dismissToast(id: string): void
// show{Success,Error,Warning,Info}Toast(message, durationOrOptions?: number | Omit<ToastOptions, 'type'>)
```

| Type | Default | Close button | Action |
|---|---|---|---|
| success | 4 s | yes | optional |
| info | 5 s | yes | optional |
| warning | 8 s | yes | optional |
| error | stays until dismissed | yes | optional |

An explicit `duration` wins (the six existing timed callers keep theirs); `SEND_FAILURE_TOAST_MS` is deleted so the send failure follows the error rule. The timer pauses while the pointer is over the region or focus is inside it, and resumes with the time left. A toast with the same type and text as a visible one restarts that one's timer instead of stacking. At most five show; a sixth removes the oldest timed toast, else the oldest. The close button is `aria-label="Dismiss"`; an action runs `onClick`, then dismisses. Roles are unchanged (polite region; errors `role="alert"`). New classes `qt-toast-close` and `qt-toast-action` in `app/styles/qt-components/_interactive.css`.

First action users: **Retry** on the four "Please try again" toasts in `useTurnManagement.ts` and the document-close failure in `useDocumentMode.ts`; **Open settings** on the theme fallback warning (`ThemeProvider.tsx`, Appearance card); **Open Tasks Queue** on the "queued" toasts in `useChatControls.ts` (story background), `useSalonAvatars.ts`, `SalonListView.tsx` and `character-conversations-tab.tsx`, filtered by kind (§5.9). Actions navigate through `useWorkspaceNavigate`, never a route change.

**Inline turn error.** The send path's `onError` and the empty-response path in `useSSEStreaming.ts` record `{ userMessageId, message }` for the user message that Resend is offered on after `fetchChat()`. `VirtualizedMessageList` passes it to that `MessageRow` as `turnError` (added to the memo comparator), which draws one line under the message, beside Resend, in `qt-message-turn-error` (new, `app/styles/qt-components/_chat.css`), with no live-region role (the toast already announces). It clears on Resend, on the next send and when the chat changes; it is client state and does not survive a reload. A send that never reached the database restores the composer as today and gets the toast only. The `error` frame of a concurrent turn (`read-turn-stream.ts`) keeps the toast only.

### 5.7 Help links

`HelpChatProvider` gains `openHelpTopic(slug: string)`: opens the dialog on the Guide tab and shows that page (a requested slug plus nonce that `HelpChatDialog` and `HelpGuideTab` consume). `CollapsibleCard` gains `helpSlug?`, rendered as an icon button (`help` icon, `qt-button-icon qt-button-ghost`, `aria-label="Help: <card title>"`) beside, not inside, its toggle; `SettingsView` passes `card.help`. `PageTitle` renders the same button when its table row has `help`. `RefusedThemes.tsx` calls `openHelpTopic('themes')`.

### 5.8 One name per concept

| Concept | Term in help and UI | Retired (help prose, UI labels) | Where |
|---|---|---|---|
| A character the user writes lines for | "a character you play"; badge and Aurora filter **Played by you**; the **Play As** control unchanged. First mention on a help page: "a character you play (some apps call this a persona)". | user-controlled, user character, player character, your own character, operator (in this sense), persona (in this sense) | `help/*.md` (find with `ggrep -rniE 'user-controlled\|user character\|player character\|your own character\|persona'`), `CharacterHeader.tsx`, `AbilitiesSection.tsx`, `ChatDefaultsSection.tsx`, `ReverseUserDialog.tsx`, `TemplateTools.tsx`, `BulkCharacterReplaceModal.tsx`, `InsertAnnouncementDialog.tsx`, the Aurora filter label. URL values (`?filter=user-controlled`) and `controlledBy` stay. "Persona" stays for the Settings staff lenses. |
| A searchable collection of files | "document store" | mount point; "shelf" or "shelves" used as the name of a store | `help/mount-points.md` and two other pages; the Scriptorium page subtitle (`ScriptoriumView.tsx`), which must say it manages document stores, both folder-backed and kept inside Quilltap |
| A character's own store | "the character's vault", defined on first use as the document store Quilltap keeps for that character; never for other stores | vault for project or general stores | help pages |
| The Scriptorium | the screen that lists document stores (`/scriptorium`) and nothing else | the Scriptorium as the name of conversation recording and search | `help/scriptorium.md` retitled "Conversation Records and Search" (file name kept, opening rewritten, the 39 links retitled); `ChatCard.tsx` badge tooltips start "Search index:"; `ComposerDocReferencesSettings.tsx` and `WorkbenchLibrary.tsx` keep "Scriptorium" (they mean the store screen) |
| The first-run key | "recovery key"; the environment variable name stays as written | "encryption pepper" as the key's name | `app/setup/page.tsx`, `help/startup-wizard.md`, `help/database-protection.md` |
| Library views, the three general stores | set by the file-identity spec | | |

### 5.9 New Chat fold, activity chips, first run

**New Chat** (`components/new-chat/NewChatForm.tsx`): shown always are the character picker, **Connection Profile**, **Play As** and the project picker. A **More options** disclosure button (`aria-expanded`, chevron icon, existing classes) holds, in this order: **Make this an autonomous room**, System Prompt, Subprompts, Roleplay Template, Image Generation Profile, The Concierge, Starting Scenario, the outfit and disguise selectors, **Auto-generate character avatars**, and the date-and-time card, whose heading becomes **Date and time**. Open state: `usePersistentState('quilltap:new-chat:more-options-open', false, booleanCodec)`; it is forced open (without writing the stored value) while the autonomous box is ticked.

**Activity chips:** five `<button>`s. Visible text stays the short label; plain names **Memory**, **Indexing**, **Summaries**, **Content checks**, **Images** go in `ACTIVITY_CHIPS` as `name`, in the accessible name ("Memory: 2 running, 1 failed") and in a `Tooltip` (which opens on keyboard focus). A click opens `/settings?section=tasks-queue&kind=<kind>` through `useWorkspaceNavigate`; on touch the Tasks Queue's filter shows the plain name. Server: `getFailedCountsByKind` beside `getActiveCountsByKind` (`FAILED` status, attempts left; not `DEAD`, which is unlisted and kept 30 days), returned as `failedByKind` from `GET /api/v1/system/jobs`. A chip with failures adds `qt-queue-badge-failed` (new, beside the `qt-queue-badge-*` rules in `_content.css`) and an alert icon. Deep link: `kind` joins `SettingsTabPayload`, the settings address and `parseHrefToIntent` the way `provider` does; `tasksQueueHref(kind?)` in `lib/settings/hrefs.ts`. The Tasks Queue card gains a kind select (All, then the five names), filtering by `JOB_TYPE_ACTIVITY`.

**First run** (`app/setup/page.tsx`, generated-key branch): heading **Save your recovery key**; a line **Step 1 of 3**; one plain sentence that says what the key is for, taken from what the current screen and `help/startup-wizard.md` already say, with the environment-variable sentence behind a **Details** disclosure; **Copy** and **Download as file** (a client-side `.txt` named `quilltap-recovery-key.txt` holding the key); an **I've saved it** checkbox that enables **Continue to Quilltap** (and **Continue Anyway** in the restart case). `/setup/profile` shows **Step 2 of 3**; `/setup/providers` and `/setup/quick` show **Step 3 of 3** above their own content.

## 6. Phases

Each phase is one PR, green and releasable. None touches `packages/`, plugins or the schema.

1. **Guard typed work (#516).** `ConfirmOptions` / `ConfirmFn` and the options form of `showConfirmation`; `AlertDialog` labels and tone; `DestructiveActions`; `BaseModal` `dirty`; `dirty` on the eight traced dialogs and `CreateProjectDialog`, `dirty={false}` on `DisguiseDialog`; the draft rule and baseline in `check-modal-shell.mjs`. Help: new `help/dialogs-and-messages.md` ("Dialogs, Confirmations and Messages", `url: *`, Getting Started in `lib/help-guide/categories.ts`), `help/roleplay-templates-settings.md`. Rules: `frontend.md` (the `dirty` rule). Not behaviour-neutral.
2. **One door for destructive confirmation.** Every row of §5.2 except the character dialog; `ConfirmFn` through the item families; delete the project and store dialog files; popover `confirmLabel`; inline rows onto the popover; the 27 affected test files; the grep-test. Help: every page naming a confirm button (`ggrep -l '\*\*Confirm\*\*\|\*\*Delete\*\*' help/*.md`, at least `chats.md`, `chat-message-actions.md`, `projects.md`, `mount-points.md`, `search-and-replace.md`, `system-tasks-queue.md`), plus the confirmation section of `dialogs-and-messages.md`. Rules: `frontend.md`. Not behaviour-neutral.
3. **What a delete takes.** §5.4. Help: `character-management.md` (boxes start unticked, button names), `chat-message-actions.md` (swipe count), `chats.md` (the quiet trigger).
4. **Toasts and the inline turn error.** §5.6. Help: `dialogs-and-messages.md` (messages section), `chats.md` and `chat-message-actions.md` (the error line beside Resend).
5. **Labels.** The extended `DEFAULT_TAB_META`, rail labels read from it, `PageTitle` on every heading in §5.5, `qt-page-title-house`. Both specs edit `tab-meta.ts`; whichever lands second rebases onto the other. Help: `navigation.md` (menu rows), every page whose menu directions name a renamed row (`navigation-phrases.test.ts` lists them), `settings.md`, `brahma-console.md`, `pascals-workbench.md`, `theme-editor.md`, `atlas.md`. Rules: `frontend.md` ("a destination's label lives in `DEFAULT_TAB_META`").
6. **Help links.** §5.7. Help: `settings.md` and `help-chat.md` (the help button).
7. **One name per concept.** §5.8. Needs the file-identity spec's view and store names for its last row. Help: the pages the greps in §5.8 find. `docs/developer/GLOSSARY.md` row for the Scriptorium.
8. **New Chat fold.** §5.9. Help: `chats.md` (field list), `chat-settings.md` ("Date and time" card).
9. **Activity chips.** §5.9. `docs/developer/API.md` (`failedByKind`), unless the API-contract spec's generated reference has replaced it. Help: `system-tasks-queue.md` (chips are buttons, plain names, failure state, kind filter).
10. **First run.** §5.9. Help: `startup-wizard.md`, `database-protection.md`.

11. **A dialog covers the workspace pane that opened it** (added 2026-12-12, owner; stage 13a). #645: `BaseModal`, `WizardModal`, `SlideOverPanel` and `showConfirmation` render into a per-pane overlay host (built on `WorkspacePortalRegistryProvider` in `components/workspace/workspace-tab-context.tsx`), which sits above the pane's sticky toolbar so bugs 40 and 99 stay fixed, and covers that pane's content under its tab strip; the other pane, both tab strips and the rail stay usable. Sizes that read the viewport (`.qt-dialog-wide`'s `100vw`, `max-h-[90vh]`) read the pane (container units). Window-level dialog providers (New Chat, the confirmation helper) take the pane that asked, else the focused pane. The focus trap, the Escape stack and click-outside work per dialog as today; a click in the other pane does not close a dialog. Stays window-wide: the start-up gates, first run, the Brahma Console's `FloatingDialog`, and the full-screen image viewers on `check-modal-shell.mjs`'s allowlist. The narrow shell (one pane shown) and `ComposerToolsSheet` keep working. The rule goes in `frontend.md` and `check-modal-shell.mjs`. Live on V4test: the issue's "How to verify" list. High-risk: a second review and the owner's look at the diff.
12. **Small interface fixes** (added 2026-12-12, owner; stage 13a). #651: an action's error toast has a stable id tied to the action and is dismissed when the same action next succeeds (the Wardrobe dialog's Preview first; any other action that raises an error toast and is retried in place follows the same door from S13.P4). #650: in `PhysicalDescriptionCard.tsx`'s `VariantField` each counter is drawn after its editor, and the group note is a heading or paragraph, not a `<label>` with no control. #649: the session and instance-settings queries mounted at the app root stay disabled until `GET /api/v1/system/unlock` reports the instance resolved, so `/setup` and `/unlock` log no 503 or 423 responses.

Phases 8, 9 and 10 depend only on Phase 1 (none on each other) and may land in any order after it. Every phase adds a `docs/CHANGELOG.md` entry.

## 7. Tests and gates

Component tests use scoped queries (`within(dialog)`) and `{ timeout: 4000 }` on multi-step waits.

| Phase | Test file | Asserts |
|---|---|---|
| 1 | `__tests__/unit/components/ui/BaseModal-dirty.test.tsx` | dirty: backdrop mousedown leaves it open; Escape and × show "Discard changes"; Keep editing keeps it; Discard calls `onClose`; busy wins; not dirty closes as today |
| 1 | one test per converted dialog under `__tests__/unit/components/` (system prompt, connection profile, settings prompt, subprompt, scenario card, wardrobe item, whisper, Create NPC, Create Project) | type, mousedown on the overlay, the text is still there; each written failing first |
| 1 | `__tests__/unit/alert.test.tsx` (extend) | danger tone: red verb, Cancel focused, resolves false on Escape |
| 1 | `npm run lint` | the draft rule passes with the baseline; removing `dirty` from a converted dialog fails it, and so does a stale baseline entry |
| 2 | `__tests__/unit/lib/destructive-confirmation-chokepoint.test.ts` | §5.2 gate rules 1–5 |
| 3 | `character-delete-dialog.test.tsx` (extend), `useMessageActions` test | unticked defaults and counted labels; "Delete all 3 swipes" |
| 4 | `__tests__/unit/lib/toast-options.test.tsx` (with the two existing toast tests updated) | per-type durations with fake timers, sticky errors, hover pause, dedupe, cap of five, action runs then dismisses |
| 4 | `MessageRow` / `VirtualizedMessageList` test | the error line beside Resend and its clearing |
| 5 | `__tests__/unit/lib/workspace/tab-meta-labels.test.ts` | every `TabKind` has a row; `title` follows the rule; registry destination labels equal the table; `help` slugs exist in `help/` |
| 6 | `CollapsibleCard.test.tsx` (extend), help provider test | the button calls `openHelpTopic` with the card's slug |
| 8 | `components/new-chat/__tests__/NewChatForm.test.tsx` (extend) | four fields shown; fold remembered; forced open by autonomous |
| 9 | `queue-status-badges` test; repository test for `getFailedCountsByKind` | button, accessible name, failure class; kind filter |
| 10 | `__tests__/unit/app/setup/setup-page-recovery-key.test.tsx` | Continue disabled until the box is ticked; download produces a file |

After every phase: `npx jest __tests__/unit/help __tests__/unit/lib/help`, `npx tsc`, `npm run lint`.

By hand on the V4test instance: type in the system-prompt dialog and click the backdrop (Phase 1); delete a chat and a message with swipes, check focus lands on Cancel (Phases 2–3); kill a provider key and send, check the error line and the sticky toast (Phase 4); click each rail row and compare tab and heading with §5.5 (Phase 5); click a chip with a failed task (Phase 9).

## 8. Decisions

**Decided by the owner (2026-12-07):**
- **15. Labels: plain first, house name after.** A tab and page title starts with the label that was clicked, with the house name after it ("Settings · The Foundry"), as the Help window already does. Destructive buttons carry a plain red verb ("Delete chat") with Cancel focused; the dialog's body text keeps the house voice.
- **16. Deletes stay permanent.** No undo toast and no Trash; only the confirmation dialogs are improved.

**Decided by the owner (2026-12-12, at S13.P11):**
- **17. Every `FloatingDialog` is window-wide, not only the Brahma Console.** Help, Compose Mail, Inform, the impersonation voice and Insert Announcement float over the whole window as the Console does; #645's check list item for Compose Mail reads accordingly (it is a floating window, not a pane dialog).
- **18. A covered tab's toolbar actions wait.** While the tab in front has a dialog over its pane, that tab's contextual actions in the global page toolbar are disabled, and come back when the dialog closes.
- **19. Escape reaches a pane's dialog only from inside that pane.** With focus in the rail, the page toolbar or nowhere, Escape closes no pane dialog.

**Settled in this spec:**
- `showConfirmation` keeps its string form and gains an options overload; `ConfirmFn` takes options only, so pass-throughs always carry a label. No `title` field: the button carries the verb (Phase 1).
- Project and store delete dialogs join the helper; the six richer dialogs keep their shells with `DestructiveActions`; the popover stays as the inline form. One footer component is enough to make them agree (Phase 2).
- A red button outside the three confirmation components is a gate failure, and delete triggers are quiet; red means "this click deletes" (Phase 2).
- Character delete cascades start unticked and the button names what goes: with no undo, the extra loss should be the user's own act (Phase 3).
- Message groups are counted as "swipes", the word the help pages and the swipe arrows already use (Phase 3).
- `dirty`: backdrop ignored, Escape and × ask, the dialog's own Cancel does not ask, `busy` wins, `dirty={false}` is the opt-out; a stray click is the accident, a Cancel is a choice (Phase 1).
- The draft lint starts with a baseline that may only shrink, so Phase 1 stays one reviewable change (Phase 1).
- Toast durations: success 4 s, info 5 s, warning 8 s, errors until dismissed; explicit numbers still win; at most five; duplicates merge; `SEND_FAILURE_TOAST_MS` goes (Phase 4).
- The inline turn error is client state and sits only where Resend is offered; it is a pointer to a recovery that already exists (Phase 4).
- The label table is `DEFAULT_TAB_META` in `lib/workspace/tab-meta.ts`, as the workspace-navigation spec has it, keyed by `TabKind`, separator " · ", house suffix only where the destination is the house feature (Phase 5).
- Rail labels that are house names become plain: Console, Atlas, Custom Tools, Theme Editor; "Scenarios" heading drops "General" (Phase 5).
- Terms: "a character you play" / **Played by you**; "document store"; "vault" only for a character's store; the Scriptorium only for the store screen, `help/scriptorium.md` keeps its file name; "recovery key" (Phase 7).
- More options holds everything but the four fields, autonomous toggle included, remembered per browser in `localStorage`, forced open while autonomous (Phase 8).
- Chip failures count `FAILED` only, matching the Settings attention chip; plain names Memory, Indexing, Summaries, Content checks, Images (Phase 9).
- First run counts three steps (key, profile, AI setup), matching the help page's first three; the download is a client-side text file (Phase 10).
- Help for dialogs, confirmations and toasts goes on one new page, `help/dialogs-and-messages.md` (Phase 1).

## 9. Outcome

### Phase 1 (S13.P1), 2026-12-07

Landed as §5.1 and §5.3 describe: the options form of `showConfirmation`, `AlertDialog` labels and tone, `DestructiveActions`, `BaseModal` `dirty`, the nine dialogs guarded, `DisguiseDialog` opted out, and the draft rule in `check-modal-shell.mjs` with a baseline of 71 files (78 modal tags). All nine traced dialogs failed their "keeps the draft" test on `HEAD`; none is struck. Owner confirmed the `dirty` behaviour as written at the stage 1 checkpoint.

Departures:

- None of the nine dialogs passed `closeOnClickOutside={false}`, so none was removed; the 18 files that pass it are in the baseline.
- Create Ad-hoc NPC drew its own header ×, which called `onClose` directly and would have skipped the discard question; it now uses the shell's `showCloseButton`.
- `WizardModal` forwards `dirty`, so the six wizard files can leave the baseline.
- The connection-profile dialog takes its opening value after a provider preselected on opening has been applied, so opening from a provider card is not dirty at once.
- The lint rule is a text scan of `<BaseModal` / `<WizardModal` opening tags, skipping strings, expressions and comments inside the tag; an `<input` or `<BaseModal` inside a comment elsewhere in the file still counts.
- `help/dialogs-and-messages.md` describes toasts as they are today; Phase 4 rewrites that section.
- Found, left for later: the roleplay-template form closes on Escape without asking and resets (in the baseline); the subprompt and system-prompt editors pass no `busy` while saving, so Escape can close them mid-save, as before.
- Live pass on V4test: the character system-prompt dialog kept a typed name through a backdrop click; Escape asked, Keep editing kept it, Discard changes closed it.
- Follow-up in S10.P1's commit: the Cancel-focus checks in `BaseModal-dirty.test.tsx` and `alert.test.tsx` asserted focus the moment the confirmation appeared and failed under load (one miss left the confirmation open and failed the next six cases); they now wait, with `{ timeout: 4000 }`.
- Follow-up in S1.P3's commit: CI's coverage run still failed it, with focus on the confirmation itself rather than Cancel. `useDialogFocus` now prefers a `[data-autofocus]` control (Cancel carries it) over the dialog, since React's one-time `autoFocus` can run before the dialog is attached; `__tests__/unit/hooks/useDialogFocus.test.tsx` holds it.

### Phase 2 (S13.P2), 2026-12-10

Landed as §5.1 and §5.2 describe for every row but the character dialog: all 31 direct `showConfirmation` calls take the options form with the §5.2 verbs; `requestConfirmation` is a `ConfirmFn` through the Wardrobe, Inventory, Atlas, Disguises, fitting room, staged outfits and outfit history, and so is `useItemFolderHandlers`' `confirm` (the folder delete, "Remove folder"); `DeleteProjectDialog.tsx` and `DeleteDocumentStoreDialog.tsx` are gone; the memory-cascade, file-in-use, Delete All Data, Brahma and Calliope dialogs use `DestructiveActions` (Cancel replaces "Keep it"); the popover takes `confirmLabel` and `role="alertdialog"`; the three hand-rolled rows are popovers; the gallery arm is a `showConfirmation` call. The gate is `__tests__/unit/lib/destructive-confirmation-chokepoint.test.ts`, on the shared walker, with self-checks for each rule; it fails on the commit before this phase (string-form deletes under rule 2, red triggers under rule 4). Owner confirmed the §8 choices for this phase at the stage 10 checkpoint.

Departures and additions:

- **Sites the spec missed, swept in.** The avatar-rolls grid had a second click-twice arm (`AvatarRollsSection.tsx`) beside the album's; both are confirmations ("Delete image" for a roll, "Delete photo" for an album photo), and `GalleryGrid` / `GalleryImage` lost `confirmDelete` / `isConfirmingDelete`. A fourth hand-rolled row, the character system-prompt list (`PromptList.tsx`), and a fifth, the physical description's "Remove it entirely?" (`PhysicalDescriptionCard.tsx`), are popovers ("Delete prompt", "Delete description"). The memory regeneration card's inline "Yes, regenerate" and the state editor's inline "Confirm Reset" are `showConfirmation` calls ("Rebuild memories", "Reset state"). The draft, primitive and theme-asset confirmations in the Atelier (`DraftDialogs.tsx`, `PrimitivesPanel.tsx`, `assets/shared.tsx`) use `DestructiveActions`; `ConfirmRemoveDialog`'s `confirmLabel` is required and each section names its noun.
- **Quiet triggers.** Every control that only opens a delete lost `qt-button-destructive` for `qt-button-secondary … hover:qt-text-destructive` (or the ghost icon form): project, store, group and character cards, the settings-row and tag toggles, the Library's selection-mode Delete, the photo detail's remove, the model manager's Delete, Delete Job, the capabilities report's trash, a participant's remove button, the gallery tiles, Delete All Data and Reset State. Two non-delete red buttons went primary (Search and Replace's **Replace…**, Delete All Data's **Continue**), and two non-delete red buttons went plain (the custom tool intervention's **Set it aside**, the optimizer's **Reject**). The chat card's filled red trigger is `qt-bg-destructive`, not the gated class, and stays for Phase 3 (§5.4). The character card's trigger is quiet now; its dialog's footer is Phase 3 and sits on the baseline.
- **The red-button baseline** holds six files, each with its reason: the character delete dialog (Phase 3), the plugin and refused-theme **Uninstall** buttons (they delete on that click, with no confirmation; adding one was not in this phase), the Workbench's save-conflict "Overwrite with mine" (its other button is "Reload theirs", not a Cancel, so `DestructiveActions` does not fit), the theme specimen sheet and the theme hook family list (they name the class, they are not buttons).
- **Rule 3 reaches pass-throughs.** It checks options literals handed to `requestConfirmation(` and `confirm(` as well as `showConfirmation(`, so a label written in an item-family hook is held too.
- **Small API additions.** `DestructiveActions` takes `focusCancel` (default true): Delete All Data's typed-word step turns it off so the field keeps focus; the red button stays disabled until the word is typed. `DeleteConfirmPopover` takes `align: 'start' | 'end'` because the rows it now serves put the toggle at the right edge. The unused `destructive` action variant of `SettingsCard` is removed.
- **Bodies.** New house-voice bodies where the old one was "Are you sure…" (chat, message, memory, file, capabilities report, project); existing house-voice bodies kept. The message confirm's body and label wait for Phase 3's swipe count.
- **Fitting room.** All three of its replace asks (reset to worn, reset to defaults, empty every slot) read "Replace outfit".
- **Left as they are:** Ariel's click-twice terminal kill and the embedding profile's click-twice re-embed arms (neither deletes your data); the Inventory archetype delete's `requestAlert` choice ("Detach all and delete" / "Cancel", through `showAlert`) — a choice between two outcomes, not a confirm, which the gate does not see; the Tags card's **Remove Style**, which acts on its click and is red text, not the gated class. Triggers painted red with `qt-bg-destructive` rather than the gated class also stay: the chat card's (Phase 3), the lightbox delete buttons in `ImageModal.tsx` and `ChatGalleryImageViewModal.tsx`, the tile bin in `image-gallery.tsx` and the Remove button in `DeletedImagePlaceholder.tsx`. Rule 4 does not see them; a later pass can widen it.

### Phase 3 (S13.P3), 2026-12-10

Landed as §5.4 describes. The character delete dialog's cascade boxes start unticked; its footer is `DestructiveActions`, whose verb is built by `characterDeleteLabel(chats, images)` from the preview's counts of what is ticked ("Delete character", "Delete character and 1 chat", "Delete character, 3 chats and 12 images"); it stays disabled while the preview loads, and a failed preview leaves it at "Delete character". The dialog leaves the red-button baseline. `useMessageActions` takes `swipeStates` as a new last argument (read through a ref, as `messages` is, for the memoised rows' closures) and asks "Delete all N swipes" when the line's group total is above one. The chat card's trigger is `qt-button-icon qt-button-ghost h-10 w-10 hover:qt-text-destructive` with its class and name kept. Every new behaviour's test failed on the commit before this phase. Owner confirmed the §8 choices at the stage 10 checkpoint.

Departures and notes:

- The dialog's heading stays "Delete Character"; only the button is the counted verb. Its "Are you sure…" body became a house-voice line that says the character's memories go with it, which §5.4 keeps in the body.
- `help/dialogs-and-messages.md` gained a sentence on counted buttons beside the three pages the phase names.
- Not done here, because §5.4 does not cover them: the picture viewers' delete triggers painted with `qt-bg-destructive` (`ImageModal.tsx`, `ChatGalleryImageViewModal.tsx`, `image-gallery.tsx`, `DeletedImagePlaceholder.tsx`). Rule 4 still reads only `qt-button-destructive`.

### Phase 4 (S13.P4), 2026-12-10

Landed as §5.6 describes. `lib/toast.tsx` exports `showToast`, `dismissToast`, `ToastAction`, `ToastOptions`, `DEFAULT_TOAST_DURATIONS` (success 4 s, info 5 s, warning 8 s, error `'sticky'`) and `MAX_VISIBLE_TOASTS` (5); the typed helpers take a number or options. Every toast has a **Dismiss** close button (`qt-toast-close`) and may carry one action (`qt-toast-action`) that runs, then dismisses; the region holds every timer while the pointer is over it or focus is inside it and resumes with the time left; a toast with the same type and text restarts the one showing; a sixth removes the oldest timed toast, else the oldest. `SEND_FAILURE_TOAST_MS` is gone. The inline turn error is `turnError` in `useSSEStreaming`, drawn by `MessageRow` as `qt-message-turn-error` (in the memo comparator). The new tests failed on the commit before this phase. Owner confirmed the §8 choices at the stage 10 checkpoint.

Departures and notes:

- **The theme fallback notice moved.** `ThemeProvider` sits above the workspace provider, so `useWorkspaceNavigate` there has no workspace and would fall back to a route change. The provider now holds the notice (`fallbackNotice` / `clearFallbackNotice` on the theme context, still once per browser per theme), and a renderless `ThemeFallbackNotice` mounted inside `WorkspaceProviders` in `app-layout.tsx` shows it with **Open settings** (Appearance card) and its existing 10 s.
- **Open Tasks Queue has no kind filter yet.** The filter and `tasksQueueHref(kind)` are Phase 9's; this phase adds `tasksQueueHref()` (no argument) in `lib/settings/hrefs.ts` and one hook, `useOpenTasksQueueAction` (`components/tools/tasks-queue/hooks/`), used by all five queued toasts: story background, avatar, the Chats list's and the character Conversations tab's rendering, and the Conversations tab's archive refresh (a sixth "queued" toast the spec did not list). Phase 9 adds the kind there.
- **The error is kept with the chat, and the row that offers Resend draws it.** `canResendMessage` moved out of `useMessageActions` into `app/salon/[id]/hooks/resend-target.ts`. `turnError` holds the reason only; `VirtualizedMessageList` hands it to the row whose Resend is showing (at most one). It is recorded when the server saved the user's line (the error frame's `userMessagePersisted`, else the read) and nothing was handed back to the composer, and for an empty reply.
- **Rework after the live pass (round 1).** The first build pinned the error to a message id read with `resendTargetId` right after the post-failure `fetchChat()`. Live, nothing was pinned: the turn's Commonplace Book whisper (an ASSISTANT row with words, `systemSender: 'commonplaceBook'`) sat after the user's line, and `canResendMessage` counted it as a reply, so the rule found no target. The read itself was not late: `useChatData`'s setter updates its ref synchronously, so the saved row is there when `fetchChat()` resolves. Two changes: a Staff row (`systemSender` set) is no longer a reply in `canResendMessage`, so Resend stays on a line nothing has answered (it also now shows after a turn whose only rows were Staff notices, such as a "nothing to add" pass); and the error no longer depends on a transcript read at one instant (`resendTargetId` is removed). Resend removes Staff rows after the line from the screen with the rest; they are still stored and come back on the next read. Tests: `useSSEStreaming-turn-error.test.tsx` gained the live ordering (saved row and a Staff row arriving on a later read) and the in-time read with a Staff row; both failed on the first build.
- **Clearing.** On the next send (`sendMessage`'s `before`), on Resend (`SalonView` wraps `resendMessage` to call `clearTurnError` first) and when `chatId` changes (state adjusted during render, not an effect). A workspace tab kept alive in the background keeps its line.
- **The line's words** are house voice: "The reply went astray: <reason>", with an alert icon, in the bubble's own foreground and a destructive rule at its edge, so it keeps the bubble's contrast.
- **The toast region is a floating layer** (`FLOATING_LAYER_ATTR`), so clicking a toast's buttons or pressing Escape in one does not close the dialog beneath it. Not in the spec; needed once toasts have buttons.
- **Retry.** `useTurnManagement`'s four handlers are named function expressions so the action can call the handler again; `useDocumentMode`'s close reads itself through a ref (the React Compiler lint refuses a self-reference there).
- The two existing toast tests needed no change (both pass explicit durations). `useSSEStreaming-send-failure.test.tsx` and `useSSEStreaming-golden.test.tsx` now expect no duration on a failed send; `useTurnManagement.test.ts` expects the Retry action; `useChatControls.pause-sync.test.tsx` mocks the new hook (no app router is mounted there).
- Rule 5 of the destructive-confirmation gate already matches the `action: { label: 'Undo' }` shape this API uses; it needed no change.


### Phase 5 (S13.P5), 2026-12-10

Landed as §5.5 describes, with the owner's decision as written (rail rows **Console**, **Atlas**, **Custom Tools**, **Theme Editor**; "plain first, house name after"; the Scenarios heading drops "General"). `DEFAULT_TAB_META` in `lib/workspace/tab-meta.ts` is the label table: each row is built by `meta(label, icon, { houseName, help })`, `title` is derived by `composeTabTitle` with `TITLE_SEPARATOR` (" · "), and `settingsTabTitle` uses the label ("Settings · Connections"; a persona lens "Settings · <persona name>"). Destination rows in `lib/navigation/registry.ts` take their text from the table through `destinationItem`, so the rail's flyouts, the narrow drawer's sheets, `GET /api/v1/system/navigation` (the desktop menu bar) and the operator form's page list follow it. `components/layout/PageTitle.tsx` draws the `<h1>` from the table, with the house part in `qt-page-title-house` (`_typography.css`, muted, normal weight). The test is `__tests__/unit/lib/workspace/tab-meta-labels.test.ts`; it fails on the commit before this phase (the rail's labels, the titles, and the table's new fields). No schema, export or backup change.

Departures and notes:

- **The file-identity rows keep their words.** Files, My Photos and The Scriptorium (that spec's §5.10 and §5.11) are labels with no house name, so their rail rows, tab titles and headings do not change; only the heading is now drawn by `PageTitle`. "The Scriptorium" stays as the label: decision 15's plain list names four rows, not this one, and §5.8 (Phase 7) settles what the Scriptorium names.
- **Headings the table has but the page draws differently.** My Photos uses `PageTitle` only with no album chosen; with an album the heading is the album's name, as before. About keeps "About Quilltap" (the table says unchanged, and the label alone would drop the brand). The Custom Tools library heading keeps its wrench icon through `PageTitle`'s `leading` prop, and the Workbench editor's heading is the tool's name, as before. The Theme Editor heading is on the draft list (`DraftList.tsx`); an open draft's header is the draft's name. Wardrobe, Inventory, Atlas and Console have no page heading in a tab, as the table says.
- **`qt-page-title-house` is not a theme hook.** §5.5 asks only for the class; `themes.md` does not require a hook for a class like it, and a hook would need a specimen. Themes can still reach it by class. `npm run generate:theme-styled-by` found nothing to change (the table lists hooks).
- **The CLI's theme engine was rebuilt** (`npm run build:cli-theme-engine`): the hook catalogue reads the navigation registry, which now imports the label table (and through it the settings registry), so the bundle grew by about 1 KB.
- **`help` is stored, not drawn.** Every row the table gives a slug carries it; the help link is Phase 6.
- **A restored tab takes the new names at once** (added in the row's first rework, at the coordinator's decision). The layout in `localStorage` holds each tab's title and icon; for a tab whose view does not name it they are a cache of the table, so `deserializeWorkspaceState` passes every tab through `withRestoredTabMeta` (`tab-meta.ts`), which re-derives title and icon with `defaultTabMeta(kind, payload)` (a settings deep link's title from its payload, as `OPEN_TAB`'s de-dupe derives it). Tabs their views name keep the saved title, the only one they have until the view mounts: `VIEW_TITLED_TAB_KINDS` (`salon`, `character`, `document`, `terminal`, `document-standalone`), and a `custom-tools` tab whose payload names a tool (`isViewTitledTab`); the Workbench library is refreshed. No list of these existed, so it sits beside `entityTabTitle`, and `tab-meta-labels.test.ts` holds it against the `useTabTitle` / `setTabTitle` callers. Icons are refreshed the same way: no opener passes an icon, so a static tab's saved icon can only differ from the table's when the table has changed. Nothing writes the refreshed layout back as its own step; the next ordinary save does. The title fence (`title-chokepoint.test.ts`) did not object: restoring is the load of the layout, not a write to a live tab. `workspace-persistence.test.ts`'s every-kind round trip now compares ids and kinds, since static titles come back from the table.
- **The live pass (V4test, 2026-12-10):** the saved layout's static tabs came back under their new names and the chats and characters kept theirs; for all nineteen screens the tab title, the page heading and the browser title matched §5.5's table; the navigation feed listed Console, Atlas, Custom Tools and Theme Editor; the house part of a heading was muted.
- **Swept in:** the theme gallery's rail flyout specimen (`components/theme-specimens/specimens/shell.tsx`) read "Brahma Console" as a rail row and now reads "Console". `help/scenario-builder.md` named the page "General Scenarios" three times; it is the Scenarios page now. `help/tabbed-workspace.md`'s list of screen tab names follows the table.
- **Left as they are:** prose that uses a house name as the feature's name (the Brahma Console, the Atlas, Pascal's Workbench, the Atelier, the Wardrobe, the Inventory) in help and in the app; the **Brahma Console** settings card and the **The Atlas** cards on the project and character pages, which are not rail rows; the scenario picker's **General Scenarios** group; help page titles and links titled "Calliope's Atelier" or "Settings (The Foundry)", which are the help pages' own titles.

### Phase 6 (S13.P6), 2026-12-10

Landed as §5.7 describes. `HelpChatProvider` has `openHelpTopic(slug)` and `helpTopicRequest` (`{ slug, nonce }`, the nonce new on every call); `HelpChatDialog` moves to the Guide when the nonce changes and `HelpGuideTab` opens the page, both by adjusting state during render, so the same page asked for twice is shown twice. The request is cleared when the dialog closes or is opened without a page, so a later plain open does not reopen an old topic. One button, `components/help-chat/HelpTopicButton.tsx` (`help` icon, `qt-button-icon qt-button-ghost`, `aria-label` and `title` "Help: <topic>", draws nothing outside the provider), is used by `PageTitle` (beside the `<h1>`, topic the row's label) and by `CollapsibleCard`'s new `helpSlug` (beside the toggle, topic the card title); `SettingsView` passes `card.help`. `RefusedThemes.tsx` calls `openHelpTopic('themes')`. Every new behaviour's test failed on the commit before this phase. No schema, export or backup change.

Departures and notes:

- **The Help dialog keeps both tabs mounted.** It is a `FloatingDialog`, not a `BaseModal`, and has no `dirty` guard: Escape and its × close it, and closing unmounts the composer, as before. What this phase had to protect is the open dialog: the Ask tab used to unmount whenever the Guide was shown, so a help button pressed while a question was half typed would have thrown it away. Both panels now stay mounted while the dialog is open (the hidden one has `hidden`), with `aria-controls` / `aria-labelledby` between tabs and panels. An open dialog's conversation is kept by `openHelpTopic` (it resets to the Ask launcher only when the dialog was closed, as `openHelpChat` does). Tab persistence to `sessionStorage` follows the tab state in an effect.
- **The heading's help button sits beside the `<h1>`,** in a `flex items-center gap-2 min-w-0` wrapper drawn only when the row has `help`, so a screen reader hears the heading as before ("Settings · The Foundry", heading level 1) and then a button "Help: Settings". At 375 pixels the heading text wraps inside the wrapper and the button (`flex-shrink-0`) stays beside it; nothing in the page rows that hold a heading (`flex-wrap`) gives it a fixed width. Not checked live (the coordinator's pass).
- **The card's help button** follows the chevron at the right end of the title bar: when `helpSlug` is given, the toggle and the button share a `flex items-center gap-1 pr-2` row and the toggle takes `flex-1 min-w-0`. Without `helpSlug` the markup is unchanged. No new class: existing layout utilities only.
- **The slug check for cards already existed:** `__tests__/unit/lib/settings/registry.test.ts` holds every `card.help` to a file in `help/`, as `tab-meta-labels.test.ts` does the table's. Twenty-one of the table's and the cards' slugs (for example `taboo`, `the-log`, `wardrobe`) are in no Guide category; the reader's back button, which read the category name, was blank for them (and for doc-to-doc links to such pages) and now reads "Guide". A slug with no page at run time opens the reader's existing "Document not found" with that back button.
- **Swept in:** `help/appearance-settings.md` says what **Read the Themes help page** opens.
- **Not done:** no shortcut opens a page's help (none is in the registry; adding one would be a decision). Wardrobe, Inventory, Atlas and Console have no heading in a tab and so no button; Generate Image and About have no `help` slug.
- **The live pass (V4test, 2026-12-10):** a heading's button opened its page in the Guide; a question typed in Ask survived a help click; the same button reopened its page after Back; a Settings card's button opened its page and left the card as it was; at 375 pixels the longest heading and its button fitted. Closing the Help window still discards an unsent question (#616).

### Phase 7 (S13.P7), 2026-12-10

Landed as §5.8 describes, with the owner's terms as written: "a character you play" (badge and Bulk Replace label **Played by you**, **Play As** unchanged), "document store", "vault" for a character's own store only, "the Scriptorium" for the store screen only, "recovery key". Help: 69 pages. In the app: `CharacterHeader.tsx`, `AbilitiesSection.tsx`, `ChatDefaultsSection.tsx`, `ReverseUserDialog.tsx`, `TemplateTools.tsx`, `BulkCharacterReplaceModal.tsx`, `InsertAnnouncementDialog.tsx`, `ScriptoriumView.tsx`, `ChatCard.tsx` and `app/setup/page.tsx` as the table lists them. Identifiers (`controlledBy`, `?filter=user-controlled`, `{{persona}}`, `mount_point`, `/api/v1/mount-points`, `ENCRYPTION_MASTER_PEPPER`, `help/scriptorium.md`'s file name, `url:` and category) are unchanged. The file-identity spec's two leftovers are fixed: `StrayFilesNotice.tsx`'s comment names Quilltap Uploads, and §5.2 names `LibraryBrowser.tsx`. No schema, export or backup change.

Departures and notes:

- **No Aurora filter exists.** The table names "the Aurora filter label"; the Characters page has no control-by filter, and `/personas` redirects to `/aurora?filter=user-controlled`, which nothing reads. Nothing was built. The Characters card's person-icon tooltip "Switch to user control" became "Play this character yourself".
- **Links to `help/scriptorium.md` were sorted by meaning, not all retitled.** Of 41 links, 31 meant the store screen ("the vault is a folder in the Scriptorium", "where the `Atlas/` folders live"); retitling them "Conversation Records and Search" would have sent readers to the wrong page, so they now point to `mount-points.md` with their text unchanged (it names that screen correctly now). The other 10, about conversation records, search and Document Mode, keep their target and take the new title (the two in `keyboard-shortcuts.md` by `npm run generate:shortcuts-help`). `search.md` gained a Related Pages line for `mount-points.md`, which its retitled line no longer covered.
- **"Persona" counted by meaning** (word-boundary hits, help): 13 in the played-character sense changed; 1 Settings lens (`settings.md`, `?persona=`) and 2 `{{persona}}` placeholders kept; `characters.md`'s "a character is a persona you can chat with" (a fictional person, not a played one) became "a fictional person" so the page's gloss does not contradict it. The gloss "a character you play (some apps call this a persona)" also went on the first mention in pages that already said "a character you play" (10 pages).
- **"Operator" kept everywhere it appears in help and the app:** each hit is the person running the instance (wardrobe history's "the operator, as <name>", the wardrobe-images refusal, the shortcuts dialog, the Core whisper and disguise-shelf notes) or an arithmetic operator. None names the played character.
- **"Shelf" kept where it is not a store's name:** the item families' four shelves (Wardrobe, Inventory, Atlas, Disguises) are scopes chosen in their dropdowns; the scenario browser's "shelf" is one owner's scenarios folder; memory shelves, the home page's shelves, model and plugin shelves, and the Search & Replace card **The Shelves** are other things. Changed: the store-as-shelf uses in help (`mount-points.md`, `general-scenarios.md`, `groups.md`, `scriptorium.md`), the Files notice ("belonging to no store at all") and the Open Document picker's two lines.
- **Recovery key in the CLI help.** `help/cli-instances.md` uses "recovery key" and says once that the command-line tool calls it the pepper, since `restore-key`'s prompt and messages (under `packages/`) still do.
- **Swept in beyond the table:** `DocumentStoresGrid.tsx`'s empty state (same words as the old subtitle), `useTurnManagement.ts`'s nudge error, `useNewChat.ts`'s and `lib/chat/opening/cast.ts`'s autonomous-room errors, `NewChatForm.tsx`'s no-seat warning, `StandaloneGenerateImageDialog.tsx`'s placeholder, `delete-data-card.tsx`, `ImageModal.tsx`'s album fallback name, the Host notice label in `system-message-labels.ts`, the Almanack's character count (`lib/tools/almanack/render.ts`), the tool picker's **Search** description, and the setup screen's error lines.
- **Left:** text that only a model reads (tool descriptions, prompts, memory-extraction labels) keeps its words; API error strings ("Mount point not found", "Partner must be a user-controlled character", "Only user-controlled participants can be skipped") are the API's contract; the theme token labels "Badge user character …" name the `user-character` hook; `ReattributeMessageDialog.tsx`'s "Persona" badge sits on a branch no participant type reaches; the About page's "Pepper Vault" and the loading-screen labels of old migrations are history and house names.
- **The live pass (V4test, 2026-12-10)** spot-checked the Scriptorium's subtitle, the chat cards' "Search index:" tooltips (all 118, none left saying "Scriptorium:") and the **Played by you** badge. The coordinator also corrected `search_scriptorium` to `search` in `help/project-characters.md` and `help/project-files.md`. Filed from this phase: #617, #618.

### Phase 8 (S13.P8), 2026-12-10

Landed as §5.9's New Chat paragraph describes, with the owner's decision as written. `NewChatForm.tsx` always shows the **Connection Profile** (picker collapsed; with the picker showing, each seat's profile is in the picker, as before), **Play As** and the project picker, after the cast picker; **More options** (`qt-button qt-button-ghost qt-button-sm`, a `chevron-right` / `chevron-down` icon, `aria-expanded`, `aria-controls="new-chat-more-options"`) holds the autonomous toggle, System Prompt, Subprompts, Roleplay Template, Image Generation Profile, The Concierge, Starting Scenario, Starting Outfit and Arrives as, **Auto-generate character avatars**, and the date-and-time card, now headed **Date and time** (the Autonomous Room card in its place for a room). The open state is `usePersistentState('quilltap:new-chat:more-options-open', false, booleanCodec)`; the fold is open when that is true or the autonomous box is ticked, and the forced case writes nothing. The new tests in `components/new-chat/__tests__/NewChatForm.test.tsx` failed on the commit before this phase, except "says nothing under the closed fold", which asserts an absence. No schema, export or backup change.

Choices made inside the row:

- **The fold stays mounted.** The region is a wrapper with the `hidden` attribute and no display class (the grid is inside it, so `grid` cannot override `hidden`); closed, its controls are out of the tab order and the accessibility tree, and the Lexical scenario editor, the outfit and disguise selectors and every value keep their state. Values are submitted as they were.
- **Preselected values: a "Set inside" line.** While the fold is closed, a muted line under **More options** names each folded field that holds something: a System Prompt other than the character's default, any Subprompts, a Roleplay Template, an Image Generation Profile, a Concierge state other than the default, a Starting Scenario (a preset or typed notes), changed Starting Outfit or Arrives as rows, avatar generation on, a date-and-time mode other than Disabled. "Holds something" rather than "differs from the default": the default the form is given already includes the project's and the character's choices (`casting-defaults`), so comparing against it would hide exactly the preselected values the line is for. A user with a global default template or image profile sees it named; that is what the chat will get.
- **The disclosure is disabled while it is forced open,** so a press cannot appear to do nothing.
- **Validation.** No folded field blocks a closed-fold submit: the only folded control with a check of its own is the Autonomous Room card's schedule ("Invalid cron …"), and that card exists only while the autonomous box is ticked, which forces the fold open; the create guard's autonomous messages (two LLM characters, no character you play) likewise fire only then. The other create errors (no character, a missing connection profile) are about always-shown fields. The test checks the card shows on arrival with the box ticked.
- **The no-seat warning** now says the autonomous box is "under More options below" (it said "above").
- **The dialog's typed-work guard is unchanged.** `NewChatModal.tsx` passes `closeOnClickOutside={false}` and no `dirty`; it holds no input of its own, so the draft rule in `check-modal-shell.mjs` does not see it, and its fields are in `NewChatForm.tsx`. Escape and the dialog's own close discard typed scenario notes as they did before this phase; the fold neither adds nor removes a path that loses them. Giving the dialog `dirty` is not in §5.9.
- **Swept in:** `help/templates-in-chats.md`, `help/character-system-prompts.md`, `help/character-subprompts.md`, `help/autonomous-rooms.md` and `help/chat-settings-ai-services.md` give directions to a folded control and now say **More options**. The dialog's width is unchanged.
- **The live pass (V4test, 2026-12-10):** the four fields, the closed fold with its "Set inside" line, the fold's order, the stored state after opening and closing, and the forced-open fold for `/workspace?open=new-chat&autonomous=1` (button disabled, nothing written, closed again when the box was unticked). The dialog's missing typed-work guard is #619.

### Phase 9 (S13.P9), 2026-12-10

Landed as §5.9's activity-chips paragraph describes, with the owner's decision as written: failures count `FAILED` only, the plain names are **Memory**, **Indexing**, **Summaries**, **Content checks** and **Images** (`ACTIVITY_CHIPS[].name`), and each chip is a `<button>` that opens the Tasks Queue filtered to its kind. Visible text is the short label and the running count; the accessible name is `chipSummary(name, running, failed)` ("Memory: 2 running, 1 failed", "Memory: nothing running"), and the same line heads a `Tooltip` (placement bottom) with the chip's description under it. A click calls `useWorkspaceNavigate()(tasksQueueHref(kind))`. A chip with failures adds `qt-queue-badge-failed` (a 1px inset ring in `--color-destructive`, so the chip keeps its size) and an `alert-triangle` icon sized `1em` (`qt-queue-badge-failed-icon`). Server: `getFailedCountsByKind` beside `getActiveCountsByKind`, both through one private `countByKind` (one `COUNT(*)` per kind with `type IN (…)` and the status filter, on `idx_background_jobs_status`), returned by `getActivitySnapshot` as `failed` and by `GET /api/v1/system/jobs` as `failedByKind`. `kind` joins `SettingsTabPayload`, `parseWorkspaceIntent` / `workspaceAddressFor`, `parseHrefToIntent` / `hrefForTabIntent`, `TabView` and `SettingsView` (as `focusKind`, handed to the focused card the way `focusProvider` is). The Tasks Queue card's **Kind of work** select (All, then the five names) filters the listed jobs by `JOB_TYPE_ACTIVITY`. Run against the sources of the commit before this phase, the new and extended tests failed (22 cases), except the one that pins `getActiveCountsByKind`, which holds the existing count through the shared helper. No schema, migration, export or backup change.

Choices made inside the row:

- **"Failed" is `FAILED` with attempts left**, the same filter the Tasks Queue listing applies (`attempts < maxAttempts`), so a chip's count is the number of rows its filtered list shows (up to the listing's window). A `DEAD` or `HELD` job is in neither the running nor the failed count; `background-jobs-reads-real-sqlite.test.ts` holds both. Inline work in the activity registry has no failure count.
- **Cost.** Both counts are five `COUNT(*)`s each on a poll the realtime bus normally drives (the 1.5 s / 8 s fallback only while the socket is down). `background_jobs` has an index on `status` (DDL.md), so each count reads only the rows of its statuses: `FAILED` rows are few, and the `$expr` attempts check runs on those alone. On a queue of a few thousand rows, mostly `COMPLETED`, the extra five counts touch only the failed rows. No new index.
- **The Settings tab's title does not change:** a chip opens "Settings · Data & Maintenance", as `?section=tasks-queue` did; `settingsTabTitle` does not read `kind`.
- **`useOpenTasksQueueAction(jobType)`** takes the job type the toast queued and reads its kind from `JOB_TYPE_ACTIVITY`, so the five toasts name what they queued rather than a kind: story background (`STORY_BACKGROUND_GENERATION`, Images), avatar regeneration (`CHARACTER_AVATAR_GENERATION`, Images), the Chats list's rendering, the character Conversations tab's rendering and its archive refresh (`CONVERSATION_RENDER`, Summaries). A type no chip counts would open the queue unfiltered.
- **`tasksQueueHref(kind?: string)`.** `lib/settings/hrefs.ts` is domain code and may not import `lib/background-jobs/` (the layer map refuses even a type import), so the argument is a string; the card reads anything that is not a kind as All (`kindFilterFrom`).
- **The filter follows the link.** The card adopts a new `focusKind` during render (a chip or toast for another kind, or a link without one, which resets to All); the select changes it after. Following the same link again while the tab is open changes nothing, as with `provider` and `section` (the payload is equal, so the view sees no new address). The filter narrows the list only; the totals and the line of counts are for the whole queue. When nothing of the chosen kind is listed, the card says so and how many tasks All holds.
- **Job types with no kind** (`LLM_LOG_CLEANUP`, `AUTONOMOUS_ROOM_TURN`, `AUTONOMOUS_ROOM_SCHEDULE_TICK`) show only under All.
- **The red-button gate.** `qt-queue-badge-failed` is a failure state, not a delete, and is not `qt-button-destructive`; `destructive-confirmation-chokepoint.test.ts` passes unchanged and the chips test asserts the class is absent.
- **Focus.** The group clips its corners (`overflow: hidden`), so a chip's focus ring is an inset outline (`.qt-queue-badge-group button:focus-visible`, `--color-ring`, offset −2px); the chips also take `cursor: pointer`. The group lost its `title` (a native tooltip would double the chips' own) and is `role="group"` named "Background activity".
- **Width at 375 pixels.** The chips sit on their own row there (S12.P5; the width toggle does not render that narrow), which has 343 pixels (375 less `px-4`). A chip is 12 pixels of padding, its label, a 4 pixel gap and its count; a failure adds a 4 pixel gap and an 11 pixel icon. At the 11 pixel, weight-600 label size the five labels come to roughly 107 pixels and a digit to roughly 7, so the row is about 226 pixels today with one-digit counts and about 301 with all five failing; with two-digit running counts on all five and all failing, about 336. Three-digit counts on all five chips with all five failing (about 371) would overflow by a few pixels. These are estimates from the CSS and typical glyph widths, not measured.
- **API reference.** The registry has no response-shape field, so `failedByKind` is in the operation's summary (`lib/api/contract/resources/system.ts`, regenerated) and in the hand-written `GET /api/v1/system/jobs` note in `docs/developer/API.md`, which already described `activeByKind` and `startedByKind`.
- **Found by the live pass, fixed in the row (coordinator).** (1) The job operator routes (`DELETE /api/v1/system/jobs/[id]`, `?action=pause`, `?action=resume`) published no `jobs` hint, so a chip kept the failure mark of a job just deleted until some other job moved (3 to 18 seconds on V4test, longer on a quiet queue). They now call `publishRealtime('jobs')` after a successful change and not after a refused one (`job-actions-publish.test.ts`); on V4test the mark clears about 0.3 seconds after a delete or a pause and returns as fast after a resume. (2) `app/settings/page.tsx`, the old `/settings` address's redirect, listed its params by name and dropped `kind`, so a chip's link followed as a full page load opened All; it carries `kind` now (`settings-page-redirect.test.ts`). The workspace address itself already kept it. (3) The tooltip's last line reads "Opens the Tasks Queue, showing only this kind of work." (it filters; it does not sort), and the Content checks description starts with a capital.
- **Measured on V4test:** with one chip failing the group is 236 pixels wide at 375 (59 for the failing chip, 41 to 48 for the others) and the page does not scroll sideways. The Content checks chip's own colour is a red tone (`qt-queue-badge-danger`, as before this row), so at a glance the failure ring is told from it by the warning icon; left as it is.
- **Swept in:** `__tests__/unit/lib/workspace/route-to-intent.test.ts`, `href-for-tab-intent.test.ts` and `__tests__/unit/app/settings/SettingsView.test.tsx` carry `kind` beside `provider`; `help/system-tasks-queue.md`'s "Open the Tasks Queue" section names the chips and the toasts' button as ways in. Help pages that name a chip by its label (**Mem**, **Emb**, **Sum**) stay correct and are unchanged.

### Phase 10 (S13.P10), 2026-12-10

Landed as §5.9's first-run paragraph describes, with the owner's decision as written. The generated-key branch of `app/setup/page.tsx` renders `components/setup-wizard/RecoveryKeyScreen.tsx`: **Step 1 of 3** over the heading **Save your recovery key**; the "shown once" warning with one plain line ("It is the key you will need to recover your data.", from `help/startup-wizard.md`'s "it is what you need to recover your data"); the key in its selectable block; **Copy** and **Download as file**; a **Details** disclosure (`aria-expanded`, `aria-controls="setup-recovery-key-details"`, closed at first) holding the screen's old `ENCRYPTION_MASTER_PEPPER` sentence unchanged; the restart notice when the databases did not reopen; an **I've saved it** checkbox; and **Continue to Quilltap** (**Continue Anyway** in the restart case), disabled until the box is ticked. `/setup/profile` shows **Step 2 of 3**; `/setup/providers` and `/setup/quick` show **Step 3 of 3** above their own content. The step line is one component, `components/setup-wizard/FirstRunStep.tsx` (`FIRST_RUN_STEP_COUNT = 3`). The new tests failed on the commit before this phase. No schema, migration, export or backup change.

Choices made inside the row:

- **The file.** `recoveryKeyFileText(key, createdAt)` (`components/setup-wizard/recovery-key-file.ts`) writes a line naming the file and its creation date (local `YYYY-MM-DD`, the same in every locale), a line saying it recovers this Quilltap's data if the passphrase or `quilltap.dbkey` is lost and pointing to Database Protection in the help, a blank line and the key. No path, no instance name and no user name: the screen shows none of them. The blob goes through `triggerDownload` (`lib/download-utils.ts`, the door for blob downloads): in a browser an object URL, revoked straight after the click; in the Electron shell the shell's save dialog.
- **Copy** keeps `useCopyToClipboard` (the Clipboard API, then the hidden-textarea `execCommand` fallback). When both refuse, which the old screen passed over in silence, a status line says to select the key by hand or download it; the block keeps `select-all`, and **Download as file** needs no clipboard.
- **Where the step line shows.** Only the `/setup/*` route pages pass a step: `ProviderWizard` and `QuickSetup` take an optional `firstRunStep`, and `WizardLayout` draws it above the wizard's own step row. The Settings wizard (`/settings/wizard`, `SettingsWizardView`) renders the same `ProviderWizard` with no step, so it shows none. Nothing in the app links to `/setup/providers` or `/setup/quick` from outside the first-run chain (the key screen's continuation, the profile page, the Express Route's "full tour" link). One path does reach `/setup/profile` after first run: the start-up gate (`pepper-vault-gate.tsx`) sends an unlocked instance with no character you play there, so that case also reads **Step 2 of 3**; it is the same screen doing the same job, and was left so.
- **The welcome screen** (the passphrase form before the key exists) has no step line; §5.9 puts **Step 1 of 3** on the generated-key screen only.
- **Buttons.** **Copy** moved out of the key block's corner to sit beside **Download as file** (`flex flex-wrap`, each `flex-1`, `qt-button-secondary`), so both read as the screen's two ways to keep the key. No new class.
- **Width at 375 pixels** (estimated from the classes, not measured): the card's content box is 295 pixels wide (375 less the page's `p-4` and the card's `p-6`); the two buttons fit side by side and wrap if they do not; the 44-character key breaks across about three lines (`break-all`). The tallest case, with the restart notice, comes to roughly 650 pixels; the setup layout's `main` scrolls (`overflow-auto`) when a card is taller than the screen.

### Phase 11 (S13.P11), 2026-12-12

Landed as §6 item 11 describes, with the owner's decisions from the stage 13a checkpoint (a dialog covers the pane it was opened from, under that pane's tab strip; window-wide and unchanged: the start-up gates, first run, `FloatingDialog`, the image viewers on the allowlist; a window-level provider's dialog opens in the pane that asked, else the focused pane) and §8's 17 to 19, decided at the review of this phase. Each pane has a dialog host, `PaneDialogHost` (`components/workspace/pane-dialog-layer.tsx`), drawn by `WorkspaceHost` in the pane's content cell (grid row 2, the pane's column, `display: none` when the narrow shell does not draw the pane) and registered in the workspace's portal registry under `dialog-host:<pane>`. `BaseModal` (and so `WizardModal`) and `SlideOverPanel` portal through one door, `useDialogPlacement`; `showConfirmation`, `showAlert` and `showPrompt` ask `imperativeDialogContainer` (`components/ui/dialog-routing.ts`) and render inside `DialogTargetContext`. With no host (setup, unlock, a page outside the workspace) the door answers `document.body`. The new tests were not run against the commit before this phase (no second checkout); instead each guard was removed in turn and the cases that hold it failed: sending every dialog to the body (9 cases), the per-pane Escape and press check (4), the fallback when a pane closes (2), the late origin (1), the cancelled confirmation (2), the toolbar (1). No schema, migration, export or backup change.

- **The toolbar (bugs 40 and 99).** The host is a grid item of `.qt-workspace` in the same cell as the pane's views, `position: relative; z-index: 60` inside the workspace's stacking context. Pane views make no stacking context of their own, and nothing drawn in place in a view goes above `z-50`, so every sticky header or in-place popover in a view paints under it. The page toolbar sits outside `.qt-workspace` above it in the flow and the tab strip in grid row 1, so the host never overlaps either: nothing paints over a dialog's controls, and nothing in a dialog reaches the toolbar. The host clips with `overflow: clip` (not `hidden`, so it is no scroll container and focusing a slide-over as it slides in cannot scroll it), is a size container (`container-type: size`) and lets presses through (`pointer-events: none`) except on `.qt-dialog-overlay` and an open slide-over; inside it the overlays are `position: absolute` (`_surfaces.css`).
- **Which pane.** `TabView` takes the pane from `WorkspaceHost` and gives its subtree a `DialogPaneProvider` (pane, shown = the tab's `visible`). The Salon's portalled Document and Terminal panes take their own tab's (`DialogPaneScopeForTab` in `SalonModePanes`), so a dialog opened in a document tab covers that tab's pane, and shows while that tab does rather than while the Salon does. `NewChatProvider`'s `open` (from `useNewChatModalOptional`) carries the caller's tab id and reads a fresh origin on every call; opened outside a tab (the link interceptor, the address, the rail) it is bound to a pane. A dialog with no scope (the rail, the search bar, the Shortcuts dialog and the item families' control dialogs that `app-layout.tsx` mounts outside the workspace store) is bound to a pane, not a tab: the pane of `document.activeElement` (`data-qt-workspace-pane`, written on each pane's views, chrome and host), else the focused pane, read at the render that opens it — or, when it opened before the hosts registered, at the first render that has them — and kept while open. It shows while that pane is drawn, so switching the pane's tab never hides it and opening it again always shows it. When a dialog's pane is gone (the split closed), it falls back to the focused pane for both where it is drawn and whether it is. The app layout's dialogs reach the layer through `DialogLayerProvider`, which `WorkspaceDialogLayer` (inside `WorkspaceProviders`) publishes to; the layer changes only when a pane's tabs, its front tab, the focused pane, the narrow layout or a host does, not as the divider moves.
- **The stack, Escape and presses.** The stack is still the DOM order of open `data-qt-modal` elements, now per container: `aModalIsAbove` and `anotherDialogOwns` count only dialogs in the same pane or on the window (`sharesDialogLayer`), so a dialog opened later in the other pane is not "above". `eventReachesDialog` (checked before the stack): Escape belongs to a pane dialog only while focus is inside its pane (§8 item 19); a press counts as "outside" only inside the dialog's own host. Opening a dialog moves focus into it, so Escape works at once. `#351`'s `moveToTop` appends within the overlay's own container. The focus trap and `useDialogFocus` are unchanged. A press inside a host's dialog focuses its pane (a native capture listener, since a portalled dialog's React parent is not the pane).
- **The page toolbar while a pane is covered** (§8 item 18). Each host watches what is drawn in it (a `MutationObserver` for a `data-qt-modal` element or an open slide-over, so a confirmation in its own React root counts too) and reports it to `WorkspaceDialogLayer` (`usePaneDialogsOpen`). `WorkspaceToolbarBridge` wraps the tab in front's left and right toolbar content in `qt-page-toolbar-slot` (`display: contents`), `inert` and dimmed while that tab's pane has a dialog drawn. The search bar, the Menu button and the badges are the toolbar's own and stay live.
- **Confirmations in a pane that closes.** `mountDialog` watches its host; if the host leaves the document while the dialog is up (the split closed), the dialog closes with its Cancel answer (`false`, or `undefined` for `showAlert` / `showPrompt`). The `dirty` guard's discard question therefore always resolves, and the guard can ask again.
- **The window** (§8 item 17). `FloatingDialog` wraps its children in `WindowDialogScope`, so a dialog opened from the Console or a chat's mail window opens on the body above it, as before. The three image viewers and the diagram lightbox (`DiagramLightbox`, mounted on the body by its own root) carry `data-qt-window-layer` (`windowLayerProps`); a dialog opened while one is up (the save dialog over `ItemImageViewer`, a confirmation from `ImageModal`) opens on the body, and a dialog on the body marks itself the same way. An imperative confirmation asked from a dialog on the window (the Console) opens on the window.
- **Sizes.** `max-h-[90vh]` on the shell is `qt-dialog-max-height` (`max-height: 90cqh`); `.qt-dialog-wide` reads `100cqw`; `SlideOverPanel`'s default width is `min(480px, 85cqw)`; `WizardModal`'s `w-[90vw]` is `w-[90cqw]`. Twenty-one files that sized a dialog or something drawn in one in `vh` / `vw` now use `cqh` / `cqw` (`PhotosView`, `ImportKeysDialog`, `capabilities-report-dialog`, `TaskDetails`, `DestinationPicker`, `DocumentPickerModal`, `LibraryFilePickerModal`, `PhotoGalleryModal`, `search-dialog`, `ScenarioBrowserDialog`, `InventoryInstantiateDialog`, `CarryingNowPane`, the system-prompt `PreviewModal`, `CharacterOptimizerModal`, `DescriptionSourceStep`, `import-wizard`, `DestinationPickerDialog`, `FolderBrowserShell`, `FilePreviewImage`, `FilePreviewDocx`, `AvatarGenerationPane`). With no size container above them (on the body, or in a tab's page) container units fall back to the small viewport, so they size as before there. The window-wide viewers keep `vh` / `vw`. No bundled theme overrides these classes.
- **The gate.** `check-modal-shell.mjs`'s third rule: a `createPortal(…, document.body)` call in `app/` or `components/` fails outside `BODY_PORTAL_ALLOWLIST` (eight files: `Tooltip`, `FloatingDialog`, `BrahmaConsoleLauncher`, the three image viewers, the rail's `nav-flyout`, the theme inspector), and a stale entry fails. Each call is read with the TypeScript parser and its own second argument checked (`document.body`, `document.body!`, parenthesised or cast), so a later unrelated `document.body)` is not counted. Not caught, and named in the script's header: a container held in a variable first, and a dialog mounted in its own React root on a node appended to the body (`createRoot` + `appendChild`, as `lib/alert.tsx` and the diagram lightbox do). `__tests__/unit/scripts/check-modal-shell-portals.test.ts` runs it in a Node child.

Departures and notes:

- **The slide-overs the issue lists are floating windows now.** Compose Mail, the impersonation voice, Insert Announcement, Inform and Help are `FloatingDialog`s (non-modal, no backdrop, movable), window-wide by §8 item 17. The one `SlideOverPanel` left is the LLM Inspector (`LLMInspectorPanel`); it is the slide-over the live pass checks.
- **`aria-modal="true"` stays on a pane dialog**, a known trade-off: the other pane stays usable, which a screen reader told the dialog is modal may not offer. The focus trap is unchanged.
- **The app layout's dialogs did not move** into `WorkspaceProviders`: they reach the layer through `DialogLayerProvider` instead. Moving them would have put `HelpChatDialog` under the workspace store and changed where its help links navigate (below).
- **A dialog whose tab is dragged to the other pane, or whose pane closes,** moves, but its portal changes container, so React mounts the dialog's contents again: state held by a component inside the `BaseModal` is lost (state held by the component that renders the `BaseModal`, as most drafts are, is kept). The same happens once to a dialog already open in the commit that first mounts `WorkspaceHost`. A dialog that stands down with its hidden tab loses the same state; the help says so.
- **A confirmation (`showConfirmation` and the other imperative helpers) does not stand down** with its tab: it has no React parent in the tab. It stays over its pane until answered or until the pane closes.
- **Global search** (the search bar in the page toolbar) has no tab, so its dialog covers the focused pane; the Shortcuts dialog and the item families' control dialogs likewise take the pane holding focus, else the focused pane (only New Chat carries a tab).
- **Found, not fixed:** `HelpChatDialog` is mounted outside `WorkspaceProviders`, so its `useWorkspaceNavigate` gets no workspace and a help link `router.push`es (the route then redirects back into the workspace) instead of opening a tab in place, as its comment intends. The theme hook catalogue still describes `qt-slide-over-panel` as sliding in "from the edge of the window"; its text feeds the CLI's generated theme engine, a `packages/` change, so it was left.
- **The review round.** A second review found that a dialog with no tab was tied to the focused element's tab (switching that tab hid it and opening it again did nothing), that a dialog whose pane closed was drawn nowhere, that a dialog opened before the hosts registered was never drawn, and that a confirmation whose pane closed never answered; all four are fixed as above, each with a test.
- Help: `help/dialogs-and-messages.md` (where a dialog opens, per-pane Escape and presses, the dimmed toolbar, a closing pane, troubleshooting) and `help/tabbed-workspace.md` (dialogs in a split workspace, the Wardrobe dialog covers the chat's pane). Rules: `frontend.md`.

### Phase 12 (S13.P12), 2026-12-12

Landed as §6 item 12 describes, for #651, #650 and #649. The new tests failed on the commit before this phase (the toast, counter and root-query suites), except the one that holds a `needs-vault-storage` instance as ready, which passes either way. No schema, migration, export or backup change.

- **#651, keyed toasts.** The door is `lib/toast.tsx`: `ToastOptions.id` names the action a toast reports on, and `toastIdFor(action, ...subject)` builds one (`action:<name>:<subject…>`, a missing part written `-`). A toast shown under an id already showing replaces it whatever its type or text (an unkeyed toast of the same type and text goes with it) and takes the newest place; `dismissToast(id)` clears it, and is a no-op when nothing shows under that id, so an action calls it on every success without asking. A plain toast that repeats a keyed one's type and text still merges into it, as before. `AvatarGenerationPane`'s one handler keys both of its actions: **Preview** out of a chat (`wardrobe-preview-avatar`, character id) and **Generate avatar** in a chat (`chat-avatar-regenerate`, character and chat ids); each dismisses its error on the next success and replaces it on a second failure. The download failure in the same pane is a different action and is not keyed. Tests: `avatar-generation-pane.error-toast.test.tsx` (the real toast door: error then success clears it and leaves another action's error; a second failure leaves one toast; the in-chat path), and two cases in `toast-options.test.tsx`.
- **#650, the counters.** In `PhysicalDescriptionCard`'s `VariantField` the `n/max` counter follows `MarkdownField` (`flex justify-end mt-1`). The group note uses `PromptFieldLabel`'s new `note` mode, which draws the label line as a `<p>` with the same classes and ignores `htmlFor`; its other callers are unchanged. Test: `physical-description-card-counters.test.tsx`. `help/character-editing.md` now says the counter is just below each box.
- **#649, root queries.** `lib/hooks/use-instance-ready.ts` holds `isInstanceReadyState` (the rule), `useUnlockStateQuery` (the one query of `GET /api/v1/system/unlock`, `queryKeys.system.unlock`) and `useInstanceReady()`, which polls that read every 2 s (`INSTANCE_READY_POLL_MS`) until the state is ready, then stops. The session provider fetches `/api/v1/session` (first read, 5-minute interval, fast retry, focus) only once it is ready, and keeps `status: 'loading'` until then; `AvatarDisplayProvider` reads `/api/v1/settings/chat` with `enabled: useInstanceReady()`. The tag style and quick-hide providers already waited for an authenticated session, so they now wait too. The theme list, the plugin and migration-warning reads and the start-up status poll are context-free routes and answer in every state, so they are not gated; the theme preference already waited for the session. `AutoLockProvider` and `AutoLockSettingsCard` read through `useUnlockStateQuery` instead of their own copies; `PepperVaultGate` (mounted outside the query provider) and the `/unlock` page use `isInstanceReadyState`. Test: `root-queries-wait-for-unlock.test.tsx` renders the real root `Providers`.

Departures and notes:

- **Ready is `resolved` or `needs-vault-storage`,** not `resolved` alone as the issue and §6 say. `needs-vault-storage` is a key from the environment with no key file yet: the database is open and every route answers. Gating on `resolved` alone would have left such an instance on the loading screen for good. The `/unlock` page and the start-up gate already treated both as operational.
- **The readiness read polls** rather than waiting for an invalidation, because the setup and unlock pages finish with a full page load and the server's state can also change under a page (start-up still running when the page loaded). A poll of the context-free unlock route answers 200 in every state, so it adds nothing to the console.
- **Every boot now makes one more round trip before the session read** (the unlock state first). The loading screen covers it.
- **Help.** `help/dialogs-and-messages.md` (an action's error is replaced by its next error and closes when it next works) and `help/wardrobe.md` (a failed portrait's error stays until closed or the next try works). Rules: `frontend.md` (the keyed toast and the root-query gate).
- **Other error toasts retried in place** that could take a key later, not swept here: the instance-settings saves through `useChatSettingsMutation` and the settings cards that toast their own save failure (Calliope, Brahma Console, web search, Taboo, bounded numbers); the Salon's background regeneration (`useChatControls`), the Concierge retry (`useConciergeRetry`), alternative-response generation (`useRegeneration`), the Generate Image page, the wardrobe's import-from-instructions stitching, connection-profile auto-configure, and the AI import's `.qtap` write. `useTurnManagement`'s Retry action already dismisses its own toast when pressed, but a resend from the message row does not.

Live (2026-12-12, by the coordinator): on a fresh throwaway instance, `/setup` made no request to `/api/v1/session` or `/api/v1/settings/chat` until setup finished, and so logged no 503; after a restart with a passphrase, `/unlock` made no 423 `/api/v1/` request. Two 423s remain on a locked boot, both from `GET /api/health`, which the instance-lock and version gates call once per page load and which answers 423 by design while locked; left as it is. On V4test the Physical Description card shows each counter under its own editor and none under the group note.
