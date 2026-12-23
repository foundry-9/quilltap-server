# L8 — Document Mode and the document editor: what the census still lists, and why

Each line is one the census prints for L8 (`npx tsx scripts/port-census.ts L8`), with its reason (spec 2 §5.9). The specs are in `web/src/app/surfaces/document/`, `web/src/app/surfaces/document-standalone/` and `web/src/app/ui/`.

## Dead in React

`/salon/[id]` redirects to the workspace (`app/salon/[id]/page.tsx`), where every document and terminal is a tab (`SalonModePanes`). The single-page Salon's split, and the document pane's way of filling it, are therefore never drawn; `DocumentPane` itself hides its Maximize button inside a workspace tab.

- `hook: qt-doc-pane` — `SplitLayout.tsx`, the single-page split. The class stays in the stylesheet and its theme specimen is drawn (`surfaces/theme-specimens/`).
- `string: Resize chat and right pane` — `SplitLayout.tsx`.
- `string: Resize document and terminal panes` — `RightPaneVerticalSplit.tsx`.
- `string: Maximize` — the pane's button outside the workspace.
- `string: Maximize document` — the same.
- `string: Show chat` — the same.
- `string: Open this conversation in the workspace to bring its` — `PortalHost` outside the workspace; L9 records it for the terminal's half.
- `string: terminal` — the same sentence.
- `string: to life here.` — the same sentence.

## The same words, assembled differently

- `string: &middot;` — a recent document's "Reopen · Ledgers". `document-picker-modal.spec.ts`, "are what the chat can reach, each store on one shelf", reads it.
- `string: files` — "The Orchard files", the same test.
- `string: Current project` — the project's name when the host has none, in the same row.
- `string: General library` — the same test reads the row.
- `string: Project library` — the same row.
- `string: Quilltap General, the store every chat shares` — the same test.
- `string: New blank document` — `document-picker-modal.spec.ts`, "of a blank or a recent document asks for it, and closes".
- `string: Create an empty Markdown document` — the same button.
- `string: A blank sheet. Write the diagram&apos;s source below and the drawing appears here.` — an entity in React; `document-diagram-editor.ts` writes the apostrophe.
- `string: Upload the new file with a modified name (e.g., &quot;file (1).pdf&quot;).` — `file-conflict-dialog.ts`, on one line with its label.
- `string: \u2014` — the frontmatter table's dash (below).
- `string: (markdown source)` — `web/src/app/ui/markdown-field.ts`; `markdown-field.spec.ts` reads "Notes (markdown source)".
- `string: Markdown editor` — the same file.
- `string: Markdown source` — the same file.
- `string: Failed to open document` — `web/src/app/workspace/search/open-document-from-search.ts` (A5).

## What is different on purpose

React's side is left as it is; each of these is a loss of text or a wrong mark in React that the Angular pane does not have.

- **The first edit is always an edit.** React takes the first thing its editor reports for the document read back, and says Saved. A toolbar button pressed before anything is typed, or text typed in the same frame as the first click, is shown and never written. The Angular editor reports only edits, so nothing is absorbed. `web/e2e/l8/standalone.spec.ts`, "a block button pressed before the text is clicked is saved".
- **A key is saved by the blur that follows it.** React's editor reports 16 ms late, so a save made in that time misses the last key until the next one.
- **Text under a frontmatter fence that ends the file starts on a line of its own.** React writes it against the fence (`---Private.`), which is then no fence, and the file's policy flags no longer hold. The same file, "text under a frontmatter fence that ends the file goes on a line of its own".
- **Frontmatter typed or pasted into the rich editor is written once.** While the editor still holds such a block as its text, React takes the block out of the file at every edit and puts it in front again, so the next key doubles it. In Angular the block in front is the one that was there when the editor was made; a new one is text until the document is next opened or its view changed. `document-pane.spec.ts`, "writes a frontmatter block pasted into the editor once".
- **Leaving the source view changes nothing by itself.** React's editor, made anew, reports its own spelling of the text, which can be saved.
- **What is typed or saved while a document is read again is kept** (`chat-documents.spec.ts`, "is not shown over text typed, or saved, while it was being read"). React asks whether anything is unsaved only before it reads.
- **A file a character moved is followed with text unsaved** (the same file, "is followed when a character moves it, even with text unsaved"), and **a save during a rename goes to the new path**. React writes to the old path, which makes the old file again.
- **An edit reported by an earlier load of the document is dropped** (`DocumentEdit.version`).
- **A document whose tab is closed keeps its tab closed** while its last save is on its way; React opens it again for a moment.
- **The margin marks only what is changed.** React marks every block of a document just opened: it reads the baseline before the text is in the editor.
- **The frontmatter table's dash is a dash.** React's shows the characters `\u2014`.
- **The file-conflict dialog says "Skipping..."** while it skips; React's keeps "Skip Upload".


## In the Salon

`surfaces/document/salon-documents.ts` (`qt-salon-documents`) is mounted once by the Salon's view, which provides `ChatDocuments`: it ties the documents to the chat, follows a character's `doc_*` results and the end of each turn, answers the document keys, and draws the panes. `surfaces/document/salon-pieces.ts` fills L3's slot `formatting-toolbar` and its dialogs `document-picker` and `file-conflict`. A message's diagrams are drawn by `DOCUMENT_EMBEDS` in its author's hand. `web/e2e/l8/chat.spec.ts` proves the flows on both UIs.

The same on both UIs, and kept:

- **A document opened by a `qtap://` link gets its tab in the pane that has the focus,** over the chat; one opened from the picker goes opposite the chat. The composer's button goes on saying "Open document" until the chat is next read.
- **A reader at the end of a long chat is left some way above it when a document opens beside it,** because the narrower lines are taller. The Salon's scroller (L3) follows a change of height only.
