# The Call Board — Staff announcements in a column of their own

**Status:** Built 2026-12-19 (4.21-dev). Tracked by #780. One addition made while building, at the owner's request: an entry for a Librarian document change, or any announcement that shows a diff, has an **Open larger** button that shows the same body in a wide dialog (`offersWideView`, `CallBoardDialog`, shared with the Ariel terminal's dialog).

Read first: [frontend.md](../../rules/frontend.md) (the narrow layout, accessibility), [themes.md](../../rules/themes.md) (every lint gate named below), [salon-turn.md](../../rules/salon-turn.md).

In a wide Salon, collapsed Staff announcements leave the chat column and move to a second column on its right, between the messages and the chat sidebar. Each announcement sits beside the message it precedes. The column is called **the Call Board**.

## What is wanted

- The chat column holds the conversation only. The rows of announcement chips between messages are gone when the Call Board is available.
- The Call Board scrolls with the chat: one scrollbar, and an announcement is always level with the message it came before.
- The Call Board is either displayed or collapsed to a thin strip. The choice is remembered.
- Displayed, each announcement is one collapsed line. Opening one never makes the chat jump or auto-scroll.
- New `qt-*` classes and theme tokens, so all six bundled themes and installed themes style it.

## Out of scope

- **A narrow chat.** Below the width in "When there is room", nothing changes: announcements are the chip rows they are today, with today's expand behavior. A phone or tablet layout for announcements is a later spec.
- Any change to what an announcement is, who sees it, what a model receives, the API or the schema. This is client rendering only.
- A drag handle for the column's width, a keyboard shortcut for the toggle, and filtering announcements by Staff member.
- A second scroll container kept in step with the chat by script. See "Layout".

## Owner's decisions (2026-12-19)

1. **Collapsed:** a thin strip stays, with the reopen button and a count pip beside each message that has announcements.
2. **Tall stacks:** capped. A message with many announcements shows the first few and an "and N more" line.
3. **Opening:** the body opens in place under its header at full height. No inner scrollbar, no height cap.
4. **One open at a time** in the whole column. Opening one closes the one that was open.
5. **Full rows stay in the chat:** Carina's answers, delivered mail, Pascal's roll results and established facts (`isAlwaysExpandedAnnouncement`) keep their full-width rows in the chat column. Only what is a chip today moves.
6. **Width:** fixed, set by a theme variable. Not resizable.
7. **Name:** the Call Board (header, toggle label, help page, glossary).
8. **Terminals:** an Ariel terminal announced in the column opens in a dialog, not in the column.

## Known state (surveyed 2026-12-19)

| What | Where |
|---|---|
| Layout: `.qt-chat-layout` (flex row, size container `qt-salon`) holds `.qt-chat-main` and `ChatSidebar` | `app/salon/[id]/SalonView.tsx` (the `return` near line 1513), `app/styles/qt-components/_chat.css` |
| The one scroller: `.qt-chat-messages-viewport` > `.qt-chat-messages` (overflow-y) > `.qt-chat-messages-list` (max-width `--qt-chat-message-row-max-width`, centered) > the virtualizer's absolutely positioned rows | `app/salon/[id]/components/VirtualizedMessageList.tsx` |
| Render-items: `buildRenderItems` packs consecutive collapsed announcements into an `announcement-group` item; `insertGreenRoomItems` adds docked Green Room cards | `app/salon/[id]/announcement-render-items.ts` |
| "Is this a chip?" `isCollapsedAnnouncement`, `isAlwaysExpandedAnnouncement` | same file |
| The chip, its shared header contents (`AnnouncementBarContents`) and the mention chips beside a collapsed announcement | `app/salon/[id]/components/AnnouncementChip.tsx` |
| The expanded announcement (a `MessageRow` with a `qt-chat-system-bar` header) | `app/salon/[id]/components/MessageRow.tsx` |
| Expanded state: `expandedSystemMessageIds`, a `Set` in component state, not persisted | `SalonView.tsx` line 224 |
| Sender, kind label, importance, outcome, accent | `app/salon/[id]/components/system-message-labels.ts` |
| Virtualizer (`estimateSize: 150`, keys from render-item ids) and `useAutoScroll` | `SalonView.tsx` near line 798, `app/salon/[id]/hooks/useAutoScroll.ts` |
| Scroll to a message: `useMessageReveal`, `lib/chat/message-navigation.ts`, and `getElementById('message-<id>')` in `useMessageActions` and `SalonView` | — |
| Scene-close dividers, keyed by `renderItemMessageIds` | `VirtualizedMessageList.tsx` |
| Sidebar collapse persistence and container-width measuring (`useContainerWidth`) | `components/chat/ChatSidebar.tsx` |
| Width constants | `lib/layout/breakpoints.ts` |
| Tokens `--qt-chat-system-bar-*`, `--qt-chat-announcement-dot-*`, `--qt-chat-sidebar-*` | `lib/themes/registry/groups/chat.ts` (generated into `_variables.css`) |
| Theme hooks and specimens for the chip, group and bar | `lib/themes/hooks/salon.ts`, `components/theme-specimens/specimens/salon.tsx` |
| Bundled themes that restyle the chip | `themes/bundled/art-deco/styles.css`, `themes/bundled/great-estate/styles.css` |

