# L31 — Help: what the census still lists, and where Angular differs from React

The specs are in `web/src/app/surfaces/help/` and `web/e2e/l31/`.

## Census lines

Each line is one the census prints for L31 (`npx tsx scripts/port-census.ts L31`), with its reason (spec 2 §5.9).

Drawn by a shared piece already ported, the composer `ui/help-chat-composer.ts` (L29):

- `string: Attach files` — `ui/help-chat-composer.spec.ts`; Help gives the composer no attachments, as React's does not.
- `string: Attachments to send` — the same.
- `string: Message` — the same. `web/e2e/l31/help.spec.ts` finds the box by it.
- `string: Remove` — the same.
- `string: Send` — the same. `web/e2e/l31/help.spec.ts` presses it.
- `string: Uploading…` — the same.
- `string: Waiting for the attachments to finish uploading` — the same.

Assembled differently, the same on screen (an entity in JSX, the character itself here):

- `string: &rdquo;` — `guide-tab.spec.ts`, "matches titles at once, and the pages’ words when the server has said".
- `string: No topics match &ldquo;` — the same test.
- `string: Ah, a fresh arrival! Splendid. Whether you&apos;ve come to craft characters of uncommon depth or simply to see what all the fuss is about, these guides shall serve as your faithful valet through the proceedings.` — `guide-tab.spec.ts`, "welcomes a newcomer, whose links open their pages".

Dead code:

- `string: Open this page in Quilltap` — the reader's blockquote branch looks for the Markdown `](…)` in text whose link has already been drawn, so it never matches, and the line stays a block quote with a link in it. The link itself carries the same words from the page. `guide-tab.spec.ts`, "draws the page for a person: without what is for the characters, its links as buttons", and `web/e2e/l31/help.spec.ts`, "a help button opens its page, and the page opens its screen", press it, the second on both UIs.

## What a person has written is not lost where React loses it, and a conversation is not misstated

Each has a spec in `help-dialog.spec.ts`, named here.

1. **A question the server never took comes back to the composer.** In React a send that is refused, or that never arrives, leaves the question in a bubble until the transcript is next read, and then it is gone. Angular reads the conversation after a failed turn: a question the server has stays in it, and one it has not goes back. "gives a question back when the server never took it, and leaves one it has in the conversation".
2. **Words typed while a conversation is being started are kept,** below the question that comes back if it cannot be. React writes over them. "gives the question back, above what was typed since, when the conversation cannot be started".
3. **A question given back once does not come back again over a newer one.** React keeps it as the composer's seed, so opening a past conversation and returning puts the old question over the draft. "gives a returned question back once, and not over a newer one".
4. **A conversation that cannot be read says so.** React shows "Ask a question to get started", as if it were empty. "says a conversation could not be read, rather than nothing".
5. **An error and the pages offered stay with their conversation.** React shows the last one's error, page buttons and related pages over the next one opened. "ends a reply when its conversation is left (#303), with the pages it pointed to".
6. **A new conversation is in Recent Help Chats at once.** React does not read the list again within 30 seconds of the last reading, so it may be missing. "lists a new conversation at once".
7. **The end of a reply does not take the caret** from someone typing elsewhere: Help floats over a page that stays in use. React took it, and could also leave Help's own box without it after a slow read; both are fixed there (`lib/ui/composer-caret.ts`, #807). "leaves the caret with somebody typing elsewhere when a reply ends".

## Other differences

- **`quilltap:help-chat-last-id` is not kept.** React stores the last conversation's id and never uses it: every way of opening Help clears it first.
- **A code block in an answer** is coloured by the renderer's highlighter, and an unlabelled one has no dark ground. That is `qt-message-body`'s (`web/port/L3/divergences.md`, "Other differences").
- **A `qtap://` link in a help page** would be alive here; React's renderer blanks its address. No help page has one.

## For other lanes

- **Diagrams (L8).** No help page has a diagram fence to draw today. The reader hands each drawn page to `DOCUMENT_EMBEDS` with no document, as `qt-message-body` does; React draws a help page's diagrams in the Clean style, whatever a chat's is.
- **The Brahma Console (L26).** `ui/console-bubble.ts` (`qt-console-bubble`) is React's `ConsoleBubble`, for its rows too.
- **The doors.** `HelpChat` (`surfaces/help/help-chat.ts`) is both `HelpTopics` and `HelpChatDoor`, provided in `app.config.ts`. A surface opens Help at a page with `qt-help-topic-button`, or `inject(HelpTopics).openHelpTopic(slug)`.
