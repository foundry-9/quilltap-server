# Mobile web interface 1 — Foundations: what every touch device needs

**Status:** Designed 2026-12-16. Not built. **To be re-read against the Angular app before it is started:** the file and component names below are the React app's, deleted in 5.0; [the doors in the Angular app](mobile-web-ui.md#the-doors-in-the-angular-app) gives the new ones. Tracked by #710. Part of the [mobile web interface set](mobile-web-ui.md); read its vocabulary and rules first.

This spec holds the changes that are not about any one screen. They make the shared pieces (the breakpoints, the viewport, buttons, fields, tooltips, dialogs, menus, floating windows, toasts) right for a finger and for a small screen, so that the phone shell (spec 2), the phone's screens (spec 3) and the tablet pass (spec 4) are each about layout and not about re-fixing the same primitives.

Most of it changes nothing for a mouse on a desktop. Where a phase does change desktop behaviour, it says so.

## What is wanted

- One place that names every width and the pointer question, and three stylesheets that use them.
- The page as tall as what is visible, on every touch device, with safe areas that work.
- Controls a finger can hit and fields that do not zoom the page.
- No control that needs hover.
- Dialogs, menus and popovers that fit the pane they are in and the keyboard under them.
- Floating windows and toasts that fit a phone.
- A control for everything that today needs a drag or a key.
- Nothing that breaks outside a secure context, and no edit lost when the page is hidden.

## Out of scope

- Any screen's own layout. Specs 2 to 4.
- Replacing the 764 `title=` attributes. F4 fixes the ones that carry the only copy of something and sets the rule for new code.
- Converting every Tailwind `sm:` / `md:` / `lg:` class. F1 sets the rule; later phases convert the ones they name.
- Swipe to dismiss a sheet.

## Known state (surveyed 2026-12-16)

The index's [survey](mobile-web-ui.md#known-state-surveyed-2026-12-16) has the summary. The files each phase starts from:

| Piece | Where | As it stands |
|---|---|---|
| The breakpoint | `lib/layout/breakpoints.ts`, `hooks/useNarrowLayout.ts`, `app/styles/qt-components/_narrow.css`, `__tests__/unit/styles/narrow-breakpoint.test.ts` | One width, 639. The test fails on any other width in `_narrow.css`; it does not look at other files |
| Stray widths | `_surfaces.css` (640), `_settings.css`, `_layout.css`, `_disguise-salon.css`, `globals.css` (768), `_layout.css` (1,024), `_chat.css` (1,025); `search-bar.tsx` (`innerWidth >= 768`), `content-width-provider.tsx` (1,000) | Unnamed |
| The viewport | `app/layout.tsx` | `width`, `initialScale`, `interactiveWidget: 'resizes-content'`. No `viewportFit`, no theme colour |
| The height | `NarrowLayoutProvider` in `useNarrowLayout.ts`; `.qt-app-layout` in `_layout.css` (`h-screen`) and `_narrow.css` | `--qt-app-height` from `visualViewport.height`, only while narrow. It ignores `visualViewport.offsetTop` |
| Buttons and fields | `app/styles/qt-components/_interactive.css`, `_chat.css`, `_workspace.css`, `_variables.css` | Sizes in the index's survey |
| Tooltip | `components/ui/Tooltip.tsx` | Touch pointers ignored unless `pinnable` |
| Click outside | `hooks/useClickOutside.ts` | Listens for `mousedown` |
| Dialog shell | `components/ui/BaseModal.tsx`, `_surfaces.css` (`.qt-dialog*`), `components/workspace/pane-dialog-layer.tsx` | A centred box. The pane's dialog host is already a size container |
| Slide-over | `components/ui/SlideOverPanel.tsx` | `min(480px, 85cqw)`; full width when narrow |
| Fixed menus | `hooks/useFixedMenu.ts`, `components/item-browser/ItemActionMenu.tsx` | Fitted to the viewport; closes on any `resize` |
| Typeahead menus | `components/chat/lexical/typeahead/MenuPortal.tsx` | Flips by `window.innerHeight` |
| Unfitted popovers | `RngDropdown.tsx`, `SpeakerSelector.tsx`, `CharPickerPanel.tsx`, `components/tags/tag-editor.tsx`, `components/brahma-console/ModelPicker.tsx`, `components/ui/DeleteConfirmPopover.tsx` | `absolute`, no fitting |
| Floating windows | `components/ui/FloatingDialog.tsx`, `_surfaces.css` | Mouse drag, CSS `resize`, a minimum size that beats the viewport |
| Toasts | `lib/toast.tsx` | Fixed bottom right, `max-width: 400px`, no left limit |
| Tab drag | `components/workspace/TabStrip.tsx`, `WorkspaceHost.tsx`, `WorkspaceDivider.tsx` | HTML5 drag-and-drop; the divider by pointer events |
| Shortcuts | `lib/keyboard/shortcuts.ts`, `__tests__/unit/lib/keyboard/shortcuts-registry.test.ts` | No record of where an action is on screen |
| Ids, clipboard, downloads | the five call sites in #705; `hooks/useCopyToClipboard.ts`, `lib/clipboard-utils.ts`, `lib/download-utils.ts` | See F8 |
| The document saver | `components/chat/hooks/document-saver.ts` | #709 |