## Vocabulary

- **Notice:** a Staff announcement that is a chip today: `message.systemSender` set and not `isAlwaysExpandedAnnouncement`.
- **Anchor:** the render-item a notice precedes: the next item in the list that is not a notice (a user or character message, a standalone TOOL row, an always-expanded Staff row).
- **Stack:** the notices that share one anchor, in chat order.
- **Board mode:** the chat is wide enough and the Call Board is in use (displayed or collapsed). Otherwise **inline mode**, which is today's behavior untouched.

## Design

### 1. When there is room

Board mode is decided in code, from the width of the messages viewport, because it changes the shape of the render-item list (CSS alone cannot).

- Add `CALL_BOARD_MIN_WIDTH = 960` to `lib/layout/breakpoints.ts`. Board mode is on when `.qt-chat-messages-viewport` is at least that wide. At the default 18rem board this leaves the message track at least about 630 pixels.
- Add `hooks/useCallBoardRoom.ts`: a `ResizeObserver` on the viewport element, returning a boolean. Its first value (server and hydrating render) is `false`, so nothing mismatches. **It ignores a width of 0** and keeps its last answer: a kept-alive workspace tab that is hidden measures 0, and must not fall back to inline mode and lose its scroll position.
- Measuring the viewport (not the window, not `.qt-chat-layout`) is what makes Document Mode's split, a terminal split, a split workspace pane and a wide sidebar all answer correctly with one rule.
- No CSS width query is added. `_narrow.css` and its test are not touched. A narrow chat (639 px or less) can never reach 960, so the two never meet.

### 2. Layout: one scroller, two cells per row

The Call Board is **not** a second scrolling element. Every virtual row becomes a two-cell grid, so alignment and scrolling together cost nothing and cannot drift.

```
.qt-chat-messages (the scroller; paints the board's background stripe)
├─ .qt-call-board-header           sticky, top right, over the board track
└─ .qt-chat-messages-list          full width in board mode
   └─ virtual row  .qt-call-board-row     grid: minmax(0,1fr) | board track
      ├─ .qt-call-board-cell       the anchor's stack (first in the DOM, drawn in column 2)
      └─ .qt-call-board-row-main   the message, centered, max-width as today
```

