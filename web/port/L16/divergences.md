# L16 — Disguises: what the census still lists, and why

Each line is one the census prints for L16 (`npx tsx scripts/port-census.ts L16`), with its reason (spec 2 §5.9). The specs are in `web/src/app/surfaces/disguises/`. In the first four the string is assembled differently but reads the same on screen: React writes a curly quotation mark or apostrophe as a JSX entity, and the census compares the source text.

- `string: A tailor&rsquo;s copy of a character&rsquo;s outward particulars — name, aliases, pronouns, age, identity, description and physical description — made once, with no thread left between them. Give it a new name to wear their own face under a false one. It will hang in` — the string is assembled differently but reads the same on screen: `disguises-library.spec.ts`, "files a new disguise and a copy in the folder being browsed", reads the paragraph.
- `string: Other names the disguise answers to — &ldquo;the Count&rdquo;, &ldquo;Orlov&rdquo;. Press Enter or a comma after each; Backspace in an empty field takes the last one off. Up to` — the string is assembled differently but reads the same on screen: `disguise-editor.spec.ts`, "reads its hints as React words them", reads the hint.
- `string: Pieces from the wardrobe that go on with the disguise and come off with it. Each is looked for in the wearer&rsquo;s own reach when the disguise is put on; one that cannot be found is quietly left on the hanger.` — the string is assembled differently but reads the same on screen: the same test.
- `string: waiting. They go to the wearer&rsquo;s own inbox when someone next puts this disguise on.` — the string is assembled differently but reads the same on screen: `disguise-editor.spec.ts`, "reads the letters waiting for it, and discards one", reads the sentence.
- `string: now` — the React line is dead code: `DisguiseDialog.tsx` writes it as the end of an earlier wearing that has none (`w.to ? formatDate(w.to) : 'now'`), and the list it maps keeps only wearings whose `to` is not null.

## Parts drawn by other lanes

Not census lines: places where L16 leaves room for a component another lane ports, or waits to be mounted by one.

- **"Arrives as"** in Add Character (L4) and Merge From (L7): each mounts `qt-disguise-selector` (`disguise-selector.ts`), with `chatId`, as New Chat does with `projectId` (`web/src/app/surfaces/new-chat/new-chat-form.ts`).
- **"A Change of Face"** in the Salon (L3, L4): the participant card's mask button mounts `qt-change-of-face-dialog` (`change-of-face-dialog.ts`) with `@if`. `web/e2e/l16/wearing.spec.ts` and `disguises.a11y.ts` hold the flow and the audit under `notPortedYet`; until then `change-of-face-dialog.spec.ts` covers it.
- **The Salon's overlay** (L3, L4, L5): the Salon reads the ledger once with `injectDisguiseLedger(chatId)` (`wearing-data.ts`) and provides its `overlay` as `DISGUISE_OVERLAY` (`disguise-overlay.ts`); a card, the collapsed strip and Compose Mail read it with `injectDisguiseOverlay()`. A line with no portrait draws `qt-disguise-placeholder-avatar` (`disguise-preview.ts`). The names and faces by time are `lib/ui/disguises/ledger-overlay.ts`.
- **Saving a portrait to a document store** (`components/chat/SaveImageDialog.tsx`, L3): the viewer's Save button says it is not ported until `SAVE_IMAGE_DIALOG` is provided.
