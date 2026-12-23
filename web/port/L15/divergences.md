# L15 — The Atlas: what the census still lists, and why

Each line is one the census prints for L15 (`npx tsx scripts/port-census.ts L15`), with its reason (spec 2 §5.9). All are the same case: the string is assembled differently but reads the same on screen. React writes a curly quotation mark or apostrophe as a JSX entity, and the census compares the source text. The specs are in `web/src/app/surfaces/atlas/`.

- `string: &rdquo;` — the closing quotation marks of the overlap notices. `atlas-entry-editor.spec.ts`, "shows its own overlap notices of both kinds, while the term is on the page", reads both sentences whole.
- `string: &rdquo; is` — the same notices, the same test.
- `string: &rdquo;. Only one of them will be told of when it is spoken.` — the same notices, the same test.
- `string: &rsquo;s name or alias, and a person&rsquo;s name always wins — this term will never match the entry.` — the same notices, the same test.
- `string: , also answers to &ldquo;` — the same notices, the same test.
- `string: Note: &ldquo;` — the same notices, the same test.
- `string: Note: another reachable entry, &ldquo;` — the same notices, the same test.
- `string: Brahma&rsquo;s answer did not come back in proper order, so all of it has been kept as what is known, under the name you gave. Set the rest to rights in the editor.` — `atlas-lore-wizard.spec.ts`, "an error lands back on the inputs; an unstructured answer is flagged", reads the sentence.
- `string: Bring In the Card&rsquo;s Lorebook (` — `atlas-control-dialog.spec.ts`, "offers a character’s card’s lorebook while some is not filed", finds the button by its words.
- `string: No pictures yet. A picture is for you — it shows in the browser and in the chip&rsquo;s card, and is never shown to a painter. Generate draws from the graphic prompt (or the name, when there is none).` — `atlas-entry-editor.spec.ts`, "is updated under its own tier, and has pictures", reads the sentence.
- `string: Other words it answers to — &ldquo;lander&rdquo;, &ldquo;the car&rdquo;. Press Enter or a comma after each; Backspace in an empty field takes the last one off. Plurals are yours to add.` — `alias-input.spec.ts`, "is described by its hint: the Atlas’s, or its host’s", reads the sentence.
- `string: always-on (&ldquo;constant&rdquo;) in SillyTavern, and` — `atlas-lorebook-import-dialog.spec.ts`, "previews a file, files it, and says what came of it", reads the sentence.

## Parts drawn by other lanes

Not census lines: places where L15 leaves room for a component another lane ports.

- **The Markdown field's toolbar, its "edit source" toggle and its `:` and `\` typeaheads** (`components/markdown-editor/MarkdownLexicalEditor.tsx`, L8). An entry's Knowledge and the wizard's Further details mount `qt-rich-editor` alone, in the same frame (`atlas-markdown-field.ts`), as L10's group page does.
- **The chips in a chat, "Concepts Named" and the Atlas button in the Salon** (`components/chat/MentionChip.tsx`, `ChatConceptsNamed.tsx`, L3 to L5). `web/e2e/l15/chip.spec.ts` proves the flow on React and is declared `notPortedYet` on Angular. The Salon opens the Atlas with the root service `AtlasDialog` (`atlas-dialog.ts`).
- **Saving a picture to a document store** (`components/chat/SaveImageDialog.tsx`, L3): the viewer's Save button says it is not ported until `SAVE_IMAGE_DIALOG` is provided.
- **The project page's card** (L17) mounts `qt-atlas-panel` (`AtlasPanel`). **The character page** (L11) opens `AtlasDialog` with the character. **The disguise editor** (L16) uses `qt-atlas-alias-input` (`alias-input.ts`).
