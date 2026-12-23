# L5 — The Salon's announcements and Staff: what the census still lists, and where Angular differs from React

The specs are in `web/src/app/surfaces/salon-staff/` and `web/e2e/l5/`.

## Census lines

Each line is one the census prints for L5 (`npx tsx scripts/port-census.ts L5`), with its reason (spec 2 §5.9).

Requested by another file of the port, outside the lane's directory (`web/src/app/data/salon-staff.ts`, the lane's requests):

- `api: /api/v1/chats/[id]/custom-tools` — `data/salon-staff.ts` asks its actions; React names the path alone only as the stem of them.
- `api: /api/v1/chats/[id]/custom-tools?action=interventions` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]/messages` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]/messages/[messageId]?action=cancel-external-turn` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]/messages/[messageId]?action=resolve-external-turn` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]?action=announcement` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]?action=announcement-preview` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]?action=cancel-inform` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]?action=inform` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]?action=informs` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]?action=mailbox` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]?action=retry-image-uncensored` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]?action=send-mail` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]?action=storyteller-ask` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]?action=storyteller-lie` — `data/salon-staff.ts` asks it.
- `api: /api/v1/chats/[id]?action=storyteller-round` — `data/salon-staff.ts` asks it.
- `key: invalidate chats.storytellerRound` — `storyteller-board.ts` invalidates it through a name for the key (`this.key()`), which the census does not follow. `storyteller-board.spec.ts`, "says why a round would not close, and folds to a line once one has", sees the read.

Said by the session (`web/src/app/surfaces/salon/salon-session.ts`), which holds both picture retries:

- `string: Backdrop commissioned from the uncensored desk` — `SalonSession.retryBackground`.
- `string: Failed to queue the backdrop` — `SalonSession.retryBackground`.
- `string: The Concierge has taken the commission across the street…` — `SalonSession.retryPicture`; `announcements.spec.ts`, "has a refused picture painted elsewhere, and says why he will not".
- `string: The uncensored desk could not produce the picture` — `SalonSession.retryPicture`.
- `string: The uncensored desk has delivered the picture` — `SalonSession.retryPicture`.

Assembled differently, the same on screen:

- `string: Failed to load characters:` — `insert-announcement-dialog.ts` puts the noun in the sentence.
- `string: Failed to load connection profiles:` — `insert-announcement-dialog.ts` puts the noun in the sentence.
- `string: Fetching the address book&hellip;` — an entity in React's source.
- `string: Rummaging through the postbox&hellip;` — an entity in React's source.
- `string: There&rsquo;s no one else to address a letter to.` — an entity in React's source.
- `string: You aren&rsquo;t playing anyone in this scene, so there&rsquo;s no one to sign the letter.` — an entity in React's source. `dialogs.spec.ts`, "has nobody to sign it where the operator plays nobody", reads it.

Nothing to port:

- `hook: qt-formatting-button` — named only in a comment of `components/chat/InformDialog.tsx`.
- `hook: qt-formatting-toolbar` — named only in a comment of `components/chat/InformDialog.tsx`.

## What a person has written is not lost where React loses it

Each has a spec, named here.

1. **A note, a letter or an announcement half written is not thrown away by an Escape** or by the close button: it asks, in the words `qt-modal` uses. React's floating dialogs close at once, and any Escape in the window closes them. Cancel still discards. `dialogs.spec.ts`, "is not thrown away by an Escape: it asks, and Cancel does not", and `web/e2e/l5/staff.spec.ts`, "a letter half written".
2. **A reply pasted for the Courier is kept** while its row is out of the page. React keeps it in the row, which a scroll or a visit to another tab takes away. `announcements.spec.ts`, "keeps a pasted reply when its row is taken away, and gives it up once it is sent", and `web/e2e/l5/staff.spec.ts`, "keeps the pasted reply while the operator looks elsewhere, and takes it". It is not kept over a reload.
3. **A proposal mended by hand is not dropped unasked** when the audience is changed, on *Edit seed*, or on *Regenerate*; and a *Regenerate* that fails leaves the one there was. React clears it before it asks. `dialogs.spec.ts`, "is put in an absent character's own words, which can be mended before it goes".
4. **A figure is not changed under the hand that types it** in a held roll. React writes each keystroke back through a number, so in a consequence's value "1." becomes "1" and the 5 that follows makes 15; a die's face counts as 0 while it is empty. In Angular a field shows the reckoned value once it is left (`ui/shown-value.ts`). `held-rolls.spec.ts`, "lets a consequence be mended, stopped, or left to the table" and "has dice, a face at a time".
5. **The preview of a held roll is of the last change made.** React shows whichever answer comes last. `held-rolls.spec.ts`, "shows the answer to the last question, though an earlier one comes later".

## Other differences

- **A line keeps its element when the chat widens or narrows past the Call Board,** so one being edited keeps its caret. React draws it anew. `call-board.spec.ts`, "gives each row the board's cell first, and the column back when the chat narrows".
- **A refused Courier reply is explained in the server's sentence.** React shows the raw body of the answer, braces and all. `announcements.spec.ts`, "keeps the reply, and says why, when it is refused".
- **"Open larger", closed from inside,** does not open again by itself with its entry. `call-board.spec.ts`, "opens a change to a document larger, and the wide view goes with its entry".
- **The off-scene characters have their portraits** in Insert Announcement. React reads a field (`avatarUrl`) the character list does not send, so it always draws a plain disc.
- **The Storyteller's buttons also wait for a line being re-rolled** and for a turn that is closing; the run would have been refused.

## Found on both UIs, and kept

- Compose Mail says "There's no one else to address a letter to" when the character list could not be read.
- A whisper's reply that fails on the server is not reported to the person who whispered: the stream is read to its end and not looked at.
- `web/e2e/l5/staff.a11y.ts` lists five axe findings in both that touch this lane: the toolbar's "H1" is named "Heading 1 (H1)"; the list of characters scrolls with nothing in it to focus while a proposal is weighed; a card of the Storyteller's board is a button that holds a checkbox; that checkbox is under 24 pixels; "→ failure" in a held roll is short of contrast.

## Until the other lanes land

- **The log of an oracle asked again** (`AgentRunLog`, L6) has its place in the held roll: the slot `agent-run-log`. React's is the `inline` variant there and the `strip` above the composer. The slot takes no input, so L6 gives it one if the two are to differ.
- **Whispering is opened by a participant's card (L4):** `SalonDialogs.open('whisper', { participantId })`. The Concierge's off-duty hint for the sidebar is `qt-concierge-off-duty-hint` (`salon-staff/concierge-mark.ts`).
- **"Try uncensored" on a tool's picture (L6)** calls `SalonSession.retryPicture(toolMessageId)`, where `canTryUncensored()` is true.
- **Scene dividers on the Call Board (L7).** In React's board mode a close that ended on a notice is drawn above the line the notice precedes, and one that ended on a notice after the last line in that row. The slot `scene-dividers` is given only the line; a row's notices are `renderItemNotices(item)` over `session.renderItems()`. The transcript draws no divider in a `notice-tail` row, or after a group of chips, yet.
