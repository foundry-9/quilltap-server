# L4 — The Salon: participants and the room: what the census still lists, and where Angular differs from React

The specs are in `web/src/app/surfaces/salon-room/` and `web/e2e/l4/`.

## Census lines

Each line is one the census prints for L4 (`npx tsx scripts/port-census.ts L4`), with its reason (spec 2 §5.9).

Requested by another file of the port, outside the lane's directory, or built in a template:

- `api: /api/v1/chats` — where an arrival's choices start (`?action=casting-defaults`), whose address `lib/ui/new-chat/new-chat-form.ts` builds for New Chat and for Add Character. `web/e2e/l4/company.spec.ts`, "a character is added, packs in the Green Room, and is removed", goes through it.
- `api: /api/v1/chats/[id]?action=add-participant` — `data/salon-turn.ts` asks it, since the answer is a stream. `dialogs.spec.ts`, "brings them in, tells the Green Room, and closes".
- `api: /api/v1/chats/[id]?action=bulk-reattribute` — asked through `lib/ui/salon/chat-actions.ts`'s helper. `dialogs.spec.ts`, "counts the lines, and gives them to another".
- `api: /api/v1/chats/[id]?action=impersonation-voice-preview` — asked through the same helper. `voice-rehearsal.spec.ts`, "restates at once under always, and sends what was said".
- `api: /api/v1/chats/[id]?action=toggle-avatar-generation` — asked by `RoomControls` (`surfaces/salon/room-controls.ts`, L3).
- `api: /api/v1/files/[id]?action=thumbnail` — the picture of an Atlas entry in Concepts Named, whose address `concepts-named.ts` builds in its template.
- `key: invalidate chats.detail` — nothing in the Angular Salon reads the chat under that key; it is read again with `SalonChatData.fetchChat`. The autonomous rooms' list is invalidated as in React.

Given to a component as an input, which the census does not read:

- `string: All Whispers` — `visibility-section.ts`.
- `string: Hide private whispers` — `visibility-section.ts`.
- `string: Show all whispers` — `visibility-section.ts`.
- `string: Shared Vaults` — `visibility-section.ts`. `web/e2e/l4/places.spec.ts` turns the switch.
- `string: Characters may read each other’s vaults (read-only) and the results are public to the chat. Click to lock.` — `visibility-section.ts`.
- `string: Each character’s vault is private; results from doc_* reads are whispered to the caller. Click to let them peek at each other’s dossiers.` — `visibility-section.ts`.
- `string: Turn Skipping` — `visibility-section.ts`.
- `string: Characters may pass their turn. Click to require everyone to speak.` — `visibility-section.ts`.
- `string: Every selected character must speak. Click to allow passing.` — `visibility-section.ts`.
- `string: When on, characters may pass a turn with a Host note when they have nothing to add, and the Skip button posts a Host note too. NULL/on is the default.` — `visibility-section.ts`.

An entity in React's source, or broken in another place; the same on screen:

- `string: &apos;s name exactly as typed (Cmd/Ctrl+Enter). Ask for a restatement only if you want` — `voice-dialog.ts`.
- `string: Aurora&apos;s Core Whisper` — `visibility-section.ts`.
- `string: Describe the NPC&rsquo;s personality and characteristics. Used as both description and personality.` — `create-npc-dialog.ts`.
- `string: Describe the NPC&rsquo;s physical appearance.` — `create-npc-dialog.ts`.
- `string: Please create one in Settings &rarr; Connection Profiles.` — `select-llm-profile-dialog.ts`.
- `string: The Host tells the newcomer how they came to join &mdash; but only one who arrives without the chat&rsquo;s history. Grant history access above and this note is set aside.` — `add-character-dialog.ts`.
- `string: The Story&rsquo;s Clock` — `chat-section.ts`. `web/e2e/l4/places.spec.ts` sets it.

Drawn by a shared piece, `ui/voice-rewrite-review-panel.ts` (L5):

- `string: Generating in character…` — in the review of *In Their Own Words*.

Never seen in React either, but for the first:

- `string: Failed (HTTP` — the words for a refusal with no sentence in it; Angular has the shared helper's, "Failed to restate the line in character".
- `string: No messages match the selected criteria` — the button that would say it is disabled when there are none.
- `string: Please enter a description for the NPC` — the same: Create NPC is disabled without one.
- `string: Please enter a name for the NPC` — the same.
- `string: Please select a character and connection profile` — the same: Add Character is disabled without both.
- `string: Please select a connection profile` — the same, in Create NPC and in the hand-off.
- `string: Please select both source and target participants` — the same, in Bulk Replace.
- `string: Pause` — the plain Pause button of the drawer, drawn only where the turn-mode control is not. The Salon, its one caller, always gives the control.
- `string: Resume` — the same button.

## What React says or keeps wrongly, and Angular does not

