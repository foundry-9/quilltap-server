# L22 — Settings: providers, profiles and plugins: what the census still lists, and why

Each line is one the census prints for L22 (`npx tsx scripts/port-census.ts L22`), with its reason (spec 2 §5.9).

- `api: /api/v1/{}` — the image profile picker (`components/image-profiles/ImageProfilePicker.tsx`), ported by L30 as `web/src/app/ui/image-profile-picker.ts`; the census reads its address out of a template with a blank in it. `web/src/app/ui/image-profile-picker.spec.ts` sees the request.
- `key: invalidate apiKeys.all` — the refresh is made through the data layer's `injectInvalidateProfileLists` (`web/src/app/data/profiles.ts`), which names the key. `web/src/app/surfaces/settings-providers/api-keys/api-keys-card.spec.ts`, "deletes a key only once confirmed, and reads the list again", sees it.
- `key: invalidate connectionProfiles.all` — the same door. `web/src/app/surfaces/settings-providers/cards/profile-cards.spec.ts`, "deletes once confirmed, and says why when it cannot", sees it.
- `key: invalidate embeddingProfiles.all` — the same door, and the same callers: a save, a delete, and a profile linked to a key.
- `key: read imageProfiles.sorted` — the same picker's cache key, in the same L30 file; the same spec.
- `string: , so it can only continue that character&apos;s line. Unticked, the same instruction is given in prose and the model is left to begin the turn itself — the default, and quite enough for any modern model. Tick it only for a weaker model that insists on speaking for the whole company; never for one that refuses an opened turn, swallows its reasoning behind one, or answers it with gibberish.` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/settings-providers/profiles/profile-editor-host.spec.ts`, "says each note of the forms in full".
- `string: ; this model&apos;s own default is` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/settings-providers/profiles/lora-list-editor.spec.ts`, "writes a row’s source, strength and trigger phrase, and takes a row away", sees it.
- `string: A class is the measure of a model&apos;s hat — how much it can hold at once — and says nothing of the head beneath it.` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/settings-providers/profiles/profile-editor-host.spec.ts`, "says each note of the forms in full".
- `string: After the character&apos;s first paste-back in a chat, render only what&apos;s new since the last reply — the desktop LLM remembers the rest. The bubble still keeps a full-context fallback you can swap to if your destination LLM has lost the conversation.` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/settings-providers/profiles/profile-editor-host.spec.ts`, "says each note of the forms in full".
- `string: Beyond this model&apos;s limit of` — the same, and the same file: "keeps a row beyond the limit, flagged, and adds no more".
- `string: Leave empty to use the model&apos;s default dimensions` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/settings-providers/profiles/profile-editor-host.spec.ts`, "says each note of the forms in full".
- `string: Loading profiles...` — the image profile picker's words, in L30's `web/src/app/ui/image-profile-picker.ts`; `web/src/app/ui/image-profile-picker.spec.ts` sees them.
- `string: No image generation` — the image profile picker's words, in L30's `web/src/app/ui/image-profile-picker.ts`; `web/src/app/ui/image-profile-picker.spec.ts` sees them.
- `string: No image profiles available. Create one in Settings first.` — the image profile picker's words, in L30's `web/src/app/ui/image-profile-picker.ts`; `web/src/app/ui/image-profile-picker.spec.ts` sees them.
- `string: Simple JSON (&lt;tool_call&gt;…)` — the same, with `&lt;` and `&gt;`. `web/src/app/surfaces/settings-providers/profiles/profile-editor-host.spec.ts`, "says each note of the forms in full".
- `string: The Courier does not expose tools, web search, or image uploads. Memories, character manifestos, scene state, and wardrobe context are all still bundled into the prompt as normal — the external LLM just doesn&apos;t have any way to call back into Quilltap.` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/src/app/surfaces/settings-providers/profiles/profile-editor-host.spec.ts`, "says each note of the forms in full".
- `string: The provider&rsquo;s own catalogue could not be consulted (` — the same, with `&rsquo;`. `web/src/app/surfaces/settings-providers/profiles/profile-editor-host.spec.ts`, "asks with the draft and says where each figure came from".
- `string: npm would not answer for these, so whether a newer version waits for them is anyone&apos;s guess. Try Check for Updates again presently.` — the same, with `&apos;`. `web/src/app/surfaces/settings-providers/plugins/plugins-card.spec.ts`, "says which plugin could not be checked, and not that all are up to date (#587)".
- `string: plugins start with &quot;qtap-plugin-&quot;.` — the same, with `&quot;`. The same file: "installs, then shows what is installed".
- `string: • Max Tokens:` — the line of sampling figures on a connection profile's card is one string here, not pieces. `web/src/app/surfaces/settings-providers/cards/profile-cards.spec.ts`, "says what each profile is, what it has spent and what it lacks", sees the whole line.

## Done differently on purpose

- **The import dialog closes itself once.** React's `ImportKeysDialog` means to close a second and a half after an import, but starts the wait again each time the page behind it draws, so while the page is busy it stays open, and each new wait says again which profiles were linked. Here the wait is started once, and the linking said once.
- **The dragged card is not stretched.** `@dnd-kit` scales the item it drags to the height of the one it is over; the difference is a pixel or two, and `qt-sortable-list` moves the card without it. The rest of the list (the eight pixels before a drag begins, the keys, the instructions, what a screen reader is told, scrolling at the edges) behaves as `@dnd-kit` does.

## Found on both UIs, and kept

- A connection profile in the list is itself a button (the role `@dnd-kit` gives a sortable item) around its own buttons, so its name is everything the card says. It is the one known finding of `web/e2e/l22/providers.a11y.ts`.
- The key, export, import, model-manager and plugin-settings dialogs do not guard what was typed: a stray click outside closes them. The profile editors do guard it (#516).
- Retry beside a failed delete or re-embedding on the Embedding Profiles card puts the message away and tries nothing.
- When a plugin's settings cannot be read, the dialog shows the request's own line ("Request to /api/v1/plugins/… failed") rather than the server's reason.
- Fetch Models, when it fails, empties the model list but keeps what was last learned of each model.

## For other lanes

- `qt-web-search-provider-select`, with `injectWebSearchSettings` and `injectSaveWebSearchSettings` (`web/src/app/surfaces/settings-providers/web-search/`): L23's Web Search Provider card, L17's project page, L7's chat sidebar.
- `qt-profile-editor-host` (`profiles/profile-editor-host.ts`): the one door to the profile editors, for any page that opens one.
- `injectProviderModels`, `injectFetchProviderModels` and `injectProviderProbe` (`provider-models.ts`): L25's setup wizard.
