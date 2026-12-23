# L26 — The Brahma Console: what the census still lists, and where Angular differs from React

The specs are in `web/src/app/surfaces/brahma/` and `web/e2e/l26/`.

## Census lines

Each line is one the census prints for L26 (`npx tsx scripts/port-census.ts L26`), with its reason (spec 2 §5.9). All are drawn by a shared piece already ported.

- `hook: qt-select` — `ui/inline-brahma-profile-select.ts` (L23), in the Settings card and on a project's page, not in the Console. `ui/inline-brahma-profile-select.spec.ts`.
- `string: (a profile that has since left the building)` — the same.
- `string: — tool use switched off, so passed over` — the same.
- `string: — your default` — the same.
- `string: Attachments` — `surfaces/theme-editor/calliope/console-message-attachments.ts` (L29). `calliope.spec.ts` there; `web/e2e/l26/console.spec.ts` finds the list by it.
- `string: This file is no longer where it was left` — the same.
- `string: Upload failed` — `data/console-attachments.ts` (L29). `data/console-attachments.spec.ts`.
- `string: Failed to send message` — `data/console-stream.ts` (L29). `data/console-stream.spec.ts`.

## What a person has written is not lost where React loses it, and nothing is misstated

Each has a spec in `console.spec.ts` unless another file is named.

1. **A question that could not be asked stays in the composer, with its files.** In React the box is cleared at once: a conversation that will not open leaves the question nowhere on screen, and gives no reason unless the Writing Assistant is on; a send the server refuses leaves it in a bubble that is gone when the transcript is next read. "keeps the question when no conversation can be opened, and says why"; "gives a question back when the server would not take it".
2. **Words not yet sent stay when one goes to past conversations and back.** React has a composer for each and throws the words away; Angular has one, under both. The floating Console keeps them while it is hidden too. "keeps words not yet sent when the page above the composer changes".
3. **A reply, its thinking and its error stay in the conversation they belong to.** React has one stream for each Console: open another conversation while an answer is arriving, and the answer is drawn there; ask something there, and the first answer is no longer read. "keeps each reply to its own conversation".
4. **"Overwrite it" writes over the file that was found, and nothing else.** In React, choosing another store or folder after "A file of that name already sits there" leaves that button as it was and Save disabled, so the one way on writes over the file in the folder no longer chosen. Angular withdraws the offer when the place changes. `writing-output-card.spec.ts`, "offers to write over a file only in the place where it is".
5. **A list or a conversation that cannot be read says so.** React shows "No prior conversations", "A direct line to the engine of your choosing…", "No projects on the books" and the like, as if there were nothing. "says the past conversations could not be read, rather than that there are none"; "says it could not be read, rather than that nothing was said"; `context.spec.ts`, "says a list could not be read, rather than that there is nothing".
6. **A conversation that could not be deleted stays in the list, and the reason is given.** React takes it off the list and says nothing. "asks before deleting only when files go too, and keeps one that would not go".
7. **An engine that could not be changed goes back to what it was, with the reason.** React goes on showing the one chosen. "shows the engine chosen at once, and the old one again if it could not be had".
8. **A query's answer that cannot be read is shown as it came.** React says "0 rows" and "No rows returned." (its card has the text and never draws it). `sql-card.spec.ts`, "shows an answer it cannot read as it came, not as no rows".
9. **A turn that ends in an error is followed by reading the conversation again,** so what the server kept of it (the question, the queries run) is shown. "keeps the question and says why when a lock stops the answer before it has begun".
10. **The end of a reply does not take the caret** from someone typing elsewhere; React moves it to the Console 100 ms after a reply ends. "leaves the caret with somebody typing elsewhere when an answer ends".

## Other differences

- **While the profiles are being read** the launcher shows its past conversations and no word about engines. React says "The Console wants for an engine that may use tools" until they are in.
- **The first reading of a conversation is drawn once both its messages and its mode are in,** so a finished piece is not drawn as a plain answer first.
- **A download in the desktop app** goes through its Save dialog, as every other download there does (`triggerDownload`).
- **The File name box is read-only, not disabled, while a piece is being filed,** so it keeps the caret.
- **The table of a query's rows** is a region that can be reached and scrolled from the keyboard.
- **An error is announced** (`role="alert"`).
- **The query in a card** is drawn on the card's own ground, as every code block is in Angular; React's is on a dark one. That is `qt-message-body`'s (`web/port/L3/divergences.md`, "Other differences").
- **In the save dialog** the top of the store is chosen from the start. In React nothing is, once the stores have been read before, and Save waits for a folder to be clicked. That is the picker's (L14).

## For other lanes

- **The door.** `FloatingConsole` (`surfaces/brahma/floating-console.ts`) is the shell's `BrahmaConsoleDoor`, provided in `app.config.ts`. It draws the Console's button on the window when the shell first asks for the door.
- **The agent-run log is not in the Console.** Its own stream shows its work; the log is for a run with no stream, and React mounts none here.
- **`qt-document-destination-dialog` has a `destinationChanged` output** and `qt-destination-picker-dialog` a `highlightChanged`, for a caller whose words about a place hold only for that place.
