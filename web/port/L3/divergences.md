# L3 — The Salon: what the census still lists, where Angular differs from React, and what waits for other lanes

The specs are in `web/src/app/surfaces/salon/` and `web/e2e/l3/`.

## Census lines

Each line is one the census prints for L3 (`npx tsx scripts/port-census.ts L3`), with its reason (spec 2 §5.9).

Requested by another file of the port, outside the lane's directory (`web/src/app/data/salon-turn.ts` for the chat's and the turn's own requests):

- `api: /api/v1/chats/[id]/messages` — `data/salon-turn.ts` asks it.
- `api: /api/v1/chats/[id]?action=raise-hand` — `data/salon-turn.ts` asks it.
- `api: /api/v1/chats/[id]?action=scenario` — asked through `lib/ui/salon/chat-actions.ts`'s helper. `chat-scenario-control.spec.ts` sees the request.
- `api: /api/v1/chats/[id]?action=stop-turn` — `data/salon-turn.ts` asks it.
- `api: /api/v1/chats/[id]?action=storyteller-run` — `data/salon-turn.ts` asks it.
- `api: /api/v1/chats/[id]?action=visit` — `data/salon-turn.ts` asks it.
- `api: /api/v1/messages` — `data/salon-turn.ts` asks it.
- `api: /api/v1/messages/[id]` — `data/salon-turn.ts` asks it.
- `api: /api/v1/messages/[id]?action=edit-impact` — `data/salon-turn.ts` asks it.
- `api: /api/v1/messages/[id]?action=swipe` — `data/salon-turn.ts` asks it.
- `api: /api/v1/files/[id]?action=thumbnail` — the picture on an Atlas chip's card, whose address `mention-chip.ts` builds in its template. `web/e2e/l15/chip.spec.ts` sees the picture.

Drawn by a shared piece already ported:

- `hook: qt-chat-thinking` — `ui/thinking-block.ts` (L15).
- `string: Thinking` — `ui/thinking-block.ts` (L15).
- `string: Thinking…` — `ui/thinking-block.ts` (L15).
- `hook: qt-thinking-indicator` — `ui/quill-animation.ts`.
- `hook: qt-code-inline` — `editor/markdown/markdown-view.ts`.
- `hook: qt-link` — `editor/markdown/markdown-view.ts`.
- `hook: qt-popover` — the editor's typeaheads. `web/e2e/l3/around.spec.ts`, "the composer completes a name and an emoji", uses them.
- `hook: qt-typeahead-menu` — the editor's typeaheads. `web/e2e/l3/around.spec.ts`, "the composer completes a name and an emoji", uses them.
- `hook: qt-typeahead-option` — the editor's typeaheads. `web/e2e/l3/around.spec.ts`, "the composer completes a name and an emoji", uses them.
- `hook: qt-typeahead-option-active` — the editor's typeaheads. `web/e2e/l3/around.spec.ts`, "the composer completes a name and an emoji", uses them.
- `string: Missing document` — `editor/doc-ref/doc-ref-chip.ts`.
- `string: Share` — `surfaces/library/full-screen-image-viewer.ts`, which frames the picture.
- `string: Share…` — `surfaces/library/full-screen-image-viewer.ts`, which frames the picture.

Assembled differently, the same on screen:

- `string: Changing the scene rewrites every character&rsquo;s standing instructions, and the Host announces the revision to the company.` — the apostrophe is an entity in React's source. `chat-scenario-control.spec.ts`, "is Custom, with its words ready to edit, when no shelf has it", reads it.

Drawn by lane L8's formatting toolbar, `ui/formatting-toolbar.ts`, in the slot `formatting-toolbar` (`web/e2e/l3/hand-offs.spec.ts`, "composition mode has a toolbar", and `web/e2e/l8/chat.spec.ts`, "the composer’s toolbar writes in the source view"):

