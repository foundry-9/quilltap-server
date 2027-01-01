# Feature: Quilltap on phones and tablets — the mobile web interface

**Status:** Designed 2026-12-16 for 4.20-dev or later. Not built. Tracked by [#710](https://github.com/foundry-9/quilltap-server/issues/710). The owner answered the four questions that shape it the same day; they are the first [decisions of record](#decisions-of-record). The choices made in writing it are listed after them, each with the phase it must be overruled before. **On 2026-12-21 the owner put this set behind [Quilltap 5.0](v5-0.md) (decision D9):** it is built in the Angular app after 5.0.0 ships. **Re-read every file of the set against the Angular app before starting.** The design stands; the React components, hooks and files it names were deleted in 5.0, and [the doors in the Angular app](#the-doors-in-the-angular-app) gives their new names.

A phone or a tablet reaches Quilltap only as a web page in a browser. There is no native app and none is planned. This set of specs designs that web page for touch screens of every size:

- **A phone is a chat companion.** It is for chatting, reading and light edits. It gets its own shell (one slim bar, a drawer, a tab switcher) and designed layouts for the chat and the things read beside it. Authoring and administration screens are not designed for a phone; they stay reachable and carry a note.
- **A tablet gets everything.** Every surface works by touch at tablet widths, with the desktop's rail and tab strip.
- **It can be installed** to the home screen and then runs without browser chrome. It still needs the server; nothing works offline.

The 4.17 refactor built the first narrow layout ([refactor-4-17-workspace-navigation.md](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/refactor-4-17-workspace-navigation.md) §5.5, bug #473): below 640 pixels the rail is a drawer, a split workspace shows one pane at a time, and a chat stacks its message rows and folds the composer's tools into a sheet. That work made a chat usable at 375 pixels. This set starts from it and keeps its doors (`NARROW_MAX_WIDTH`, `injectNarrowLayout()`, `_narrow.css`, the `qt-salon` container query).

## The set

| # | Spec | What it holds | Phases |
|---|---|---|---|
| — | this file | Vocabulary, scope, the survey, the rules every spec keeps, support on a phone by tab kind, the order of work, verification, decisions | — |
| 1 | [mobile-web-ui-foundations.md](mobile-web-ui-foundations.md) | What every touch device needs, whatever its width: width classes and the pointer question, the viewport and safe areas, touch targets and text fields, hover, how a dialog presents itself, floating windows and toasts, alternatives to drag and to the keyboard, secure-context fallbacks | F1–F8 |
| 2 | [mobile-web-ui-phone-shell.md](mobile-web-ui-phone-shell.md) | The phone's shell: the bar, tab actions and the More sheet, the tab switcher, the drawer, support levels and the note, Back, installing to the home screen | S1–S6 |
| 3 | [mobile-web-ui-phone-screens.md](mobile-web-ui-phone-screens.md) | The phone's screens: the Chats list and New Chat, the chat, documents, characters, photos and files, Help, search, the Console, unlock | P1–P7 |
| 4 | [mobile-web-ui-tablet.md](mobile-web-ui-tablet.md) | Tablets: the shell at medium width, the chat by touch, then every other surface: characters and objects, the library and documents, settings and setup, the studio tools | T1–T6 |

## The doors in the Angular app

Written 2026-12-24, when the React app had gone. Paths are under `web/src/app/` unless they start elsewhere. `lib/` modules the set names keep their place. This table renames; it does not re-survey: whether each finding below still holds in the Angular app is the first thing to check.

| The set says | In the Angular app |
|---|---|
| `useNarrowLayout()` | `injectNarrowLayout()`, `ui/narrow-layout.ts` |
| `NarrowLayoutProvider` | `keepAppHeight()`, `workspace/app-height.ts` |
| `NarrowMenuButton`, the narrow drawer | `workspace/narrow-drawer.ts` |
| `app/styles/…` (`_narrow.css` and its neighbours) | `web/src/styles/…` |
| `app/globals.css` | `web/src/styles.css` |
| `app/layout.tsx`: the `viewport` export, the page's metadata | the `<meta>` and `<link>` tags of `web/src/index.html` |
| `app/icon.svg` | `public/icon.svg` |
| `app/manifest.ts` | nothing generates a manifest; one would be a static file under `public/`, linked from `web/src/index.html` |
| `BaseModal`, `WizardModal` | `<qt-modal>`, `<qt-wizard-modal>` (`ui/`) |
| `useDialogPlacement`, `pane-dialog-layer.tsx` | `injectDialogPlacement`, `ui/dialog-layer.ts` |
| `useFixedMenu` | `fixedMenu`, `ui/fixed-menu.ts` |
| `MenuPortal` (typeahead menus) | `editor/typeahead/menu-host.ts`, `ui/typeahead-menu.ts` |
| `FloatingDialog`, `SlideOverPanel`, `Tooltip`, `DeleteConfirmPopover`, `SegmentedRadioGroup` | the `qt-` element of the same name in `ui/` |
| `lib/toast.tsx` | `ToastService`, `ui/toast.service.ts` |
| `useShare`, `useClickOutside`, `useCopyToClipboard`, `usePersistentState` | `ShareService`, `clickOutside`, `copyToClipboard`, `persistentState` (`ui/`) |
| `TouchReturnProvider` | `TouchReturnSetting`, `editor/touch-return.ts` |
| `WorkspaceHost`, `TabStrip`, `TabView`, `WorkspaceDivider`, `WorkspaceAddress` | the file of the same name in `workspace/` |
| `PageToolbar`, `usePageToolbar`, `tab-toolbar.tsx` | `workspace/page-toolbar.ts`; a tab fills it with `qtTabToolbarLeft` and `qtTabToolbarRight` (`workspace/tab-toolbar.ts`) |
| `WorkspaceLinkInterceptor` | `interceptWorkspaceLinks`, `workspace/workspace-link-interceptor.ts` |
| `nav-flyout.tsx`, `nav-rail-context.tsx`, `search-bar.tsx`, `content-width-provider.tsx`, the footer, the status badges | `workspace/nav-flyout.ts`, `nav-rail.service.ts`, `search/search-bar.ts`, `content-width.ts`, `footer.ts`, `queue-status-badges.ts`, `autonomous-room-badges.ts` |
| `SalonView`, `ChatComposer`, `VirtualizedMessageList`, `MessageActionBar`, `useAutoScroll` | `surfaces/salon/view.ts`, `composer.ts`, `transcript.ts`, `message-action-bar.ts`, `auto-scroll.ts` |
| `ChatSidebar` and the participant cards | `surfaces/salon-room/` |
| `ImageModal`, `FullScreenImageViewer`, `ImageDetailModal`, `useImageNavigation` | `surfaces/salon/image-modal.ts`; `surfaces/library/full-screen-image-viewer.ts`, `image-detail-modal.ts`, `image-navigation.ts` |
| the chat list and New Chat | `surfaces/salon-list/`, `surfaces/new-chat/` |
| `LibraryBrowser`, `DocumentViewer`, `DocumentRow`, `DocumentTile`, `MarkdownDocumentView` | `surfaces/library/` |
| `DocumentPane`, `StandaloneDocumentView`, `DiagramLightbox` | `surfaces/document/document-pane.ts`, `surfaces/document-standalone/`, `surfaces/document/diagrams/diagram-lightbox.ts` |
| `ItemActionMenu`, `FolderBrowserShell`, `ItemControlDialogShell` and the item browsers | `surfaces/item-browser/` |
| the character list and page, `EntityTabs` | `surfaces/aurora/`, `surfaces/character/`, `workspace/entity-tabs.ts` |
| Help, the Console, terminals | `surfaces/help/`, `surfaces/brahma/`, `surfaces/terminal/` |

## Vocabulary

| Word | Meaning |
|---|---|
| **narrow** | The viewport is at most 639 pixels wide, or at most 479 pixels tall. A phone either way up; a small tablet held upright. The existing word and the existing door (`useNarrowLayout()`), with the height clause added. |
| **medium** | The viewport is 640 to 1,023 pixels wide and at least 480 tall. A tablet held upright, a small window. New. |
| **wide** | 1,024 pixels and up. A tablet on its side, a desktop. |
| **width class** | Which of the three the viewport is in. |
| **coarse pointer** | The device's main pointer is a finger: `(pointer: coarse)`. A phone, a tablet. A laptop with a touch screen has a fine main pointer and is not one. |
| **the phone shell** | What the app shell is when narrow: the bar, the drawer, the tab switcher. |
| **the bar** | The one row at the top of the phone shell: Menu, the tab's title, the open-tabs button, More. |
| **tab switcher** | The list of every open tab. When narrow it is full-screen and replaces the tab strip; at medium width it opens as a menu from the strip's All tabs button. |
| **tab action** | A named thing a tab's view offers (Participants, LLM Inspector, Rename). Drawn as a toolbar button when wide and as a row of the More sheet when narrow. |
| **More sheet** | The sheet the bar's More button opens: search, the tab's actions, Close tab. |
| **sheet**, **screen** | The two ways a dialog presents itself in a narrow container: a sheet rises from the bottom edge; a screen covers the whole pane. |
| **full**, **limited** | A tab kind's support on a phone. *Full*: it has a designed phone layout and a row in the phone test list. *Limited*: it opens in its tablet layout stacked into one column, with a note saying it was built for a larger screen. |
| **the note** | The one-line notice above a limited surface on a phone. |
| **layer** | Anything Back should close before it does anything else: the drawer, a sheet, a screen, a dialog, a picture viewer. |

## What is wanted

- A chat on a phone that gives the conversation the screen: at 375 × 812, at least 600 pixels of messages with the keyboard down (today 287), every control reachable by a thumb, nothing shown that only matters at a desk.
- A phone shell with one row of chrome instead of three rows above the content and one below.
- Reading on a phone: a document, a character, a picture, a help page, each laid out for the width.
- Every surface usable by touch on a tablet: no control that needs hover, a drag, a right-click or a key that a touch keyboard lacks.
- The same app, not a second one. One set of components, drawn by width and pointer; no user-agent sniffing, no `/m/` routes, no separate bundle.
- Installing to the home screen on iOS and Android.
- No change for a desktop with a mouse, apart from fixes that help everyone (#705 to #709).

## Out of scope

- **A native app**, a wrapper (Capacitor, a WebView shell) or anything in an app store. The desktop shell is the only shell.
- **Offline use, a service worker, push or local notifications.** Owner's decision. The app needs the server for everything it does.
- **Designed phone layouts for authoring and administration**: Settings, the setup wizard, Pascal's Workbench, Calliope's Atelier and gallery, Search & Replace, terminals, the Scriptorium's store management, projects, the Wardrobe, Inventory and Atlas tabs, creating a character. Limited on a phone; designed for tablets in spec 4.
- **Gestures beyond three**: pinch, pan and swipe inside a picture viewer; a long press that shows a tooltip. No swipe to dismiss a sheet, no swipe between tabs or between a message's alternate replies, no pull to refresh, no edge swipe for the drawer. Each fights the browser's own gestures or a scroll, and every one of them has a button.
- **A table editor** in Document Mode. There is none on the desktop either; tables are edited as Markdown source.
- **Voice input or audio.** Nothing in the app records or plays sound today (the "voice" window is text).
- **Reaching the server.** Binding to the network, allowed host names and HTTPS are already documented in `help/network-access.md` and enforced by `checkRequestOrigin`. This set changes none of it; phase S6 adds a help page that points there.
- **A login.** A phone on the network reaches an instance with no password, as any other device does. Unchanged, and still the operator's to guard.
- **Layout variants in themes** (the roadmap's Calliope item). A theme styles the phone shell through the same hooks and tokens as everything else; it cannot rearrange it.
- **Folding the stray Tailwind `sm:` / `md:` / `lg:` classes** across the whole tree. Only the ones a phase names are converted.

## Known state (surveyed 2026-12-16)

Read from `main` at `4917323c7` (4.20.0-dev.2); the Document Mode reading view that landed later the same day (`4b9cc65e5`, #704) was read afterwards. Five read-only code surveys covered the shell and shared primitives, the Salon, characters and objects, the library and documents, and settings, studio tools and first run. A live pass on the V4test scratch instance measured the shell and four screens at 375 × 812 and at 768 × 1024 in the desktop app's browser pane (Chromium, device emulation; at 375 it reports touch points and an Android user agent, at 768 it reports a fine pointer). **Nothing here has been run on a real phone or tablet, or in Safari or Firefox**, and neither was the 4.17 narrow pass. Re-check each line before relying on it.

### Measured at 375 × 812

| Screen | Chrome above and below the content | Notes |
|---|---|---|
| Home | Page toolbar 135 px (it wraps into three rows: Menu, search, status chips), tab strip and pane switch 45 px, footer 89 px: **269 of 812** | 128 of 164 controls are smaller than 44 px in one dimension |
| A chat | Page toolbar 156 px, tab strip 45 px, footer 89 px: **290 of 812** | The message list is **287 px** tall. Under it, in a chat of several characters, a 56 px turn strip, then the composer block, 179 px: a text box 247 × 132 beside a column of Send, raise-hand and Stop. 187 of 189 controls under 44 px, 62 under 24 px. The composer's text is 14 px |
| Chats list | 269 | Cards overflow the screen (#706). 657 of 785 controls under 44 px |
| A character | 269 | The sticky header is **504 px** tall in a 543 px pane: the avatar grows to its 240 px limit and squeezes the name into a column that breaks it mid-word |
| Settings | 269 | Fourteen persona chips wrap into five rows before the search box and the first card |

With a 336 px on-screen keyboard, 476 px are visible. The 290 px of chrome and the 179 px composer leave about 7 px for messages in a one-to-one chat, and nothing in a chat that shows the turn strip.

### Measured at 768 × 1024

- A split layout restored from a desktop session is drawn as two panes of **352 px** each, both narrower than a phone. A chat in one gets the stacked row and the Tools button from its container query, and keeps its 56 px participant strip, leaving 296 px of messages. A character page in the other has a header **1,500 px** tall.
- Rail 56 px, page toolbar 60 px (one row), tab strip 56 px, footer 53 px.
- 285 of 292 controls in a chat are under 44 px.
- The composer's Open document button is absent (#707).

### What the code surveys found

Grouped by cause. Each spec repeats the lines it acts on, with files.

- **One breakpoint is the rule, and five others exist.** `NARROW_MAX_WIDTH` (639) is the only named width. Unnamed: `max-width: 640px` (`_surfaces.css`, off by one), 768 (`_settings.css` three times, `_layout.css` five times, `_disguise-salon.css`, `globals.css`, and `window.innerWidth >= 768` in `search-bar.tsx`), 1,000 (`content-width-provider.tsx`), 1,024 (`_layout.css`), 1,025 (`_chat.css`, #707). Components also use Tailwind's `sm:` / `md:` / `lg:` freely, which ask the viewport even inside a pane or a dialog.
- **Nothing asks about the pointer** except `lib/keyboard/touch-return.ts` (`(pointer: coarse)`, read when Return is pressed). No CSS rule mentions `hover` or `pointer`.
- **Safe areas resolve to zero.** `app/layout.tsx`'s `viewport` export has no `viewportFit: 'cover'`, so the three `env(safe-area-inset-bottom)` uses do nothing. There is no manifest, touch icon or `theme-color`.
- **The height follows the keyboard only when narrow.** `NarrowLayoutProvider` sets `--qt-app-height` from `visualViewport` at 639 pixels and below. iPad Safari ignores `interactive-widget=resizes-content`, so on a tablet the keyboard can cover the composer. Anything portalled to `<body>` (floating windows, toasts, the rail's sheet, dialogs outside the workspace) ignores the variable at every width. There are 62 uses of `vh` or `h-screen` in `app/` and `components/`.
- **Text fields are below 16 pixels**, so iOS Safari zooms the page when one is focused: `.qt-input`, `.qt-textarea`, `.qt-select` are 14 px; their `-sm` forms 12 px; the composer 14 px; its source textarea 13 px.
- **Controls are small.** `.qt-button-sm` is about 28 px tall, `.qt-button-icon` 32 px, `.qt-formatting-button` 28 px, a tab's close button 24 px, a queue chip about 17 px, a tile's ⋮ about 20 × 24 px.
- **Tooltips never show on touch.** `Tooltip` ignores touch pointers unless `pinnable`, and one tooltip in the tree is. `title=` appears 764 times; some carry the only copy of something: a tab's full title, an autonomous room's details, the quick-hide state, why a rail item is disabled, a persona chip's description, a file's conversion error, a memory's importance.
- **Controls in eight files appear only on hover** (`opacity-0 group-hover:opacity-100`), among them Download on a gallery picture, Copy image on a tool result, Make current and Delete on a wardrobe item's picture history, and Delete on a past Help or Console conversation (#708). Several still take a tap while invisible. Home's character card opens its popover on `mouseenter`; a tap starts a chat instead.
- **Dragging has no other way** for three things: reordering a tab, moving a tab to the other pane, and splitting the workspace (HTML5 drag-and-drop in `TabStrip` and `WorkspaceHost`; the only alternative is the `workspace.toggle-split` shortcut). The workspace divider drags by pointer events but lacks `touch-action: none`. Floating windows move by `mousedown` only and resize by CSS `resize`, which touch cannot use. Filing in the library and the item browsers is by menu, not by drag, and already works by touch.
- **Some actions exist only as a shortcut**: the shortcuts list (`?`), toggle split, next and previous tab, Open document below 1,026 px (#707), indent in the code editor, leaving a terminal (F6).
- **Dialogs float at every width.** `BaseModal` is a centred box with 16 px around it and 24 px inside: 295 px of content at 375. There is no sheet or full-screen form (the composer's Tools sheet is a one-off `:has()` rule). Footers do not wrap. Several dialogs use fixed column counts (`grid-cols-2`, `grid-cols-3`) with no breakpoint.
- **Floating windows do not fit a phone.** The Console and Help are at least 480 px wide, mail and announcement 420, Inform 720; `constrainToViewport` never goes below a window's minimum, so at 375 px the close button is off-screen.
- **Popovers place themselves by `window.innerHeight`**, which on iOS does not shrink for the keyboard: the typeahead menus (`MenuPortal`) can open under it. `RngDropdown`, `SpeakerSelector`, the emoji picker and the tag autocomplete are `absolute` with no fitting at all. `useFixedMenu` closes its menu on any window resize, which the keyboard and the URL bar both cause.
- **The chat focuses the composer** on mount and again after every reply (`SalonView.tsx`), which raises the keyboard each time on a phone.
- **Secure context.** Five client call sites call `crypto.randomUUID()` unguarded (#705); five files call `navigator.clipboard.writeText` directly with no fallback; `copyImageToClipboard` awaits a fetch before writing, which loses the user gesture in Safari.
- **Document Mode saves 30 seconds after the last keystroke** and never on `pagehide` or `visibilitychange` (#709).
- **Already right, and kept:** Home's container queries; the scenarios list (`@container`); select mode, Move to… and Upload in the library and item browsers; the storyteller board's drag (dnd-kit with a touch sensor); the diagram lightbox's pinch and pan; the Tools sheet; touch Return; the Participants overlay; `useShare` hiding Share when the browser cannot share a file.

## The rules every spec keeps

1. **Layout follows width. Controls follow the pointer.** How a screen is arranged (columns, panes, what is beside what) answers to a width. How big a control is, whether a tooltip needs a long press, whether a field is 16 pixels, whether the composer's tools sit in a sheet answer to the pointer. A tablet on its side gets the wide layout with touch controls; a narrow desktop window gets the narrow layout with mouse controls.
2. **Three width classes, one file.** `lib/layout/breakpoints.ts` names every width and every query. Code asks `useNarrowLayout()`, `useWidthClass()` or `useCoarsePointer()`. CSS writes the queries in three files, `_touch.css`, `_medium.css` and `_narrow.css`, imported last in that order. A test holds the numbers equal and holds every other stylesheet to a list of old strays that only shrinks (spec 1, F1).
3. **Inside a tab, ask the tab's width.** A workspace pane can be 352 pixels wide on a 768-pixel screen. Every tab's wrapper is the size container `qt-pane`; a view's own layout answers to `@container qt-pane`, as the chat's already answers to `qt-salon`. Only the shell asks the viewport.
4. **Layout asks the media query; behaviour asks the event.** Whether a press came from a finger is read from the event (`pointerType`), not guessed from the device, so a touch laptop behaves correctly for each press.
5. **First paint is CSS.** The server renders the wide layout and cannot know the width. Anything a phone must not flash on load is drawn in both forms and chosen by CSS, as the Menu button and the Tools button already are. Only choices that need state wait for hydration.
6. **Nothing only on hover, nothing only by drag, nothing only by key.** A control hidden until hover is visible where nothing hovers. Every drag has a control that does the same thing (WCAG 2.2, 2.5.7). Every shortcut names its on-screen equivalent in the registry.
7. **A dialog presents itself by its container.** A dialog does not decide whether it is a box, a sheet or a screen. `BaseModal` does, from the width of the pane it covers and the size the dialog already declares.
8. **Zoom is never disabled.** No `maximum-scale`, no `user-scalable=no`. The page stops zooming on focus because its fields are 16 pixels, and pinch-zoom stays available to anyone who needs it (WCAG 1.4.4).
9. **A phone is a remote client.** It is never on the server's machine. Text that tells the operator to set an environment variable or run a command says where. Nothing a phone does may depend on a secure context without a fallback, even though the owner's phone uses HTTPS: plain HTTP on a home network is a documented setup.
10. **The doors stay single.** The navigation registry is still the only list of destinations; `DEFAULT_TAB_META` the only place a tab kind is described; `useDialogPlacement` the only way a dialog reaches the DOM; `lib/share-utils.ts` the only caller of `navigator.share`; `WorkspaceAddress` the only writer of history. New decisions get new doors, listed below, each with a test.
11. **Themes keep working.** Every new class is a catalogued hook with a specimen; every new variable is in the token registry; all six bundled themes are checked at each width class in the phase that adds a surface.

### New doors

| Decision | Door | Spec |
|---|---|---|
| Is the viewport narrow, medium or wide? | `lib/layout/breakpoints.ts`; `useNarrowLayout()`, `useWidthClass()` | 1, F1 |
| Is the main pointer a finger? | `COARSE_POINTER_QUERY`; `useCoarsePointer()` | 1, F1 |
| How tall is the visible page? | `--qt-app-height`, set only by `ViewportHeightProvider` | 1, F2 |
| What attributes does a passphrase, key, URL or number field carry? | `lib/forms/field-props.ts` | 1, F3 |
| Is a control revealed on hover? | the `qt-reveal-on-hover` class | 1, F4 |
| Box, sheet or screen? | `BaseModal` (`narrowPresentation`) | 1, F5 |
| Where does a popover or menu sit, and is it a sheet? | `useFixedMenu` | 1, F5 |
| Where is a shortcut's action on screen? | `onScreen` in `lib/keyboard/shortcuts.ts` | 1, F7 |
| A client-made id | `clientUuid()` | 1, F8 |
| Copying text or a picture | `lib/clipboard-utils.ts` | 1, F8 |
| What does a tab offer in the toolbar and the More sheet? | `usePageToolbar().setActions` (`TabAction`) | 2, S1 |
| Which destinations come first in the phone's drawer? | `NAV_NARROW_FIRST` in the navigation registry | 2, S3 |
| Is a tab kind full or limited on a phone? | `narrow` in `DEFAULT_TAB_META` | 2, S4 |
| What does Back close? | `lib/navigation/back-layers.ts`, driven by `WorkspaceAddress` | 2, S5 |
| A message's actions, as a row or a sheet | the action list in `MessageActionBar` | 3, P2 |

## Support on a phone, by tab kind

`DEFAULT_TAB_META` gains `narrow: 'full' | 'limited'` (spec 2, S4). Nothing is locked out: a limited tab opens and works, with the note above it.

| Tab kind | On a phone | Where designed |
|---|---|---|
| `home` | full | 2, S4 |
| `salon-list` | full | 3, P1 |
| `salon` | full | 3, P2–P4 |
| `document`, `document-standalone` | full: opens in the reading view; light editing | 3, P5 |
| `aurora`, `character` | full: reading, starting a chat, light edits | 3, P6 |
| `photos`, `files` | full: browse, view, upload from the camera or the photo library | 3, P6 |
| `brahma` | full: it is a chat | 3, P7 |
| `scenarios`, `profile`, `about` | full: they already fit; kept so by the phone test list | 3, P7 |
| `terminal` | limited: it can be read and typed into, and gets the key bar with T6, but 80 columns do not fit | 4, T6 |
| `character-new` | limited | 4, T3 |
| `wardrobe`, `inventory`, `atlas` | limited as tabs; their dialogs inside a chat are sheets and are part of the chat (3, P4) | 4, T3 |
| `prospero`, `scriptorium`, `search-replace`, `generate-image` | limited | 4, T4 |
| `settings`, `settings-wizard` | limited | 4, T5 |
| `custom-tools`, `theme-editor`, `theme-specimens` | limited | 4, T6 |

Outside the workspace, the unlock screen is full (3, P7); first-run setup and the start-up gates are limited and must not overflow (4, T5).

## Budgets

The numbers a phase is checked against, at 375 × 812 with a coarse pointer unless it says otherwise.

| What | Today | Wanted |
|---|---|---|
| Chrome above and below the content, phone shell | 269 to 290 px | 48 px plus the safe areas |
| Message list height in a chat, keyboard down | 287 px | 600 px or more |
| Message list height, 336 px keyboard up | 7 px at most | 250 px or more |
| Composer at rest, turn strip included | 235 px | 112 px or less |
| Sideways scroll of the page or of a full tab's pane | Chats list scrolls | none |
| Controls with a hit area under 44 × 44 px (links inside running text excepted) | 187 of 189 in a chat | none |
| Text fields under 16 px | all | none |
| Controls that appear only on hover | 8 | none |
| Actions with only a drag or only a key | 3 and 6 | none |
| Chat at 768 × 1024, restored split | two 352 px panes | one pane of 712 px |

## Order of work

Each phase stands on its own: its tests, its help pages, its changelog entry. Every phase's commit carries `Refs #710`; the last carries `Fixes #710`.

1. **Foundations, F1 to F8** (spec 1). All eight help every device and most change nothing a mouse user sees. F1 comes first; F5 needs F1 and F2; the rest are independent. F4, F7 and F8 close #708, #707, #705 and #709.
2. **The phone shell, S1 to S4** (spec 2). Needs F1, F2, F5.
3. **The phone's chat, P1 to P4** (spec 3). Needs S1. P1 closes #706.
4. **Back and installing, S5 and S6** (spec 2). S5 waits on an owner decision (below).
5. **The rest of the phone, P5 to P7** (spec 3).
6. **Tablets, T1 to T6** (spec 4). Besides the foundations, T1 needs the tab switcher's list (S2) and T2 the chat's compact controls (P2, P3). If a tablet matters sooner than a phone, those two pieces are built with T1 and T2 and the tablet phases come first.

No phase touches the schema, an API route under `/api/v1/`, what a model is sent, a plugin or what a package publishes, so no hard stop in `CLAUDE.md` applies.

## What it touches

- **UI**: yes, in every phase.
- **Help pages**: `help/navigation.md`, `tabbed-workspace.md`, `chat-participants.md`, `chat-settings-composer.md`, `network-access.md`, the generated `keyboard-shortcuts.md`, and a new `help/phones-and-tablets.md` (S6). Each phase lists its own.
- **Developer docs and rules**: `docs/developer/rules/frontend.md` ("The narrow layout" grows into width classes, the pointer, the phone shell and dialog presentations), `themes.md` (the three layout stylesheets), `workflow.md` (a row for each new gate), `ADR-0001` (an amendment if S5 is built), the generated `THEME_HOOKS.md` and `THEME_TOKENS.md`.
- **Not touched**: the schema and migrations; export, import, backup and restore; `/api/v1/` routes; prompts and tools; bundled plugins; `packages/`.
- **New served files**: the web app manifest and the touch icons (S6). They pass through `handleRequest` (`server/app.ts`) like any page and must be served while the instance is locked or not yet set up.

## Tests and verification

**Unit tests** go with each door: the queries in the three layout stylesheets against `breakpoints.ts`; the hooks; `isTabShown` by width class; the exhaustive `narrow` field; the drawer's promoted ids against the registry; `onScreen` on every shortcut; the presentation `BaseModal` picks; the pure Back stack; a tab's actions drawn both ways; and grep-tests for `crypto.randomUUID(`, `navigator.clipboard`, `group-hover:opacity-100`, viewport units and width media queries, each with a baseline that only shrinks. jsdom has no layout, so no unit test measures a size.

**The measuring snippet.** Sizes are checked in a browser with the script below, pasted into the console of the page under test. A phase's manual list says which screens to run it on. A full tab kind passes when `overflow` and `sideScroll` are empty, `under44` is 0 apart from links in running text, and `fieldsUnder16` is 0.

```js
(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' }
  const name = (e) => (typeof e.className === 'string' && e.className.split(' ').find((c) => c.startsWith('qt-'))) || e.tagName
  const all = [...document.querySelectorAll('body *')].filter(vis)
  const controls = all.filter((e) => e.matches('button,a[href],[role=button],[role=tab],input,select,textarea'))
  const under = (n) => controls.filter((e) => { const r = e.getBoundingClientRect(); return r.width < n || r.height < n }).length
  const fields = all.filter((e) => e.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]),select,textarea,[contenteditable=true]'))
  return {
    viewport: `${innerWidth}x${innerHeight}`,
    overflow: [...new Set(all.filter((e) => { const r = e.getBoundingClientRect(); return r.right > innerWidth + 2 && r.left >= 0 && r.left < innerWidth }).map(name))],
    sideScroll: [...new Set(all.filter((e) => e.scrollWidth > e.clientWidth + 8 && /(auto|scroll)/.test(getComputedStyle(e).overflowX)).map(name))],
    controls: controls.length, under44: under(44), under24: under(24),
    fieldsUnder16: fields.filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16).length,
  }
})()
```

`sideScroll` lists every element that scrolls sideways on purpose as well (a code block, a formatting row, the tab strip at medium); read the names. Off-canvas elements (the closed drawer) report as overflow until the phase that moves them.

**Real devices.** Emulation is where a phase is developed, not where it is accepted. Before a phase that changes behaviour is called done it is walked on, at least:

| Device | Browser | Why |
|---|---|---|
| An iPhone | Safari, as a tab and installed to the home screen | The keyboard and `visualViewport`, focus zoom, safe areas, clipboard and share rules, the standalone window |
| An Android phone | Chrome, as a tab and installed | The Back gesture, `interactive-widget`, the install prompt |
| An iPad | Safari, upright and on its side, with and without a hardware keyboard | Medium and wide by touch; the keyboard that does not resize the layout |

Record which devices and versions in the phase's closing comment. Where the owner has no device of a kind, say so there and leave that line open; do not mark it passed from emulation.

**Bundled themes.** Each phase that adds a class or a surface checks it in all six bundled themes, light and dark where the theme has both, at the width class it targets.

## Found on the way

Five defects were filed during the survey. Each bites today, apart from any phone design, and each is fixed by the phase named.

| Issue | Defect | Fixed in |
|---|---|---|
| #705 | Over plain HTTP from another device, five client actions throw because `crypto.randomUUID` is undefined | 1, F8 |
| #706 | The Chats list's cards are wider than a phone screen | 3, P1 |
| #707 | A chat's Open document button is hidden at 1,025 px and below | 1, F7 |
| #708 | A past Help conversation is deleted with one click, from a button invisible on touch | 1, F4 |
| #709 | Document Mode does not save when the page is hidden or closed | 1, F8 |

## Decisions of record

**The owner's answers, 2026-12-16.**

1. **A phone moves around with one top bar and a tab switcher.** Menu (the drawer with every destination), the tab's title, an open-tabs button, and More. No bottom navigation bar, so a chat keeps the full height above the keyboard. Tablets keep the rail and the tab strip.
2. **A phone is a chat companion**: chatting, reading and light edits. Authoring and administration surfaces are designed for tablets and desktops only.
3. **Install only.** A manifest, icons, a standalone window, safe areas. No service worker, no offline mode, no notifications.
4. **The owner's phone reaches the instance over HTTPS** (a proxy or Tailscale Serve), so features browsers allow only over HTTPS (the share sheet, the clipboard API, Android's install prompt) may be first-class. Rule 9 still holds: each hides or falls back without it.
5. **Tablets in general are in scope** wherever they can be improved, not only small ones.
6. **What makes no sense in a phone's chat is left out on the designer's judgment** (the owner's example: the chips that say what the instance is busy doing). Where it is not obvious, ask.

**Choices made in writing this.** The owner may overrule any of them; each names the phase it must be overruled before.

| # | Choice | Reason | Before |
|---|---|---|---|
| C1 | A viewport at most 479 px tall is narrow, whatever its width, so a phone on its side keeps the phone shell | At 844 × 390 the desktop shell's toolbar, strip and footer take about 170 px of 390 | F1 |
| C2 | Zoom is never disabled; fields become 16 px on a coarse pointer instead | Accessibility; rule 8 | F3 |
| C3 | Every control's hit area is 44 × 44 px on a coarse pointer, even where it is drawn smaller | Apple's and Material's guidance; WCAG 2.2's minimum is 24, which 62 controls in a chat fail today | F3 |
| C4 | Toasts appear at the top on a phone | At the bottom they cover the composer and Send | F6 |
| C5 | Status chips, autonomous-room badges, the footer and the Console launcher are not drawn in the phone shell. Queue and room state become a dot on Menu and a section of the drawer. The footer is also not drawn on any coarse pointer | Decision 6; 89 px of footer and a 135 px toolbar are most of the chrome | S1 |
| C6 | The tab switcher lists tabs in strip order, a chat's documents and terminal under it | It matches what the same layout shows on a wider screen | S2 |
| C7 | The phone's drawer leads with New Chat, Home, Chats, Characters, Open Document and Photos; the four menus follow as sections that open in place | Decision 2; one tap instead of a drawer, then a sheet, then a row | S3 |
| C8 | Nothing is locked out on a phone. A limited surface opens with a note | The phone may be the only device to hand when a key expires or a setting blocks a chat | S4 |
| C9 | On a coarse pointer, Back closes the top layer, and from a chat's document or terminal returns to the chat. Otherwise it leaves the page as today | Android's Back gesture otherwise closes the app with a dialog open. Needs an amendment to ADR-0001, which says a traversal changes nothing | S5 |
| C10 | Message actions on a narrow chat or a coarse pointer: the alternate-reply pager and a More button on every message, Copy and Regenerate also on the latest reply, everything else in a sheet | Up to thirteen 28 px icons wrap into three rows under every message today | P2 |
| C11 | Only three gestures (Out of scope) | Each other gesture collides with scrolling or the browser's own swipe | P2 |
| C12 | On a phone the composer does not take focus when a chat opens or a reply ends | It raises the keyboard over the conversation each time | P3 |
| C13 | A document opens in the reading view on a phone | Reading is the phone's job; no keyboard rises until Edit is chosen | P5 |
| C14 | At medium width a split workspace shows one pane at a time, as it does when narrow. Side by side needs 1,024 px | Two 352 px panes at 768 are each narrower than a phone | T1 |
| C15 | On a coarse pointer the composer uses the Tools sheet and messages use the compact actions at every width | Rule 1. At 44 px the tool grid and the action row do not fit beside the content | T2 |