- In board mode the scroller carries `qt-chat-messages-with-board` (plus `qt-chat-messages-board-collapsed` when collapsed). That modifier removes the scroller's right and top padding, makes the list full width, and paints the board's stripe as a background on the scroller itself, right-aligned and `--qt-call-board-track` wide, with a 1 px left rule. A scroller's background does not scroll and stops at the scrollbar, so the stripe reads as a continuous column whatever rows are mounted. `--qt-call-board-track` is set on the scroller to `--qt-call-board-width` or `--qt-call-board-collapsed-width`.
- `.qt-call-board-row-main` keeps the message where it is today: `max-width: var(--qt-chat-message-row-max-width)`, centered in column 1.
- A row is as tall as the taller of its two cells. The stack is top-aligned with the message; its first header's top edge is level with the top of the message bubble (the row's `1.5rem` top margin applies to both cells).
- The streaming bubble(s) and the end marker sit outside the virtualizer. Wrap them in the same row grid with an empty board cell so they keep the message track's width.
- The header is `position: sticky; top: 0` inside the scroller, as wide as the board track, pushed right. Its height supplies the top spacing the removed padding gave. The virtualizer already tolerates the list not starting at the scroller's top edge (it has padding today); check the first row and `scrollToIndex` still land correctly, and set the virtualizer's `scrollMargin` if they do not.
- Every one of these rows is still measured by `useDeferredMeasureRef`. Nothing in the board is absolutely positioned out of its row, so the virtualizer's sizes stay true.

### 3. Render-items

All of this is in `announcement-render-items.ts`, as pure functions with tests.