- `hook: qt-formatting-button` — `ui/formatting-toolbar.ts`.
- `hook: qt-formatting-button-active` — `ui/formatting-toolbar.ts`.
- `string: /CODE` — `ui/formatting-toolbar.ts`.
- `string: CODE` — `ui/formatting-toolbar.ts`.
- `string: Code block` — `ui/formatting-toolbar.ts`.
- `string: Indent list item` — `ui/formatting-toolbar.ts`.
- `string: Outdent list item` — `ui/formatting-toolbar.ts`.
- `string: Edit markdown source` — `ui/formatting-toolbar.ts`.
- `string: Switch to rich text editor` — `ui/formatting-toolbar.ts`.
- `string: Insert a symbol` — `ui/formatting-toolbar.ts`.
- `string: Insert emoji` — `ui/formatting-toolbar.ts`.
- `string: Insert a symbol (or type `\` and a name)` — `ui/formatting-toolbar.ts`.
- `string: Insert emoji (or type `:` and a name)` — `ui/formatting-toolbar.ts`.
- `shortcut: salon.toggle-focus` — `surfaces/document/salon-documents.ts`. `salon-documents.spec.ts`, "go between split and focus by their keys", presses it.

Lane L7's, in the slots `line-actions`, `scene-dividers`, `inspector-toggle`, `llm-inspector` and `cost-summary`:

- `string: Close the scene through here` — L7, in this lane's slot.
- `string: Dismiss everything before here` — L7, in this lane's slot.
- `string: Dismiss everything before this message? Nothing in it will be filed to any history or closed scene, and the daily sweeps will pass over it.` — L7, in this lane's slot.
- `string: Dismiss earlier messages` — L7, in this lane's slot.
- `string: Everything before that message is dismissed.` — L7, in this lane's slot.
- `string: The messages could not be dismissed` — L7, in this lane's slot.
- `string: There is nothing in this chat to close yet.` — L7, in this lane's slot.
- `string: LLM Inspector (` — L7, in this lane's slot.
- `string: Toggle LLM Inspector` — L7, in this lane's slot.
- `string: View LLM request/response logs` — L7, in this lane's slot.
- `shortcut: salon.toggle-inspector` — L7, in this lane's slot.

Lane L4's (`participants-toggle`) and L5's (`announcement-bar`, `concierge-badge`, the Call Board):

- `string: Participants` — L4 or L5, in this lane's slot.
- `hook: qt-chat-system-bar` — L4 or L5, in this lane's slot.
- `hook: qt-chat-system-bar-expanded` — L4 or L5, in this lane's slot.
- `string: Concierge:` — L4 or L5, in this lane's slot.

Nothing to port:

- `string: Estimated cost` — `TokenBadge` draws it only when given a cost, and no caller gives one.
- `api: /api/v1/projects/[id]?action=get-background` — the project half of `useStoryBackground`, which only the project page (L17) uses; the error text is returned and never shown.
- `key: read projects.background` — the project half of `useStoryBackground`, which only the project page (L17) uses; the error text is returned and never shown.
- `string: Failed to load background` — the project half of `useStoryBackground`, which only the project page (L17) uses; the error text is returned and never shown.
- `string: Project:` — `chat-breadcrumb.ts` writes it, joined to the name in a template expression.
- `string: Persona` — a participant is always a character, so the first is never drawn; the second is a word of a comment.
- `string: Read` — a participant is always a character, so the first is never drawn; the second is a word of a comment.
- `string: Please select a participant` — the button that would say it is disabled until one is chosen.
- `string: The New Chat dialog is not available here.` — the dialog is a root service here and always is.

## What a person has written is not lost where React loses it

Each has a spec, named here.

