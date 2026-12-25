# Mobile web interface 2 — The phone's shell

**Status:** Designed 2026-12-16. Not built. **To be re-read against the Angular app before it is started:** the file and component names below are the React app's, deleted in 5.0; [the doors in the Angular app](mobile-web-ui.md#the-doors-in-the-angular-app) gives the new ones. Tracked by #710. Part of the [mobile web interface set](mobile-web-ui.md); read its vocabulary and rules first. Needs [foundations](mobile-web-ui-foundations.md) F1, F2 and F5.

The shell is everything around a tab's content: how the operator moves between places, sees which tab is in front, reaches a screen's actions, and is told what the instance is doing. On a desktop that is the rail, the page toolbar, the tab strip and the footer. On a narrow viewport this spec replaces all four with one row, the **bar**, and three things it opens: the **drawer**, the **tab switcher** and the **More sheet**.

```text
┌──────────────────────────────┐
│ ☰  Title of the tab     ▣3 ⋯ │   the bar: Menu · title · open tabs · More
├──────────────────────────────┤
│                              │
│   the tab in front           │
│                              │
│                              │
└──────────────────────────────┘
```

## What is wanted

- At 375 × 812, 48 pixels of chrome plus the safe areas, in place of 269 to 290.
- Any destination in at most two taps from any screen; the six a phone uses most in one tap after Menu.
- Open tabs as a list to pick from, as a phone's browser shows them, with no notion of panes.
- A screen's actions as named rows, not unlabelled icons.
- The instance's background work shown as one quiet mark, with the detail a tap away.
- A clear, honest line on screens that were not designed for a phone.
- Back doing what a phone user expects.
- Quilltap on the home screen.

## Out of scope

