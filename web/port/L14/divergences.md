# L14 — The item browser and the Inventory: what the census still lists, and why

Each line is one the census prints for L14 (`npx tsx scripts/port-census.ts L14`), with its reason (spec 2 §5.9).

- `string: Showing the archetype&apos;s pictures; upload or generate one to give this object its own.` — the same sentence on screen: React writes the apostrophe as the JSX entity `&apos;` and the census compares the source text. `web/src/app/surfaces/inventory/inventory-item-editor.spec.ts`, "shows the archetype's pictures as the archetype's", reads it.

## Parts drawn by other lanes

Not census lines: places where L14 leaves room for a component another lane ports. Until it is provided, the viewer says so on screen.

- The full-screen image frame (`components/images/FullScreenImageViewer.tsx`, L18): joined. L15 added `ITEM_PICTURE_FRAME` (`web/src/app/surfaces/item-browser/item-picture-frame.ts`), and the Inventory and the Atlas both provide it.
- The save dialog (`components/chat/SaveImageDialog.tsx`, L3): provide `SAVE_IMAGE_DIALOG` from the same file.
- Opening the Inventory from the Salon and from a character's page is for those lanes: they call the root service `InventoryDialog` (`web/src/app/surfaces/inventory/inventory-dialog.ts`). It mounts itself on the window, so the shell needs no line for it.
