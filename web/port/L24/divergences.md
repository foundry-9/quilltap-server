# L24 — Backup, restore, import and export: what the census still lists, and why

Each line is one the census prints for L24 (`npx tsx scripts/port-census.ts L24`), with its reason (spec 2 §5.9).

- `string: Exporting...` — dead code in React. The label belongs to the Export button of the select and options steps (`components/tools/export-dialog.tsx`), and `exporting` is true only on the step after them, which hides the button (`hideActions`): `handleExport` moves to that step and sets the flag in one go.
- `string: Restoring...` — the same, in `components/tools/restore/RestoreDialog.tsx`: `restoring` is set together with the step `progress`, whose actions are hidden. What is on screen then is "Restoring your backup...", which is ported.
- `string: Loading preview...` — dead code. `components/tools/restore/RestoreProgress.tsx` would say it on the preview step, but `useRestoreData` enters that step only with the preview in hand; while it is fetched the first step shows "Analyzing...", which is ported.
- `string: Search` — dead code. The fallback label of `components/tools/import-export/components/SearchInput.tsx` for a caller with no placeholder; its one caller always gives one.
- `string: The wipe that precedes the restore will spare each archived character&apos;s .qtap bundle. Their character records are replaced with the backup&apos;s like everything else, so a spared bundle is a loose one — importable afresh, but not simply woken. Untick to sweep the shelf bare as well.` — the string is written with the entity `&apos;` in React and reads the same on screen. `web/e2e/l24/restore.spec.ts`, "replacing puts the backup in the place of everything, and only once it is confirmed", reads the whole paragraph on both UIs.

## Different on purpose

A restore and an import write over the person's data, and the coordinator's brief for this lane asks that neither be reachable by Enter, a double click or a stale dialog, and that each send exactly what was confirmed. React allows the following; Angular does not. No wording differs.

- **Guarded presses.** In React the Next button of the step before *is* the Start Restore (or Import) button of the last one: it stays under the focus, so a second Enter runs the restore, in replace mode too when the box was ticked before going Back. A double click misses only because the dialog changes height between the two steps. In Angular the last button is one of its own (`guarded`, `web/src/app/ui/wizard-modal.ts`): focus goes to the dialog, and the second half of a double click does nothing. `web/e2e/l24/restore.spec.ts`, "a restore is started by a press of its own", and `web/e2e/l24/import-export.spec.ts`, "an import is what was shown and confirmed".
- **Only what was shown.** In React, when an import's preview fails the second step is blank, or still shows the file chosen before, and Next is lit; importing from there sends an empty choice, which the server reads as everything in the file, or the earlier file's choice. In Angular the preview is cleared when another is asked for, and Next stays dark until there is one. The same import-export spec, and `web/src/app/surfaces/settings-data/import-dialog.spec.ts`.
- **Answers to a dialog since closed.** In React a backup's preview that arrives after Cancel puts the next opening of the dialog on its second step, with the abandoned upload ready to restore; a file dropped while another is uploading puts the new name on the old contents; and a slow list of one kind can land under another. In Angular a late answer is dropped, and a file is not taken while one is being sent. `restore-dialog.spec.ts` and `export-dialog.spec.ts` in the same folder.

## Slots left for other lanes

`web/src/app/surfaces/qtap-links/doors.ts`. Until its lane provides it, following such a link says the piece has not been ported.

- `ChatDocumentOpener`, for L8: a `qtap://` link to a document, followed in a chat, opens it beside the chat (`lib/hooks/open-document-in-chat.ts`).
- `ChatImageViewer`, for L3: a `qtap://` link to a picture, followed in a chat, shows it over the window (`components/chat/ImageModal.tsx`).

A link followed outside a chat opens a `document-standalone` tab, whose view is L8's.

## Found on both UIs, and kept

- A file that cannot be read as an export, chosen or dropped in the import dialog, is refused in silence: the reason is kept and never shown, and the last good file stays. The same goes for a preview the server refuses, and for a list of things to export that does not load.
- After a failed export or import, the forward button says Next, is lit, and does nothing.
- The server drops an upload once a restore of it has been tried, so pressing Start Restore again after a failure answers "Upload not found or expired"; going back to the first step and Next sends it afresh.
- When a wizard hides its buttons (a restore under way), focus is left on the page, and Escape then reaches no dialog until something in it is pressed.
- The audits' known findings are the `KNOWN` table of `web/e2e/l24/data-cards.a11y.ts`.