- A bottom navigation bar (owner's decision 1).
- Swiping between tabs, an edge swipe for the drawer.
- Any tab's own content, except Home. Spec 3.
- The shell at medium width. Spec 4, T1.
- Offline use and notifications.
- Changing what the desktop's rail, toolbar, strip or footer show.

## Known state (surveyed 2026-12-16)

| Piece | Where | As it stands at narrow width |
|---|---|---|
| Layout | `components/layout/app-layout.tsx` | Rail (a drawer), `<main>` with `PageToolbar` and the scroller, `FooterWrapper` |
| Page toolbar | `components/layout/page-toolbar.tsx`, `_layout.css` | Three groups that wrap into three rows, 135 to 156 px: `NarrowMenuButton` and the tab's left content; the search icon; the room badges, queue chips and the tab's right content |
| Per-tab toolbar content | `components/workspace/tab-toolbar.tsx`, `components/providers/page-toolbar-provider.tsx` | A tab sets `leftContent`, `rightContent` (any React node) and a `search` source. `WorkspaceToolbarBridge` shows the focused tab's. Only `SalonView` sets them |
| Tab strip | `components/workspace/TabStrip.tsx`, `_workspace.css` | One scrolling row, 45 px with the pane switch; tabs 33 px tall; a close button 24 px |
| Panes | `components/workspace/WorkspaceHost.tsx`, `lib/workspace/workspace-reducer.ts` | One pane drawn; "Other pane · N tabs" switches. A chat's documents and terminal open as child tabs in the pane opposite the chat (`SalonModePanes`, `documentPaneFor`), so a phone has two panes whenever a document is open |
| Drawer | `components/layout/narrow-drawer.tsx`, `left-sidebar/` (`index.tsx`, `collapsed-nav.tsx`, `sidebar-footer.tsx`, `nav-flyout.tsx`, `nav-rail-context.tsx`, `activators.ts`) | Home, Characters, four group buttons that each open a bottom sheet of rows, then Help, Quick-hide, Settings and the profile button |
| Destinations | `lib/navigation/registry.ts` | `NAV_TOP`, `NAV_GROUPS`, `NAV_PINNED`, `NAV_PROFILE`. A grep-test forbids any other list |
| Tab words | `lib/workspace/tab-meta.ts` | `DEFAULT_TAB_META` per kind: label, house name, title, icon, help slug |
| Footer | `components/footer-wrapper.tsx` | 89 px: version, instance path (hidden below `sm`), copyright. Hidden only on the `/salon/[id]` route, which the workspace never is |
| Console launcher | `components/brahma-console/BrahmaConsoleLauncher.tsx` | A fixed 44 px button, bottom left, above every sheet |
| Status | `components/layout/queue-status-badges.tsx`, `autonomous-room-badges.tsx` | Five chips with 11 px text; room badges with detail only in `title` |
| Address and history | `components/workspace/WorkspaceAddress.tsx`, `lib/navigation/workspace-address.ts`, `docs/developer/decisions/ADR-0001-tabbed-workspace-routing.md` | `replaceState` only. A Back or Forward traversal is canonicalised and changes no tab |
| Layout storage | `lib/workspace/workspace-persistence.ts` | `localStorage`, per browser and per instance. A phone's tabs are its own |
| Install | `app/layout.tsx`, `app/icon.svg`, `public/` | No manifest, no touch icon |

## Design

### S1. The bar, tab actions and the More sheet

**The bar** is `NarrowBar` (`components/layout/narrow-bar.tsx`), rendered by `PageToolbar` beside its three groups. Both are always in the markup; `_narrow.css` draws the bar and not the groups when narrow, and the reverse otherwise (rule 5). It is 3rem tall (`--qt-narrow-bar-height`, a new token) plus `--qt-safe-top`, and holds, in order:

1. **Menu** — `NarrowMenuButton`, now an icon (a new `menu` icon name) with the accessible name "Menu". It carries the **activity dot** (below). When the tab in front is a chat's document or terminal, a **Back** button takes its place (S2).
2. **The title** — one line, ending in an ellipsis. `narrowBarTitle(tab)` in `tab-meta.ts` gives it: the tab's own title for a kind that shows one entity (a chat, a character, a document), otherwise the kind's plain `label` without the house name ("Chats", not "Chats · The Salon"). It is not a heading; the page keeps its own `<h1>`.
3. **Open tabs** — a square holding the number of open tabs across both panes; accessible name "Open tabs, 3". Opens the tab switcher (S2).
4. **More** — opens the More sheet.

Each button is 44 × 44. At 375 px that leaves about 220 px for the title.

**Tab actions.** A tab's toolbar content is arbitrary markup today, which nothing can turn into menu rows. `usePageToolbar()` gains `setActions(actions: TabAction[])`, kept per tab in `tab-toolbar.tsx`'s registry beside `left`, `right` and `search`:

```ts
export interface TabAction {
  id: string
  /** Plain words: "Participants", "LLM Inspector", "Rename". */
  label: string
  icon: IconName
  onSelect: () => void
  /** For a toggle: whether it is on. */
  pressed?: boolean
  disabled?: boolean
  /** A value shown with the action: the chat's cost, the Concierge's state. */
  detail?: ReactNode
  /** The shortcut that does the same, for the wide button's tooltip. */
  shortcut?: ShortcutId
  /** Wide toolbar: an icon button (default) or not drawn. */
  wide?: 'button' | 'hidden'
  /** More sheet: a row (default) or not drawn. */
  narrow?: 'row' | 'hidden'
}
```

One list, two drawings. The wide toolbar draws each action as an icon button in a `Tooltip` (its label, its shortcut), after the tab's `rightContent`. The More sheet draws each as a row: icon, label, `detail` at the end, a check mark when `pressed`. `SalonView`'s hand-built Participants, LLM Inspector and cost summary become actions and its `rightContent` goes away; what its breadcrumb shows beside the title (the project, the story background, the Concierge's state) is also offered as actions with `wide: 'hidden'`, since the phone's bar shows only the title. `leftContent` stays for the wide toolbar. Any view may set actions; spec 3 does for documents and the character page.

**The More sheet** (`NarrowMoreSheet`) is a `BaseModal` sheet over the focused pane. Its rows:

1. **Search** — opens `SearchDialog`, which already searches the chat in front as well as everything else through the tab's `search` source.
2. The tab's actions.
3. **Help for this page** — when the kind's `DEFAULT_TAB_META` row has a `help` slug (`openHelpTopic`).
4. **Close tab** — the same rule as the strip's close button.

**Not drawn when narrow** (choice C5), all by CSS in `_narrow.css`:

- the three toolbar groups, and with them the queue chips, the room badges and the search icon;
- the tab strip and the pane switch (`.qt-workspace-pane-chrome`);
- the footer. Its facts (the version, the instance, the copyright) are on the About page; check that page shows the version and the instance's name before removing the footer, and add them if not. `_touch.css` also hides the footer on any coarse pointer;
- the Console launcher. On a phone the Console is the `brahma` tab, reached from the drawer.

**The activity dot.** A small mark on the Menu button, drawn when any queue count is above zero or an autonomous room is running. It reads the same queries the chips and badges read (no second reader). It says only "something is going on"; the drawer says what (S3). Its accessible text is "Background work under way".

### S2. The tab switcher

`TabSwitcher` (`components/workspace/TabSwitcher.tsx`) lists every open tab. When narrow it is a screen over the whole window (a window-level surface, marked with `WINDOW_LAYER_ATTR` from `lib/ui/dialog-routing.ts`), opened by the bar's Open tabs button. At medium width the same list opens as a menu from the strip's All tabs button (spec 4, T1).

- **Rows**, one per open tab, in strip order: the left pane's tabs, then the right pane's (choice C6). A tab with a `parentTabId` (a chat's document or terminal) is listed directly under its chat, indented, wherever it sits in the panes. A row shows the kind's icon, the title on up to two lines (the full title, which the strip's `title=` attribute held), a second line naming the kind ("Chat", "Document", "Character"), and a Close button. The tab in front has `aria-current="true"` and is scrolled into view when the switcher opens.
- **Choosing a row** dispatches `SET_FOCUSED_PANE` for the tab's pane and `SET_ACTIVE` for the tab, then closes the switcher. The saved layout's shape is not changed; a phone never unsplits or merges panes. The operator sees one list.
- **Closing a row's tab** stays in the switcher. Closing the last tab leaves Home, as the reducer already ensures.
- **At the foot**: New Chat (the `new-chat` activator) and Home.
- The list is a plain list of buttons in Tab order; it needs no arrow-key handling.

**A chat's child tabs.** When the tab in front has a parent that is open, the bar shows **Back** (a chevron; accessible name "Back to" and the parent's title) where Menu was. It focuses the parent's pane and activates the parent. Menu is one Back away; Open tabs and More are still there.

Before the phase, check what happens today when a document opens from a chat on a narrow viewport: `SalonModePanes` puts it in the opposite pane, and if that pane does not take focus the operator sees nothing change. On a narrow viewport a document or terminal the operator opened (not one a character opened in passing) must come to the front. A character's `doc_open_document` should not pull the operator out of the chat; the Open tabs count rising is its sign.

`NarrowPaneSwitch` is removed: the switcher does its job when narrow, and medium width draws both panes until spec 4's T1 gives it All tabs. `isTabShown` is unchanged.

### S3. The drawer

The drawer is still the rail's `aside`, opened by Menu, closed by a choice, the scrim, Escape or Back. Its contents change when narrow (choice C7):

```text
┌────────────────────────┐
│ [ Search…            ] │
│ ＋ New Chat             │
│ Home                   │
│ Chats                  │
│ Characters             │
│ Open Document…         │
│ Photos                 │
├────────────────────────┤
│ Conversations        ▸ │   sections open in place
│ Objects              ▸ │
│ Library              ▸ │
│ Studio               ▸ │
├────────────────────────┤
│ Background work    3 ● │   opens the Tasks Queue
│ Rooms running          │   one row per room, with pause
├────────────────────────┤
│ Help                   │
│ Quick-hide             │
│ Settings               │
│ Profile · About        │
└────────────────────────┘
```

- **What comes first is in the registry.** `lib/navigation/registry.ts` gains `NAV_NARROW_FIRST`, a list of item ids: `new-chat`, `home`, `chats`, `characters`, `document-mode`, `photos`. The drawer draws those rows first, each read from its registry item as now. A test holds every id to a real item. Nothing else lists destinations.
- **The four menus open in place.** Each group is a disclosure (`aria-expanded`) that shows its rows under it, less any row already promoted. Which sections are open is remembered per browser (`usePersistentState`). The bottom sheet that `nav-flyout.tsx` draws for a group when narrow is no longer used for groups; the Quick-hide and Theme flyouts, which hold options and not destinations, stay sheets.
- **A row for a limited destination** (S4) shows a small "larger screen" mark after its label, so the operator knows before tapping.
- **Search** opens `SearchDialog`.
- **Background work** is `QueueStatusBadges` with a new `variant="list"`: the five queues by their full names with their counts, and the whole row opens the Tasks Queue (`useOpenTasksQueueAction`). **Rooms running** is `AutonomousRoomBadges` with `variant="list"`: a row per running room with its title, its state and a pause or resume button, showing as text what the badge kept in `title`. Neither section is drawn when it has nothing to show.
- **The profile button's menu** (Profile, About) is two plain rows.
- The drawer scrolls as a whole; its foot is padded by `--qt-safe-bottom` and its start by `--qt-safe-left`.

### S4. Full and limited surfaces, the note, and Home

**The field.** `TabMeta` gains `narrow: 'full' | 'limited'`, set for every kind in `DEFAULT_TAB_META` as the index's [table](mobile-web-ui.md#support-on-a-phone-by-tab-kind) says. `Record<TabKind, TabMeta>` already makes it exhaustive.

**The note.** When the viewport is narrow and the tab in front is limited, `TabView` draws `NarrowLimitedNote` above the view: one line and a dismiss button.

> This page was built for a wider window. Everything works here, though the fit is a squeeze.

(The wording is the house voice's to finish; the meaning is fixed.) It asks the viewport, not the pane: a narrow pane on a desktop shows no note. Dismissing it is remembered per browser and per kind.

**The floor for a limited surface.** It gets every foundations fix, its dialogs are sheets and screens, and it must pass three checks with the measuring snippet: no sideways scroll of the page or the pane; no control off screen; nothing under 16 px in a field. The known breaks of that floor are fixed in this phase, each a small CSS change, not a design:

| Break | Where | Fix |
|---|---|---|
| A card grid with a 550 px minimum column | `.qt-card-grid-auto`, `_layout.css` | `minmax(min(var(--qt-card-grid-auto-min, 550px), 100%), 1fr)` |
| The Workbench editor leaves no room beside its 20rem bench | `WorkbenchEditor.tsx` | The bench goes under the form in a narrow pane (`@container qt-pane`) |
| A six-step indicator 372 px wide in a 295 px card | `components/ui/WizardStepIndicator.tsx`, `AIWizardModal.tsx` | Below 28rem of its container it is "Step 2 of 6" and the step's name over a progress bar |
| A page taller than the pane | `.qt-page-container` (`min-height: 100vh`, `pt-8 pb-20`), `min-h-screen` on page roots | `min-height: 100%`; tighter padding in a narrow pane |
| Entity tabs wrap into three rows | `components/tabs/entity-tabs.tsx`, `.qt-tab-group` | `flex-wrap: nowrap` with the sideways scroll its comment already promises |
| A long unbroken command | `version-guard-gate.tsx` | `overflow-wrap: anywhere` |
| The settings page's chips | `SettingsView.tsx`, `_settings.css` | One row that scrolls sideways in a narrow pane |

**Home** is full. It already answers to its own container (`qt-homepage`). This phase:

- gives `CharacterCard` a More button under `(hover: none)` that opens the popover's content (latest chat, profile, group, progressions) as a sheet; a tap on the card still starts a chat;
- keeps the four quick actions (Chat, Auto Room, Project, Image); they wrap into two rows of two at 375 px;
- runs the measuring snippet on Home and fixes what it reports.

### S5. Back

**Waits on the owner (choice C9)** and on an amendment to ADR-0001, whose 4.17 text says a Back or Forward traversal is canonicalised and never applied.

On a phone, Back is the most used control there is: Android's gesture, iOS's edge swipe in Safari and in an installed app. Today it leaves Quilltap, or closes the installed app, whatever is open: a half-written message in a dialog goes with it.

The design keeps the address rule (the URL names the tab in front, `WorkspaceAddress` is its only writer) and adds one thing: **on a coarse pointer, Back closes the top layer.**

- **The stack.** `lib/navigation/back-layers.ts` is pure: an ordered list of `{ id, close }`, with `push`, `remove`, `top` and a subscription. A hook, `useBackLayer(open, close)`, registers a surface while it is open. Only the shells call it: `BaseModal` (so every dialog, sheet and screen), `SlideOverPanel`, `FloatingDialog` in its screen form, the drawer, the tab switcher, `FullScreenImageViewer` and the diagram lightbox. A grep-test holds the callers to that list.
- **History.** `WorkspaceAddress` subscribes. When the stack goes from empty to not, it pushes one entry with the same URL and a marker in `history.state`. When a traversal leaves that entry, it calls the top layer's `close`. That is the layer's ordinary close, so a `dirty` dialog asks "Discard changes" first. If a layer is still open afterwards (more than one was open, or the dialog kept its edits) it pushes the entry again. When the stack empties some other way (a close button, a choice), it removes its entry with `history.back()` and ignores the traversal that causes.
- **A chat's child tab.** With no layer open and a chat's document or terminal in front, Back returns to the chat, by the same one-entry mechanism (a marker of a different kind).
- **Everything else is as today.** With no layer and no child tab, a traversal is canonicalised and changes nothing; Back leaves the page.
- **A fine pointer is as today.** A desktop's Back button does not close dialogs.
- `WorkspaceAddress` stays the only file that calls `pushState`; the address chokepoint test is unchanged.

The risks to settle in the phase: a traversal arrives as the Navigation API's `navigate` event where it exists and as `popstate` where it does not, and both paths need the marker check; `history.back()` is asynchronous, so the "ignore this one" flag must be a counter; a page reloaded with the marker entry on top must drop it on load.

### S6. Installing to the home screen

**The manifest.** `app/manifest.ts` (Next.js serves it at `/manifest.webmanifest` and links it):

| Field | Value |
|---|---|
| `name`, `short_name` | `Quilltap` |
| `id`, `start_url`, `scope` | `/` |
| `display` | `standalone` |
| `background_color`, `theme_color` | The default theme's background, as static colours. The live status bar colour is F2's `theme-color` tag |
| `icons` | 192 and 512 px PNGs, and a 512 px maskable PNG with the quill inside the safe zone, under `public/icons/`, drawn from `app/icon.svg` |

`app/apple-icon.png` (180 px) for iOS, and `appleWebApp: { capable: true, title: 'Quilltap', statusBarStyle: 'default' }` in `app/layout.tsx`'s `metadata`. No service worker is registered.

**Served early.** The manifest and the icons pass through the origin gate in `handleRequest` (`server/app.ts`) like any path. They must be answered while the instance is locked and before first-run setup, as `/icon.svg` is; check what the server does with `/icon.svg` in each state and make these the same. The page's Content-Security-Policy has `default-src 'self'`, which covers a same-origin manifest.

**In the standalone window** (`(display-mode: standalone)`; `useStandaloneDisplay()` in `hooks/`):

- There is no address bar and no reload button, so the drawer gains a **Reload** row at its foot.
- The safe areas matter everywhere, including the unlock screen, first-run setup and the start-up gates: each pads by the four `--qt-safe-*` variables.
- A link that leaves Quilltap opens in the system browser, which is what the platform does with `target="_blank"`; check that `WorkspaceLinkInterceptor` leaves outside links alone.
- Downloads: F8's rule (prefer the share sheet on iOS) applies.
- If the server cannot be reached, the window shows the browser's own error page. That is accepted; there is no offline page.

**What the browsers need.** iOS installs from Safari's share menu (**Add to Home Screen**) and honours the manifest's `display`. Android Chrome offers **Install app** for a page with a valid manifest served over HTTPS; **Add to Home screen** is the fallback. Check on an Android phone whether Chrome offers Install without a service worker; if it does not, the help page documents the fallback, and the answer is recorded here.

**Help.** A new page, `help/phones-and-tablets.md`, in the plain help voice: how a phone reaches the instance (a link to `network-access.md`, and that HTTPS is needed for installing on Android, sharing and copying pictures), installing on iOS and on Android, what a phone shows and what it leaves to a larger screen, the bar, the drawer, the tab switcher, Return on a touch keyboard, the three gestures. It needs a `url` and an In-Chat Navigation section, and a row in `DEFAULT_TAB_META`'s help slugs only if a page links to it.

## What it touches

UI. Help: `help/navigation.md` (the drawer's new shape, the bar), `help/tabbed-workspace.md` (the tab switcher, Back), `help/phones-and-tablets.md` (new), `help/homepage.md` if it describes the character card's popover. Developer docs: `frontend.md` (the phone shell, tab actions, the `narrow` field, Back layers), `themes.md`, `GLOSSARY.md` if it lists shell parts, `ADR-0001` (S5), `update-documentation.md` (the new help page). New theme hooks, each with a specimen: `qt-narrow-bar`, `qt-narrow-bar-title`, `qt-narrow-bar-button`, `qt-narrow-bar-count`, `qt-narrow-activity-dot`, `qt-tab-switcher`, `qt-tab-switcher-row`, `qt-narrow-more-sheet`, `qt-narrow-drawer-section`, `qt-narrow-limited-note`. Hooks removed with their specimens: `qt-narrow-pane-switch`. New token: `--qt-narrow-bar-height`. New icon name: `menu` (permanent once a theme can target it). Run `generate:theme-variables`, `generate:theme-hooks-doc`, `generate:theme-styled-by`, `generate:icon-css`.

## Phases

| Phase | What lands | Needs |
|---|---|---|
| S1 | `NarrowBar`, `narrowBarTitle`, `TabAction` and `setActions`, the wide toolbar drawing actions, `SalonView` moved onto them, the More sheet, the toolbar groups, footer and launcher not drawn when narrow, the activity dot | F1, F2, F5 |
| S2 | The tab switcher, Back to a chat from its child tab, the strip and pane switch not drawn when narrow, the operator's own document coming to the front | S1 |
| S3 | `NAV_NARROW_FIRST`, the drawer's sections, the two `variant="list"` status sections, the limited mark | S1 |
| S4 | The `narrow` field, the note, the floor fixes, Home | S1; F3, F4 for Home's card |
| S5 | Back layers and the history entry; the ADR amendment | S2; the owner's go-ahead |
| S6 | The manifest, the icons, the standalone adjustments, `help/phones-and-tablets.md` | F2; S3 for the Reload row |

S1 to S4 change behaviour only on a narrow viewport, except that `SalonView`'s toolbar buttons are redrawn from actions at every width and must look the same. S5 changes behaviour on every coarse pointer. S6 adds files and changes nothing in a browser tab.

## Tests and verification

**Unit.**

- S1: `narrowBarTitle` for an entity tab and a destination tab. `setActions` reaches the bridge; the wide toolbar and the More sheet draw the same list; a `pressed` action shows its state in both; `wide: 'hidden'` and `narrow: 'hidden'` are honoured. `SalonView` sets Participants, LLM Inspector and the cost as actions. The More sheet's Close tab follows the strip's rule.
- S2: the switcher lists both panes' tabs in order with children under parents; choosing a right-pane tab dispatches `SET_FOCUSED_PANE` then `SET_ACTIVE`; the layout's panes are unchanged afterwards (extends `workspace-host-keepalive.test.tsx`: the other pane's Salon stays mounted). The bar shows Back only when the parent is open.
- S3: every id in `NAV_NARROW_FIRST` is a registry item; the drawer draws promoted rows once (not again inside their group); a section's open state persists; the list variants show the full queue names and a room's state as text.
- S4: every `TabKind` has `narrow`; the note shows for a limited kind when narrow and not when wide; dismissal is per kind.
- S5: the pure stack (push, remove, top, order). `WorkspaceAddress` with a mocked history: one entry for any number of layers; a traversal closes the top layer; a refused close re-pushes; emptying the stack by a button removes the entry and the resulting traversal is ignored; no entry on a fine pointer.
- S6: the manifest route returns the fields above; the proxy lets the manifest and icons through when locked and before setup.

**By hand**, at 375 × 812 and 812 × 375 on V4test, then on the phones in the index:

- [ ] The bar is the only chrome: no toolbar rows, no strip, no footer, no launcher. Home's content starts 48 px from the top (plus the safe area).
- [ ] A long chat title ends in an ellipsis; the three buttons stay their size.
- [ ] More in a chat: Search, Participants, LLM Inspector, the cost, the project, the story background, the Concierge's state, Help, Close tab. Each does what the desktop button does.
- [ ] The same chat on a desktop: the toolbar looks as it did before S1.
- [ ] Open five tabs and a document from a chat. The switcher lists six rows, the document under its chat. Choose each; close two; the count on the bar follows.
- [ ] From the document, Back in the bar returns to the chat.
- [ ] Menu: New Chat, Home, Chats, Characters, Open Document and Photos each open in one tap. A section opens in place and stays open next time.
- [ ] Start an image generation: the dot appears on Menu; the drawer's Background work row shows the count and opens the Tasks Queue.
- [ ] Settings shows the note; dismiss it; it stays dismissed; Wardrobe still shows its own.
- [ ] Every limited kind passes the floor with the measuring snippet.
- [ ] (S5) Android: with a dialog open, the Back gesture closes it and Quilltap stays open. With a dirty dialog it asks. With the drawer, the switcher, a picture viewer: each closes. From a document: back to the chat. With nothing open: it leaves, as before.
- [ ] (S5) Desktop: the Back button behaves as before.
- [ ] (S6) Install on an iPhone and an Android phone. The icon is the quill; the window has no browser chrome; nothing sits under the notch or the home indicator; the status bar follows the theme; Reload is in the drawer; the unlock screen fits. An outside link opens the system browser.
- [ ] All six bundled themes: the bar, the drawer, the switcher and the More sheet, light and dark.

## Open questions

- **Back (C9).** Whether to build S5 at all, and whether closing layers is enough or the operator also expects Back to step through the tabs they visited. This spec stops at layers and the chat's child tabs because a tab history would have to be reconciled with tabs that close.
- Does the About page already show the version and the instance? (S1.)
- What does a narrow viewport do today when the operator opens a document from a chat? (S2.)
- Does Android Chrome offer Install without a service worker? (S6.)

## Decisions of record

The owner's answers and the numbered choices are in the [index](mobile-web-ui.md#decisions-of-record). Decision 1 is this spec's shape. Choices C5 to C9 are decided by its phases.
