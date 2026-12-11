# Refactor 4.17 — Workspace navigation: titles, address bar, search, narrow screens, shortcuts

**Status:** Complete (Phases 1 and 3 landed 2026-12-07, Phases 2, 4, 5 and 6 on 2026-12-10; the manual matrix of §5.4 and the live checks of §7 that need a real phone or real keyboards are the owner's). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). Gives a workspace tab and the browser one title door, makes the address bar follow the active tab without routing, ranks search by type with keyboard use, adds a narrow layout for the Salon, Home and the chat list, and puts every shortcut behind one chord door with a registry. Fixes #470, #471, #472, #473, #517, #518 and #519.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

**Tabs and the browser do not say what is in front.** Every chat tab reads "Conversation" and every character tab "Character" (#470). The browser's title shows whichever chat last ran an effect, not the tab in front (#471). The address bar always reads `/workspace`, so a copied link or a reload cannot name a tab. Search shows twenty memories for a common word while the chat whose title matches is three pages down (#472), and the arrow keys and Enter that `help/search.md` promises do nothing (#517). At 375 pixels wide the composer's text box is 51 pixels wide and a message body 68 (#473). Two documented chords are browser tab shortcuts (#518), and on a Mac the Option chords and the tab strip's Delete key do nothing (#519).

The causes, by area:

| Area | Where | What is split or wrong |
|---|---|---|
| Tab title | `lib/workspace/tab-meta.ts` (`DEFAULT_TAB_META`), `workspace-reducer.ts` | A title is fixed at `OPEN_TAB`. The reducer has `OPEN_TAB`, `CLOSE_TAB`, `MOVE_TAB`, `SET_ACTIVE`, `SET_FOCUSED_PANE`, `UNSPLIT`, `SET_SPLIT_RATIO`, `REPLACE_STATE` and no rename. Chat and character openers (`route-to-intent.ts`, `qtap-link-provider.tsx`, `WorkspaceIntent.tsx`) pass no title. Three views rename their tab by calling `openTab` again with `{ title }` and relying on de-dupe (`StandaloneDocumentView.tsx`, `SalonModePanes.tsx` twice). |
| Browser title | `hooks/useDocumentTitle.ts`, its one caller `SalonView.tsx:869` | Set from a Salon view's effect. Every tab stays mounted (`WorkspaceHost.tsx` hides with `display: none`), so a hidden chat owns the title. No other view sets one. |
| "What is in front" | `HelpChatWorkspaceBridge` (`help-chat-provider.tsx`), `WorkspaceToolbarBridge` (`tab-toolbar.tsx`), `salonOwnsKeyboard` (`salon-keyboard.ts`) | Each computes "the focused pane's active tab" by hand. |
| Address | `components/workspace/WorkspaceIntent.tsx`, `app/workspace/page.tsx` | Reads a one-shot `?open=` intent, then strips the URL to `/workspace` with `router.replace`. ADR-0001 chose a bare `/workspace`. |
| Search ranking | `app/api/v1/ui/search/route.ts` (`getMatchPriority`, the final sort and `slice`) | All types merge into one list sorted by priority then `updatedAt`, and one page of 20 is cut from the top. "Contains the phrase" scores 1 whatever the field, so a memory summary ties with a chat title and recency decides. Documents already rank a name hit (0/1) above content (2) in `lib/mount-index/document-text-search.ts`. |
| Search keys | `components/search/search-bar.tsx` (`handleKeyDown`), `search-dialog.tsx` (`handleKeyDown`) | Enter re-runs the search; nothing in `components/search/` handles an arrow key or uses `listbox` or `aria-activedescendant`. |
| Narrow layout | `app/styles/qt-components/_chat.css` | One width media query in the file (`max-width: 1025px`, the document button). The rail, the participant strip and the message avatar column are fixed widths. `.qt-app-layout` is `h-screen` (100vh). |
| Chords | 17 files call `addEventListener('keydown'`; `isMacPlatform` is read in `search-bar.tsx`, `KeyboardPlugin.tsx` and `ChatComposer.tsx` | `useWorkspaceShortcuts.ts` matches `e.key` (`'w'`, `'\\'`, `'1'`–`'9'`) under Alt, where a Mac reports the Option-layer character. `TabStrip.tsx` closes on `e.key === 'Delete'`; a Mac's delete key reports `Backspace`. `SalonView.tsx` binds Ctrl/Cmd+Shift+T (`:1089`) and Ctrl/Cmd+Alt+Left/Right is bound in `useWorkspaceShortcuts.ts`; browsers keep both for their own tabs. There is no list of shortcuts in one place; they are spread over `help/tabbed-workspace.md`, `ariel.md`, `search.md`, `chat-settings-composer.md` and others. |

## 2. Goal

- **One title door.** A tab's static label comes only from `lib/workspace/tab-meta.ts`; an entity tab's title is pushed by its view through `useTabTitle` and follows renames; the browser title is written in one place from the tab in front.
- **One "in front" selector**, `focusedActiveTab(state)`, read by the title writer, the address writer, the toolbar bridge, the help bridge and the Salon's keyboard ownership.
- **One address writer.** The URL is `/workspace?open=…` for the tab in front, written with `history.replaceState`, read back by the same component on reload.
- **Grouped search.** One response shape (`groups`), title and name hits first within each type, a fixed group order, a per-type bound, and combobox keyboard use in the bar and the dialog.
- **A narrow layout** below 640 pixels for the shell, the Salon, Home and the chat list.
- **One chord door.** `lib/keyboard/` parses and matches chords on `e.code` with platform-primary resolution; a registry drives the handlers, a generated help page and a shortcuts dialog; browser-reserved chords are replaced.

## 3. Non-goals

- Label wording on the rail, tabs and headings ("plain first, house name after"): [the dialogs and wording spec](refactor-4-17-dialogs-feedback-wording.md). This spec only makes `tab-meta.ts` the one place those labels live for tabs.
- Dialogs, toasts, confirmations and the BaseModal dirty guard: the same sibling.
- The Files page and the Library browser: [the file-identity spec](refactor-4-17-file-identity-and-library.md).
- The search route's place in the generated API reference: [the API-contract spec](refactor-4-17-api-contract.md). This spec changes the response shape and updates `docs/developer/API.md` by hand if that spec has not landed.
- The shared grep-test file walker: [the gates spec](refactor-4-17-gates-and-tooling.md). The grep-tests here use it once it exists.
- Tab history on Back and Forward, URL-encoded split layouts (ADR-0001's Option C), and server-side layout storage.
- Narrow layouts for any surface not listed in §5.5 (the list of later surfaces is there).
- Cmd/Ctrl+F routed to in-chat search, and a print stylesheet. Both were examined and are left for a later pass.

## 4. Known state

**Verified** (read in the code on 2026-12-07 unless marked):

- Everything in the §1 table. The defaults "Conversation" and "Character" are in `DEFAULT_TAB_META`; persisted tabs carry `title` (`workspace-persistence.ts`, `title: z.string()`), so a reload shows the stored title.
- `TabView` mounts a tab's view on first activation and never unmounts it on a switch. A tab restored from `localStorage` and not yet shown has no mounted view.
- No code calls `router.refresh()`. The startup gate (`components/layout/app-layout.tsx`) does a full `window.location.reload()` after a held start. No code calls `history.pushState` or `history.replaceState`.
- Next.js is 16.5.0. Its patched `history.replaceState` (`next/dist/client/components/app-router.js`) copies the router's tree into the new entry and dispatches a restore, so `usePathname` and `useSearchParams` report the new URL without a server fetch. The segment state key (`create-segment-key.js`) is the segment name without search params, so a change of query on `/workspace` keeps the page subtree mounted. `WorkspaceIntent`'s `router.replace('/workspace')` already relies on this.
- Nine client sites test `pathname === '/workspace'` (or a `/workspace` prefix): `WorkspaceLinkInterceptor`, `useWorkspaceNavigate`, `nav-rail-context`, `collapsed-nav`, `sidebar-footer`, `TerminalEmbed`, `use-open-document-from-search` (twice), and `help-chat-provider`. `footer-wrapper.tsx` keys on `/salon/<id>`.
- `hrefForTabIntent` (`route-to-intent.ts`) maps a tab to a per-surface path for the help chat's page context. It is lossy by design (a standalone document answers `/scriptorium`; the Console `/settings?persona=brahma`).
- `WorkspaceIntent` parses every `TabKind` except: an inventory tab's `projectId`, and a `document` child tab's `chatDocumentId`.
- Persistence drops a standalone document tab with no `filePath`.
- `nav-flyout.tsx` already turns flyouts into bottom sheets at `max-width: 639px` (`SHEET_MAX_WIDTH`); `_layout.css` wraps the page toolbar at `max-width: 639px`; `ChatSidebar.tsx` switches to its overlay mode when its pane is under 640 pixels (`NARROW_PANE_WIDTH`). The composer's "speaking as" portrait, which holds the established-fact toggle, is `hidden sm:flex`, so it disappears below 640 pixels.
- `SlideOverPanel` (used by the LLM inspector) portals to `document.body` and stands down while its tab is hidden. `.qt-workspace` is `isolation: isolate`.
- The message list is a TanStack virtualizer over `messagesContainerRef` (`SalonView.tsx`, `getScrollElement`); rows are measured, not fixed-height. "Jump to latest message" is `qt-chat-scroll-to-bottom` in `VirtualizedMessageList.tsx`.
- `KeyboardPlugin.tsx` handles Enter through Lexical's `KEY_ENTER_COMMAND`: in chat mode a plain Enter submits; composition mode (`documentEditingMode`) needs Ctrl/Cmd+Enter.
- The #472 counts (`memories: 56, messages: 24, documents: 5, chats: 1`, all twenty first-page rows memories) and the #473 widths were measured on a scratch instance at 4.17.0-dev.0.

**Traced, not reproduced** (each gets a failing test or a recorded manual check before its fix; strike the item if HEAD passes):

- #518: Ctrl/Cmd+Shift+T and Cmd+Option+Left/Right never reach the page in Chrome, Firefox and Safari. Manual matrix in Phase 4.
- #519: on a Mac, Option changes `e.key` for W, the digits and backslash, and the delete key reports `Backspace`. A unit test with an Option-layer `key` and the real `code` fails on HEAD; the Mac check is in the Phase 1 manual list.
- On a phone keyboard, Return sends in chat mode. A unit test with `(pointer: coarse)` mocked fails on HEAD (Phase 6).
- On a phone the on-screen keyboard covers the composer because the layout is 100vh. Checked by hand in Phase 5.

## 5. Design

### 5.1 The title door

**Static labels.** `DEFAULT_TAB_META` in `lib/workspace/tab-meta.ts` stays the one source of a tab's static label. Add one function beside it for entity tabs, so the format of "Terminal: …" lives with the labels:

```ts
/** The title of a tab that shows one entity; null name → the kind's default. */
export function entityTabTitle(kind: TabKind, name: string | null | undefined): string
// salon, character, document-standalone, custom-tools (a definition): the name itself
// terminal → `Terminal: <chat title>`, document → the document's display title
```

`SalonModePanes.tsx`'s two hand-built strings move here. The [dialogs and wording spec](refactor-4-17-dialogs-feedback-wording.md) changes labels and formats in this file only.

**Renaming.** New reducer action `{ type: 'SET_TAB_TITLE'; id: string; title: string }` (a no-op when the tab is gone or the title is equal), exposed as `setTabTitle(tabId, title)` on `WorkspaceContextValue`. A view tells its tab what it shows with:

```ts
// components/workspace/useTabTitle.ts
export function useTabTitle(title: string | null | undefined): void
```

It reads `useWorkspaceTabId()`, does nothing outside the workspace or while `title` is empty, and calls `setTabTitle` in an effect when the title differs. Callers: `SalonView` (`entityTabTitle('salon', chat.title)`), `CharacterPage` (the character's name), `StandaloneDocumentView` (replacing the `title` it passes when it re-calls `openTab`; the payload refresh stays), and the Workbench builder for one definition. `SalonModePanes` is not the view of its child tabs, so it calls `setTabTitle(childTabId, entityTabTitle('terminal' | 'document', …))` when the chat title or a document title changes, instead of re-opening with a title. `openTab`'s de-dupe no longer refreshes a title: the `derivedTitle` branch keeps only the settings deep-link case.

**How a tab learns a rename.** Renames reach a view through its TanStack query (the chat row is written only by `usePatchChat` / `patchChat`, which invalidate; the automatic chat title arrives the same way the Salon already learns it; the character page refetches on activation). A mounted view re-renders and `useTabTitle` updates the tab. The stored title is persisted, so a reload shows the last known title at once. A restored tab whose view has never been shown keeps its stored title until it is first shown. Drilled list tabs (Projects, the Scriptorium, a character group, a theme draft) keep their static label in this spec.

**The tab strip** puts the full title on the tab button as `title` (cut-off titles are readable on hover).

**What is in front.** Add to `workspace-reducer.ts`:

```ts
export function focusedActiveTab(state: WorkspaceState): WorkspaceTab | null
```

The focused pane's active tab. `HelpChatWorkspaceBridge`, `WorkspaceToolbarBridge`, `salonOwnsKeyboard`, the title writer and the address writer use it.

**The browser title.** `components/workspace/WorkspaceDocumentTitle.tsx`, rendered once by `WorkspaceHost`, sets `document.title` from `browserTitle(focusedActiveTab(state))` and restores the layout's default on unmount. `browserTitle` lives in `tab-meta.ts`: `"<tab title> — Quilltap"`, and `"Quilltap"` for the Home tab. `hooks/useDocumentTitle.ts` and its test are deleted.

Grep-test (`__tests__/unit/lib/workspace/title-chokepoint.test.ts`): `document.title =` appears only in `WorkspaceDocumentTitle.tsx`; `openTab(` with a `title:` option appears only in the three standalone-document openers (`sidebar-footer.tsx`, `qtap-link-provider.tsx`, `use-open-document-from-search.ts`), which name a file before its view mounts.

### 5.2 The address bar

**URL form: `/workspace?open=<kind>&…`**, the intent vocabulary the old routes already redirect to. Chosen over the per-surface paths (`/salon/<id>`) because writing a path with `replaceState` changes `usePathname`: the nine `pathname === '/workspace'` checks in §4 would turn false, `WorkspaceLinkInterceptor` would stop intercepting, and the next in-app link would route and unmount a streaming Salon. A refresh would also fetch `/salon/<id>`, whose server page throws a redirect, which is a second navigation. A query on `/workspace` keeps the pathname, and a query change keeps the page mounted (§4).

**One module, two directions.** `lib/navigation/workspace-address.ts`:

```ts
/** Canonical address of a tab, or '/workspace' for a tab with nothing reopenable. */
export function workspaceAddressFor(tab: Pick<WorkspaceTab, 'kind' | 'payload'> | null): string
/** The open-tab intent a query names, or null. One-shot extras are returned separately. */
export function parseWorkspaceIntent(params: URLSearchParams): {
  kind: TabKind | 'new-chat'; payload?: unknown; extras: { msg?: string; action?: string; sessionId?: string }
} | null
```

`parseWorkspaceIntent` is `WorkspaceIntent`'s current parsing moved out unchanged, plus: an inventory `projectId`, and `chatDocumentId` for a `document` tab. `workspaceAddressFor` is its inverse and never writes a one-shot extra (`msg`, `action=chat`, `new-chat`). A standalone document with no `filePath` yet, and an empty pane, answer `/workspace`. `hrefForTabIntent` stays as the help chat's page context; it is a different vocabulary (help `url:` frontmatter) and is not used for the address.

**One writer and reader.** `components/workspace/WorkspaceAddress.tsx` replaces `WorkspaceIntent.tsx` in `app/workspace/page.tsx`. After hydration:

1. If the current query is neither the address this component last wrote nor one it already applied, it is an intent: apply it as today (`openTab`, `requestMessageReveal`, the New Chat modal, the terminal and its parent Salon). A `document` intent whose tab is not in the layout opens the parent Salon only, which reopens its documents itself. Then schedule one canonicalising pass (a state tick), so the URL is rewritten even when the intent changed nothing.
2. Otherwise, if `workspaceAddressFor(focusedActiveTab(state))` differs from `location.pathname + location.search`, record it as last written and call `window.history.replaceState(null, '', address)`.
3. A `popstate` sets a one-shot flag: the next query change is canonicalised (step 2), not applied. Back and Forward therefore behave as today: they change no tab.

No `router.replace` remains. The help bridge and toolbar bridge are unaffected.

**The cases.**

| Case | Result |
|---|---|
| Switching tabs, or focusing the other pane | `replaceState` only; no history entry, no fetch, no remount. |
| Split view | The focused pane's active tab is in the address, as for the toolbar and help. |
| Reload (including the startup gate's) | The saved layout hydrates from `localStorage` first; the address is then applied as an intent, which focuses the existing tab by its identity, or opens it if this browser's layout lacks it. |
| Copying the address into another browser | Opens that tab beside that browser's own saved layout. |
| `router.refresh()` (none today) | Refetches `/workspace?open=…`, the same client page; no redirect, no second navigation. |
| An old path (`/salon/<id>?msg=…`) | Redirects as now to `/workspace?open=salon&chatId=…&msg=…`; applied, then canonicalised without `msg`. |
| `/workspace?open=new-chat` | Opens the modal; the address becomes the tab in front. |

The saved layout format does not change; the address is never stored.

**ADR-0001 amendment** (appended to `docs/developer/decisions/ADR-0001-tabbed-workspace-routing.md` in Phase 2, as a dated section):

> **Amendment (4.17, 2026-12): the address bar follows the active tab.** The URL is no longer a bare `/workspace`. `WorkspaceAddress` writes `/workspace?open=<kind>&…` for the focused pane's active tab with `history.replaceState` whenever it changes, and reads the same form on load. The pathname stays `/workspace`, so the keep-alive rule holds: no tab switch routes, and a query change does not remount the page. Back and Forward are unchanged (a traversal changes no tab). Layout stays in `localStorage`; the address names one tab, not the layout, so Option C remains rejected.

Grep-test (`__tests__/unit/components/workspace/address-chokepoint.test.ts`): `history.replaceState` and `history.pushState` appear only in `WorkspaceAddress.tsx`.

### 5.3 Search

**Ranking within a type.** `MatchPriority` becomes `0 | 1 | 2 | 3`: 0 an exact name or title, 1 a name or title containing the phrase, 2 a body containing the phrase, 3 a body that matched by token only (an FTS message hit without the literal phrase). One helper, `rankMatch(field: 'name' | 'body', value, query)`, replaces `getMatchPriority`. Chat titles, character names, tag names and document file names are `name`; a character description, message, memory summary, document path or content is `body`. `document-text-search.ts` keeps its own ranks and maps 0/1/2 onto 0/1/2. Ties sort by `updatedAt`, newest first.

**Group order.** Fixed: `chats, characters, documents, tags, messages, memories`. Things opened by name come first; body-text types last. `ALL_SEARCH_TYPES` takes this order, so the chips and groups agree.

**Response shape** (`components/search/types.ts`):

```ts
interface SearchGroup { type: SearchType; total: number; results: SearchResult[]; hasMore: boolean }
interface SearchResponse {
  query: string
  groups: SearchGroup[]                       // types with ≥1 hit, in ALL_SEARCH_TYPES order
  totalCount: number
  countsByType: Partial<Record<SearchType, number>>
}
```

Query parameters: `q`, `types` (default all), `perType` (default 5, clamped to 1–50), `offset` (default 0; allowed only when exactly one type is requested, else 400). `limit` and the flat `results` / `hasMore` / `types` fields go. The only callers are the bar and the dialog.

**Bounds.** The bar asks for `perType=5` (at most 30 rows). The dialog's all-types view asks for `perType=5`; a group's "Show all N" switches it to that one type, paged 20 at a time (`types=<t>&perType=20&offset=n`). Each chip shows its type's count from `countsByType`, including types with no row on screen.

**Keyboard.** Both inputs become a combobox: `role="combobox"`, `aria-expanded`, `aria-controls` the results, `aria-activedescendant` the active row. The results are a `listbox` with one `group` per type labelled by its heading; each result row and each "Show all" row is an `option` with a stable id. One hook, `components/search/use-result-navigation.ts`, used by both: Down and Up move the active row (wrapping), Home and End jump while the list is open, Enter opens the active row, Enter with no active row opens the first row when results for the current term are shown and otherwise searches now, and Escape keeps its current two-step meaning. Opening a row goes through the existing click handlers (`useOpenDocumentFromSearch` for documents), so behaviour matches a click.

**Docs.** `help/search.md` rewritten for groups, order, counts and keys; `docs/developer/API.md` updated for the new parameters and shape; CHANGELOG notes the response change.

### 5.4 The chord door

**Files.** `lib/keyboard/chords.ts` (parse, match, format), `lib/keyboard/shortcuts.ts` (the registry), `lib/keyboard/use-shortcut.ts` (the hook). Only `lib/keyboard/` and `lib/utils/platform.ts` call `isMacPlatform`.

**Chord grammar.** Tokens joined by `+`. Modifiers: `Primary` (Cmd on a Mac, Ctrl elsewhere, with the other one up — the rule `search-bar.tsx` uses today), `Ctrl` (Control on every platform), `Alt`, `Shift`. The key is one of:

- a `KeyboardEvent.code` name (`KeyW`, `Digit1`, `Backslash`, `BracketLeft`, `Backquote`), matched on `e.code`, so a Mac's Option layer and the keyboard layout do not matter; `Digit1-9` is a range and passes the digit to the handler;
- a named key (`Enter`, `Escape`, `ArrowLeft`, `Home`, `End`, `Delete`, `Backspace`), matched on `e.key`;
- a quoted character (`'?'`, `'/'`), matched on `e.key` with only Shift allowed, so it follows the printed key on any layout.

Modifiers must match exactly. An event with `isComposing` never matches.

```ts
export function matchChord(e: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing'>, chord: string, mac?: boolean): boolean | { digit: number }
export function formatChord(chord: string, mac: boolean): string   // 'Cmd+Option+W' / 'Ctrl+Alt+W'
```

**Registry entry.**

```ts
interface ShortcutDef {
  id: ShortcutId            // 'workspace.close-tab'
  chords: string[]          // all bound everywhere; the first is the one shown
  desktopOnlyChords?: string[]  // older chords still bound; a browser keeps them for itself
  scope: 'global' | 'workspace' | 'tab-strip' | 'salon' | 'composer' | 'settings'
  label: string             // plain words for the list
  help: string              // help page slug
  inFields: boolean         // fires while focus is in an input, textarea or contenteditable
}
```

`useShortcut(id, handler, { enabled })` adds one document-level listener per call, reads the handler through a ref, skips editable targets unless `inFields`, skips events from inside a dialog (the existing `isFromDialog`), and calls `preventDefault` when it acts. `enabled` carries scope rules such as `salonOwnsKeyboard` and the Settings page's visibility check. Element-local keys (the tab strip, the composer's Lexical command) call `matchShortcut(e, id)` inside their existing handlers.

**The entries and the replacement chords.**

| id | chords | desktop only | scope |
|---|---|---|---|
| `search.focus` | `Primary+KeyK` | | global, in fields |
| `shortcuts.show` | `'?'` | | global |
| `settings.search` | `'/'` | | settings |
| `workspace.next-tab` / `prev-tab` | `Primary+Alt+BracketRight` / `BracketLeft` | `Primary+Alt+ArrowRight` / `ArrowLeft` | workspace |
| `workspace.go-to-tab` | `Primary+Alt+Digit1-9` | | workspace |
| `workspace.close-tab` | `Primary+Alt+KeyW` | | workspace |
| `workspace.toggle-split` | `Primary+Alt+Backslash` | | workspace |
| `tab-strip.close` | `Delete`, `Backspace` | | tab-strip |
| `salon.toggle-terminal` | `Ctrl+Backquote` | `Primary+Shift+KeyT` | salon, in fields |
| `salon.toggle-document` / `toggle-focus` / `toggle-inspector` | `Primary+Shift+KeyD` / `KeyF` / `KeyL` | | salon, in fields |
| `salon.exit-focus` | `Escape` | | salon |
| `composer.send`, `composer.newline`, `composer.send-composition`, `composer.send-fact` | `Enter`, `Shift+Enter`, `Primary+Enter`, `Primary+Shift+Enter` | | composer, in fields |

Terminal Mode moves to Ctrl+\` (the Control key on a Mac too): Cmd+\` cycles windows on macOS, and Ctrl+Alt+T opens a terminal on common Linux desktops. Tab stepping moves to brackets because Ctrl+Alt+arrows switch desktops on common Linux desktops and Cmd+Option+arrows switch browser tabs on a Mac. Widget-local keys (arrow keys inside an open menu, picker or lightbox, Escape-to-close on a popover) are not shortcuts and stay outside the registry.

**Phase 4 manual matrix.** Every first chord in the table is tried in Chrome, Firefox and Safari on macOS and in Chrome and Firefox on Windows or Linux, and in the desktop app. A chord that does not reach the page in one of them moves to `desktopOnlyChords` and gets a replacement from the same family that passes the matrix, before the phase merges. The result is recorded in the PR.

**What the help says.** `help/keyboard-shortcuts.md` is generated from the registry by `scripts/generate-shortcuts-help.ts` (`--check` joins `npm run lint`) and registered in `lib/help-guide/categories.ts`. It lists each shortcut with its Mac and Windows/Linux keys and where it works, then a section "Older shortcuts in the desktop app": "These still work in the Quilltap desktop app. In a web browser they usually do nothing or act on the browser's own tabs, because the browser keeps those keys for itself." `tabbed-workspace.md`, `ariel.md`, `search.md` and `chat-settings-composer.md` name the new keys and link the page. The `?` dialog (`components/keyboard/ShortcutsDialog.tsx`, a `BaseModal`) renders the same registry with `formatChord` for the current platform. `ChatComposer`'s tooltip labels use `formatChord` instead of their own `isMac`.

**Grep-tests.** `__tests__/unit/lib/keyboard/keydown-chokepoint.test.ts`: a file outside `lib/keyboard/` that calls `addEventListener('keydown'` must be on an allowlist that may only shrink. After Phase 4 the list is the 13 widget-local files (`SlideOverPanel`, `Tooltip`, `DeleteConfirmPopover`, `FloatingDialog`, `ModelPicker`, `ImageModal`, `ChatSidebar`, `DiagramLightbox`, `nav-flyout`, `FilePreviewActions`, `InspectProvider`, `useClickOutside`, `useImageNavigation`); a listed file with no listener fails as stale. The same test holds `isMacPlatform(` to `lib/keyboard/` and `lib/utils/platform.ts`.

### 5.5 The narrow layout

**Breakpoint.** `NARROW_MAX_WIDTH = 639` in `lib/layout/breakpoints.ts`: the shell is narrow at `@media (max-width: 639px)`, the value `nav-flyout.tsx` and the toolbar rule already use. Inside the Salon the rules key on the chat's own width with a container query (`.qt-chat-layout` gets `container: qt-salon / inline-size`; `@container qt-salon (max-width: 639px)`), so a narrow split pane on a desktop gets the same message row and composer, matching `ChatSidebar`'s 640-pixel pane rule. One hook, `useNarrowLayout()` in `hooks/useNarrowLayout.ts`, answers the viewport question for code; `nav-flyout.tsx`'s `useIsSheet` is replaced by it. All narrow CSS lives in a new `app/styles/qt-components/_narrow.css`, imported last from `_index.css`; a unit test reads that file and fails if its media or container widths differ from `NARROW_MAX_WIDTH`.

**First phase surfaces:** the shell (rail, page toolbar, workspace panes), the Salon (message list, message row, composer, participants sidebar, LLM inspector), the Home tab and the chat list tab. **Later, explicitly:** the character page and Aurora list, Prospero, the Scriptorium and Document Mode, Ariel terminals, Settings and the setup wizard, Files and Photos, Calliope's Atelier and specimens, the Brahma Console, the Wardrobe, Inventory and Atlas, and `BaseModal` dialog sizing. Each needs its own pass; none is broken by this one.

**Shell.**

- *Rail → drawer.* At narrow width the `aside.qt-left-sidebar` is off-canvas (`data-drawer="open|closed"`, `transform`), opened by a Menu button (`qt-narrow-menu-button`) at the start of `PageToolbar`'s left section, shown only at narrow width. A scrim (`qt-narrow-drawer-scrim`) closes it; so do Escape, a choice, and a click on the scrim. Focus moves into the drawer and returns to the Menu button (`useDialogFocus`). Each rail button gains a label span (`qt-collapsed-nav-label`, text from `lib/navigation/registry.ts`), visible only in the drawer. Group menus keep their existing bottom sheets. The aside sits outside `.qt-workspace`, so it needs no portal; it uses `--qt-floating-layer-z`, and flyouts portalled after it stack above it.
- *One pane at a time.* `WorkspaceHost` reads `useNarrowLayout()`: when narrow and split, the grid is one column and only the focused pane's chrome and tabs are shown; the other pane's tabs stay mounted (`display: none`) and the saved layout is unchanged. The focused strip ends with `qt-narrow-pane-switch` ("Other pane · N tabs"), which calls `setFocusedPane`. A new selector `isTabShown(state, tabId, narrow)` replaces `isActiveInItsPane` for `visible`, so `useWorkspaceTabVisible`, `SlideOverPanel`'s stand-down and the Settings page's visibility check see the right answer.
- *Height and keyboard.* `app/layout.tsx` exports `viewport` with `width: 'device-width'`, `initialScale: 1`, `interactiveWidget: 'resizes-content'`. At narrow width `.qt-app-layout` is `height: var(--qt-app-height, 100dvh)`; `useNarrowLayout`'s provider sets `--qt-app-height` on `<html>` from `visualViewport.height` while narrow, for browsers that ignore `interactive-widget`. The page never scrolls; the message list stays the scroll element.
- *Toolbar.* The global `PageToolbar` keeps its single bridged instance; the Menu button is part of it, not of tab content.

**Salon.**

- *Message row.* Under the container query the avatar and name sit above the body and the body takes the row's full width less its padding. No fixed heights: the virtualizer measures rows, so a rotation re-measures.
- *Composer.* The gutter tools (`ComposerGutterTools`) and the "speaking as" cluster (with the established-fact toggle) collapse behind one Tools button (`qt-narrow-composer-tools-button`) that opens a bottom sheet (`qt-narrow-composer-tools-sheet`) portalled to `document.body`, standing down while its tab is hidden as `SlideOverPanel` does. The input takes the rest of the row beside Send, raise-hand and Stop. Target from #473: at 375 pixels the input is at least 200 pixels wide and every tool is reachable.
- *Side panels.* At narrow viewport width the participant strip is not drawn; the Salon puts a Participants button in its tab toolbar's right slot (through the existing per-tab toolbar), which opens `ChatSidebar`'s overlay at full pane width. The overlay stays inside the pane (it covers the pane, not the toolbar), so it needs no portal. `SlideOverPanel` is full width at narrow width.
- *Must not break:* scroll anchoring while a reply streams, "Jump to latest message" (it sits above the composer, not under it), and the pinned composer with the keyboard open (the last message stays visible).

**Return on a touch keyboard.** When `matchMedia('(pointer: coarse)')` matches and the setting is on, a plain Enter in chat mode inserts a new line and only the Send button (or `composer.send-composition`) sends. The setting is per browser, `usePersistentState('quilltap:composer:touch-return', 'newline')` with values `'newline' | 'send'`, shown in the Composition Mode card as "On touch screens, Return adds a new line" (on by default, "saved in this browser"). It is a property of the device, so it is not an instance setting and needs no schema, export or backup change.

**New classes and variables.** Classes: `qt-narrow-menu-button`, `qt-narrow-drawer-scrim`, `qt-collapsed-nav-label`, `qt-narrow-pane-switch`, `qt-narrow-composer-tools-button`, `qt-narrow-composer-tools-sheet`. Each is registered as a theme hook (`lib/themes/hooks/app-shell.ts`, `workspace.ts`, `salon.ts`) with a specimen, and documented in the generated `docs/developer/THEME_HOOKS.md`. Variables, added to the token registry and documented in the generated `docs/developer/THEME_TOKENS.md`: `--qt-narrow-drawer-width` (default `min(20rem, 85vw)`), `--qt-narrow-scrim-bg` (default `var(--qt-overlay-medium-bg)`). `--qt-app-height` is set from TS. Run `npm run generate:theme-variables`, `generate:theme-hooks-doc` and `generate:theme-styled-by`; no new Tailwind classes.

### 5.6 Documentation in every phase

`docs/developer/rules/frontend.md` gains one paragraph per door as it lands (tab titles, the address, the chord door, the narrow layout); `themes.md` names `_narrow.css` and the breakpoint constant. Help pages change with the behaviour: `tabbed-workspace.md`, `search.md`, `ariel.md`, `navigation.md` (the drawer), `chat-participants.md` (its "at least 360 pixels" sentence and the phone case), `chat-settings-composer.md`, and the new `keyboard-shortcuts.md`. No schema, migration, export or backup change in any phase.

## 6. Phases

1. **Titles and the Mac keys (fixes #470, #471, #519).** `SET_TAB_TITLE`, `setTabTitle`, `useTabTitle`, `entityTabTitle`, `focusedActiveTab`, `WorkspaceDocumentTitle`, `browserTitle`; callers in §5.1; the three bridges on `focusedActiveTab`; tab tooltip; delete `useDocumentTitle`. In place: `useWorkspaceShortcuts` switches on `e.code`; `TabStrip` also closes on `Backspace`; `help/tabbed-workspace.md` says so. Files: `tab-meta.ts`, `workspace-reducer.ts`, `workspace-provider.tsx`, `WorkspaceHost.tsx`, `TabStrip.tsx`, `useWorkspaceShortcuts.ts`, `SalonView.tsx`, `CharacterPage.tsx`, `StandaloneDocumentView.tsx`, `SalonModePanes.tsx`, `tab-toolbar.tsx`, `help-chat-provider.tsx`, `salon-keyboard.ts`, the Workbench builder. Not behaviour-neutral (titles change). Medium.
2. **The address bar.** `workspace-address.ts`, `WorkspaceAddress.tsx` replacing `WorkspaceIntent.tsx`, the ADR-0001 amendment, `help/tabbed-workspace.md`. Needs Phase 1 (`focusedActiveTab`). Not behaviour-neutral (the URL changes). Medium.
3. **Search (fixes #472, #517).** Route ranking, groups, parameters; types; `use-result-navigation.ts`; `search-bar.tsx`, `search-dialog.tsx`, `search-results.tsx`; `help/search.md`; `API.md`. Independent of 1–2. Medium.
4. **The chord door (fixes #518; finishes #519).** `lib/keyboard/*`; `useWorkspaceShortcuts`, the Salon's three listeners, the search bar's Cmd/Ctrl+K, the Settings `/` key, `TabStrip`, `KeyboardPlugin` and `ChatComposer`'s labels moved onto it; the generator and lint check; `ShortcutsDialog`; help pages; the manual matrix. Independent of 1–3 except that it rewrites Phase 1's in-place fix. Not behaviour-neutral (two chords change; old ones stay in the desktop app). Medium.
5. **Narrow shell (part of #473).** `breakpoints.ts`, `useNarrowLayout`, `_narrow.css`, the viewport export, the drawer, one pane at a time, `isTabShown`, the height variable, theme hooks, variables and specimens; Home and the chat list checked and fixed only where the manual list fails. Needs Phase 1 (`focusedActiveTab`). Medium.
6. **Narrow Salon and touch Return (fixes #473).** The container query, message row, composer tools sheet, Participants button, full-width slide-over, touch Return and its setting; `help/chat-participants.md`, `chat-settings-composer.md`. Needs Phases 4 (the composer entries) and 5. Medium.

No phase touches `packages/`, a plugin or the schema, so no hard stop from CLAUDE.md applies. After each phase the tree is green and releasable.

## 7. Tests and gates

Component tests use scoped queries (`within(...)`) and `{ timeout: 4000 }` on multi-step waits; they render through `renderWithQuery`.

- **Phase 1.** `__tests__/unit/lib/workspace/workspace-reducer.test.ts`: `SET_TAB_TITLE` (rename, no-op on equal title, no-op on a missing tab); `focusedActiveTab` with a split. New `__tests__/unit/components/workspace/workspace-titles.test.tsx`: two Salon tabs whose views push different titles show both on the strip; `document.title` follows the tab in front of the focused pane and not a hidden chat; a rename updates both. `title-chokepoint.test.ts` (§5.1). `use-workspace-shortcuts.test.tsx` gains events with an Option-layer `key` (`'∑'`, `code: 'KeyW'`), which fail on HEAD; `tab-strip-keyboard.test.tsx` gains `Backspace`. Delete `__tests__/unit/hooks/useDocumentTitle.test.ts`. Manual on a Mac: Cmd+Option+W closes a tab; the delete key closes a focused tab.
- **Phase 2.** New `__tests__/unit/lib/navigation/workspace-address.test.ts`: for every `TAB_KINDS` value with a sample payload, `parseWorkspaceIntent(workspaceAddressFor(tab))` gives the same `tabIdentity` and payload, and no address carries `msg` or `action`. `workspace-intent.test.tsx` becomes `workspace-address.test.tsx`: an intent is applied once; `replaceState` is called with the canonical address and not again when nothing changes; a one-shot `msg` is dropped after reveal; a `popstate` changes no tab; a `document` intent for an absent tab opens its Salon. `workspace-host-keepalive.test.tsx` asserts a Salon view is not remounted across a tab switch with the writer mounted. `address-chokepoint.test.ts` (§5.2). Manual on V4test: switch tabs and watch the address; reload on a chat, on Settings with a section, on a character section and on a standalone document; paste the address into a private window; focus the right pane of a split; start a long reply, switch tabs back and forth and confirm it keeps streaming.
- **Phase 3.** `__tests__/unit/app/api/v1/ui/search/route.test.ts`: with many memory hits and one chat-title hit, the `chats` group is present with the title hit first; groups follow the fixed order; `perType` bounds each group; `offset` with two types answers 400; single-type paging is consistent. New `__tests__/unit/components/search/search-keyboard.test.tsx`: type, ArrowDown, Enter navigates to the first result; ArrowUp wraps; Enter with no active row opens the first shown result; the input's `aria-activedescendant` names the active option. `search-dialog-stale.test.tsx` updated to the new shape.
- **Phase 4.** New `__tests__/unit/lib/keyboard/chords.test.ts` (Primary on and off a Mac, exact modifiers, `code` matching under an Option-layer `key`, quoted characters on `key`, `Digit1-9`, `isComposing`). New `shortcuts-registry.test.ts`: ids unique; no two entries in one scope share a chord; every `help` slug is a file in `help/`; no first chord is in the reserved list (Ctrl/Cmd+T, N, W, Shift+T, Shift+N, Shift+W; Ctrl+Tab and Ctrl+Shift+Tab; Ctrl+PageUp/PageDown; Cmd+Option+Left/Right; Ctrl+Alt+arrows; Ctrl+Alt+T; Cmd+\`), extended by the manual matrix; every non-composer id is bound by exactly one `useShortcut(` or `matchShortcut(` call. `keydown-chokepoint.test.ts` (§5.4). `npm run lint` runs the generator's `--check`. `npx jest __tests__/unit/help __tests__/unit/lib/help` for the new page.
- **Phase 5.** New `__tests__/unit/hooks/useNarrowLayout.test.ts`; `__tests__/unit/styles/narrow-breakpoint.test.ts` (§5.5); a narrow case in `workspace-host-keepalive.test.tsx`: split and narrow shows only the focused pane, the other pane's Salon stays mounted, the pane switch moves focus.
- **Phase 6.** New `__tests__/unit/components/chat/keyboard-plugin-touch-return.test.tsx`: with `(pointer: coarse)` mocked, Enter inserts a new line and does not submit (fails on HEAD); with the setting `'send'`, Enter submits; with a fine pointer, behaviour is unchanged.

**Manual checks for Phases 5 and 6**, on the V4test scratch instance in the browser's device emulation at 375 × 812, and on a real phone where one is available (record which):

- [ ] Home: no horizontal scroll; the Menu button opens the drawer; every rail item has a label; a group opens its bottom sheet above the drawer; Escape and the scrim close the drawer and focus returns to Menu.
- [ ] Chat list: cards fit the width; opening a chat opens its tab and closes the drawer.
- [ ] A chat: a message body is the pane width less padding; the composer input is at least 200 pixels wide; every gutter tool and the established-fact toggle are reachable from Tools; Send, raise-hand and Stop work.
- [ ] Participants button opens the sidebar over the full pane; Escape closes it.
- [ ] LLM inspector opens full width.
- [ ] Scroll up during a streaming reply: the view stays put; "Jump to latest message" is visible above the composer and works.
- [ ] Focus the composer on a phone: the keyboard does not cover it; the last message stays visible; Return adds a line; Send sends.
- [ ] Split the workspace on a desktop, then narrow the window below 640: only the focused pane shows; the pane switch works; widening restores the split unchanged; a reply streaming in the hidden pane is still there.
- [ ] A narrow split pane on a desktop (pane under 640, window wide) gets the stacked message row and the Tools button.
- [ ] Rotate to landscape (812 × 375): rows re-measure, no overlap.

## 8. Decisions

**Decided by the owner (2026-12-07):**

- 13: The address bar shows a real link to the active tab and updates as tabs are switched, without navigating, so tabs stay mounted. Copying it or reloading lands on that tab. Back and Forward stay as they are. This amends ADR-0001.
- 14: Build a narrow layout. Below about 640 pixels the rail becomes a drawer, one pane shows at a time, side panels open as full-screen sheets, the composer stays pinned, and Return inserts a newline on touch keyboards. Scoped to the Salon, Home and the chat list first.
- 15: A tab and page title starts with the label that was clicked, with the house name after it. The wording is the sibling's; this spec keeps every tab label in `tab-meta.ts` so it can be changed in one place.

**Settled in this spec:**

- Tab and browser titles come from the entity shown; search groups by type with title matches first and supports arrow keys and Enter; shortcuts go through one chord door on `e.code` with a registry that generates the list; reserved chords are replaced (interface defaults of the 4.17 set). Before Phase 1, 3 and 4.
- A view pushes its title (`useTabTitle`); a restored tab never shown keeps its stored title until shown. Pulling titles for unmounted tabs would fetch every chat and character on load. Before Phase 1.
- Browser title format `"<tab title> — Quilltap"`, Home `"Quilltap"`: the page name comes first because browser tabs and window menus cut the end. Before Phase 1.
- Drilled list tabs (a project, a store, a group, a theme draft) keep their static label. Their format is the wording sibling's call. Before Phase 1.
- Address form `/workspace?open=…`, not the per-surface paths: a changed pathname breaks nine checks and the link interceptor, and a refresh of an old path redirects. Before Phase 2.
- Back and Forward change no tab (a traversal is canonicalised, not applied), to keep them as they are. Before Phase 2.
- A standalone document with no file yet has the address `/workspace`. Persistence already drops such a tab. Before Phase 2.
- Search: four match ranks; fixed group order `chats, characters, documents, tags, messages, memories`; 5 per group in the bar and the all-types dialog, 20 per page for one type, `perType` capped at 50. Things opened by name come first, and a fixed order keeps the list predictable between searches. Before Phase 3.
- Search drops `limit` and the flat `results`: the bar and the dialog are its only callers. Before Phase 3.
- Enter with no active row opens the first shown result, and searches now only when no results for the current term are shown. Before Phase 3.
- Replacement chords: Ctrl+\` for Terminal Mode; Primary+Alt+brackets for tab stepping. Old chords stay bound and are listed as desktop-only, so desktop users keep their habits. Before Phase 4.
- `?` opens the shortcuts dialog, and the generated page `help/keyboard-shortcuts.md` is the one shortcut list. Before Phase 4.
- Bare printable keys (`?`, `/`) match on `e.key`; chords with Primary or Alt match on `e.code`. Before Phase 4.
- Breakpoint 639/640 pixels: the viewport for the shell, a container query on the chat for the Salon's insides, so a narrow split pane is served too. Before Phase 5.
- First narrow pass covers the shell, Salon, Home and chat list; the later surfaces are listed in §5.5. Before Phase 5.
- The participants overlay stays inside the pane; the composer Tools sheet portals to `document.body`. Before Phase 6.
- Touch Return: on by default for `(pointer: coarse)`, stored per browser, not per instance. It is a property of the device, and it needs no schema change. Before Phase 6.

## 9. Outcome

### Phase 1 (S12.P1), 2026-12-07

Landed as §5.1 and §6 Phase 1 describe, with the owner's confirmed title format (`<tab title> — Quilltap`, Home `Quilltap`): `SET_TAB_TITLE`, `setTabTitle`, `useTabTitle`, `entityTabTitle`, `focusedActiveTab`, `browserTitle` and `WorkspaceDocumentTitle` (the one writer of `document.title`, held by `title-chokepoint.test.ts`); `useDocumentTitle` deleted; `useWorkspaceShortcuts` switches on `e.code` and the tab strip closes a tab on `Backspace` too. #519's traced items failed on `HEAD` (Option-layer `key` with the real `code` for W, the digits and backslash; `Backspace` in the strip) and pass now; #519 stays open for Phase 4. Tab titles were already saved in `localStorage`; no schema, export or backup is touched. Live on V4test: showing a chat tab renamed it from "Conversation" to the chat's title, with a tooltip, and set the browser title; switching to Characters gave "Characters — Quilltap"; after a `?open=` link the title held.

Departures and findings:

- **`WorkspaceDocumentTitle` re-asserts the title.** The live pass found Next rewriting `<title>` from the page metadata on every navigation, including the `router.replace('/workspace')` that strips an `?open=` intent, which left "Quilltap - AI Chat Platform" until the next tab change. The component watches the head (`MutationObserver`) and puts the tab's title back; a test simulates the rewrite.
- `useTabTitle` reads a separate stable setter context (`useTabTitleSetter`), so the character page and the Workbench do not re-render on every workspace change; `setTabTitle` is still on the workspace context.
- An untitled chat document's tab reads "Document" (the spec's `entityTabTitle`), not the old "Document: <chat title>".
- `SalonModePanes` opens its child tabs untitled and names them with `setTabTitle` in the same batch, keeping `openTab` title-free as the fence requires. The Workbench pushes the definition's saved name, and "Pascal's Workbench" while it shows the library.
- A reducer test that expected an explicit `title` to rename a re-opened settings tab now expects the title derived from the link (§5.1). Tabs carry `aria-keyshortcuts="Delete Backspace"`.
- Not checked by hand: the Mac chords themselves (Cmd+Option+W, +digits, +\\, the delete key), left for Phase 4's manual matrix.
- Found, not fixed: a chat's tab and browser title show its title even when quick hide hides its character, as `useDocumentTitle` did; whether quick hide should cover titles is a question for later.

### Phase 3 (S12.P3), 2026-12-07

Landed as §6 Phase 3 describes, with the owner's confirmed choices (fixed group order, 5 per group, 20 per page for one type, `perType` capped at 50, `limit` and the flat `results` gone). `rankMatch` gives four ranks (exact name or title, name or title contains, body contains, body by token); each type sorts by rank then newest. The response is `{ query, groups, totalCount, countsByType }`; `offset` with more than one type, or with none named, is a 400. Both search inputs are comboboxes over a grouped `listbox`: Up and Down wrap, Home and End jump, Enter opens the active row, or with none active the first shown row, and searches only when the term's results are not shown. The only callers of the API were the bar and the dialog. #472's probe (a chat-title hit buried under 56 memory hits) and #517's (ArrowDown then Enter opened nothing) failed on `HEAD`. Live on V4test: "coffee" returned chats first with the matching chat title on top; ArrowDown highlighted it (`aria-activedescendant`) and Enter opened it, its tab and browser title taking the chat's name.

Departures and findings:

- **A document path ranks 1, not 2** (during the run, 2026-12-07). §5.3 calls a document path body text, but also keeps `document-text-search.ts`'s own 0/1/2 ranks, where a path hit is 1; the second rule was followed and `help/search.md` says so.
- Matches inside the open chat are rows too, listed first, so Enter with nothing highlighted reveals the newest in-chat match; they are no longer Tab stops.
- The active row is marked with `.qt-hover-accent[data-keyboard-active="true"]`, not `aria-selected`, which `qt-hover-accent` already styles for the selected model in two pickers.
- Chip counts show only on chips that are on, since the route counts only the types asked for; the help says so. `search-dialog.tsx` passes `dirty={false}` and leaves the modal-draft baseline.
- `typecheck:tests` fell to 1,376 errors in 258 files: the rewritten route test drops 16 errors.
- `resolveActiveSalon` in `use-open-document-from-search.ts` read the focused pane by hand, against Phase 1's rule; it now calls `focusedActiveTab` (the title fence does not catch reads).

### Phase 2 (S12.P2), 2026-12-10

Landed as §5.2 and §6 Phase 2 describe, with the owner's confirmed choices (`/workspace?open=…`, not a path per screen; Back and Forward change no tab; a standalone document with no file yet is `/workspace`). `lib/navigation/workspace-address.ts` holds `parseWorkspaceIntent` (the old parsing, plus an inventory `projectId` and a document `chatDocumentId`) and its inverse `workspaceAddressFor`; `components/workspace/WorkspaceAddress.tsx` replaces `WorkspaceIntent.tsx` and is the only caller of `history.replaceState` / `pushState` (`address-chokepoint.test.ts`). No `router.replace` remains. ADR-0001 carries the amendment. What the address bar shows: `/workspace?open=<kind>` for every singleton tab (Home is `/workspace?open=home`), with the tab's ids for the rest (`chatId`; `chatId` and `sessionId` for a terminal; `chatId` and `chatDocumentId` for a chat document; `characterId` and `section`; the settings deep link's `group`, `tab`, `section`, `persona`, `q`, `provider`; `scope`, `mountPoint`, `filePath` for a saved standalone document).

Departures and decisions inside the row:

- **How "an address this component wrote" is told from an intent.** The component reads `window.location` (Next has written it by the time a passive effect runs) and uses `useSearchParams` only as the trigger. It keeps the address it last wrote, the address it last settled, and the address a `popstate` landed on. The settled address is cleared on every write, so the same link arriving again later is applied again (#467). The writer waits one state tick after an intent, so it never writes the old tab's address before the intent's tabs land.
- **Existing-tab focus for two kinds.** A `document` intent whose tab is open focuses it with its own payload (keeping the cached `displayTitle`); otherwise it opens the chat only. A `document-standalone` intent focuses the open tab whose scope, store and path match (`findStandaloneDocumentTab`): a document created blank, or renamed since, keeps the `docKey` it was minted with, so a key derived from the address would have opened a duplicate on every reload.
- A terminal's `sessionId` is read into the payload, not into `extras`; it is part of the tab, and the address writes it.
- `WorkspaceDocumentTitle`'s head observer stays: Next still rewrites `<title>` on a pushed `/workspace?open=…` link.
- **#353 not reproduced.** The probe (a standalone document in front, the Foundry open, then a settings link) passes with the new component and also passed against `WorkspaceIntent` at `HEAD`; it stays in `workspace-address.test.tsx` as a guard. The issue is left open.
- **Rework after the live pass (2026-12-10).** In Chromium the Navigation API's `navigate` event (traverse) fires, the router commits the URL and the read effect runs before `popstate` (about 65 ms later), so the first build applied a Back as an intent. The component now marks a traversal from `navigate` where the API exists and from `popstate` otherwise; a mark is never set for an address already written or settled, is consumed by the read effect, and lapses after two seconds if the router never commits it. A document loaded by Back or Forward (`performance` navigation type `back_forward`) is canonicalised, not applied; a reload applies its address.
- **Child tabs took the front on load.** `SalonModePanes` re-opened the document and terminal child tabs of a restored layout with `openTab`, whose de-dupe focuses, so a chat document in front in the saved layout won over any address. Fixed in `SalonModePanes`, not the reducer: it adopts a child tab whose identity is already open without focusing it (`findTabByIdentity`). The reducer's focus-on-de-dupe is what a deep link and a rail click rely on, so it stays.
- **The address names where a tab was opened.** It is built from the tab's payload; moving to another character section or Settings card inside the tab does not change it, as §5.2 has it. `help/tabbed-workspace.md` says so.
- **The live pass (V4test, 2026-12-10)** found both faults the rework fixed, and passed after it: tab switches (one write each, no history entry), a split, old routes, `open=new-chat`, an in-app link, a reply streaming across tab switches on the same node, Back and Forward, and links arriving with a chat document in front. Not tried live: a standalone document's address, a second browser, and a browser without the Navigation API.
- The mark's deadline constant is `TRAVERSAL_MARK_MAX_AGE_MS`, not a `*TTL*` name: the shared-helper gate (`utility-chokepoints.test.ts`, `cache-ttl`) reads a `*TTL*` constant with its own expiry check as a hand-rolled cache.

### Phase 4 (S12.P4), 2026-12-10

Landed as §5.4 and §6 Phase 4 describe, with the owner's confirmed choices (Terminal Mode on Ctrl+\` on every platform; tab stepping on Primary+Alt+brackets; Primary+Shift+KeyT and Primary+Alt+arrows kept as `desktopOnlyChords` and listed under "Older shortcuts in the desktop app"; `?` opens the list). `lib/keyboard/chords.ts` parses, matches and formats chords; `lib/keyboard/shortcuts.ts` is the registry (eighteen entries, the §5.4 table) with `matchShortcut` and `shortcutLabel`; `lib/keyboard/use-shortcut.ts` is `useShortcut` and `useMacKeyboard`. Moved onto it: `useWorkspaceShortcuts` (rewriting Phase 1's in-place `e.code` fix; its Option-layer tests pass unchanged apart from the arrows becoming brackets), the Salon's three listeners (now five `useShortcut` calls, `enabled` carrying `salonOwnsKeyboard` and, for the inspector, logging being on), the search bar's Cmd/Ctrl+K, the Settings `/` (its `checkVisibility` test as an `enabled` function), `TabStrip`'s Delete/Backspace and `KeyboardPlugin`'s four Enter chords (`matchShortcut` inside `KEY_ENTER_COMMAND`; a plain Enter in chat mode is one `if`, ready for Phase 6's touch rule). `help/keyboard-shortcuts.md` is generated by `scripts/generate-shortcuts-help.ts`, whose `--check` is in `npm run lint`, and is in the Getting Started help category. `ShortcutsDialog` (a `BaseModal`, `dirty={false}`) is mounted once by `app-layout.tsx` through `ShortcutsDialogHost`, which owns `?`. #518's traced chords are not reproduced here (no browser in the row); the reserved list in `shortcuts-registry.test.ts` is §7's, and the manual matrix is recorded with the coordinator's live pass.

Departures and decisions inside the row:

- **Two more files in `lib/keyboard/`.** `platform.ts` (`isMacKeyboard`, the one caller of `isMacPlatform` besides `lib/utils/platform.ts`) and `targets.ts` (`isEditableTarget`, and `isFromDialog` moved from `app/salon/[id]/salon-keyboard.ts`, since `lib/` may not import `app/`). `isEditableTarget` also reads the `contenteditable` attribute, because jsdom does not compute `isContentEditable`. `lib/keyboard` is in the `ui` layer.
- **`enabled` may be a function**, asked at key time, so a DOM check (the Settings page's `checkVisibility`) needs no re-render. A handler returns `false` to say it did nothing; then no `preventDefault` (Cmd+Shift+F with no document open, a tab step with one tab, a digit past the last tab).
- **Formatting.** `formatChord` writes Cmd / Control / Option on a Mac (Control for the `Ctrl` modifier, so Terminal Mode reads "Control+\`"), Ctrl / Alt elsewhere; a Mac's Backspace is "Delete" and its Delete "Forward Delete". `useMacKeyboard` answers false during server rendering and hydration, so labels never mismatch the server's markup. Swept onto it beyond the spec's list: the search bar's placeholder (a fixed "⌘K" everywhere), the LLM Inspector button's title (a fixed "Cmd+Shift+L"), and the **Open terminal** tooltip, which now names Ctrl+\`.
- **Behaviour that changed with exact modifiers**, as §5.4 has it: Ctrl+Option no longer stands in for Cmd+Option on a Mac, nor Ctrl+Shift for Cmd+Shift in the Salon; Alt+Enter no longer sends in chat mode. Workspace chords and Cmd/Ctrl+K now skip keys pressed in a dialog, as every `useShortcut` does.
- **`salon.exit-focus` is not `inFields`** (the §5.4 table): Escape typed in the document editor, a source view or the terminal goes to that field or program and does not drop the maximized pane to split (before, the Salon's document listener did not look at the target). Both maximized panes share the one entry. `help/ariel.md` says so.
- **The keydown allowlist** is §5.4's thirteen files exactly. The tree had seventeen listeners; the other four (`useWorkspaceShortcuts`, `SalonView`, `search-bar`, `SettingsView`) moved onto the door. Rows landed since the spec (the destructive-confirmation components, the toasts, the search comboboxes) added no `keydown` listener: `DeleteConfirmPopover` was already on the list, the toasts have none, and the comboboxes use React `onKeyDown`. Not caught by the pattern, and left alone: `auto-lock-provider.tsx` adds `keydown` from a list of activity events (it records activity, not a key), and `Terminal.tsx`'s xterm key filter (F6 to leave the terminal).
- `isMacPlatform(` callers moved: `ChatComposer.tsx`, `KeyboardPlugin.tsx`, `search-bar.tsx`.
- Not done here: the manual matrix (§5.4) in three macOS browsers, two Windows/Linux browsers and the desktop app. No chord was moved to `desktopOnlyChords` by it.
- **The live pass (V4test, 2026-12-10)** drove every registry entry except the composer's sends with dispatched events carrying a Mac's fields (the real `code`, an Option-layer `key`); all behaved as the table says. It is not the manual matrix: the browser pane's key synthesis sends punctuation keys with an empty `code`, so a real keyboard in real browsers is still owed (the runbook's "Waiting on the owner").

### Phase 5 (S12.P5), 2026-12-10

Landed as §5.5's "Shell" and §6 Phase 5 describe, with the owner's confirmed choices (639/640 by the viewport for the shell; the first pass covers the shell, the Salon, Home and the chat list, the Salon's insides being Phase 6). `NARROW_MAX_WIDTH` is in `lib/layout/breakpoints.ts` (with `NARROW_MEDIA_QUERY`; `lib/layout` is in the `core` layer); `useNarrowLayout()` is `useSyncExternalStore` over `matchMedia` with a server snapshot of `false`, and replaces `nav-flyout.tsx`'s `useIsSheet`. All narrow CSS is in `_narrow.css`, imported last; `narrow-breakpoint.test.ts` holds its query widths to the constant. The rail is a drawer (`data-drawer`, `inert` while closed, `--qt-narrow-drawer-width`) over `qt-narrow-drawer-scrim` (`--qt-narrow-scrim-bg`), opened by `qt-narrow-menu-button` at the start of `PageToolbar`'s left group; each rail button carries `qt-collapsed-nav-label` from the navigation registry. A narrow split draws only the focused pane; the other pane's chrome and tabs are `display: none` and stay mounted, the saved layout is untouched, and the focused strip ends with `qt-narrow-pane-switch` ("Other pane · N tabs"), which calls `setFocusedPane`. `isTabShown(state, tabId, narrow)` is every view's `visible`. `app/layout.tsx` exports the `viewport`; `NarrowLayoutProvider` keeps `--qt-app-height` on `<html>` from `visualViewport.height` while narrow, and `.qt-app-layout` takes `height: var(--qt-app-height, 100dvh)` with `overflow: hidden`. No schema, export or backup change.

Departures and decisions inside the row:

- **Where the drawer's state lives.** `components/layout/narrow-drawer.tsx` (`NarrowDrawerProvider`, `useNarrowDrawerOptional`, `NarrowMenuButton`), mounted by `app-layout.tsx` around the rail and the content, because the Menu button is in the toolbar and the drawer is the rail. The rail's `activate` closes it (except for the Theme and Quick-hide panels, which open above it as the flyout does); a group button only opens its sheet. Outside the provider (a test that renders the rail alone) there is no drawer.
- **Escape needs no listener.** The drawer's Escape and Tab trap are the `aside`'s React `onKeyDown` (Tab from `useDialogFocus`'s handler); the `aside` is focusable (`tabIndex={-1}`) only while narrow, so a click inside it keeps focus there. The `keydown` allowlist is unchanged (thirteen files). The open flyout's own capture listener still takes the first Escape.
- **Menu is always rendered, drawn only by CSS at narrow width**, so a phone's first paint (before hydration) already has it and the rail is already off-canvas. The left group's `:empty` rule would no longer fire with the hidden button in it, so `_narrow.css` gives `.qt-page-toolbar-left:has(> .qt-narrow-menu-button:only-child)` the same `flex: 0 1 auto`; a desktop toolbar with no page content lays out as before. The button reads **Menu** in text (there is no menu icon in the icon registry, and adding one is the icon spec's).
- **What a phone shows before hydration.** CSS alone: the drawer closed, **Menu** shown, the page at the visible height. The one-pane choice for a split is made in code, so a split layout restored on a phone draws both panes squeezed for the instant before hydration's second render.
- **`isActiveInItsPane` stays** for the one decision that is not "on screen": a Salon is mounted when one of its child tabs is its pane's active tab, so its portal has a target when the pane is switched to.
- **Swept in beyond the list:** the workspace backdrop is unsplit at narrow width (it masked each half to a pane that is not drawn); the Brahma Console launcher sits at the left edge at narrow width and hides while the drawer is open (it was placed beside the rail and is above the drawer's layer); `useCurrentTabKind` in `collapsed-nav.tsx` reads `focusedActiveTab` instead of the focused pane by hand.
- **Hooks' files.** `qt-collapsed-nav-label` is catalogued in `lib/themes/hooks/sidebar.ts` with the rail's other hooks, not `app-shell.ts`; the menu button and scrim are in `app-shell.ts`, the pane switch in `workspace.ts`. The two tokens are in the left-sidebar group. Catalogue version unchanged (adding raises nothing).
- **Home and the chat list, read for fixed widths at 375 pixels.** Home already answers to its pane through its container queries (`qt-homepage`, 52rem and 26rem) and needed nothing. The chat list's card drew a four-portrait `AvatarStack` at `lg` (about 320 pixels with its overlap margin) in a card about 300 pixels wide inside, so a chat with three or four participants pushed the card past the edge; at narrow width `ChatCard` now draws two `sm` portraits (96 pixels, a story thumbnail's width). Measured from the code, not seen; the live pass checks both.
- `useNarrowLayout`'s test is `useNarrowLayout.test.tsx` (it renders), not `.ts`.
- Not done here: everything under "Salon" and "Return on a touch keyboard" in §5.5 (Phase 6), and the manual list for Phases 5 and 6, which is the coordinator's live pass.
- **The live pass (V4test, 2026-12-10, the browser's device emulation; no real phone)** covered the shell lines of §7's manual list: Home and the chat list at 375 × 812 (no sideways scroll, the page does not scroll), the drawer (labels, the scrim, a group's sheet above it, a choice, Escape and the scrim closing it with focus back on Menu), and a split narrowed to 600 and widened again (one pane, the switch, the address and title following it, the hidden chat still mounted, the split restored). Not tried: an on-screen keyboard, and a reply streaming in the hidden pane.
- Two edits by the coordinator: `NARROW_DRAWER_ID` is `main-navigation-drawer` (an id beginning `qt-` fails `check-qt-classes`), and `qtap-link-provider.tsx` now calls `focusedActiveTab`.

### Phase 6 (S12.P6), 2026-12-10

Landed as §5.5's "Salon" and "Return on a touch keyboard" and §6 Phase 6 describe, with the owner's confirmed choices (Return adds a new line on a touch keyboard, on by default, remembered per browser; the participants overlay stays inside the pane; the Tools sheet portals to `document.body`). `.qt-chat-layout` is the size container `qt-salon`; under `@container qt-salon (max-width: 639px)` a message row stacks its avatar line (a small portrait, name, title, carried items, badge) above a full-width body, the message list's side padding drops to 0.75rem, and the composer shows one Tools button (`qt-narrow-composer-tools-button`) in place of the "speaking as" slot and the toolbar row. The button opens `ComposerToolsSheet` (`qt-narrow-composer-tools-sheet`), a `BaseModal` at the foot of the window holding the "speaking as" portrait with its established-fact toggle, the gutter tools and the composer toolbar; choosing one closes the sheet. Below 640 pixels of viewport the participant strip is not drawn and a **Participants** button in the Salon's tab toolbar opens `ChatSidebar`'s overlay over the whole pane (`narrowViewport` prop), and `SlideOverPanel` is full width. Touch Return: `lib/keyboard/touch-return.ts` (`TouchReturn`, the storage key and codec, `COARSE_POINTER_QUERY`, `touchReturnAddsNewline`); `KeyboardPlugin` takes `touchReturn` and, in chat mode, treats Enter as composition mode does when `(pointer: coarse)` matches **at key time** (not subscribed: a tablet that gains a keyboard follows at the next key) and the setting is `'newline'`; `composer.send-composition` and `composer.send-fact` still send. The setting is "On touch screens, Return adds a new line" on the Composition Mode card, "Saved in this browser only". #473's traced item (a coarse-pointer Return sent in chat mode) failed on `HEAD` in `keyboard-plugin-touch-return.test.tsx` and passes now. No schema, export or backup change.

Departures and decisions inside the row:

- **The composer toolbar moves into the sheet too.** §5.5 names the gutter tools and the "speaking as" cluster; with the toolbar column (composition mode, document, terminal) left in the row the input came to about 197 pixels at 375, under #473's 200. With the whole toolbar row behind Tools it is about 247 (375 less the composer's padding, Tools, the action column and two gaps). The **Open document** button is still hidden below a 1026-pixel viewport, as before, in the sheet as in the row.
- **The sheet is a `BaseModal`**, not a hand-built sheet beside it: the shell already portals, traps and restores focus, answers Escape through `useClickOutside` and stands down while its tab is hidden. So no `keydown` listener was added; the allowlist is unchanged at thirteen. The Tools button has no `Tooltip` (its anchor span would stay in the row, and take a gap, while the button is hidden); it carries `aria-label`, `title`, `aria-haspopup` and `aria-expanded`.
- **One more class**, `qt-chat-composer-speaking-as` (defined in `_chat.css`, not a hook), replaces the slot's `hidden sm:flex`, so the container query can hide it in a narrow pane on a wide window. The tools are rendered from one set of helpers in `ChatComposer` for both places, each callback wrapped to close the sheet first.
- **The setting is held once per page** by `TouchReturnProvider` (`components/providers/touch-return-provider.tsx`, mounted in the session providers beside `ContentWidthProvider`) over `usePersistentState`: two hooks on one key in one page would not hear each other, and the workspace keeps the Settings card and a chat mounted together.
- **The Participants button toggles**, so `sidebar-overlay-dismiss.ts` leaves a press on an element marked `data-sidebar-overlay-toggle` to its own click (else the pointer-down closed the overlay and the click opened it again). On a narrow viewport the overlay has no saved width (the pane's), no resizer, and its open state is the Salon's, reset when the window widens.
- **Swept in:** `ChatSidebar`'s private `NARROW_PANE_WIDTH = 640` is now `NARROW_MAX_WIDTH`, compared as `< NARROW_MAX_WIDTH + 1`, so the behaviour is unchanged; `narrow-breakpoint.test.ts` holds it and the Salon's container query.
- **What re-measures a row.** The rows are measured through `useDeferredMeasureRef`, whose virtualizer `measureElement` also observes each row with a `ResizeObserver`; a container-query change of row layout (a rotation, a pane drag) changes the row's box and so its measured size, with no code. Nothing near the scroll anchoring, "Jump to latest message" (still absolute in `qt-chat-messages-viewport`, above the composer) or the pinned composer was changed; only the list's side padding and the rows' inner layout.
- `.qt-chat-layout` as a size container applies containment; the Salon has no non-portalled `position: fixed` descendant, but the story background's `background-attachment: fixed` is drawn on its `::before`, which the live pass should look at.
- **The live pass (V4test, 2026-12-10, the browser's device emulation; no real phone)** covered the Salon lines of §7's manual list at 375 × 812, 812 × 375 and in a 568-pixel split pane on a 1,200-pixel window: the message row, the message box (247 pixels at 375), the Tools sheet (every tool, and the Deus Ex Machina button in a chat with a "speaking as" portrait), the Participants button, the full-width inspector, and Return adding a line under an emulated coarse pointer. The container did not trap a fixed-position probe in this browser, and a stand-in story background drew the same with the container on and off. Not tried: an on-screen keyboard, Return with the setting off, a streaming reply with the list scrolled up at narrow width, Safari and Firefox.

