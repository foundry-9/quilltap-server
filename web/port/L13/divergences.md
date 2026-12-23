# L13 — The Wardrobe: what the census still lists, and why

Each line is one the census prints for L13 (`npx tsx scripts/port-census.ts L13`), with its reason (spec 2 §5.9). In all but one of the strings the sentence is the same on screen: React writes an apostrophe or a quotation mark as a JSX entity (`&apos;`, `&quot;`) and the census compares the source text. The specs named are under `web/src/app/surfaces/wardrobe/`, and read the sentence as it is drawn.

- `api: /api/v1/characters/[id]` — the same request, made by `injectCharacter`; see the next line.
- `key: read characters.detail` — the same read, made from outside the lane's directory: the pronoun-aware filter asks `injectCharacter` (`web/src/app/data/character.ts`), the one read of a character's record, where React's `use-pronoun-guidance-filter.ts` writes the query out. `web/src/app/surfaces/wardrobe/wardrobe-control-dialog.spec.ts`, "keeps to the pronouns the character's record gives", sees the request and its effect.
- `string: &quot;` — the same mark on screen: the quotation marks round what is transferred and in the hints' placeholder. `import-from-image-modal.spec.ts`, "takes a picture and only a picture, not too large", reads them.
- `string: Be advised that some of these will retire from the present list, which is keeping to this character&apos;s pronouns.` — the same sentence on screen. `pronoun-guidance-scope-dialog.spec.ts` reads it.
- `string: Edit any field below before importing. Deselect items you don&apos;t want.` — the same sentence on screen. `import-from-image-modal.spec.ts`, "has the usual model read it, or another", reads it.
- `string: For whom is this piece cut? Tick the pronouns of the characters it is meant for, and the wardrobe will tactfully keep it out of everyone else&apos;s offerings --- no gentleman need be handed a ball gown he never asked for. Leave every box empty and it is offered to all. Anyone may still wear it if they ask for it by name.` — the same sentence on screen. `item-editor/item-editor.spec.ts`, "counts the short texts and says what the portrait cue is for", reads it.
- `string: No wardrobe items found. Add items in the character&apos;s wardrobe tab.` — never drawn by React. `outfit-selector.tsx` shows it when `items.length === 0 && wardrobeFetched`, and `wardrobeFetched` is `!loading && items.length > 0`, so the two can never both hold. Angular leaves the branch out and draws the empty composer, as React does.
- `string: Off by default this outfit layers onto whatever&apos;s already worn. Check it to clear its designated slots first.` — the same sentence on screen. `item-editor/item-editor.spec.ts`, "covers what its pieces cover, and may claim more", reads it.
- `string: Pressed into every garment&apos;s album, and the outfit&apos;s too. Untick it to leave the albums blank.` — the same sentence on screen. `import-from-image-modal.spec.ts`, "makes the pieces, then the outfit the model named, with one photograph between them", reads it.
- `string: The photograph will be kept as each piece&apos;s first picture` — the same sentence on screen. The same spec reads it.
- `string: wardrobe, garment by garment, and compare each portrait cue — the short phrase whispered to the portraitist and the Lantern — with the piece&apos;s description. Blank cues are filled in, contradictory ones set right, and every one kept to` — the same sentence on screen. `image-prompt-optimizer-modal.spec.ts`, "says whose wardrobe it will read and what it leaves out", reads it.

## Parts drawn by other lanes

Not census lines: places where L13 leaves room for a component another lane ports, and what it leaves for others to open.

- The save dialog (`components/chat/SaveImageDialog.tsx`, L3): `SAVE_IMAGE_DIALOG` in `web/src/app/surfaces/item-browser/item-image-viewer.ts`, as L14 left it.
- The formatting toolbar and *Edit markdown source* above a Markdown field (L8): they go in `web/src/app/ui/markdown-field.ts`, which the item's description and the dressing instructions use.
- Opening the Wardrobe from a participant's card in the Salon (L4) and from a character's page (L11) is for those lanes: they call the root service `WardrobeDialog` (`web/src/app/surfaces/wardrobe/wardrobe-dialog.ts`). It mounts itself on the window, so the shell needs no line for it. `web/e2e/l13/in-a-chat.spec.ts` is the flow L4 makes pass.
- Ready to be embedded: `qt-outfit-slots-preview` for the Green Room (L4), `qt-can-choose-outfit-toggle` for the character page (L11) and `qt-wardrobe-reference-picker` for Pascal's Workbench (L27).
