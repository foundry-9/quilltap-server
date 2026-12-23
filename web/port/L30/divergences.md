# L30 — The Generate Image studio: what the census still lists, and why

Each line is one the census prints for L30 (`npx tsx scripts/port-census.ts L30`), with its reason (spec 2 §5.9).

- `string: &larr; Back to Home` — the same words on screen: both UIs write the arrow as an entity and the census compares React's source text. `web/src/app/surfaces/generate-image/generate-image-view.spec.ts`, "is headed by its name, with the way back", reads "← Back to Home".
- `string: , to insert a character&apos;s description` — the same sentence, assembled round `{{name}}`, with React's apostrophe as the entity `&apos;`. The same test reads it whole.
- `string: Consulting the provider&apos;s bill of options…` — the same, with the entity. `web/src/app/surfaces/generate-image/generation-options-panel.spec.ts`, "fills the provider's options from the profile, and counts what is changed for this picture", reads it.
- `string: Restore the profile&apos;s settings` — the same, with the entity. The same file, "clears an emptied option for this call, and puts the profile's settings back", presses it by name.
- `string: The easel stands bare: no image profile has yet been engaged to paint. Commission one under Settings, in the Connections group&apos;s Providers card, and the brushes will be at your disposal.` — the same, with the entity. `web/src/app/surfaces/generate-image/image-generation-dialogs.spec.ts`, "says there is no image profile, and where to make one", reads it whole.
- `string: Succeeded` — the React line is dead code: `GenerationAttemptLog.tsx` gives its `Icon` an `aria-label`, and `Icon` (`components/ui/icon.tsx`) takes no such prop and passes nothing on, so the mark is `aria-hidden` and the word never reaches the page.
- `string: Failed` — the same, on the mark of a failed attempt.

## A difference that is not a census line

- When the quick dialog's request is refused with a body that is not JSON (a proxy's error page, an empty answer), React shows the browser's parse error (`Unexpected token '<'…`), because it parses the body before it looks at the status. Angular reads through `apiFetch` (spec 2 §5.4), which leaves such a body out, and shows the dialog's own sentence, "Failed to generate images". `web/src/app/surfaces/generate-image/image-generation-dialogs.spec.ts`, "says so in its own words when the refusal is not JSON". The Generate Image tab and the Salon's dialog use `apiFetch` in both UIs and do not differ.

## Slots left for other lanes

- **The picture, full screen** (`components/chat/ImageModal.tsx`, L3): provide `PICTURE_MODAL` from `web/src/app/surfaces/generate-image/image-generator.ts`, a component with one input, `view` (`src`, `filename`, `close`). Until then "View picture" says it is not ported. `web/e2e/l30/generate-image.spec.ts` holds the step with `notPortedYetStep`.

## Components other lanes open

- **The Salon's Generate Image dialog** (L3): `qt-generate-image-dialog` (`generate-image-dialog.ts`). It hands over the ticked pictures; filing them for the chat is the caller's, with `keepGeneratedImages` (`lib/ui/image-generation/requests.ts`), as `ChatModals.tsx` does.
- **"Generate with AI"** in the image upload dialog (L18): joined. The root service `ImageGenerationDialogs` is that lane's `ImageGenerationDoor`, provided in `web/src/app/app.config.ts`. People reach the upload dialog from an avatar picker, on the Profile page (L32) and the character page (L11), so `web/e2e/l30/generate-with-ai.spec.ts` goes by the Profile page and is `notPortedYet` until L32 merges.
- **The image profile picker and the provider options panel** are L22's React files, ported here because the studio cannot generate without them, and New Chat (L2) and the character page (L11) need the first: `web/src/app/ui/image-profile-picker.ts` and `web/src/app/ui/provider-options-panel.ts`. L22 has only to use them; the options read is `injectImageOptionsSchema` (`image-options-schema.ts`).

## Found in React, and kept

- An option's control has the id `pof-<key>` with nothing to set two panels apart, so with the Generate Image tab open behind the Salon's dialog, a label in the dialog names the tab's control and not its own.
- The quick dialog (`ImageGenerationDialog`) does not guard a typed prompt: Escape or a press on the backdrop throws it away.