## Design

### F1. Width classes and the pointer

**The constants.** `lib/layout/breakpoints.ts` becomes the home of every layout question:

```ts
export const NARROW_MAX_WIDTH = 639          // unchanged
export const SHORT_MAX_HEIGHT = 479          // new: a phone on its side
export const MEDIUM_MAX_WIDTH = 1023         // new

export const NARROW_MEDIA_QUERY = '(max-width: 639px), (max-height: 479px)'
export const MEDIUM_MEDIA_QUERY = '(min-width: 640px) and (max-width: 1023px) and (min-height: 480px)'
export const WIDE_MEDIA_QUERY   = '(min-width: 1024px) and (min-height: 480px)'
export const COARSE_POINTER_QUERY = '(pointer: coarse)'
export const NO_HOVER_QUERY = '(hover: none)'

export type WidthClass = 'narrow' | 'medium' | 'wide'
```

The three width queries are exclusive and cover every viewport. Narrow gains the height clause (choice C1): a phone on its side is 667 to 956 pixels wide and 320 to 440 tall, and is narrow.

**The hooks**, all `useSyncExternalStore` over `matchMedia` as `useNarrowLayout()` is today:

- `useNarrowLayout(): boolean` — unchanged in meaning, now reading the two-clause query. Server snapshot `false`.
- `useWidthClass(): WidthClass` — new, in `hooks/useWidthClass.ts`. Server snapshot `'wide'`.
- `useCoarsePointer(): boolean` — new, in `hooks/useCoarsePointer.ts`. Server snapshot `false`. `lib/keyboard/touch-return.ts` reads `COARSE_POINTER_QUERY` from the constants instead of its own string.

**The stylesheets.** Three files under `app/styles/qt-components/`, imported last from `_index.css` in this order, so each wins its ties over the one before:

1. `_touch.css` — everything keyed to `@media (pointer: coarse)` or `@media (hover: none)`.
2. `_medium.css` — `@media (min-width: 640px) and (max-width: 1023px) and (min-height: 480px)`.
3. `_narrow.css` — `@media (max-width: 639px), (max-height: 479px)` for the shell, and the container queries below.

**Container queries.** Rule 3 of the index: inside a tab, ask the tab's width. `TabView`'s wrapper (`.qt-tab-pane`) declares `container: qt-pane / inline-size`. `_narrow.css` may then write `@container qt-pane (max-width: 639px)` beside the existing `@container qt-salon (max-width: 639px)`; the pane's dialog host (`.qt-pane-dialog-host`), already a size container, is named `qt-dialogs` for F5. A size container is the containing block of any `position: fixed` descendant (`themes.md` records this for `.qt-chat-layout`), so before declaring it, grep the views for `fixed` and confirm each such element is portalled; the pane dialog layer already takes every dialog out.

Tailwind's `sm:`, `md:` and `lg:` ask the viewport. From this phase on, a component that renders inside a workspace pane or a dialog uses the container variants (`@md:` and so on, with its container named) for its own columns. Existing uses are converted by the phase that lays out their surface, not here.

**The test.** `narrow-breakpoint.test.ts` becomes `layout-queries.test.ts`:

