# L19 — The Scriptorium: what the census still lists, and why

Each line is one the census prints for L19 (`npx tsx scripts/port-census.ts L19`), with its reason (spec 2 §5.9).

- `string: Failed to browse` — unreachable. It is the fallback in `app/scriptorium/components/DirectoryPicker.tsx` for a thrown value that is not an `Error`; its `fetch` and its own check throw only `Error`s, so their words, or "Failed to browse directory", are always shown. `web/src/app/surfaces/scriptorium/store-dialogs.spec.ts`, "starts from the folder typed, says why it cannot be read, and Cancel changes nothing", sees the server's.
- `string: Convert &ldquo;` — the string is assembled differently but reads the same on screen: the census compares React's source text, entity and all, with the template's decoded text. The end-to-end flow "a folder's store is found by walking the disk, converted, and written out again" finds the dialog by its whole name on both UIs.
- `string: &rdquo; to Database-Backed Storage` — the same title and the same flow.
- `string: Deconvert &ldquo;` — the same, for the dialog that writes a store out to a folder; the same flow finds it by its whole name.
- `string: &rdquo; to Filesystem Storage` — the same title and the same flow.
- `string: Database-backed stores live entirely inside Quilltap&apos;s encrypted mount-index database — no filesystem path required. Documents and blobs you upload are included in the standard Quilltap backups.` — the same, with the entity `&apos;`. The end-to-end flow "a store is made, its files are read, and it is renamed" sees it.
- `string: Database-backed. This store keeps its documents within Quilltap&apos;s own ledgers, and so has no path and no patterns. To set them down in a folder instead, close this dialog and use Deconvert.` — the same, and `web/src/app/surfaces/scriptorium/store-dialogs.spec.ts`, "offers a database’s store neither path nor patterns, and says what it used to be called", sees it.
- `string: To gather these documents into Quilltap&apos;s own ledgers, close this dialog and use Convert.` — the same, with the entity `&apos;` (`app/scriptorium/components/EditDocumentStoreDialog.tsx`). `web/src/app/surfaces/scriptorium/store-dialogs.spec.ts`, "closes on Escape without asking, as React does", sees it.
- `string: Disabled stores won&apos;t be scanned or searched` — the same file, entity and test.

## Slots

None of this lane's own. A store's files are L18's Library browser, so its slots are the Library's (`web/port/L18/divergences.md`): diagrams (L8), `qtap://` links (L24) and hidden pictures (L7). The help button beside the page's heading is L31's. The Scriptorium opens no document for editing: its previews are read-only in React too, so there is nothing to hand to L8.

## Found on both UIs, and kept

- The Add Document Store dialog keeps its kind, contents and path after a store was made or the dialog was cancelled, while its name and patterns start afresh; the Deconvert dialog keeps the last folder typed, whichever store it is opened for.
- Escape closes the Add, Edit and Deconvert dialogs without asking about what was typed (React's `MODAL_DRAFT_BASELINE` lists the first two).
- In the PDF preview, pressing "Next page" onto the last page turns the button off while it holds focus. Focus is then nowhere, and Escape no longer closes the preview until something in it is pressed.
- In the Convert dialog no space is written on either side of the path; only its margin parts it from the words, so a screen reader or a copy may run them together.
- "Scan complete: 1 files scanned" is said of one file.
- The audits' known finding is the `KNOWN` table of `web/e2e/l19/scriptorium.a11y.ts`: React's confirmation names a role that does not exist, and Angular's does not.