1. **Opening another line's editor asks before it discards words not saved.** React swaps the editor, and the words are gone. `message-actions.spec.ts`, "asks before another editor takes the place of words not saved".
2. **Words typed while an edit is being saved stay in the open editor.** React closes it when the save lands. `message-actions.spec.ts`, "stays open on words typed while the save was on its way".
3. **Resend keeps what is already in the composer,** below the line that comes back. React writes over it. `message-actions.spec.ts`, "keeps the words already in the composer, below it".
4. **Resend deletes a line that memories hang on, and keeps the memories.** The server answers such a delete with a question and deletes nothing; React takes the answer for a delete, so the line is sent again beside the first. `message-actions.spec.ts`, "really deletes a line that memories hang on, and keeps the memories".
5. **A send that fails puts its words above those typed since.** React gives them back only to an empty composer. `turn-streams.spec.ts`, "puts the words above those typed since, losing neither".
6. **The Markdown source view keeps its draft.** React saves none, and a reload loses it. `composer-state.spec.ts`, "are saved from the source view too, and carried between the two".
7. **The end of a reply does not take the caret** from a line being edited, another field or an open dialog. React took it, up to three times in the 150 ms after the chat was read again; that is fixed there (`lib/ui/composer-caret.ts`, #807), and the shared specs no longer wait for it. One difference is left: React also leaves the focus on a button outside the composer, where Angular gives it to the composer. `message-row.spec.ts`, "keeps the caret in the line being edited when a reply ends".
8. **A line stopped before the server has it comes back to the composer,** with its files and tool results, and to the draft. React aborts the request, sweeps the bubble and keeps the words nowhere. Different on purpose. `turn-streams.spec.ts`, "gives back a line stopped before it reached the server, with its files", and `web/e2e/l3/salon.spec.ts`, "a line stopped before the server has it is back in the composer".
9. **A line is edited, deleted, re-attributed or resent, and its picture kept, only once it is saved.** Until the read after a send brings the saved row, the line on screen is a bubble with an id the server does not know. React lets its editor be opened; the saved row then takes the bubble's place, and the editor goes with the words typed in it. So too with "Save image to a photo album": React's dialog is opened for the bubble's id, finds no line of that id once the saved row has come, and is left with no picture and a Save that never lights. In Angular the five buttons are dimmed until then. `web/e2e/l3/salon.spec.ts`, "is changed only once it is saved, and the editor stays", `web/e2e/l3/around.spec.ts`, "is kept only once its line is saved", and `message-row.spec.ts`, "is not to be changed until the server has it".

**The composer taken away in the middle of a sentence** (#671) keeps the sentence, saves it at once and has it again when it comes back: `composer.spec.ts`, "keeps the sentence when it is taken away in the middle of one, and has it when it comes back", and `composer-state.spec.ts`, "are saved by the waiting timer though the editor has been taken away".

## Other differences

- **Send is lit with the first letter,** in the same breath as the keystroke. Different on purpose. React lights it 100 ms after the last keystroke, and each keystroke starts the wait afresh, so a click on Send straight after typing falls on a dimmed button and nothing is sent. `web/e2e/l3/send.spec.ts`, "straight after the last letter", and `composer.spec.ts`, "lights Send in the same breath as the first letter".
- **React loses a Skip pressed as the last turn closes.** The server records the pass, and the turn that should follow is refused with "One moment — the room is still speaking.", so nobody answers. L4 ports what is behind Skip; the turn should wait for the floor, as a line does (below). `web/e2e/l3/hand-offs.spec.ts` waits for Send to be lit first.
- **A line sent as the last turn closes waits, and goes.** Different on purpose. When a reply is whole, Stop is dimmed, but the chat is read again before the floor is free. In that time React dims Send, refuses Enter, and after a send shuts the composer, so a click is lost and keys go nowhere. Angular leaves the composer open and takes the line; it goes when the floor is free, or stays in the composer with React's own words if somebody else speaks first. `turn-streams.spec.ts`, "a line sent while the last turn is closing", and `web/e2e/l3/send.spec.ts`, "while the last turn is closing".
- **A reader at the end stays there, and one who has scrolled back stays at their line,** whatever changes size: words drawn late, a picture, the composer, a document opened beside the chat, a visit to another tab. Different on purpose (#835). `auto-scroll.ts` is the only writer of the scroll position; the virtual list's own corrections, and the browser's, are off. React goes to the end on timers and then lets it move. Measured in a chat of 240 lines, in pixels:

  | | React | Angular |
  |---|---|---|
  | A document opened beside the chat, reader at the end: from the end | 397 | 0 |
  | and closed again | 201 | 0 |
  | The same, reading back: the line read moves down the view by | 264, then 120 once closed | 0 |
  | Back from another tab, the reader at the end: from the end | 2,226 | 0 |
  | A chased reply arriving, reader at the end: from the end | 71 | 0 |

  A scroll of the reader's own always wins: the wheel, a finger, the scrollbar, the keys, the browser's search. The keys reach the transcript only while something in it has the focus, as in React. What a reader opens or folds stays where it was pressed, though a reply ends in the same moment: a tool's result, a notice on the Call Board, or a chip in the column, whose row gives way to another. In React such a notice was thrown 883 pixels out of view in 1 of 20 tries. The Call Board asks `AutoScroll` for this (`hold`) and moves nothing itself. `auto-scroll.spec.ts` and `web/e2e/l3/place.spec.ts`.
- **"Chase each reply to its end", when off, is kept to.** The view shows the reply's start, stands still while it grows, and stays there when it ends. The line it answers stays in view too when the server puts a note over that line. React stands still while the reply grows, but not always when it ends: with the first line of the reply in view it moved by 115 to 149 pixels in 3 of 40 tries, and with that line gone by, its virtual list takes the reader to the end. In both, a line of one's own goes to the end. A note of the staff's (the Librarian's, when a document is opened) is shown to a reader who is at the end; React leaves it below the view. "Jump to latest message" is offered as soon as a reply has outgrown the view; in React, once something has scrolled.
- **A visit to another tab leaves the reader where they were.** Different on purpose. In React the drawn rows shrink to nothing while the chat is hidden, and the transcript comes back elsewhere: in a chat of 240 lines of mixed length, 2,130 pixels above the end with nothing said, 2,885 with a reply that arrived meanwhile, and seven lines off for a reader who was reading back. In Angular a reader who was at the end is at the end, on the reply that came, and one who was reading back has not moved. `web/e2e/l3/long.spec.ts`, "behind another tab".
- **A picture is drawn in the frame every full-screen picture shares** (`qt-full-screen-image-viewer`), so one whose file is gone shows the "missing" card, and a download that fails says so. A character who is both the first in the chat and the operator's is offered one album button, not two of the same.
- **A code block is coloured by the renderer's highlighter,** not Prism's theme, as in every other view of the port.
- **The room's settings have one copy, the chat's own** (`room-controls.ts`). React keeps a second for each, which is how the two came apart in bug 123 and #262.
- **A name shortened to its initials in the header is read out with them.** Nothing looks different. Both show "PQ" for want of room; React names the link "Percival Quoin", which does not hold what is shown (axe, `label-content-name-mismatch`), and Angular "PQ, Percival Quoin". `web/e2e/l5/staff.a11y.ts`, "the board", and `web/e2e/l6/tools.a11y.ts` audit it.

## Until the other lanes land

`salon-places.ts` names every slot and dialog, its lane and its inputs; a lane adds its component to `salon-pieces.ts`. What a person sees meanwhile:

- **Staff announcements are drawn in full, in the column** (L5: the folded chips, the bar at the head of an open one, and the Call Board beside the lines). None is hidden. The two flows of `web/e2e/l9/` that start from a folded announcement are declared `notPortedYet` on L5.
- **A tool's result, and what a tool is doing, is a sentence that says it is not ported** (L6). So is a turn carried by the Courier (L5).
- **The sidebar, the Green Room, the portrait beside the composer, the speaker selector and the raised hand's chip** are empty (L4). Skip says it is not ported. A chat where the operator plays nobody has no composer, and L4's notice will stand in its place.
- **A paused chat cannot be resumed in Angular (L4).** Stop pauses any chat with more than one character in it, and one played and one voiced counts as two. After that a line is recorded and nobody answers, and the only Resume, in React as here, is in the sidebar, which is L4's. Until L4 fills the `sidebar` slot, the notices about a quiet room say that what resumes it is not ported, and name no control that is not there; with the slot filled they are React's words again (`turn-streams.spec.ts`, "sends nobody to a control that is not there yet"). `RoomControls.togglePause` is ready for the button. In the meantime, the React app opened on the same instance resumes the chat.
- **Built, and mounted by L4's sidebar and participant cards.** React opens these nowhere else, so none can be reached in Angular yet. The scenario control is `qt-chat-scenario-control` with `[enabled]` (`chat-scenario-control.ts`). A Change of Face opens with `SalonDialogs.open('disguise', { participantId })`. The Wardrobe and the Inventory of a seat open with `RoomControls.openWardrobe` and `openInventory`. A seat's subprompts (`qt-subprompt-picker`, L11) are saved with `RoomControls.setSubprompts`. The names and faces in force are `SalonSession.disguises`, also provided as `DISGUISE_OVERLAY`.

## Found on both UIs, and kept

- **A `qtap://` link to a picture kept in a database store stays an inert mark.** The server's answer to `resolve-document` counts only text documents as there in such a store. One in a store on disk opens the picture. `web/e2e/l3/connected.spec.ts` uses a store on disk.