- **The floor.** A person presses *Speak as Percival* and types; a read of the chat lands meanwhile (a turn that has just closed, a background job's line). React works the turn out again from the transcript, gives it to the operator's other seat, and the composer follows it: the line goes out under the other character's name, and *In Their Own Words* is passed by, since the seat now speaking is not one taken over. Angular keeps the floor with the seat taken until somebody says the next line, or the server says whose turn it is: a Skip, a Queue or a new round (`SalonSession.takeFloor`, `releaseFloor`). `room-turns.spec.ts`, "a seat taken over gives the floor up to the server’s word". `room-seats.spec.ts`, "keeps the floor through another read of the chat, until the next line". In `web/e2e/l4/`, the flows that need the floor held are recorded differences, skipped on React: `room.spec.ts` ("a seat taken over"), `voice.spec.ts`, and the audits of the choice of speaker and the review in `room.a11y.ts`. Nothing on React's screen says that its last read has come; with Send lit first, they still failed there now and then. Angular runs them with no wait.
- **A read already under way does not undo what was just done.** React applies whichever answer lands last, so a character given back can show *Speaking as* again, and a room just paused can say that it is not, until the next read. In Angular a read that overlaps a change made in this Salon does not put the chat's old fields back (`SalonChatData.changing`: a seat taken, given back, added, edited or removed, the pause, the turn mode, composition mode, agent mode, the scene, the tools, Stop, a room's settings, a document opened, closed or deleted, the document's and the terminal's layout, and the chat's settings), and a read that comes after a newer one brings none of them. A read that ends after the write is made again; one that ends before it brings the transcript alone, and the fields follow when the write is over. No read waits for a write, so one that never answers holds up no turn. `room-seats.spec.ts`, "is not undone by a read of the chat that was already under way", "a pause is not undone by a read that overlaps it", "a seat’s own edit is not undone by a read that overlaps it" and "a write that never answers holds up no read: the transcript comes, and the fields when it is over"; `surfaces/document/salon-documents.spec.ts`, "stay open when a read of the chat that set out before one was opened comes after it"; `web/e2e/l4/places.spec.ts`, "what a person sets holds against a slower read of the chat".
- **A character who has left the chat is shown as Removed.** Their card stays in the drawer in both. React's select has no such choice, so the browser shows *Active*. `participants-section.spec.ts`, "says that a character has left, where React’s select says Active".
- **A seat that was not taken is not given the turn.** When the server refuses, or the operator says no to turning an autonomous room into a chat, React still shows the turn as that character's. `room-seats.spec.ts`, "leaves the turn where it is when the server refuses" and "asks first in an autonomous room, and nothing happens on a no".
- **A refused Queue or Dequeue puts back the queue alone.** React puts back the whole turn as it was before the request, over whatever happened meanwhile; and a summons refused because somebody is speaking leaves the character first in the queue on screen. `room-turns.spec.ts` has a test for each.
- **A Skip pressed as the last turn closes leads to the next one.** The server records a pass at once; React then refuses the turn that follows, because the stream of the last one is still closing ("One moment — the room is still speaking."), and nobody answers. In both the banner with Skip is there meanwhile. Angular waits for the floor before it asks (`TurnStreams.floorFree`): the banner's Skip, the Skip on the operator's card, Next Round, a nudge, and Send in *In Their Own Words*. One turn is asked for at a time, and the buttons are shut until it has been. While somebody is speaking it refuses without recording a pass. `room-turns.spec.ts`, "passes a turn as the last one closes, and the next speaker answers", "asks once, however often it is pressed as a turn closes" and "records no pass, and shows nobody first in the queue, while somebody speaks"; `skip-banner.spec.ts`.
- **In Their Own Words loses nothing.** `voice-rehearsal.spec.ts` has a test for each.
  - While somebody speaks, Send says so and the dialog stays. React closes it, and what was written in it is gone.
  - Words and files put in the composer during the review come back once the line has gone. React clears them.
  - The line goes out under the seat it was reviewed for, though the composer has been pointed at another, and not at all when that seat is no longer the operator's.
  - A second Send does not throw away a review that has been worked on. The sentence is new: "Your last line is still under review. Send it, or put it away, and this one may follow."
- **A scene typed in the drawer is there when its section is opened again.** React drops it when another section is opened or the drawer is folded. `chat-sidebar.spec.ts`, "keeps a scene that was typed when its section is folded".
- **Add Character asks before it throws away a join scenario.** A stray press on React's backdrop loses it. `dialogs.spec.ts`, "asks before a join scenario that was typed is thrown away".
- **A notice opened as a reply ends stays under the pointer.** The view follows a finished reply to the end a moment after it, and with the drawer and the banner in place a press in that moment opened the notice and lost it. An opened chip is also a new row to the virtual list, which made up for its whole height where it began above the view. A press in the transcript lets go of the first and holds off the second (`AutoScroll` and `transcript-virtualizer.ts`, L3's). `auto-scroll.spec.ts`, "is where it was for a reader who opens something as a reply ends, and the end for one whose press opens nothing"; `web/e2e/l5/staff.spec.ts`, "a line keeps its place when a notice opens above it".
- **A dialog takes the focus once, as it opens.** React's *Add Character* and *Create Ad-hoc NPC* put it in their first field on a timer of 100 ms, whoever has it by then, so a person already typing in another field has the rest of the sentence go into the name. In Angular the field has it as it is drawn, and only where nobody has put it elsewhere (`first-field.ts`). `dialogs.spec.ts`, "never takes the focus back from another field", once for each dialog; `first-field.spec.ts`.
- **"Take over a character" takes somebody who is there.** When the one picked has left, React's button still asks for them. `notices.spec.ts`, "takes the first when the one picked has gone".

## Until the other lanes land

- **Rebuild summary and Delete Memories say they are not ported** (L7). `room-housekeeping.ts` holds their place: L7's `ChatUpkeep` has methods of the same names.
- **The gallery** (L7), **search and replace** (L7), and the tools' dialogs (L6) open by name.

## Found on both UIs, and kept

- **Create New NPC and Summon from Lore are hidden when every character is already in the chat,** which is when they are most wanted.
- **A second character of the operator's own has a model's buttons on its card** (Speak as, Remove), where the first has Skip.
- **Concepts Named shows its small pictures** when pictures are hidden.
- **The link to a character in the toolbar and the folded strip's faces** have names that do not begin with the initial they show; **the speaker selector's listbox has no name** (`web/e2e/l4/room.a11y.ts`).
