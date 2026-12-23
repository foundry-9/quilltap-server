# L29 — Calliope's Atelier: what the census still lists, and why

Each line is one the census prints for L29 (`npx tsx scripts/port-census.ts L29`), with its reason (spec 2 §5.9).

Written as an HTML entity in JSX and as the character itself in the Angular template. The string is assembled differently but reads the same on screen; the census compares the source text. The specs are in `web/src/app/surfaces/theme-editor/`.

- `string: &ldquo;` — an entity in JSX, the character here. `calliope/calliope.spec.ts`, "opens on her latest conversation, with her tools in quiet lines and a card for each proposal".
- `string: &rdquo;` — an entity in JSX, the character here. `calliope/calliope.spec.ts`, "opens on her latest conversation, with her tools in quiet lines and a card for each proposal".
- `string: &rdquo; and its proposals will go, with any pictures attached to it that still sit in the Calliope folder of Quilltap General. What you have kept stays in the draft.` — an entity in JSX, the character here. `calliope/calliope.spec.ts`, "deletes a conversation once confirmed".
- `string: An SVG is drawn in the colour of the text around it, as Quilltap&rsquo;s own icons are, so draw it in one colour on a clear ground. A WebP is drawn exactly as it is, colours and all.` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "uploads a replacement, shows a refusal in the dialog, and removes an override".
- `string: An empty name or description keeps Quilltap&rsquo;s own, shown greyed in the box.` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "renames a subsystem and gives it a picture, and shows a refusal in place".
- `string: Author&rsquo;s email (optional)` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "saves only what changed of the author, licence, tags and dark mode".
- `string: Author&rsquo;s web address (optional)` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "saves only what changed of the author, licence, tags and dark mode".
- `string: Keyframe names are made unique, so an animation never collides with the house&rsquo;s own.` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "explains custom CSS and begins a stylesheet".
- `string: On &ldquo;` — an entity in JSX, the character here. `calliope/calliope.spec.ts`, "opens on her latest conversation, with her tools in quiet lines and a card for each proposal".
- `string: Quilltap&rsquo;s own` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "renames a subsystem and gives it a picture, and shows a refusal in place".
- `string: Tell her the look you are after &mdash; a mood, a palette, a period, a picture &mdash; and she will set down proposals for you to try, keep or discard.` — an entity in JSX, the character here. `calliope/calliope.spec.ts`, "opens on her latest conversation, with her tools in quiet lines and a card for each proposal".
- `string: The font&rsquo;s own tables could not be read` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "reads each file, marks the guesses, asks the licence once, and adds the batch".
- `string: The font&rsquo;s own tables forbid embedding` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "lists a family’s faces with licence, the WOFF2 mark and the embedding flag".
- `string: The samples are drawn in the draft&rsquo;s fonts while the preview is on.` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "lists a family’s faces with licence, the WOFF2 mark and the embedding flag".
- `string: The theme&rsquo;s details` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "saves only what changed of the author, licence, tags and dark mode".
- `string: The theme&rsquo;s licence` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "saves only what changed of the author, licence, tags and dark mode".
- `string: The theme&rsquo;s own named values. Point a token at one with its &ldquo;Follows&rdquo; choice, and every token that follows it changes when it does.` — an entity in JSX, the character here. `theme-editor-view.spec.ts`, "repaints what follows one, and points a token at one and back".
- `string: The theme&rsquo;s “` — an entity in JSX, the character here. `controls/value-control.spec.ts`, "marks the weights the font in force declares".
- `string: This draft&rsquo;s tokens cannot be read, so there is nothing to edit.` — an entity in JSX, the character here. `theme-editor-view.spec.ts`, "says a draft that is gone could not be found, and one it cannot read is not for editing".
- `string: WOFF2, WOFF, TrueType or OpenType; several at once for a family&rsquo;s weights.` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "lists a family’s faces with licence, the WOFF2 mark and the embedding flag".
- `string: icon goes back to Quilltap&rsquo;s own, and its file leaves the draft unless something else uses it.` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "uploads a replacement, shows a refusal in the dialog, and removes an override".
- `string: leaves the theme&rsquo;s font list.` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "edits a face, and removes one after an alertdialog".
- `string: must name one of this draft&rsquo;s images.` — an entity in JSX, the character here. `assets/asset-sections.spec.ts`, "explains custom CSS and begins a stylesheet".

Joined from other pieces:

- `string: : does not come down to one colour` — the string is assembled differently but reads the same on screen: one expression joins the label and the words. `theme-editor-view.spec.ts`, "names what a swatch shows, and counts the pairs that fall short".
- `string: pair falls` — the string is assembled differently but reads the same on screen: "contrast pair falls" is one word choice here. The same test.
- `string: pairs fall` — the same, for more than one. The same test.

Not census lines:

- Calliope's messages are drawn by `qt-markdown-view`. React's `MessageContent` adds to them the copy button on a code block, `qtap://` links and diagram fences; those belong to L3 (and L8, L24), and nothing in this lane changes when they reach the shared view.
- The help button beside the page heading ("Help: Theme Editor") is drawn by `qt-page-title` and shows nothing until L31 provides `HelpTopics`.
- The Files section's link "Open Quilltap General in the Scriptorium" opens the `scriptorium` tab, which is L19's.
