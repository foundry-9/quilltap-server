# L21 — Settings: the page, the registry and appearance: what the census still lists, and why

Each line is one the census prints for L21 (`npx tsx scripts/port-census.ts L21`), with its reason (spec 2 §5.9), or, for a card whose body another lane owns, the missing component (spec 3 §4.4).

## Said the same way, written differently

- `string: &apos;s settings` — the string is assembled differently but reads the same: a plain apostrophe where React writes `&apos;`. `web/e2e/l21/settings.spec.ts`, "one member of staff’s settings can be shown alone", reads the whole sentence on both UIs.

## Held in another lane's folder

React's `components/settings/cards/*.tsx` hand each card's words and addresses to a body that lives elsewhere. Where the body is another lane's, these came with it and are in that lane's folder (`web/src/app/surfaces/settings-cards/`, or `settings-providers/`), which the census does not read for L21.

- `api: /api/v1/settings/character-log` — The Log card (`character-log`) is L23's `BoundedNumberInstanceSetting` (`components/settings/chat-settings/components/`) with this address, from `context-memory-cards.tsx`.
- `key: read settings.characterLog` — the same card's cache key.
- `string: Consulting the ledger&hellip;` — the same card's words while it loads.
- `string: Keep Log lines for` — the same card's label.
- `string: The Log is the household ledger your characters keep between them &mdash; who owes whom a favour, what was settled at the last council, when the clock in the hall was wound. Left alone it keeps every line in perpetuity, which is generally what one wants of a ledger. Should you prefer the older pages quietly torn out, name the number of days a line may stay, and the nightly housekeeping will see to the rest.` — the same card's introduction.
- `string: Zero keeps every line for good. This dial answers to no one else: the LLM logs keep their own hours on the LLM Logging card, and the Log is tended whether or not those are kept at all.` — the same card's footnote.
- `api: /api/v1/system/image-aesthetics` — the Default Aesthetics card (`default-aesthetics`) is two of L23's `AestheticEditorField` (`components/settings/AestheticEditorField.tsx`) with this address, from `images-cards.tsx`.
- `key: invalidate apiKeys.all` — the Providers card refreshes the key list when L22's `ApiKeyModal` saves a key or its `useApiKeyActions` deletes one (`providers-by-provider.tsx`). In Angular the component that writes refreshes the list: the `editors` part of the Providers card (`web/src/app/surfaces/settings/providers/providers-parts.ts`), which L22 has filled (`settings-providers/providers-card/provider-editors.ts`).

## Slots the census cannot see

Named here so they are not forgotten; each is empty until its lane fills it.

- **Help buttons** beside the page title, each card and the refused themes: lane L31's `HelpTopics`.