- Every width or height in the three files is one of the constants; each file uses only its own media query; a container query names `qt-salon`, `qt-pane` or `qt-dialogs`.
- The three files are imported last, in order.
- No other file under `app/styles/` or `app/globals.css` contains a width or height media query, except those on a baseline list (the strays in the table above, each with its line's reason). The list only shrinks; a stale entry fails.
- No file under `app/`, `components/`, `hooks/` or `lib/` outside `lib/layout/` and the three hooks calls `matchMedia` with a width, or compares `window.innerWidth` to a number, except a baseline (`search-bar.tsx`, `content-width-provider.tsx`), which only shrinks.

**Neutral.** The only behaviour change is that a viewport under 480 pixels tall becomes narrow.

### F2. The viewport, safe areas and the height

**The viewport export** gains `viewportFit: 'cover'`. It does not gain `maximumScale` or `userScalable` (rule 8).

**Safe areas.** `_base.css` declares, on `:root`:

```css
--qt-safe-top: env(safe-area-inset-top, 0px);
--qt-safe-right: env(safe-area-inset-right, 0px);
--qt-safe-bottom: env(safe-area-inset-bottom, 0px);
--qt-safe-left: env(safe-area-inset-left, 0px);
```

They are not theme tokens (a theme has no business changing them) and are set nowhere else. The shell pads with them: `.qt-app-layout` on the left and right (a phone on its side, a notch), the top bar or page toolbar at the top, and whatever sits at the bottom of a pane (the composer, a sheet, a sticky footer) at the bottom. The three existing `env()` uses switch to the variables.

**The theme colour.** `<meta name="theme-color">` tints the browser's or the installed app's status bar. It follows the active theme: the theme provider writes it from the resolved `--color-background` whenever the theme, its mode or a preview changes. One writer; a test holds the tag to that file.

**The height.** `NarrowLayoutProvider` becomes `ViewportHeightProvider` (same file, same mount in `app-layout.tsx`):

- It runs while the viewport is narrow **or the pointer is coarse**, so a tablet's keyboard shrinks the layout too.
- It sets `--qt-app-height` to `visualViewport.height` on `resize`, as now, and also listens to `visualViewport`'s `scroll`. When the browser has scrolled the layout viewport to reveal a focused field (`offsetTop > 0`, which iOS Safari does even when the page fits), it scrolls the window back to the top, so the shell's top bar cannot slide off screen.
- It removes the property when neither condition holds.

`.qt-app-layout` is `height: var(--qt-app-height, 100dvh)` at every width (today `h-screen` when wide). Nothing changes on a desktop: the property is absent and `100dvh` equals `100vh`.

**Surfaces on `<body>`.** A second variable, `--qt-visible-height: var(--qt-app-height, 100dvh)`, declared on `:root`, is what body-level surfaces size by: the dialog overlay outside the workspace, floating windows (F6), toasts, the rail's sheet (`70vh` today), the lightboxes. In CSS, `vh` and Tailwind's `h-screen` / `min-h-screen` / `max-h-[…vh]` are replaced by it as each surface is touched. `scripts/check-viewport-units.mjs`, added to the `npm run lint` chain, fails on a `vh` unit or an `h-screen` family class in `app/` or `components/` outside a baseline of today's 62, which only shrinks (`cqh` and `dvh` are allowed).

**Scrolling basics**, in `_touch.css` and `_base.css`:

- `html, body { overscroll-behavior: none }`: the page never scrolls, so it must not rubber-band or pull to refresh. The shell's scrollers (`.qt-app-scroll`, `.qt-chat-messages`, dialog bodies, the drawer) get `overscroll-behavior: contain`.
- `-webkit-text-size-adjust: 100%` on `html`, so iOS does not inflate text when the phone turns.
- On a coarse pointer, `touch-action: manipulation` on buttons, links and tabs (no double-tap zoom delay), and `-webkit-tap-highlight-color: transparent` with an `:active` state on the button primitives in its place.
- `.qt-chat-layout::before` uses `background-attachment: fixed` for the story background; on a coarse pointer it is `scroll` (iOS Safari repaints a fixed background badly). Check the picture still covers the pane.

**Changes behaviour** only on touch devices.

### F3. Touch targets and text fields

**Targets.** A new token, `--qt-touch-target`, defaults to `2.75rem` (44 px) in the token registry, so a theme may raise it. It is used only inside `@media (pointer: coarse)`, and always as `max(2.75rem, var(--qt-touch-target))`, so a theme cannot lower it. There `_touch.css` gives every control primitive a hit area of at least that size, in one of two ways:

- **Grow the box** where the row has room: `min-height` (and for icon-only buttons `min-width`) of `var(--qt-touch-target)` on `.qt-button`, `.qt-button-sm`, `.qt-button-icon`, `.qt-tab`, `.qt-tab-select`, `.qt-collapsed-nav-button`, `.qt-left-sidebar-item`, `.qt-chat-toolbar-button`, `.qt-composer-gutter-button`, `.qt-formatting-button`, `.qt-doc-header-button`, the segmented options of `SegmentedRadioGroup`, the rows of `ItemActionMenu` and of the rail's flyouts, `.qt-select`, `.qt-input`.
- **Grow the hit area only** where growing the box would break a dense row: a `::after` that extends the pressable area to the target size around a control drawn smaller. For a tab's close button, a dialog's close button, a toast's close button, a chip's remove ✕, a checkbox and a radio (through their label), the queue chips, the tile ⋮ of `DocumentTile` and `ItemFolderRow`. Adjacent hit areas must not overlap; where two would, the row gets a gap.

Hand-sized buttons that bypass the primitives (`p-1`, `p-1.5`, `p-0.5` with a 14 to 16 px icon, found in `TaskItem.tsx`, `SalonView.tsx`'s toolbar buttons, `autonomous-room-badges.tsx`, `HelpChatDialog.tsx`, the Workbench's remove buttons) move to `qt-button-icon` in the phase that lays out their surface. Links inside running text are exempt (WCAG's inline exception).

**Fields.** Under a coarse pointer, `_touch.css` sets `font-size: 1rem` on `.qt-input`, `.qt-textarea`, `.qt-select`, their `-sm` forms, `.qt-chat-composer-input`, `.qt-source-mode-textarea`, the code editor's content, and any `[contenteditable="true"]` inside the app. Fields that set their own smaller size with `text-xs` or `qt-text-xs` on the element (the theme editor's token fields, the Proving Bench, `RngDropdown`'s numbers, the participant card's selects) drop those classes for the primitive's size.

**What a field tells the keyboard.** `lib/forms/field-props.ts` exports one function per kind of field, each returning the attributes that kind should carry, to spread onto an `<input>`:

| Function | Attributes |
|---|---|
| `passphraseField('current' \| 'new')` | `type="password"`, `autoComplete="current-password"` or `"new-password"`, `autoCapitalize="none"`, `autoCorrect="off"`, `spellCheck={false}`, `enterKeyHint="go"` |
| `secretField()` (an API key, a token) | `type="password"`, `autoComplete="off"`, `autoCapitalize="none"`, `autoCorrect="off"`, `spellCheck={false}` |
| `urlField()` | `type="url"`, `inputMode="url"`, `autoCapitalize="none"`, `autoCorrect="off"`, `spellCheck={false}` |
| `integerField()`, `decimalField()` | `inputMode="numeric"` or `"decimal"`, `autoComplete="off"` |
| `identifierField()` (a model id, a host name, a file name) | `autoCapitalize="none"`, `autoCorrect="off"`, `spellCheck={false}` |
| `searchField()` | `type="search"`, `enterKeyHint="search"`, `autoCapitalize="none"`, `autoCorrect="off"` |

This phase applies them to the fields a phone meets first: the unlock and setup passphrases (each wrapped in a `<form>` so the keyboard's Go submits and a password manager can fill), `ApiKeyModal` and `ApiKeyEntryStep`, the profile editor's base URL and model, the search boxes. Other fields adopt them with their surface. The composer's editable gets `enterKeyHint`: `enter` when Return adds a line, `send` when it sends (`TouchReturnProvider` knows which).

**Changes behaviour** only on a coarse pointer. Themes: check the six bundled themes' density choices still read well at the larger sizes.

### F4. Hover (fixes #708)

**No control is revealed by hover alone.** A class, `qt-reveal-on-hover`, in `_utilities.css`:

```css
@media (hover: hover) {
  .qt-reveal-on-hover { opacity: 0; transition: opacity 150ms; }
  .group:hover .qt-reveal-on-hover,
  .group:focus-within .qt-reveal-on-hover,
  .qt-reveal-on-hover:focus-visible { opacity: 1; }
}
```

Where nothing hovers, the control is simply visible. The eight files that use the pattern move to it: `GalleryImage.tsx`, `PhotoGalleryModal.tsx`, `GenerationAttemptLog.tsx`, `WardrobeItemImageSection.tsx`, `ToolMessage.tsx` (Copy image), `HelpChatDialog.tsx`, `BrahmaConsolePanel.tsx`, and the project page's `CharactersCard.tsx` (whose button is dimmed, not hidden, and only needs the class). A grep-test fails on `group-hover:opacity-100` (and the `group-hover/…` forms) in `app/` or `components/`; the baseline is empty when the phase ends.

`HelpChatDialog`'s delete also gains a confirmation through `DeleteConfirmPopover` (`confirmLabel="Delete conversation"`) and an `aria-label`; the Console's past-chat delete gets the same. That closes #708.

**Tooltips on touch.** `Tooltip` shows its bubble on a long press (500 ms without moving more than 10 px) when the pointer is a finger, keeps it for two seconds after release or until the next press elsewhere, and suppresses the click that the release would otherwise send. Buttons carry `-webkit-touch-callout: none` and `user-select: none` on a coarse pointer so the press does not start a text selection. `pinnable` tooltips keep their tap behaviour. The decision is made from the event's `pointerType` (rule 4).

**`title=` is not a tooltip.** From this phase: an icon-only button has an `aria-label` and a `Tooltip`; `title` is never the only place a fact is shown. The sites where it is today are fixed with their surfaces; the shared ones are fixed here:

- a tab's full title: the tab switcher shows it (spec 2); the strip's `title` stays as a mouse convenience;
- the quick-hide state: the rail's button shows a visible mark (an icon change and a text label in the drawer);
- why a rail item is disabled: its row in the drawer shows the reason as a second line;
- a queue chip's meaning: full names in the drawer's activity section (spec 2) and in the chip's `Tooltip`.

**Popovers that open on hover** must have another way in. Home's `CharacterCard` gets a small More button at its corner under `(hover: none)` that opens the same content as a sheet (spec 2, S4).

**Listeners.** `useClickOutside` listens for `pointerdown` instead of `mousedown`. `useFixedMenu` closes on `resize` only when the width changed or the orientation did, not when the height alone changed (the keyboard, the URL bar). The toast region's hold-while-hovered uses `pointerenter` and `pointerleave` and counts only `pointerType === 'mouse'`; a finger holds a toast only while it is down on it.

### F5. How a dialog presents itself

**Three presentations.** `BaseModal` draws a dialog as:

- a **box**, centred, as today, when the container it covers is wider than 639 pixels;
- a **sheet** when the container is narrow and the dialog is small: full width, rising from the bottom edge, top corners rounded, at most 90% of the container's height, its body scrolling, its bottom padded by `--qt-safe-bottom`;
- a **screen** when the container is narrow and the dialog is large: the whole container, a header row with the close button at the start, the title, and room at the end for one primary action; the body scrolls; the footer is fixed at the bottom.

The container is the pane's dialog host inside the workspace (`@container qt-dialogs (max-width: 639px)`) and the viewport outside it (the narrow media query). So a dialog over a 480-pixel pane on a tablet on its side is a sheet or a screen too.

**Which one** comes from the `maxWidth` the dialog already passes, with no change to call sites: `sm`, `md` and `lg` are sheets; `xl` to `5xl`, `wide` and `full` are screens; `WizardModal` is a screen; `role="alertdialog"` and the imperative helpers (`showConfirmation`, `showAlert`, `showPrompt`) are sheets. A dialog overrides with `narrowPresentation="sheet" | "screen"`. The composer's Tools sheet passes `narrowPresentation="sheet"` and loses its `:has()` rule. `BaseModal` writes the choice as `data-narrow="sheet|screen"` on `.qt-dialog`; the CSS is in `_narrow.css`.

**The parts.**

- The close button is in the header's first position on a screen and its last on a sheet and a box; its hit area is the touch target.
- `.qt-dialog-footer` wraps (`flex-wrap: wrap`). In a sheet with three or more buttons, each takes a full row, the primary last. `DestructiveActions` keeps its order and its focus on Cancel.
- Body padding is 1rem in a sheet or a screen (1.5rem in a box).
- A focused field is kept in view: fields in a dialog body get `scroll-margin-block: 5rem`, and the overlay is `height: var(--qt-visible-height)` so the footer rides above the keyboard.
- The `dirty` guard, focus trap, stack and standing down in a hidden tab are unchanged.

**The slide-over.** `SlideOverPanel` is already full width when narrow. Its test changes from the viewport to its container (the pane), so a slide-over in a narrow pane on a wide screen is full width too. Its close button gets the touch target and its foot the safe area.

**Inline confirmation.** `DeleteConfirmPopover` is `absolute` under its button with no fitting. In a narrow container it is drawn as a sheet through `useDialogPlacement` (same component, same `confirmLabel`); elsewhere it is positioned by `useFixedMenu` so it cannot leave the viewport or be clipped by a scroller.

**Menus and popovers have one positioner.** `useFixedMenu` gains:

- fitting to the **visual** viewport: `visualViewport.height`, `offsetTop` and `offsetLeft` where present, so nothing opens under a keyboard;
- a `sheet` result when the viewport is narrow: the caller draws the same items as a sheet (rows the height of the touch target, a title, a Cancel row) through `useDialogPlacement`.

`ItemActionMenu` already uses it and gets the sheet for free. `RngDropdown`, `SpeakerSelector`, `CharPickerPanel` (emoji and symbols), `ModelPicker`, the model selector's dropdown, and the tag editor's autocomplete move onto it. The typeahead menus keep `MenuPortal` (Lexical owns their anchor) but take their viewport from the same helper, `visibleViewportRect()` in `lib/layout/visible-viewport.ts`, which `useFixedMenu` also calls. A grep-test fails on `window.innerHeight` or `window.innerWidth` in `components/` and `hooks/` outside that helper and a baseline that only shrinks.

**Fixed column counts in dialogs.** A dialog body is narrow more often than a page is. The unconditional `grid-cols-2` and `grid-cols-3` inside dialogs (`ProfileEditorShell`, `ConnectionProfileFields`, `image-generation-dialog`, `ProgressionEditorModal`, `PronounsField`, `TaskDetails`, `AIImportWizard`, `roleplay-templates`) become one column in a narrow dialog. They are converted with their surfaces (specs 3 and 4); this phase adds the utility they use, `qt-form-grid-2` and `qt-form-grid-3`, which collapse under `@container (max-width: 30rem)` of the dialog body.

**Changes behaviour**: dialogs in a narrow container look different. Boxes on a desktop are untouched.

### F6. Floating windows and toasts

**`FloatingDialog`**:

- **Narrow viewport:** drawn as a screen (the F5 form, on `<body>`), with no drag, no resize and nothing saved to its `storageKey`.
- **Otherwise:** it moves by pointer events on its header (`pointerdown` with capture, `touch-action: none` on the header) and resizes by a visible corner handle with pointer events in place of CSS `resize`. Both have keyboard equivalents: with the header focused, arrow keys move it by 16 px; with the handle focused, arrow keys resize it. `constrainToViewport` uses `visibleViewportRect()`, lets a window be smaller than its `minWidth` / `minHeight` when the viewport is, and runs again on `visualViewport` `resize` (a rotation, a keyboard), so a window is never left with its close button off screen.

The Console's launcher and the Console window are not drawn in the phone shell (spec 2, S1); the Console is a tab there.

**Toasts** (`lib/toast.tsx`):

- Wide and medium: bottom right as now, with `max-width: min(400px, 100vw - 2rem)` and the safe-area insets added to its offsets.
- Narrow: at the top, under the bar, full width less 0.75rem each side (choice C4), newest at the top.
- The close button's hit area is the touch target. The hold rule is F4's.

### F7. Nothing only by drag, nothing only by key (fixes #707)

**Drags.**

| Drag today | The control added |
|---|---|
| Reorder a tab in its strip | With a tab focused, `Alt+Shift+ArrowLeft` / `ArrowRight` move it (two new registry entries that answer only while a tab has focus; check them against the reserved list in `shortcuts-registry.test.ts` first). The tab menu (below) has **Move left** and **Move right** |
| Move a tab to the other pane | **Move to other pane** in the tab menu |
| Split the workspace by dropping a tab on the pane's edge | **Split with this tab** in the tab menu (it moves the tab into a new right pane). `workspace.toggle-split` stays |
| Drag the workspace divider | Unchanged (arrow keys exist). On a coarse pointer the divider's hit area is 24 px wide and it has `touch-action: none` |
| Resize the chat's participant column | Pointer events in place of mouse events in `ChatSidebar`; arrow keys exist |
| Move or resize a floating window | F6 |

**The tab menu** is a small menu on each tab: opened by a ▾ button that appears on the active tab (always on a coarse pointer, on hover or focus otherwise), by `Shift+F10` or the Menu key on a focused tab, and by a long press on any tab. Its items: Close, Close other tabs, Move left, Move right, Move to other pane, Split with this tab, Unsplit. It is an `ItemActionMenu`-style list through `useFixedMenu`. The empty pane's hint "Drag a tab across" gains "or use a tab's menu". The reducer already has `MOVE_TAB` and `UNSPLIT`; nothing new is needed there.

The storyteller board (dnd-kit, with a touch sensor and keyboard sensor) and the profile list (pointer and keyboard sensors) already comply.

**Keys.** Every entry in `lib/keyboard/shortcuts.ts` gains a required `onScreen: string`: a short phrase saying where the same action is without a keyboard ("the tab's menu", "Help → Keyboard shortcuts", "the composer's toolbar"). The registry test fails on an entry without one, and the shortcuts dialog and the generated help page show it. Filling it in finds the gaps, which this phase closes:

- `shortcuts.show`: a **Keyboard shortcuts** row in the Help window.
- `workspace.toggle-split`, `workspace.next-tab`, `workspace.prev-tab`, `workspace.go-to-tab`: the tab menu; the tab strip; on a phone the tab switcher.
- `salon.toggle-document`: the composer's Open document button at every width. The rule in `_chat.css` that hides `.qt-doc-open-button` at 1,025 px and below is deleted (#707); its reason, no room for a split pane, went with the tabbed workspace.
- The code editor's Tab and Shift+Tab: **Indent** and **Outdent** buttons in its toolbar on a coarse pointer.
- The terminal's F6: a **Leave terminal** button in its header (spec 4, T6 adds the key bar).

Widget-local keys (arrows in an open menu, Escape on a popover) are not shortcuts and are not in the registry, as now.

### F8. Secure context and the page's life (fixes #705, #709)

**Ids.** `clientUuid()` in `lib/utils/client-uuid.ts` returns `crypto.randomUUID()` when it exists and otherwise a version 4 id built from `crypto.getRandomValues`, which every context has. The five unguarded sites in #705 and the two that carry their own fallback (`freshId` in `workspace-provider.tsx`, `standaloneDocKey` in `lib/workspace/types.ts`) call it. A grep-test fails on `crypto.randomUUID(` in `app/`, `components/`, `hooks/` and client-side `lib/` outside the helper. `lib/utils` must stay importable by the reducer's layer; check `architecture/layers.json` before placing it.

**Clipboard.** `lib/clipboard-utils.ts` is the one door:

- `copyText(text)`: `navigator.clipboard.writeText` when present, else the `execCommand('copy')` fallback that `useCopyToClipboard` has today (moved here; the hook calls it). The five direct callers (`useMessageActions.ts`, `CourierBubble.tsx`, `ToolMessage.tsx`, `DiagramBlock.tsx`, `components/settings/prompts/hooks/usePrompts.ts`) call it.
- `copyImage(url)`: builds the `ClipboardItem` with a promise of the blob, synchronously inside the click, so Safari still sees the user's gesture (`copyPngBlobToClipboard` is the pattern). `canCopyImage()` says whether `navigator.clipboard.write` and `ClipboardItem` exist; a Copy image control is hidden when it is false, as Share is hidden when the browser cannot share (never disabled, never a toast that says it failed).
- A grep-test fails on `navigator.clipboard` outside the file.

**Downloads.** `triggerDownload` in `lib/download-utils.ts` revokes its object URL immediately after `click()`. Revoke it after a delay (60 seconds) instead; iOS Safari may not have started reading it. To verify on an iPhone: a backup, an exported key file, a theme export, a picture. In an installed app on iOS, where a download leaves no trace, a Download control prefers the share sheet when `useShare().canShareFile` says yes; that is decided in `useShare`, not at call sites.

**Saving when the page hides.** `DocumentSaver` gains a module-level registry of live savers and one pair of listeners: on `visibilitychange` to `hidden`, and on `pagehide`, every saver with a pending edit flushes, sending with `fetch(…, { keepalive: true })` so the request outlives the page. This mirrors what `useCharacterAutosave` already does. Check the body size against the keepalive limit (64 KB across in-flight requests): a larger document falls back to an ordinary flush on `visibilitychange`, which usually completes, and is noted as a known limit. That closes #709.

**The same care for typed text elsewhere.** The composer's draft is persisted as it is typed (`onPersistDraft`); confirm it is flushed on the same two events, and fix it here if not.

## What it touches

UI; `docs/developer/rules/frontend.md` (the narrow layout section, dialogs, the chord door's `onScreen`, a new clipboard and id paragraph), `themes.md` (the three stylesheets), `workflow.md` (gates: `check-viewport-units`, the layout-queries test); `help/keyboard-shortcuts.md` (generated), `help/tabbed-workspace.md` (the tab menu), `help/chat-settings-composer.md` if the Open document button is described there. New theme hooks: `qt-reveal-on-hover` is a utility, not a hook; the tab menu button, the floating window's resize handle and the sheet and screen forms of a dialog (`[data-narrow]`) are hooks with specimens. New tokens: `--qt-touch-target`, `--qt-sheet-radius`.

## Phases

| Phase | What lands | Behaviour | Needs |
|---|---|---|---|
| F1 | The constants, the three hooks, `_touch.css` and `_medium.css` (empty but imported), the `qt-pane` and `qt-dialogs` containers, `layout-queries.test.ts` and its baselines | Neutral, apart from short viewports becoming narrow | — |
| F2 | `viewportFit`, the safe-area variables, the theme colour, `ViewportHeightProvider`, `--qt-visible-height`, `check-viewport-units.mjs`, the scrolling basics | Touch devices only | F1 |
| F3 | `--qt-touch-target` and the target rules, 16 px fields, `field-props.ts` and its first users | Coarse pointer only | F1 |
| F4 | `qt-reveal-on-hover` and its eight sites, the Help and Console delete confirmations, long-press tooltips, the shared `title` fixes, the three listener changes | Fixes #708 | F1 |
| F5 | Sheet and screen in `BaseModal`, the slide-over by container, `DeleteConfirmPopover`, `useFixedMenu`'s visual viewport and sheet, the popovers moved onto it, `visibleViewportRect()`, the form-grid utilities | Narrow containers | F1, F2 |
| F6 | `FloatingDialog` as a screen when narrow and by pointer events otherwise; toasts | Narrow and touch | F2, F5 |
| F7 | The tab menu, the two reorder shortcuts, the divider and resizer by touch, `onScreen`, the Help row, Open document at every width, the code editor's indent buttons | Adds controls for everyone. Fixes #707 | F3 |
| F8 | `clientUuid()`, the clipboard door, the download delay, the saver's flush | Fixes #705, #709 | — |

## Tests and verification

**Unit.**

- F1: `layout-queries.test.ts` as described; `useWidthClass` and `useCoarsePointer` with `matchMedia` mocked (each class; the server snapshot); `touch-return` reads the shared query.
- F2: `ViewportHeightProvider` sets and clears the property for narrow, for coarse, and for neither; it scrolls back when `offsetTop` is positive. The theme-colour writer follows a theme change. The viewport-units script on a fixture.
- F3: `field-props` returns the table above. The unlock page renders a `<form>` whose submit unlocks.
- F4: the grep-test; `Tooltip` with a touch `pointerdown` held 500 ms shows the bubble and swallows the click, and released early does neither; a mouse still hovers. `HelpChatDialog`'s delete asks first (fails on `main`). `useClickOutside` answers a `pointerdown`.
- F5: `BaseModal` writes `data-narrow` by `maxWidth` and by the override; the Tools sheet is a sheet; `DeleteConfirmPopover` goes through `useDialogPlacement` when narrow; `useFixedMenu` returns `sheet` when narrow and fits above a mocked keyboard (`visualViewport.height` smaller than `innerHeight`) otherwise.
- F6: `constrainToViewport` with a viewport smaller than the minimum; no geometry saved when narrow. Toast region classes by width.
- F7: the registry test requires `onScreen`; the tab menu dispatches `MOVE_TAB` and `UNSPLIT`; the reorder chords move a tab. A test that `.qt-doc-open-button` has no width rule (fails on `main`).
- F8: `clientUuid()` with `randomUUID` removed returns a valid version 4 id; the grep-tests; `copyText` falls back when `navigator.clipboard` is absent; the saver flushes on a `visibilitychange` to hidden (fails on `main`).

**By hand**, V4test, then the real devices in the index:

- [ ] Run the measuring snippet on Home, a chat and Settings with a coarse pointer: `under44` is 0 apart from links in text; `fieldsUnder16` is 0.
- [ ] iPhone: focus the composer, a dialog field, a settings field. The page does not zoom, the bar stays on screen, the focused field is visible above the keyboard.
- [ ] iPad, upright and on its side: focus the composer. The keyboard does not cover it.
- [ ] A phone with a notch, on its side: nothing sits under the notch or the home indicator.
- [ ] Long-press an icon button: its tooltip shows and the button does not fire. Tap it: it fires.
- [ ] Every one of the eight formerly hover-only controls is visible and works on a touch screen.
- [ ] A confirmation, a small dialog and a large dialog in a narrow pane: a sheet, a sheet, a screen. The same three in a wide pane: boxes. A sheet's footer with three buttons stacks.
- [ ] An `ItemActionMenu` on a phone is a sheet. The emoji picker opened from the composer with the keyboard up is fully visible.
- [ ] Help on a phone is a screen and its close button is reachable. On a tablet it drags by its header with a finger and resizes by its handle. Rotate: it is still on screen.
- [ ] A toast on a phone is at the top and does not cover Send.
- [ ] With no mouse and no keyboard on a tablet: split the workspace, move a tab across, reorder two tabs, unsplit.
- [ ] From a second device over plain HTTP: roll dice into the composer, generate an image, run the system report. Copy a message.
- [ ] Type in a document, switch apps at once, discard the browser, reopen: the text is there.
- [ ] Desktop with a mouse: dialogs, tooltips, menus, floating windows and toasts are as before.

## Open questions

- Does iPadOS Safari report `(pointer: coarse)` when a trackpad or a mouse is attached? If the main pointer becomes fine, the iPad loses the touch targets while the screen is still touched. Check on a device before F3; if so, key the target sizes to `(any-pointer: coarse)` and keep the rest on `(pointer: coarse)`.
- Does the `visualViewport` scroll-back in F2 fight iOS's own scroll when a field near the bottom of a long dialog is focused? Check on an iPhone before F5 relies on it.
- Is the composer's draft flushed on `pagehide` today (F8)? Read `onPersistDraft`'s caller before the phase.

## Decisions of record

The owner's answers and the numbered choices are in the [index](mobile-web-ui.md#decisions-of-record). Choices C1 to C4 are decided by this spec's phases.