- `isNotice(message)`: `!!message.systemSender && !isAlwaysExpandedAnnouncement(message)`. `isCollapsedAnnouncement` stays as it is for inline mode.
- The `message` render-item gains `notices?: { message; messageIndex }[]`.
- New item `{ kind: 'notice-tail'; id: 'notice-tail'; notices }` for notices at the end of the chat that nothing follows yet. Its row has an empty main cell. When the next message lands the notices move to that message's item; open state is keyed by announcement id, so it survives.
- `buildBoardRenderItems(messages)`: walk the flat list, collect notices, attach them to the next non-notice message's item, emit a `notice-tail` for any left over. It takes no expanded set: in board mode a notice never becomes a row in the chat column.
- `SalonView` chooses `buildBoardRenderItems` or `buildRenderItems` by board mode. The choice goes in the `useMemo` dependencies.
- `renderItemMessageIds(item)` returns the notices' ids too (reveal and delete-next-focus need them). Two callers need the narrower "the item's own message" answer; give the function an option for it:
  - **Scene-close dividers.** A divider for a close that ended on a notice is drawn **above** the anchor's main cell; one for the anchor's own message is drawn below it, as today.
  - **Green Room placement.** `insertGreenRoomItems` places a card after the last item whose *own* message was already on the page (a `notice-tail`'s notices count as its own). Otherwise a card would dock after a message that arrived later than the room.
- A notice's `messageIndex` is still its index in the flat list. The TOOL-row walk and the `forceRender` heuristic keep working on flat indexes.

Switching mode changes item keys and heights. On a switch, keep the first visible row where it is (section 5's anchoring).

### 4. The Call Board, displayed

**Header** (`qt-call-board-header`): the title "The Call Board" (`qt-call-board-title`) and one button (`qt-call-board-toggle`, `aria-label="Fold the Call Board away"`, tooltip the same) that collapses it. Use an icon already in the registry; add none.

**Stack** (`qt-call-board-stack`): a `role="group"` labelled "Announcements before {name}'s message" (for the tail: "Latest announcements"). A 1 px top rule, level with the message's top edge, ties the stack to its message.

**Cap.** `CALL_BOARD_STACK_CAP = 4`. A stack of 5 or fewer shows every notice. A longer one shows the first 4 and a button (`qt-call-board-more`): "and 8 more". Pressing it shows the rest and turns it into "Show fewer" at the end of the stack. Which stacks are uncapped is a `Set` of anchor ids in `SalonView` state, not persisted. Four headers and the "more" line come to about the height of a short message with a portrait, so a capped stack rarely makes a row taller than its message.

**Entry** (`qt-call-board-entry`): one notice.

- Header: a full-width `<button class="qt-call-board-entry-header">` with `aria-expanded` and `aria-controls`, carrying `id="message-<id>"`, `data-message-id` and `data-staff` exactly as the chip does today (reveal and delete-next-focus find it by id). Its contents are `AnnouncementBarContents` unchanged: dot, sender, kind, intervention badge, whisper audience, time, chevron. On one line; the kind label takes the spare room and truncates with an ellipsis.
- A whispered notice adds `qt-call-board-entry-whisper`; a Pascal accent class from `getAnnouncementAccentClasses` is applied as on the chip.
- Mention chips first named in a closed notice (`useChatMentions`, today's `CollapsedMentionChips`) wrap on a line under the header, as siblings of the button.
- Body (`qt-call-board-entry-body`, `role="region"`, labelled by the header): drawn only when open.

**The body is not a second renderer.** It is drawn by the same code that draws an expanded announcement today: Markdown, image attachments and the image viewer, the Lantern's "Try uncensored", danger badges, the whisper label, the message action bar (copy, view source, edit, delete, logs). Give `MessageRow` a board presentation (a prop) that drops the avatar column and the `qt-chat-system-bar-expanded` header and applies board sizing, or extract the shared body into a component both use. Do not copy the markup.

**Ariel's terminal opens in a dialog.** A terminal needs more width than the column has, so in the board the body of an `ariel` / `session-opened` notice does not mount `TerminalEmbed`. It shows the announcement's text, the session's state (running or exited) and a button, "Open the terminal". The button opens a `BaseModal` (through `useDialogPlacement`, so it covers the Salon's pane) sized to most of the pane, holding the terminal for that session with the embed's existing controls (pop out to a tab, kill).

- The terminal is mounted **only while the dialog is open**: one live `Terminal` per session at a time, never one in the column and one in the dialog. If the session is already showing in the Salon's terminal pane (`useTerminalModeContext`: `activeTerminalSessionId`), the button focuses that pane instead of opening a dialog, as the embed defers to the pane today.
- Closing the dialog leaves the session running. The `quilltap:terminal-exited` event the embed dispatches when the PTY exits must still fire from the dialog, so the transcript refreshes.
- Reuse `TerminalEmbed`'s insides (extract what the dialog and the embed share); do not write a second terminal wrapper. The embed's per-session collapse preference does not apply in the dialog.
- Inline mode is unchanged: the embed draws in the expanded announcement as it does today.

### 5. Opening and closing

- State: `openNoticeId: string | null` in `SalonView`. Pressing a closed header sets it (closing whichever entry was open); pressing the open header clears it. `expandedSystemMessageIds` is untouched and still serves inline mode; the two do not sync.
- The body opens in place at its full height. The row grows; rows below move down.
- **The pressed header does not move on screen.** Closing another entry above it in the viewport would pull it up, so: record the header's `getBoundingClientRect().top` before the state change, and once the virtualizer has re-measured (a layout effect, then one animation frame), add the difference to the scroller's `scrollTop`. Write this once as a small helper (`keepInPlace(element, change)`), because the collapse toggle, "and N more" and the mode switch use it too (anchoring on the pressed control, or on the first visible row for the mode switch).
- Opening or closing never calls `scrollToBottom` and never counts as new content for `useAutoScroll`. If the chat was following a stream and the reader is still at the bottom after the correction, it goes on following; otherwise following stops as it does for a manual scroll.
- No height animation (it fights the virtualizer's measuring). The chevron may turn over 120 ms; none under `prefers-reduced-motion`.
- Deleting the open notice clears `openNoticeId`.

### 6. Collapsed

- `usePersistentState('quilltap.salon-call-board.collapsed', false, booleanCodec)`: one setting for every chat, displayed by default.
- Collapsed is still board mode with the same render-items; only the track is `--qt-call-board-collapsed-width` and the cells draw differently. The chat column gets the freed width.
- Header: only the button, now `aria-label="Show the Call Board"`.
- Each row with a stack shows one pip (`qt-call-board-pip`), a button with the count, top-aligned with the message, tinted by the highest importance in the stack (`qt-call-board-pip-high` / `-medium` / `-low`, using the dot tokens; a Pascal outcome counts as high). `aria-label`: "3 announcements before {name}'s message. Show the Call Board." The count is text, so importance is not carried by color alone.
- Pressing a pip displays the Call Board and keeps that row where it is on screen. It opens no entry.
- Rows without a stack draw an empty cell.

### 7. Finding a notice

- A reveal (`?msg=`, the inspector, search) of a notice in board mode: display the Call Board if collapsed, uncap its stack, set `openNoticeId`, scroll its row into view and flash the entry. Read `useMessageReveal` first; it resolves an id to a render-item index through `renderItemMessageIds`, which section 3 extends.
- Delete-next-focus and re-attribution scrolling find `#message-<id>`, which the entry header carries. Check both by hand.

### 8. Accessibility

- In the DOM the board cell comes **before** the row's main cell and is placed in column 2 by the grid. Reading and tab order then match chat order: the announcements, then the message they precede.
- Headers, "more" lines, pips and the toggle are real buttons with the standard focus ring (`outline: 2px solid var(--color-ring)`, as the chip has). Minimum target 24 × 24 CSS pixels; headers are at least `1.75rem` tall.
- `ReplyAnnouncer` is unchanged.
- Text on the board's surface holds 4.5:1 in light and dark for every bundled theme; register the new foreground/background pairs in `lib/themes/registry/contrast.ts`.

## Look and feel

The board should read as a recessed strip of the same furniture as the chat sidebar, with today's chips laid out as slim full-width bars. A theme that has styled the chip and the sidebar should get a sensible Call Board with no work.

- **Surface.** The stripe takes the sidebar's surface at reduced strength, so a story background still shows through as it does behind the chat (`.qt-chat-main` is 85% opaque for the same reason).
- **Entries reuse the chip's tokens**, not new ones: `--qt-chat-system-bar-bg`, `-fg`, `-border`, `-hover-bg`, `-sender-fg`, the dot tokens and `--qt-chat-whisper-label-fg`. `0.75rem` text, `--radius-sm`, `0.25rem 0.5rem` padding, `0.25rem` between entries, `0.5rem` inset from the track's edges.
- **The open entry** keeps its header and gains a 2 px leading edge in `--theme-chat-system`; its body uses the assistant bubble's surface (`--qt-chat-assistant-bg` / `-fg`) at `0.8125rem`, with images and embeds held to the column's width.
- **Title.** Small, muted, in the theme's heading treatment (`--qt-heading-font`, letter-spacing and transform), so Art Deco gets its capitals and Earl Grey its serif.
- **Pips.** A `1.5rem` rounded badge on the system-bar surface with the count; the importance tint is its border.

### New tokens (`lib/themes/registry/groups/chat.ts`)

| Token | Default |
|---|---|
| `--qt-call-board-width` | `18rem` |
| `--qt-call-board-collapsed-width` | `2.25rem` |
| `--qt-call-board-bg` | `color-mix(in srgb, var(--qt-chat-sidebar-bg) 70%, transparent)` |
| `--qt-call-board-border` | `var(--qt-chat-sidebar-border)` |
| `--qt-call-board-heading-fg` | `var(--color-muted-foreground)` |

Then `npm run generate:theme-variables`, `npm run generate:theme-styled-by`, and `npx tsx scripts/theme-snapshot.ts --add` for the new names. `CALL_BOARD_MIN_WIDTH` assumes the default width; a theme that widens the board narrows the message track, which is the theme's choice.

### New classes (`app/styles/qt-components/_chat.css`)

`qt-chat-messages-with-board`, `qt-chat-messages-board-collapsed`, `qt-call-board-row`, `qt-call-board-row-main`, `qt-call-board-cell`, `qt-call-board-header`, `qt-call-board-title`, `qt-call-board-toggle`, `qt-call-board-stack`, `qt-call-board-entry` (`-open`, `-whisper`), `qt-call-board-entry-header`, `qt-call-board-entry-body`, `qt-call-board-more`, `qt-call-board-pip` (`-high`, `-medium`, `-low`).

No new Tailwind classes in the components, and no variant prefixes on `qt-*` names (`check-qt-classes`).

### Theme hooks, specimens, bundled themes

- Add hooks in `lib/themes/hooks/salon.ts` for the header, stack, entry (states: open, whisper; `data-staff` variant on the entry header as on the chip), "more" line and pip. Each needs a specimen in `components/theme-specimens/specimens/salon.tsx` (`coverage.test.tsx` fails without one): one board displayed with a capped stack and one open entry, one collapsed with pips.
- Art Deco and Great Estate restyle `.qt-chat-announcement-chip`; give `.qt-call-board-entry-header` the same treatment in each.
- Look at all six bundled themes, light and dark, with and without a story background.

## Tests

- `announcement-render-items.test.ts`: `buildBoardRenderItems` (notices attach to the next message; always-expanded Staff rows and TOOL rows are anchors; a trailing run becomes the tail; an empty chat with only notices; flat indexes kept), `renderItemMessageIds` with and without notices, Green Room placement and divider placement around a notice.
- Component tests: an Ariel `session-opened` entry mounts no terminal until its dialog opens; the cap and "and N more"; one open at a time; `aria-expanded` and `aria-controls`; the entry header carries `id="message-<id>"`; collapsed pips show counts and reopen the board; the preference is stored.
- `useCallBoardRoom`: on at 960, off below, a 0 width ignored.
- Inline mode: the existing chip tests pass unchanged.
- The scroll anchoring cannot be proved in jsdom. It is checked live (below).

## Documentation

- The help page that describes Staff announcement chips today (find it with `grep -il announcement help/*.md`; `help/chats.md` and `help/chat-message-actions.md` are the likely ones): what the Call Board is, how to fold and show it, that it appears only when the chat is wide enough. Plain voice.
- `docs/developer/GLOSSARY.md`: the Call Board. `docs/developer/rules/frontend.md`: one paragraph on board mode, `CALL_BOARD_MIN_WIDTH` and `useCallBoardRoom`, beside "Inside a chat the question is the chat's width". `docs/developer/rules/themes.md` only if a new rule appears.
- `docs/CHANGELOG.md`.

## Live check (V4test)

1. A wide chat with a dozen opening announcements: no chip rows in the chat column; the first message's stack shows four and "and N more".
2. Open an entry in the middle of the screen, then another above it and one below it. Each time the pressed header stays exactly where it was and the previous entry closes. Repeat while a reply is streaming and while scrolled to the bottom.
3. Fold the board away and show it again mid-chat; press a pip. The row under the eye does not move.
4. Drag the sidebar wider, open Document Mode's split, and split the workspace until the chat drops below 960 px: chips return with no error and no lost scroll position. Widen again.
5. Switch to another workspace tab and back: still in board mode, same scroll position.
6. Open a `?msg=` link to an announcement with the board folded.
7. Delete and edit an announcement from its open entry. Open an Ariel session's terminal from its entry: it opens in a dialog at a usable width, typing works, closing the dialog leaves the session running, and exiting the shell refreshes the transcript.
8. Each bundled theme, light and dark; keyboard only; a screen reader reads announcements before their message.
9. At 390 px wide: identical to before this change.

## Known limits and risks

- **A stack that follows a message.** Notices posted after the last message sit in the tail row beside empty chat space, above a streaming bubble, until the next message lands and takes them. Accepted.
- **Wide content in an 18rem body.** Large images are held to the column's width and open in the image viewer as they do today. The terminal goes to a dialog (section 4).
- **Row heights change with the mode and with the fold.** That is why section 5's anchoring helper exists; the mode switch and the fold are the two places most likely to drift.
- **`estimateSize` is 150 for every row.** A row with a tall open entry is measured after mount, as an expanded announcement is today. No change expected.
