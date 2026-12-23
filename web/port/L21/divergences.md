# L21 — Settings: the page, the registry and appearance: what the census still lists, and why

Each line is one the census prints for L21 (`npx tsx scripts/port-census.ts L21`), with its reason (spec 2 §5.9), or, for a card whose body another lane owns, the missing component (spec 3 §4.4).

## Said the same way, written differently

- `string: &apos;s settings` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/e2e/l21/settings.spec.ts`, "one member of staff’s settings can be shown alone", reads the whole sentence on both UIs.
- `hook: data-card` — not a hook React writes in this lane's files: the census reads it out of the module path `delete-data-card` in `components/settings/cards/security-cards.tsx`. The attribute itself is on every settings card in both UIs, from the shared collapsible card (`web/src/app/ui/collapsible-card.ts`), which the page gives each card's id.

## Waiting for a component another lane owns

React's `components/settings/cards/*.tsx` hand each card's words and addresses to a body that lives elsewhere. Where the body is another lane's, the card is an empty slot here (it says it has not been ported), and the lane that ports the body brings these with it, from the React file named.

- `api: /api/v1/settings/character-log` — The Log card (`character-log`) is L23's `BoundedNumberInstanceSetting` (`components/settings/chat-settings/components/`) with this address, from `context-memory-cards.tsx`.
- `key: read settings.characterLog` — the same card's cache key.
- `string: Consulting the ledger&hellip;` — the same card's words while it loads.
- `string: Keep Log lines for` — the same card's label.
- `string: The Log is the household ledger your characters keep between them &mdash; who owes whom a favour, what was settled at the last council, when the clock in the hall was wound. Left alone it keeps every line in perpetuity, which is generally what one wants of a ledger. Should you prefer the older pages quietly torn out, name the number of days a line may stay, and the nightly housekeeping will see to the rest.` — the same card's introduction.
- `string: Zero keeps every line for good. This dial answers to no one else: the LLM logs keep their own hours on the LLM Logging card, and the Log is tended whether or not those are kept at all.` — the same card's footnote.
- `api: /api/v1/system/image-aesthetics` — the Default Aesthetics card (`default-aesthetics`) is two of L23's `AestheticEditorField` (`components/settings/AestheticEditorField.tsx`) with this address, from `images-cards.tsx`.
- `key: invalidate apiKeys.all` — the Providers card refreshes the key list when L22's `ApiKeyModal` saves a key or its `useApiKeyActions` deletes one (`providers-by-provider.tsx`). In Angular the component that writes refreshes the list: the `editors` part of the Providers card (`web/src/app/surfaces/settings/providers/providers-parts.ts`), which L22 fills.

## Slots the census cannot see

Named here so they are not forgotten; each is empty until its lane fills it.

- **Card bodies** (`SETTINGS_CARD_VIEWS`, `web/src/app/surfaces/settings/settings-card-views.ts`): every registry card but `setup-wizard`, `providers`, `appearance`, `tags` and `tasks-queue`. L22: `api-keys`, `connection-profiles`, `image-profiles`, `embedding-profiles`, `plugins`. L24: `backup-restore`, `import-export`. L23: the rest.
- **The Providers card's parts** (`PROVIDERS_CARD_PARTS`, the same file): `editors` (L22: `ProfileEditorHost`, `ApiKeyModal`, `useApiKeyActions`), `apiKeyCard` (L22: `ApiKeyCard`), `addMenu` (L22, over L14's `ItemActionMenu`, with `kindsOffered`).
- **Help buttons** beside the page title, each card and the refused themes: lane L31's `HelpTopics`.
