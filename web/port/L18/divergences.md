# L18 — The Library browser, Files and Photos: what the census still lists, and why

Each line is one the census prints for L18 (`npx tsx scripts/port-census.ts L18`), with its reason (spec 2 §5.9).

- `api: /api/v1/files/[id]?action=thumbnail` — the React lines are dead code: only the `FileThumbnail` component in `components/files/FileThumbnail.tsx` asks for it, and nothing imports that component. The module's other export, the kind's icon, is what the app uses, and it is ported.
- `hook: qt-page-toolbar` — the census reads a comment. `components/images/image-detail/ImageDetailModal.tsx` names the class only in the comment that says why the viewer is drawn on the window; no element of this lane carries it.
- `string: Failed to upload/import image` — unreachable. It is the fallback in `components/images/image-upload-dialog.tsx` for a thrown value that is not an `Error`; `apiFetch` and the dialog's own checks throw only `Error`s, so their own words are always shown. `web/src/app/surfaces/library/image-upload-dialog.spec.ts` sees those.
- `string: &rsquo;s reach — from` — the string is assembled differently but reads the same on screen: React writes the apostrophe as the JSX entity `&rsquo;` (`components/images/embedded-gallery/WardrobeImagesSection.tsx`) and the census compares the source text. `web/src/app/surfaces/library/embedded-photo-gallery.spec.ts`, "shows the garments' pictures by item, and opens one full-size", sees the sentence.
- `string: &rsquo;s own wardrobe, the wardrobes of any company` — the same sentence and the same test.
- `string: To hand a file to a project, use Move or Copy in its menu and choose the project&apos;s store` — the same, with the entity `&apos;` (`app/files/FilesView.tsx`). `web/src/app/surfaces/files/files-view.spec.ts` sees the sentence.
- `string: Files inside a project are browsed from the project&apos;s own page` — the same file and the same test.

## Slots left for other lanes

Each is a door or an input that does nothing, or draws a plain form, until its lane fills it.

- **Generate with AI** in the image upload dialog: `ImageGenerationDoor` (`surfaces/library/doors.ts`), for L30. Until the door is provided the button says the dialog has not been ported yet.
- **Diagrams**: `DIAGRAM_FILE_DRAWER` draws a `.mmd` or `.d2` file, and `DOCUMENT_EMBEDS` is given each Markdown document once it is drawn, to draw its diagram fences and diagram links, for L8. Until then a diagram fence is a code block and a diagram link is its label.
- **`qtap://` links** in a document: `DOCUMENT_EMBEDS`, for L24. Until then a link is an inert mark.
- **A chat's gallery**, `qt-photo-gallery-modal`: the enlarged picture (`pictureView`, `ChatGalleryImageViewModal`), for L7, and the save dialog (`saveDialog`, `SaveImageDialog`), for L3, are templates the caller hands in.
- **Hidden images**: thumbnails read `IMAGES_HIDDEN` (`ui/avatar.ts`), which the lane that ports quick-hide's Images switch provides.

## Found on both UIs, and kept

- A file's ⋮ menu on the Files tab opens behind the "About Quilltap Uploads" card when the list is short: the card, drawn later with a translucent background, covers the menu's lower entries (Copy to… to Delete), which then cannot be clicked. The keyboard reaches them. The browser specs run menu entries from the keyboard for this reason.
- The full-screen viewer reads which characters wear a picture when it opens, so "Set Avatar" does not turn into the "Avatar" mark until the picture is opened again.
- The audits' known findings are the `KNOWN` table of `web/e2e/l18/library.a11y.ts`.
