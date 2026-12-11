# Refactor 4.17 — Profiles: three tables, one code path

**Status:** In progress (Phases 1, 2, 3 and 4 landed 2026-12-07; Phases 5, 6 and 7 landed 2026-12-10). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). Keeps `connection_profiles`, `image_profiles` and `embedding_profiles` and puts one repository base, one route factory, one editor shell, one name rule, one "make default", one import/restore helper and one key-association loop under all three; asks plugins, through one catalogue and one model/probe door, for every provider fact the host now spells by name; and gives model metadata one order. Fixes #511, #512 and #513, and finishes #481, which the plugin-contract spec fixes first.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

A *profile kind* here is one of the three saved-settings families: a connection profile (a chat model), an image profile and an embedding profile. They share eleven columns (`id`, `userId`, `name`, `provider`, `apiKeyId`, `baseUrl`, `modelName`, `isDefault`, `tags`, `createdAt`, `updatedAt`) and one Settings page (Providers, "By provider" and "By kind"). Their code was written three times, and the copies disagree.

What a user or a developer meets:

- A third-party plugin that provides embeddings is listed in the embedding editor, its models load, and Save answers 400. The provider is a closed six-name `z.enum` (`EmbeddingProfileProviderEnum`, `lib/schemas/common.types.ts:35`) on the request, the stored entity, the export JSON schema, the client type and `first-startup/index.ts:289`; text and image providers are open strings (#511).
- Importing a bundle, or restoring a backup with **Import as New Data**, writes the bundle's `isDefault` back without clearing the instance's own default, so two profiles of a kind say "Default" and `findDefault` returns whichever row the query plan reads first (#512).
- On **Tool format: Auto**, a model without native tool calling on any provider but OpenRouter is sent native tools, the provider refuses, and the retry drops every tool, every turn (#513).
- The provider tiles in Quick Setup and the setup wizard are uncoloured for most providers: four build a `qt-badge-provider-<id>` class that exists for five providers, two put plugin `colors` (Tailwind class names) into an inline `backgroundColor` (#481).
- A plugin whose image provider needs no key cannot be used: "usable image profile" is spelled "has an `apiKeyId`" in every image path. This is a missing feature, not a defect (the help page says local image engines are not supported), and the owner has opened it.

The copies, measured on 2026-12-07:

| Decision | Connection | Image | Embedding |
|---|---|---|---|
| Repository | `ConnectionProfilesRepository extends TaggableBaseRepository` (449 lines; own `findDefault`; also every `api_keys` method) | `extends DefaultableProfileRepository` (20 lines) | `extends DefaultableProfileRepository` (36 lines) |
| Name uniqueness | trimmed, case-insensitive (`normalizeProfileName`), unique index `idx_connection_profiles_userId_name` | exact `findByName`, no index | exact `findByName`, no index |
| Make default | loop of `update(isDefault:false)` in the route, on POST and PUT | `unsetAllDefaults` | `unsetAllDefaults` |
| Provider check on create | none | `createImageProvider` must not throw | closed enum |
| Named key check | exists and saved for the same provider (`checkConnectionProfileReferences`) | exists (`apiKeyExists`) | exists |
| Item enrichment | hand-rolled `enrichProfile` in `[id]/route.ts` | middleware `enrichProfile` | middleware `enrichProfile` |
| "Needs a key" on the client | `configRequirements` via `providerRequiresApiKey` | always required (`ImageProfileForm.tsx`) | hand table `PROVIDER_METADATA` (`useEmbeddingProfiles.ts`) and a literal `['OPENAI','OPENROUTER','NANOGPT']` (`ProfileList.tsx:177`) |
| Provider list | `GET /api/v1/providers` + a hard-coded 7-option fallback (`ProfileModal.tsx:487-495`) | `?action=list-providers` + `FALLBACK_PROVIDERS` (`ImageProfileForm.tsx:43-50`) | `?action=list-providers` (names only) + `PROVIDER_METADATA` |
| Model list | `POST /api/v1/models`, called twice (`ProfileModal.tsx`, `useProfileForm.ts`), plus a stale `getModelSuggestions` (gpt-3.5-turbo, claude-2, grok-beta) | `GET ?action=list-models` | `GET ?action=list-models` (static) and `?action=fetch-models` (live) |
| Probe | `?action=test-connection`, `?action=test-message` | `?action=validate-key` | `?action=test` |
| Import | `importConnectionProfiles` (renames on name clash) | `importImageProfiles` | `importEmbeddingProfiles` (identical to image but for the repository) |
| Restore | one loop with name claiming (`restore.ts:224-256`) | one loop | one loop |
| Key auto-association | `lib/api-keys/auto-associate.ts`: one loop, written six times (three kinds × `autoAssociateAllKeys` / `autoAssociateApiKeys`) | | |
| Badge | `ProviderIcon` with host `PROVIDER_DEFAULTS` and `ProviderBadge` with host `PROVIDER_BADGES` (`components/image-profiles/ProviderIcon.tsx`, including `ETERNAL_AI`, a provider no plugin has), the embedding `ProviderBadge` + `PROVIDER_BADGE_CLASSES`, six wizard spans | | |
| Default pick on the client | `resolveDefaultConnectionProfileId` (six dialogs) and 15 hand spellings in 11 files (§5.9) | | |

What differs for a reason, and stays kind-specific: the connection profile's Courier transport, sampling parameters, thinking and prefill rules, fallback understudy, tool and web-search switches, vision caps, sort order and patch-only usage counters; the image profile's open `parameters` bag, LoRAs, per-model options schema and the Concierge's uncensored flag; the embedding profile's `dimensions` / `truncateToDimensions` / `normalizeL2`, its reindex, refit and reapply on change, and the built-in TF-IDF provider's fitted vocabulary.

Provider facts the host decides by name instead of asking the plugin are listed in §5.10. Model metadata has seven sources consulted in different orders by different callers (§5.11).

## 2. Goal

- `lib/profiles/` holds the kernel: a descriptor per kind, one repository base for all three, one route factory, one name rule, one `makeDefault`, one import/restore helper, one key-association loop, one usability predicate and one client default pick.
- `lib/plugins/provider-catalogue.ts` is the one door for provider facts (which kinds a provider serves, whether it needs a key, whether it runs locally, its badge, its models); `GET /api/v1/providers?capability=` serves it. The three editor fallbacks and the attachment mirror are gone.
- `lib/plugins/provider-door.ts` lists models and probes a provider for every kind, through `resolveProviderTarget`.
- One editor shell, opened by one host that both Settings views use.
- One model-metadata order, and a turn-time tool decision that reads it; a refused native tool call is retried with text tools.

## 3. Non-goals

- **No table merge**, and no "default stack": the three defaults stay independent (owner decision 9).
- The plugin SDK package and manifest schema, including the `runsLocally` field this spec reads: [the plugin-contract spec](refactor-4-17-plugin-contract.md). Bundled plugin code (image options schemas for Google, Grok and Z.AI; moving Ollama's `num_ctx` or OpenRouter's pricing into plugins): [the first-party-plugins spec](refactor-4-17-first-party-plugins.md).
- Settings that point at profiles by id (`chat_settings` JSON, characters, chats, projects) and their export: [the settings spec](refactor-4-17-settings-and-inheritance.md). The unique name per kind this spec adds is what lets that spec remap profile ids by name unambiguously.
- The action registry, unknown-action handling and the generated API reference: [the API-contract spec](refactor-4-17-api-contract.md). Phase 9's factory takes its route specs from that spec's `profileRoutes(kind, extra)` and writes the profile response types it leaves to this spec.
- `api_keys` stay on `ConnectionProfilesRepository` (§8).
- The built-in TF-IDF embedder's `BUILTIN` checks, pricing order, `PREFILL_HOSTILE_PROVIDERS`: kept, reasons in §5.10.

## 4. Known state

**Verified** (read in the code on 2026-12-07 unless marked run):

- #511: run with `npx tsx` — `EmbeddingProfileCreateSchema.safeParse({ name:'x', provider, modelName:'m' })` passes for `OPENAI` and fails for `VOYAGE`.
- #512: `sanitizeProfile` (`lib/export/ndjson-writer.ts`) keeps `isDefault`; `profileFields` (`lib/import/quilltap-import/import-profiles.ts`) strips id, owner, timestamps and key only; the three importers and the three `new-account` restore loops write `isDefault` without clearing; an overwrite of the current default with a non-default copy leaves no default.
- #513: `checkModelSupportsTools` (`lib/tools/pseudo-tool-support.ts`) reads the OpenRouter pricing cache (OpenRouter only), then `FALLBACK_PRICING` (empty for `OLLAMA` and `OPENAI_COMPATIBLE`), then answers `true`. The retry in `runPrimaryStream` (`lib/services/chat-message/primary-stream.service.ts`) resends the same `formattedMessages` with `tools: []`; text-tool instructions enter the system prompt only through the slate's `toolInstructions` (`resolveTurnToolSlate` → `buildMessageContext`), so the retry carries none.
- The Ollama plugin's live catalog (`plugins/dist/qtap-plugin-ollama/model-catalog.ts`) sets `supportsTools` from each model's `/api/show` capabilities, keyed by the tagged name `/api/tags` returns (`mistral:latest`). Its static table uses bare names (`mistral`). `findModelEntry` (`lib/llm/model-catalog.ts`) matches exact, case-folded, then vendor-bare; it does not equate `mistral` with `mistral:latest`.
- #481: five `qt-badge-provider-*` classes exist (`app/styles/qt-components/_content.css`); the four wizard and Quick Setup spans and the two inline-style spans are as described; every bundled plugin's `colors.bg` is a Tailwind class.
- `ImageProfileParameters.tsx` is not only a fallback: only the OpenAI and NanoGPT plugins implement `getImageProviderOptionsSchema`, so it is the live options panel for Google, Grok and Z.AI.
- The six auto-associate loops; `isLocalProvider` has 10 call sites in 4 files (`cheap-llm.ts`, `output-ceiling.ts`, `local-reachability.ts`, `pricing-fetcher.ts`); `ToolRegistry.toProviderFormat` has no caller.
- Image paths that gate on `apiKeyId`: `lib/image-gen/profile-resolution.ts` (8 checks), `lib/tools/handlers/image-generation-handler.ts` (the tool, `validateImageProfile` — exported, no caller — and `getDefaultImageProfile`), `lib/background-jobs/handlers/story-background.ts`, `character-avatar.ts`, `lib/wardrobe/item-image-generation.ts`, `lib/wardrobe/routes/preview-avatar.ts`, `lib/mount-index/item-family-images.ts`, `lib/services/dangerous-content/understudy.ts`, `components/image-profiles/ImageProfilePicker.tsx`.
- Response shapes, read from the routes: in table form in §5.4.
- Run (read-only, `quilltap db --instance V4test`): V4test has no image or embedding names that differ only by case, and one default of each kind.

**Traced, not reproduced** (each gets a failing test before its fix, and is struck if the test passes on `HEAD`):

- Which of two defaults wins: `findOne` with `LIMIT 1` and no order returns the first row of whichever index the planner picks. For image and embedding profiles that is `idx_*_userId`, so the lowest rowid. For connection profiles the planner can pick the unique `(userId, lower(trim(name)))` index instead (no statistics on the real table; or statistics and several user ids), and then the default whose name sorts first wins (found during Phase 2; the Phase 2 migration asks the same query rather than assuming an order).
- #513 end to end against a live provider (Phase 3 test uses a stub provider that refuses tools).
- Key auto-association attaches a key to a Courier connection profile (`auto-associate.ts` never reads `transport`).
- A `GOOGLE_IMAGEN` row gets no constraints or LoRA support, because the registry never reads the manifest's `legacyNames`.
- #481 was not viewed in a browser.

## 5. Design

### 5.1 Module layout and the kind descriptor

| File | Holds | Side |
|---|---|---|
| `lib/profiles/kinds.ts` | `ProfileKind = 'connection' \| 'image' \| 'embedding'`, `PROFILE_KINDS`, per kind: noun, label, API base path, `queryKeys` namespace, catalogue capability (`chat` / `image` / `embedding`) | client-safe |
| `lib/profiles/names.ts` | `normalizeProfileName`, `makeUniqueProfileName` (moved from `lib/llm/connection-profile-names.ts`; importers updated, no re-export) | client-safe |
| `lib/profiles/pick.ts` | `pickProfileId` (§5.9) | client-safe |
| `lib/profiles/usability.ts` | `profileNeedsKey`, `isProfileUsable` (pure); `resolveProfileApiKey` (server) | split by export |
| `lib/profiles/descriptors.ts` | `connectionProfileKind`, `imageProfileKind`, `embeddingProfileKind` | server |
| `lib/profiles/route-factory.ts` | `createProfileCollectionRoutes`, `createProfileItemRoutes` | server |
| `lib/profiles/transfer.ts` | `importProfilesOfKind`, `restoreProfilesOfKind`, `associateKeysOfKind` | server |
| `lib/plugins/provider-catalogue.ts` | `getProviderFacts`, `listProviderFacts`, `providerServes` | server |
| `lib/plugins/provider-door.ts` | `listProviderModels`, `probeProvider` | server |
| `components/profiles/` | `ProfileEditorShell`, `ProfileEditorHost`, `useProfileEditor`, kind bodies | client |
| `components/providers/ProviderIcon.tsx` | `ProviderIcon`, `ProviderBadge` | client |

The descriptor:

```ts
interface ProfileKindDescriptor<P extends DefaultableProfile, C, U> {
  kind: ProfileKind
  repo: (repos: RepositoryContainer) => DefaultableProfileRepository<P>
  createSchema: z.ZodType<C>
  updateSchema: z.ZodType<U>
  /** Refuse an unknown provider on create/update (image, embedding: yes; connection: no, as today). */
  requireServedProvider: boolean
  /** Kind-only reference rules beyond the shared one (connection: Courier, base URL, fallback target). */
  checkReferences?: (input: C | U, ctx: RequestContext, existing?: P) => Promise<Refusal | null>
  /** Build the row to create (connection: sort index, counters, Courier forcing, prefill and vision defaults). */
  prepareCreate: (input: C, ctx: RequestContext, existing: P[]) => Promise<NewRow<P>>
  /** Side effects after a write, and extra response fields (embedding: reindex/refit/reapply, `reembeddingTriggered`). */
  afterWrite?: (profile: P, before: P | null, ctx: RequestContext) => Promise<Record<string, unknown> | void>
  listOrder: (a: P, b: P) => number
  /** Query-string filters and per-row extras (connection `imageCapable`; image `sortByCharacter`; embedding vocabulary and status stats). */
  listView?: (rows: EnrichedProfile<P>[], req: NextRequest, ctx: RequestContext) => Promise<unknown[]>
  shapes: ResponseShapes            // §5.4, data not branches
  actions: { collection: VerbActions; item: VerbActions }   // name → handler, per verb
  /** Bundle seeding on import/restore (connection: seedLegacyConnectionProfileFields). */
  seedImported?: (row: P) => P
  /** A row that needs no key whatever its provider says (connection: Courier). */
  keyless?: (profile: P) => boolean
}
```

The "test" and "model source" of a kind are not descriptor fields: both come from the kind's catalogue capability through `provider-door.ts`.

### 5.2 Repository base

`ConnectionProfilesRepository` extends `DefaultableProfileRepository` with `{ noun: 'connection profile', onFinderFailure: 'null' }` (its own `findDefault` answers null today) and drops its `findDefault`. It keeps its `create` / `update` (sampling sanitizing), `delete` (fallback release), counters and the `api_keys` methods.

The base gains:

- `findByName(userId, name)`: matches by `normalizeProfileName` (reads the user's rows and compares; the tables are small). `isNameTaken(userId, name, exceptId?)`.
- `makeDefault(userId, id)`: one statement in `runAtomicallyOnMainDb`: `UPDATE <table> SET isDefault = (id = ?), updatedAt = ? WHERE userId = ? AND (isDefault = 1 OR id = ?)`. It replaces the route loop and the six `unsetAllDefaults` sites; `unsetAllDefaults` is deleted once Phase 9 lands. Both new methods get a `METHOD_OVERRIDES` entry or a parent-only listing in the method-classification guard test.

No unique index on `isDefault` (§8).

### 5.3 One name rule

Trimmed, case-insensitive, unique per kind (`normalizeProfileName`, `lower(trim(name))` in SQL). Migration `add-profile-unique-name-indexes-v1` (introduced 4.17.0), modelled on `add-connection-profile-unique-name-index-v1`: for `image_profiles` and then `embedding_profiles`, read rows `ORDER BY createdAt ASC, id ASC`; the oldest keeps its name, a later collision becomes `name (2)`, `name (3)` (`makeUniqueProfileName`, scoped by `userId`); then `CREATE UNIQUE INDEX idx_image_profiles_userId_name ON image_profiles (userId, lower(trim(name)))` and `idx_embedding_profiles_userId_name` likewise. So "Flux" (older) and "flux" become "Flux" and "flux (2)". Nothing references an image or embedding profile by name. SQLite's `lower()` folds ASCII only; the application check folds all case and runs first, the index is the backstop, as for connection profiles today. Pretty label in `lib/startup/prettify.ts`, `reportProgress` per table, `npm run build:cli-migrations`, DDL.md gains both indexes. The 409 sentence is one string for all kinds: `A <noun> named "<name>" already exists`.

### 5.4 Route factory and response shapes

`createProfileCollectionRoutes(descriptor)` returns `{ GET, POST }`; `createProfileItemRoutes(descriptor)` returns `{ GET, PUT, DELETE, POST }`. The factory owns: list (repository read, enrichment through the middleware's `enrichProfile`, `listView`, `listOrder`), create and update (schema parse; `providerServes` when `requireServedProvider`; the shared reference check — the named key exists and is saved for the profile's provider, the rule connection profiles already apply — then `checkReferences`; base URL required when the catalogue says so; `isNameTaken` → 409; write; `makeDefault` when `isDefault`; `afterWrite`), item GET, DELETE, and action dispatch with the descriptor's tables. A route file is then the factory call plus its `dynamic` / `revalidate` exports.

The action tables are declared once, in the API-contract spec's registry: that spec's `profileRoutes(kind, extra)` (`lib/api/contract/families/profiles.ts`, its §5.11) returns the two route specs for a kind, the descriptor's `actions` is the `extra` it is given, and the factory passes each verb's spec to that spec's typed dispatch primitives. The factory writes the per-kind response types of the table below into `lib/api/contract/responses/profiles.ts`.

**No response shape changes** (the API defaults: no wrapper, no renames). The shapes are descriptor data:

| Response | Connection | Image | Embedding |
|---|---|---|---|
| List | `{ profiles, count }` | same (+ `matchingTags`, `matchingTagCount` with `sortByCharacter`) | same (+ `vocabularyStats`, `embeddingStats` per row) |
| Create (201), item GET, PUT | `{ profile }` | flat profile + `apiKey` | flat profile + `apiKey`; PUT adds `reembeddingTriggered` |
| DELETE | `{ success: true }` | `{ message }` | `{ message }` |

Because nothing changes shape, no caller changes.

### 5.5 Provider catalogue

`getProviderFacts(name)` resolves a legacy name through the plugin's `metadata.legacyNames` (the registry's lookup does the same, so `createImageProvider`'s hand map `GOOGLE_IMAGEN → GOOGLE` in `lib/llm/plugin-factory.ts` and the cast in `image-generation-handler.ts:530` go; stored rows are not rewritten). `ProviderFacts` = the fields `/api/v1/providers` already returns plus `kinds: ('chat' | 'image' | 'embedding' | 'search')[]`, `runsLocally`, `legacyNames`, `attachmentSupport`, `imageModels` (from `getImageGenerationModels`) and `embeddingModels`. `runsLocally` comes from the host's `LOCAL_PROVIDERS` set until Phase 13 and from the manifest after; `isLocalProvider` becomes a reader of the catalogue and keeps its 10 call sites.

`GET /api/v1/providers` is built from `listProviderFacts`, accepts `?capability=`, and keeps every existing field; the new fields are additions. Client readers use `useProvidersQuery` with `select`. Deleted: the `ProfileModal.tsx` option fallback and `getModelSuggestions`; `FALLBACK_PROVIDERS`; `PROVIDER_METADATA`, `toEmbeddingProviderInfo`'s guessed `requiresApiKey: true`, the `ProfileList.tsx:177` list and `useEmbeddingProviderNamesQuery`; `PROVIDER_ATTACHMENT_CAPABILITIES` (`lib/llm/attachment-support.ts`: server readers — the connection create default for `supportsImageUpload`, `image-transport.ts`, `connection-profile-utils.ts`, `file-attachment-fallback.ts` — read the registry; client readers read the payload's `attachmentSupport`); `ToolRegistry.toProviderFormat`. When the providers request fails an editor shows `ErrorAlert` with Retry. The image and embedding `?action=list-providers` handlers become one-line adapters over the catalogue with their current shapes; with no UI caller left they are kept and marked agent-only (API defaults).

### 5.6 One badge

`components/providers/ProviderIcon.tsx` (moved from `components/image-profiles/`): `ProviderIcon` draws the plugin's `icon`; without one, the plugin's `abbreviation` on a neutral `qt-badge-secondary` tile. `ProviderBadge` is the pill (icon + `displayName`). Both take `provider` and read the catalogue through `useProviders()`. Every surface uses them: the six wizard and Quick Setup spans, the image and embedding lists, `ImageProfilePicker`, `ProviderModelBadge`, the By-provider cards. Deleted: `PROVIDER_DEFAULTS`, `PROVIDER_BADGES`, `components/settings/embedding-profiles/ProviderBadge.tsx`, `PROVIDER_BADGE_CLASSES`, the five `.qt-badge-provider-*` rules (both blocks in `_content.css`; no theme overrides them). After this the host reads plugin `colors` nowhere, which the plugin-contract spec needs before it deletes the field.

### 5.7 One model-list and probe door

`provider-door.ts`, both functions resolving the target with `resolveProviderTarget(repos, userId, target, { baseUrlOptional: capability === 'embedding' })`, which gains an optional unsaved key (`apiKey` in the input, used instead of a stored key, as `?action=test-connection` accepts today for the setup wizard):

- `listProviderModels({ capability, provider, apiKeyId?, baseUrl? })` → `{ provider, models, modelsWithInfo, count, source, fetchError?, loraSupport?, supportedModels? }`. Chat: today's `POST /api/v1/models` body. Image: today's `list-models` (live with a key, else the plugin's list; LoRA support resolved). Embedding: live `getAvailableModels`, else the plugin's static list. Each writes `provider_models` with its `modelType`, as now.
- `probeProvider({ capability, provider, apiKeyId?, apiKey?, baseUrl?, modelName?, parameters? })`. Chat without a model: `testProviderConnection`. Chat with a model: one short "Hello" message (today's `test-message`). Image: a live model list with the key (today's `validate-key`). Embedding: embed one short string (today's `test`; the built-in provider answers that it needs no connection).

HTTP: `POST /api/v1/models` gains an optional `capability` (default `chat`, so the chat response is unchanged) and `POST /api/v1/models?action=probe`. `test-connection`, `test-message`, `validate-key`, image `list-models`, embedding `list-models` / `fetch-models` / `test` become adapters over the door with their current shapes, marked agent-only. Client: `useProviderModels(capability, target)` and `useProviderProbe(capability)` in `lib/hooks/use-provider-models.ts` (keys in `queryKeys.providerModels`); the three editors and `components/setup-wizard/wizard-api.ts` use them. This removes four model-list handlers and four probe handlers' worth of duplicated code.

### 5.8 Keyless providers and usability

`profileNeedsKey(profile, facts, descriptor)` = not `descriptor.keyless?.(profile)` and `facts.requiresApiKey`. `isProfileUsable` = provider known to the catalogue and (`apiKeyId` or not needed). `resolveProfileApiKey(repos, userId, profile)` → `{ ok: true, apiKey }` (`''` for a provider that needs none) or `{ ok: false, reason: 'no-key' | 'key-missing' | 'provider-missing' }`. Every image site in §4 uses them; `validateImageProfile` (no caller) is deleted. The image editor shows the key field per `configRequirements`, as the connection editor does. Every bundled image plugin requires a key, so bundled behaviour is unchanged. A keyless plugin receives `''` as its `apiKey`; the plugin-contract spec states that in the contract.

### 5.9 Default resolution on the client

`pickProfileId(profiles, { preferredId?, usable?, lastResort: 'first' | 'none' })`: the preferred id if present and usable, else the default if usable, else (with `'first'`) the first usable, else null. `resolveDefaultConnectionProfileId` becomes a binding (`lastResort: 'none'`). The hand spellings it replaces: `useAIImport.ts:70`, `useAIWizard.ts:60`, `BrahmaConsolePanel.tsx:386`, `pick-tool-profile.ts:18` (its `allowToolUse` becomes `usable`), `app/aurora/[id]/components/ExternalPromptDialog.tsx:57`, `AvatarGenerationPane.tsx:54`, `WardrobeItemImageSection.tsx:155`, `WardrobeImageSettings.tsx:44`, `ImageProfilePicker.tsx:60` (its `p.apiKey` becomes `isProfileUsable`), `ProviderWizard.tsx:100/112/118`, `save-configuration.ts:64/66/67`. Each keeps its present last resort. `QuickSetup.tsx:339` asks a different question (is the built-in embedder the default) and stays.

### 5.10 Provider-name leaks

Host code that branches on a provider's name, by kind:

| Kind | Site | Outcome |
|---|---|---|
| Embedding | `EmbeddingProfileProviderEnum` and its four restatements | Deleted (Phase 1) |
| Embedding | `PROVIDER_METADATA`, `ProfileList.tsx:177` list, `EmbeddingProvider` union | Plugin fact via catalogue (Phases 1, 5) |
| Embedding | about 20 `provider === 'BUILTIN'` checks; `LEXICAL_EMBEDDING_PROVIDERS` (`cosine-scale.ts`) | Stay: the TF-IDF embedder is a host feature with its own vocabulary table and refit job |
| Image | `apiKeyId` as "usable" (§4 list) | Plugin fact `requiresApiKey` (Phase 6) |
| Image | `FALLBACK_PROVIDERS` | Deleted (Phase 5) |
| Image | `ImageProfileParameters.tsx` switch (`OPENAI`, `GOOGLE`, `GOOGLE_IMAGEN`, `Z_AI`, `NANOGPT`, `GROK`); `image-generation-dialog.tsx` quality/style only for `OPENAI`, aspect ratio only for `GOOGLE` | Plugin fact (`getImageProviderOptionsSchema`, constraints). Stays until the first-party-plugins spec gives Google, Grok and Z.AI options schemas; then deleted (Phase 12) |
| Image | "under 1000 characters for Grok" (`image-scene-tasks.ts:927`) against the plugin's `maxPromptBytes: 8000` | Plugin fact: `min(1200, constraints.maxPromptBytes)` (Phase 12) |
| Image | `GOOGLE_IMAGEN` hand map (`plugin-factory.ts:88`) and cast | Plugin fact `legacyNames` (Phase 5) |
| All | `PROVIDER_DEFAULTS`, `PROVIDER_BADGES` (with `ETERNAL_AI`), `PROVIDER_BADGE_CLASSES`, wizard class names | Deleted (Phase 4) |
| Chat | `ProfileModal.tsx` options fallback, `getModelSuggestions` | Deleted (Phase 5) |
| Chat | `PROVIDER_ATTACHMENT_CAPABILITIES` | Plugin fact `attachmentSupport` (Phase 5) |
| Chat | `LOCAL_PROVIDERS = {OLLAMA, LLAMA_CPP}` | Plugin fact `runsLocally` (Phases 5, 13) |
| Chat | `ToolRegistry.toProviderFormat` switch | Deleted, no caller (Phase 5) |
| Chat | Ollama `num_ctx` injection (`cheap-llm.ts:111`) | Stays: an option only Ollama's API has; moving it into the plugin is the first-party-plugins spec's |
| Chat | `PREFILL_HOSTILE_PROVIDERS = {ANTHROPIC}` | Stays: documented, deliberate, paired with a model-name rule gateways need |
| Chat | `OPENROUTER` in `pseudo-tool-support.ts`, `model-catalog.ts:314-319`, `cost-estimation.service.ts` (×3), `pricing-fetcher.ts:410`, `PROVIDER_TO_OPENROUTER_SLUG` | Stay: OpenRouter's public catalogue is a host reference dataset, and its route capabilities are evidence only for OpenRouter |
| Chat | `DEFAULT_CONTEXT_BY_PROVIDER`, `MODEL_CONTEXT_OVERRIDES`, `FALLBACK_PRICING`, `LEGACY_FALLBACK_PRICING`, `LEGACY_CHEAPEST_MODEL_MAP` | Stay as last-resort host tables, after plugin facts (§5.11) |
| Chat | `LEGACY_IMAGE_CAPABLE_PROVIDERS` | Stays: frozen history that seeds columns an old archive lacks |

### 5.11 Model metadata

The seven sources: (1) the profile's own fields (`maxContext`, `maxTokens`, `supportsImageUpload`, `pseudoToolMode`); (2) observed evidence (tool reliability from the LLM logs); (3) the provider's live catalog (`getModelCatalog`, cached an hour); (4) the plugin's model table (`getModelInfo`); (5) OpenRouter's public catalogue and pricing cache; (6) host tables (`MODEL_CONTEXT_OVERRIDES`, `FALLBACK_PRICING`, `DEFAULT_CONTEXT_BY_PROVIDER`, `LEGACY_*`); (7) hard defaults (8192 tokens; "native tools").

Orders today:

| Fact, caller | Order |
|---|---|
| Context, request time (`getModelContextLimit`) | profile → host overrides → plugin table (substring match both ways) → `FALLBACK_PRICING` (substring) → plugin `defaultContextWindow` unless it equals 8192 → host per-provider → 8192 |
| Context and tools, Auto-Configure (`lookupModelFacts`) | observed (tools) → live catalog → plugin table (exact, folded, vendor-bare) → OpenRouter public |
| Output | profile → defaults; clamped at send time by live catalog and manifest ceiling (`output-ceiling.ts`) |
| Tools, turn time | OpenRouter cache (OpenRouter only) → `FALLBACK_PRICING` (exact) → native |
| Cheap model | profile → plugin `cheapModels` → `LEGACY_CHEAPEST_MODEL_MAP` |

The single order afterwards, for every fact: **profile → observed → live catalog → plugin model table → OpenRouter public (limits for any provider, capabilities for OpenRouter only) → host per-model tables → plugin provider-wide declaration (`defaultContextWindow`, `maxOutputTokens`, `cheapModels`) → host per-provider table → hard default.** Model-specific beats provider-wide; within a level the plugin beats the host. Model lookup everywhere is `findModelEntry`, which gains one rule: `name` and `name:latest` are the same model (Ollama's default tag). No substring matching, no 8192 sentinel. Synchronous readers (`getModelContextLimit`) skip the asynchronous sources (observed, live catalog, OpenRouter public); the live window keeps reaching requests through `output-ceiling.ts`, as now. Pricing keeps its own order: a cost estimate whose provenance is stored on every message (`priceSource`), with no duplicate or defect found in it.

Turn-time tool support (`resolveNativeToolSupport` in `lib/llm/model-catalog.ts`; `checkModelSupportsTools` becomes its reader): profile override → a learned refusal (below) → live catalog (`lookupLiveModelEntry`, `timeoutMs: CATALOG_LOOKUP_TIMEOUT_MS`) → plugin table → OpenRouter cache (OpenRouter only) → `FALLBACK_PRICING` → native. The live catalog needs the key: `buildTools` options gain `apiKey?`, passed from `streamingState.effectiveApiKey`; without it the step runs only for providers that need no key. Log-observed reliability is not read per turn (up to 50 log rows); the learned refusal stands in for it.

**The retry.** When the provider refuses native tools (`isToolUnsupportedError`) and the turn's mode is native, `runPrimaryStream` records a refusal for (provider, base URL, model) in a `processSingleton` map (`llm.nativeToolRefusals`, one hour; the local TTL `output-ceiling.ts` uses for local providers) and returns `{ retryWithTextTools: true }`. The orchestrator re-resolves the slate with a new `TurnToolSlateParams.nativeToolsUnavailable: true` (forcing `modelSupportsNativeTools = false`, so `resolveToolMode` gives `simple-json` unless the profile says `text-block`), re-runs `buildMessageContext` with the new `toolInstructions`, and calls `runPrimaryStream` once more; the text-tool passes and the fallback chain run as on any Simple JSON turn. The status line reads `Retrying with text tools for <name>...`. The `tools: []` retry is deleted. The next turn reads the learned refusal and sends text tools first.

### 5.12 Import, restore and key association

`importProfilesOfKind(descriptor, rows, options, idMaps, repos, warnings)` replaces the three importers, through `insertUnderPolicy` as now: bundle fields without id, owner, timestamps, key or `isDefault`; `seedImported`; the name claimed with `makeUniqueProfileName` (after the `(imported)` suffix on the duplicate strategy). A created row has `isDefault: false`; an overwrite leaves the existing row's `isDefault` alone. `restoreProfilesOfKind(descriptor, rows, mode, ctx)` replaces the three restore loops: `archivedTimestamps`, names claimed, `isDefault: false` in `new-account` mode, the archive's own flags in `replace` mode (the destination was emptied first). `associateKeysOfKind(descriptor, keys, profiles)` is the one loop both `autoAssociateAllKeys` and `autoAssociateApiKeys` run over `PROFILE_KINDS`, deciding "needs a key" with `profileNeedsKey`, so a Courier connection profile is skipped.

### 5.13 One editor shell and one editor host

`ProfileEditorShell` is one component: name, provider picker (catalogue filtered by the kind's capability), key picker (shown and required per the provider's facts, filtered to that provider's keys, preselected when exactly one exists), base URL (shown when required or accepted, default from facts), model picker (`useProviderModels`, free text allowed), the default box, and a Test button (`useProviderProbe`). The draft is held in `useDraft`; the modal is `BaseModal`. The kind body is a child: `ConnectionProfileFields` (the present `ProfileModal.tsx` body without the shared fields — Courier, sampling, options panel, tools, vision, fallback, prefill, Auto-Configure), `ImageProfileFields` (options panel, LoRAs, uncensored), `EmbeddingProfileFields` (dimensions, truncation, normalisation, reindex warning).

`ProfileEditorHost` with `useProfileEditor()` exposes `openNew(kind, { provider? })` and `openEdit(kind, profile)` and invalidates through `useInvalidateProfileLists`. The "By provider" view (`providers-by-provider.tsx`) needs only that: it drops its three modal mounts, its embedding-catalogue query and its `offers()` computation (which kinds a provider can add is `facts.kinds`). The three "By kind" lists use the same host. `ImageProfileModal`, the embedding `ProfileModal` and `useConnectionProfileModal`'s modal are replaced.

## 6. Phases

Each phase is one PR; the tree is green and releasable after each. CHANGELOG, help and DDL.md as noted.

1. **#511 Open the embedding provider.** `common.types.ts` (`EmbeddingProfileProviderEnum` → `z.string().trim().min(1, 'Embedding provider is required')`), `embedding-service.ts`, `components/settings/embedding-profiles/types.ts` (`string`), `first-startup/index.ts`, `public/schemas/qtap-export.schema.json` (`{"type":"string","minLength":1}`); create, update and `?action=test` in the embedding routes refuse a provider `getEmbeddingProviders()` lacks with `Provider <name> is not available`. Update the bundled-name assertion in `embedding-api-key.test.ts`. Help: `embedding-profiles.md` (an installed plugin that provides embeddings is listed too). Neutral for bundled providers.
2. **#512 Imports never arrive as default.** `import-profiles.ts` (drop `isDefault` from `profileFields`; create with `false`; overwrite leaves it), `restore.ts` (`new-account` → `false`). Migration `repair-duplicate-default-profiles-v1`: per table and `userId`, keep the row `findDefault`'s own query returns today (same SQL, no ORDER BY, no ANALYZE) and clear `isDefault` on the rest; pretty label, progress, `build:cli-migrations`. Help: `system-import-export.md`, `system-backup-restore.md`. DDL.md notes one default per kind.
3. **#513 Turn-time tool support and the text-tool retry** (§5.11): `model-catalog.ts`, `pseudo-tool-support.ts`, `streaming.service.ts`, `turn-tools.service.ts`, `primary-stream.service.ts`, `orchestrator.service.ts`. Help: `connection-profiles.md` (Auto switches to Simple JSON after a refusal and remembers it for an hour). Not neutral by design.
4. **One provider badge** (§5.6). #481 belongs to the plugin-contract spec's Phase 3, which moves the six wizard and Quick Setup sites onto `ProviderIcon` because it deletes plugin `colors`. If this phase is reached first, it makes that move itself and closes the issue. Either way this phase does the rest (the move to `components/providers/`, every other surface, the host tables and the CSS). Not neutral: badges gain colour or icons.
5. **Provider catalogue** (§5.5), legacy-name resolution, the attachment mirror, `toProviderFormat`. API.md: `/api/v1/providers` filter and fields. Neutral except an editor's error state replacing a stale list.
6. **Keyless providers and the default pick** (§5.8, §5.9). Help: `image-generation-profiles.md` (a plugin that needs no key works without one; Quilltap ships none). Neutral for bundled providers.
7. **Model-list and probe door** (§5.7): `provider-target.ts`, `provider-door.ts`, `app/api/v1/models/route.ts`, the six adapters, the hooks, three editors, `wizard-api.ts`. API.md: `/api/v1/models` `capability` and `?action=probe`.
8. **Repository base, name rule, make default** (§5.2, §5.3): repositories, `lib/profiles/names.ts` and its importers (including the 4.7 migration script), the six default sites, image/embedding import and restore name claiming (needed before the index), the migration. Help: `image-generation-profiles.md`, `embedding-profiles.md` (names unique, ignoring capitals and spaces). DDL.md. A migration phase.
9. **Route factory** (§5.1, §5.4): `lib/profiles/descriptors.ts`, `route-factory.ts`, the six route files, `lib/api/contract/families/profiles.ts` (filled in), `lib/api/contract/responses/profiles.ts`. Before: the API-contract spec's Phase 3 (registry, typed dispatch, families) has merged. Neutral: shapes unchanged; the shared reference check now also applies to image and embedding profiles.
10. **Import, restore and key association** (§5.12): `transfer.ts`, `import-profiles.ts`, `restore.ts`, `auto-associate.ts`. Courier skip lands after its failing test.
11. **Editor shell and host** (§5.13): `components/profiles/`, the three editors, `providers-by-provider.tsx`, the By-kind lists. Help: screenshots and field names in the three profile pages if labels moved.
12. **Model metadata order** (§5.11): `model-context-data.ts`, `findModelEntry`, `image-scene-tasks.ts`; then, once the first-party-plugins spec has shipped options schemas for Google, Grok and Z.AI, delete the `ImageProfileParameters.tsx` switch and the quick dialog's name checks. Not neutral for profiles without Max Context whose model only substring-matched a table entry.
13. **`runsLocally` from the manifest.** Needs the plugin-contract spec's contract version with `runsLocally?: boolean` (default false). Ollama and llama.cpp manifests declare `true`; the catalogue reads it; `LOCAL_PROVIDERS` goes. If it lands with that spec's contract rebuild, no separate bump; alone, it is a plugin patch bump and `npm run build:plugins` (CLAUDE.md hard stop).

No phase changes `packages/`. Phases 2 and 8 are migrations. Only Phase 13 touches plugin manifests. Phases 1–8 and 10–12 depend on no sibling (Phase 12's second half waits on the first-party-plugins spec); Phase 9 waits on the API-contract spec's Phase 3; Phase 13 on the plugin-contract spec's contract version.

## 7. Tests and gates

| Phase | New tests |
|---|---|
| 1 | `__tests__/unit/lib/embedding/embedding-profile-input.test.ts` (open string); route test with a fake `VOYAGE` embedding plugin → 201 |
| 2 | `__tests__/unit/lib/import/profile-import-default.test.ts` (pre-existing default + default in bundle, all three kinds, create and overwrite); restore `new-account` case; migration test for the repair: real SQLite with the real index set, several user ids, the surviving default is the row `findDefault` returned before the run |
| 3 | `__tests__/unit/lib/tools/pseudo-tool-support.test.ts` (plugin table `false` → false; `mistral:latest` matches `mistral`; learned refusal wins); `__tests__/unit/lib/services/chat-message/primary-stream-text-tool-retry.test.ts` (stub provider refuses tools → second attempt carries Simple JSON instructions, next turn starts in Simple JSON) |
| 4 | `__tests__/unit/components/providers/provider-icon.test.tsx` |
| 5 | `__tests__/unit/lib/plugins/provider-catalogue.test.ts` (capability filter, legacy names, `runsLocally`) |
| 6 | `__tests__/unit/lib/image-gen/profile-resolution-keyless.test.ts`; `__tests__/unit/lib/profiles/pick.test.ts` |
| 7 | `__tests__/unit/lib/plugins/provider-door.test.ts` (each capability's list and probe; unsaved key) |
| 8 | migration test (case collision renamed, index present); route test: "Flux" then "flux" → 409 for image and embedding |
| 9 | `__tests__/unit/lib/profiles/route-factory.test.ts` (each kind's shapes match §5.4 byte for byte against recorded fixtures) |
| 10 | `__tests__/unit/lib/profiles/transfer.test.ts`; Courier skip |
| 12 | `__tests__/unit/lib/llm/model-context-order.test.ts` |

Grep-tests (on the shared walker from [the gates spec](refactor-4-17-gates-and-tooling.md) once it exists):

- `__tests__/unit/lib/profiles/profile-kernel-chokepoints.test.ts`: `normalizeProfileName` / `makeUniqueProfileName` imported only from `lib/profiles/names.ts`; no `unsetAllDefaults` and no `isDefault` write in `app/api/v1/*-profiles/`; each profile route file calls the factory; no `findApiKeyById` in those routes.
- `__tests__/unit/lib/profiles/default-pick-chokepoint.test.ts`: no `.find(… .isDefault …)` in `components/` or `app/` outside `lib/profiles/pick.ts`, with a reasoned allowlist for non-profile lists (themes, albums, system prompts, `QuickSetup.tsx:339`).
- `__tests__/unit/lib/plugins/provider-name-leaks.test.ts`: quoted upper-snake provider names in `===`, `!==`, `case` and `new Set([` in `lib/`, `app/`, `components/` must match `provider-name-leaks.allowlist.json` (file → reason, from §5.10's "Stays" rows); the list may only shrink.
- `__tests__/unit/components/providers/provider-badge-chokepoint.test.ts`: no `qt-badge-provider-` and no `colors.bg` outside the plugin manifest schema.
- `__tests__/unit/lib/plugins/provider-door-chokepoint.test.ts`: `getAvailableModels(`, `validateApiKey(` and `testProviderConnection(` are called only from `provider-door.ts`, the registry and `lib/plugins/`.

By hand on V4test: Quick Setup and the wizard's six steps show a coloured tile or icon for every provider; importing V4test's own export leaves one default per kind; "Flux" then "flux" is refused; with an Ollama profile on a model without tool support, the first turn shows "Retrying with text tools" once and the next turn does not.

Size: Large. Risk: Medium — in Phase 3 (the turn path), Phase 8 (a renaming migration) and Phase 11 (replacing a 1,285-line modal's frame).

## 8. Decisions

**Decided by the owner (2026-12-07):**

- Profiles: three tables, one code path. Keep `connection_profiles`, `image_profiles` and `embedding_profiles`; one repository base, one route factory, one editor shell, one name rule and one import/restore helper under all three. No table merge (decision 9).
- From the settled defaults: third-party plugins may provide embeddings and images (open the provider type, honour `requiresApiKey`); one case-insensitive, trimmed, unique name rule per kind; imported or merge-restored profiles never arrive as default; three independent defaults stay; stale offline provider and model fallbacks in editors are deleted; "runs locally" is a plugin-declared fact; no `{data}` wrapper and no URL renames; actions with no UI caller are kept and marked agent-only.

**Settled in this spec:**

1. Module layout and descriptor as in §5.1; test and model source come from the capability, not the descriptor — the probe door already keys on it. Before Phase 9.
2. Response shapes stay per kind (§5.4); converging them would change callers for no user-visible gain. Before Phase 9.
3. The old per-kind list, model and probe actions stay as adapters, agent-only, per the API default. Before Phase 5.
4. Name migration: the oldest row keeps its name, later ones get `(2)`, `(3)`, matching the 4.7 connection migration. Before Phase 8.
5. Existing double defaults are repaired, keeping the row `findDefault` already returns, so nothing in use changes. Before Phase 2. (during the run, 2026-12-07) For connection profiles the planner's choice of index decides which row `findDefault` returns, so the migration asks the same query rather than keeping the lowest rowid.
6. An overwrite import leaves the existing row's `isDefault` alone, so it can neither add a default nor remove the only one. Before Phase 2.
7. Turn-time tool support reads a one-hour learned refusal instead of the log-observed reliability, which costs a 50-row read per turn. Before Phase 3.
8. Ollama names: only `name` ≡ `name:latest`, not tag stripping, because `mistral:7b` and `mistral` can differ in tool support. Before Phase 3.
9. The retry re-runs `buildMessageContext`, the one door for the turn's prompt, rather than splicing the system message. Before Phase 3.
10. Badge fallback is the plugin's abbreviation on `qt-badge-secondary`, the neutral class the plugin-contract spec also uses, since that spec deletes `colors`. Before Phase 4.
11. Legacy provider names resolve at lookup; rows are not rewritten. Before Phase 5.
12. Connection create still accepts an unserved provider (`requireServedProvider: false`), so a profile for a removed plugin stays editable. Before Phase 9.
13. No unique index on `isDefault`: SQLite checks it row by row during the `makeDefault` update; the door and its grep-test hold the rule. Before Phase 8.
14. Courier connection profiles are skipped by key association. Before Phase 10.
15. One editor component with kind bodies; the connection body keeps its sub-components. Before Phase 11.
16. Metadata order: model-specific before provider-wide, plugin before host; pricing keeps its order. Before Phase 12.
17. Grok's prompt guidance becomes `min(1200, maxPromptBytes)` characters, so Grok moves from 1000 to 1200. Before Phase 12.
18. `api_keys` stay on `ConnectionProfilesRepository`: moving them renames 52 call sites in 36 files and buys nothing for the three kinds.

## 9. Outcome

### Phase 1 (S5.P1), 2026-12-07

Landed as §6 Phase 1 describes. `EmbeddingProfileProviderEnum` is `z.string().trim().min(1, 'Embedding provider is required')`, so the request schemas and the stored entity take any name; the restatements are gone (`embedding-service.ts`'s `EmbeddingResult.provider` is `string`, the editor's `EmbeddingProvider` is `string`, the first-startup seed's `provider` is `string`, the export schema's `provider` is `{"type":"string","minLength":1}`). Create, update and `?action=test` refuse a provider `getEmbeddingProviders()` lacks with a 400 `Provider <name> is not available`, the status the collection route's `list-models` and `fetch-models` already give an unknown provider. #511 confirmed: 5 of 11 cases in `embedding-profile-input.test.ts` and 7 of 9 in `app/api/v1/embedding-profiles/provider-availability.test.ts` (a fake `VOYAGE` plugin in the real registry) failed on `HEAD`. No migration: every stored value already fits the wider type.

Departures and findings:

- **The name stays.** `EmbeddingProfileProviderEnum` and its type `EmbeddingProfileProvider` keep their names (now a string schema and `string`), as §6 reads, so `profile.types.ts`, `types.ts` and `embedding-profile-input.ts` change nothing; renaming them is left to the route factory (Phase 9), which replaces the schemas' callers anyway.
- **The check is one function, `embeddingProviderRefusal`** in `lib/plugins/provider-validation.ts`, beside `getEmbeddingProviders`; it is the stand-in for `providerServes` until Phase 5 builds the catalogue.
- **Update checks only a provider the body names.** A PUT without `provider` is not refused, so a profile whose plugin was removed can still be renamed or made non-default (the reason decision 12 gives for connection profiles).
- **`?action=test` checks before the Built-in shortcut**, so `BUILTIN` passes only while its bundled plugin is registered, as it always is.
- `docs/developer/API.md`'s embedding create entry listed five providers and the enum; it now states the rule, and the `list-providers` example gains `LLAMA_CPP`.
- `test-action.test.ts` imported `jest` from `@jest/globals`, which stops its `jest.mock` calls hoisting; it now uses the global `jest` and mocks `embeddingProviderRefusal`.
- `image-and-embedding-input.test.ts` pinned the closed enum (`provider: 'ACME'` refused); that case is now a blank provider.
- `packages/quilltap/lib/theme-engine.generated.js` bundles `common.types.ts`, so it was regenerated (`npm run build:cli-theme-engine`); the CLI publishes at release, so no publish stop. The `typecheck:tests` baseline fell by 10 errors in four test files, all from the wider provider type.

### Phase 2 (S5.P2), 2026-12-07

Landed as §6 Phase 2 describes, with the migration's tie-break changed by the owner during the run. `profileFields` (`import-profiles.ts`) drops `isDefault`; the three importers create with `isDefault: false` (the duplicate strategy too), and an overwrite's patch carries no `isDefault`. `restore.ts` writes `isDefault: false` for all three kinds in `new-account` mode and keeps the archive's flags in `replace` mode. #512 confirmed: 12 of 12 cases in `profile-import-default.test.ts` and the `new-account` restore case failed on `HEAD`.

Departures and findings:

- **The migration does not keep the lowest rowid.** §4 assumed `findDefault` uses `idx_*_userId`. On the real `connection_profiles` table without planner statistics, SQLite picks the later unique `(userId, lower(trim(name)))` index, and `findDefault` returns the default whose trimmed, lower-cased name sorts first; after `PRAGMA optimize` (run at shutdown) a single-user table is scanned in rowid order, and with several user ids the name index can win again. The choice also depends on the table's row width, so a narrow test table plans differently from the real one. The owner chose to keep decision 5 as written: per table and user the migration runs `findDefault`'s own query (`SELECT * … WHERE "userId" = ? AND "isDefault" = ? LIMIT 1`, no ORDER BY) on the migration connection, keeps that row and clears the rest. It runs no ANALYZE, so it sees the plan the server sees. Image and embedding profiles have only the `userId` index and keep the lowest rowid either way.
- **No ORDER BY was added to `findDefault`.** Once the repair and the import fix are in, each user has at most one default per kind, so the order no longer matters.
- **§7's test is "the migration keeps the row `findDefault` returns"**, not "`findDefault` returns the lowest rowid". `repair-duplicate-default-profiles.test.ts` creates the three tables with DDL.md's full column lists and indexes in the real order, builds `findDefault`'s SQL with `buildSelectQuery`, and checks the survivor with and without statistics across three user ids; one case pins that the connection survivor is the name-first row, not the lowest rowid.
- `shouldRun` is true whenever a profile table with `userId` and `isDefault` exists, so the pass runs once and is recorded; `dependsOn` names `add-connection-profile-unique-name-index-v1`, because that index changes the plan. `introducedInVersion` is `4.17.0`, the first migration of this release (the 4.16 migrations used `4.16.0` during 4.16 development).
- No export schema or backup change: `sanitizeProfile` still exports `isDefault`, which `replace` restores rely on; the import side ignores it.

### Phase 3 (S5.P3), 2026-12-07

Landed as §6 Phase 3 describes, with the owner's confirmed choices (one-hour memory, `name` ≡ `name:latest` only, the retry through `buildMessageContext`). `resolveNativeToolSupport` in `model-catalog.ts` decides in this order: the profile's Tool format (Simple JSON or Text-block answers false), a learned refusal, the live catalog, the plugin table, the OpenRouter cache, `FALLBACK_PRICING`, then native; it never reads the logs (the 50-row read per turn is gone). A refused native call records the refusal (`processSingleton('llm.nativeToolRefusals')`, one hour, keyed by provider, base URL and folded model), shows "Retrying with text tools for <name>…", and the orchestrator re-runs the turn once with the slate as for a model without native tools; the `tools: []` retry is deleted. #513 confirmed: 11 of 16 cases in the two main test files, and both cases of `build-tools-native-support.test.ts`, failed on `HEAD`. Live on V4test: a normal Auto turn (Z.AI) resolved native support and ran with 38 tools. The refusal path was not reproduced live: no model on this machine refuses tools.

Departures and findings:

- **The one-hour TTL is its own constant** (`NATIVE_TOOL_REFUSAL_TTL_MS`); §5's mention of output-ceiling.ts's local TTL is two minutes, not an hour.
- **The retry's prompt is rebuilt dry, on the first build's transcript.** `buildMessageContext` posts whispers, mail, scene state and recall stamps; a plain second run would duplicate them and its gates would drop sections because of the first run's posts. The rebuild runs inside `runDry` with `dryRepositories`, and `buildMessageContext` takes an optional `transcript`.
- A Native profile still falls through the order (help: "If the model cannot do it, Quilltap falls back to Simple JSON").
- The orchestrator wiring has no end-to-end unit test (no `processMessage` harness); the retry test stands in for the context build.
- Found, not fixed: a retry on a turn that also makes a memory recap or an uncached inline compression makes it again inside the dry rebuild (one extra cheap call); the job child learns refusals in its own registry, so autonomous and Salon turns each learn once an hour; Brahma, the one-shot loop and help chat pass no key to `buildTools` and keep their own tool-unsupported handling.

### Phase 4 (S5.P4), 2026-12-07

Landed as §5.6 describes. `components/providers/ProviderIcon.tsx` (moved with `git mv`) holds `ProviderIcon`, `ProviderBadge` and `PluginIconData`; both components take `provider` and read the plugin's `icon`, `abbreviation` and `displayName` from `useProviders()`. `ProviderIcon` draws the icon, or the abbreviation on a `qt-badge-secondary` tile (`qt-provider-icon-tile`); a name the catalogue lacks keeps its raw name as its label and its first three letters, upper-cased, as its abbreviation. The mark is `role="img"` named with the display name, or `aria-hidden` (`decorative`) where the name is written beside it: inside `ProviderBadge`, the wizard's `ProviderTile` and the By-provider card header. Surfaces moved: the image list (`image-profiles-tab.tsx`), the embedding list (`ProfileList.tsx`), `ImageProfilePicker`, `ProviderModelBadge` (and through it the chat avatar, character card, participant card, character pickers, Aurora and `RouteTrailBadge`), the By-provider card header (no mark on the Courier card) and `ProviderTile`, which now passes only the provider id. Deleted: `PROVIDER_DEFAULTS`, `PROVIDER_BADGES`, `components/settings/embedding-profiles/ProviderBadge.tsx`, `PROVIDER_BADGE_CLASSES` and the five `.qt-badge-provider-*` rules in both blocks of `_content.css` (no bundled theme, Calliope doc, theme hook or styled-by entry named them). `provider-icon.test.tsx` (7 cases) and the grep-test `provider-badge-chokepoint.test.ts` (no `qt-badge-provider-`, none of the three tables, no `.colors` / `colors.bg|text|icon` read outside `lib/schemas/plugin-manifest.ts`) are new.

Departures and findings:

- **`GET /api/v1/providers` no longer returns `colors`.** §5.6 says the host reads plugin `colors` nowhere after this phase, and the route was the last reader (it passed the field through; no client read it). §5.5's "keeps every existing field" is read as excluding a field the plugin-contract spec deletes. API.md's example lost it and gained a note on `icon`. The wizard's `ProviderInfo.colors` went with it. The search-provider interface and the manifest schema still declare `colors`; deleting them is the plugin-contract spec's Phase 5.
- **The plugin-contract spec's finding is fixed here.** `ProviderIcon` tested a JSX element (always truthy), so icon data with nothing to draw rendered nothing; a drawable check (`svg`, or `viewBox` with paths, circles or text) now decides, and anything else falls back to the abbreviation.
- **Per-provider tint is gone.** `PROVIDER_DEFAULTS` tinted the mark under chat avatars and on character cards (`qt-text-success` for OpenAI and so on); every bundled icon is drawn in `currentColor`, so marks now take the surrounding text colour. The image list's pills were tinted by `PROVIDER_BADGES` and the embedding list's by five classes; both are neutral `qt-badge-secondary` pills with an icon now.
- **`GOOGLE_IMAGEN` shows its raw name** ("GOOGLE_IMAGEN", "GOO") until Phase 5 resolves legacy names through the catalogue; `PROVIDER_BADGES` used to call it "Google Imagen".
- **Not `<Icon>`.** A provider mark is the plugin's own artwork, not a registry glyph (ICON_INVENTORY.md §4 lists it among the non-icon SVGs), so it stays an inline SVG; the entry there names the new path.
- **`components/providers/` is the React context-provider folder** (`session-provider.tsx`, `theme-provider.tsx` and so on); the file sits there as §5.1 places it.
- `useProviders().getProviderIcon` lost its last caller and was deleted. `getProviderDisplayName` had none before this phase and was left.
- **Text labels not moved**, because they are plain text in an `<option>` or a string prop where no badge can go: the profile pickers' option text (`ProfileOption`, `ImageGenerationCard`, `ExternalPromptDialog`, `StoryBackgroundsSettings`, `WardrobeImageSettings`, `AIImportWizard`, `AvatarGenerationPane`, `WardrobeItemImageSection`, `InlineBrahmaProfileSelect`, `memory-consolidation-particulars`, `AddCharacterDialog`, `import-from-image-modal`, `ProfileModal`'s fallback list), the `SettingsCard` subtitles of the connection profile and API key lists (`ProfileCard`, `ApiKeyCard`), the Brahma model picker's sublabel and rows, the LLM log rows (`llm-logs-card`, `LLMInspectorEntry`), the key import preview and `UncensoredDeskCard`'s label. They print the raw provider name. The connection profile list could take a `ProviderBadge` like the image and embedding lists; §5.6 does not list it, so it is left for Phase 11's editor work or a later row.
- Tests changed: `provider-tiles.test.tsx` renders inside `renderWithQuery`, mocks the providers fetch and waits for the catalogue (`{ timeout: 4000 }`) before its unchanged assertions; `quick-setup.test.tsx` renders inside `renderWithQuery` (QuickSetup's tiles now read the catalogue); `provider-tiles.test.tsx`, `quick-setup.test.tsx`, `quick-setup-plan.test.ts` and `test-confirm-step.test.tsx` drop `colors` from their `ProviderInfo` fixtures.

### Phase 5 (S5.P5), 2026-12-10

Landed as §5.5 describes, with the registry's own lookup left exact (below). `lib/plugins/provider-catalogue.ts` holds `getProviderFacts`, `listProviderFacts`, `providerServes` and the narrow readers (`listProviderNames`, `resolveProviderName`, `providerAttachmentSupport`, `providerAttachmentMimeTypes`, `providerEmbeddingModels`, `imageTransportingProviderNames`, `providerRunsLocally`). It reads the provider and search registries at call time and caches nothing, so a plugin enabled, disabled, installed or upgraded (every one ends in `reloadPlugins()`, which refills the registries) shows on the next call; before plugins load it knows no provider. `GET /api/v1/providers` is `listProviderFacts` with `?capability=` (parsed with `listProvidersQuery`, `lib/api/contract/schemas/providers.ts`; the four kinds are named once, in `lib/schemas/provider-kind.ts`); every field it returned at `HEAD` is unchanged (pinned from the seventeen bundled plugins in `__tests__/fixtures/providers/head-provider-responses.json` before the rebuild) and the new fields are additions. The image and embedding `?action=list-providers` answers are adapters with byte-identical bodies, marked agent-only. `embeddingProviderRefusal` asks `providerServes(provider, 'embedding')`, its messages and log contexts unchanged; `getEmbeddingProviders` and `getEmbeddingModels` read the catalogue. Deleted as §5.5 lists: the `ProfileModal.tsx` options fallback and `getModelSuggestions`, `FALLBACK_PROVIDERS`, `PROVIDER_METADATA` with `toEmbeddingProviderInfo`, the `ProfileList.tsx` key list, `useEmbeddingProviderNamesQuery` (and the `embeddingProfiles.providerNames` and `imageProfiles.providers` query keys), `PROVIDER_ATTACHMENT_CAPABILITIES` with the name-taking helpers of `attachment-support.ts` (now pure helpers over MIME types), the `GOOGLE_IMAGEN` hand map and cast, and `ToolRegistry.toProviderFormat`. Each editor shows `ErrorAlert` with Retry when the providers request fails. All seventeen bundled plugins' attachment declarations give exactly the MIME types the deleted table gave (`provider-catalogue.test.ts`, written as a fixed expectation of the table's values).

Departures and findings:

- **The registry's `getProvider` stays exact; legacy names resolve in the catalogue.** §5.5 says the registry's lookup resolves them too. Doing so changes how a stored `GOOGLE_IMAGEN` image profile generates: `getImageGenerationModels` would answer Google's models, whose per-model `orientationSupport` that row has never had, so its size and aspect parameters would change. The row was to be neutral and such a profile was to keep working exactly as before, so the registry gained `resolveProviderName` instead, the catalogue resolves through it (`getProviderFacts`, `providerServes`, `providerEmbeddingModels`), and `createImageProvider` resolves through `resolveProviderName` where the hand map was. Turning on resolution in `getProvider` is a one-line change for the owner to choose; `provider-catalogue.test.ts` pins the present behaviour.
- **§4's traced item "a `GOOGLE_IMAGEN` row gets no constraints or LoRA support" does not reproduce:** the Google plugin declares neither image constraints nor LoRA support, under either name. Struck (pinned in `provider-catalogue.test.ts`).
- **`runsLocally` lives in `lib/plugins/provider-locality.ts`, not in the catalogue module.** `isLocalProvider` keeps its ten call sites and reads that file, as the catalogue's facts do. The catalogue module cannot be its source: it imports the provider registry, which wraps every text provider in `output-ceiling.ts`, one of `isLocalProvider`'s readers (a new import cycle), and its import weight broke the tests of five `isLocalProvider` readers that mock the registry. Phase 13 changes that one file.
- **`imageModels` falls back to the image provider's own `supportedModels`** (as `{ id, name: id }`) when the plugin declares no `getModels`, which is how `list-providers` built `defaultModels`; Grok and Z.AI declare none.
- **Visible changes beyond the named exception**, all from the deleted host lists: the embedding editor's picker shows the plugins' names and descriptions ("Ollama", "llama.cpp", where `PROVIDER_METADATA` said "Ollama (Local)", "llama.cpp (Local)"); a new image profile opened from the Google or Grok card fills in the plugin's first model rather than the fallback list's; the connection editor's model box suggests nothing before Fetch Models; a `GOOGLE_IMAGEN` profile's badge shows Google's icon and name (Phase 4's note); the describer error ("cannot send images") lists the transporting providers by plugin name from the catalogue (it now includes llama.cpp, which the table listed but the sentence left out). The By-provider view still groups a `GOOGLE_IMAGEN` profile under its stored name (Phase 11's view), with Google's icon on that card.
- **Client readers:** the connection and embedding modals take the error as props (`providersLoadError`, `onRetryProviders`) from their hosts, which hold the one providers query, so the modals stay renderable without a query client; the image form reads `useProvidersQuery` itself. One sentence for all three: `providersLoadErrorMessage` (`lib/hooks/use-profiles.ts`). Legacy names on the client resolve with `findProvider` (`components/providers/find-provider.ts`).
- `lib/host-rewrite.ts` makes its child logger on first use, as the plugin registries already do, so modules that only import the registry load under tests whose logger mock has no `child`.
- Tests changed because they tested what the phase deletes: `llm-attachment-support.test.ts` (the table's cases dropped; the name-based helper cases now ask the catalogue over the bundled builds and expect the same values), `image-transport.test.ts` (the registry-down mirror branch and the build-against-mirror comparison dropped; the real declarations go through the registry branch), `use-providers-query.test.tsx` (the deleted hook's case), `file-attachment-fallback.test.ts` and `wardrobe/image-analysis.test.ts` (each registers the Ollama plugin's declaration, which the deleted mirror supplied while the registry was down; no assertion changed), `api/contract/metadata.test.ts` (the two actions this phase marks agent-only) and the `utility-chokepoints` error-message baseline for the providers route (2 → 1, the ratchet's own demand).
- **Rework round 1: the browser bundle.** As first handed back, `lib/llm/connection-profile-utils.ts` read the catalogue while two client files imported it (`components/characters/ai-wizard/hooks/useAIWizard.ts` for the vision check, `components/settings/connection-profiles/hooks/useProfileForm.ts` for the profile limits), so every page that bundles the workspace failed to build; `tsc` and jest could not see it. Sixteen `'use client'` files reached the catalogue through those two. The fix keeps §5.5's split: the four limit helpers moved to `lib/llm/profile-limits.ts` (pure; `connection-profile-utils.ts` re-exports them so server readers are unchanged), the profile MIME rule became `profileAcceptsMimeType(profile, mimeType, providerMimeTypes)` in `lib/llm/attachment-support.ts` (pure; the server's `profileSupportsMimeType` calls it with the catalogue's types), and the wizard reads each provider's `attachmentSupport` from the providers payload through `useProvidersQuery` with a `select`. Results are unchanged: an image type is decided by the profile's own flag on both sides, and other types by the same `attachmentMimeTypes` over the same declaration. The new gate `__tests__/unit/architecture/client-server-only-modules.test.ts` walks value and lazy imports (not type imports) from every `'use client'` file with the layer gate's import graph and fails, naming the chain, on a path to the catalogue or a provider registry; it failed on the first hand-back with sixteen chains and passes now. It does not cover the database or Node built-ins in general (the logger already reaches `lib/paths.ts` from client code at `HEAD`, which the bundler handles); a one-off walk past the logger found no client path to `lib/repositories/factory.ts` or any other file importing a Node built-in.
- `plugins/LLM-PROVIDER-GUIDE.md`'s "Host code a new provider still touches" list named `LOCAL_PROVIDERS`, the attachment mirror, `FALLBACK_PROVIDERS` and `PROVIDER_METADATA`; the coordinator rewrote it for the catalogue (a doc under `plugins/`, no plugin source or bundle changed).
- **Live on the scratch instance (coordinator):** `GET /api/v1/providers` listed the fifteen installed providers (the seventeen bundled plugins' thirteen provider and two search entries, with one third-party image plugin among them) with the new fields; `?capability=` filtered for each of the four kinds and an unknown value answered 400. The image editor listed seven image providers including the third-party one, and switching provider filled in the plugin's first model. With the providers request made to fail in the browser, the image editor showed the error sentence with **Retry** where the picker was, and Retry brought the picker back. The connection and embedding editors, the By-provider and By-kind lists and their attachment lines, and the character AI wizard (the hook the first hand-back broke) read correctly, and a chat turn answered.
- **Found, not fixed, and filed:** #620 (`PROVIDER_LIMITS` in `lib/image-gen/prompt-expansion.ts` knows only `OPENAI`, `GROK` and `GOOGLE_IMAGEN`, so prompt crafting for every other image provider is told "Target length: undefined"; Phase 12 is the natural place) and #621 (the connection editor's "Non-image attachments" line lists image types; the same text as before this phase).

### Phase 6 (S5.P6), 2026-12-10

Landed as §5.8 and §5.9 describe, with the departures below. `lib/profiles/usability.ts` (pure, client-safe) holds `profileNeedsKey(profile, facts, rule?)` and `isProfileUsable(profile, facts, rule?)`; `facts` is anything with `configRequirements` (the catalogue's facts or a `GET /api/v1/providers` row), and `rule` is `ProfileKeyRule<P> = { keyless?: (profile: P) => boolean }`, the one descriptor field Phase 9's descriptors will carry. The server half is its own file, `lib/profiles/resolve-api-key.ts`: `resolveProfileApiKey(repos, profile, rule?)` and `isStoredProfileUsable(profile, rule?)`, which read the catalogue through a new narrow reader, `providerConfigRequirements(name)` (legacy names resolved). Every §4 image site uses them: the three resolvers in `profile-resolution.ts`, the `generate_image` tool's profile load, the story-background and character-avatar jobs, wardrobe and item-family pictures, the avatar preview, the image understudy and `ImageProfilePicker`'s preselection. `validateImageProfile` is deleted with its re-export. The image editor shows the key field per `configRequirements` (hidden when the provider takes no key, optional with **None — the provider needs no key** when it accepts one, required otherwise; Fetch Models is enabled without a key for a provider that needs none). `lib/profiles/pick.ts` holds `pickProfileId` and `pickProfile` (the same pick, answering the row); `resolveDefaultConnectionProfileId` is a binding of it and the §5.9 hand spellings moved onto it, each with its last resort unchanged. `default-pick-chokepoint.test.ts` fails on a `.find(…)` whose test reads `.isDefault` in `components/` or `app/` (balanced on parentheses, so a multi-line call counts), with a per-file count and reason for seven non-profile lists (themes, two album pickers, three system-prompt lists, `QuickSetup.tsx`'s built-in-embedder question); a count that drifts fails. `lib/profiles/` is in the domain layer (`architecture/layers.json`). No `'use client'` file reaches `resolve-api-key.ts` (the client-bundle gate passes); `pick.ts` and `usability.ts` import nothing server-side.

Departures and findings:

- **`isProfileUsable` does not require the provider to be known to the catalogue, and `resolveProfileApiKey` has no `provider-missing` reason.** §5.8 reads "provider known to the catalogue and (key or not needed)". Every image site today lets a profile with a key through whatever its provider, and fails later at the plugin (`createImageProvider`), so a profile whose plugin was removed or disabled (a bundled one included) would have changed outcome at every site. To stay neutral, a provider no installed plugin answers to is a provider that needs a key: usable with a key, `no-key` without one, exactly as before. The `provider-missing` failure is left out because no site raised anything at the key step for it.
- **A stored key is read before the catalogue is asked.** `resolveProfileApiKey` reads and sends a key the profile names whatever the provider says (a gone or empty row is `key-missing`, the outcome every site gave an empty `key_value`); only a profile without a key asks the catalogue. So a keyless plugin with a key attached receives that key, as the connection resolver does for an accepting provider, and the catalogue is never consulted on the bundled path.
- **`userId` is gone** from the signature (`resolveProfileApiKey(repos, profile, rule?)`), as from the key repository.
- **`pickToolProfileId` fits only in its middle.** Its preferred step takes the preferred profile whether or not it can use tools, and it falls back to the first profile of all when none can; `pickProfileId`'s preferred step requires `usable`. The default and first-usable steps are `pickProfileId(profiles, { usable: allowToolUse, lastResort: 'first' })`; the preferred step and the final fallback stay in `pick-tool-profile.ts`, so its answer for every list is unchanged. It had no tests; `__tests__/unit/components/agent-stream/pick-tool-profile.test.ts` pinned it before the change.
- **Last resorts, unchanged:** `resolveDefaultConnectionProfileId` none (preferred: the character's default); `useAIImport`, `useAIWizard`, `ExternalPromptDialog` first (behind the picked id); `BrahmaConsolePanel` first (launcher only); `AvatarGenerationPane` first; `WardrobeItemImageSection` first (preferred: the designated profile); `WardrobeImageSettings` none; `ProviderWizard` and `existingProfilesFrom` none for chat, first for embedding and image; `ImageProfilePicker` none, with `isProfileUsable` as `usable`.
- **Sites added to the sweep:** `loadInstanceDefaultImageProfileId` (`lib/settings/chat-ladder-context.ts`), the story-background default rung's loader, gated on `apiKeyId` and missed by §4; the image profile list's missing-key warning (`image-profiles-tab.tsx`), now shown only for a provider that needs a key; the two server spellings in `app/` the grep-test covers, the image route's classifier profile (`app/api/v1/images/route.ts`, first) and the connection-profile sort's default (`app/api/v1/connection-profiles/route.ts`, none).
- **Found, not fixed:** `BrahmaConsolePanel`'s comment says the launcher falls to "the first tool-enabled one when the default allows no tools" (the server's `findToolEnabledProfileOrDefault`), but the code it describes takes the default, else the first profile, tools or not. The move kept the code's answer (`lastResort: 'first'`, no `usable`) and the comment as it was.
- **Kept:** `getDefaultImageProfile` (no caller, and it gates nothing: it only labels the key); the text understudy's own key read (`decryptKey`, connection profiles are not this phase's), so a keyless connection profile is still passed over as a text understudy.
- **Pinned before each move** (all passing on `HEAD`): no key, a gone or empty key row, and a provider no plugin answers to, for every image site, in `profile-resolution-keyless.test.ts`, `image-generation-profile-key.test.ts`, `image-job-profile-key.test.ts`, `image-profile-key-outcomes.test.ts`, `understudy-image-key.test.ts` and `image-profile-picker-default.test.tsx`; each file's keyless case failed on `HEAD`, as did the two keyless cases of `image-profile-key-field.test.tsx` (editor and list). No existing test changed.
- The plugin SDK already says a provider with `requiresApiKey: false` is called with `''` (`ProviderPlugin`'s doc comment); nothing under `packages/` changed.
- **Live on the scratch instance (coordinator):** the app boots; an image profile for a provider that needs a key opens with its **API Key** field and the same choices as before; the Generate Image page preselects the default image profile; one picture was generated through another profile's stored key in fifteen seconds; the character AI wizard preselects the default connection profile; the instance's log shows no error and nothing shaped like a key. No keyless image plugin is installed there, so the keyless path is held by the tests alone.
- **Filed:** #622 (the text understudy never uses a connection profile with no key, so an Ollama or llama.cpp profile set as the uncensored text profile is passed over) and #623 (the Console launcher's pick against its comment). For Phases 7 and 11: the image editor has no base-URL field and image `list-models` fetches live only with an `apiKeyId`, so a keyless local image plugin cannot yet be pointed at an address or list its models live.

### Phase 7 (S5.P7), 2026-12-10

Landed as §5.7 describes, with the departures below. `lib/plugins/provider-door.ts` holds `listProviderModels` and `probeProvider` for `chat`, `image` and `embedding` (`ProviderCapabilitySchema` in `lib/schemas/provider-kind.ts`, the kinds named once). Both resolve the provider, key and address through `resolveProviderTarget`, the only place a stored key is loaded for a list or a probe; it now takes an unsaved key (`apiKey`, used instead of a stored one, never stored, logged or echoed) and `keyOptional`, and accepts a key saved under a legacy name of the same plugin (`resolveProviderName` on both sides, asked only when the names differ). A key saved for another provider is refused there, with its 400 and sentence, before any provider is asked, for every list, every probe and every adapter (`provider-door.test.ts`, `provider-door-adapters.test.ts`). `POST /api/v1/models` takes `capability` (default `chat`, whose body is unchanged) and `source`, and `?action=probe` is new. The seven old actions (`test-connection`, `test-message`, image `list-models` and `validate-key`, embedding `list-models`, `fetch-models` and `test`) are adapters over the door, marked agent-only; the chat list is the route's own default and calls the door directly. Each old handler's success and failure bodies were recorded at `HEAD` in `__tests__/unit/app/api/v1/provider-door-adapters.test.ts` (44 cases passed there, the five refusal cases failed) and pass unchanged after (49). Writes to `provider_models`: a chat list always (`'chat'`, with the base URL), an image list only when the provider answered (`'image'`), an embedding list only when it is the plugin's declared list (`'embedding'`), all in the door. Client: `lib/hooks/use-provider-models.ts` (`useProviderModels`, `useFetchProviderModels`, `useProviderProbe`, keys in `queryKeys.providerModels`), used by the three editors; `components/setup-wizard/wizard-api.ts` uses the same two requests. The door and the target are on the client-bundle gate's server-only list, and the grep-test `provider-door-chokepoint.test.ts` holds the three calls to `lib/plugins/`.

Departures and findings:

- **Three callers outside `lib/plugins/` stay, allowlisted with counts.** §7 says `getAvailableModels(`, `validateApiKey(` and `testProviderConnection(` are called only from `provider-door.ts`, the registry and `lib/plugins/`. The coordinator settled three others as they are: `app/api/v1/api-keys/[id]/route.ts` (tests one stored key against the provider its own row names, search providers included, which the door's three capabilities do not cover), `lib/tools/almanack/phase2-machinery.ts` (the system report's read-only listing when the `provider_models` cache is cold) and `lib/llm/local-reachability.ts` (the liveness check for local providers, on a saved profile's own key and address). None was moved: the door's lists write `provider_models`, which a report must not; `resolveProviderTarget`'s base-URL and key requirements would change what the Almanack and the reachability check ask; and the key test would need a search capability the door does not have. The grep-test counts calls per file, so a second call in an allowlisted file fails; it tells a call from a declaration by a preceding declaration keyword or a parameter list followed by `:` or `{`.
- **`source` on the list.** §5.7's list takes no source, but the editors and adapters ask for three different things: the plugin's declared embedding models (`builtin`), the provider's installed ones (`provider`, the old `fetch-models`), and "the provider if it can, else the plugin's" (`auto`, the default and §5.7's description). Image reads `builtin` and treats the other two as `auto`; chat always asks the provider.
- **Refusals are data.** The door answers a refusal as `{ ok: false, status, message, reason }` and a provider's own answer as `passed: true | false`, so each adapter keeps its old body: `validate-key` answers a key that does not exist and an unavailable provider with `200 { valid: false, message }` as before, and the refusal of a key for another provider with its 400 in the same shape; `test-connection` answers it as `400 { valid: false, provider, error }`. The new `?action=probe` answers a refusal as a 4xx `{ error }` and a provider that was asked as `200 { ok, capability, provider, … }`.
- **Each probe checks its configuration as before.** The chat probes resolve the target with `baseUrlOptional` and `keyOptional` and then run `validateProviderConfig`, so their messages (`API key is required for OPENAI`) are the old ones; the embedding probe leaves a missing key to the embedding service (`No API key found for … embedding profile`), which now takes the door's key (`generateEmbedding`'s `resolvedApiKey`) instead of reading the profile's. An image probe without a key for a provider that needs one is refused (`key-required`); `validate-key` always names a key.
- **Keyless providers (Phase 6's rule).** An image list asks a provider whose plugin needs no key live with `''`; an embedding list in `auto` asks a provider that needs no key, and gives the declared list without asking one that needs a key and has none. The built-in embedder's probe answers "Built-in embeddings need no connection." as before. Every bundled image provider needs a key, so bundled behaviour is unchanged.
- **A third hook and plain requests.** A Fetch Models button asks on a click, not as it renders, so `useFetchProviderModels` fetches through the same key and request (`queryClient.fetchQuery`). `wizard-api.ts` is not a component and cannot call hooks; it calls `requestProviderModels` and `requestProviderProbe`, the requests the hooks make. A probe mutation keeps no variables after it settles (`gcTime: 0`).
- **The embedding editor reads its own suggestions.** It lists the chosen provider's declared models through `useProviderModels('embedding', { source: 'builtin' })`, so the Settings embedding tab and the By-provider view no longer load every provider's list up front, and the `embeddingProfiles.models` key is deleted (part of what Phase 11 drops from the By-provider view). The `provider_models` rows for declared embedding models are now written per provider as the editor shows it, not for every provider when the views load.
- **What each editor shows on a failure is the same.** Connection: **Connect** and **Test Message** show the server's sentence (a refusal) or the provider's error; **Fetch Models** shows its error and clears the list; the list fetched when editing stays silent. Image: a list that cannot be had falls back to the plugin's built-in models and keeps the selected model; **Validate** shows `✗` with the reason. Embedding: **Fetch Installed Models** shows its error above the picker and keeps the declared list. One visible difference: while the image editor loads a new provider's list, the picker shows that provider's built-in models rather than the previous provider's list.
- An error that is not an `Error` is worded by `getErrorMessage` in the door (its text, or `String(value)`), where two handlers used a fixed fallback.
- Tests changed because the editors now ask through the hooks: `connection-profiles-tab.test.tsx`, `profile-modal-api-key.test.tsx`, `profile-modal-base-url.test.tsx`, `profile-modal-optional-api-key.test.tsx` (probe and list bodies captured from `fetch` at `/api/v1/models`, renders inside a query client); `connection-profile-modal-errors.test.tsx`, `profile-modal-dirty.test.tsx`, `use-profile-form-sampling.test.tsx`, `profile-modal-reembed.test.tsx`, `provider-list-error-state.test.tsx` (inside a query client; the embedding modal lost its `embeddingModels` prop); `image-profile-key-field.test.tsx` (the list's URL); `test-action.test.ts` (the embedding test hands `generateEmbedding` the resolved key); `api/contract/metadata.test.ts` (the seven agent-only actions); the `utility-chokepoints` error-message baselines for the four routes (the ratchet's own demand).
- **Auto-configure, added to the sweep (coordinator).** `resolveTargetApiKey` in `lib/services/auto-configure.service.ts` loaded the target profile's key with `findApiKeyById` before asking the provider's live model catalog. It now resolves it through `resolveProviderTarget` (both requirements optional), so the rule is the same there: a stored key goes only to the provider it was saved for. A refused key is not sent and only the live catalog is lost; the action's response shape is unchanged. `auto-configure.test.ts` holds the call, the refusal and the no-key case.
- **Live on the scratch instance (coordinator):** the app boots. Through `POST /api/v1/models`: a chat list (64 models), a live image list (286) and an embedding provider's declared list answered; a request naming one provider with a key saved for another was refused with 400 and the target's sentence on the list, the probe, the image list and the old `test-connection` action; a probe with an unsaved, invented key answered `ok: false` with the provider's own message, and the key appeared in neither the response nor the log. The old image and embedding `list-models` actions answered in their old shapes. In the editors: **Fetch Models**, **Connect** and **Test Message** on a connection profile; the live list, **Fetch Models** and **Validate** on an image profile; the declared list on opening an embedding profile, the list changing with the provider, and **Fetch Installed Models** for Ollama. The instance's log shows no error.
