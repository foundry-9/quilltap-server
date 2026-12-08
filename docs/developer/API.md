# Quilltap API Documentation

API reference for Quilltap v4.3 and later.

> **Freshness note (v4.3-dev):** The Scriptorium / Document Mode work, the Salon Staff (Librarian, Host, Concierge, Aurora, Lantern, Prospero) announcement system, and the Ariel terminal subsystem landed during 4.3-dev. The chat-actions list, the LLM-tools list, the terminals endpoints, and the message schema below reflect those changes; older subsections may still describe earlier shapes verbatim. When in doubt, the source of truth is `app/api/v1/`, `lib/schemas/`, and `lib/tools/`. Notable additions since v4.2:
>
> - **Mount Points** (`/api/v1/mount-points`) — Scriptorium document-store CRUD, files/folders/blobs operations, scan/convert/deconvert/sync actions, and per-project linking
> - **Terminals** (`/api/v1/terminals`) — Ariel PTY session spawn, list, signal, write, and ring-buffer access
> - **Chat actions overhaul** — handlers under `app/api/v1/chats/[id]/actions/` were consolidated; current action set: `agent-mode`, `announcement`, `announcement-preview`, `avatars`, `bulk`, `danger-classification`, `documents`, `inform`, `mailbox`, `memories`, `merge`, `outfit`, `participants`, `photo-albums`, `rebuild-summary`, `regenerate-avatar`, `render-conversation`, `retry-image-uncensored`, `rng`, `run-tool`, `save-image`, `send-mail`, `state`, `story-background`, `tags`, `title`, `toggle-avatar-generation`, `tools`, `turn`
> - **New built-in LLM tools** — `doc_*` family (read/write/grep/list/move/copy/str_replace/focus/open/close/insert_text/update_heading/read_heading/read_frontmatter/update_frontmatter/create_folder/delete_folder/delete_file, plus blob variants), `self_inventory`, `state`, `whisper`, `read_conversation`, `submit_final_response`, `upsert_annotation`, `delete_annotation`, and the `wardrobe_*` family (`wardrobe_list`/`wardrobe_read`/`wardrobe_wear`/`wardrobe_take_off`/`wardrobe_create`/`wardrobe_update`/`wardrobe_archive`). The unified search tool is now named `search` (was `search_memories`).
> - **Retired tools** — `file_management` and the file-write-permission infrastructure are gone; many `project_info` actions were trimmed.
> - **`systemSender` enum on messages** — `lantern`, `aurora`, `librarian`, `concierge`, `prospero`, `host`, `commonplaceBook`, `ariel`, `carina`, `suparna`. See `lib/schemas/chat.types.ts`.
> - **`systemTransparency` on characters** — per-character covenant toggle.
>
> **Freshness note (v4.7-dev):** Additions since v4.3:
>
> - **Brahma Console** (`/api/v1/brahma-console`) — a character-less, memory-free generic-LLM surface with its own collection/item/messages endpoints (see [Brahma Console](#brahma-console)).
> - **Calliope** (`/api/v1/calliope`, 4.14) — the theme editor's assistant: console conversations about one theme draft, whose proposals the editor tries, keeps or discards (see [Calliope](#calliope)); settings at `/api/v1/settings/calliope`.
> - **The Post Office** — inter-character mail. Two new chat actions: `POST /api/v1/chats/[id]?action=send-mail` (post a letter as a player-character) and `GET /api/v1/chats/[id]?action=mailbox&characterId=…` (list a player-character's mailbox). New LLM tools `send_mail` and `list_email` (renamed `list_mail` in 4.10, alongside the new `read_mail` and `discard_mail`); deliveries are announced by the `suparna` Staff sender.
> - **Carina** — inline LLM queries via `@Name:` / `@Name?` markup and the `ask_carina` tool; answers post as `systemSender: 'carina'` rendered with the answerer's own avatar. `@Brahma` reaches the Brahma Console as a Carina answerer.
> - **New `systemSender` values** — `carina` (inline-query answers) and `suparna` (Post Office mail-delivery announcements).
> - **Scriptorium per-document policy flags** — mounted markdown may carry `embed` / `character_read` / `character_write` frontmatter flags (stored on `doc_mount_file_links`), governing characters only.

> **Freshness note (v4.10-dev):** Additions since v4.9:
>
> - **The Concierge's own settings** — `GET`/`PUT /api/v1/settings/chat` carry `conciergeSettings` (on-duty switch, the uncensored desk, the refusal auto-switch, `newChatsStartAs`, display, the opt-in pre-screen); `dangerousContentSettings`, `uncensoredImageDescriptionProfileId` and `cheapLLMSettings.imagePromptProfileId` are gone from the payload and a `PUT` carrying any of them is a `400`. `POST /api/v1/chats` without `conciergeState` starts the chat in `conciergeSettings.newChatsStartAs`. The `help_settings` tool gained a `concierge` category (its `chat` category no longer returns Concierge settings).
> - **Three-state Concierge** — `conciergeState` on `POST /api/v1/chats` and `PUT /api/v1/chats/[id]` is now `'moderated' | 'unmoderated' | 'locked'`; the four retired values (`'monitored' | 'flagged' | 'vouched' | 'uncensored'`) are rejected with `400`. `GET /api/v1/chats/[id]` returns `conciergeState`, `conciergeSetBy` (`'operator' | 'concierge' | null`), `conciergeReason` and `conciergeRefusalCount`, and no longer returns `conciergeOverride`. List payloads (Salon list, homepage recent chats, project chats, character conversations) carry `conciergeState`, `conciergeSetBy`, `conciergeReason` and `dangerCategories`.
>
> **Freshness note (v4.9-dev):** Additions since v4.7:
>
> - **Realtime invalidation socket** — `GET /api/v1/system/realtime/stream` (WebSocket). Frames say *what* changed, never *what it changed to*; the client invalidates and re-reads through this API. See [System Realtime Stream](#system-realtime-stream).
> - **Connection-profile fallback chains** — `fallbackProfileId` (the understudy) and `allowTierFallback` on connection profiles. Chains are capped at three attempts and never recurse. See [Connection Profiles](#connection-profiles).
> - **Image-profile LoRA adapters and model options** — the reserved `loras` parameter key (validated by `ImageLoraSpecSchema`), the per-model `loraSupport` block on the models response, and `POST /api/v1/image-profiles?action=lora-metadata` for reading a LoRA source's public HuggingFace card.
> - **Four-state Concierge** — `conciergeState` (`'monitored' | 'flagged' | 'vouched' | 'uncensored'`) on `POST /api/v1/chats` and `PUT /api/v1/chats/[id]`, applied through the one transition chokepoint `applyConciergeFlip`. *Superseded in 4.10 by the three states; see below.*
> - **Chat-action set (current)** — `accessible-stores`, `agent-mode`, `announcement`, `announcement-preview`, `avatars`, `bulk`, `cost`, `danger-classification`, `documents`, `export`, `export-markdown`, `group-stores`, `mailbox`, `memories`, `merge`, `outfit`, `outfit-summary`, `participants`, `impersonation-voice-preview`, `inform`, `photo-albums`, `rebuild-summary`, `recall-replay`, `regenerate-avatar`, `render-conversation`, `retry-image-uncensored`, `rng`, `run-tool`, `save-image`, `scenario`, `send-mail`, `state`, `stop-turn`, `raise-hand`, `story-background`, `tags`, `title`, `toggle-avatar-generation`, `tools`, `turn`, `wardrobe-history`, `wardrobe-rollback`. This supersedes the v4.3 list above.
> - **Scenario changed mid-chat** — `POST /api/v1/chats/[id]?action=scenario`; the Host announces the change as a revision.
> - **Archivable scenarios and wardrobe items** — archived rows drop out of every listing unless `includeArchived` is passed.

> **Freshness note (v4.10-dev):** Additions since v4.9:
>
> - **Impersonated-line voice rewrite** — `POST /api/v1/chats/[id]?action=impersonation-voice-preview` restates a line typed while impersonating a character in that character's own voice, for operator review before it posts. Gated by the `impersonationVoiceMode` field on chat settings (`'off'` / `'ask'` / `'always'`, default `'off'`); under `'ask'` the client calls this only when the operator presses Restate.
> - **Scenarios from anywhere** — `GET /api/v1/scenarios?action=everywhere` lists every scenario in the instance by owner (no bodies); `GET /api/v1/scenarios?action=read&mountPointId=&path=` reads one by ref; `GET /api/v1/chats/[id]?action=scenario-source` reports where a chat's scene came from. `scenarioRef: { mountPointId, path }` is accepted on `POST /api/v1/chats` and `POST /api/v1/chats/[id]?action=scenario`, and chats carry `scenarioSource` / `scenarioNotes`. See [Scenarios](#scenarios).

## Table of Contents

- [API Versioning](#api-versioning)
- [Authentication](#authentication)
- [Error Handling](#error-handling)
- [Providers](#providers)
- [Endpoints](#endpoints)
  - [Providers (Endpoint)](#providers-endpoint)
  - [Health](#health)
  - [Session](#session-endpoint)
  - [User Profile](#user-profile)
  - [Chat Settings](#chat-settings)
  - [Text Replacement Rules](#text-replacement-rules)
  - [API Keys](#api-keys)
  - [Connection Profiles](#connection-profiles)
  - [Embedding Profiles](#embedding-profiles)
  - [Image Profiles](#image-profiles)
  - [Models](#models)
  - [Model Classes](#model-classes)
  - [Characters](#characters)
  - [Character System Prompts](#character-system-prompts)
  - [Character Subprompts](#character-subprompts)
  - [Character Scenarios](#character-scenarios)
  - [Character Plugin Data](#character-plugin-data)
  - [NPCs](#npcs)
  - [Wardrobe (Archetypes)](#wardrobe-archetypes)
  - [Character Wardrobe](#character-wardrobe)
  - [Outfit Presets (removed)](#outfit-presets-removed)
  - [Character Photos](#character-photos)
  - [Chats](#chats)
  - [Brahma Console](#brahma-console)
  - [Calliope](#calliope)
  - [Scenario Builder](#scenario-builder)
  - [Chat Announcements](#chat-announcements)
  - [Chat Photo Albums](#chat-photo-albums)
  - [Photo Gallery](#photo-gallery)
  - [Chat Files](#chat-files)
  - [Chat File Operations](#chat-file-operations)
  - [Chat qtap:// Target](#chat-qtap-target)
  - [Chat Messages (Send & Stream)](#chat-messages-send--stream)
  - [Messages](#messages)
  - [Memories](#memories)
  - [Tags](#tags)
  - [Files](#files)
  - [Prompt Templates](#prompt-templates)
  - [Roleplay Templates](#roleplay-templates)
  - [Images](#images)
  - [Mount Points (Scriptorium)](#mount-points-scriptorium)
  - [Documents (Standalone Document Mode)](#documents-standalone-document-mode)
  - [Terminals (Ariel)](#terminals-ariel)
  - [System Backup & Restore](#system-backup--restore)
  - [System Data Directory](#system-data-directory)
  - [System Unlock](#system-unlock)
  - [System Migration Warnings](#system-migration-warnings)
  - [LLM Logs](#llm-logs)
  - [Theme Assets & Fonts](#theme-assets--fonts)
  - [Themes (v1)](#themes-v1)
  - [Theme Drafts](#theme-drafts)
  - [Search](#search)
  - [Search & Replace](#search--replace)
  - [Background Jobs](#background-jobs)
  - [LLM Tools](#llm-tools)
  - [Plugins (v1)](#plugins-v1)
  - [Projects](#projects)
  - [Groups](#groups)
  - [Scenarios](#scenarios)
  - [Help Docs](#help-docs)
  - [Help Chats](#help-chats)
  - [System Deployment](#system-deployment)
  - [System Home](#system-home)
  - [System Autonomous Rooms](#system-autonomous-rooms)
  - [System Directories](#system-browse-directory)
  - [System Conversation Summaries](#system-conversation-summaries)
  - [System Image Aesthetics](#system-image-aesthetics)
  - [System Startup Status](#system-startup-status)
  - [System Status](#system-status)
  - [System Realtime Stream](#system-realtime-stream)
  - [System Plugin Initialization](#system-plugin-initialization)
  - [System Plugin Update Check](#system-plugin-update-check)
  - [System Pepper Vault (Deprecated)](#system-pepper-vault-deprecated)
  - [File Proxy](#file-proxy)

## API Versioning

As of v2.7+, all core API endpoints use the `/api/v1/` prefix. This enables future versioning as the API evolves.

### Route Structure

The API follows a clean REST pattern:
- **Collection endpoints**: `/api/v1/[entity]` (GET list, POST create)
- **Individual endpoints**: `/api/v1/[entity]/[id]` (GET, PUT, DELETE)
- **Actions via query param**: `POST /api/v1/[entity]/[id]?action=name`

### Action Parameters

Non-CRUD operations use the `?action=` query parameter:

```
POST /api/v1/characters/[id]?action=favorite  # Toggle favorite
POST /api/v1/chats/[id]?action=regenerate-title  # Regenerate title
GET /api/v1/characters/[id]?action=export  # Export character
```


**Path-segment actions moved (4.13).** Every action that used to be a path segment or a body discriminator is now `?action=` on its parent route: `wardrobe?action=analyze-image|preview-avatar|move-to-tier|copy-to-tier`, `atlas?action=move-to-tier|copy-to-tier`, `inventory?action=move-to-tier|copy-to-tier`, `groups?action=scenarios`, `system/plugins?action=state|initialize|upgrades|mark-upgrades-notified`, `system/directories` (a plain read), `chats/[id]?action=turn-*` and `system/tools?action=tasks-queue-start|stop`. The old forms (and `lib/api/deprecated-path.ts`, which kept them answering) were removed in 4.14; an old body-discriminator action (`chats/[id]?action=turn`, `POST system/tools?action=tasks-queue`) is now an unknown action, a 400.

**Accepted exceptions.** `GET /api/v1/files/proxy/[...key]` and `GET /api/v1/chats/[id]/qtap-target` are byte routes: the page CSP is lifted from them by path in `next.config.js` (a query string cannot be matched there), and `files/proxy` URLs are written into stored content. `/api/v1/search-replace?action=preview|execute|global-preview|global-execute|global-progress|global-status|global-stop` is a feature route that already dispatches on `?action=`.
### Legacy Routes Removed

As of v2.8, legacy routes (without `/v1/` prefix) have been removed. Only `/api/v1/` routes are supported.

A few non-v1 routes remain for specific purposes:
- `/api/health` - Health check endpoint
- `/api/plugin-routes/[...path]` - Plugin route dispatcher
- `/api/themes/*` - Theme asset serving

## Authentication

Quilltap operates in **single-user mode**. All API endpoints automatically use the single local user account - no login is required.

### Session Endpoint

#### `GET /api/v1/session`

Returns the current user session.

**Response**: `200 OK`

```json
{
  "user": {
    "id": "ffffffff-ffff-ffff-ffff-ffffffffffff",
    "email": "user@localhost.localdomain",
    "name": "Local User"
  },
  "expires": "2025-02-19T10:00:00.000Z"
}
```

### Including Credentials

For consistency, include credentials in requests:

```javascript
fetch('/api/v1/characters', {
  credentials: 'include',
  headers: {
    'Content-Type': 'application/json',
  },
});
```

## Error Handling

### Error Response Format

Most errors are a single key: `error` holds the sentence a person reads (`lib/api/responses.ts`, `errorResponse`).

```json
{
  "error": "Character not found"
}
```

`details` is added only when a route passes it (machine data, not a sentence). A body that fails its schema answers `400` with `error` as the category label `"Validation error"`, `message` as the readable summary of the issues (`name: Name is required; maxContext: …`) and `details` as the Zod issues:

```json
{
  "error": "Validation error",
  "message": "name: Name is required",
  "details": [{ "path": ["name"], "message": "Name is required" }]
}
```

An `?action=` the route does not declare for that verb answers `400` on every route, before the handler runs and whatever start-up state the server is in, with `error` (`Unknown action: <name>`) and `availableActions` (the verb's declared names, `[]` when it takes none). A verb that takes only actions answers a request without one with `400` `Action parameter required` and the same list. Some routes add their own keys (a `code`, an `unlockUrl`); read `error` first.

### Common HTTP Status Codes

- `200` - Success
- `201` - Created
- `400` - Bad Request
- `401` - Unauthorized
- `403` - Forbidden
- `404` - Not Found
- `429` - Too Many Requests (only the failed-passphrase throttle on `POST /api/v1/system/unlock`; there is no general rate limiter)
- `500` - Internal Server Error
- `503` - Service Unavailable

### Validation and shared readers

- **A body that fails its schema is a `400`**, answered by the middleware (`createContextHandler` maps a thrown `ZodError` to `validationError`, with `details` the Zod issues). A route parses with `.parse()` and lets the error through: it never catches a `ZodError` into a `500`, and a present-but-invalid body is never read as "field absent" (#166, #168).
- **Pagination** is read by `readPagination(req, { defaultLimit, maxLimit })` (`lib/api/query-params.ts`): `limit` clamped to `[1, maxLimit]`, a missing, non-numeric or non-positive value meaning the default, `offset` a non-negative integer (#167).
- **A download's filename** is set by `buildContentDisposition(name, 'attachment' | 'inline')` (`lib/api/content-disposition.ts`): ASCII `filename="…"` with `"` and `\` escaped, plus `filename*=UTF-8''…` for a non-ASCII name. A grep-test forbids a hand-spelled header (#165).

## Providers

Quilltap uses a plugin-based provider system. Available providers depend on which plugins are enabled via `SITE_PLUGINS_ENABLED`:

| Provider ID | Plugin | Capabilities |
|-------------|--------|--------------|
| `OPENAI` | qtap-plugin-openai | Chat, embeddings, image generation, tool calling |
| `ANTHROPIC` | qtap-plugin-anthropic | Chat, image understanding, tool calling, prompt caching |
| `GOOGLE` | qtap-plugin-google | Chat, image generation (Imagen 4), multimodal inputs |
| `GROK` | qtap-plugin-grok | Chat, image generation, web search, multimodal |
| `OLLAMA` | qtap-plugin-ollama | Chat, embeddings (local models) |
| `OPENROUTER` | qtap-plugin-openrouter | Chat, embeddings, image generation (200+ models) |
| `OPENAI_COMPATIBLE` | qtap-plugin-openai-compatible | Chat (any OpenAI-format API) |

## Endpoints

### Providers (Endpoint)

#### `GET /api/v1/providers`

List all available providers, including both LLM providers and search providers. The response combines both provider types into a single list, distinguished by the `type` field.

**Response**: `200 OK`

```json
{
  "providers": [
    {
      "id": "OPENAI",
      "name": "OPENAI",
      "displayName": "OpenAI",
      "description": "OpenAI LLM and image generation provider",
      "abbreviation": "OAI",
      "type": "llm",
      "capabilities": {
        "chat": true,
        "embeddings": true,
        "imageGeneration": true,
        "toolCalling": true
      },
      "configRequirements": {
        "requiresApiKey": true,
        "requiresBaseUrl": false
      },
      "optionsSchema": null,
      "thinkingTurnRule": null
    },
    {
      "id": "SERPER",
      "name": "SERPER",
      "displayName": "Serper Web Search",
      "description": "Google search results via the Serper.dev API",
      "abbreviation": "SRP",
      "type": "search",
      "configRequirements": {
        "requiresApiKey": true,
        "requiresBaseUrl": false,
        "apiKeyLabel": "Serper API Key"
      }
    }
  ],
  "count": 2
}
```

Each entry also carries `icon`: the plugin's icon data (`viewBox` with `paths` / `circles` / `text`, or a raw `svg` string), or `null`. The provider badge (`components/providers/ProviderIcon.tsx`) draws it, or the `abbreviation` on a neutral tile when it is `null`. A plugin's `colors` are not served (removed in 4.17).

LLM entries also carry `optionsSchema` — the plugin's
`getProviderOptionsSchema()` output, or `null` when it declares none — and
`thinkingTurnRule`, which names the `parameters` key that switches reasoning on
or off (`{ optionKey, enabledValues, disabledValues }`) or `null` when the
provider has no such option. The rule is declarative rather than a server-side
predicate precisely so it can cross the wire: the connection-profile editor runs
in the browser and needs the same answer the server gets, to warn when
`multiCharacterPrefill` is ticked on a thinking model (bug 85). Search-provider
entries carry neither.

**Provider Types:**

| Type | Description |
|------|-------------|
| `llm` | LLM providers for chat, embeddings, and image generation. Include `capabilities` describing supported features. |
| `search` | Search providers that power the `search_web` tool. Include `configRequirements` with `requiresApiKey`, `requiresBaseUrl`, and `apiKeyLabel`. |

An `llm` provider's `configRequirements` may also carry **`acceptsApiKey`**,
which answers a different question from `requiresApiKey`: *may* this provider
hold a key, rather than *must* it. **When the field is absent, the answer is the
same as `requiresApiKey`**, so a consumer must read the pair rather than the
flag it happens to find (`providerAcceptsApiKey` in `lib/llm/api-key-support.ts`
does exactly that). Only `OPENAI_COMPATIBLE` sets them apart today — `false` and
`true` — because it serves both an unauthenticated local runtime and a hosted
endpoint behind a bearer token.

---

### Health

#### `GET /api/health`

Check application health status.

**Authentication**: Not required

**Response**: `200 OK` when every service is healthy; `503` when any is `degraded` or `unhealthy`
(and while startup is still running). Locked mode answers `423`; an instance-lock conflict or
version-guard block answers `409`.

```json
{
  "status": "healthy",
  "timestamp": "2025-01-19T12:00:00.000Z",
  "uptime": 86400,
  "environment": "production",
  "services": {
    "json": { "status": "healthy", "message": "JSON store is operational" },
    "fileStorage": { "status": "healthy", "message": "Local file storage operational", "mode": "local" },
    "structure": { "status": "healthy", "message": "All structural tables verified" }
  }
}
```

`services.structure` reports the boot-time structural table check
(`lib/startup/verify-structural-tables.ts`). When a mount-index, LLM-logs or `help_doc_chunks`
table is damaged or its database unavailable, it is `degraded` and carries a `problems` array
(for example `"table doc_mount_file_links is missing column relativePath"`); reads through that
table answer empty until it is repaired.

---

### User Profile

#### `GET /api/v1/user/profile`

Get current user's profile information.

**Response**: `200 OK`

```json
{
  "id": "user-uuid",
  "username": "localUser",
  "email": "user@localhost.localdomain",
  "name": "Local User",
  "image": "/api/v1/files/avatar-uuid",
  "createdAt": "2025-01-15T12:00:00.000Z",
  "updatedAt": "2025-01-19T10:00:00.000Z"
}
```

#### `PUT /api/v1/user/profile`

Update current user's profile.

**Request Body**:

```json
{
  "email": "newemail@example.com",
  "name": "New Name"
}
```

Both fields are optional. `null` clears a field; an empty string is a 400.

**Response**: `200 OK`

Returns updated profile (same format as GET).

#### `GET /api/v1/user/profile?action=theme-preference`

Read the user's theme preference. Chat settings are created with defaults on first read if absent.

**Response**: `200 OK` — `{ activeThemeId, colorMode, customOverrides? }`. (`showNavThemeSelector` was retired in 4.14: the theme picker is always in the rail's Studio menu. A stored preference or an old client that still carries the key parses; the key is dropped.)

#### `PUT /api/v1/user/profile?action=theme-preference`

Update the theme preference, merging the fields you send over the stored ones. `colorMode` must be
one of `light`, `dark`, `system`; `activeThemeId` must be a theme the registry knows (or `null` for
the default). Either violation is a `400`.

#### `PATCH /api/v1/user/profile?action=set-avatar`

Set or clear the user's profile avatar. `set-avatar` is the only action this verb accepts; any other value
is a `400`.

**Request Body**:

```json
{
  "imageId": "file-uuid-from-file-manager"
}
```

To clear avatar, set `imageId` to `null`.

**Response**: `200 OK`

Returns updated profile with avatar URL.

---

### Chat Settings

User-specific chat and UI settings.

#### `GET /api/v1/settings/chat`

Get chat settings for the current user. A user with no saved settings gets the defaults (`defaultChatSettings`, with no `id` or timestamps); the read writes nothing, and the first `PUT` creates the row.

**Response**: `200 OK`

```json
{
  "avatarDisplayMode": "ALWAYS",
  "avatarDisplayStyle": "CIRCULAR",
  "tagStyles": {},
  "cheapLLMSettings": {
    "strategy": "PROVIDER_CHEAPEST",
    "fallbackToLocal": true
  },
  "imageDescriptionProfileId": null,
  "themePreference": {
    "activeThemeId": null,
    "colorMode": "system"
  },
  "defaultRoleplayTemplateId": null,
  "tokenDisplaySettings": {},
  "memoryCascadePreferences": {},
  "llmLoggingSettings": {},
  "autoDetectRng": true,
  "conciergeSettings": {
    "enabled": true,
    "uncensoredTextProfileId": null,
    "uncensoredImageProfileId": null,
    "uncensoredVisionProfileId": null,
    "imagePromptProfileId": null,
    "autoSwitchAfterRefusals": 2,
    "newChatsStartAs": "moderated",
    "display": { "mode": "SHOW", "showWarningBadges": true },
    "preScreen": {
      "enabled": false,
      "threshold": 0.7,
      "scanTextChat": true,
      "scanImagePrompts": true,
      "scanImageGeneration": false,
      "customClassificationPrompt": null,
      "summaryClassification": false
    }
  }
}
```

#### `PUT /api/v1/settings/chat`

Update chat settings.

**Request Body** (all fields optional):

```json
{
  "avatarDisplayMode": "ALWAYS" | "GROUP_ONLY" | "NEVER",
  "avatarDisplayStyle": "CIRCULAR" | "RECTANGULAR",
  "tagStyles": {},
  "cheapLLMSettings": {
    "strategy": "USER_DEFINED" | "PROVIDER_CHEAPEST" | "LOCAL_FIRST",
    "fallbackToLocal": true,
    "outfitSelectionProfileId": "profile-uuid" | null
  },
  "imageDescriptionProfileId": "profile-uuid" | null,
  "wardrobeImageSettings": { "imageProfileId": "image-profile-uuid" | null },
  "dynamicBackgrounds": { "enabled": false, "allowUncensored": false, "refreshMinutes": 3 },
  "themePreference": {
    "activeThemeId": "theme-id" | null,
    "colorMode": "light" | "dark" | "system"
  },
  "defaultRoleplayTemplateId": "template-uuid" | null,
  "memoryCascadePreferences": {
    "onMessageDelete": "DELETE_MEMORIES" | "KEEP_MEMORIES" | "ASK_EVERY_TIME",
    "onSwipeRegenerate": "DELETE_MEMORIES" | "KEEP_MEMORIES" | "REGENERATE_MEMORIES"
  },
  "llmLoggingSettings": {},
  "autoDetectRng": true,
  "conciergeSettings": { "enabled": true, "display": { "mode": "BLUR", "showWarningBadges": true }, "...": "the whole object, as in GET" }
}
```

Further accepted fields (each optional, same shapes as in the `GET` response): `tokenDisplaySettings`, `customTools`, `customToolTriggers` (boolean, default `false`: run a custom tool when anyone in a chat says one of its `triggers` phrases; ignored while `customTools` is off), `customToolIntervention` (boolean, default `true`: hold a custom tool marked intervenable for the operator before it is announced; `false` lets every run go ahead as rolled; ignored while `customTools` is off), `agentModeSettings`, `storyBackgroundsSettings`, `contextCompressionSettings`, `autoLockSettings`, `compositionModeDefault`, `composerSpellcheck`, `composerEmoji`, `composerUnicode`, `composerSlashCommands` (boolean, default `true`: the Salon composer's `/` command menu), `composerDocReferences` (boolean, default `true`: the `#` document menu in the Salon composer and the Document Mode editor), `impersonationVoiceMode` (`'off'` / `'ask'` / `'always'`), `textReplacementsEnabled`, `autonomousRoomSettings`, `thinkingDisplay`, `autoScrollOnResponseComplete`, `answerConfirmationSettings`, `smartTypographySettings`.

The body is validated by `ChatSettingsPutSchema` (`patchSchemaOf(ChatSettingsSchema)`, strict): every key optional and none defaulted, an unknown top-level key or a malformed value is a `400` with the Zod issues. `id`, `userId`, the timestamps and `defaultTimestampConfig` are not writable here. `timezone` (the instance default time zone) takes an IANA name the runtime accepts, or `null` to clear it; an unknown zone is a `400`. Each nested object is replaced whole and validated against its full sub-schema, so its own field defaults fill what the client left out and unknown nested keys are dropped; `null` is refused for a nested object. A `defaultRoleplayTemplateId` that names no template is a `400`. The retired Concierge settings — `dangerousContentSettings`, the top-level `uncensoredImageDescriptionProfileId`, and `cheapLLMSettings.imagePromptProfileId` — are rejected with `400` so a stale client fails loudly instead of writing a column nothing reads.

#### `GET /api/v1/settings/data-retention`

Read the instance-wide stale-chat retention window (`instance_settings['dataRetention']`, not a `chat_settings` column). Governs the daily maintenance sweep's cache collapse and generated-image collapse. (Conversation-chunk embeddings are no longer cold-tiered as of 4.10.)

**Response:**

```json
{
  "staleChatDays": 30
}
```

#### `PUT /api/v1/settings/data-retention`

Update the retention window. Merges with the current value and validates (integer, 1–3650 days).

**Request Body:**

```json
{
  "staleChatDays": 90
}
```

#### `GET /api/v1/settings/character-log`

Read how long the characters' Log keeps its lines (`instance_settings['characterLog']`). `retentionDays: 0` (the default) keeps every line. Read daily by the cleanup scheduler, which prunes `log_entries` on it whether or not LLM logging is on.

**Response:**

```json
{
  "retentionDays": 0
}
```

#### `PUT /api/v1/settings/character-log`

Update the Log's retention. Merges with the current value and validates (integer, 0–3650 days).

**Request Body:**

```json
{
  "retentionDays": 365
}
```

#### `GET /api/v1/settings/character-generation`

Read the instance-wide character-generation settings (`instance_settings['characterGeneration']`). `maxParallelCalls` caps how many independent model calls an AI Wizard run, a Refine from Memories and Instructions run or a Summon From Lore run has in flight at once.

**Response:**

```json
{
  "maxParallelCalls": 4
}
```

#### `PUT /api/v1/settings/character-generation`

Update the cap. Merges with the current value and validates (integer, 1–16). Takes effect on the next run started.

**Request Body:**

```json
{
  "maxParallelCalls": 8
}
```

#### `GET /api/v1/settings/chat-parallel-calls`

Read the instance-wide chat parallel-calls settings (`instance_settings['chatParallelCalls']`). `maxParallelCalls` caps how many calls a chat makes at once where the calls do not read one another's answers: the read-only tool calls of one model response (`processToolCalls`, on every surface that runs a tool loop), the model calls of one memory extraction, and the memory passes and title after a context-summary fold. It is separate from `characterGeneration.maxParallelCalls` and never makes two characters reply at once.

Both this and the `PUT` answer also carry `backgroundRoute`: the background (cheap) model a chat on the default connection profile would use, and whether it is local (Ollama, llama.cpp), or `null` when it cannot be resolved. Read-only and never stored; the Settings card warns when it is local and the cap is above 1 (#435). The cap itself is never clamped.

**Response:**

```json
{
  "maxParallelCalls": 4,
  "backgroundRoute": {
    "isLocal": false,
    "provider": "DEEPSEEK",
    "modelName": "deepseek-v4-flash",
    "profileName": "Cheap - DEEPSEEK"
  }
}
```

#### `PUT /api/v1/settings/chat-parallel-calls`

Update the cap. Merges with the current value and validates (integer, 1–16); a `backgroundRoute` in the body is ignored. Takes effect on the next tool batch, extraction or fold; 1 makes every call one after another.

**Request Body:**

```json
{
  "maxParallelCalls": 2
}
```

#### `GET /api/v1/settings/web-search`

Read the instance-wide choice of search provider for the `search_web` tool (`instance_settings['webSearch']`). `providerName` is a search plugin's `metadata.providerName` (`"SERPER"`, `"BRAVE"`) or `null` for automatic. A project's and a chat's `webSearchProviderName` win over it, the narrower first; `resolveSearchProvider` tries the chat's, the project's, this one, then every other provider that can run, passing over any without a key and falling through when a search fails (#433).

Both this and the `PUT` answer also carry `providers`: every registered search provider in registration order, with `ready` true when it needs no API key or has an active one. Read-only and never stored; the three pickers offer the ready ones.

**Response:**

```json
{
  "providerName": "SERPER",
  "providers": [
    { "providerName": "BRAVE", "displayName": "Brave Web Search", "requiresApiKey": true, "ready": true },
    { "providerName": "SERPER", "displayName": "Serper Web Search", "requiresApiKey": true, "ready": true }
  ]
}
```

#### `PUT /api/v1/settings/web-search`

Set the choice. Body `{ "providerName": "BRAVE" }`, or `null` for automatic. The name is trimmed, 1–100 characters, and must belong to an installed search provider plugin (`InstalledSearchProviderNameSchema`, `lib/tools/web-search-provider-name.ts`); any other name is a `400` ("Unknown web search provider: …"). `null` is always accepted, so a choice whose plugin was since removed can be cleared. An installed provider without an API key is stored as given and passed over when a search runs. Restores and imports are not checked: a backup may name a plugin this instance lacks, and the resolver passes over it.

#### `GET /api/v1/settings/brahma-console`

Read the instance-wide Brahma Console settings (`instance_settings['brahmaConsole']`, not a `chat_settings`
column — same class as the data-retention knob). Holds the agent-turn budget the streaming orchestrator and
the one-shot `@Brahma` Carina path both read through `resolveBrahmaMaxAgentTurns`. Defaults to 10 and has no upper bound; the
duplicate/stale-query guard still stops a self-repeating loop regardless of this number. Also holds
`inlineConnectionProfileId`, the engine for `@Brahma` in the Salon: `resolveInlineBrahmaConnectionProfile`
tries the chat's project's `brahmaConnectionProfileId`, then this, then the default profile (a stale id
falls through with a warning). `null` means "use the default."

**Response:**

```json
{
  "maxAgentTurns": 10,
  "inlineConnectionProfileId": null
}
```

#### `PUT /api/v1/settings/brahma-console`

Update the Console settings. The body is merged over the current value before validation (integer, at least 1
turn; no upper bound), so a partial body is a partial update rather than a wipe — setting the profile leaves the turn
budget alone and vice versa.

**Request Body:**

```json
{
  "maxAgentTurns": 80,
  "inlineConnectionProfileId": "uuid-or-null"
}
```

#### `GET /api/v1/settings/calliope`

Read Calliope's instance-wide settings (`instance_settings['calliope']`): `connectionProfileId`, the engine a new conversation starts on and a conversation falls back to when its pinned profile is gone (`null` = the default profile; a stale id falls through), and `maxAgentTurns`, her agent-turn budget (default 25, at least 1, no upper bound; the duplicate/stale-query guard still stops a self-repeating loop). Read by `CALLIOPE_PERSONA` (`lib/services/calliope/persona.ts`).

```json
{
  "connectionProfileId": null,
  "maxAgentTurns": 12
}
```

#### `PUT /api/v1/settings/calliope`

Update them. The body is merged over the stored value before validation, so a partial body is a partial update.

#### `GET /api/v1/settings/taboo`

Read the instance-wide Taboo list (`instance_settings['taboo']`, not a `chat_settings` column) — phrases characters must never say. Rendered into the universal, cache-stable portion of every character's system prompt on conversational turns; an empty list renders no prompt section at all.

**Response:**

```json
{
  "phrases": ["that's not nothing", "weight-bearing"]
}
```

#### `PUT /api/v1/settings/taboo`

Replace the phrase list. The body is merged over the current value (so `{}` is a no-op rather than a wipe) and validated: at most 500 phrases, each 1–200 characters after trimming.

The response echoes what was **stored**, not what was submitted — the write normalizes (trim, drop empties, drop case-insensitive duplicates keeping the first occurrence) while preserving the submitted order.

**Request Body:**

```json
{
  "phrases": ["that's not nothing", "weight-bearing"]
}
```

---

### Text Replacement Rules

Global, literal-string, word-boundary text replacements applied by the Lexical composer plugin on typed input. Rules are not user-scoped.

#### `GET /api/v1/settings/text-replacements`

List all replacement rules.

#### `POST /api/v1/settings/text-replacements`

Create a new rule.

#### `POST /api/v1/settings/text-replacements?action=bulk-replace`

Replace the entire rule list in one call.

#### `PATCH /api/v1/settings/text-replacements/[id]`

Update a single rule.

#### `DELETE /api/v1/settings/text-replacements/[id]`

Delete a single rule.

---

### API Keys

#### `GET /api/v1/api-keys`

List all API keys for authenticated user.

**Response**: `200 OK`

```json
{
  "apiKeys": [
    {
      "id": "key-uuid",
      "provider": "OPENAI",
      "label": "My OpenAI Key",
      "keyMasked": "sk-...1234",
      "isActive": true,
      "lastUsed": "2025-01-19T10:00:00.000Z",
      "createdAt": "2025-01-15T12:00:00.000Z"
    }
  ],
  "count": 1
}
```

#### `POST /api/v1/api-keys`

Create a new API key.

**Request Body**:

```json
{
  "provider": "OPENAI",
  "label": "My OpenAI Key",
  "apiKey": "sk-..."
}
```

**Validation** (`ApiKeyCreateSchema`, `lib/api-keys/api-key-input.ts`, strict):
- `provider`: Required, non-blank, trimmed. An unregistered provider is accepted with a logged warning (a plugin may arrive later).
- `label`: Required, non-blank, trimmed
- `apiKey`: Required, non-blank, stored exactly as sent

Every body on `/api/v1/api-keys` and `/api/v1/api-keys/[id]` (create, update, `test`, `export`, `import`, `import-preview`) is a schema in that module; a malformed one is the middleware's `400` with the old messages (`Label is required`, `Passphrase must be at least 8 characters`, `Invalid file format`, `Unsupported file version: N`, …) in `message`. `import-preview` still answers `{ valid: false, error }` for a well-formed file that will not open.

**Response**: `201 Created`

#### `GET /api/v1/api-keys/[id]`

Get a specific API key (masked).

#### `PUT /api/v1/api-keys/[id]`

Update an API key's `label`, `isActive` or `apiKey` (any subset; strict).

#### `DELETE /api/v1/api-keys/[id]`

Delete an API key.

#### `POST /api/v1/api-keys/[id]?action=test`

Test an API key connection with the provider. Supports both LLM providers and search providers -- the endpoint automatically detects the provider type from the key's associated provider and routes the validation accordingly. For LLM providers, it calls the provider's `validateApiKey` method. For search providers, it calls the search provider's `validateApiKey` method (e.g., making a minimal test query to the search API).

**Request Body** (optional):

```json
{
  "baseUrl": "https://custom-endpoint.example.com"
}
```

**Response (valid)**: `200 OK`

```json
{
  "valid": true,
  "provider": "OPENAI",
  "message": "API key is valid"
}
```

**Response (invalid)**: `400 Bad Request`

```json
{
  "valid": false,
  "provider": "SERPER",
  "error": "API key validation failed"
}
```

#### `POST /api/v1/api-keys?action=auto-associate`

Auto-associate API keys with connection profiles based on provider.

#### `POST /api/v1/api-keys?action=export`

Export all API keys (encrypted bundle for backup/transfer).

#### `POST /api/v1/api-keys?action=import`

Import API keys from an encrypted bundle.

#### `POST /api/v1/api-keys?action=import-preview`

Preview what keys would be imported without applying changes.

---

### Connection Profiles

#### `GET /api/v1/connection-profiles`

List all LLM connection profiles.

**Query Parameters**:
- `imageCapable=true` - Filter to image-capable providers only

**Response**: `200 OK`

```json
{
  "profiles": [
    {
      "id": "profile-uuid",
      "name": "GPT-4 Profile",
      "provider": "OPENAI",
      "apiKeyId": "key-uuid",
      "modelName": "gpt-4o",
      "parameters": {
        "temperature": 0.7,
        "max_tokens": 4096
      },
      "isDefault": true,
      "isCheap": false,
      "allowWebSearch": false,
      "useNativeWebSearch": false,
      "apiKey": {
        "id": "key-uuid",
        "label": "My OpenAI Key",
        "provider": "OPENAI",
        "isActive": true
      },
      "tags": [],
      "createdAt": "2025-01-15T12:00:00.000Z"
    }
  ],
  "count": 1
}
```

#### `POST /api/v1/connection-profiles`

Create a connection profile.

**Request Body**:

```json
{
  "name": "Claude Profile",
  "provider": "ANTHROPIC",
  "apiKeyId": "key-uuid",
  "modelName": "claude-sonnet-4-20250514",
  "parameters": {
    "temperature": 0.7,
    "max_tokens": 4096
  },
  "isDefault": false,
  "isCheap": false,
  "allowWebSearch": false,
  "useNativeWebSearch": false,
  "multiCharacterPrefill": false,
  "fallbackProfileId": null,
  "allowTierFallback": false
}
```

**`multiCharacterPrefill`** — how a multi-character chat anchors a reply to the
character whose turn it is. `true` appends an assistant message containing
`[Character Name]` so the model structurally continues only that line; `false`
appends a prose instruction to the system prompt instead, leaving the request
ending on a user message. **Omit it and the profile is created with `false`,
for every provider and model** (since 4.16; before that the default was `true`
except for Anthropic, Claude and thinking turns). A stored `null` — a row older
than `add-profile-multi-character-prefill-field-v1`, or a profile imported from
a pre-4.9 bundle — resolves to `false` at use time. A stored boolean always
outranks it.

**`fallbackProfileId`** — the understudy: another connection profile to try when
a call through this one fails outright (auth, rate limit, network, missing
model, 5xx, empty response, moderation refusal). `null` means none named.

Validated on write against exactly two structural rules — the target must exist
and belong to the caller, and it must not be `transport: 'courier'` (a request
carried by hand cannot stand in automatically) — plus, on `PUT`, it may not be
the profile's own id. A **cycle is legal config**: chains never recurse, so when
A falls back to B, B's own `fallbackProfileId` is not followed and an A→B, B→A
pair simply stops after two attempts. Deleting a profile nulls this column on
every profile that named it.

**`allowTierFallback`** — whether, once the profile and its named understudy have
both failed, the server may make ONE further attempt with an automatically
chosen profile of the same or better `modelClass` quality, preferring a
different provider than the one that just failed. Defaults to `false`. In a
dangerous-routed context an auto-picked candidate must also be
`isDangerousCompatible`.

Together these cap any single call at three attempts. Failure is surfaced on the
chat SSE stream as `stage: 'failing-over'` per attempt, and the final error
names each profile that was asked and how it declined.

"Will run a thinking turn" is answered per profile, not per provider, by
`evaluateThinkingTurn` (`lib/llm/thinking-turn.ts`): the provider plugin's
`thinkingTurnRule` says which key in `parameters` switches reasoning on or off,
and when the profile has made no choice the selected model's `thinksByDefault`
flag decides. A thinking turn and a prefilled assistant turn go badly together —
DeepSeek rejects the request outright with *"The `reasoning_content` in the
thinking mode must be passed back to the API"* (bug 85), and Ollama opens the
reasoning block from the chat template at the start of the assistant turn, so a
prefill suppresses reasoning entirely (bug 68). A thinking-*off* profile on
either provider keeps the prefill, which is the stronger anchor.

`PUT` accepts the same field and rejects a non-boolean with `400`.

**Validation.** The body is `ConnectionProfileCreateSchema` (`lib/llm/connection-profile-input.ts`), derived from `ConnectionProfileSchema` and **strict**: an unknown key, a wrong type (a `null` or string `parameters`, a string boolean), an unknown `pseudoToolMode` or `modelClass`, or a non-positive `maxContext` is a `400` from the middleware, with `message` naming the field. `name`, `provider` and `modelName` are trimmed and required. `''` clears `apiKeyId`, `baseUrl`, `fallbackProfileId` and `modelClass`; `maxContext` of `0` or `''` means none; numeric strings are accepted for the number fields. A sent `sortIndex` is validated and ignored (the server appends the profile). A `transport: 'courier'` profile has `apiKeyId`, `baseUrl`, tools, web search, image upload and `isDangerousCompatible` forced off and `pseudoToolMode` forced to `auto`. An `apiKeyId` that names no key is a `404`; a key for another provider, or a bad `fallbackProfileId`, is a `400` (`checkConnectionProfileReferences`, shared with `PUT`).

#### `GET /api/v1/connection-profiles/[id]`

Get a specific profile. Rejects an unrecognised `?action=` with `400` rather
than serving the profile body — a lenient GET is what let a caller ask for an
unimplemented action and receive a `200` of the wrong shape (bug 74).

Tags on this response use the `{ tagId, tag }` envelope `enrichWithTags`
produces, **not** flat tags. For flat tags, ask for the action below.

#### `GET /api/v1/connection-profiles/[id]?action=get-tags`

The profile's tags as `{ tags: [{ id, name, visualStyle }] }` — the flat shape
`components/tags/tag-editor.tsx` consumes, in the profile's own tag order.
Resolved through `resolveEditorTags` (`@/lib/api/middleware`), which every
entity's `get-tags` action shares so the shape cannot drift between them.

#### `PUT /api/v1/connection-profiles/[id]`

Update a profile. The body is `ConnectionProfileUpdateSchema` — `patchSchemaOf` the same input object, strict: any subset of the `POST` fields plus `sortIndex` (a non-negative integer). An absent key is left alone and `null` clears a nullable column; `null` for `maxImagesPerRequest` or `toolResultVerbatimTurns` means "not sent", since both always hold a number. The same reference rules as `POST` apply, plus "not its own fallback". Courier forcing applies whenever the transport after the write is `courier`.

#### `DELETE /api/v1/connection-profiles/[id]`

Delete a profile.

#### `POST /api/v1/connection-profiles/[id]?action=auto-configure`

Look up the profile's provider and model and fill in recommended settings. No request body. The profile is updated in place with `maxContext`, `maxTokens`, `modelClass`, `isDangerousCompatible`, and `temperature` / `max_tokens` / `top_p` merged into `parameters`.

**Response:**
```json
{
  "profile": {},
  "autoConfigureResult": {
    "maxContext": 200000,
    "maxTokens": 8192,
    "temperature": 0.7,
    "topP": 1,
    "isDangerousCompatible": false,
    "modelClass": "Standard",
    "searchSources": ["https://…"]
  }
}
```

#### `POST /api/v1/connection-profiles?action=test-connection`

Test a profile connection.

**Request Body**:

```json
{
  "provider": "OPENAI",
  "apiKeyId": "key-uuid",
  "baseUrl": "https://api.openai.com/v1"
}
```

#### `POST /api/v1/connection-profiles?action=test-message`

Send a test message using a profile.

**Request Body**:

```json
{
  "provider": "OPENAI",
  "apiKeyId": "key-uuid",
  "baseUrl": "https://api.openai.com/v1",
  "modelName": "gpt-4o",
  "parameters": {
    "temperature": 0.7,
    "max_tokens": 50
  }
}
```

#### `POST /api/v1/connection-profiles?action=reorder`

Bulk-update profile sort indices for custom ordering.

**Request Body**:

```json
{
  "order": [
    { "id": "profile-uuid-1", "sortIndex": 0 },
    { "id": "profile-uuid-2", "sortIndex": 1 },
    { "id": "profile-uuid-3", "sortIndex": 2 }
  ]
}
```

#### `POST /api/v1/connection-profiles?action=reset-sort`

Reset all profile sort indices to the default algorithm: default profile first, then non-cheap profiles alphabetically, then cheap profiles alphabetically.

**Request Body**: `{}`

---

### Embedding Profiles

#### `GET /api/v1/embedding-profiles`

List embedding profiles.

#### `POST /api/v1/embedding-profiles`

Create an embedding profile.

**Providers**: any provider an installed plugin offers embeddings for (`getEmbeddingProviders()`): the bundled `OPENAI`, `OLLAMA`, `LLAMA_CPP`, `OPENROUTER`, `NANOGPT` and `BUILTIN`, and any third-party plugin. The schema takes any non-empty name; create, `PUT` (when the body names a provider) and `?action=test` answer `400` `Provider <name> is not available` for one no installed plugin offers.

**Validation.** The body is `EmbeddingProfileCreateSchema` (`lib/embedding/embedding-profile-input.ts`), strict: `name`, `provider`, `modelName` (trimmed, required), `apiKeyId` and `baseUrl` (`''` or `null` clears), `dimensions` (positive or `null`), `truncateToDimensions` (positive integer or `null`), `normalizeL2` (default `true`), `isDefault`. `PUT` takes any subset (`patchSchemaOf`): an absent key is left alone, `null` clears.

#### `GET /api/v1/embedding-profiles/[id]`

Get a specific embedding profile.

#### `PUT /api/v1/embedding-profiles/[id]`

Update an embedding profile. When the update changes what the default profile produces — the profile *becomes* the default, or a default profile's provider/model/dimensions change — all embeddings are invalidated and a full `EMBEDDING_REINDEX_ALL` is enqueued automatically (BUILTIN goes through refit). Changing only `truncateToDimensions` enqueues the local Matryoshka re-apply when narrowing, the full reindex when widening. The response's `reembeddingTriggered` flag reports whether any re-embed was queued.

#### `DELETE /api/v1/embedding-profiles/[id]`

Delete an embedding profile.

#### `POST /api/v1/embedding-profiles/[id]?action=refit`

Manually enqueue a vocabulary refit for a BUILTIN profile; a full reindex follows it. Other providers get 400 (use `reindex`). No request body.

**Response:** `{ "message": "Vocabulary refit job enqueued", "jobId": "uuid" }`

#### `POST /api/v1/embedding-profiles/[id]?action=reindex`

Enqueue a re-embed of stored content with this profile.

**Request Body** (optional):
```json
{ "scope": "all" }
```

`scope` is `all` (default; invalidates every embedding status row first) or `mismatched-dim` (re-embeds only rows whose stored vector dimension differs from `truncateToDimensions`, or `dimensions` when that is unset; 400 if neither is set).

**Response:** `{ "message": "…", "jobId": "uuid", "scope": "all", "invalidatedCount": 0 }`

#### `POST /api/v1/embedding-profiles/[id]?action=reapply`

Slice and renormalize stored vectors to match the profile's `truncateToDimensions` (Matryoshka). No provider call is made, and each affected database is backed up before any rewrite. 400 if `truncateToDimensions` is not set. No request body.

**Response:** `{ "message": "…", "jobId": "uuid", "targetDimensions": 512 }`

#### `POST /api/v1/embedding-profiles?action=test`

Embed one short text with the settings of a profile that has not been saved (the setup wizard's **Test All**). Nothing is stored. Body (`EmbeddingProfileTestSchema`): `provider`, `modelName`, optional `apiKeyId`, `baseUrl`, `dimensions`. A `BUILTIN` profile reports success without a call; an unknown `apiKeyId` is a `404`. A provider failure is still a `200`.

**Response:** `{ "success": true, "dimensions": 1536 }` or `{ "success": false, "error": "…" }`

#### `GET /api/v1/embedding-profiles?action=list-providers`

List the providers that support embeddings.

**Response**: `{ "providers": ["OPENAI", "OLLAMA", "LLAMA_CPP", "OPENROUTER", "NANOGPT", "BUILTIN"] }`

#### `GET /api/v1/embedding-profiles?action=list-models`

Get the statically catalogued embedding models. With `&provider=OPENAI`, returns `{ provider, models }`
for that provider alone; without it, returns every provider's models grouped by provider name. Either way
the result is cached into `provider_models` so the profile editor can render offline.

#### `GET /api/v1/embedding-profiles?action=fetch-models&provider=OLLAMA&baseUrl=…&apiKeyId=…`

Ask the provider itself what it has installed, rather than reading the static catalogue. `provider` is
required and must be one of the embedding providers; `baseUrl` is optional and forwarded to the provider
instance. `apiKeyId` is optional: the id of a stored key to send, for a local server that asks for one (a
`llama-server` started with `--api-key`); an id that matches no key is a 404, and a provider that requires
a key answers 400 when none is named. A blank `baseUrl` means the provider's own default address. Local providers (and any provider whose plugin implements no `getAvailableModels`) answer with
an empty list rather than an error. Where a fetched model id also appears in the static catalogue, its
name, dimensions, and description are merged in; every returned model carries `installed: true`.

---

### Image Profiles

#### `GET /api/v1/image-profiles`

List image generation profiles.

#### `POST /api/v1/image-profiles`

Create an image profile. The body is `ImageProfileCreateSchema` (`lib/image-gen/image-profile-input.ts`), strict: `name`, `provider`, `modelName` (trimmed, required), `apiKeyId` / `baseUrl` (`''` clears), `parameters` (an object; a malformed reserved `loras` list is a `400` with the issue under `parameters.loras`), `isDefault`, `isDangerousCompatible`. An unavailable provider is a `400`; an `apiKeyId` that names no key is a `404`.

**Request Body**:

```json
{
  "name": "DALL-E Profile",
  "provider": "OPENAI",
  "apiKeyId": "key-uuid",
  "modelName": "gpt-image-1",
  "parameters": {
    "size": "1024x1024",
    "quality": "hd"
  },
  "isDefault": false
}
```

`parameters` is an open bag. Host-owned keys (`size`, `aspectRatio`, `quality`,
`style`, `n`, `seed`, `guidanceScale`, `steps`, `negativePrompt`) map onto named
`ImageGenParams` fields; everything else is forwarded to the plugin verbatim as
`ImageGenParams.profileParameters`, and the plugin decides what reaches the wire.

One key is reserved: **`loras`**, a list of LoRA adapters in the canonical
provider-neutral shape. It is validated on POST and PUT (`ImageLoraSpecSchema`,
`lib/schemas/profile.types.ts`) — a malformed list is a `400` with nothing
written. `source` must be non-empty; `scale` must be a finite number in `0..10`
(per-model bounds are the editor's and the plugin's business, not storage's).

```json
{
  "parameters": {
    "size": "1024x1024",
    "loras": [
      { "source": "owner/style-name", "scale": 0.8, "triggerPhrase": "ohwx", "label": "House style" },
      { "source": "https://example.com/weights.safetensors", "scale": 1.2 }
    ]
  }
}
```

A list longer than the selected model's cap is stored as given and flagged in the
editor rather than truncated — the cap is applied at request time by
`lib/image-gen/params-builder.ts`, which names every adapter it drops.

#### `GET /api/v1/image-profiles?action=list-providers`

List available image generation providers from the plugin registry.

**Response**:

```json
{
  "providers": [
    {
      "value": "OPENAI",
      "label": "OpenAI (DALL-E / GPT Image)",
      "defaultModels": ["gpt-image-1", "dall-e-3", "dall-e-2"],
      "apiKeyProvider": "OPENAI"
    },
    {
      "value": "ETERNAL_AI",
      "label": "Eternal AI",
      "defaultModels": ["black-forest-labs/FLUX.1-dev", "black-forest-labs/FLUX.1-schnell"],
      "apiKeyProvider": "ETERNAL_AI"
    }
  ],
  "count": 2
}
```

#### `GET /api/v1/image-profiles?action=list-models`

Get available image generation models for a provider.

**Query Parameters**:
- `provider` (required) - Provider name (e.g., "OPENAI", "Z_AI")
- `apiKeyId` - API key ID to fetch models dynamically (optional)

With an `apiKeyId`, the provider's own API is queried and filtered to models
that genuinely produce images. `source` reports where the list came from:
`"provider"` for a live fetch, `"builtin"` for the plugin's curated list (no
key given, or the live fetch failed — in which case `fetchError` carries the
reason). Only live-fetched lists are cached in `provider_models`.

**Response**:

```json
{
  "provider": "NANOGPT",
  "models": ["flux-lora", "hidream", "z-image-turbo-lora"],
  "supportedModels": ["hidream", "flux-2-flash", "flux-lora"],
  "source": "provider",
  "loraSupport": {
    "flux-lora": {
      "maxLoras": 1,
      "scale": { "min": 0.1, "max": 4, "default": 1, "step": 0.1 },
      "sourceKinds": ["url", "hf-repo"]
    },
    "z-image-turbo-lora": {
      "maxLoras": 3,
      "scale": { "min": 0, "max": 4, "default": 1, "step": 0.1 },
      "sourceKinds": ["url", "hf-repo"]
    }
  }
}
```

`loraSupport` is keyed by model id and carries only the models that resolve
support (exact id -> longest-prefix family -> provider constraint). A model
absent from the map takes no adapters, which is the editor's signal to offer no
LoRA rows. Resolution happens server-side so the browser never re-implements it.

#### `GET /api/v1/image-profiles?action=options-schema`

The fields the image-profile editor should render for a provider, and optionally
for a specific model. Answered by the provider plugin's
`getImageProviderOptionsSchema` hook — the image sibling of
`getProviderOptionsSchema`, sharing the same `ProviderOptionsSchema` type and the
same `ProviderOptionsPanel` renderer.

Unlike the LLM hook, `model` is authoritative here: a gateway routing to hundreds
of image models legitimately answers with different legal sizes and a different
`n` ceiling per model, so the editor refetches whenever the selected model
changes. A provider without the hook answers `optionsSchema: null` and the editor
falls back to its legacy hand-written panel; a hook that throws is caught and
logged, never surfaced as a broken form.

**Query Parameters**:
- `provider` (required) - Provider name
- `model` (optional) - Selected model id

**Response**:

```json
{
  "provider": "NANOGPT",
  "model": "flux-lora",
  "optionsSchema": {
    "groups": [
      {
        "title": "NanoGPT Image Options",
        "fields": [
          { "key": "size", "label": "Default Size", "type": "enum", "enumValues": [] },
          { "key": "guidance_scale", "label": "Guidance Scale", "type": "number", "appliesToModels": ["flux-lora"] }
        ]
      }
    ]
  },
  "loraSupport": {
    "maxLoras": 1,
    "scale": { "min": 0.1, "max": 4, "default": 1, "step": 0.1 },
    "sourceKinds": ["url", "hf-repo"]
  }
}
```

`ProviderOptionField.appliesToModels` gates a field to the listed models — an
exact id, a `*` glob, or a family prefix. The renderer honours it on both the
image and the LLM side; a field without it renders unconditionally, as does any
field when the host does not know the selected model.

#### `POST /api/v1/image-profiles?action=validate-key`

Validate an API key for image generation.

**Request Body**:

```json
{
  "provider": "OPENAI",
  "apiKeyId": "key-uuid"
}
```

**Response**:

```json
{
  "valid": true,
  "message": "API key is valid",
  "modelCount": 3
}
```

#### `POST /api/v1/image-profiles?action=lora-metadata`

Ask HuggingFace what it declares about a LoRA source, so the image-profile
editor can show the user the adapter's papers before they trust it to a paid
generation. Backed by `lib/image-gen/huggingface-lookup`.

**This action renders no compatibility verdict, by design.** Deciding whether an
adapter suits a provider model would mean matching NanoGPT's model ids against
HuggingFace's `base_model` strings — two independent naming conventions, neither
of which owes us stability — and a false "this will not work" on an adapter that
works is worse than silence. The response carries facts only; the reader draws
the conclusion.

POST rather than GET for one reason: the optional `hfToken` is a credential, and
a credential does not belong in a query string.

**Body**:
- `source` (required) — a bare `owner/name`, or any `huggingface.co` URL
  (including the `/resolve/main/weights.safetensors` form, from which the
  repository id is recovered). A weights URL on any other host has no repository
  behind it and answers `not-a-repo-id` without touching the network.
- `hfToken` (optional) — the profile's `hf_api_token`, widening the lookup to
  private and gated repositories. Never logged, never echoed back.

**Response** — always `200`; a lookup that fails is a result to display, not a
broken request:

```json
{
  "ok": true,
  "facts": {
    "repoId": "XLabs-AI/flux-RealismLora",
    "url": "https://huggingface.co/XLabs-AI/flux-RealismLora",
    "baseModels": ["black-forest-labs/FLUX.1-dev"],
    "isAdapter": true,
    "isLora": true,
    "pipelineTag": "text-to-image",
    "gated": false,
    "weightFiles": ["lora.safetensors"],
    "triggerPhrase": null,
    "downloads": 15707,
    "likes": 1232,
    "lastModified": "2024-08-22T10:19:23.000Z"
  }
}
```

```json
{
  "ok": false,
  "reason": "missing-or-private",
  "repoId": "nobody/nothing-at-all",
  "url": "https://huggingface.co/nobody/nothing-at-all",
  "detail": "HTTP 401"
}
```

`baseModels` merges `cardData.base_model` with any `base_model:adapter:…` tags,
card first, deduplicated. `triggerPhrase` is `cardData.instance_prompt` — the
adapter's magic word, and the reason the lookup earns a button at all.

`reason` values: `not-a-repo-id`, `missing-or-private`, `not-found`,
`rate-limited`, `timeout`, `network`, `http`.

**`missing-or-private` is never reported as `not-found`.** Unauthenticated,
HuggingFace answers "no such repository" and "private, and not yours"
identically — both `401`, both `Invalid username or password.` — and does so
deliberately. A `404` (and therefore `not-found`) only appears once a token has
established who is asking.

#### `GET /api/v1/image-profiles/[id]`

Get a specific image profile.

#### `PUT /api/v1/image-profiles/[id]`

Update an image profile. Any subset of the `POST` fields (`ImageProfileUpdateSchema`, `patchSchemaOf` the create shape, strict): an absent key is left alone, `null` or `''` clears `apiKeyId` / `baseUrl`, and `parameters.loras` is validated as on create.

#### `DELETE /api/v1/image-profiles/[id]`

Delete an image profile.

---

### Models

Retrieve available LLM models from providers.

#### `GET /api/v1/models`

List cached models from the database.

**Query Parameters**:
- `provider` - Filter by provider (e.g., `openai`, `anthropic`)

(`hasVision` / `hasStreaming` were documented and echoed back but never applied — a cached model row records neither capability. They are no longer read.)

**Response**: `200 OK`

```json
{
  "models": [
    {
      "id": "model-uuid",
      "provider": "OPENAI",
      "modelId": "gpt-4o",
      "displayName": "GPT-4o",
      "contextWindow": 128000,
      "maxOutputTokens": 4096,
      "deprecated": false,
      "experimental": false
    }
  ],
  "count": 25,
  "filters": {
    "provider": "openai"
  },
  "cached": true
}
```

#### `POST /api/v1/models`

Fetch models directly from a provider (live query, not cached). The body is strict (an unknown field is a
400). `provider` is matched without regard to case. `apiKeyId` names one of the user's stored keys (404
"API key not found" otherwise). A provider that requires a base URL or an API key answers 400 when it is
missing. The same target rule (`resolveProviderTarget`, `lib/plugins/provider-target.ts`) serves the
model-management actions below.

**Request Body**:

```json
{
  "provider": "OPENAI",
  "apiKeyId": "key-uuid",
  "baseUrl": "https://api.openai.com/v1"
}
```

**Response**: `200 OK`

```json
{
  "provider": "OPENAI",
  "models": ["gpt-4o", "gpt-4-turbo", "gpt-3.5-turbo"],
  "modelsWithInfo": [
    {
      "id": "gpt-4o",
      "displayName": "GPT-4o",
      "deprecated": false,
      "experimental": false,
      "maxOutputTokens": 4096,
      "contextWindow": 128000,
      "supportsThinking": true,
      "thinksByDefault": false
    }
  ],
  "count": 3
}
```

`supportsThinking` and `thinksByDefault` come from the plugin's static
`getModelInfo()` catalogue and are absent for a model it does not list. They are
separate facts: the first is a capability, the second says the model reasons
even when the profile never asked. The connection-profile editor reads the
second to warn when `multiCharacterPrefill` is ticked on a model that will
think.

---

#### `POST /api/v1/models?action=server-state`

What a provider's own server holds in its model cache. Only for a provider whose plugin manages models
(llama.cpp in router mode; `managesModels` in `GET /api/v1/providers`); any other provider is a 400.

**Request Body**: `{ "provider": "LLAMA_CPP", "baseUrl": "http://localhost:9931", "apiKeyId": "key-uuid" }`
(`apiKeyId` optional; an id that matches no key is a 404).

**Response**: `200 OK`

```json
{
  "provider": "LLAMA_CPP",
  "manageable": true,
  "maxLoaded": 4,
  "autoload": true,
  "models": [
    {
      "id": "ggml-org/gemma-3-270m-GGUF:Q8_0",
      "status": "downloading",
      "canRemove": true,
      "contextLength": 32768,
      "download": { "doneBytes": 8556809, "totalBytes": 291543744 }
    }
  ]
}
```

`status` is one of `downloading`, `incomplete` (a paused download), `unloaded`, `loading`, `loaded`,
`sleeping`, `unknown`. A server that cannot manage models answers `manageable: false` with a `reason` and
no models. A server that cannot be reached is a 400 carrying the provider's message.

#### `POST /api/v1/models?action=load|unload|download|remove`

Ask the provider's server to act on one model. The body is the `server-state` body plus `"model"`. `download`
takes a Hugging Face name (`user/model` or `user/model:quant`) and returns as soon as the server accepts
it; read progress with `server-state`. `unload` on a downloading model pauses it, and `download` on an
`incomplete` one resumes it. Success is `{ "success": true, "provider", "action", "model" }`; a refusal from
the server is a 400 carrying its message.

### Model Classes

#### `GET /api/v1/model-classes`

List all available model class definitions. Model classes define categories of models (e.g., "budget", "standard", "premium") with associated capabilities and pricing tiers.

**Response**: `200 OK`

```json
{
  "modelClasses": [...],
  "count": 5
}
```

---

### Characters

#### `GET /api/v1/characters`

List all characters.

**Query Parameters**:
- `npc=true|false` - Filter by NPC status (omit for regular characters)
- `controlledBy=llm|user` - Filter by control mode (LLM-controlled or user-controlled)
- `archived=exclude|include|only` - Archived-character filter (default `exclude`). Every picker uses the default, so archived characters never appear as chat/group/mail/image candidates; the Aurora roster's "Show Archived" opts into `include`. Each row carries `archivedAt` (null for live characters).

**Response**: `200 OK`

```json
{
  "characters": [
    {
      "id": "char-uuid",
      "name": "Alice",
      "title": "The Curious",
      "description": "A friendly AI assistant",
      "controlledBy": "llm",
      "npc": false,
      "isFavorite": true,
      "defaultImage": {
        "id": "file-uuid",
        "filepath": "/api/v1/files/file-uuid",
        "url": null
      },
      "_count": {
        "chats": 5
      },
      "createdAt": "2025-01-15T12:00:00.000Z"
    }
  ],
  "count": 1
}
```

#### `POST /api/v1/characters`

Create a character.

**Request Body**:

```json
{
  "name": "Alice",
  "title": "The Curious",
  "description": "A friendly AI assistant",
  "personality": "Helpful and kind",
  "scenario": "You're chatting with Alice",
  "firstMessage": "Hello! How can I help?",
  "exampleDialogues": "<START>\nUser: Hi\nAlice: Hello!\n<END>",
  "controlledBy": "llm",
  "systemPrompts": [
    {
      "name": "Default",
      "content": "You are Alice, a helpful assistant.",
      "isActive": true,
      "isDefault": true
    }
  ]
}
```

**Note**: Set `controlledBy` to `"user"` for user-controlled characters (replaces the legacy persona system).

#### `POST /api/v1/characters?action=import`

Import a SillyTavern character (JSON format only).

**Request**: `multipart/form-data`

```
file: <character.json>
```

**Note**: PNG character card format (JSON embedded in PNG) is not supported. Use JSON export format.

#### `POST /api/v1/characters?action=ai-wizard`

Use AI to generate character details from a brief description. When `name` is requested it is generated first; the other fields' model calls then run in parallel, at most `characterGeneration.maxParallelCalls` at a time (see `GET /api/v1/settings/character-generation`). `generated` lists the fields in the order they were requested.

#### `POST /api/v1/characters?action=ai-wizard-stream`

Same request body and generation as `ai-wizard`, but streams progress as Server-Sent Events (`Content-Type: text/event-stream`). Each event is a `data: {...}` line carrying a wizard progress event; the stream closes when generation finishes. Because fields run in parallel, several `field_start` events can arrive before the first `field_complete` or `field_error`, and fields settle in any order.

#### `POST /api/v1/characters?action=reset-builtins`

Delete and re-seed the built-in characters (Lorian and Riya) from the bundled seed data. Existing IDs are preserved so chats and links keep pointing at the right rows; their chats and images are not deleted. Memories are re-imported and avatars re-seeded. No request body.

**Response:**
```json
{
  "success": true,
  "deletedCharacterIds": ["uuid"],
  "preservedIds": { "Lorian": "uuid", "Riya": "uuid" },
  "postResetIds": { "Lorian": "uuid", "Riya": "uuid" },
  "remappedIdCount": 2,
  "importResult": {}
}
```

#### `POST /api/v1/characters?action=quick-create`

Quick-create a minimal character.

#### `GET /api/v1/characters/[id]`

Get a character with enriched data.

**Response**: `200 OK`

```json
{
  "character": {
    "id": "char-uuid",
    "name": "Alice",
    "defaultImage": {
      "id": "file-uuid",
      "filepath": "/api/v1/files/file-uuid",
      "url": null
    },
    "_count": {
      "chats": 5
    }
  }
}
```

#### `PUT /api/v1/characters/[id]`

Update a character. The body schema is derived from the entity
(`lib/characters/api-schemas.ts`, `updateCharacterSchema`) and **strict**: an
unknown key is a 400 naming it. Server-owned fields (`id`, `userId`,
timestamps, the archive tombstone, `characterDocumentMountPointId`,
`defaultImageId`, `tags`, `partnerLinks`, `avatarOverrides`) and the
sub-collections (`systemPrompts`, `scenarios` — use their per-item routes) are
refused. `physicalDescription` carries text fields only (its id is the
server's); `null` clears it. `defaultSystemPromptId` is routed through
`setDefaultSystemPrompt`. An empty profile select (`''`) means "clear".
Publishes the `characters` realtime topic. **Response**: `{ character }`.

#### `PUT /api/v1/characters/[id]?action=patch-metadata`

Set and unset fact-sheet keys, merged server-side under the character's write
chain: `{ "set": { "faction": "Ordo Aurum" }, "unset": ["oldKey"] }`. Every
other key is untouched. 409 when `metadata.json` is present but not a JSON
object. **Response**: `{ character }`.

#### `GET /api/v1/characters/[id]?action=vault-health`

The character's vault, from the row and the file list (works on a character
whose item GET answers 503): each layout file present or absent, whether it
parses and why not, which absent files `repair-vault` would seed, and which
present files need the operator.

```json
{ "health": { "characterId": "…", "mountPointId": "…", "linked": true, "readable": false,
  "files": [{ "path": "properties.json", "keystone": true, "present": true, "parses": false, "error": "…" }],
  "repairable": ["metadata.json"], "needsAttention": ["properties.json"] } }
```

#### `POST /api/v1/characters/[id]?action=repair-vault`

Seed an absent `properties.json` / `metadata.json` (or scaffold a vault the
character lacks entirely) and nothing else — a present file is never
rewritten. 409 for an archived character. **Response**:
`{ "seeded": ["metadata.json"], "health": { … } }`.

#### Prompts and scenarios

`/api/v1/characters/[id]/prompts` (GET, POST), `…/prompts/[promptId]` (GET,
PUT, DELETE) and `/api/v1/characters/[id]/scenarios` (GET, POST, and PUT /
DELETE with `?scenarioId=`) write one item each. Ids are stable (frontmatter
`id:`): the id a POST returns is the id every later GET returns, and a rename
keeps it. A character's first prompt is its default. Scenario bodies take
`title`, `content`, `description` and `archived`. Each write publishes the
`characters` realtime topic; a write to an archived character is a 409.

#### `DELETE /api/v1/characters/[id]`

Delete a character. Any `?action=` is a `400`; this verb has no actions.

**Query Parameters**:
- `cascadeChats=true` - Also delete exclusive chats
- `cascadeImages=true` - Also delete exclusive images

**Response**: `200 OK` — `{ success: true, deletedChats, deletedImages, deletedMemories }`. `404` for an unknown character; `500` when the cascade fails. A character with a broken vault can still be deleted (the check reads the raw row).

#### `GET /api/v1/characters/[id]?action=export`

Export character in SillyTavern-compatible format.

**Query Parameters**:
- `format=json|png` - Export format (JSON for data, PNG for character card image)

Returns `400` for an archived character — a tombstone export would carry only the pruned vault, and the full bundle already exists as an `ARCHIVE` file. Rehydrate first, or use `quilltap db characters export`.

#### `GET /api/v1/characters/[id]?action=cascade-preview`

What deleting the character would take with it, for the delete dialog. No parameters. **Response**: `200 OK` — `{ characterId, characterName, exclusiveChats: [{ id, title, messageCount, lastMessageAt }], exclusiveCharacterImageCount, exclusiveChatImageCount, totalExclusiveImageCount, memoryCount }`. `exclusiveChats` are the chats where this character is the only LLM-controlled character (user-controlled seats do not count); the image counts are images linked only to the character, or only to those chats. `500` when the preview cannot be built. Pass the matching `cascadeChats` / `cascadeImages` flags to `DELETE` to remove them.

#### `GET /api/v1/characters/[id]?action=default-partner`

The character's default partner. **Response**: `200 OK` — `{ partnerId }`, the partner's character id or `null`. Set it with `POST ?action=set-default-partner`.

#### `GET /api/v1/characters/[id]?action=get-tags`

The character's tags, in the shape the tag editor reads (`resolveEditorTags`). **Response**: `200 OK` — `{ tags }`; tag ids that no longer resolve are left out.

#### `GET /api/v1/characters/[id]?action=stats`

Counts for the character page's header stats line and its Vault card, plus the character's groups and vault.

**Response**: `200 OK`

```json
{
  "stats": {
    "memories": 12,
    "conversations": 4,
    "wardrobeItems": 9,
    "inventory": { "objects": 12, "archetypes": 3, "kits": 1, "carriedByDefault": 4 },
    "photos": 3,
    "scenarios": 2,
    "knowledge": 5,
    "core": 1,
    "characterFiles": 8,
    "characterFilesTotal": 9,
    "missingCharacterFiles": ["example-dialogues.md"],
    "subprompts": 2,
    "mail": 0,
    "scenarioFiles": 2
  },
  "groups": [
    { "id": "group-uuid", "name": "The Crew", "description": null, "color": null, "icon": null }
  ],
  "vault": { "mountPointId": "mount-uuid", "name": "Alice Character Vault" }
}
```

- `photos` counts album members only (`isCharacterAlbumRelativePath`); avatar history is excluded.
- `inventory` counts the character's own `Inventory/` shelf (character tier only, archived objects excluded; read through `resolveInventoryLocation` without `ensure`): `archetypes` (`isArchetype`), `kits` (`kind: 'kit'`), `objects` (non-archetype items), and `carriedByDefault` (non-archetype objects and kits with `equippedByDefault`, as `applyInventoryDefaults` selects them). All zero when the character has no vault.
- `scenarios` is the length of `character.scenarios`; `scenarioFiles` counts files under the vault's `Scenarios/` folder.
- `knowledge`, `core`, `subprompts`, `mail`, `scenarioFiles` count vault file links under `Knowledge/`, `Core/`, `Subprompts/`, `Mail/`, `Scenarios/` (case-insensitive prefix).
- `characterFiles` / `characterFilesTotal` count the canonical managed vault files present (`SINGLE_FILE_OVERLAY_PATHS`); `missingCharacterFiles` names the absent ones by path. It is `[]` when the character has no vault.
- `vault` is the character's linked document store, or `null` when there is none.

#### `GET /api/v1/characters/[id]?action=chats`

The character's conversations for the **History** tab, newest activity first (`chatActivityAt`, the stored `lastMessageAt`).

**Query parameters**:
- `search` (optional) - Matches the chat title (case-insensitive) or the text of a USER or ASSISTANT `message` row (`content` or `opaqueContent`; staff announcements included, system notes and tool results not), with ASCII case folding only, through one `findChatIdsWithMessageText(term, { chatIds })` query scoped to the character's chats
- `limit` / `offset` (optional) - Paging (`readPagination`; default 10, max 200)

The page is cut from the chat rows (sorted on `chatActivityAt`); only the page's chats have their messages read, for `messages` and `_count.messages`.

**Response**: `200 OK` — `{ chats, total }`, where `total` counts the filtered set before paging. Each chat: `id`, `title`, `createdAt`, `updatedAt`, `lastMessageAt`, `character` (`{ id, name }`), `project` (`{ id, name }` or `null`), `storyBackground` (`{ id, filepath }` or `null`), `messages` (the three newest `message` rows: `id`, `role`, `content`, `createdAt`), `summaryExcerpt` (one plain line from `contextSummary` via `summaryExcerpt()`, or `null` before the first summary — the card's preview, falling back to the newest message), `tags`, `conciergeState`, `conciergeSetBy`, `conciergeReason`, `dangerCategories`, `_count` (`{ messages, memories }`) and `scriptoriumStatus`.

#### `POST /api/v1/characters/[id]?action=archive`

Archive the character: write the encrypted `.qtap` bundle (an `ARCHIVE` file row), verify it, commit the tombstone (`archivedAt` + `archiveFileId`), park the character's chat seats at absent (after the commit, so a failed commit changes no chat; a removed seat is left alone, and each parked seat records its prior status in the participant's `archivedFromStatus`), then prune the vault in place — mail, non-avatar photos, conversation summaries, own memories and their embeddings go; managed fields, avatar, wardrobe, every image in the character's per-chat avatar timeline and every disguise portrait chats still show stay readable.

**Response**: `{ "archived": true, "archiveFileId": "file-uuid", "pruneComplete": true }`. A `pruneComplete: false` means the tombstone committed but some prune step failed; calling the action again re-runs only the prune. Returns `400` when the passphrase hasn't been seen by this server process (unlock first).

#### `POST /api/v1/characters/[id]?action=rehydrate`

Bring an archived character back: decrypt the bundle (verifying the plaintext against the file row's recorded sha256), import it with `preserveIds` in skip-if-present mode (ids already inside the character's own vault are skipped; ids anywhere else refuse atomically), clear the tombstone, return each parked chat seat to the status recorded in its `archivedFromStatus` (a seat from an older archive, with no record, comes back active), re-chunk the restored documents, and enqueue re-embedding. The bundle file stays in the library afterwards. A pre-bundle tombstone (no `archiveFileId`) just un-flags.

**Response**: `{ "rehydrated": true, "archived": false, "archiveBundleFileId": "file-uuid", "restored": { "memories": 12, "documents": 8, "blobs": 3 }, "warnings": [] }` (`restored` is absent for a bundle-less tombstone; `archiveBundleFileId` is `null` there).

Returns `400` with the named diagnosis when the bundle predates a passphrase change or the process hasn't seen the passphrase yet, or when the bundle file is missing / the import fails — in every failure the character stays archived and re-running is safe. Returns `500` when the bundle fails digest, format, or integrity verification.

Deleting a leftover bundle goes through `DELETE /api/v1/files/[id]`, which refuses (400, code `ARCHIVE_BUNDLE_HELD`) to delete a bundle a **still-archived** character points at unless `force=true` is passed.

#### `POST /api/v1/characters/[id]?action=rename`

The character's Rename / Replace (`runCharacterRename`, `lib/services/character-rename.service.ts`). Body: `{ primaryRename?, additionalReplacements?, dryRun? }`, where each pair is `{ oldValue, newValue, caseSensitive? }` (`caseSensitive` defaults to `false`, `dryRun` to `true`); at least one pair is required (`400`). Pairs are applied in order across the character's fields and system prompts, physical descriptions, memories (text and keywords) and the titles and spoken USER / ASSISTANT messages of the character's chats. Memories are rewritten through `updateMemory` (re-embedded, archive and Commonplace Book mirror refreshed); messages through `replaceInChatMessages`, validated before any is written.

**Response**: `200 OK` — `{ characterId, characterName, dryRun, replacements: [{ field, location, oldText, newText, context? }], summary: { characterFields, physicalDescriptions, memories, chatTitles, chatMessages, total }, errors }`. `errors` lists what an executed run could not write (a memory whose new text could not be embedded, a chat that failed); it is empty for a dry run. An executed run holds the shared Search & Replace run lock and is refused with `409` while the Library's Search & Replace is running.

#### `POST /api/v1/characters/[id]?action=favorite`

Toggle character favorite status. No body. **Response**: `{ character }`.

#### `POST /api/v1/characters/[id]?action=toggle-controlled-by`

Flip who plays the character: `user` becomes `llm`, anything else becomes `user`. No body. **Response**: `200 OK` — `{ character }` with the new `controlledBy`. `500` on failure.

#### `POST /api/v1/characters/[id]?action=toggle-carina`

Flip whether the character may answer Carina inline queries (`canBeCarina`; an unset value counts as off, so the first toggle turns it on). No body. **Response**: `200 OK` — `{ character }`. `500` on failure.

#### `POST /api/v1/characters/[id]?action=set-default-partner`

Set or clear the character's default partner.

**Request Body**: `{ "partnerId": "char-uuid" }` — a UUID, or `null` to clear.

**Response**: `200 OK` — `{ partnerId, success: true }`. `404` when the partner does not exist; `400` when the partner is not user-controlled or is the character itself.

#### `POST /api/v1/characters/[id]?action=optimize-stream`

Run the character optimizer (the refinement the Aurora page offers) and stream its progress as Server-Sent Events (`Content-Type: text/event-stream`, `Cache-Control: no-cache`). Each event is a `data: {...}` line; the stream closes when the run ends.

**Request Body** (`connectionProfileId` required, the rest optional):

```json
{
  "connectionProfileId": "profile-uuid",
  "maxMemories": 30,
  "searchQuery": "",
  "useSemanticSearch": true,
  "sinceDate": null,
  "beforeDate": null,
  "outputMode": "apply",
  "useMemories": true,
  "instructions": ""
}
```

`maxMemories` is an integer from 5 to 200 (default 30); `searchQuery` at most 500 characters; `outputMode` is `apply` (default) or `suggestions-file`; `instructions` is the author's free-text direction, at most 8000 characters. With `useMemories: false` the run needs non-blank `instructions`, or the body fails validation (`400`).

**Events**: each carries `type`, one of `start`, `step_start`, `step_complete`, `substep_start`, `substep_complete`, `suggestions_file_written`, `done` and `error`, plus whichever of `step` (`loading`, `analyzing`, `generating`), `subStep` (`{ kind, label, index, total }`), `analysis`, `suggestions`, `partialSuggestions`, `suggestionsFilePath`, `memoryCount`, `filteredCount` and `error` apply to it (`OptimizerProgressEvent`, `lib/services/character-optimizer.service.ts`). A failure during the run arrives as an `error` event on the open stream, not as an HTTP error status.

#### `POST /api/v1/characters/[id]?action=generate-external-prompt`

Have a model write a standalone system prompt from the character, for use in another tool.

**Request Body**:

```json
{
  "connectionProfileId": "profile-uuid",
  "systemPromptId": "prompt-uuid",
  "scenarioId": "scenario-uuid",
  "maxTokens": 4000
}
```

`connectionProfileId` and `systemPromptId` are UUIDs and required; `scenarioId` is an optional UUID; `maxTokens` is an integer from 1000 to 20000, required.

**Response**: `200 OK` — `{ prompt, tokensUsed }`. `500` with the reason in `error` when generation fails.

#### `POST /api/v1/characters/[id]?action=refresh-archive`

Queue a full re-render and re-embed of the conversation archive for every chat the character is in (`fullReembed`, on the backfill lane). No body. A chat that already has a pending render job is skipped.

**Response**: `200 OK` — `{ queued, total }` (`total` is the number of chats; a character with no chats answers `{ queued: 0 }`). `500` on failure.

#### `POST /api/v1/characters/[id]?action=avatar`

Set or clear character avatar.

**Request Body**:

```json
{
  "imageId": "file-uuid"
}
```

To clear avatar, set `imageId` to `null`. **Response**: `{ character }` (with
`defaultImage`), like every character-returning action.

#### `POST /api/v1/characters/[id]?action=add-tag`

Add a tag to a character.

**Request Body**:

```json
{
  "tagId": "tag-uuid"
}
```

`tagId` must be a UUID. **Response**: `201 Created` — `{ success: true, tag }`; `404` when the tag does not exist.

#### `POST /api/v1/characters/[id]?action=remove-tag`

Remove a tag from a character.

**Request Body**:

```json
{
  "tagId": "tag-uuid"
}
```

`tagId` must be a UUID. **Response**: `200 OK` — `{ success: true }`.

#### `GET /api/v1/characters/[id]?action=depiction-guidelines`

Read the character's depiction guidelines (the Ariel Clause), the `depiction-guidelines.md` file at the root of the character's own vault. Single-tier and raw, no fallback. Returns `{ content }`; `content` is `''` when the file is absent or the character has no vault.

#### `PUT /api/v1/characters/[id]?action=depiction-guidelines`

Write the file. **Request Body**: `{ "content": "..." }`. Returns `{ success: true }`. Blank content deletes the file; a character with no document vault is a `400`.

---

#### Character Plugin Data

Per-character per-plugin JSON metadata storage. Plugins can store arbitrary JSON data scoped to individual characters.

##### `GET /api/v1/characters/[id]/plugin-data`

Get all plugin data for a character.

**Response**: `200 OK`

```json
{
  "pluginData": {
    "my-plugin": { "key": "value" },
    "another-plugin": { "setting": true }
  }
}
```

##### `POST /api/v1/characters/[id]/plugin-data`

Create or upsert plugin data for a character.

**Request Body**:

```json
{
  "pluginName": "my-plugin",
  "data": { "key": "value" }
}
```

**Response**: `201 Created`

```json
{
  "pluginData": {
    "id": "uuid",
    "characterId": "char-uuid",
    "pluginName": "my-plugin",
    "data": { "key": "value" }
  }
}
```

##### `GET /api/v1/characters/[id]/plugin-data/[pluginName]`

Get plugin data for a specific plugin.

**Response**: `200 OK`

```json
{
  "pluginData": {
    "id": "uuid",
    "characterId": "char-uuid",
    "pluginName": "my-plugin",
    "data": { "key": "value" }
  }
}
```

##### `PUT /api/v1/characters/[id]/plugin-data/[pluginName]`

Replace entire plugin data object.

**Request Body**: Any valid JSON value.

**Response**: `200 OK` with updated plugin data object.

##### `DELETE /api/v1/characters/[id]/plugin-data/[pluginName]`

Delete plugin data for a specific plugin.

**Response**: `200 OK`

```json
{
  "success": true
}
```

---

### Character System Prompts

System prompts are named prompt templates stored on a character, used to configure LLM behavior.

#### `GET /api/v1/characters/[id]/prompts`

Get all system prompts for a character.

**Response**: `200 OK`

```json
{
  "prompts": [
    {
      "id": "prompt-uuid",
      "name": "Default",
      "content": "You are Alice, a helpful assistant.",
      "isDefault": true
    }
  ]
}
```

#### `POST /api/v1/characters/[id]/prompts`

Add a new system prompt to a character.

**Request Body**:

```json
{
  "name": "Custom Prompt",
  "content": "You are Alice, speaking formally.",
  "isDefault": false
}
```

**Validation**:
- `name`: Required, 1-100 characters
- `content`: Required, min 1 character
- `isDefault`: Optional boolean (defaults to false)

**Response**: `201 Created`

```json
{
  "prompt": { ... }
}
```

#### `GET /api/v1/characters/[id]/prompts/[promptId]`

Get a specific system prompt.

**Response**: `200 OK`

```json
{
  "prompt": { ... }
}
```

#### `PUT /api/v1/characters/[id]/prompts/[promptId]`

Update a system prompt. All fields are optional.

**Request Body**:

```json
{
  "name": "Updated Name",
  "content": "Updated content",
  "isDefault": true
}
```

**Response**: `200 OK`

```json
{
  "prompt": { ... }
}
```

#### `DELETE /api/v1/characters/[id]/prompts/[promptId]`

Delete a system prompt.

**Response**: `200 OK`

```json
{
  "success": true
}
```

---

### Character Subprompts

Subprompts are short, optional instructions stored as Markdown files in the character vault's root-level `Subprompts/` folder (frontmatter `title`, body = the instruction). A chat chooses which are in play per seat via `participants[].selectedSubpromptIds` (see chat creation and `update-participant`). The `subpromptId` is the file name without `.md`.

#### `GET /api/v1/characters/[id]/subprompts`

List the character's subprompts, sorted by title. A missing `Subprompts/` folder lists as empty.

**Response**: `200 OK`

```json
{
  "subprompts": [
    {
      "id": "be-terse",
      "path": "Subprompts/be-terse.md",
      "title": "Be terse",
      "content": "You keep every reply under three sentences unless asked for more.",
      "updatedAt": "2026-09-07T12:00:00.000Z"
    }
  ]
}
```

#### `POST /api/v1/characters/[id]/subprompts`

Create a subprompt. Creates the `Subprompts/` folder on first use; the id is derived from the title (`-2`, `-3` on collision).

**Request Body**:

```json
{
  "title": "Be terse",
  "content": "You keep every reply under three sentences unless asked for more."
}
```

**Response**: `201 Created` — `{ "subprompt": { ... } }`. `409` when the character is archived; `400` on a blank title or body.

#### `GET /api/v1/characters/[id]/subprompts/[subpromptId]`

Read one subprompt. `404` when absent; `400` on a malformed id.

#### `PUT /api/v1/characters/[id]/subprompts/[subpromptId]`

Update title and/or content. The id never changes. Every chat with the subprompt in play recompiles its cached identity stack.

**Request Body** (both optional):

```json
{
  "title": "Be very terse",
  "content": "You keep every reply to one sentence."
}
```

**Response**: `200 OK` — `{ "subprompt": { ... } }`.

#### `DELETE /api/v1/characters/[id]/subprompts/[subpromptId]`

Delete a subprompt. The id is struck from every seat that had it in play, and those seats recompile.

**Response**: `200 OK`

```json
{
  "success": true
}
```

---

### Character Scenarios

Scenarios are named narrative contexts that can be selected when starting a chat with a character.

#### `GET /api/v1/characters/[id]/scenarios[?includeArchived=true]`

Get all scenarios for a character. Scenarios carrying `archived: true` are omitted unless `?includeArchived=true` is passed.

> **This is a response filter only.** `character.scenarios` itself always carries the archived entries: the vault write overlay projects that array back over the `Scenarios/` folder and deletes every file the array doesn't contain, so a pre-filtered array would delete the archived files. Filter at the API boundary, never at the vault read.

**Response**: `200 OK`

```json
{
  "scenarios": [
    {
      "id": "scenario-uuid",
      "title": "Coffee Shop Meeting",
      "content": "You meet in a quiet coffee shop...",
      "archived": false
    }
  ]
}
```

`archived` is accepted on the `POST` and `PUT` bodies. It is stored as `archived: true` in the vault file's frontmatter and omitted entirely when the scenario is active.

#### `POST /api/v1/characters/[id]/scenarios`

Add a new scenario.

**Request Body**:

```json
{
  "title": "Coffee Shop Meeting",
  "content": "You meet in a quiet coffee shop..."
}
```

**Validation**:
- `title`: Required, 1-200 characters
- `content`: Required, min 1 character

**Response**: `201 Created`

```json
{
  "scenario": { ... }
}
```

#### `PUT /api/v1/characters/[id]/scenarios?scenarioId=xxx`

Update a scenario. Requires `scenarioId` query parameter.

**Request Body**:

```json
{
  "title": "Updated Title",
  "content": "Updated content"
}
```

**Response**: `200 OK`

```json
{
  "scenario": { ... }
}
```

#### `DELETE /api/v1/characters/[id]/scenarios?scenarioId=xxx`

Remove a scenario. Requires `scenarioId` query parameter. If the character's `defaultScenarioId` names the removed scenario, it is cleared to `null` in the same request, so the character never points at a scenario that no longer exists.

**Response**: `200 OK`

```json
{
  "message": "Scenario removed"
}
```

---

### NPCs

NPCs are characters with `npc: true`. They appear in Settings > NPCs and can be created directly from chat.

#### `GET /api/v1/characters?npc=true`

List all NPCs.

#### `POST /api/v1/characters` with `npc: true`

Create an NPC character.

---

### Wardrobe (Archetypes)

Global archetype wardrobe items that can be shared across characters.

#### `GET /api/v1/wardrobe[?includeArchived=true]`

List all archetype wardrobe items. Items with a non-null `archivedAt` are omitted unless `?includeArchived=true` is passed — the same opt-in honoured by the character (`/api/v1/characters/[id]/wardrobe`, including `?shared=true`), project (`/api/v1/projects/[id]/wardrobe`) and group (`/api/v1/groups/[id]/wardrobe`) collection endpoints. Clients should build these URLs through `wardrobeCollectionUrl()` / `withWardrobeArchivedParam()` in `lib/wardrobe/wardrobe-container.ts` so the parameter can't drift.

Every wardrobe **collection read** — and each single-item `GET` — tags its items with a read-time **`origin`**: `{ scope, id, name }`, where `scope` is `character` / `general` / `project` / `group`, `id` is the container id (`null` for General) and `name` is its display name (`"Quilltap General"` for General). The character route's `?shared=true` read tags each item with the tier it won from: the character, the group whose store it hangs in, the project (every linked store carries the project's origin), or General. `origin` is never persisted, never exported, and is not a field of `createWardrobeSchema` / `updateWardrobeSchema`. Clients spell the chip text with `wardrobeOriginLabel()` (`lib/wardrobe/wardrobe-container.ts`).

Every wardrobe **collection read** also tags each item with a read-time **`wear`** summary from the wear ledger (`wardrobe_wear_stats`): `{ wearCount, firstWornAt, lastWornAt, lastWornChatId }`, totals across every character who has worn it. A never-worn item carries `{ wearCount: 0, firstWornAt: null, lastWornAt: null, lastWornChatId: null }` — never `undefined`. Like `origin`, `wear` is a response annotation: never persisted with the item, never accepted on write. `lastWornChatId` may name a chat since deleted.

Each single-item `GET` (General, character, project and group item routes) also answers **`?action=wear-history`**:

```json
{
  "history": {
    "wearCount": 4, "firstWornAt": "…", "lastWornAt": "…", "lastWornChatId": "chat-uuid",
    "wearers": [
      { "characterId": "char-uuid", "wearCount": 3, "firstWornAt": "…", "lastWornAt": "…", "lastWornChatId": "chat-uuid" },
      { "characterId": null, "wearCount": 1, "firstWornAt": "…", "lastWornAt": "…", "lastWornChatId": null }
    ]
  },
  "wearers": [ { "characterId": "char-uuid", "name": "Vivienne", "avatarUrl": "…" }, { "characterId": null, "name": "unattributed", "avatarUrl": null } ],
  "lastWornChat": { "id": "chat-uuid", "title": "The Thornfield Dinner" }
}
```

`history.wearers` is most recent first; `characterId: null` is the unattributed row (wearers since deleted, or an import that could not resolve them). Names are resolved raw, so a broken vault costs a label rather than a 500; a character that no longer exists is labelled "a departed character". `lastWornChat` is `null` when the chat no longer exists.

A **wear** is one equip transition: a garment going from not worn to worn on one character in one chat, by any path (opening outfit, Wear, `wardrobe_wear`, an outfit pick, `wardrobe_create` with `equip_now`). Re-saving the same outfit is not a wear; taking it off and putting it back on is a second. Wearing an outfit (composite) credits the outfit once and each garment it actually put on. Merges are not wears.

The **outfit-selection LLM never receives archived items**, at any tier, with no parameter and no override: its candidate pool is the wearable pool (`loadWearablePool`'s `wearable()`), which drops them from each tier before the tiers are shadowed.

**Response**: `200 OK`

```json
{
  "wardrobeItems": [
    {
      "id": "item-uuid",
      "title": "Leather Jacket",
      "description": "A well-worn leather jacket...",
      "types": ["top"],
      "appropriateness": "casual",
      "isDefault": false,
      "characterId": null,
      "archivedAt": null,
      "origin": { "scope": "general", "id": null, "name": "Quilltap General" }
    }
  ]
}
```

#### `POST /api/v1/wardrobe`

Create a new archetype wardrobe item.

**Request Body**:

```json
{
  "title": "Leather Jacket",
  "description": "A well-worn leather jacket...",
  "types": ["top"],
  "appropriateness": "casual",
  "isDefault": false
}
```

**Response**: `201 Created` — `{ wardrobeItem }`, serialized exactly as a `GET` serializes it (with `origin` and `wear`).

All four tiers' item endpoints (General, character, project, group) are one implementation, `lib/wardrobe/routes/wardrobe-route-factory.ts`, and answer alike. Its preamble — the route config, per-tier 404 labels, the location resolver, the read probe, `?action=folders`, the folder writes and the error mapping (`withItemErrors`) — is shared with the Inventory's factory in `lib/mount-index/item-folder-routes.ts`:

- `POST` and `PUT` return `{ wardrobeItem }` with `origin` and `wear`, like `GET`. (The project `POST` no longer returns the refreshed `wardrobeItems` list.) Collection `GET`s also return the tier's `mountPointId`.
- A component cycle is a **400** on create and update, every tier.
- A `PUT` answers 404 for a missing item before it checks `imageFileId`.
- A composite's `types` are recomputed server-side from its components (`buildCompositeTypes`): the components' slots plus any designated extras. They widen, never narrow — a `PUT` that changes components without restating `types` keeps every slot the item already claimed.
- A character's endpoints require the character to belong to the requesting user; a write to an archived character's vault is a **409**.
- **No `GET` provisions a store.** A project or group with no store yet, and Quilltap General while unprovisioned, list as `{ mountPointId: null, wardrobeItems: [] }`; a write to an unprovisioned General is a 500. Writes (create, duplicate, `create-folder`, `instructions`) are what provision a missing project or group store.
- Item 404s name the tier: `Wardrobe item`, `Group wardrobe item`, `Project wardrobe item`, `Archetype wardrobe item` (General).
- Every item carries **`folder`**: its path under the tier's `Wardrobe/` (`''` = top level, e.g. `"Formal/Evening"`). It is derived from the item file's path on read and is never stored in frontmatter. Create and update bodies accept an optional `folder` (create defaults to the top level; update leaves it unchanged when omitted); it is resolved by `resolveWardrobeFolder` (`lib/wardrobe/folders.ts`): a folder the tier already has (in any casing, hand-made Scriptorium spellings included) is used exactly as stored; otherwise the new part is normalised — segments trimmed and sanitised like file names, at most 8 deep, never `.`/`..` or `images` — and anything else is a **400**. An update naming the item's current folder moves nothing. `create-folder` and `move-items` resolve the same way. Folders are filing only; they never affect the wearable pool. Transfers keep an item's folder at the destination.

##### Wardrobe folders (every tier's collection route)

The same actions (five folder actions, `duplicate` and `instructions`) on `/api/v1/wardrobe`, `/api/v1/characters/[id]/wardrobe`, `/api/v1/projects/[id]/wardrobe` and `/api/v1/groups/[id]/wardrobe`. Clients build the URL with `wardrobeCollectionActionUrl()` (`lib/wardrobe/wardrobe-container.ts`).

| Verb | Action | Body | Result |
|---|---|---|---|
| `GET` | `?action=folders` | — | `{ folders: [{ path, name, itemCount }] }` — every folder under `Wardrobe/` (empty ones included, `images/` excluded), sorted by path; `itemCount` counts non-archived items directly inside. A read probe: it never provisions a store, and a project or group without one answers `{ folders: [] }` |
| `POST` | `?action=create-folder` | `{ path }` | `{ folder }`; idempotent and case-insensitive (`formal` beside `Formal` answers `Formal`); ancestors are created |
| `POST` | `?action=rename-folder` | `{ path, name }` | `{ folder }`; `name` is one segment; items follow (the path is the truth); a sibling holding the name in any casing is a **409**; a missing folder is a **404** |
| `POST` | `?action=delete-folder` | `{ path }` | `{ movedItems, movedFolders }`; items (archived included) and subfolders move up to the parent, merging case-insensitively; only folder rows are deleted; a folder holding non-item files (anything that is not a parseable item `.md`), or a subfolder of its own name, is a **409** before anything moves |
| `POST` | `?action=move-items` | `{ itemIds, folder, components? }` | `{ items, componentsCarried }` (serialised with `origin` and `wear`); an id not filed in this tier (a borrowed item) is a **400** naming it, before anything moves. `components` (`move` / `copy` / `none`, default `none`) covers composites' same-tier components, nested ones included (borrowed pieces never travel): `move` files them in the same batch (one projection); `copy` creates `(copy)`-titled copies in the folder and rewires the moved outfits to them. Logic: `fileItemsToFolder` (`lib/wardrobe/folder-filing.ts`) |
| `POST` | `?action=copy-items` | `{ itemIds, folder, components? }` | `{ items, componentsCarried }` — the copies: fresh ids, `(copy)` titles (`nextCopyTitle`), pictures copied under the new id. `components` is `copy` or `none` (default); with `copy` the components are copied too and every copy is rewired to the copied pieces. Copying both an outfit and one of its pieces always rewires the copy to the copied piece. Same borrowed-id **400** |
| `POST` | `?action=pronoun-guidance` | `{ itemIds, change, components? }` | Every tier. `{ items, componentsChanged }` (`items` serialised with `origin` and `wear`: the items actually written). `itemIds` is 1–1000 ids; `change` is a delta — `{ op: 'add', subject }`, `{ op: 'remove', subject }` (`subject` one of `he` / `she` / `they` / `it`) or `{ op: 'clear' }` — applied to each item's own list and normalised; `components` (`apply` / `none`, default `none`) applies the same delta to every same-tier component of the named outfits, nested and archived ones included, each piece keeping its other sets. Components in another tier are never written. Only items whose stored list would differ are patched, in one projection. An id not in this tier is a **400** naming it, before anything is written. Logic: `changePronounGuidance` (`lib/wardrobe/item-mutations.ts`), the only batch writer of guidance (`body`: `changePronounGuidanceSchema`) |
| `POST` | `?action=duplicate` | `{ itemId }` | `201 { wardrobeItem }` (serialised with `origin` and `wear`) — a copy of one of this tier's items beside the original: same folder, every editable field (description, image prompt, types, appropriateness, `isDefault`, `replace`, pronoun guidance; a composite's `componentItemIds` verbatim, members not cloned), a fresh id, no picture, not archived, titled by `nextCopyTitle` against every title in the tier (archived ones included: `Cloak` → `Cloak (copy)`, then `Cloak (copy 2)`). Written through `createItem`. An item not in this tier is a **404** with the tier's label; the store is never provisioned; an archived character's vault is a **409** |
| `POST` | `?action=optimize-image-prompts` | `{ itemIds? }` | Every tier. `{ examined, recommendations: [{ itemId, title, types, currentPrompt, proposedPrompt, kind: 'fill' \| 'revise' \| 'shorten', reason }], failedItemIds, provider, model }` — the cheap LLM checks each of this tier's own garments' `imagePrompt` (never items shared in from another tier) against its description, in batches of 12 (`optimizeWardrobeImagePrompts`, `lib/wardrobe/prompt-optimizer.ts`, task `optimize-wardrobe-image-prompts`, logged as `IMAGE_PROMPT_CRAFTING`). Archived items and composites are never read; multi-slot garments are. Proposals are clamped to 200 characters (`clampWardrobeImagePrompt`). Writes nothing; a read probe. No connection profile is a **400** |
| `POST` | `?action=apply-image-prompts` | `{ changes: [{ itemId, imagePrompt }] }` | Every tier. `{ updated, itemIds }` — writes the chosen cues in one projection through `updateItemImagePrompts` (`item-mutations.ts`), each clamped to 200 characters; composites and ids not in this tier's store are skipped. Archived character: **409** |
| `GET` | `?action=instructions` | — | `{ instructions: string \| null }` — the tier's dressing-instructions file (`null` when absent or the tier has no store yet); a read probe that never provisions, on every tier |
| `POST` | `?action=instructions` | `{ instructions: string \| null }` | `{ instructions }` — written trimmed; `null` or blank clears the file and answers `{ instructions: null }`. Clearing on an unprovisioned General is a no-op; a write against an archived character is a **409** |

Folder writes against an archived character's vault are a **409**, like every other write.

#### `GET /api/v1/wardrobe/[itemId]`

Get a specific archetype wardrobe item.

#### `PUT /api/v1/wardrobe/[itemId]`

Update an archetype wardrobe item. All fields optional.

Accepts **`archived: boolean`** alongside the content fields — the same field the character, project and group item `PUT`s take. It is translated into `archivedAt` by `archivedPatch()` (`lib/mount-index/item-rules.ts`, the item-store kernel's shared rules): archiving is **idempotent** (re-archiving keeps the original `archivedAt` rather than resetting the clock), restoring sets it to `null`, and omitting the field leaves the current state alone. Archiving does **not** unequip a garment a character is presently wearing.

#### `DELETE /api/v1/wardrobe/[itemId]`

Delete an archetype wardrobe item. Cleans up all character references first, and its pictures (mount links and `files` rows) after the item is gone. The character, project and group item `DELETE`s do the same.

Every wardrobe item (all tiers) carries an optional **`imageFileId`** — its current picture. Item `PUT`s accept it only to choose among the item's own pictures (a file not linked to the item → 400); create bodies never carry it.

#### `/api/v1/wardrobe/[itemId]/images`

One route for an item's pictures in every tier; the item's container rides in the query: `?scope=character|project|group|general&id=<containerId>` (`id` omitted for `general`). The item must live in that container (404 otherwise). Writes against an archived character's item answer **409** (the tombstone). Clients build URLs through `wardrobeItemImagesUrl()` in `lib/wardrobe/item-images-client.ts`. The handlers are the shared `createItemImagesRoute` (`lib/mount-index/item-images-route.ts`), which also serves `/api/v1/inventory/[itemId]/images`; the route file is the wardrobe's adapter, and `link-image` is its kind-only action.

| Method | Action | Body | Response |
|---|---|---|---|
| `GET` | — | — | `{ current: fileId \| null, images: [{ fileId, url, thumbnailUrl, source, createdAt, prompt?, model? }] }`, newest first |
| `POST` | `generate` | `{ imageProfileId? }` | `201 { image, current, prompt, subject: 'worn'\|'catalogue', profile: { id, name }, rerouted, trail }` |
| `POST` | `upload` | multipart `file` (JPEG/PNG/WebP/GIF, ≤ 10 MB) and optional `kind: 'uploaded'\|'imported'` | `201 { image, current }` |
| `POST` | `link-image` | `{ fileId }` | `201 { image, current }` — copies an existing image file's bytes (e.g. another item's picture or a gallery image) into this item as its own picture, de-duplicated by sha256, and makes it current; deleting it never touches the source. A file that is not an image or has no readable blob is a **400** `That picture cannot be linked` |
| `POST` | `set-current` | `{ fileId }` | `{ current }` |
| `POST` | `delete-image` | `{ fileId }` | `{ current }` — the next-newest becomes current |
| `GET` | `save-targets` | — | `{ albums: PhotoAlbumOption[] }` — every enabled store, archived characters' vaults excluded, Quilltap General flagged `isDefault` |
| `POST` | `save-to-store` | `{ fileId, mountPointId, caption?, tags? }` | `{ saved, mountPoint, relativePath, linkId, keptAt, fileId, sha256 }` |

A `POST` without an action is a 400. `generate` runs synchronously inside `trackActivity('image', …)`, with the profile resolved by `resolveWardrobeImageProfile` (override → `chatSettings.wardrobeImageSettings.imageProfileId` → default image profile; no usable profile → 400). A character's own item is drawn worn by its owner; a shared item is drawn catalogue style. The provider call goes through `generateImageWithConciergeFailover` with `purpose: 'wardrobe'` and no chat; a refusal that could not be rerouted answers **422** with `details: { trail, refused: true }`; any other provider failure (auth, rate limit, timeout, no image) answers **502** with the same `details` shape. `set-current`, `delete-image` and `save-to-store` refuse a file not linked to the item (400). `save-to-store` files a copy into the store's `photos/` through `saveImageToAlbum` (the Salon's save service), attributed to the operator and captioned with the item's title by default; an archived character's vault as the target is a **409**, and a store already holding the picture is a **409** `{ code: 'ALREADY_SAVED', keptAt, relativePath }`. The item is not written, so a picture may be copied out of an archived character's wardrobe.

#### `POST /api/v1/wardrobe?action=design-from-instructions`

Import from Instructions: Aurora designs wardrobe pieces and an outfit from a written brief. Server-Sent Events; the run writes nothing. On the General collection only (the target tier travels in the body).

**Request body** (`wardrobeDesignRequestSchema`, strict):

```json
{
  "instructions": "A Pan Am stewardess's uniform, 1968",
  "searchStores": true,
  "searchWeb": true,
  "connectionProfileId": "<uuid>",
  "target": { "scope": "character", "id": "<uuid>" },
  "priorProposal": { "items": [], "outfit": null, "reuseItemIds": [] },
  "revision": "make the skirt longer"
}
```

- `instructions` (1 to 4,000 characters), `connectionProfileId` and `target` are required. `target` is `{ scope: "general" }` or a scope (`character` / `group` / `project`) with its `id`.
- `searchStores` (default `true`): the operator surface, read-only — `search` without memories, the `doc_*` reads, the `lookup_*` shortcuts and `run_sql`.
- `searchWeb` (default `true`): `search_web` when the profile has `allowWebSearch` and a search provider is configured; `curl` when the plugin has URL patterns. Asking for a web that is unreachable is not an error; the model is told it is unavailable.
- `priorProposal` and `revision` travel together (a revision of the design as edited). `reuseItemIds` are existing items of the target wardrobe.
- Everything runs under `effectCeiling: 'read'`, so a `curl` call other than GET / HEAD / OPTIONS is refused.

**Refusals before the stream opens:** 400 validation; 404 for a missing, foreign or archived character, a target that does not resolve (nothing is provisioned), or a profile that is not the user's; 400 for a profile with `allowToolUse: false` when the run would build any tool; 400 for a profile with no usable API key.

**Stream:** stream frames (`lib/chat/stream-frames.ts`): `status`, `toolsDetected` / `toolResult`, cumulative `reasoning`, then one terminal frame:

```json
{
  "kind": "agentResult",
  "result": {
    "proposal": {
      "items": [{ "title": "", "description": "", "imagePrompt": "", "types": ["top"], "appropriateness": "" }],
      "outfit": { "title": "", "description": "", "appropriateness": "" },
      "reuse": [{ "id": "<uuid>", "title": "Navy Blazer", "types": ["top"] }],
      "notes": "What the design rests on."
    },
    "reach": { "stores": true, "webSearch": true, "webFetch": false, "webWantedButUnavailable": false }
  },
  "provider": "ANTHROPIC",
  "modelName": "…",
  "usage": { "promptTokens": 0, "completionTokens": 0, "totalTokens": 0 },
  "toolsExecuted": 3
}
```

or `{ "kind": "error", "message": "…", "errorType": "wardrobe_design_failed" | "wardrobe_design_unreadable" | "wardrobe_design_empty", "details": "…" }`. Closing the request aborts the run. LLM log type `WARDROBE_INSTRUCTION_DESIGN`. The client creates the pieces through the ordinary wardrobe `POST`.

#### `GET /api/v1/wardrobe?action=design-defaults`

`{ "defaultProfileId": "<uuid> | null", "webSearchConfigured": true, "curlConfigured": false }` — the user's default connection profile, and what of the web is reachable independent of any profile.

#### `POST /api/v1/wardrobe?action=analyze-image`

(`GET ?action=analyze-image` lists the vision profiles the dialog may offer.) Formerly `/api/v1/wardrobe/analyze-image`. The old path was removed in 4.14.

Analyze an image using a vision LLM to suggest wardrobe items.

**Request Body**:

```json
{
  "image": "<base64-encoded image data, max 14MB>",
  "mimeType": "image/jpeg",
  "guidance": "Optional guidance for the analysis"
}
```

**Response**: `200 OK`

```json
{
  "proposedItems": [{ "title": "...", "description": "...", "imagePrompt": "...", "types": ["top"], "appropriateness": "..." }],
  "proposedOutfit": { "title": "...", "description": "...", "appropriateness": "..." },
  "provider": "OPENAI",
  "model": "gpt-4o"
}
```

#### `POST /api/v1/wardrobe?action=preview-avatar`

Formerly `/api/v1/wardrobe/preview-avatar`. The old path was removed in 4.14.

Generate a one-off character avatar against an arbitrary equipped-slot snapshot (the state a wardrobe dialog is currently showing). The result is saved as an avatar roll (under `images/history/` in the character's vault, downloadable from the dialog) and, since 4.16, hard-linked into the character's photo album (`photos/`) as well. It is **not** persisted onto the character's `avatarOverrides` or any chat's `characterAvatars` — out-of-chat avatars never overwrite the canonical character avatar.

**Request Body**: `{ characterId, equippedSlots, imageProfileId? }`

**Response**: `{ fileId, albumLinkId, url, mimeType, prompt, rerouted, trail }` — `albumLinkId` is the album link, or `null` when the album copy failed (the preview is still returned); `rerouted` is true when the Concierge moved the request to another image profile, and `trail` lists the profiles tried (`null` when there was only one).

#### `POST /api/v1/wardrobe?action=move-to-tier` / `?action=copy-to-tier`

Formerly `POST /api/v1/wardrobe/transfers` with `action: 'move' | 'copy'` in the body; the action is now the query and the body carries the rest. The old path was removed in 4.14.

Move or copy one wardrobe item between wardrobe tiers. The rules live in `transferWardrobeItem` (`lib/wardrobe/transfers.ts`, a binding of the item transfer kernel `createItemTransfer`); the route only parses and maps refusals (404 when the item is in none of the tiers probed, 400 for an invalid destination, the same source and destination, or an id already taken there, 409 with `code: 'MOVED_ELSEWHERE'` when another move took the item out of its source first (this move is taken back), 409 for an archived character). The former `GET` (destination options) was removed in 4.12; clients read the characters, projects and groups lists instead. The source is given one of two ways: `sourceCharacterId` (character-view probing — the item is located by scanning, in order: the source character's own vault, the source project's store, the group stores the source character reaches by membership, then Quilltap General), or an explicit `source: { scope: 'character'|'project'|'group'|'general', id? }` naming the container directly (used when the wardrobe dialog is browsing a shared container). Destinations are named explicitly by `{scope, id}`.

For a composite (outfit), the optional `components: 'move'|'copy'|'none'` field brings the transitive closure of its **same-container** components along — all or nothing (components living in other tiers stay put). `move` keeps component ids; `copy` mints fresh ids and rewrites `componentItemIds` on the transferred outfit (and on any nested composites that travelled) to the new ids, so references stay resolvable at the destination. `action: 'copy'` with `components: 'move'` is refused (it would strand the original outfit). Pictures travel with every transferred item: a move re-links them into the destination mount (same path, same deduplicated blob) and re-points their `files` rows, then drops the source links; a copy links them under the new id with fresh `files` rows and points the copy's `imageFileId` at its own copy. Every planned id is checked against the destination before anything is written; a post-write verification confirms the stored outfit's travelled component references resolve, reporting `componentsTransferred` (and `unresolvedComponentIds` if verification ever fails).

---

### Character Wardrobe

Per-character wardrobe items. Same schema as archetypes but scoped to a specific character.

#### `GET /api/v1/characters/[id]/wardrobe`

Get all wardrobe items for a character.

**Query Parameters**:

| Param | Values | Description |
|---|---|---|
| `shared` | `true` | Return the character's **whole wearable pool**, merged on the server by `loadWearablePool` (`lib/wardrobe/pool.ts`): own vault > every group store > the project tier > Quilltap General, the first copy of an id winning. Any other value (or none) returns the character's own vault items. |
| `projectId` | project id | With `shared=true`: the project tier — every store linked to the project, the official store first. Wins over `chatId`. |
| `chatId` | chat id | With `shared=true` and no `projectId`: the server folds in that chat's project. The project roster is not applied; this is the operator's view, as the Salon's outfit dialog reads it. |
| `includeArchived` | `true` | Without it, archived items leave each tier *before* shadowing, so an archived personal copy never hides a live shared item with the same id (`pool.wearable()`). With it, the full per-tier lists are shadowed as they stand, archived items included and flagged by `archivedAt` (`pool.byId`). |

`shared=true` is what the browser's character view reads
(`useCharacterWardrobeItems`), so it shows exactly what the character can
reach. Every item carries `origin` and `wear`. It is a read: no store is
provisioned. A tier mount that fails to read is skipped (logged, counted in the
debug line as `unread`); the rest of the pool still answers.

**Response**: `200 OK`

```json
{
  "mountPointId": "uuid",
  "projectId": "uuid-or-null",
  "wardrobeItems": [...]
}
```

`projectId` (the project tier folded in, explicit or resolved from `chatId`)
is present only with `shared=true`; without it the response is
`{ mountPointId, wardrobeItems }`.

#### `POST /api/v1/characters/[id]/wardrobe`

Create a new character-specific wardrobe item.

**Request Body**:

```json
{
  "title": "Evening Gown",
  "description": "A floor-length silk gown...",
  "types": ["top", "bottom"],
  "appropriateness": "formal",
  "isDefault": false
}
```

**Response**: `201 Created`

#### `GET /api/v1/characters/[id]/wardrobe/[itemId]`

Get a specific wardrobe item for a character.

#### `PUT /api/v1/characters/[id]/wardrobe/[itemId]`

Update a character wardrobe item. All fields optional.

#### `DELETE /api/v1/characters/[id]/wardrobe/[itemId]`

Delete a character wardrobe item.

---

### Outfit Presets (removed)

**Outfit presets no longer exist as a separate concept — composite wardrobe items replaced them.** Every `/api/v1/characters/[id]/wardrobe/presets*` route (list, create, read, update, delete, and `?action=apply`) is gone; there is no `presets` route under `app/api/v1/characters/[id]/wardrobe/`. Calls to those paths 404.

A composite is an ordinary wardrobe item that bundles others via `componentItemIds`, so the preset endpoints' work is done by the ordinary wardrobe routes above:

| Old preset call | Current equivalent |
|---|---|
| `GET .../wardrobe/presets` | `GET /api/v1/characters/[id]/wardrobe` — composites come back in the same list, carrying `componentItemIds` |
| `POST .../wardrobe/presets` | `POST /api/v1/characters/[id]/wardrobe` with `componentItemIds` (and `replace` if the ensemble should clear its slots rather than layer) |
| `PUT`/`DELETE .../wardrobe/presets/[presetId]` | `PUT`/`DELETE /api/v1/characters/[id]/wardrobe/[itemId]` |
| `POST .../wardrobe/presets/[presetId]?action=apply` | `POST /api/v1/chats/[id]?action=equip` with `mode: "wear"` (or `"replace"`) and the composite's `itemId` |

Pre-rework data is not lost: `.qtap` imports and backup restores fold a legacy `outfitPresets` array into composite wardrobe items (`lib/import/quilltap-import/legacy-presets.ts`, `lib/backup/restore/legacy-migrations.ts`), and the retired `Outfits/` vault folder is deliberately not read — see `lib/database/repositories/vault-overlay/vault-readers.ts`.

---

### Character Photos

A character's own photo gallery, stored in the character vault's `photos/` folder (distinct from per-chat photo albums). Backed by `lib/photos/character-gallery-service.ts`.

#### `GET /api/v1/characters/[id]/photos`

List the photos in the character's gallery.

#### `POST /api/v1/characters/[id]/photos`

Upload a new photo. `multipart/form-data`: `file` (required), plus optional `caption` and `tags`.

#### `DELETE /api/v1/characters/[id]/photos/[linkId]`

Remove a photo from the gallery. `[linkId]` is the `doc_mount_file_links.id` returned by the list/upload endpoints. If the removed photo was the character's `defaultImageId` (or appeared in any `avatarOverrides[].imageId`), those pointers are nulled too.

---

### Character Avatar Rolls

The avatar configuration cache, per character: one stored portrait per configuration of outfit, provider, image profile and model. Membership is `files.generationKey IS NOT NULL` plus the character's id in `files.tags` — never a path, since rolls live at `character-avatars/…` (pre-vault), `images/history/…` (since), or `photos/…` (once kept). Backed by `lib/photos/avatar-rolls-service.ts`.

#### `GET /api/v1/characters/[id]/avatar-rolls`

List the character's rolls, newest first. **Query Parameters**: `limit` (1–200, default 60), `offset`. Each entry carries `fileId`, `rollLinkId`, `albumLinkId` (non-null when the bytes are already in the character's `photos/`), `url`, `generationPrompt`, `generationModel`, `isPortrait`, and `usedInChatCount`.

#### `POST /api/v1/characters/[id]/avatar-rolls/[fileId]?action=save-to-album`

Hard-link the roll's bytes into the character's `photos/` folder. Idempotent: a roll already in the album answers with its existing `linkId` and `alreadyInAlbum: true`.

#### `POST /api/v1/characters/[id]/avatar-rolls/[fileId]?action=set-avatar`

Save to the album (if needed) and point `defaultImageId` at the resulting **album link**, not at the `files` row — post-Phase-3 every avatar pointer is a `doc_mount_file_links.id`.

#### `DELETE /api/v1/characters/[id]/avatar-rolls/[fileId]`

Discard a roll. Scrubs every pointer first — `chats.characterAvatars`, the character's `avatarOverrides`, and a legacy `defaultImageId` naming the `files` row — then drops the roll's own mount link with GC and deletes the cache row. **An album copy of the same bytes is never a casualty**: only the link in the mount the roll's `storageKey` names, and never a `photos/` path, is removed. Answers `{ deleted, blobRemoved, chatsScrubbed, keptInAlbum }`.

---

### Character Wardrobe Pictures

#### `GET /api/v1/characters/[id]/wardrobe-images`

Every GENERATED image file linked to a wardrobe item in the character's wearable pool — own vault, group stores and Quilltap General (no project tier: there is no chat) — archived items included, newest first. Read-only; backed by `lib/wardrobe/gallery-images.ts`. Answers `{ entries, total }`; each entry carries `fileId`, `fileName`, `url`, `thumbnailUrl`, `mimeType`, `fileSizeBytes`, `width`, `height`, `createdAt`, `generationPrompt`, `generationModel`, `itemId`, `itemTitle`, `scope`, `locationLabel` (`Own wardrobe`, `Group · X`, `Shared · Quilltap General`), `itemArchived`, and `isCurrentItemImage`. An archived character answers an empty list; an unknown one 404s.

---

### Inventory (Pascal the Croupier)

One `.json` file per object under a tier's `Inventory/` folder; four tiers, one route factory (`lib/inventory/routes/inventory-route-factory.ts`), whose preamble (config, per-tier labels, resolver, read probe, `?action=folders`, folder writes, error mapping) is shared with the wardrobe's in `lib/mount-index/item-folder-routes.ts`. Item 404s name the tier: `Inventory object`, `Group inventory object`, `Project inventory object`, `General inventory object`. Every object on the wire is **resolved**: an instance carries its archetype's fields where it does not override them, plus `overriddenFields`, `parentMissing`, `parentName` and `origin`. Refusals answer `409` (or `400`) with `details.code`: `ARCHETYPE_IN_USE` (with `dependents` and `holders`), `ARCHIVED_DEPENDENTS` (with `characters`), `NOT_COPYABLE`, `CAP_EXCEEDED` (with `itemId`, `itemName`, `cap`), `INVALID_PARENT`, `KIT_NESTING`, `KIT_STRANDED` (with `itemId`, `kits`: a move that would leave kits naming an object they can no longer reach), `NOT_EQUIPPABLE`, `NOT_GIVABLE` (a hand-over that cannot happen), `INVALID_SHAPE` (400), `NOT_A_PARTICIPANT` (400), `INVALID_SVG` (400). A write to an archived character's vault is `409`.

#### Collection — `/api/v1/characters/[id]/inventory`, `/api/v1/groups/[id]/inventory`, `/api/v1/projects/[id]/inventory`, `/api/v1/inventory` (Quilltap General)

- `GET` — `{ mountPointId, items }`, the tier's objects (`?includeArchived=true` adds archived ones). The character tier's `?shared=true` lists the character's whole reachable pool (own > group > project > General), each tagged with its `origin`; `?projectId=` / `?chatId=` name the project tier.
- `GET ?action=folders` — `{ folders: [{ path, name, itemCount }] }`. A read probe; nothing is provisioned.
- `GET ?action=archetypes` — `{ items }`, the archetypes reachable from this tier (a character's with `?projectId=` / `?chatId=`), for the instantiate picker.
- `POST` — create a standalone object, archetype or kit (`createInventorySchema`: `name`, `title`, `description`, `imageDescription`, `showInAvatar`, `equippedByDefault`, `maxEquipped`, `canCopy`, `isArchetype`, `kind`, `itemIds`, `emoji`, `svg`, `metadata`, `folder`). A kit's members must resolve from this tier, never a kit. `svg` is sanitised (≤ 16 KB). Answers `201 { item }`.
- `POST ?action=instantiate` — `{ archetypeId, folder?, overrides?, projectId?, chatId? }`: a sparse instance of a reachable archetype. Answers `201 { item }`.
- `POST ?action=duplicate` — `{ itemId }` (`duplicateInventorySchema`; a missing `itemId` is a `400`): a copy beside the original, titled "(copy)", keeping its name (kin); `NOT_COPYABLE` when `canCopy` is false.
- `POST ?action=create-folder` / `rename-folder` / `delete-folder` — the wardrobe's folder rules (`{ path }`, `{ path, name }`).
- `POST ?action=move-items` / `copy-items` — `{ itemIds, folder }`; a copy refuses any object with `canCopy: false`.

#### Item — `…/inventory/[itemId]`

- `GET` — `{ item }`. `GET ?action=dependents` — `{ dependents }`, an archetype's instances in every mount (holder, scope, whether the holder is archived).
- `PUT` — `updateInventorySchema` (any field, nothing defaulted; `archived: true` archives and puts the object down in every chat that carries it (`dropCarriedByEveryone`), so a restore does not re-equip it; `imageFileId` must be one of the object's own pictures). On an instance a field set to `null` overrides the archetype with "none".
- `PUT ?action=clear-override` — `{ fields }`: remove an instance's overrides so they inherit again.
- `PUT ?action=detach` — bake the resolved values into the instance and drop its `parentId`.
- `DELETE` — an archetype with dependents is `ARCHETYPE_IN_USE` unless `?force=true`, which bakes every instance first (refused with `ARCHIVED_DEPENDENTS` while an archived character holds one). A deleted object leaves its tier's kits. Answers `{ success, detached }`.

#### `POST /api/v1/inventory?action=move-to-tier` / `?action=copy-to-tier`

Formerly `POST /api/v1/inventory/transfers` with `action` in the body. The old path was removed in 4.14.

`{ itemId, from: { scope, id }, to: { scope, id } }`. A move keeps the id (equipped sets and kits still name it); a copy mints one and is refused when the object's resolved `canCopy` is false. Folder path kept; pictures travel. Answers `{ item }`. A move that another move of the same object beat to the source is taken back and answered `409` with `code: 'MOVED_ELSEWHERE'` (every family's transfer route answers it the same way).

#### `/api/v1/inventory/[itemId]/images?scope=<scope>&id=<containerId>`

The wardrobe item images route's shape — the same `createItemImagesRoute` (`lib/mount-index/item-images-route.ts`), with the Inventory's adapter — over `Inventory/images/<itemId>/` (no `link-image`; `save-to-store` lets out only what the `GET` lists, an instance's inherited pictures included): `GET` (an instance with none of its own lists its archetype's, `inherited: true`), `POST ?action=generate` (subject `imageDescription ?? description ?? name`; log type `INVENTORY_ITEM_IMAGE`), `upload`, `set-current`, `delete-image`, `GET ?action=save-targets`, `POST ?action=save-to-store`.

#### Chat actions

- `GET /api/v1/chats/[id]?action=inventory` — `{ inventory: { [characterId]: { equipped: ResolvedInventoryItem[], kits: { [kitId]: 'all' | 'some' | 'none' } } }, projectId }` for every seated character.
- `POST /api/v1/chats/[id]?action=inventory-equip` / `inventory-unequip` — `{ characterId, ids }` (objects or kits). Equip answers `{ equipped, created, skipped, alreadyEquipped }`; unequip `{ unequipped, notEquipped }`. One Pascal line per call.
- `POST /api/v1/chats/[id]?action=inventory-reset-defaults` — `{ characterId }`: clear the character's entry and re-apply the equipped-by-default set. Answers `{ equipped }`.
- `POST /api/v1/chats/[id]?action=inventory-give` — `{ characterId, itemId, toCharacterId }`: hand one of a seated character's own objects to another seated character. The same give the `inventory_give` tool makes (`giveInventoryItem`, `lib/inventory/give.ts`): the file moves to the receiver's vault with its id, the giver stops carrying it in every chat, and Pascal posts one line. Answers `{ item, recipient: { id, name } }`. Refusals answer `409` with `details.code: 'NOT_GIVABLE'` (not the giver's own, a kit, the giver themselves, an archived or unseated receiver) or `KIT_STRANDED`; an unseated giver is `400 NOT_A_PARTICIPANT`.


---

### Atlas

One `.md` file per entry under a tier's `Atlas/` folder (frontmatter: `id`, `name`, `aliases`, `graphicPrompt`, `imageFileId`, `metadata`, `archivedAt`, timestamps; body: `knowledge`); four tiers, one route factory (`lib/atlas/routes/atlas-route-factory.ts`) on the shared item-route preamble. Item 404s name the tier: `Atlas entry`, `Group atlas entry`, `Project atlas entry`, `General atlas entry`. Every entry on the wire carries its `origin` (`{ scope, id, name }`) and `mountPointId`. Refusals answer with `details.code`: `NAME_TAKEN` (409; a live entry in the tier already has that canonical name, case-insensitively — with `name`, `existingId`), `INVALID_SHAPE` (400). A write to an archived character's vault is `409`. An unknown `?action=` is `400` on every verb.

#### Collection — `/api/v1/characters/[id]/atlas`, `/api/v1/groups/[id]/atlas`, `/api/v1/projects/[id]/atlas`, `/api/v1/atlas` (Quilltap General)

- `GET` — `{ mountPointId, entries }` (`?includeArchived=true` adds archived ones). A read probe; nothing is provisioned.
- `GET ?action=folders` — `{ folders: [{ path, name, itemCount }] }`.
- `GET ?action=overlaps` — `{ overlaps: [{ term, entryId, kind: 'entry' | 'character', otherName, otherOrigin? }] }`: terms this tier's live entries share with another entry reachable from the tier (a character's own pool; a shared tier plus General) or with any workspace character's name or alias. For the editor's notices.
- `POST` — `createAtlasEntrySchema`: `name`, `aliases`, `graphicPrompt`, `knowledge`, `metadata`, `folder`. Aliases are trimmed, de-duplicated case-insensitively and never repeat the name. No length limit on `graphicPrompt` (the editor warns past 200). Answers `201 { entry }`.
- `POST ?action=duplicate` — `{ entryId }`: a copy beside the original named "(copy)", no picture. `201 { entry }`.
- `POST ?action=create-folder` / `rename-folder` / `delete-folder` — the shared folder rules.
- `POST ?action=move-items` / `copy-items` — `{ entryIds, folder }` → `{ entries }`. Copies are named "(copy)" (the name rule).

#### Item — `…/atlas/[entryId]`

- `GET` — `{ entry }`.
- `PUT` — `updateAtlasEntrySchema` (any field, nothing defaulted; `archived` archives; `imageFileId` must be one of the entry's own pictures). A rename or restore into a live name is `NAME_TAKEN`. Answers `{ entry }`.
- `DELETE` — deletes the entry and its pictures. `{ success }`.

#### `POST /api/v1/atlas?action=move-to-tier` / `?action=copy-to-tier`

Formerly `POST /api/v1/atlas/transfers` with `action` in the body. The old path was removed in 4.14.

`{ entryId, from: { scope, id }, to: { scope, id } }`. A move keeps the id, a copy mints one; folder path kept; pictures travel. A live entry of the same name at the destination is `NAME_TAKEN`. Answers `{ entry }`.

#### `POST /api/v1/atlas?action=draft-from-lore` / `GET /api/v1/atlas?action=lore-defaults`

Brahma drafts one entry from the operator's lore (`lib/atlas/routes/lore-draft.ts`, service `lib/services/atlas-lore/atlas-lore.service.ts`). Files nothing: the client hands the draft to the entry editor, which creates through the ordinary collection `POST`.

- `POST …?action=draft-from-lore` — body (`atlasLoreDraftRequestSchema`, strict): `{ subject, details?, searchStores? (default true), connectionProfileId?, target: { scope, id? }, priorDraft?, revision? }` (`priorDraft` and `revision` together or not at all; a `general` target has no id, every other one needs one). Absent `connectionProfileId` → Brahma's profile for the target (`resolveBrahmaConnectionProfileForProject`: the target project's `brahmaConnectionProfileId`, the global inline profile, the default). `404` for a profile not the user's; `400` for a tool-less profile with `searchStores`, or a profile whose key will not resolve. Answers an SSE stream of stream frames (`lib/chat/stream-frames.ts`): `toolsDetected` / `toolResult`, `status` and `reasoning`, then `{ kind: 'agentResult', result: { draft: { name, aliases, graphicPrompt, knowledge }, structured }, provider, modelName, usage, toolsExecuted }` or `{ kind: 'error', message, errorType: 'atlas_lore_draft_failed', details }`. With the stores open the run is the operator surface under an effect ceiling of `read` (search without memories, the read-only `doc_*` tools, the lookup shortcuts, `run_sql`); closed, only `submit_final_response`. Logged as `ATLAS_LORE_DRAFT`.
- `GET …?action=lore-defaults&scope=&id=` — `{ brahmaProfileId }` (null when the user has no profiles).

#### `/api/v1/atlas/[entryId]/images?scope=<scope>&id=<containerId>`

`createItemImagesRoute` over `Atlas/images/<entryId>/`: `GET`, `POST ?action=generate` (subject `graphicPrompt ?? name`; log type `ATLAS_ENTRY_IMAGE`), `upload`, `set-current`, `delete-image`, `GET ?action=save-targets`, `POST ?action=save-to-store`. Pictures are never sent to an image model as references.

#### Chat action

- `GET /api/v1/chats/[id]?action=atlas-mentions` — `{ mentions: [{ messageId, entryId, text, card: { entryId, name, aliases, graphicPrompt, knowledge, origin, imageFileId } }] }`: for each entry of the chat's cast view (present seats' vaults, the cast's groups, the project, General; shadowed by canonical name), the first spoken line or Host `scenario` / `scenario-change` row that names it. Terms a workspace character answers to are excluded.
---

### Disguises

One `.md` file per disguise under a tier's `Disguises/` folder (frontmatter: `id`, `name`, `aliases`, `pronouns`, `age`, `physicalPrompts`, `humanoid`, `outfit`, `imageFileId`, `metadata`, `archivedAt`, timestamps; body headings `## Identity`, `## Description`, `## Physical description`, `## Notes for the wearer`); four tiers, one route factory (`lib/disguises/routes/disguise-route-factory.ts`) on the shared item-route preamble. Every disguise on the wire carries its `origin` and `mountPointId`. Refusals answer with `details.code`: `NAME_TAKEN` (409), `INVALID_SHAPE` (400). Design of record: [features/disguises.md](features/disguises.md).

#### Collection — `/api/v1/characters/[id]/disguises`, `/api/v1/groups/[id]/disguises`, `/api/v1/projects/[id]/disguises`, `/api/v1/disguises` (Quilltap General)

- `GET` — the tier's disguises (`?includeArchived=true`), `?action=folders`. The character collection also answers `?action=reach&projectId=&chatId=` with the wearer's pool (own vault, groups, project, General; not shadowed): `{ characterId, projectId, disguises, unread }`.
- `POST` — create; `?action=duplicate`, `copy-from-character` (`{ characterId, name?, folder? }`), `create-folder`, `rename-folder`, `delete-folder`, `move-items`, `copy-items`; General only: `move-to-tier`, `copy-to-tier`.

#### Item — `…/disguises/[disguiseId]`

- `GET` — one disguise; `?action=held-mail` → `{ letters: [{ id, fromName, sentAt, body }] }` (letters waiting for it).
- `PUT` — any editable field, `archived`, `imageFileId`.
- `DELETE` — the file, its portraits and the letters held for it.
- `POST ?action=discard-held-mail` — `{ ids: string[] | 'all' }`.

#### Portraits — `/api/v1/disguises/[disguiseId]/images`

Through `createItemImagesRoute` (`logType: 'DISGUISE_IMAGE'`).

#### Wearing — `POST /api/v1/chats/[id]?action=disguise`

`{ participantId, op: 'put-on' | 'take-off' | 'change' | 'refresh' | 'set-audience', disguise?: { mountPointId, path }, announce?: 'swap' | 'reveal' | 'none', knownTo?: 'everyone' | participantId[], dress?: boolean, changeBack?: boolean }` → `{ data: { row, hostMessageId, impostorOf, outfitSkipped, mailReleased } }`. Waits for a running turn chain. Refusals `{ error, code }`: `RUN_IN_PROGRESS` (409, an autonomous run is running), `SEAT_NOT_PRESENT`, `CHARACTER_ARCHIVED`, `DISGUISE_NOT_FOUND` (404), `NOT_REACHABLE`, `DISGUISE_ARCHIVED`, `ALREADY_WORN` (409), `NAME_IN_ROOM` (409), `NOT_DISGUISED`, `NO_SOURCE`.

`GET /api/v1/chats/[id]?action=disguise-ledger` → `{ data: { rows, portraitUrls } }`: the chat's ledger rows (operator view) and their portraits resolved.

Arrivals: `POST /api/v1/chats` takes `disguiseSelections`, `?action=add-participant` takes `disguiseSelection`, `?action=merge` takes `disguiseSelections` (`{ characterId, mode: 'none' | 'chosen' | 'previous_chat', disguise?, inOnIt?: 'nobody' | 'everyone' }`); `?action=casting-defaults` answers `disguiseModes` and `previousDisguises`. Compose Mail (`?action=send-mail`) takes `toDisguiseId` in place of `toCharacterId`.

---

### Chats

#### `GET /api/v1/chats`

List all chats for authenticated user.

**Query Parameters**:
- `excludeTagIds` - Comma-separated tag ids to leave out
- `includeAutonomous=true` - Include every autonomous room (otherwise only household / open ones)
- `q` - Only chats whose title contains this text (case-insensitive); used by the Brahma Console's context dialog
- `limit` - Most rows to return

**Response**: `200 OK`

```json
{
  "chats": [
    {
      "id": "chat-uuid",
      "title": "Chat with Alice",
      "characterId": "char-uuid",
      "connectionProfileId": "profile-uuid",
      "participants": [
        {
          "id": "participant-uuid",
          "type": "CHARACTER",
          "characterId": "char-uuid",
          "controlledBy": "llm",
          "connectionProfileId": "profile-uuid"
        }
      ],
      "impersonatingParticipantIds": [],
      "activeTypingParticipantId": null,
      "allLLMPauseTurnCount": 0,
      "tags": [],
      "createdAt": "2025-01-19T10:00:00.000Z",
      "updatedAt": "2025-01-19T12:00:00.000Z"
    }
  ]
}
```

#### `POST /api/v1/chats`

Cast a new chat. Casting is quick and calls no model: the server validates the request, resolves every default once (`resolveCastingDefaults`), resolves the scenario, creates the row and its seats, applies the requested Concierge state and — for a continuation — replays the source chat's history, then answers `201 { chat }` with `chat.openingState: 'pending'`. The **opening** (dressing and packing in the Green Room, the staff's posts, the greeting) runs afterwards, when the Salon opens the chat (`POST /api/v1/chats/[id]/messages` with `{ continueMode: true, opening: true }`), when an autonomous room's run starts, or on `POST /api/v1/chats/[id]?action=open`. See `lib/chat/opening/`.

**Request Body** (only `participants` is required; every other key the client did not change is simply left out):

```json
{
  "participants": [
    { "type": "CHARACTER", "characterId": "char-uuid", "connectionProfileId": "profile-uuid", "controlledBy": "llm" },
    { "type": "CHARACTER", "characterId": "user-char-uuid", "controlledBy": "user" }
  ],
  "projectId": "project-uuid",
  "outfitSelections": [{ "characterId": "char-uuid", "mode": "llm_choose" }]
}
```

**Note**: an absent key means "use the default"; `GET /api/v1/chats?action=casting-defaults` (below) shows what each default would be. The server names the chat from its LLM cast unless `title` is sent.

**Note**: each participant object is **strict** — an unknown key is a `400`. The per-seat `imageProfileId` (documented "ignored" before 4.13, but consulted) is gone; the chat's image profile is `imageProfileId` on the body, else the project's default, else the primary character's `defaultImageProfileId`.

**Note**: the scenario keys (`scenario`, `scenarioRef`, `scenarioId`, `projectScenarioPath`, `groupScenarioPath` + `groupScenarioGroupId`, `generalScenarioPath`) are **one override**. Send any of them and exactly what was sent is used (an empty `scenario` alone means "no scenario"); send none and the default applies — the single LLM character's default scenario, else the project's, else Quilltap General's.

**Note**: `outfitSelections` is optional. A seat it does not name arrives in the one default mode: `previous_chat` when a continuation's source chat has an outfit for the character, else `llm_choose` for an LLM-controlled character with `canChooseOutfit`, else `default` (`defaultOutfitMode`, `lib/chat/opening/arrival.ts`). The choices are kept on the row (`openingPlan`) until the opening dresses everyone.

**Note**: `roleplayTemplateId` is optional and tri-state. Omit the key to fall back to the default chain (project default > user/global default > none). Send a template UUID to force that template, or send an explicit `null` for "no template" — both beat the defaults. A UUID that doesn't resolve returns `400 Roleplay template not found`.

**Note**: `conciergeState` is optional — `'moderated' | 'unmoderated' | 'locked'`, the same wire enum as the sidebar's `PUT /api/v1/chats/[id]`. Omitted, it defaults to the user's `conciergeSettings.newChatsStartAs` (when the Concierge is on duty). `'moderated'` leaves the chat Moderated (no write, no announcement). Any other value is applied through the one transition chokepoint, `applyConciergeFlip`, while the chat is cast — before the opening's staff posts and greeting — so the greeting is composed under the chosen state (it is an ordinary turn, so an Unmoderated chat's greeting goes to the uncensored desk and a Locked chat's is never rerouted). A value outside the three is a `400` validation error. The `201` response's `chat` carries `conciergeMode` / `conciergeModeSetBy` / `conciergeModeReason` as they stand after the state is applied.

**Note**: `progressId` is gone (4.13): the Green Room narrates inside the Salon, over the chat's own stream.

To create an autonomous room, include `chatType: "autonomous"` and autonomous-room fields:

```json
{
  "characterId": "char-uuid",
  "connectionProfileId": "profile-uuid",
  "chatType": "autonomous",
  "scheduleCron": "0 2 * * *",
  "scheduleFreshnessWindowMs": 43200000,
  "budgetMaxTurns": 50,
  "budgetMaxTokens": 500000,
  "budgetMaxWallClockMs": null,
  "budgetEstimatedSpendCapUSD": null,
  "budgetExcludeCacheHits": true,
  "runVisibility": "owner_only",
  "runDestructiveToolsAllowed": false
}
```

#### `POST /api/v1/chats?action=import`

Import a SillyTavern chat (JSONL format).

**Request Body**:

```json
{
  "chatData": {
    "messages": [],
    "chat_metadata": {},
    "character_name": "Alice",
    "user_name": "User",
    "create_date": 1234567890
  },
  "mappings": [],
  "defaultConnectionProfileId": "profile-uuid",
  "triggerTitleGeneration": true,
  "createMemories": false
}
```

#### `GET /api/v1/chats?action=casting-defaults`

The defaults a prospective cast would get — what the New Chat dialog shows before the operator changes anything. Casting resolves the same way, so what the form shows is what the chat gets.

**Query**: `characterIds` (comma-separated, required), `userCharacterIds` (comma-separated subset the operator plays), `projectId`, `continuationFromChatId`, `chatType` (`salon` | `autonomous`).

**Response**: `{ defaults: { title, timestampConfig, imageProfileId, roleplayTemplateId, avatarGenerationEnabled, toolDefaults, documentEditingMode, conciergeState, scenario, outfitModes, previousOutfits } }` — `scenario` is `{ kind: 'custom' } | { kind: 'character', scenarioId } | { kind: 'project', path } | { kind: 'general', path }`; `outfitModes` maps each character id to its default outfit mode; `previousOutfits` is a continuation's source-chat outfit summary (the `?action=outfit-summary` shape), else `null`. An unknown character, project or source chat is a `404`.

The chat-creation progress route (`GET /api/v1/chats/creation-progress`) was removed in 4.13.

#### `GET /api/v1/chats/[id]`

Get a chat with full message history. The read writes nothing: the housekeeping it used to do (re-enqueue embeddings for conversation chunks that lost theirs, close terminal sessions a restart orphaned, announce mail to the operator's own characters) is `POST ?action=visit` (`actions/visit.ts`), which the Salon posts before each full read. The response includes `chatType` (e.g. `"standard"`, `"autonomous"`), `openingState` (`'pending' | 'running' | 'done'` — the Salon opens a chat that is not `'done'`; list payloads carry it too), and the chat's Concierge posture, derived server-side: `conciergeState` (`'moderated' | 'unmoderated' | 'locked'`), `conciergeSetBy` (`'operator' | 'concierge' | null`), `conciergeReason` (`'manual' | 'refusals' | 'classifier' | 'migration' | null`) and `conciergeRefusalCount` (the refusal ledger's count). `isDangerousChat` and `dangerCategories` remain as the classifier's telemetry; the legacy `conciergeOverride` is not returned.

#### `PUT /api/v1/chats/[id]`

Update chat metadata. `conciergeState` (`'moderated' | 'unmoderated' | 'locked'`) changes the chat's Concierge posture through `applyConciergeFlip`, which writes the state and provenance and posts the Concierge's announcement; it is a no-op when nothing would change, and silently re-attributes an Unmoderated chat to the operator when the operator confirms the Concierge's switch. The retired four-state values are a `400`.

The body is `{ chat?, updateParticipant?, addParticipant?, removeParticipantId?, roleplayTemplateId?, imageProfileId?, conciergeState?, turnMode? }`, validated by the strict `chatUpdateRequestSchema`: any other top-level key is a `400`. Chat fields (`title`, `alertCharactersOfLanternImages`, `timelineMode`, `webSearchProviderName` — the chat's `search_web` provider, a search plugin's `providerName`, `null` to inherit; a name no installed search plugin has is a `400` — the layout fields, …) go under `chat`; sent at the top level they used to be stripped silently (#176). The top-level `roleplayTemplateId` and `imageProfileId` check that the row exists (`404` otherwise). Client code writes through `patchChat` / `putChatUpdate` (`lib/chat/patch-chat.ts`), or `usePatchChat` in a component.

#### `DELETE /api/v1/chats/[id]`

Delete a chat (cascades to messages).

#### `GET /api/v1/chats/[id]?action=export`

Export chat as SillyTavern JSONL format.

#### `GET /api/v1/chats/[id]?action=export-markdown`

Export the chat as a single deterministic Markdown transcript (`text/markdown`, served as an attachment named after the chat title). The readable record of the conversation: the opening scenario, participant and user messages (active swipe only), Pascal roll announcements, Carina/Brahma answers, user-authored announcements, and the Host's continuation/merge notices. Each message renders under a `## Speaker — timestamp` heading, with timestamps on the chat's own clock (fictional time when configured, in the chat's resolved timezone and format). Excludes SYSTEM/TOOL messages, Staff housekeeping chatter, and anything sent to LLMs as prompts.

#### `GET /api/v1/chats/[id]?action=cost`

The chat's usage totals and estimated cost. The totals count every provider call made for the chat — turns and their tool round-trips, failover attempts, regenerations, memory, titles, summaries, the classifier — accounted per call by `accountLLMCall` (`lib/services/usage-accounting.service.ts`). `promptTokens` is uncached input; cache reads and writes are separate, and `totalTokens` is all four. The cost prices cache tokens at the model's cache rates (the input rate when none is published).

**Query**: `detailed=true` adds `messageBreakdown` / `systemEventBreakdown` (per-message figures as stored on the messages; their own sum, not the chat totals).

**Response**: `200 OK`

```json
{
  "totalTokens": 412000,
  "promptTokens": 30000,
  "completionTokens": 10000,
  "cacheReadTokens": 360000,
  "cacheWriteTokens": 12000,
  "estimatedCostUSD": 0.41,
  "priceSource": "registry"
}
```

#### `POST /api/v1/chats/[id]?action=regenerate-title`

Regenerate chat title using AI.

#### `POST /api/v1/chats/[id]?action=rebuild-summary`

Discard the chat's running context summary and let the ordinary fold cadence rebuild it from turn 1. The operator's remedy for a summary that has gone wrong — most notably a speaker name the fold model invented and then carried forward (bug 161).

**Request Body**: none.

**Response**: `200 OK` — `{ "success": true, "jobId": "job-uuid" }`

**Notes**:

- Clears `contextSummary`, `summaryAnchorMessageIds` and `lastSummaryTurn` in a single update, then enqueues one `CONTEXT_SUMMARY` job with `forceRegenerate: false`.
- `lastFullRebuildTurn` is deliberately **not** cleared. Zeroing it would put the next gate evaluation over `T_HARD_TURN_THRESHOLD` on any chat past turn 50 and route the rebuild into the single-shot `forceRegenerate` path, which puts every turn up to the tail floor into one request and will not fit a cheap model's window on a long chat.
- The cheap-LLM profile is resolved the same way `regenerate-title` resolves it: the first `CHARACTER` participant's `connectionProfileId` when it names an available profile, otherwise the first available profile. `400` when the user has none.
- Returns `409` on an autonomous room whose `runState` is `running` — its own turn loop owns the summary cadence; pause the room first.
- Publishes `publishRealtime('chats', chatId)` so the Salon's summary panel re-reads.
- The summary is empty from the moment this returns until the fold cadence has caught back up, in `FOLD_TURN_BATCH` steps. The transcript is untouched.

#### `POST /api/v1/chats/[id]?action=add-tag`

Add a tag to a chat.

**Request Body**:

```json
{
  "tagId": "tag-uuid"
}
```

#### `POST /api/v1/chats/[id]?action=remove-tag`

Remove a tag from a chat.

**Request Body**:

```json
{
  "tagId": "tag-uuid"
}
```

#### `POST /api/v1/chats/[id]?action=open`

Open a chat that was cast but not yet opened, for a caller that is not the Salon (the CLI, a script). Runs the same opening the Salon runs — Green Room, staff posts, and for a Salon chat the greeting as a turn — draining the stream server-side, and answers `{ openingState }` once it is done. A chat already opened answers at once.

#### `POST /api/v1/chats/[id]/messages` with `{ "continueMode": true, "opening": true }`

The Salon's opening stream. The server walks the opening's phases (`OPENING_PHASES`, resuming after the last recorded `openingPhase`), narrating each as a `greenRoom` stream frame — `{ kind: 'greenRoom', greenRoom: { event: 'phase' | 'status' | 'log' | 'wardrobeStart' | 'wardrobeResult' | 'inventory' | 'done', … } }` — and for a Salon chat ends with the greeting as an ordinary continue-mode turn (`purpose: 'opening'`; `turnStart` / `content` / `done`), then one `chainComplete`. It runs under the chat's turn-control handle: the Salon's Stop skips the greeting and the chat is marked opened; a send made meanwhile waits for it. A chat already opened answers with a bare `chainComplete`.

An ordinary send to a chat that was never opened (still `'pending'`, or `'running'` from a broken-off attempt) runs the opening first on the send's own stream — the same `greenRoom` frames, **without** the greeting, since the operator's line is the first one — then the turn (`openBeforeSend`, `lib/services/chat-message/open-before-send.ts`; #185). An autonomous room is left to its run start.

#### `POST /api/v1/chats/[id]?action=add-participant`

Add a character to the chat.

**Request Body**:

```json
{
  "type": "CHARACTER",
  "characterId": "char-uuid",
  "connectionProfileId": "profile-uuid",
  "controlledBy": "llm",
  "hasHistoryAccess": false,
  "joinScenario": "Optional entrance description",
  "outfitSelection": {
    "characterId": "char-uuid",
    "mode": "default"
  }
}
```

**Notes**:

- `controlledBy` accepts `"llm"` (default) or `"user"` (a seat the human owns and types for directly). `connectionProfileId` is required for LLM control and ignored for user control. Note this is durable seat **ownership** and is distinct from impersonation, which overlays a seat via `impersonatingParticipantIds` without changing `controlledBy` (see `action=impersonate`).
- `hasHistoryAccess` (default `false`) controls whether the new participant sees messages from before they joined.
- `joinScenario` is optional context describing how the character entered; surfaced as a Host announcement targeted at the new participant when `hasHistoryAccess` is false.
- `outfitSelection` is optional. Modes: `default`, `manual` (provide a `slots` object, and optionally `wornBundleIds` — the outfits the composer dissolved into those slots, so the wear ledger credits them), `llm_choose` (cheap LLM picks), `none` (start undressed). Omitting it on a fresh add applies the one default rule (`llm_choose` for an LLM-controlled `canChooseOutfit` character, else `default`); on reactivation of a previously-removed participant, omitting it preserves their previous outfit.
- The seat arrives through `seatArrival` (`lib/chat/opening/arrival.ts`), exactly as an opener does: outfit → inventory → identity stack → Host welcome → Aurora's opening-outfit whisper → avatar refresh (when the chat generates avatars).
- `narrate` (optional, `true`): the seat is created at once and the response is `text/event-stream` — the Green Room's `greenRoom` frames while the character is dressed, packed and announced, ending with `{ greenRoom: { event: 'done' } }`. Validation errors still answer JSON. Without it the action answers `{ participant, chat }` once the arrival is complete.
- `mode: "llm_choose"` consults a cheap LLM per character. Consults for all characters in one request run concurrently; each is bounded by a 60s timeout. The model may return `"deliberate": true` alongside empty slots to dress the character in nothing on purpose; an all-empty response *without* that flag, a failure, or a timeout falls back to `default`.
- `mode: "default"` resolves across **all three wardrobe tiers** — the character's own vault, the project stores linked to the chat's project, and Quilltap General. Items marked `isDefault` in any tier are equipped and **layer** in the same slot (ordered by `createdAt` ascending). Tiers are merged before the `isDefault` filter, so a character's own copy of a shared item shadows it by id: a personal `isDefault: false` override means the shared default is not worn. `llm_choose` draws its candidate list from that same merged pool.

#### `POST /api/v1/chats/[id]?action=update-participant`

Update a participant's settings.

**Request Body**:

```json
{
  "participantId": "participant-uuid",
  "connectionProfileId": "profile-uuid",
  "imageProfileId": "image-profile-uuid",
  "embeddingProfileId": "embedding-profile-uuid"
}
```

#### `POST /api/v1/chats/[id]?action=remove-participant`

Remove a participant from the chat.

**Request Body**:

```json
{
  "participantId": "participant-uuid"
}
```

#### `POST /api/v1/chats/[id]?action=rebuild-system-prompt`

Force-rebuild one participant's cached identity stack (the system-prompt prefix), to pick up character edits the compiler does not auto-invalidate. Backs the Participants sidebar's "Rebuild system prompt" button.

**Request Body**: `{ "participantId": "participant-uuid" }`

**Response**: `200 OK` — `{ ok: true, chat }` (the refreshed chat). `400` without `participantId`, or for a participant that is not an LLM-controlled `CHARACTER`; `404` for an unknown chat or participant; `500` if compilation fails.

#### `POST /api/v1/chats/[id]?action=merge-conversation`

Fold another conversation's characters and summary into **this** chat (the inverse of "Continue Elsewhere"). `[id]` is the merge target.

**Request Body**:

```json
{
  "sourceChatId": "source-chat-uuid",
  "characterIds": ["char-uuid"],
  "outfitSelections": [
    { "characterId": "char-uuid", "mode": "previous_chat" }
  ]
}
```

**Notes**:

- Adds the source chat's present characters that aren't already in the target as **LLM-controlled** participants (a source user-controlled character is converted to LLM-driven; the target keeps its own user character). Characters already present are excluded server-side.
- `characterIds` is an optional allowlist gating exactly which source characters come across (still minus any already present). Omitted → every eligible source character merges. An explicit empty array returns `400` ("select at least one").
- `outfitSelections` is optional and mirrors `add-participant`'s `outfitSelection` modes per character; omitted characters default to `previous_chat` (carry their worn outfit forward from the source chat).
- Posts a Host recap (`systemKind: "merge-from"`) at the tail of the target carrying the source's summary and a link back, plus a back-link (`systemKind: "merge-to"`) in the source chat. Existing turns are **not** replayed and the target's turn state is untouched.
- Returns `400` when `sourceChatId` equals `[id]` or when every source character is already present (no side effects in the latter case).

#### `POST /api/v1/chats/[id]?action=scenario`

Change (or clear) the chat's scenario mid-conversation. Fields mirror the create payload one-for-one and resolve through the same precedence chain (`lib/chat/scenario-selection.ts`): `scenarioRef` > character `scenarioId` > `projectScenarioPath` > `groupScenarioPath` > `generalScenarioPath`, with free-text `scenario` layered beneath whatever resolves. Every kind is turned into a `{ mountPointId, path }` ref and read through the scenario location (`lib/scenarios/location.ts`).

**Request Body** (every field optional; an empty body clears the scenario):

```json
{
  "scenario": "free-text notes",
  "scenarioRef": { "mountPointId": "store-uuid", "path": "Scenarios/reading-room.md" },
  "reload": true,
  "scenarioId": "character-scenario-uuid",
  "projectScenarioPath": "Scenarios/bridge.md",
  "groupScenarioPath": "Scenarios/parlour.md",
  "groupScenarioGroupId": "group-uuid",
  "generalScenarioPath": "Scenarios/Good Morning.md"
}
```

**Response**: `{ "scenarioText": string | null, "changed": boolean, "message": string }`

**Notes**:

- `projectScenarioPath` resolves against the chat's own `projectId` (not a client-supplied one). A `scenarioId` is resolved against whichever active participant character owns it; a character whose vault is unavailable is skipped rather than failing the request.
- `scenarioRef` names a scenario anywhere: a character vault, a project's or group's official store, or Quilltap General. A ref whose path leaves `Scenarios/` or whose mount is none of those four kinds is a **400**; one whose file has gone missing fails soft like the other kinds. "Reload from source" in the Salon is this action with `{ scenarioRef: <the chat's source>, scenario: <its notes>, reload: true }`.
- **An ordinary save keeps the scene the chat has.** When the request resolves to the chat's own source file and that file has been revised since it was picked, the chat's stored preset body is kept (recovered from `scenarioText` minus the old notes and verified against `scenarioSource.bodySha256`), with the request's notes beneath it. Only `reload: true` takes the revised copy. If the stored body no longer matches its hash, the file's current text is used.
- Every legacy kind fails soft — an unresolvable pointer logs a warning and falls through to the next tier.
- The chat stores the recipe: `scenarioText` (what the prompt reads), `scenarioSource` (`{ mountPointId, path, bodySha256 }` — the file and the SHA-256 of its body as resolved; null for a custom scene) and `scenarioNotes` (the free text). All three are written together, here and at chat creation only.
- On an actual change: rewrites `chat.scenarioText` (with its source and notes), calls `compileAllIdentityStacks` (the scene is baked into `{{scenario}}` in each precompiled stack), and posts a Host announcement with `systemKind: "scenario-change"`, worded as a revision. A blank result retires the scene with a matching notice. A stack-recompile failure is logged and non-fatal — the read-through fallback covers it.
- Resolving to the recipe already stored (text, source and notes) is a no-op: no write, no recompile, no announcement, and `changed: false`. A change of source or notes that leaves the text identical is written but neither recompiles nor announces.

#### `GET /api/v1/chats/[id]?action=scenario-source`

Where the chat's scene came from. Query key `queryKeys.chats.scenarioSource(chatId)`, refreshed by the `chats` realtime topic.

**Response**: `{ source, owner, scenarioName, scenarioId, exists, changed, notes }` — `source` is the stored `scenarioSource` (null for a custom scene or a chat from before sources were recorded); `owner` is `{ scope, id, name }` of the store's owner; `exists` is false when the file (or its owner) is gone; `changed` is true when the file's current body no longer hashes to `source.bodySha256`; `scenarioId` is the path-derived id when the source is a character scenario.
- The chat-start `systemKind: "scenario"` message is **not** removed or rewritten.
- `updateChatSchema` (`PUT /api/v1/chats/[id]`) deliberately does **not** expose `scenarioText`; a bare field update would skip the recompile and the announcement.

#### `GET /api/v1/chats/[id]?action=absent-mentions`

Absent workspace characters named in the chat, for the Salon's name chips and the chat sidebar's Concepts Named card (`lib/chat/absent-mentions.ts`). Query key `queryKeys.chats.absentMentions(chatId)`, refreshed by the `chats` realtime topic.

**Response**: `{ mentions: [{ messageId, characterId, text, longer?, card: { name, aliases, pronouns, body }, avatarUrl }] }` — one entry per absent character: the first spoken message (no Staff messages) that names them, the name or alias exactly as written there (case-sensitive, letter-bounded), and their card. Names are read through the name roster (`lib/chat/name-roster.ts`) over every workspace character and every seat in the room, so a name is one person's: the longest name at each place wins, a name outranks an alias, someone in the room outranks someone absent, a live character outranks an archived one, and a name two people are still tied for gets no chip. `longer` (present only when not empty) lists the longer names on the roster that hold `text` inside them ("Marie Red Cloud" for "Marie"); the client skips an occurrence of `text` inside one of them when it places the chip. `card` is `offSceneCardFields`, the same particulars the model gets in the referent ledger; `pronouns` is `subject/object/possessive` or null; `body` is identity, else description, with `{{char}}` / `{{user}}` bound. `avatarUrl` is the character's current portrait (`defaultImageId` through `resolveCharacterAvatar`) or null, for the sidebar; it is not part of the card.
- "Absent" is `presenceOf`: not seated (removed seats count as absent), and not the operator's unseated persona where the operator speaks without a seat.

#### `POST /api/v1/chats/[id]?action=bulk-reattribute`

Re-attribute multiple messages from one participant to another in a single operation. All memories associated with the affected messages are permanently deleted.

**Request Body**:

```json
{
  "sourceParticipantId": "participant-uuid" | null,  // null = unassigned messages
  "targetParticipantId": "participant-uuid",
  "roleFilter": "ASSISTANT" | "USER" | "both"  // Default: "both"
}
```

**Response**: `200 OK`

```json
{
  "success": true,
  "messagesUpdated": 42,
  "memoriesDeleted": 7
}
```

#### `POST /api/v1/chats/[id]?action=stop-turn`

Hard-stop the chat's open Salon stream(s) (`lib/chat/turn-control.ts`). A room with a rotation (not autonomous) is set `isPaused: true` first, so the chain's next decision reads it. The stream then stops listening to the provider, keeps the prose that had streamed as the character's reply (tools already run are kept; reasoning is dropped), and closes with `chainComplete` reason `stopped`. The response comes back once the stream has settled, or after 15 s.

**Request Body**: none.

**Response**: `200 OK`

```json
{ "stopped": 1, "settled": true, "paused": true }
```

`stopped: 0` means no stream was open in this process.

#### Storyteller mode

A chat whose `turnMode` is `'turns'` chains its ordinary rotation only until the cycle closes (every present character seat has spoken or passed once), then ends the stream with `chainComplete` reason `turn_complete` (`paused: false`) after queueing memory extraction; the operator's next post, or a continue-mode send, runs the next cycle.

A chat whose `turnMode` is `'storyteller'` (set with `PUT /api/v1/chats/[id]` and a top-level `"turnMode": "rotation" | "turns" | "storyteller"` beside `chat`; it is patch-only and written by `ChatsRepository.setTurnMode`, and leaving storyteller mode closes any open round) opens a **round** on every public operator post, instead of drawing a reply. The ordinary send (`POST /api/v1/messages?chatId=`) records the post and then streams the round: a `storytellerRound` frame (the board), one `storytellerBid` frame per seat as each bid lands, `roundOpen { roundId }`, and `chainComplete` reason `round_open`. Bids still out after 45 s land on the round row and reach the board through the `storytellerRounds` realtime topic. A whisper or an `@Name:` query opens no round; a continue-mode send (Nudge) runs one turn with no chain. `chats.storytellerInviteFilter` (boolean, on the `chat` object) weights invitations by talkativeness.

##### `GET /api/v1/chats/[id]?action=storyteller-round`

The chat's open or running round, else its latest closed one (the board's summary line): `{ "round": StorytellerRound | null }`. A closed round's `bids` are empty.

##### `POST /api/v1/chats/[id]?action=storyteller-run`

Run the operator's selection. **Request Body**: `{ "roundId": "...", "participantIds": ["..."], "order": "sequential" | "simultaneous", "keepOrder": boolean }` (`order` defaults to `sequential`). The chosen seats run in the turn manager's rotation order unless `keepOrder` is `true`, in which case they run in `participantIds` order (the operator dragged the board's cards into place); this also orders an all-at-once round's Act / Destroy tail. Only seats whose bid status is `bid` may be chosen, and a `destroy`-tier bid only on its own (`400`); a round that is no longer open answers `409`. The response is an SSE stream in the chain dialect: `turnStart` (chainDepth ≥ 1) before each sequential speaker, the turn's own events, `turnComplete`, and one `chainComplete` (`user_turn`, `yielded`, or `stopped` with `paused: true`). With `simultaneous`, Simple and Lookup turns run concurrently (at most 4 per connection profile) and every frame they write carries `seat: { participantId, concurrent: true }`; Act and Destroy turns follow one at a time. Each turn runs under its bid's effect ceiling and stores the bid on its reply (`chat_messages.storytellerBid`).

##### `POST /api/v1/chats/[id]?action=storyteller-ask`

"Ask anyway": one late bid for a seat on an open round (kept quiet, or failed). **Request Body**: `{ "roundId": "...", "participantId": "..." }`. **Response**: `{ "bid": StorytellerBid }`.

##### `POST /api/v1/chats/[id]?action=storyteller-lie`

"Let it lie": close an open round with nobody chosen. **Request Body**: `{ "roundId": "..." }`. **Response**: `{ "closed": true }`.

#### `POST /api/v1/chats/[id]?action=raise-hand`

Raise (or lower) the operator's hand on the chat's open Salon stream. The next LLM turn built afterwards is asked, in a trailing Turn note, whether to `[YIELD]`; the stream reports the answer with a `handAnswered` SSE event, and a yield closes the chain with `chainComplete` reason `yielded` (not paused).

**Request Body**:

```json
{ "raised": true }
```

`raised` defaults to `true`.

**Response**: `200 OK`

```json
{ "raised": true, "active": true }
```

`active: false` means no stream was open, so the floor is already the operator's.

#### `POST /api/v1/chats/[id]?action=turn-nudge` / `turn-queue` / `turn-dequeue` / `turn-skip-user` / `turn-query`

Update turn state for multi-character chat (`{ participantId }`), or query the next speaker (`turn-query`, no body). `turn-query` stays a `POST`: answering it redraws and stores a spent rotation. Formerly one `POST ?action=turn` with `action: 'nudge' | 'queue' | 'dequeue' | 'query' | 'skipUserTurn'` in the body, which still answers for one release.

**Request Body** (for `nudge`, `queue`, `dequeue`):

```json
{
  "action": "nudge" | "queue" | "dequeue",
  "participantId": "participant-uuid"
}
```

**Request Body** (for `query` — read-only, does not modify state):

```json
{
  "action": "query"
}
```

**Response**: `200 OK`

```json
{
  "success": true,
  "action": "queue",
  "turn": {
    "nextSpeakerId": "participant-uuid" | null,
    "nextSpeakerName": "Alice" | null,
    "nextSpeakerControlledBy": "llm" | "user" | null,
    "reason": "queue" | "weighted_selection" | "only_character" | "user_turn" | "cycle_complete",
    "explanation": "Selected from queue",
    "cycleComplete": false,
    "isUsersTurn": false
  },
  "state": {
    "queue": ["participant-uuid-1", "participant-uuid-2"]
  },
  "participant": {
    "id": "participant-uuid",
    "name": "Alice",
    "queuePosition": 1
  }
}
```

---

### Impersonation

Impersonation allows users to take control of LLM-controlled characters mid-chat.

#### `POST /api/v1/chats/[id]?action=impersonate`

Start impersonating a character in the chat.

**Request Body**:

```json
{
  "participantId": "participant-uuid"
}
```

**Response**: `200 OK`

Returns updated chat metadata with `impersonatingParticipantIds` including the new participant. Impersonation is an **overlay**, not an ownership change: the participant's durable `controlledBy` (and its connection profile) are left untouched. Recording the id in `impersonatingParticipantIds` — and pointing `activeTypingParticipantId` at it — is the whole state change. The attribution and turn-taking resolvers treat an impersonated seat as user-driven from that overlay (so the operator's messages are attributed to the character and it drops out of the LLM responder rotation) without the column ever moving.

#### `DELETE /api/v1/chats/[id]?action=stop-impersonate`

Stop impersonating a character. (Uses the `DELETE` verb — the impersonation seat is being torn down.)

**Request Body**:

```json
{
  "participantId": "participant-uuid",
  "newConnectionProfileId": "profile-uuid"
}
```

Clearing the impersonation is the whole action — because the overlay never disturbed the seat, there is nothing to restore. `newConnectionProfileId` is optional and independent: supplying it is a **deliberate seat reassignment** (offered by the client when the character has no default connection profile, so a seat that goes back to LLM control isn't left unable to answer). It sets `connectionProfileId` only; `controlledBy` is never written by either path.

#### `POST /api/v1/chats/[id]?action=set-active-speaker`

Set the active speaker when impersonating multiple characters.

**Request Body**:

```json
{
  "participantId": "participant-uuid"
}
```

---

### Chat Avatars

#### `GET /api/v1/chats/[id]?action=get-avatars`

Get all avatar overrides for characters in this chat.

**Response**: `200 OK`

```json
{
  "data": [
    {
      "chatId": "chat-uuid",
      "characterId": "char-uuid",
      "imageId": "file-uuid",
      "character": { "id": "char-uuid", "name": "Alice" },
      "image": { "id": "file-uuid", "filepath": "/api/v1/files/file-uuid", "url": null }
    }
  ]
}
```

#### `GET /api/v1/chats/[id]?action=avatar-timeline`

Each character's dated avatars in this chat, images resolved. The Salon draws every bubble with the avatar in force when it was written (`avatarAt`, `lib/chat/salon-avatar.ts`). Empty for a chat that has not bound an avatar since the timeline was introduced.

**Response**: `200 OK`

```json
{
  "data": [
    {
      "characterId": "char-uuid",
      "effectiveAt": "1970-01-01T00:00:00.000Z",
      "imageId": null,
      "imageUrl": "/api/v1/mount-points/mp-uuid/blobs/images/avatar.webp",
      "ownAvatar": true,
      "source": "baseline",
      "missing": false
    },
    {
      "characterId": "char-uuid",
      "effectiveAt": "2026-11-06T11:00:00.000Z",
      "imageId": "link-uuid",
      "imageUrl": "/api/v1/mount-points/mp-uuid/blobs/photos/avatar-2.webp",
      "ownAvatar": false,
      "source": "generated",
      "missing": false
    }
  ]
}
```

#### `POST /api/v1/chats/[id]?action=set-avatar`

Set avatar override for a character in a chat.

**Request Body**:

```json
{
  "characterId": "char-uuid",
  "imageId": "file-uuid"
}
```

#### `POST /api/v1/chats/[id]?action=remove-avatar`

Remove avatar override for a character in a chat.

**Request Body**:

```json
{
  "characterId": "char-uuid"
}
```

#### `POST /api/v1/chats/[id]?action=toggle-avatar-generation`

Toggle per-conversation AI avatar generation. When enabling, queues generation for all LLM characters.

**Response**: `200 OK`

```json
{
  "avatarGenerationEnabled": true
}
```

#### `POST /api/v1/chats/[id]?action=regenerate-avatar`

Queue avatar regeneration for a specific character in this chat.

**Request Body**:

```json
{
  "characterId": "char-uuid"
}
```

**Response**: `200 OK`

```json
{
  "message": "Avatar regeneration queued",
  "queued": true
}
```

---

### Chat State

#### `GET /api/v1/chats/[id]?action=get-state`

Get the merged **four-tier cascade** state (chat → project → group → general; narrower tiers win). The group tier uses the **participants-union** scope — the union across the chat's active character participants (`type === 'CHARACTER' && status !== 'removed'`) — and only merges when exactly one group applies.

**Response**: `200 OK`

```json
{
  "success": true,
  "state": {},
  "chatState": {},
  "projectState": {},
  "groupState": {},
  "generalState": {},
  "groupTier": { "status": "single", "candidates": [{ "id": "group-uuid", "name": "Alpha" }], "appliedGroupId": "group-uuid" },
  "projectId": "project-uuid"
}
```

`projectState`, `groupState`, and `generalState` are **omitted when empty** (the "undefined when empty" convention). `groupTier.status` is `none` (no groups), `single` (exactly one — merged, `appliedGroupId` set), or `ambiguous` (two or more — the tier is skipped from the merged view and must be edited per group).

#### `PUT /api/v1/chats/[id]?action=set-state`

Replace the entire **chat-tier** state only.

**Request Body**:

```json
{
  "state": { "hp": 100, "gold": 50 }
}
```

#### `DELETE /api/v1/chats/[id]?action=reset-state`

Reset chat state to empty object. Returns previous state.

---

### Group State

Groups are instance-global (existence-only check, no ownership). `handleGetState` returns the group's own state with no parent tier — the cascade merge happens on the chat get-state route.

#### `GET /api/v1/groups/[id]?action=get-state`

Get a single group's own state.

**Response**: `200 OK`

```json
{ "success": true, "state": {} }
```

#### `PUT /api/v1/groups/[id]?action=set-state`

Replace the group's entire state. Body `{ "state": { ... } }`.

#### `DELETE /api/v1/groups/[id]?action=reset-state`

Reset the group's state to `{}`. Returns `{ "success": true, "previousState": { ... } }`.

---

### General State (instance-wide)

The bottom tier of the state cascade. No entity row — it lives as a `state.json` document at the root of the singleton "Quilltap General" mount (`instance_settings.generalMountPointId`), seeded idempotently at startup.

#### `GET /api/v1/settings/general-state`

Read instance-wide general state. Returns `{ "success": true, "state": {} }` (empty `{}` when the mount is not yet provisioned).

#### `PUT /api/v1/settings/general-state`

Replace general state. Body `{ "state": { ... } }` (validated by `stateBodySchema`).

#### `DELETE /api/v1/settings/general-state`

Reset general state to `{}`. Returns `{ "success": true, "previousState": { ... } }`.

---

### Chat Wardrobe & Outfits

#### `GET /api/v1/chats/[id]?action=outfit`

Get full equipped outfit state for all characters in this chat.

Every slot is an **array** of wardrobe item ids (empty when nothing is worn there) — slots layer, so a t-shirt under a sweater is two ids in `top`. `EquippedSlotsSchema` in `lib/schemas/wardrobe.types.ts` is the source of truth. A composite is stored as its own id and expanded to its components only at read time. `hair` holds a hairdo rather than clothing: it sits out of the nudity/undress semantics, and an empty `hair` is not reported anywhere (see `WARDROBE_SLOT_META`).

**Response**: `200 OK`

```json
{
  "equippedOutfit": {
    "char-uuid-1": {
      "top": ["item-uuid-1", "item-uuid-2"],
      "bottom": ["item-uuid-3"],
      "footwear": ["item-uuid-4"],
      "accessories": [],
      "hair": ["braid-uuid"]
    },
    "char-uuid-2": { "top": [], "bottom": [], "footwear": [], "accessories": [], "hair": [] }
  }
}
```

#### `GET /api/v1/chats/[id]?action=outfit-summary`

The same equipped state as `?action=outfit`, with each item id resolved to its title so a caller
can render the outfit without a second round trip. Each character's slots resolve against their own
wearable pool (their own groups; the project and General tiers read once for the cast) by the canonical
rule every prompt path uses (`resolveEquippedOutfitForCharacter`): composites are expanded, and each
leaf is listed under every slot its own `types` cover — not only the slot it was equipped to.

#### `GET /api/v1/chats/[id]?action=accessible-stores`

The document stores the Open-Document picker offers for this chat. Default mode returns only what the chat can reach: each present character participant's vault, the official and linked stores of the groups those characters belong to (`isGroupStore: true`), and stores linked to the chat's project. `?all=true` ("look everywhere") returns every enabled store, character vaults labelled by owner. Two stores are always held back and returned separately, because each has its own button: the project's official store as `projectLibrary`, and Quilltap General as `generalLibrary`. Each is `null` when missing or disabled.

**Response**: `200 OK` — `{ stores: [{ mountPointId, name, label, kind: 'character'|'document-store', mountType, storeType, characterId?, isGroupStore? }], projectLibrary: { mountPointId, name, mountType } | null, generalLibrary: { mountPointId, name, mountType } | null }`. `404` for an unknown chat.

#### `GET /api/v1/chats/[id]?action=group-stores`

List the document stores belonging to the groups that this chat's **user-persona** characters
(`type: 'CHARACTER'`, `controlledBy: 'user'`) are members of. Backs the "Group Files" section the
library file picker shows above the Projects section. Returns `404` when the chat does not exist.

#### `POST /api/v1/chats/[id]?action=equip`

Mutate a character's equipped outfit. Dispatches on `mode`:

- `wear` — wear `itemId` across every slot it covers, honoring the item's `replace` flag (layer when off, replace when on).
- `replace` — force-swap: clear every slot `itemId` covers, then wear it (ignores the flag).
- `add_to_slot` — append `itemId` to a single `slot` (layering).
- `remove_from_slot` — remove `itemId` from `slot` (omit `itemId` to clear the slot).
- `clear_slot` — empty `slot`.
- `set_all` — replace the whole equipped state atomically with a `slots` object.

`set_all` also accepts an optional **`wornBundleIds: string[]`** — the outfits (composites) the client dissolved into `slots`, since the stored slots hold only the garments. It is a claim, not a fact: ids the character cannot reach are dropped, each survivor is expanded to its garments server-side, and the wear ledger credits an outfit only when at least one of its garments was newly put on.

Every mode writes through the wear ledger's chokepoint (`wardrobeWear.commitEquippedOutfit`), which credits a wear to each garment the change newly put on.

`equip` is accepted as a deprecated alias for `wear`.

**Request Body** (wear / replace):

```json
{
  "characterId": "char-uuid",
  "mode": "wear",
  "itemId": "item-uuid"
}
```

Every mode also records the change in the outfit history as an `operator` entry (see below).

#### `GET /api/v1/chats/[id]?action=wardrobe-history&characterId=…`

One character's numbered outfit timeline in this chat, ascending by index. Entry `0` is what they
arrived in; one entry is recorded per Aurora announcement, and `isCurrent` marks the one they are
wearing now. Each entry's slots resolve against the character's wearable pool (operator view, archived
items included); an id the pool no longer holds comes back `{ "title": null, "missing": true }`.

**Response**: `200 OK`

```json
{
  "currentIndex": 2,
  "entries": [
    {
      "index": 0,
      "at": "2026-10-16T10:00:00.000Z",
      "source": "chat-start",
      "actorCharacterId": null,
      "actorName": null,
      "actorToolName": null,
      "changedBy": "chat opened",
      "isCurrent": false,
      "summary": "Green Dress; Riding Boots",
      "slots": {
        "top": [{ "itemId": "item-uuid", "title": "Green Dress", "archived": false, "missing": false }],
        "bottom": [], "footwear": [], "accessories": [], "hair": []
      }
    }
  ]
}
```

`source` is one of `chat-start`, `participant-added`, `merge`, `operator`, `character`, `pascal`,
`seeded`. `actorCharacterId` / `actorName` name the calling character (`character`), the rolling
character (`pascal`), or the character the user was speaking as (`operator`; null when they drove
none). `actorToolName` is the custom tool's name for `pascal` entries, null otherwise. `changedBy`
is the ready-made label ("the operator, as Bertie", "Pascal's dress_for_dinner"). An empty record answers `{ "currentIndex": null, "entries": [] }`. `400` without
`characterId`; `404` for an unknown chat.

#### `POST /api/v1/chats/[id]?action=wardrobe-rollback`

Return a character to a recorded outfit, as an operator change: one commit through the wear
ledger's chokepoint, the avatar refresh and Aurora's announcement, and the history cursor moved to
`index` (nothing is appended). Items in the entry that are archived or no longer exist are left off
and reported in `skipped` — except an archived item already worn in the same slot, which stays.

**Request Body**: `{ "characterId": "char-uuid", "index": 3 }` (`index` required).

**Response**: `200 OK` — `{ equippedSlots, previousIndex, restoredIndex, skipped: [{ itemId, title, reason: "archived" | "missing" }] }`.
`400` when there is no history, `index` is outside `0..max`, or it is already current (the message
says which); `404` for an unknown chat.

---

### Chat Tools & Automation

#### `POST /api/v1/chats/[id]?action=add-tool-result`

Add a tool result as a TOOL message to the chat.

**Request Body**:

```json
{
  "tool": "dice_roll",
  "initiatedBy": "user",
  "prompt": "Roll 2d6",
  "result": { "rolls": [3, 5], "sum": 8 },
  "images": []
}
```

#### `POST /api/v1/chats/[id]?action=update-tool-settings`

Replace the chat's disabled-tool lists.

**Request Body**: `{ "disabledTools": ["tool_name"], "disabledToolGroups": ["group"] }` — both default to `[]`.

**Response**: `200 OK` — `{ disabledTools, disabledToolGroups }`. Also sets `forceToolsOnNextMessage` so the next message announces the change to the model.

#### `POST /api/v1/chats/[id]?action=render-conversation`

Queue an on-demand Scriptorium render of the conversation with a full re-embed of its chunks. No body. **Response**: `200 OK` — `{ message, jobId, isNew }`; `500` if the job cannot be queued.

#### `POST /api/v1/chats/[id]?action=run-tool`

Execute an arbitrary tool and add the result as a message.

**Request Body**:

```json
{
  "toolName": "dice_roll",
  "arguments": { "sides": 20 },
  "characterId": "char-uuid"
}
```

#### `GET /api/v1/chats/[id]?action=run-tool-choices&tool=…&characterId=…&args=…`

The choices the Run Tool dialog offers for a built-in tool's parameters, resolved for the character the tool would run as (the one named when they are an active character of the chat, otherwise the first active one — the rule `run-tool` itself applies). Read-only; nothing is provisioned.

`tool` is required. `args` is optional: a JSON object of the form's current values, read only for the fields some list depends on (a file list depends on the store chosen).

**Response**: `200 OK` — `{ fields: { [fieldPath]: { options: [{ value, label, detail?, group?, thumbnail?, fill? }], allowCustom, emptyNote?, truncated?, dependsOn? } } }`. A field path is a top-level parameter name, or `name[].field` for a field of each row of an array-of-objects parameter. `fill` carries other arguments a choice fills in when picked (a memory's current text for `edit_memory`). A tool with no listed fields — a plugin's, for one — answers `{ fields: {} }`; a list that cannot be read is left out, and its field stays a text box. Which fields are listed is `TOOL_FORM_FIELDS` (`lib/tools/operator-form/fields.ts`); the lists are built by `resolveToolFormChoices` (`resolve.ts`).

#### `POST /api/v1/chats/[id]?action=rng`

Execute an RNG operation (dice, coin flip, spin the bottle) and add result as a message.

**Request Body**:

```json
{
  "type": 20,
  "rolls": 1,
  "preview": false
}
```

`type` accepts a number (2–1000 for dice sides), `"flip_coin"`, or `"spin_the_bottle"`. Set `preview: true` to get the result without adding a message.

#### `POST /api/v1/chats/[id]?action=queue-memories`

Queue one `MEMORY_EXTRACTION` turn job for every turn of the chat (`listExtractionTurns`: one per
user message; one per closing character line in an autonomous room; one for a greeting-only chat).
No request body. Runs on a seat's connection profile, else the configured cheap profile; 400 when
neither exists or the chat has no turns. Does not wipe existing memories first.

**Response**: `{ "success": true, "jobCount": 12, "chatId": "…", "turnCount": 12 }`

#### `POST /api/v1/chats/[id]?action=reextract-memories`

Wipe the chat's extracted memories and rebuild them (the "Re-extract memories" buttons). No request
body. Resolves the extraction profile and the turns as `queue-memories` does and returns the same
400s before anything is touched; otherwise enqueues one `MEMORY_REGENERATE_CHAT` job, which retires
the chat's memories (`retireChatMemories`: manual, cold and digest rows spared), clears the fold
cursors and re-enqueues every turn plus the fold catch-ups. Deduped per chat while a regeneration is
pending or running.

**Response**: `{ "success": true, "chatId": "…", "jobId": "…", "turnCount": 12 }`

#### `POST /api/v1/chats/[id]?action=extract-memories-dry-run`

Run the chat through the extraction pipeline without writing anything (wrapped by
`quilltap memory-diff`). Same pipeline as live (`runExtractionDryRun`): every turn through the turn
passes, then both fold passes over the history a regenerate would rebuild; admission embeds each
candidate and decides without writing. `?concurrency=N` (default 4, max 32) sets turn parallelism.
Streams NDJSON: `start`, `candidate` (each with `decision`, `extractionPass`, and `turnIndex` or
`foldPass`), `turn`, `turn-error`, `fold`, `ping` (heartbeat), `done`, `fatal`.

#### `POST /api/v1/chats/[id]?action=recall-replay`

Episodic-recall tuning harness (wrapped by `quilltap recall-replay`). Rebuilds the turn's recall query (`buildRecallQuery`, embedded once) and runs the search stages twice — episodic signals inert (pre-overhaul path) vs. live (retrospective flip, time window, entity anchors, multi-probe) — returning both candidate tables with cosine, ranking blend, multipliers fired, final score, and head selection per row; then the text strategy over the same question (`fallbackPath`) and the turn's `assembleRecall` over the live pool, reported as the stage `trace` and the rendered `pools` (`archive` / `head` / `interCharacter` / `recap` ids). The anti-repetition ring is the one in force at the turn, rebuilt from the `[Recall:ring]` lines of earlier replies' `debugMemoryLogs` (`ring`, `ringSource: 'debug-log'`), falling back to the chat's current ring (`'chat'`). Read-only: nothing is stamped or persisted. The distillation clock is anchored to the replayed turn's own timestamp.

**Request Body** (all optional):

```json
{
  "turnIndex": 42,
  "characterId": "char-uuid",
  "limit": 25,
  "memoryBudget": 8000,
  "tuning": { "boostGateAbs": 0.45, "boostGateMargin": 0.15, "boostGateRamp": 0.1, "boostCap": 1.6 },
  "signals": { "keywords": ["fair"], "paraphrase": "…", "retrospective": false, "entities": [] },
  "asOf": true
}
```

`turnIndex` is the 1-based interchange to replay at (default: last); `characterId` defaults to the first LLM-controlled participant; `limit` caps candidate rows per path (max 100; default the larger of 25 and the new path's head size + 10). `memoryBudget` (tokens) sizes the new path's `selected` rows from the budget-scaled dynamic head (`sizeMemoryPools`); the old path keeps the historical fixed 5-entry head. The result carries `oldHeadSize` / `newHeadSize`.

Harness knobs (recall multiplier retuning, R7):

- `tuning` — retuning constants for the **new path only**; the old path stays the reference. Validated by `RecallTuningInputSchema` (`lib/memory/recall/tuning.ts`), and unknown keys are a 400. Keys: `boostGateAbs` / `boostGateMargin` / `boostGateRamp` (R1 relevance gate; 0 or null turns a term off), `boostCap` (R2), `freshBypassesGate` / `windowBypassesGate` (apply that event-time boost outside the R1 gate), `multipliers` (any `RECALL_MULTIPLIERS` key, fresh-event values included), `specificAnchors` with `anchorMinHits` and `anchorOrder` (`rarest` | `distiller`) (R4), `backgroundReserve` (R6, 0–0.5 of the head). Omitted → today's constants, byte-identical ranking.
- `signals` — a previous replay's `signals`, reused instead of a fresh cheap-LLM distillation (which is not deterministic). Validated by `RecallReplaySignalsSchema`.
- `asOf` — search only memories created before the turn's opening message, and decay weights against the turn's clock: the corpus as it stood then. Applies to both paths.

The replay memoises embeddings by text for the life of the server process, so repeat runs embed identical vectors. The result also carries `tuning` (a summary, `"defaults"` when none), `signalsPinned`, `asOf` (the cutoff, or null) and `excludedAfterAsOf`.

#### `POST /api/v1/chats/[id]?action=toggle-agent-mode`

Toggle agent mode for this chat, or set to inherit from project/character.

**Request Body**:

```json
{
  "enabled": true
}
```

Set `enabled` to `null` to inherit from project or character settings.

#### `POST /api/v1/chats/[id]?action=reclassify-danger`

Clear danger classification and re-queue classification job for messages in this chat.

#### `GET /api/v1/chats/[id]?action=get-background`

Get the current story background for the chat.

#### `POST /api/v1/chats/[id]?action=regenerate-background`

Queue a story background regeneration job.

**Response**: `200 OK`

```json
{
  "message": "Background regeneration queued",
  "queued": true,
  "jobId": "job-uuid"
}
```

#### `POST /api/v1/chats/[id]?action=retry-image-uncensored`

"Try uncensored" on a picture (Concierge overhaul phase 5). Never changes the chat's Concierge state.

**Request body**: either

```json
{ "toolMessageId": "uuid" }
```

— re-run a `generate_image` TOOL message's arguments on the Concierge's uncensored image understudy
(`resolveUncensoredImageUnderstudy`, excluding the chat's image profile and every image profile on
the message's trail). The result is saved as a new TOOL message filed 1 ms after the original, with
the images attached and a `routeTrail` that keeps the original's refused/failed rows and ends on the
understudy with `via: "concierge"`. When the original trail has a refused row the Concierge posts
`refusal-rerouted` (`purpose: "tool"`). Response `200 OK`:
`{ "toolMessageId": "uuid", "images": [...], "routeTrail": [...] }`. `404` for an unknown message,
`400` for a TOOL message that is not `generate_image`, `502` when the understudy produced nothing.

or

```json
{ "kind": "background", "refusalMessageId": "uuid" }
```

— queue a story background with `payload.forceUncensored: true` (same response as
`regenerate-background`). `refusalMessageId` (optional) names the Lantern's `background-refused`
bubble; every image profile on its `routeTrail` is excluded from the understudy lookup, here and
again in the job (`payload.excludeImageProfileIds`). `404` when it names no such bubble. The job
paints on the understudy and abandons quietly if the chat became Locked or the understudy
disappeared before it ran.

**Errors**: `409 { "error": "locked" }` on a Locked chat; `409 { "error": "no-understudy" }` when no
uncensored image profile is available. Off duty does not block it.

---

### Custom Tools (Pascal the Croupier)

The operator's surface for user-authored pseudo-tools (`Tools/*.tool.json` in any document store). Characters reach for the same definitions via the `run_custom` LLM tool; these endpoints are the composer run dialog's route in.

The roster is resolved **fresh on every request** — never cached — so a definition the user just edited is live on the next time the dialog opens.

**The roll spec and outcome table are never returned.** The dialog does not show the odds; `definitionPath` + `mountName` let the UI link to the user's own file instead.

**`references` is vocabulary, not odds.** Each listing carries what its definition actually *quotes* — derived by `collectToolVocabulary` in `lib/pascal/tool-vocabulary.ts`. Every field is an **occurrence**, not an availability: `dice` is true only if some rendered string writes `{{dice}}`, not merely because the roll is dice; `params` lists only the declared parameters some message or prompt quotes back. Sources are outcome messages, the `llm` prompt, `when.metadata` and `when.progress` keys, gates, effect targets, and `$state` references anywhere in the definition. `progress` and `progressWrites` report progression **ids** rather than `"<id>.<field>"` keys — "this tool consults your cannon" is vocabulary, where naming the field it reads edges toward the odds this endpoint withholds. It names what a tool reads and says; it never says what the tool concludes from it.

#### `GET /api/v1/chats/[id]/custom-tools`

List the roster for the run dialog. Because a character-tier store shadows farther tiers, the roster is resolved once per character participant and merged: a tool that resolves identically for everyone is listed once; a tool whose definition differs per character is listed once **per variant**, each labelled with that character's name. `asCharacterId` records whose perspective produced the entry and is replayed by the run action.

**Whose perspective the single-variant row records.** It decides no variant, but the run action reads that character's fact sheet for `when.metadata` (and, derived from the `progressions` key inside it, for `when.progress`) and their groups for `$state`, so it is not arbitrary: it is the operator's own played character — the participant named by `activeTypingParticipantId`, else the first present `controlledBy: 'user'` participant. When none of theirs is a candidate (an all-LLM chat, or an `availableWhen`/`withheldWhen` gate their character did not pass) it falls back to participant order **and carries a `characterLabel`**, so the caller can see whose sheet the run will consult.

**Response**: `200 OK`

```json
{
  "tools": [
    {
      "name": "unlock",
      "description": "Try the lock with whatever is to hand.",
      "parameters": {
        "bonus": { "type": "integer", "default": 0, "description": "Anything helping the attempt.", "min": -5, "max": 5 }
      },
      "references": {
        "value": true,
        "roll": true,
        "dice": true,
        "llm": false,
        "params": ["bonus"],
        "metadata": ["hasAnsibleAccess"],
        "state": ["player.health"]
      },
      "defaultVisibility": "public",
      "sourceTier": "character",
      "characterLabel": "Miss Ashcroft",
      "asCharacterId": "character-uuid",
      "definitionPath": "Tools/unlock.tool.json",
      "mountPointId": "mount-uuid",
      "mountName": "Ashcroft's Vault"
    }
  ],
  "errors": [
    {
      "definitionPath": "Tools/broken.tool.json",
      "mountPointId": "mount-uuid",
      "mountName": "Quilltap General",
      "tier": "global",
      "reason": "is not valid JSON: Unexpected token }"
    }
  ],
  "droppedForCap": ["spare_tool"]
}
```

`characterLabel` is present on variant rows, and on a single-variant row that fell back off the operator's own character (above). `droppedForCap` is present only when the roster hit its size cap. `sourceTier` is one of `character`, `participant`, `group`, `project`, `global`. `references` is always present, all-false with empty lists for a tool that quotes nothing.

#### `GET /api/v1/chats/[id]/custom-tools?action=presets`

One tool's run presets (`Tools/{tool}.{preset}.settings.json`) as one character sees them, walked like the roster: the character's vault, then group stores, then project stores, then Quilltap General. The nearest preset of a name wins; farther ones are listed in its `shadows`. Resolved fresh per request (`resolveToolPresetPool`, `lib/pascal/tool-preset-pool.ts`).

**Query Parameters**: `tool` (required, a tool name), `asCharacterId` (optional; defaults to the operator's own character, as `?action=run` does). `400` for a malformed tool name, a character not in the chat, or a chat with no character participants.

**Response**:
```json
{
  "presets": [
    {
      "name": "aggressive",
      "path": "Tools/unlock.aggressive.settings.json",
      "tier": "character",
      "mountPointId": "mp-vault",
      "mountName": "Charlie Character Vault",
      "shadows": [{ "tier": "group", "mountPointId": "mp-group", "mountName": "Heist Crew Store" }]
    }
  ],
  "stores": [
    { "tier": "character", "mountPointId": "mp-vault", "mountName": "Charlie Character Vault" },
    { "tier": "group", "mountPointId": "mp-group", "mountName": "Heist Crew Store" },
    { "tier": "global", "mountPointId": "mp-general", "mountName": "Quilltap General" }
  ],
  "unread": []
}
```

`stores` is every enabled store on the walk, nearest first: where the run dialog may save a preset. `unread` lists stores whose `Tools/` folder could not be listed (`reason` included); they stay in `stores`. The files themselves are read and written through the mount-points file routes.

#### `POST /api/v1/chats/[id]/custom-tools?action=run`

Run one tool at the operator's behest. This is one of three entrances to a custom tool — beside a model's `run_custom` and a trigger phrase said in the chat — and all three deal through the same run service (`lib/pascal/run-service.ts`), so the outcome, effects and `pascalMeta` are identical but for `invokedBy` (`'user'` here). Posts **one** message: Pascal's outcome (`systemSender: 'pascal'`, `systemKind: 'custom-tool-result'`), identical to the one a character's own roll produces. The transcript does not record that the operator reached for the tool, nor what figures they set — a companion USER-role invocation line used to publish exactly that, and was removed.

A failed run posts **no Pascal message** — the failure is announced by Prospero (`systemKind: 'custom-tool-error'`) and returns `400`.

**Request Body**:

```json
{
  "tool": "unlock",
  "parameters": { "bonus": 2 },
  "private": false,
  "asCharacterId": "character-uuid"
}
```

`parameters` and `asCharacterId` are optional/nullable. Omitting `asCharacterId` resolves the roster from the operator's own character where there is one (the same preference `GET` uses), falling back to participant order — but the run then consults **no** fact sheet and **no** group state: metadata is `{}` and the `$state` group tier is skipped, rather than borrowing an arbitrary participant's. `private: true` whispers the outcome to the operator alone — no character sees it.

**Response**: `200 OK`

```json
{
  "messages": [ { "role": "ASSISTANT", "systemSender": "pascal" } ],
  "result": {
    "tool": "unlock",
    "value": 14,
    "state": "success",
    "message": "The wards give with a sigh.",
    "whispered": false
  }
}
```

**Errors**: `400` for an unknown tool (the response lists the available names), a rejected parameter, or a definition that will not run. `404` when the chat does not exist.

#### Operator intervention — held runs

When a tool marked intervenable is reached by a model's `run_custom` or a trigger phrase (and `customToolIntervention` is on in chat settings), the run is dealt and then **held** inside the turn until the operator settles it. These actions read and resolve the holds (`app/api/v1/chats/[id]/custom-tools/interventions.ts`). The final run is always recomputed on the server from the frozen snapshot, never taken from the client, and an override naming a field the tool's author hid is a `400`.

- `GET ?action=interventions` — `{ holds: [...] }`, this chat's pending holds, oldest first. Each hold carries `id`, `tool`, `title`, `characterName`, `entrance`, `triggerPhrase?`, `createdAt`, `eligible` (which overrides fit the run), `hasCharacter` and the visible parts of the definition. A run view (`baseline.run`, and every `preview.run`) lists `effects` as `{ index, kind, label, fired, skipped?, value?, items?, log?, title?, content? }`, where `kind` is `write` / `wardrobe` / `inventory` / `log` / `file`; a filing carries its rendered `title` and `content` and a `label` naming its store and folder. `llm` is absent, and `llmSkipped: true` set, when the run posed no consult because nothing in it reads the answer; `consults` is then empty until a Re-ask.
- `POST ?action=intervention-preview` — `{ id, overrides }`. Recomputes the run under the overrides and writes nothing. Answers `{ preview: { run, staleAnswer, promptNow?, clampedParams, warnings } }`.
- `POST ?action=intervention-reask` — `{ id, overrides }`. Poses the tool's LLM consult again (as the prompt now renders) and recomputes; a pinned `llmAnswer` is dropped. A researched consult (`llm.research`) is posed as the run's own was: with the seat that ran the tool and the rolling character, so it reads the same view of the conversation and the same stores, and the request waits for the research (up to its wall clock). Answers `{ preview, consults: [{ ok, output, prompt }] }`. `400` if the tool consults no oracle.
- `POST ?action=intervention-resolve` — `{ id, decision }`, where `decision` is `{ kind: 'deal', overrides }`, `{ kind: 'as-rolled' }` or `{ kind: 'veto' }`. Answers `{ resolved: <kind> }`.

`overrides` is a strict object; every key is optional: `params`, `roll`, `dice`, `value`, `llmPrompt`, `llmAnswer` (`{ ok, output }`), `outcomeIndex`, `message`, `state`, `chipLabel`, `title`, `visibility`, `announcer` (`'pascal'` / `'character'`), `effects` (keyed by effect index, each `{ mode: 'auto' | 'on' | 'off', value?, items?, log?, title?, content? }`; `title` and `content` are a filing's, taken literally). Schema: `lib/pascal/intervention/overrides.ts`.

**Errors**: `400` for a malformed body or a refused override; `404` (`Held run`) for an unknown hold; `409` when the run has already been settled (first resolution wins).

---

#### `GET /api/v1/custom-tools`

Pascal's Workbench library: **every** definition in **every** enabled store — no per-invoker shadowing, no roster cap, broken files included. Resolved fresh per request.

**Response**: `200 OK`

```json
{
  "tools": [
    {
      "valid": true,
      "name": "unlock",
      "title": "Force the Lock",
      "description": "Try the lock with whatever is to hand.",
      "disabled": false,
      "defaultVisibility": "public",
      "rollForm": "range",
      "parameterCount": 1,
      "outcomeCount": 3,
      "mountPointId": "mount-uuid",
      "mountName": "Ashcroft's Vault",
      "definitionPath": "Tools/unlock.tool.json",
      "attachments": [{ "kind": "character", "id": "character-uuid", "label": "Miss Ashcroft" }]
    }
  ],
  "errors": [
    {
      "valid": false,
      "definitionPath": "Tools/broken.tool.json",
      "mountPointId": "mount-uuid",
      "mountName": "Quilltap General",
      "reason": "is not valid JSON: Unexpected token }",
      "attachments": [{ "kind": "general", "label": "General" }]
    }
  ]
}
```

`attachments[].kind` is one of `general`, `project`, `group`, `character`, `unattached`; a store may carry several.

#### `GET /api/v1/custom-tools?action=destinations`

The Workbench save-target list: every enabled store grouped by what it is attached to, with the tool names each store already carries (a same-store duplicate `name` is a load-time rejection, so the picker warns before writing).

**Response**: `200 OK`

```json
{
  "general": { "mountPointId": "mount-uuid", "mountName": "Quilltap General", "existingToolNames": ["unlock"] },
  "projects": [
    { "projectId": "project-uuid", "projectName": "Ashfall Chronicle", "stores": [{ "mountPointId": "mount-uuid", "mountName": "Ashfall Docs", "existingToolNames": [] }] }
  ],
  "groups": [
    { "groupId": "group-uuid", "groupName": "The Night Shift", "stores": [{ "mountPointId": "mount-uuid", "mountName": "Night Shift Files", "official": true, "existingToolNames": [] }] }
  ],
  "characters": [
    { "characterId": "character-uuid", "characterName": "Miss Ashcroft", "mountPointId": "mount-uuid", "mountName": "Ashcroft's Vault", "existingToolNames": [] }
  ],
  "other": [{ "mountPointId": "mount-uuid", "mountName": "Loose Papers", "existingToolNames": [] }]
}
```

`general` is `null` when the General store is unprovisioned. Characters without a vault are omitted.

#### `POST /api/v1/custom-tools?action=preview`

Dry-run a definition through the same `executeCustomTool` core live chats use. **Posts nothing, writes nothing** — pure computation with the crypto RNG kept server-side.

**Request Body**:

```json
{
  "definition": { "name": "unlock", "description": "…", "outcomes": [{ "when": true, "message": "…", "state": "info" }] },
  "params": { "bonus": 2 },
  "private": false,
  "metadata": { "hasSkeletonKey": true }
}
```

`metadata` may instead be `{ "characterId": "uuid" }`, in which case the server hydrates that character and uses their real `metadata.json` (404 for an unknown id; a broken vault returns 422 with the reason).

An optional `inventory` array mocks the rolling character's bag: `[{ "ref": "sword", "state": "equipped", "count": 1 }]` (`state` one of `equipped` / `carried` / `reachable` / `absent`; `count` defaults to 1 when equipped, else 0; at most 64 rows). `inventory` / `inventoryCount` tests, inventory gates (the `gate` verdict) and the audit read it; a reference no row names reads `absent`. Absent or empty → no bag at all, and every inventory test declines. `{{inventory.*}}` fields render as written and `$inventory` falls back, since the mock names states, not objects.

An optional `llm` chooses the oracle for a definition that consults one: `{ "output": "…" }` scripts the answer, `{ "fail": true }` scripts a failure, and `{ "live": true }` makes the real consult. A live consult of a researched definition (`llm.research`) runs the research loop with no conversation to read; on `chat` reach it researches in the reach of the character named by `metadata: { "characterId" }`, and fails soft (the definition's `errorMessage`) when no character is named. It is never rerouted by the Concierge, since the bench has no chat, and the request waits for it.

**Response**: `200 OK` — the full run result (`tool`, `params`, `rollForm`, `raw`, `value`, `state`, `outcomeIndex`, rendered `message`, `diceBreakdown`, `visibility`, and `metadataTested` when the winning row consulted the sheet). `llm` (`{ ok, output, prompt, reason?, provider?, model?, research? }`) is present when a consult ran; `llmSkipped: true` replaces it when the definition consults but nothing in this run reads the answer. `effects` lists each declared effect as resolved — `{ index, target, value }`, `{ index, wardrobe }`, `{ index, inventory }`, `{ index, log }`, `{ index, file: { store, folder, title, content } }` or `{ index, skipped }` — and none is applied. An invalid definition returns 400 with the loader's rejection sentence; a run-time refusal (e.g. an inverted range after `$param` substitution) returns 422.

#### `POST /api/v1/custom-tools?action=audit`

Monte Carlo table audit: 10,000 draws with roll + outcome matching only (no template rendering). Body is the preview body without `private` (`inventory` included, held fixed across every draw); `metadata` resolves the same way and is threaded into the match subjects so metadata-gated rows can fire.

**Response**: `200 OK`

```json
{
  "runs": 10000,
  "outcomes": [
    { "index": 0, "hits": 4012, "share": 0.4012 },
    { "index": 1, "hits": 5988, "share": 0.5988 }
  ],
  "valueMin": 0.0001,
  "valueMax": 0.9998,
  "valueMean": 0.5003
}
```

### Autonomous Room Control

Run-control and settings surface for `chatType: 'autonomous'` chats (autonomous rooms / enclaves). All endpoints require the chat to have `chatType === 'autonomous'`; non-autonomous chats return `400`.

#### `GET /api/v1/chats/[id]/autonomous-room`

Read the run status snapshot for the management UI.

**Response**: `200 OK`

```json
{
  "chatId": "chat-uuid",
  "chatType": "autonomous",
  "runState": "running",
  "currentRunId": "run-uuid",
  "runStateMessage": null,
  "runStartedAt": "2026-06-05T02:00:00.000Z",
  "runEndedAt": null,
  "runPausedAccumMs": 0,
  "runTurnsConsumed": 12,
  "runTokensConsumed": 45000,
  "runSpendUSD": 0.42,
  "scheduleCron": "0 2 * * *",
  "scheduleNextRunAt": "2026-06-06T02:00:00.000Z",
  "scheduleLastRunAt": "2026-06-05T02:00:00.000Z",
  "scheduleFreshnessWindowMs": 43200000,
  "budgetMaxTurns": 50,
  "budgetMaxTokens": 500000,
  "budgetMaxWallClockMs": null,
  "budgetEstimatedSpendCapUSD": null,
  "budgetExcludeCacheHits": 1,
  "runDestructiveToolsAllowed": 0,
  "runVisibility": "owner_only"
}
```

#### `POST /api/v1/chats/[id]/autonomous-room?action=start`

Manually start a new run. Refuses when `runState === 'running'`.

**Response**: `200 OK` with `{ runId, jobId }`.

#### `POST /api/v1/chats/[id]/autonomous-room?action=pause`

Pause the current run. The next scheduled tick re-evaluates.

**Response**: `200 OK` with `{ paused: true }`.

#### `POST /api/v1/chats/[id]/autonomous-room?action=stop`

Stop the current run. Bumps `currentRunId` so any queued turn job exits via the stale-run guard.

**Response**: `200 OK` with `{ stopped: true }`.

#### `POST /api/v1/chats/[id]/autonomous-room?action=resume`

Resume a paused run, preserving turn/token counters and the existing `currentRunId`.

**Response**: `200 OK` with `{ runId, jobId }`.

#### `POST /api/v1/chats/[id]/autonomous-room?action=update-settings`

Edit the room's schedule, budget caps, visibility, destructive-tool authorization, title, and cache-hit counting toggle. Changes apply to a running run on its next turn. Recomputes `scheduleNextRunAt` when the cron changes; rejects an invalid cron with `400`.

**Request Body** (all fields optional; `null` clears a previously-set value):

```json
{
  "title": "Evening Salon",
  "scheduleCron": "0 22 * * *",
  "scheduleFreshnessWindowMs": 43200000,
  "budgetMaxTurns": 100,
  "budgetMaxTokens": 1000000,
  "budgetMaxWallClockMs": 3600000,
  "budgetEstimatedSpendCapUSD": 2.50,
  "runVisibility": "owner_only",
  "runDestructiveToolsAllowed": false,
  "budgetExcludeCacheHits": true
}
```

**Response**: `200 OK` with `{ updated: true, clampedDestructive: false }`. `clampedDestructive` is `true` when the user-level destructive-tool policy forced the per-room flag to `false`.

---

### The Post Office

Inter-character mail. A player-character can post a letter to another character; delivered mail lands in the recipient's vault `Mail/` folder and is announced by the `suparna` Staff sender. Characters also reach this through the `send_mail`, `list_mail` and `read_mail` LLM tools (`discard_mail` was removed in 4.16).

#### `POST /api/v1/chats/[id]?action=send-mail`

Post a letter as a player-character. Anti-hijack safeguards apply in multi-character chats so a character can only send as itself.

**Response**: `200 OK` with the delivered-letter result.

#### `GET /api/v1/chats/[id]?action=mailbox&characterId=…`

List the letters in a player-character's `Mail/` folder. A read never provisions: a character with no vault yet has no letters (it used to create the vault).

**Response**: `200 OK` with the character's mailbox letters.

---

### Brahma Console

A character-less, memory-free generic-LLM surface (`chatType: 'brahma'`). It forms no memories and is never moderated by the Concierge. Reachable from a Salon as the `@Brahma` Carina answerer; see `lib/services/brahma-console/`.

A conversation may be a **Writing Assistant** conversation (`consoleMode: 'writing'`, fixed at creation): read-only tools under `effectCeiling: 'read'`, a manifest of the operator's named sources (`consoleContext`, see `lib/brahma-console/writing-context.ts`) in the prompt, and each successful answer saved with `systemKind: 'writing-output'`. Attachments (both modes) are documents at `Brahma/<name>` in Quilltap General; the mount-file link id is the attachment id (`lib/brahma-console/attachments.ts`).

`ConsoleContextRef` is `{ kind: 'chat' | 'project' | 'store', id }` (a `store` id is a `doc_mount_points.id`; a `chat` must be a Salon or autonomous conversation) or `{ kind: 'general' }`.

#### `GET /api/v1/brahma-console`

List the user's Brahma Console chats (most-recent first). Each row: `id`, `title`, `createdAt`, `updatedAt`, `lastMessageAt`, `messageCount`, `consoleConnectionProfileId`, `consoleMode`, `attachmentCount`.

#### `POST /api/v1/brahma-console`

Create a new Brahma Console chat. Body (strict): `{ connectionProfileId?, mode?: 'writing', context?: ConsoleContextRef[] }`. `connectionProfileId` defaults to the user's default profile; `context` only with `mode: 'writing'` (else 400). Each ref must exist and belong to the user (else 400). Requires at least one connection profile to exist.

**Response**: `201 Created` with the new chat.

#### `POST /api/v1/brahma-console?action=upload`

Store one attachment. FormData `file` (the Salon's size limit, no type restriction). Not bound to a chat. Stored flat at `Brahma/<free name>` in Quilltap General through `storeMountFile` (images transcoded as everywhere; the stored name follows the stored bytes).

**Response**: `201 Created` with `{ id, filename, mimeType, size, path, isImage }` (`id` = the mount-file link id).

#### `POST /api/v1/brahma-console?action=discard-upload`

Body `{ fileId }`. Removes an upload dropped from the composer before sending — only while it is still directly under `Brahma/` in General. **Response**: `{ outcome: 'deleted' | 'kept-moved' | 'missing' }`.

#### `GET /api/v1/brahma-console/[id]`

Get chat details: `id`, `title`, `chatType`, `consoleConnectionProfileId`, `consoleMode`, `contextRefs` (the stored refs, or null outside Writing Assistant), `context` (`ResolvedConsoleContext`: conversations with cast, derived character vaults, projects with store names, stores, General, missing refs; null outside Writing Assistant), `messageCount`, timestamps.

#### `PATCH /api/v1/brahma-console/[id]`

Rename the chat. With `?action=set-model`, switch the model and continue the same chat. (There is no `update-context` action — the console is not page-aware.)

#### `PATCH /api/v1/brahma-console/[id]?action=set-context`

Body `{ context: ConsoleContextRef[] }` — whole-list replace, applied from the next turn. 400 on a chat that is not in Writing Assistant mode, or a ref that does not resolve. **Response**: `{ contextRefs, context }` (resolved).

#### `POST /api/v1/brahma-console/[id]?action=save-output`

Body `{ messageId, mountPointId, folderPath, filename, onConflict?: 'fail' | 'overwrite' }`. Saves a `systemKind: 'writing-output'` message of this chat to a document store as a `.md` file. The server reads the content from the stored message. The path is resolved inside the store (a folder path that leaves it is a 400); writes go through `lib/documents/core/`. An existing file with `onConflict` absent or `'fail'` is a `409`. A store that is being converted answers `423` with the reason in `error` (a `409` here means only "a file is already there"). **Response**: `{ saved, mountPointId, storeName, path, address }` (`address` = `qtap://<Store Name>/<path>`).

#### `DELETE /api/v1/brahma-console/[id]`

Delete the chat, with its attachments still directly under `Brahma/` in General (a moved file is kept). **Response**: `{ message, attachmentsDeleted, attachmentsKept }`.

#### `POST /api/v1/brahma-console/[id]/messages`

Send a message; returns an SSE stream of stream frames (`lib/chat/stream-frames.ts`; the `done` frame carries `systemKind`). Body: `{ content, fileIds? }`. Each `fileId` must be a Console attachment (a link under `Brahma/` in General), else 400. `content` may be empty when `fileIds` is non-empty.

#### `GET /api/v1/brahma-console/[id]/messages`

Load the chat's messages. Each message's `attachments` is resolved to `{ id, filename, mimeType, isImage, path, mountPointId, missing }`.

---

### Calliope

The theme editor's assistant (`chatType: 'calliope'`, Calliope Live Spec J): a console conversation, run by the same engine as the Brahma Console (`lib/services/console-engine/`, persona `CALLIOPE_PERSONA`), about one theme draft named by `chats.themeDraftId`. Help-like (no memory, no Concierge, kept out of global search); deleted with its draft. Her tools are the five `theme_*` tools under `effectCeiling: 'read'`; she **proposes** with `theme_propose` and never writes the draft. A proposal is the stored `theme_propose` TOOL row; its decision (`kept` / `discarded`) is recorded on that row, and *stale* is derived on every read by re-judging it against the draft as it now is (`lib/calliope/proposals.ts`, `lib/themes/assist/`). Reference pictures are documents at `Calliope/<name>` in Quilltap General (`lib/console-engine/attachments.ts`).

`ProposalView` is `{ id, createdAt, title, reason, state: 'offered' | 'kept' | 'discarded' | 'stale', draftChanged, review, staleReason, operations }`, where `review` (null when stale) carries the operations in words, the warnings it brings in, the issues it clears, and the contrast pairs it breaks and mends.

#### `GET /api/v1/calliope?draftId=<id>`

List the conversations about a draft (most recent first). Each row: `id`, `title`, `themeDraftId`, `createdAt`, `updatedAt`, `lastMessageAt`, `messageCount`, `consoleConnectionProfileId`, `attachmentCount`.

#### `POST /api/v1/calliope`

Open a conversation. Body (strict): `{ draftId, connectionProfileId? }`. The draft must exist (404); the profile defaults to her setting, then the user's default. **Response**: `201 Created` with `{ chat }`.

#### `POST /api/v1/calliope?action=upload`

Store a reference picture, as the Console's upload does but under `Calliope/` in Quilltap General. Not bound to a conversation. **Response**: `201 Created` with `{ id, filename, mimeType, size, path, isImage }`.

#### `POST /api/v1/calliope?action=discard-upload`

Body `{ fileId }`. Removes an upload dropped before sending, only while it is still directly under `Calliope/`. **Response**: `{ outcome: 'deleted' | 'kept-moved' | 'missing' }`.

#### `GET /api/v1/calliope/[id]`

Conversation details.

#### `PATCH /api/v1/calliope/[id]`

Rename: `{ title }`. With `?action=set-model`, `{ connectionProfileId }` switches the model and the same conversation continues. **Response**: `{ chat }`.

#### `POST /api/v1/calliope/[id]?action=keep`

Body `{ proposalId }`. Re-judges the proposal against the draft as it now is and records it kept; **does not write the draft**. The editor applies the returned operations through its own edit path (one undo step; CSS through the stylesheet's save). **Response**: `{ proposalId, operations, review, draftChanged, revision, stylesRevision }`. `409` when it was already decided or no longer applies.

#### `POST /api/v1/calliope/[id]?action=try`

Body `{ proposalId }`. The proposal's result for the live preview: `{ proposalId, tokens, custom }`, where `custom` is the result's custom CSS validated and scoped by the theme engine exactly as an install would (`previewProposal`). Records nothing. `409` when it no longer applies.

#### `POST /api/v1/calliope/[id]?action=discard`

Body `{ proposalId }`. Records it discarded. **Response**: `{ proposalId, state: 'discarded' }`; `409` if already decided.

#### `DELETE /api/v1/calliope/[id]`

Delete the conversation, with its attachments still directly under `Calliope/`. **Response**: `{ deleted, attachmentsDeleted, attachmentsKept }`.

#### `POST /api/v1/calliope/[id]/messages`

Send a message; returns the console engine's SSE stream of stream frames, as Brahma's. Body: `{ content, fileIds? }`; each `fileId` must be a link under `Calliope/` in General. `content` may be empty when `fileIds` is not.

#### `GET /api/v1/calliope/[id]/messages`

Load the messages, with attachments resolved, and `proposals: ProposalView[]` judged against the draft as it now is. `draftMissing` is true when the draft is gone.

---

### Scenario Builder

The Host researches a place and time and drafts a cast-agnostic starting scene. A run is ephemeral: no chat, no messages, no participant — the only durable trace is the LLM log rows typed `SCENARIO_BUILDER`. It runs in the parent process inside the route (never a background job). See `lib/services/scenario-builder/`.

#### `POST /api/v1/scenario-builder?action=build`

Run the builder; returns an SSE stream. Body (`scenarioBuildRequestSchema`, `lib/scenario-builder/request-schema.ts`):

| Field | Type | Notes |
|---|---|---|
| `mode` | `'real' \| 'in-world'` | Real: `search_web` + `curl` (when available) + the stores. In-world: the stores only. |
| `location` | string (1–500) | |
| `time` | string (1–200) | |
| `details` | string (≤4000) | Optional; default `''`. |
| `connectionProfileId` | UUID | Must be the user's; `allowToolUse: false` → 400. |
| `projectId` | UUID? | Adds the project's stores to the pool. |
| `characterIds` | UUID[] (≤32) | The cast. Ids the user cannot read are dropped. Scopes the stores (cast vaults, their groups' stores); never handed to the model. |
| `chatId` | UUID? | In-chat: must be the user's `salon`/`autonomous` chat. Adds `scenarioText` and `contextSummary` to the model's message. |
| `priorDraft` / `revision` | string? | Revise. Both or neither (400 otherwise). |

Errors before the stream opens: `400` validation / no-tools profile / missing API key / wrong chat type; `404` foreign profile or chat.

Stream frames (`lib/chat/stream-frames.ts`): `toolsDetected` (`names`, `arguments`), `status` (`tool_executing`), `toolResult`, `reasoning` (cumulative — replace, don't append), `error` (Host-voiced `message`, with `errorType` / `details`), and a terminal `{ kind: 'agentResult', result: { scenario, webAvailable }, provider, modelName, usage, toolsExecuted }`. No `content` chunks: the scene arrives whole. Closing the request aborts the loop.

#### `GET /api/v1/scenario-builder?action=capabilities`

`{ webSearchConfigured, curlConfigured }` — whether a search provider is configured, and whether the curl plugin has at least one allowed URL pattern. The dialog combines this with the chosen profile's `allowWebSearch` to warn that real mode will run without the web.

---

### Chat Announcements

Ad-hoc announcement messages — system or character bubbles inserted into the chat via the Salon's "Insert Announcement" composer.

#### `POST /api/v1/chats/[id]?action=announcement`

Post an ad-hoc announcement bubble, publicly or whispered to named participants.

**Request Body**:

```json
{
  "contentMarkdown": "**Aurora:** The wardrobe has been updated.",
  "sender": {
    "kind": "character",
    "characterId": "char-uuid"
  },
  "targetParticipantIds": ["participant-uuid"]
}
```

`sender.kind` is one of `"staff"` (with `staffId`, a `systemSender` value such as `"lantern"` or `"host"`), `"character"` (with `characterId`), `"custom"` (with `displayName`), or `"fact"`. For `character` senders the referenced character must exist.

A `fact` sender (`{ "kind": "fact" }`, the dialog's Deus Ex Machina tab) posts an **established fact** with no speaker: a public Host row with `systemKind: 'established-fact'`, no participant, and `content` = `opaqueContent` = the trimmed text, written by `postEstablishedFact` (`lib/services/announcer/writer.ts`). It then enqueues `ESTABLISHED_FACT_MEMORIES`, which admits the fact verbatim as one MANUAL memory (`pass: 'established-fact'`) for every non-removed LLM seat; an enqueue failure does not undo the post. A `fact` sender with any non-null `targetParticipantIds` is a `400`.

`targetParticipantIds` is optional. Omitted, `null`, or empty posts a public announcement (the default). Otherwise the announcement is persisted as a whisper: only those participants' LLM contexts include it. The ids are **chat participant ids, not character ids**, and each is re-verified against the chat's current participants — a removed participant or an id from another chat is rejected.

**Response**: `201 Created` — `{ success: true, message: {...} }`. `400` when any target is not a current participant of this chat.

#### `POST /api/v1/chats/[id]?action=announcement-preview`

Generate an in-character rewrite of a seed announcement for an off-scene character. Does not persist — the caller (the Insert Announcement dialog) displays the proposal for operator approval, edit, or regenerate, and only the approved text is posted via `?action=announcement`.

**Request Body**:

```json
{
  "characterId": "char-uuid",
  "connectionProfileId": "profile-uuid",
  "systemPromptId": "prompt-uuid",
  "seedMarkdown": "Aurora announces the wardrobe refresh.",
  "targetParticipantIds": ["participant-uuid"]
}
```

`targetParticipantIds` carries the audience the operator has chosen for the eventual post. When present, the character is told the remark is private and is given those names in place of the room's roster, so the rewrite is phrased as an aside rather than a proclamation. Unresolvable ids are ignored here (nothing is persisted); the post action is the gate that rejects them.

**Response**: `200 OK`

```json
{
  "success": true,
  "proposedMarkdown": "Aurora steps from behind the gilded screen..."
}
```

#### `POST /api/v1/chats/[id]?action=impersonation-voice-preview`

The IN-SCENE cousin of `announcement-preview`: restate a line the operator typed while **impersonating** a character in that character's own voice. Gated on the instance setting `chat_settings.impersonationVoiceMode` on the client: `'off'` never opens the dialog, `'ask'` opens it on the draft and calls this action only when the operator presses **Restate in their voice** (or **Regenerate**), and `'always'` calls it as the dialog opens. A picker change in the dialog never re-calls it on its own. The server's own gate is the chat's impersonation overlay. Persists nothing — the caller (the Salon's *In Their Own Words* dialog) shows the proposal to the operator, who sends it, edits it, regenerates it, or sends their own draft as written. The chosen line then posts through the ordinary `POST /api/v1/messages` send path, attributed to the seat exactly as it would be without the rewrite.

Unlike the off-scene rehearsal, the character is given their full per-turn system prompt (identity stack, roleplay template, Taboo, standing instructions — never tool instructions) plus the last 12 played messages shaped as that seat would see them, so the restatement answers the moment it lands in.

**Request Body**:

```json
{
  "participantId": "participant-uuid",
  "seedMarkdown": "I tell him I'll take the job, but only for double.",
  "connectionProfileId": "profile-uuid",
  "systemPromptId": "prompt-uuid"
}
```

`participantId` is a **chat participant id, not a character id**, and must be a present CHARACTER seat listed in the chat's `impersonatingParticipantIds` — the server re-derives the impersonation from the chat row and never trusts the client's claim. `connectionProfileId` and `systemPromptId` are optional operator overrides from the dialog's pickers; omitted, the seat's own selections are used (the impersonation overlay leaves them intact), falling back to the character's defaults and then the instance default. A chat the Concierge has flagged follows its turns onto the uncensored route.

**Response**: `200 OK`

```json
{
  "success": true,
  "proposedMarkdown": "*She lets the silence sit before she answers.* \"I'll take it. Double, or find another fool.\"",
  "profileName": "Sonnet (roleplay)",
  "modelName": "claude-sonnet-5"
}
```

`404` when the participant or character is unknown. `400` when the seat is not a present character seat, is not being impersonated, has no connection profile to rewrite with, or when the provider call fails — the dialog treats a `400` as a recoverable failure and keeps *Send as written* available.

---

### Chat Informs

An **Inform** is an out-of-character passage the operator hands to one or more LLM-controlled seats. Each target receives it verbatim as its own system block immediately after their system prompt on their next generation, and it is then consumed for them. The transcript keeps a *record* — a Host message (`systemSender: "host"`, `systemKind: "inform"`) carrying exactly what was typed, public when every eligible seat was targeted and whispered to the targets otherwise. **The record never reaches a model**; it is stripped from every character's context.

A **standing** inform (`permanent: true`) is the exception to "consumed once": it is delivered on every generation its targets make in this chat until withdrawn with `cancel-inform`. It is scoped to the chat and never leaves it.

#### `POST /api/v1/chats/[id]?action=inform`

**Request Body**:

```json
{
  "contentMarkdown": "You notice the clock has stopped.",
  "targetParticipantIds": ["participant-uuid"],
  "permanent": false
}
```

`permanent` is optional and defaults to `false` (a one-shot inform). `targetParticipantIds` carries **chat participant ids, not character ids**. `null` means every eligible seat at post time. An eligible seat is a `CHARACTER` participant with `controlledBy: "llm"` that has not been removed — silent and absent seats are valid targets (they receive the inform whenever they next generate); user-controlled seats are never targets. When an explicit list covers every eligible seat it is treated as `null`, so the public/whisper distinction follows actual coverage rather than how the operator clicked.

**Response**: `201 Created`

```json
{
  "success": true,
  "batchId": "batch-uuid",
  "targetParticipantIds": null,
  "permanent": false,
  "message": { "id": "message-uuid", "systemKind": "inform", "...": "..." }
}
```

`targetParticipantIds` in the response is the *resolved* audience: `null` for a public record, the target list for a whisper. A record-write failure does not fail the post — `message` is then `null` and the batch is created regardless.

`400` when an id is not a current participant of this chat, when an id names a seat that is not LLM-controlled, or when the chat has no LLM-controlled seat at all. `404` when the chat is unknown.

#### `GET /api/v1/chats/[id]?action=informs`

The batches still in force — pending one-shots and standing informs — for the composer's pending chip.

**Response**: `200 OK`

```json
{
  "batches": [
    {
      "batchId": "batch-uuid",
      "contentMarkdown": "You notice the clock has stopped.",
      "createdAt": "2026-01-01T21:14:00.000Z",
      "recordMessageId": "message-uuid",
      "permanent": false,
      "pendingParticipantIds": ["participant-uuid"]
    }
  ]
}
```

Rows whose seat is no longer in the chat are omitted, and a batch left with no pending seat is dropped entirely. A standing batch lists every target still seated, whether or not it has been delivered.

#### `POST /api/v1/chats/[id]?action=cancel-inform`

**Request Body**: `{ "batchId": "batch-uuid" }`

Deletes only the batch's *pending* rows — or, for a standing batch, every row of it, since withdrawal is the only way it ends. A seat that already read a one-shot passage keeps its consumed row, so a later swipe of that turn still re-applies it. When nothing in the batch was ever delivered (for a standing row, `consumedAt` stamps its first delivery) the record message is deleted too — it would otherwise document something that never happened; when anything was consumed the record stays and only the remaining targets are dropped. Publishes the `chats` realtime hint explicitly, since deleting pending rows touches no message row.

**Response**: `200 OK` — `{ "success": true, "removed": 2, "recordDeleted": true }`. `404` when the batch is unknown; `400` when it belongs to another conversation.

---

### Chat Documents (Document Mode)

The chat-scoped Document Mode actions. All are `POST /api/v1/chats/[id]?action=<action>` with a JSON body, and all resolve paths with the operator override. The standalone, chat-less equivalents are under [Documents](#documents-standalone-document-mode). `scope` is `'project' | 'document_store' | 'general'` (default `'project'`; `project` with no `filePath` on a chat with no project falls back to `general`). `general` is the Quilltap General store. `mountPoint` names the store for `document_store`: a request may give the store's id, its name, or a name it used to carry (`matchStoreRef`). Open documents persist as `chat_documents` rows, which record the store by **id** so they survive a rename of the store; `chatDocumentId` is a row id. A `document` object is `{ id, filePath, scope, mountPoint, mountPointName, displayTitle }`: `mountPoint` is the store's id (what the client sends back to read, write or reopen), `mountPointName` the name it carries now, for display; both are `null` outside a document store. A row written before ids were recorded may still hold a name in `mountPoint` until the next boot rewrites it. An unknown chat is a `400 Chat not found`. Mutating actions post a Librarian announcement and return it as `librarianMessage` (or `null`).

| Action | Body | Response |
|---|---|---|
| `open-documents` | — | `{ documents }` — every open document, oldest first; content is fetched per document with `read-document` |
| `recent-documents` | — | `{ documents }` — this chat's documents first, then recent ones from other chats, deduped by file identity and capped; each adds `chatId`, `isActive`, `fromCurrentChat`, `updatedAt` |
| `open-document` | `{ filePath?, title?, scope?, mountPoint?, targetFolder?, mode?: 'split'\|'focus' }` | `{ document, content, mtime, viewer?, librarianMessage }` — a store file that is not text (image, PDF, `.docx`, other binary) opens read-only: `content` is empty, `mtime` absent and `viewer` names it (see below); no `filePath` creates a blank document in `targetFolder`; a missing named file is a **404**; sets the chat's `documentMode` (default `split`) |
| `close-document` | `{ chatDocumentId? }` | `{ success }` — omitted id closes the earliest-opened; `documentMode` returns to `normal` when the last one closes |
| `read-document` | `{ filePath, scope, mountPoint? }` | `{ content, mtime }`, or `{ content: '', viewer }` for a read-only file; unresolvable path **400**, missing file **404** |
| `resolve-document` | `{ filePath, scope, mountPoint? }` | `{ exists, kind, mountPointId }` — an existence probe that never returns bytes, used to gate clickable `qtap://` links; `mountPointId` is the id of the store the address resolved into (`null` outside a document store), so the link opens its document by id whatever name the address was written with; any resolution failure answers `{ exists: false, kind: 'other', mountPointId: null }`. The `self` mount resolves only when the chat has exactly one character participant |
| `write-document` | `{ filePath, scope, mountPoint?, content, mtime?, diffContent? }` | `{ success, mtime, librarianMessage }` — a stale `mtime` is a **409**; a read-only file is a **400**; a store that is being converted is a **423** with the reason in `error` (so are `open-document` creating a file, `rename-document` and `delete-document`); `diffContent` makes the Librarian announce the save |
| `rename-document` | `{ newTitle, chatDocumentId? }` | `{ document, librarianMessage }` — `newTitle` is the new basename in the same directory (old extension inherited when omitted, separators rejected); other chats' recent-document rows follow the rename |
| `delete-document` | `{ chatDocumentId? }` | `{ success, librarianMessage }` — deletes the underlying file, closes the document and recomputes `documentMode` |

**Read-only files.** Document Mode edits text files only. For any other file in a document store, `open-document` and `read-document` return `viewer: { mountPointId, relativePath, fileName, fileType, fileSizeBytes, originalMimeType, updatedAt }` (`DocumentViewTarget`, `lib/folder-browser/document-actions.ts`) and never read the bytes as text; the client shows them through `GET /api/v1/mount-points/[id]/files/<path>?raw=1` (and `?action=render-html` for `.docx`). The decision is `viewTargetFor` (`lib/documents/core/view-target.ts`). A file outside a store (the legacy project and general areas) has no viewer and is read as before. The standalone `/api/v1/documents` actions behave the same way.

### Chat Photo Albums

#### `GET /api/v1/chats/[id]?action=photo-albums`

Returns the list of photo-album targets the Salon's Save-Image dialog can offer for a given chat: each chat participant with a character vault, the project's own mount point (`officialMountPointId`) if any, every document store linked to the project, and the instance-wide "Quilltap General" mount point. Exactly one option is flagged `isDefault: true` (preference order: active impersonated user character → first user-controlled participant with a vault → Quilltap General).

**Response**: `200 OK`

```json
{
  "albums": [
    {
      "mountPointId": "mp-uuid",
      "name": "Alice",
      "kind": "character",
      "characterId": "char-uuid",
      "participantId": "participant-uuid",
      "isUserCharacter": true,
      "isDefault": true
    },
    {
      "mountPointId": "mp-uuid-2",
      "name": "Project Notes",
      "kind": "project"
    },
    {
      "mountPointId": "mp-uuid-3",
      "name": "World Bible",
      "kind": "document-store"
    },
    {
      "mountPointId": "mp-uuid-4",
      "name": "Quilltap General",
      "kind": "general"
    }
  ]
}
```

`kind` is one of `"character"`, `"project"`, `"document-store"`, or `"general"`.

---

### Chat Gallery

Every image that exists in one conversation, whatever produced it, and a save
that works on all of them. Backed by the single enumerator in
`lib/photos/chat-gallery.ts` — nothing else re-derives "which images are in
this chat".

#### `GET /api/v1/chats/[id]?action=gallery`

List the chat's images across all nine ways one reaches a conversation:
uploads and library links, `generate_image` output, images from either Generate
Image entry point, `show_image` re-shows of kept album pictures, Librarian
attaches from a document store, Lantern story backgrounds (including superseded
ones), Aurora avatar repaints (likewise), the cast's standing portraits, and
images referenced only by a Markdown `![](…)` in message prose.

Entries are deduped by content hash where known and by `(idKind, id)`
otherwise, and sorted newest first; a standing portrait carries its character's
`createdAt`, so portraits land at the end of the roll.

**Response**: `200 OK`

```json
{
  "entries": [
    {
      "id": "file-uuid",
      "idKind": "file",
      "url": "/api/v1/files/file-uuid",
      "filename": "a-backdrop.webp",
      "mimeType": "image/webp",
      "size": 214512,
      "width": 1024,
      "height": 1024,
      "sha256": "…",
      "createdAt": "2026-09-05T18:22:01.000Z",
      "source": "story-background",
      "characterId": null,
      "characterName": null,
      "messageId": null,
      "isCurrent": true,
      "deletable": false,
      "linkSummary": { "count": 1, "linkers": [] }
    }
  ],
  "counts": {
    "story-background": 3,
    "avatar": 2,
    "portrait": 2,
    "generated": 4,
    "attachment": 1,
    "kept": 1,
    "inline": 0
  },
  "total": 13
}
```

- **`idKind`** — `"file"` for a `files.id`, `"link"` for a
  `doc_mount_file_links.id`. Both species appear in `attachments`, in
  `chats.characterAvatars` and in `characters.defaultImageId`, so every
  consumer must branch on this rather than guess. `DELETE /api/v1/chat-files/[id]`
  accepts only the `"file"` species.
- **`source`** — one of `story-background`, `avatar`, `portrait`, `generated`,
  `attachment`, `kept`, `inline`.
- **`isCurrent`** — the background the chat is showing, or the avatar a
  character is presently wearing. Superseded backgrounds and repaints stay on
  the roll; this is what tells them apart.
- **`deletable`** — true only where the chat itself minted the record: sources
  `attachment`, `generated`, `story-background` and `avatar`, with
  `idKind: "file"`, and never the one currently on display. A portrait belongs
  to its character; a kept or inline image belongs to an album or a vault.

**Errors**: `404` when the chat does not exist; `500` when the enumerator
fails (never a silently empty roll).

#### `POST /api/v1/chats/[id]?action=save-image`

Save any image in the chat's gallery into a chosen photo album — the
chat-scoped twin of
`POST /api/v1/chats/[id]/messages/[messageId]?action=save-image`. Same body,
same album service (`lib/photos/save-image-to-album.ts`), same attribution rule
(`lib/photos/save-attribution.ts`). The difference is the guard: the message
route asks whether the image is attached to that message, and half the gallery
has no message at all, so this route asks whether the image is in this chat's
gallery.

**Request**:

```json
{
  "fileId": "file-uuid-or-link-uuid",
  "mountPointId": "mp-uuid",
  "caption": "The drawing room, after the rain",
  "tags": ["estate", "interior"]
}
```

**Response**: `200 OK`

```json
{
  "saved": true,
  "mountPoint": "Amelia",
  "relativePath": "photos/2026-09-05T18-22-01.000Z-the-drawing-room.webp",
  "linkId": "link-uuid",
  "keptAt": "2026-09-09T11:04:00.000Z",
  "fileId": "file-uuid",
  "sha256": "…"
}
```

**Errors**: `400` when the body is malformed, when `fileId` names no image in
this chat's gallery, or on any album error other than a duplicate; `404` when
the chat does not exist; **`409`** when the album already holds these bytes,
with `code: "ALREADY_SAVED"`, `relativePath` and `keptAt` naming the existing
copy.

---

### Photo Gallery

The user's personal image gallery: a roll-up of the `photos/` folder in every enabled non-character store, deduped by SHA-256. Saves land in `<userUploadsMountPointId>/photos/`. Character vaults are left out of the roll-up; each one is that character's own album. Backed by `lib/photos/user-gallery-service.ts`.

#### `GET /api/v1/photos`

List the user's gallery. Supports optional `q`, `tag` (repeatable), `limit` and `offset`. With `album=<mountPointId>`, lists that one store's `photos/` folder instead, character vaults included. Returns `404` for an unknown or disabled album.

#### `GET /api/v1/photos?action=albums`

Every album the `/photos` selector offers, as `{ albums: PhotoAlbumOption[] }` (`listAllPhotoAlbumOptions`): characters (archived vaults left out), projects, document stores and Quilltap General.

#### `POST /api/v1/photos`

Save an image to the gallery. Body: exactly one of `fileId` (an image-v2 `FileEntry` id) or `linkId` (an album picture's `doc_mount_file_links.id`, which has no `FileEntry`), plus optional `caption`, `tags` and `chatId`; giving both or neither is a `400`. Saving the same image twice is rejected with a clear error (SHA-256 dedupe). **Response**: `201 Created`.

#### `GET /api/v1/photos/[id]`

Get a single gallery entry with its link summary. `[id]` is a `doc_mount_file_links.id` (the `linkId` returned by list/save).

#### `DELETE /api/v1/photos/[id]`

Remove a gallery entry. Refuses a link in a character vault: use `DELETE /api/v1/characters/[id]/photos/[linkId]` for those. Cascades to chunks; garbage collection drops the underlying file row if this was its last link.

---

### Chat Files

Upload and list files associated with a chat.

#### `GET /api/v1/chats/[id]/files`

List files for a chat, including both uploaded attachments and generated images. Files are sorted by creation time, newest first.

**Response**: `200 OK`

```json
{
  "files": [
    {
      "id": "file-uuid",
      "filename": "document.pdf",
      "filepath": "/api/v1/files/file-uuid",
      "mimeType": "application/pdf",
      "size": 12345,
      "url": "/api/v1/files/file-uuid",
      "createdAt": "2026-01-15T12:00:00.000Z",
      "type": "chatFile"
    }
  ]
}
```

**File Types**:
- `chatFile` - User-uploaded attachment
- `generatedImage` - AI-generated image

#### `POST /api/v1/chats/[id]/files`

Upload a file for a chat. Uses `multipart/form-data`.

One `?action=` value diverts this route before the upload flow: `?action=attach-mount-file`
attaches a file that already lives in a document store (below) — the attachment picker's only
write, the General source included. Without an action the body is read as form data.

#### `POST /api/v1/chats/[id]/files?action=attach-mount-file`

Attach a Scriptorium file to the chat without re-uploading it.

**Request Body**: `{ "mountPointId": "mount-uuid", "relativePath": "notes/chapter-3.md" }` — both
required, both `400` when missing.

Blob-backed files attach from their blob row. Native-text files (`.md` / `.txt` / `.json`) PUT into
a database store become documents with no blob row; those are served to the Librarian as documents
instead, so the picker's own listings all attach (bug 38). A path with neither a blob nor a
document row is refused. `404` when the mount-point file does not exist.


**Request**: `multipart/form-data`
- `file` (required) - The file to upload
- `resolution` (optional) - Conflict resolution: `"replace"`, `"rename"`, `"skip"`
- `conflictingFileId` (optional) - ID of the conflicting file when resolving duplicates

**Response (success)**: `200 OK`

```json
{
  "file": {
    "id": "file-uuid",
    "filename": "document.pdf",
    "filepath": "/api/v1/files/file-uuid",
    "mimeType": "application/pdf",
    "size": 12345,
    "url": "/api/v1/files/file-uuid"
  }
}
```

**Response (duplicate detected)**: `200 OK`

```json
{
  "duplicate": true,
  "conflictType": "exact_match",
  "existingFile": { ... },
  "newFile": { ... }
}
```

---

### Chat File Operations

Operations on individual chat file entries.

#### `POST /api/v1/chat-files/[id]?action=tag`

Tag a chat file with a character association.

The file's chat is the first `linkedTo` entry that resolves to a chat (`linkedTo` also holds message ids). `404` when the file is missing, when no entry resolves to a chat, or when the character is missing.

**Request Body**:

```json
{
  "tagType": "CHARACTER",
  "tagId": "character-uuid"
}
```

**Response**: `200 OK`

```json
{
  "data": {
    "fileId": "file-uuid",
    "tagType": "CHARACTER",
    "tagId": "character-uuid"
  }
}
```

#### `DELETE /api/v1/chat-files/[id]`

Delete a chat file and its physical storage.

The file's chat is found as for `?action=tag`. `404` when the file is missing or no `linkedTo` entry resolves to a chat; nothing is deleted then.

**Response**: `200 OK`

```json
{
  "success": true
}
```

---

### Chat qtap:// Target

#### `GET /api/v1/chats/[id]/qtap-target`

Resolves a `qtap://` address through the same chat access rules as the Salon's Document Mode, then streams the raw bytes. Used by global `qtap://` image links so non-Salon surfaces (e.g. the fullscreen image viewer) can reuse chat-scoped document resolution.

**Query Parameters**:

| Parameter | Description |
|-----------|-------------|
| `scope` | The doc-edit scope the address resolves within |
| `filePath` | The target file path inside the resolved store |
| `mountPoint` | The mount point / store the address targets |

**Response**: `200 OK` — the raw file bytes with the resolved content type. `404` if the target does not resolve.

---

### Chat Messages (Send & Stream)

Chat-scoped message send and per-message actions. (The collection read/edit endpoints are under [Messages](#messages) below.)

#### `POST /api/v1/chats/[id]/messages`

Send a message and receive the streaming LLM response. Returns `text/event-stream` (SSE). HTTP concerns only — the business logic is delegated to the chat message orchestrator service.

#### `POST /api/v1/chats/[id]/messages/[messageId]?action=override-danger-flag`

Override the Concierge danger flags on a message.

#### `POST /api/v1/chats/[id]/messages/[messageId]?action=retry-uncensored`

"Try uncensored" on a text line (Concierge overhaul phase 5). Regenerates the assistant message as a
new swipe (same semantics as `POST /api/v1/messages/[id]?action=swipe`: context strictly before the
target, informs re-applied and never consumed) on the Concierge's uncensored text understudy
(`resolveUncensoredTextUnderstudy`, excluding the responder's profile and every connection profile
on the target's trail). The swipe's `routeTrail` keeps the original's refused/failed rows and ends
on the understudy with `via: "concierge"`. Never changes the chat's Concierge state; off duty does
not block it.

- Without `stream=1`: `201 Created` with `{ "message": <swipe> }`.
- With `&stream=1`: `text/event-stream`, the same narration as the swipe stream (`status`,
  `content` deltas, cumulative `reasoning`, then `swipeDone` with the persisted swipe, or an `error` frame).

**Errors**: `404` chat or message; `400` for a non-assistant or Staff message;
`409 { "error": "locked" }` on a Locked chat; `409 { "error": "no-understudy" }` when no uncensored
text profile is available.

#### `POST /api/v1/chats/[id]/messages/[messageId]?action=resolve-external-turn`

Resolve a Courier (manual / clipboard) placeholder turn by attaching the pasted reply.

#### `POST /api/v1/chats/[id]/messages/[messageId]?action=cancel-external-turn`

Cancel a Courier placeholder turn: delete the message and unpause the chat.

#### `POST /api/v1/chats/[id]/messages/[messageId]?action=save-image`

Save an image attached to the message into a chosen photo album. A store that already holds the picture answers **409** `{ code: 'ALREADY_SAVED', keptAt, relativePath }`.

---

### Messages

#### `GET /api/v1/messages?chatId=[id]`

Get messages for a chat.

**Query Parameters**:
- `chatId` (required) - Chat ID

**Response**: `200 OK`

```json
{
  "messages": [
    {
      "id": "msg-uuid",
      "chatId": "chat-uuid",
      "role": "assistant",
      "content": "Hello! How can I help?",
      "participantId": "participant-uuid",
      "attachments": [],
      "createdAt": "2025-01-19T10:00:00.000Z"
    }
  ],
  "count": 1
}
```

#### `GET /api/v1/messages?chatId=[id]&action=transcript&knownVersion=[n]`

The Salon's authoritative transcript read — the same projection embedded in
`GET /api/v1/chats/[id]` (attachments resolved, simple messages pre-rendered to
HTML, off-scene author cards included), built by the one shared module
`lib/chat/transcript-projection.ts`.

A realtime `{topic:'chats', id}` hint drives it, and the point of the endpoint
is that it can decline to answer at length. `knownVersion` is the chat's
`transcriptVersion` as the caller last saw it; when the counter still agrees the
response is just `{ unchanged: true, version }`. Omit `knownVersion` (or pass a
stale one) to get the whole transcript.

**Query Parameters**:
- `chatId` (required) - Chat ID
- `action=transcript` (required for this shape)
- `knownVersion` (optional) - the `transcriptVersion` the caller already has

**Response (unchanged)**: `200 OK`

```json
{ "unchanged": true, "version": 42 }
```

**Response (changed)**: `200 OK`

```json
{
  "unchanged": false,
  "version": 43,
  "messages": [
    {
      "id": "msg-uuid",
      "role": "ASSISTANT",
      "content": "Hello! How can I help?",
      "participantId": "participant-uuid",
      "attachments": [],
      "renderedHtml": "<p>Hello! How can I help?</p>",
      "createdAt": "2025-01-19T10:00:00.000Z"
    }
  ],
  "offSceneCharacters": [],
  "count": 1
}
```

#### `POST /api/v1/messages?chatId=[id]`

Send a message and get streaming response.

**Query Parameters**:
- `chatId` (required) - Chat ID

**Request Body**:

```json
{
  "content": "Hello, how are you?",
  "attachments": []
}
```

`isEstablishedFact` (optional boolean) posts the operator's line as an **established fact** (the Salon's "Deus Ex Machina"): persisted on the USER row as `chat_messages.isEstablishedFact`, framed for every model at read time by `lib/chat/established-fact.ts`. It is refused (`400`) with a non-empty `targetParticipantIds` (a fact is public) and with empty `content` (a fact needs words).

**Response**: Server-Sent Events (`text/event-stream`). Every `data:` line is one **Salon stream frame**, a tagged union on `kind` defined (and validated) in `lib/chat/stream-frames.ts`; that schema is the reference, and the client reads it only through `parseFrame`. Keep-alives are SSE comment lines (`: keep-alive`).

```
data: {"kind":"turnStart","participantId":"…","characterName":"Ada","chainDepth":0}

data: {"kind":"content","text":"I"}

data: {"kind":"content","text":"'m doing well"}

data: {"kind":"done","outcome":"finished","messageId":"msg-uuid","participantId":"…","usage":{…},"cacheUsage":null,"attachmentResults":null,"toolsExecuted":false}

data: {"kind":"chainComplete","reason":"user_turn","nextSpeakerId":null,"chainDepth":0}
```

| `kind` | Meaning |
|---|---|
| `content` | A delta of the reply (`text`) — append it. |
| `reasoning` | Cumulative thinking (`text`) — replace it. Display only. |
| `status` | A status line (`status: { stage, message, toolName?, characterName?, characterId? }`). |
| `fileProcessing` | Attachments the fallback pipeline described or converted (`info`). |
| `toolsDetected` | A batch of tool calls (`names`, `arguments`). |
| `toolResult` | One call's result (`index`, `name`, `success`, `result`, `error` on failure). |
| `turnStart` | A character is about to respond (`chainDepth` 0 before the first turn, ≥ 1 for a chained one). |
| `done` | A turn closed. `outcome` is `finished`, `skipped` (a pass), `yielded` (a bare yield to the raised hand), `stopped` (hard stop before any prose) or `empty` (with `emptyResponseReason`). Carries `messageId`, usage, `attachmentResults`, `provider` / `modelName`, `routeTrail`, reasoning, and `pendingExternalTurn` for a Courier placeholder. |
| `turnComplete` | A chained turn finished. |
| `chainComplete` | The chain stopped (`reason`, `paused`, `heldUserTurn`); the stream ends. |
| `error` | The turn failed after the stream opened (`message`, `errorType`, `details`, `userMessagePersisted`, `pendingToolResultsPersisted`). |
| `pendingExternalTurn` | The Courier parked a placeholder for a manual turn. |
| `posted` | A message the server already saved mid-turn (`what`: `carinaAnswer`, `hostAnnouncement` or `pascalResult`; `message`). |
| `storytellerRound` / `storytellerBid` / `roundOpen` | The Storyteller board. |
| `handAsked` / `handAnswered` | The operator's raised hand was taken / answered (`yielded`). |
| `confirmationResult` | The answer-confirmation check resolved (`content` only on a rewrite). |
| `swipeDone` | A swipe regeneration finished (swipe streams only). |
| `agentResult` | A one-shot agent run finished (Scenario Builder, Atlas lore, the wardrobe designer — never a Salon turn): the surface's own payload in `result`, plus `provider`, `modelName`, `usage`, `toolsExecuted` (a count). |

Any frame may carry `seat: { participantId, concurrent: true }` — a Storyteller "all at once" turn sharing the stream.

#### `GET /api/v1/messages/[id]`

Get a specific message.

#### `GET /api/v1/messages/[id]?action=edit-impact`

What editing this message would disturb (`assessMessageEditImpact`, `lib/services/chat-message/message-edit-impact.ts`). Reads only. The Salon calls it when the editor opens.

```json
{
  "impact": {
    "seenByLlm": true,
    "laterLlmCalls": 3,
    "laterCharacterLines": 1,
    "memoryCount": 2,
    "memorySource": "turn",
    "canRegenerateMemories": true
  }
}
```

- `laterLlmCalls` — `llm_logs` rows for the chat created after the message, less its own `CHAT_MESSAGE` / `TOOL_CONTINUATION` rows (and its swipe siblings').
- `laterCharacterLines` — character lines after it; the signal when logging is off. `seenByLlm` is true when either is non-zero.
- `memorySource` — `turn` (a conversation line: memories of its whole extraction turn), `carina`, `established-fact`, or null (other Staff rows).
- `canRegenerateMemories` — memories exist and a profile is available to extract with (`resolveChatExtractionProfileId`; an established fact needs none).

#### `PUT /api/v1/messages/[id]`

Edit any message — the operator's, a character's, or a Staff row's. Clears the row's `opaqueContent` when it has one, so opaque chats send the edited text.

**Request Body**:

```json
{
  "content": "Updated message content",
  "regenerateMemories": true
}
```

`regenerateMemories` (optional): after the write, retire the memories the old text formed (`retireMemories`, reason `message-edit`) and enqueue the source's job to form them again — a `MEMORY_EXTRACTION` turn job with `backfill: true`, a `CARINA_MEMORY_EXTRACTION`, or an `ESTABLISHED_FACT_MEMORIES`. Nothing is retired when no profile is available.

**Response**: `{ "message": {...}, "memoriesRetired": 2, "memoryJobId": "…" | null, "memoryRegenerateFailed": false }`

#### `DELETE /api/v1/messages/[id]`

Delete a message.

**Query Parameters**:
- `deleteMemories=true` - Also delete associated memories

#### `POST /api/v1/messages/[id]?action=swipe`

Generate alternative response (swipe).

**Request Body** (optional):

```json
{ "swipeIndex": 2 }
```

With `swipeIndex`, switches the group to that existing variant instead of
generating. Without it, generates a new one.

**Query Parameters**:
- `stream=1` — narrate the regeneration as `text/event-stream` instead of
  waiting for it. Only meaningful when generating (no `swipeIndex`).

**Response** (default): `201 Created` — `{ "message": <the new swipe> }`

**Response** (`stream=1`): `200 OK`, `text/event-stream`. Frames, in order:

| Frame | Meaning |
|---|---|
| `{"kind":"status","status":{"stage","message",…}}` | A step of the regeneration. Stages: `gathering`, `sending`, `regenerating`, `saving`. |
| `{"kind":"content","text":"…"}` | A **delta** of the new line — append it. |
| `{"kind":"reasoning","text":"…"}` | **Cumulative** reasoning so far — replace it. DISPLAY ONLY. |
| `{"kind":"swipeDone","message":{…}}` | The persisted swipe. Always last on success. |
| `{"kind":"error","message","errorType","details"}` | The generation failed *after* the stream opened. |

These are Salon stream frames (`lib/chat/stream-frames.ts`).

A failure *before* the stream opens (unknown message, non-assistant message,
staff message) is an ordinary JSON error response, so callers should check
`res.ok` before reading the body as a stream.

#### `POST /api/v1/messages/[id]?action=reattribute`

Reattribute a message to a different participant.

**Request Body**:

```json
{
  "newParticipantId": "participant-uuid"
}
```

---

### Memories

Memories are accessed via query parameters to filter by character, chat, or message.

#### `GET /api/v1/memories`

Get memories with filtering.

**Query Parameters** (at least one required):
- `characterId` - Filter by character
- `chatId` - Filter by chat
- `messageId` - Filter by message

With `characterId` these narrow and order the list:
`source` (`AUTO` | `MANUAL` | `CONSOLIDATED` — digests), `tier` (`hot` | `cold`; omitted lists both,
an unknown value is ignored), `search`, `minImportance`, `sortBy`, `sortOrder`, `limit`, `offset`.
`sortBy` is one of `createdAt` (default), `updatedAt`, `importance`, `reinforcedImportance`,
`reinforcementCount`, `lastAccessedAt`, `occurredAt`; an unknown value is a 400. `limit` (1-200)
pages the list and `offset` skips rows; without `limit` every matching row is returned (`offset` is
ignored). Filtering and sorting are identical with and without `limit`, and `totalCount` is the number of
matching rows.

Every row also carries `tier` (`hot` active / `cold` archived), `supersededById` (the digest that
replaced an archived row, else `null`), `consolidatedFrom` (the member ids a digest was folded from)
and `consolidatedAt`.

**Response**: `200 OK`

```json
{
  "memories": [
    {
      "id": "memory-uuid",
      "characterId": "char-uuid",
      "content": "Alice likes tea",
      "summary": "Preference for tea",
      "importance": 0.8,
      "hasEmbedding": true,
      "createdAt": "2025-01-19T10:00:00.000Z"
    }
  ],
  "count": 1
}
```

#### `POST /api/v1/memories`

Create a memory by hand. The row always goes through the memory gate, is always stored with
`source: "MANUAL"` and `witnessedContext: "manual"`; a client-sent `source` or `skipGate` is ignored.

**Request Body**:

```json
{
  "characterId": "char-uuid",
  "content": "Alice likes tea",
  "summary": "Preference for tea",
  "keywords": ["tea"],
  "importance": 0.8,
  "aboutCharacterId": "char-uuid",
  "chatId": "chat-uuid",
  "projectId": "project-uuid",
  "kind": "episodic",
  "occurredAt": "2026-10-01T18:00:00Z",
  "entities": ["The Copper Kettle"]
}
```

`characterId`, `content` and `summary` are required and are trimmed; blank text is a `400`
before admission runs. `projectId`, when omitted, is taken from `chatId`'s chat if it belongs to
a project. An unknown `projectId` or `chatId` returns `404`.

**Response**: `201 Created` with `{ memory, action }` when a row was inserted (`action` is
`insert` or `insert-linked`); `200 OK` with `{ memory, action }` carrying the *existing* row
when admission folded the write into it (`reinforce`, `absorb` or `promote-and-reinforce`).
The write goes through `admitCandidate` (`lib/memory/admission`) like every extracted memory,
with one rule of its own: a hand-written memory never folds into an extracted (`AUTO`) row — it
is inserted and linked to it instead. Folded into a `MANUAL` row or a digest, it raises that
row's `importance` to the requested one when higher (`reinforcedImportance` recomputed); the
row keeps its source. When admission writes nothing the response says why: `400` when the text
was blank, `502` when the embedding could not be generated (the edit route answers the same
way). While a re-embed is part way through, rows whose stored vectors cannot be compared with the
new one are still checked for duplicates: admission finds likely matches among them by word and
scores those few by re-embedding their text.

#### `GET /api/v1/memories/[id]`

Get a specific memory. Reading a memory does not stamp `lastAccessedAt` — only delivery to a
model counts as an access.

#### `PUT /api/v1/memories/[id]`

Update a memory. `content` and `summary` are trimmed; a blank value is a `400`. Goes through
`updateMemory` (`lib/memory/admission/update-memory.ts`): a change to `content` or
`summary` re-embeds the row and updates its vector; an `importance` change recomputes
`reinforcedImportance`; `relatedMemoryIds` must name existing memories of the same character
(otherwise `400`) and is written on both sides of each link; the character's frozen archive is
invalidated and `memories` is published; editing a hot consolidation digest rewrites its
`Commonplace/` mirror file (through `mirrorCommonplaceForSubjects`). The new embedding is generated
*before* the row is written and lands in the same update; if it cannot be generated the edit is
refused with `502` and an explanatory `error`, and the row is unchanged.

**Request Body**:

```json
{
  "content": "Alice loves tea",
  "summary": "Strong preference for tea",
  "importance": 0.9
}
```

#### `DELETE /api/v1/memories/[id]`

Delete a memory.

#### `POST /api/v1/memories?action=search`

Search memories (uses embeddings if available, falls back to keyword).

**Query Parameters**:
- `characterId` (required) - Character to search memories for

**Request Body**:

```json
{
  "query": "what does Alice like",
  "limit": 5
}
```

**Response**: `200 OK`

```json
{
  "results": [
    {
      "memory": { ... },
      "score": 0.95
    }
  ]
}
```

#### `POST /api/v1/memories?action=maintain`

Memory maintenance (memory refactor §3.9): one `MEMORY_MAINTENANCE` run per character, its phases
always in this order — `fold-near-duplicates` → `consolidate` → `demote` → `retire` → `mirror`.
The phases a manual request asks for (every phase when it names none) run whatever the
`memoryMaintenance.enabled` / `memoryConsolidation.enabled` switches and the per-phase toggles say;
the job records them as `exemptPhases`. Phases a scheduled or watermark request asked for obey
them, even after a manual request has been merged into the same waiting job. `retire` always needs
`coldRetentionDays`.

**Request Body**: `{ characterId?, phases?, dryRun?, settings? }`. `phases` is a non-empty list of
the five names; naming `consolidate` brings `mirror` with it (`withImpliedPhases`). `settings` is `{ consolidation?: Partial<MemoryConsolidationSettings>,
maxClustersPerRun?, cap? }` (`cap` an integer 100–100,000; otherwise the character's own).

- `dryRun: true` runs **in-process**, writes nothing, and is bounded like the consolidate dry run
  (`maxClustersPerRun` default 10, at most 40; 120 s budget). With `characterId`: `{ success,
  dryRun: true, report }`, a `MaintenanceReport` — `phases[]` (`{ phase, status: 'ran' | 'skipped',
  skippedBecause?, durationMs }`), `fold` (`eligible`, `deferred` (rows past the 2,000-per-bucket comparison bound), `groups[]` of `{ survivorId, absorbedIds,
  minCosine }`, `folded`), `consolidation` (a `ConsolidationReport`), `demote` (`cap`, `hotTotal`,
  `demotable`, `protected`, `excess`, `demoted`, `demotedIds`), `retire` (`retentionDays`,
  `retired`, `retiredIds`), `mirror` (`subjects`, `filesWritten`, `deferredToCommit`). Without
  `characterId` a dry run is allowed only for phases that never call a model (no `consolidate`) and
  returns `{ success, dryRun: true, reports: MaintenanceReport[] }`, one per live character.
- otherwise one job is enqueued for the character — or one per character the user owns — each
  deduped per character: a waiting job widens to the phases asked for; a running one never absorbs
  the request (a new job waits, and starts once the running one has finished). **Response**: `{ success,
  dryRun: false, jobId, jobIds }`.

`404` for an unknown character; `400` for a malformed body or a user-wide dry run that would
consolidate. `settings.consolidation` is a patch: only the knobs sent override the stored ones (bug
244). `clusterThreshold` there applies dry or real (a real run carries it in the job payload, bug
223), whichever embedding provider is the default.

The Phase F aliases `?action=housekeep` (GET and POST), `housekeep-sweep`, `consolidate` and
`housekeeping-config` were removed in Phase G; each is now `400 Unknown action`. Their equivalents:
`maintain` with `phases: ['demote', 'retire']` (with or without `characterId`), `maintain` with
`phases: ['consolidate']`, and `maintenance-config`.

#### `POST /api/v1/memories?action=repair`

The memory graph repair behind `quilltap memories validate --repair` (`repairMemoryGraph`,
`lib/memory/repair.ts`). Finds links that name a row which no longer exists — in
`relatedMemoryIds`, digests' `consolidatedFrom`, and members' `supersededById` — and rows with no
embedding. A live run scrubs the links with the retirement's own removal deltas
(`scrubDanglingMemoryLinks`; a member whose digest is gone keeps its tier; a digest every one of
whose members is gone is retired through `retireMemories`, invariant 8) and queues up to 2,000
`EMBEDDING_GENERATE` jobs under the default embedding profile, in one batch (a row that already has
a pending job is skipped and not counted). With `characterId`, only that holder's rows are written.
A scan that fails is a `500`, never an empty report.

**Request Body**: `{ characterId?, dryRun? }` (omitted `characterId`: every memory in the instance;
`dryRun` defaults to false).

**Response**: `200 OK` — `{ success, report: { dryRun, characterId, found: { related: { links, rows },
consolidatedFrom: { links, digests }, supersededBy, missingEmbeddings }, repaired?: {
relatedRowsTouched, digestsTouched, digestsRetired, membersCut, charactersAffected, embeddingJobsQueued,
embeddingSkippedReason? } } }`. `404` for an unknown character, `400` for a malformed body.

#### `GET /api/v1/memories?action=maintenance-status`

The parent's maintenance ledger. **Query Parameters**: `characterId` (optional; omitted, every
character the ledger knows). **Response**: `{ success, ledger: [{ characterId, lastRun: { [phase]:
{ at, reason } }, lastSummary, lastDemotion: { at, demoted, excess, effective } | null }] }`. The
ledger lives in server memory and is seeded once per process from recent `MEMORY_MAINTENANCE` job
rows.

#### `POST /api/v1/memories?action=embeddings`

Generate embeddings for memories missing them.

**Query Parameters**:
- `characterId` (required) - Character to generate embeddings for

#### `GET /api/v1/memories?action=embeddings`

Embedding coverage for one character.

**Query Parameters**:
- `characterId` (required)

**Response**: `200 OK` — `{ total, withEmbeddings, withoutEmbeddings, percentComplete, embeddingProfileConfigured, embeddingProfileName }`.

#### `PUT /api/v1/memories?action=embeddings`

Rebuild the vector index for one character. Since 4.10 the index *is* the memory rows
(`memories.embedding` + `memories.tier`), so this drops the in-process cache and reloads it from
them; each vector arrives with its row's tier, so cold rows stay out of hot-only recall. `PUT`
without `?action=embeddings` is a `400`.

**Request Body**: `{ "characterId": "char-uuid" }`

**Response**: `200 OK` — `{ message, indexed, failed }`: `indexed` vectors now in the index, and
`failed` memories with no embedding (fill them with `POST ?action=embeddings`).

#### `POST /api/v1/memories?action=anchor-gate-probe`

Measurement-only developer tool (wrapped by `quilltap anchor-probe`). Re-embeds a character's most
recent memories with and without the episodic anchor line, scores each against older rows both
ways, and asks admission's decider (`decideAdmission`, with the same `ADMISSION_THRESHOLDS`
admission uses) what it would do each way. `reinforce` counts rows that would fold into an older
one (reinforce, absorb or promote); `nearDuplicate` counts rows whose fold target is a
near-duplicate (absorbed, or a cold row promoted and absorbed). Writes nothing; costs
roughly up to 7 embedding calls per sampled row.

**Request Body**: `{ "characterId": "char-uuid", "limit": 50 }` (`limit` 1–200, default 50)

**Response**: `200 OK` — `{ success, data: { characterId, sampled, anchoredRows, thresholds,
anchored: { reinforce, nearDuplicate }, anchorFree: { reinforce, nearDuplicate },
crossedOnlyWithoutAnchors, embeddingsGenerated, rows[] } }`. Each row carries `anchoredBest` /
`anchorFreeBest` (best cosine) and `anchoredAction` / `anchorFreeAction` (admission's action kind);
`crossedOnlyWithoutAnchors` counts rows that fold only anchor-free.

#### `GET` / `POST /api/v1/memories?action=maintenance-config`

Read and write the **instance-wide** memory maintenance settings (the `memoryMaintenance` instance
setting). `POST` merges the fields you send over the stored ones; both return `{ success, settings }`.

**Settings**: `enabled` (default false), `perCharacterCap` (default 2000),
`perCharacterCapOverrides` (`{ [characterId]: cap }`), `phases` (`{ foldNearDuplicates, demote,
retire }`, each default true; a partial object merges over the stored toggles). Every cap is an
integer 100–100,000 (`MemoryMaintenanceCapSchema`). The retired `mergeSimilar` /
`autoMergeSimilarThreshold` are gone.

#### `GET` / `POST /api/v1/memories?action=extraction-limits-config`

Read and write the **instance-wide** memory-extraction rate limits. `POST` merges over the stored
values; both return `{ success, settings }`. Shown on the Extraction Grain card since Phase G.

**Settings**: `enabled` (false), `maxPerHour` (integer 1–10,000, 20), `softStartFraction` (0–1, 0.7),
`softFloor` (0–1, 0.7).

Every `*-config` write validates through the façade's own schema as a patch (`patchSchemaOf`): an
omitted field keeps its stored value (bug 244).

#### `GET` / `POST /api/v1/memories?action=recall-config`

Read and write the **instance-wide** recall settings. `POST` merges over the stored values; both
return `{ success, settings }`.

**Settings**: `scopePolicy`, `expandRelated`, `perTurnConversationSummaries` (the Settings →
Memory → Recall Relevance switch that re-runs the past-conversation search every turn, reusing the
vector the turn's memory search already embedded).

#### `GET` / `POST /api/v1/memories?action=consolidation-config`

Read and write the **instance-wide** consolidation settings (`instance_settings['memoryConsolidation']`).
`POST` merges a partial patch over the stored values; both return `{ success, settings }`.

**Settings**: `enabled` (default false), `connectionProfileId` (null → cheap LLM), `clusterThreshold`
(0–1, 0.72; neural default profiles), `tfidfClusterThreshold` (0–1, 0.30; used instead when the default
embedding profile is BUILTIN), `minClusterSize` (3), `maxClusterSize` (30), `matureAfterDays` (7), `maxClustersPerRun`
(40), `watermark` (150), `coldRetentionDays` (null → never delete cold rows).

#### `GET` / `POST /api/v1/memories?action=extraction-mode-config`

Read and write the **instance-wide** grain of the extractor's OTHER pass
(`instance_settings['memoryExtractionMode']`). Same merge semantics; returns `{ success, settings }`.

**Settings**: `otherPass` (`turn` | `fold` | `hybrid`, default `hybrid`), `perTurnOtherFloor` (0–1,
0.75), `foldCandidatesPerSubject` (3).

#### `GET /api/v1/memories?action=backfill-embeddings`

Progress for the embedding backfill: `{ success, progress: { remaining, inFlight } }`, where
`remaining` counts memories with no embedding and `inFlight` counts this user's PENDING/PROCESSING
`EMBEDDING_GENERATE` jobs whose payload `entityType` is `MEMORY`.

#### `POST /api/v1/memories?action=backfill-embeddings`

Start the backfill. Optional body `{ characterId?, batchSize? }` narrows it to one character and
sets the batch size.

#### `GET /api/v1/memories?action=character-memory-counts`

Every character owned by this user with its memory counts as the maintenance cap sees them,
sorted by `demotable` descending so the characters nearest their cap surface first. Returns
`{ success, characters: [{ id, name, memoryCount, hotTotal, demotable, protected, cold }] }`.
`demotable` is hot AUTO rows — the only number the cap is measured against; `protected` is hot
MANUAL rows and consolidation digests, which never count against it; `memoryCount` is the total
across both tiers.

#### `POST /api/v1/memories?action=regenerate-all`

Wipe and re-extract every memory. Pressing it again is an explicit "kill the previous sweep and
start over": all PENDING/PROCESSING `MEMORY_REGENERATE_ALL`, `MEMORY_REGENERATE_CHAT` and
`MEMORY_EXTRACTION` jobs are deleted before the fresh fan-out is
enqueued. The standard and dangerous-compatible cheap profiles are resolved up front and travel in
the job payload, so the fan-out is self-contained.

#### `GET /api/v1/memories?action=regenerate-all`

Status of the sweep: `{ success, inFlightFanOut, inFlightWipes, inFlightExtractions, inFlight }`.

---

### Tags

#### `GET /api/v1/tags`

List all tags.

#### `POST /api/v1/tags`

Create a tag. The body takes `name` only (1 to 50 characters); a new tag starts with `quickHide: false`. Other fields (`quickHide`, `visualStyle`) are set afterward with `PUT /api/v1/tags/[id]`.

**Request Body**:

```json
{
  "name": "Fantasy"
}
```

**Response**: `201 Created` — `{ tag }` for a new tag. If a tag with that name already exists (matched case-insensitively), nothing is created and the answer is `200 OK` — `{ tag }` with the existing tag.

#### `GET /api/v1/tags/[id]`

Get a specific tag.

#### `PUT /api/v1/tags/[id]`

Update a tag.

#### `DELETE /api/v1/tags/[id]`

Delete a tag.

---

### Files

Modern file management API (v1).

#### `GET /api/v1/files`

List files for the authenticated user.

**Query Parameters**:
- `projectId` - Filter by project ID
- `folderPath` - Filter by folder path
- `filter=general` - Return only files without a project

**Response**: `200 OK`

```json
{
  "files": [
    {
      "id": "file-uuid",
      "userId": "user-uuid",
      "originalFilename": "document.pdf",
      "filename": "document.pdf",
      "filepath": "/api/v1/files/file-uuid",
      "mimeType": "application/pdf",
      "size": 12345,
      "category": "DOCUMENT",
      "description": null,
      "projectId": "project-uuid",
      "folderPath": "/documents/",
      "width": null,
      "height": null,
      "createdAt": "2026-01-15T12:00:00.000Z",
      "updatedAt": "2026-01-15T12:00:00.000Z"
    }
  ]
}
```

#### `POST /api/v1/files?action=upload`

Upload a file via multipart/form-data. If a file with the same name already exists in the same scope (user + project + folder), the existing file is overwritten and the original file ID is preserved.

**Request**: `multipart/form-data`
- `file` (required) - The file to upload
- `projectId` (optional) - Project to associate with
- `folderPath` (optional) - Folder path within project
- `tags` (optional) - JSON array of tag associations

**Response**: `201 Created` (new file) or `200 OK` (overwrite)

#### `GET /api/v1/files/[id]`

Download a file by ID. Returns the file content with appropriate headers.

**Query Parameters**:
- `action=thumbnail` - Get thumbnail for images
- `size` - Thumbnail size (default 150, max 300)
- `download=1` - Serve as an `attachment` rather than `inline` (see below)

**Response**: File binary with `Content-Type` and `Content-Disposition` headers.

**Caching (conditional GET).** The bytes (and the thumbnail) are sent with
`Cache-Control: private, no-cache` (`REVALIDATE_CACHE_CONTROL`,
`lib/api/serve-stored-bytes.ts`) and a strong `ETag` built by `storedBytesETag`
from the row's `sha256` and `size`; a thumbnail's tag adds its edge
(`t<size>`). A request whose `If-None-Match` names that tag (or `*`; weak
validators compare by value) is answered `304 Not Modified` with the same
`ETag` and `Cache-Control` and no body, before the bytes are read or a
thumbnail generated. A row with no `sha256` gets no `ETag` and never a `304`.
Before 4.16 these routes sent `public, max-age=31536000, immutable`, which was
wrong: an overwrite upload keeps the file id and an edit on disk keeps the
storage key, so a browser kept the old bytes. A thumbnail cached on the server
is still dropped only by an overwrite upload, not by an edit on disk.

**`?download=1`** — the three routes that serve image bytes (`/files/[id]`,
`/files/proxy/[...key]`, `/mount-points/[id]/blobs/[...path]`) answer
`Content-Disposition: inline` by default, because the Salon embeds them in
`<img>` tags. Passing `download=1` (or `download=true`) switches that one header
to `attachment`; everything else about the response — content type, length,
cache headers, `X-Blob-Sha256` — is unchanged, and a non-ASCII filename still
carries its RFC 5987 `filename*`. It exists so the client can hand a URL to
`triggerUrlDownload` instead of fetching the bytes into a Blob: in the Electron
shell that streams a 4K story background to disk through `will-download` rather
than through renderer memory. Client helpers: `downloadImageUrl` /
`downloadGalleryEntry` in `lib/download-utils.ts`.

Returns `404` both when the row is absent and when the row exists but its content does not — a dangling pointer into a deleted mount point or a storage key with nothing behind it. That condition is permanent, so the client should fall back rather than retry. `500` is reserved for reads that genuinely failed (permissions, corruption, a backend that is down). The same rule applies to `GET /api/v1/files/proxy/[...key]`.

#### `DELETE /api/v1/files/[id]`

Delete a file.

**Query Parameters**:
- `force=true` - Delete even if file is linked to other entities
- `dissociate=true` - Remove all associations before deleting

**Response**: `200 OK`

```json
{
  "success": true
}
```

**Error Response** (if file has associations):

```json
{
  "error": "Bad Request",
  "message": "File is linked to other items",
  "details": {
    "code": "FILE_HAS_ASSOCIATIONS",
    "associations": {
      "characters": [...],
      "messages": [...]
    }
  }
}
```

---

### Prompt Templates

User-created system prompt templates.

- `GET /api/v1/prompt-templates` - List templates
- `POST /api/v1/prompt-templates` - Create template
- `GET /api/v1/prompt-templates/[id]` - Get template
- `PUT /api/v1/prompt-templates/[id]` - Update template
- `DELETE /api/v1/prompt-templates/[id]` - Delete template

---

### Roleplay Templates

Per-chat roleplay formatting templates.

- `GET /api/v1/roleplay-templates` - List templates
- `POST /api/v1/roleplay-templates` - Create template
- `GET /api/v1/roleplay-templates/[id]` - Get template
- `PUT /api/v1/roleplay-templates/[id]` - Update template
- `DELETE /api/v1/roleplay-templates/[id]` - Delete template

Both bodies derive from one input object (`lib/roleplay-templates/template-input.ts`, strict). Create requires `name` (1–100, trimmed), `systemPrompt` and `narrationDelimiters` (a string, a `[open, close]` pair, or `null` for unmarked prose), and takes `description` (≤ 500; blank is none), `delimiters`, `renderingPatterns`, `dialogueDetection`, `unmarkedStyle`, `markdownAsterisks`; tags are attached afterwards with the tag actions. Update takes any subset of those plus `tags`. A malformed body is the middleware's `400`.

---

### Images

Image management endpoints for uploads, AI generation, and tagging.

#### `GET /api/v1/images`

List all images.

**Query Parameters**:
- `tagId` - Filter by tag

**Response**: `200 OK`

```json
{
  "data": [
    {
      "id": "file-uuid",
      "filename": "portrait.webp",
      "filepath": "/api/v1/files/file-uuid",
      "url": null,
      "mimeType": "image/webp",
      "size": 45678,
      "width": 1024,
      "height": 1024,
      "source": "generated",
      "generationPrompt": "A portrait of...",
      "generationModel": "dall-e-3",
      "createdAt": "2026-01-15T12:00:00.000Z",
      "tags": [],
      "_count": {
        "charactersUsingAsDefault": 1,
        "chatAvatarOverrides": 0
      }
    }
  ]
}
```

#### `POST /api/v1/images`

Upload an image file or import from URL.

**Request** (upload): `multipart/form-data` with `file` field and optional `tags` JSON string.

**Request** (import from URL):

```json
{
  "url": "https://example.com/image.png",
  "tags": [{ "tagType": "CHARACTER", "tagId": "char-uuid" }]
}
```

**Response**: `201 Created`

#### `POST /api/v1/images?action=generate`

Generate images using an LLM image provider.

**Request Body**:

```json
{
  "prompt": "A portrait of a character in a garden",
  "profileId": "image-profile-uuid",
  "tags": [{ "tagType": "CHARACTER", "tagId": "char-uuid" }],
  "options": {
    "n": 1,
    "quality": "hd",
    "style": "vivid",
    "aspectRatio": "1:1",
    "orientation": "portrait"
  }
}
```

`options.orientation` (`portrait` | `landscape` | `square`, optional) asks for a shape rather than a
size: `buildImageGenParams` resolves it onto the provider's own mechanism and it outranks `size` /
`aspectRatio`. The avatar picker's Generate dialog sends `portrait`.

**Response**: `201 Created`

```json
{
  "data": [{ "id": "file-uuid", "filepath": "...", "..." : "..." }],
  "metadata": {
    "prompt": "A portrait of...",
    "provider": "OPENAI",
    "model": "dall-e-3",
    "count": 1
  }
}
```

#### `GET /api/v1/images/[id]`

Get a specific image with usage counts. `[id]` may also be an album picture's link id (`doc_mount_file_links.id`, which has no `FileEntry`): the answer is then a slim record — `id`, `linkId`, `userId`, `filename`, `mimeType` and `characterGalleryLinks` (the character vault albums holding the bytes, `{ characterId, characterName, linkId }`) — so the image viewer can open it. A link that is not an image is a `404`.

#### `DELETE /api/v1/images/[id]`

Delete an image. Fails if the image is in use as a default avatar or chat avatar override.

#### `POST /api/v1/images/[id]?action=add-tag`

Add a tag to an image.

**Request Body**:

```json
{
  "tagType": "CHARACTER",
  "tagId": "char-uuid"
}
```

#### `POST /api/v1/images/[id]?action=remove-tag`

Remove a tag from an image.

**Request Body**:

```json
{
  "tagId": "char-uuid"
}
```

---

### Mount Points (Scriptorium)

Mount points are the storage units of the Scriptorium document-store system. Each mount point is one of three kinds:

- **`filesystem`** — backed by a directory on the host filesystem (watcher tracks changes).
- **`obsidian`** — filesystem variant tuned for an Obsidian vault (skips `.obsidian/`, `.trash/` by default).
- **`database`** — bytes live entirely inside `quilltap-mount-index.db`; no `basePath` required.

Mount points have a `storeType` of `documents` (general-purpose) or `character` (a character's private vault — see [Character Vault](../characters.md)).

#### `GET /api/v1/mount-points`

List all mount points, enriched with `embeddedChunkCount` and `isUploadsStore`. `isUploadsStore`
is true on exactly one row, the Quilltap Uploads store (`instance_settings.userUploadsMountPointId`),
and on none when that store was never provisioned. The Files page and the attachment picker's
General source find the store by this flag, never by name (`useUploadsStoreId`,
`components/document-browser/UploadsStoreBrowser.tsx`).

**Response**: `200 OK`

```json
{
  "mountPoints": [
    {
      "id": "mp-uuid",
      "name": "Project Notes",
      "basePath": "/Users/me/notes",
      "mountType": "filesystem",
      "storeType": "documents",
      "includePatterns": ["*.md", "*.txt", "*.pdf", "*.docx"],
      "excludePatterns": [".git", "node_modules", ".obsidian", ".trash"],
      "enabled": true,
      "scanStatus": "idle",
      "conversionStatus": "idle",
      "fileCount": 42,
      "chunkCount": 137,
      "totalSizeBytes": 921384,
      "embeddedChunkCount": 137,
      "isUploadsStore": false,
      "createdAt": "2026-01-15T12:00:00.000Z"
    }
  ]
}
```

#### `GET /api/v1/mount-points?action=stray-files`

Count the stray files: `files` rows whose bytes sit loose in the instance's `files/` directory, in
no store. The `files/` watcher and the startup reconciliation give a file dropped there by hand a
row marked `fileStatus: 'orphaned'`; a file an earlier clean-up set aside in `/orphans/` counts
too. Nothing is changed. The rules are `lib/files/stray-files.ts`.

**Response**: `200 OK`

```json
{
  "strayCount": 3,
  "referencedCount": 1,
  "duplicateCount": 1,
  "uniqueCount": 2,
  "totalSize": 48213,
  "uniqueSize": 40112
}
```

`strayCount` is `duplicateCount + uniqueCount`. A *referenced* stray (a character's avatar or
override, a row with `linkedTo` entries, or the same bytes as one) is not stray and is never removed.
A *duplicate* has the same SHA-256 as a file already tracked. A *unique* one is held nowhere else.

#### `GET /api/v1/mount-points?action=search-files`

Find documents by file name or path. Backs the `#` document menu in the Salon composer and the
Document Mode editor (`DocReferenceTypeaheadPlugin`). Matching is a case-insensitive substring of
the file name or the relative path; nothing inside a document is searched (that is
`?action=semantic-search`). The search is `lib/mount-index/document-file-search.ts`.

**Query parameters**

- `q` — required, at least one character after trimming.
- `limit` — optional, `1`–`50`, default `20`.
- `mountPointIds` — optional, comma-separated store ids; narrows the search to those stores.

A missing `q` or an out-of-range `limit` is a `400`.

Every enabled store is searched, character vaults included, except the vaults of archived
characters (if those cannot be told apart, no character vault is searched). Documents marked
`character_read: false` are listed: the menu is the operator's.

**Response**: `200 OK`

```json
{
  "results": [
    {
      "mountPointId": "0b9c4d1e-5a7f-4c2b-8e3d-1f2a3b4c5d6e",
      "mountPointName": "Novel Drafts",
      "fileId": "6f1e2d3c-4b5a-4978-8a6b-5c4d3e2f1a0b",
      "linkId": "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d",
      "fileName": "01-opening.md",
      "relativePath": "scenes/01-opening.md",
      "uri": "qtap://Novel%20Drafts/scenes/01-opening.md"
    }
  ]
}
```

Results are ordered by match strength, and `limit` is applied after the ordering: an exact file
name, then a file-name prefix, then a file-name substring, then a path substring. Ties go to the
shorter path, then alphabetically. `fileId` is the `doc_mount_files` row and `linkId` the
`doc_mount_file_links` row. `uri` is the document's published address (`docStoreUriFor` rules: the
store's name, or its UUID when the name is ambiguous or reserved); the composer writes it into the
message as `#[relativePath](uri)`.

#### `POST /api/v1/mount-points?action=settle-stray-files`

Settle every stray file. Referenced ones are kept and marked `ok`; duplicates are deleted in either
mode; unique ones are filed or discarded as `mode` says.

**Request Body**: `{ "mode": "file" | "discard" }` (strict; anything else is a 400)

- `file` — each unique stray is written into the Quilltap Uploads store under `recovered/`, its
  `files` row is repointed at the store's copy (`mount-blob:` key, `projectId` and `folderPath`
  cleared, `fileStatus: 'ok'`), and the loose bytes are removed.
- `discard` — each unique stray's bytes, thumbnails and row are deleted.

**Response**: `200 OK` — the survey's fields plus `mode`, `filed`, `discarded`, `kept` and
`errors` (one `"<name>: <reason>"` string per file that failed; the rest still settle).

#### `POST /api/v1/mount-points?action=semantic-search`

Semantic search across document-store chunks. Backs the search bar's **Documents** chip. The query
is embedded with the user's default embedding profile at `interactive` priority; an embedding
failure returns `400` with `code: "EMBEDDING_FAILED"`.

**Request Body**:

```json
{
  "query": "a crimson entrance",
  "mountPointIds": ["mount-uuid"],
  "projectId": "project-uuid",
  "pathPrefix": "chapters/",
  "top": 20,
  "threshold": 0.5
}
```

Only `query` is required. `top` defaults to 20 (max 500) and `threshold` to 0.5. This is the
operator's search: it sets `includeBlocked`, so documents flagged `character_read: false` are
returned. The per-character retrieval paths (knowledge injector, `search` tool) keep the default
filtering.

#### `POST /api/v1/mount-points`

Create a mount point. The body is validated: `basePath` is required for `filesystem` and `obsidian` types but ignored for `database`.

**Request Body**:

```json
{
  "name": "Project Notes",
  "basePath": "/Users/me/notes",
  "mountType": "filesystem",
  "storeType": "documents",
  "includePatterns": ["*.md", "*.txt"],
  "excludePatterns": [".git"],
  "enabled": true
}
```

**Response**: `201 Created` — `{ mountPoint: {...} }`, optionally with `warning` if the `basePath` is not currently accessible. Watchers attach asynchronously after creation. Character-scoped database mounts are scaffolded with a preset folder layout.

**Store administration and its refusals.** Create, `PATCH`, `scan`, `convert` and `deconvert` are thin handlers over one module, `lib/mount-index/store-admin.ts`. A refusal the operator can act on is a `StoreAdminError` and is answered as `{ error, code }` by `storeAdminFailure` (`lib/api/store-admin-failure.ts`):

| `code` | Status | Meaning |
|---|---|---|
| `NOT_FOUND` | `404` | No such store |
| `INVALID` | `400` | The request cannot apply to this store (wrong storage kind, bad target path) |
| `CONFLICT` | `409` | The store's state forbids it now (name taken, a conversion or scan in progress, a live character vault) |
| `UNAVAILABLE` | `409` | The store's folder cannot be reached |
| `INCOMPLETE` | `500` | The request was valid but could not be carried out in full; nothing was changed |

#### `GET /api/v1/mount-points/[id]`

Get a single mount point with computed `embeddedChunkCount` and a derived `capabilities` block.

The `capabilities` object is computed server-side (`deriveMountCapabilities`, `lib/mount-index/capabilities.ts`) from the mount's `mountType` + `conversionStatus` + `enabled` + `scanStatus` — it is **not persisted**. A file-manager UI should gate which verbs it offers off this block rather than re-deriving the rules client-side. A mount is "quiescent" when `enabled` and not mid-conversion; all mutating flags require quiescence, and `canConvert` additionally requires no scan in progress.

The server enforces the same flags. Every route below that writes to a store, deletes from it, makes or moves a folder in it, or moves, copies or links a file into it answers `409` with `code: "CONFLICT"` when the flag for that verb is false, and changes nothing. The `error` names the store and the reason: it is disabled, it is being converted to a database-backed store, or it is being written back to a folder. A move or a hard link is also refused when the *source* store is in that state; a copy out of it is a read and is allowed. Reads are never refused for this.

```json
{
  "mountPoint": {
    "...": "…DocMountPoint fields…",
    "embeddedChunkCount": 137,
    "capabilities": {
      "canWrite": true,
      "canDelete": true,
      "canCreateFolder": true,
      "canMoveIn": true,
      "canMoveOut": true,
      "canConvert": true
    }
  }
}
```

#### `PATCH /api/v1/mount-points/[id]`

Update fields on a mount point. Flipping `storeType` to `character` on a database-backed mount triggers preset scaffolding (missing folders only — existing files are untouched). The watcher is refreshed after the update.

**`mountType` cannot cross between `database` and a folder type here** (`409 CONFLICT`). That change moves the files, which is what `?action=convert` and `?action=deconvert` do; a bare flip left a database store's documents to be deleted from the index by the next scan. `filesystem` ↔ `obsidian` is allowed.

**Renaming.** A new `name` must be free in the case-insensitive namespace (`409` otherwise), and a live character vault cannot be renamed here (`409`: rename the character). A rename needs no follow-up: everything persisted points at the store's id, the name given up is kept in the store's `formerNames` so an address written under it still resolves (until another store takes that name), and a `mountPoints` realtime hint is published. `formerNames` is returned on the store but is not accepted in the body.

**Request Body** (all fields optional):

```json
{
  "name": "Renamed",
  "basePath": "/new/path",
  "mountType": "filesystem",
  "storeType": "documents",
  "includePatterns": ["*.md"],
  "excludePatterns": [".git"],
  "enabled": true
}
```

#### `DELETE /api/v1/mount-points/[id]`

Detach the watcher and delete the mount point along with its chunks, files, database-backed documents/blobs, and project links.

**Response**: `200 OK` — `{ success: true, message: "Mount point deleted successfully" }`

**Refused**: `409` — `{ error, code: "CONFLICT" }` while a conversion or a scan holds the store (checked again inside the deleting transaction, so a claim taken while the watcher was being stopped is refused too and the store and its watcher stay), and for a live character vault (delete the character to delete its vault). `404` — `{ error, code: "NOT_FOUND" }`.

#### `POST /api/v1/mount-points/[id]?action=scan`

Run a full scan of the mount point and enqueue embedding jobs for any new or modified chunks.

**Response**: `200 OK`

```json
{
  "scanResult": {
    "filesScanned": 42,
    "filesNew": 3,
    "filesModified": 1,
    "filesDeleted": 0,
    "chunksCreated": 9,
    "errors": []
  },
  "embeddingJobsEnqueued": 9
}
```

`scanResult` also carries `filesInCloud` (files left unread because a cloud-sync provider has evicted them) and, when any were removed, `foldersPruned` (folder rows whose directory is no longer on disk and that nothing is filed under).

A scan never treats "the folder could not be read" as "the folder is empty". When the store's `basePath` is missing, unreadable or not a directory, the scan is refused with `409 UNAVAILABLE`, the store's `scanStatus` becomes `error`, and no file is removed from the index. When one directory inside the store cannot be read, the scan completes, the files indexed under that directory are kept, and the directory is reported in `scanResult.errors`. A scan is also refused (`409 CONFLICT`) while the store is being converted.

#### `POST /api/v1/mount-points/[id]?action=convert`

Convert a `filesystem` or `obsidian` mount to `database`-backed storage. Migrates all files into `doc_mount_documents` / `doc_mount_blobs`, detaches the watcher, and clears `basePath`. The conversion status is tracked on the mount point (`converting` → `idle` or `error`). A text file that is not valid UTF-8 is stored as a blob, byte for byte, not decoded.

A link whose content the folder store already keeps in the database (a Console attachment, an `assetStorage: 'database'` blob) is kept as it is and counted in `filesMigrated` and `filesAlreadyInDatabase`. A file the disk reports gone (`ENOENT`) loses its link and is counted in `filesSkipped`.

**Response**: `200 OK` — `{ mountPoint: {...}, convertResult: { mountPointId, filesMigrated, filesAlreadyInDatabase, documentsWritten, blobsWritten, filesSkipped, errors }, previousBasePath }`. `400 INVALID` for a store that is already database-backed; `409 CONFLICT` when `capabilities.canConvert` is false (disabled, scanning, or already converting). `500 INCOMPLETE` when the store's folder cannot be reached, a file could not be read for any reason but `ENOENT`, or the index list came back shorter than the store's link count: the store stays folder-backed with `conversionStatus: 'error'`, no link was deleted for it, and files already moved stay readable from the database.

A conversion that the process did not live to finish is not resumed. At the next startup `settleInterruptedStoreWork` marks a store left `converting` or `deconverting` as `conversionStatus: 'error'` with a message, and clears a stale `scanStatus: 'scanning'`.

#### `POST /api/v1/mount-points/[id]?action=deconvert`

Convert a `database` mount back to `filesystem`-backed storage at a chosen `targetPath`, an absolute path that is an empty directory or does not exist yet (it is created).

The order is: write every file to the target and read each back against its SHA-256; only then switch the store to `filesystem`, re-point its links at the files on disk (link ids, chunks and embeddings are kept), scan, and collect the database payloads nothing links any more. If any file cannot be written or verified, or the number of files written does not match the store's link count, nothing in the database is changed: the answer is `500 INCOMPLETE`, the store stays `database`-backed with `conversionStatus: 'error'`, and the partial copy is left in the target directory.

**Request Body**:

```json
{
  "targetPath": "/Users/me/notes-extracted"
}
```

**Response**: `200 OK` — `{ mountPoint: {...}, deconvertResult: { mountPointId, filesWritten, blobsWritten, bytesWritten, errors }, scanResult: {...} }`. `errors` is always empty on a `200`. `400 INVALID` for a store that is not database-backed or a target that is not absolute, not empty, not writable or (in a container) not on a path shared from the host; `409 CONFLICT` when `capabilities.canConvert` is false.

#### `POST /api/v1/mount-points/[id]?action=sync`

Mirror a `database`-backed store and a **server-local** directory in both
directions. Compares by SHA-256 first and `lastModified` second; copies
whichever side changed; reports a `conflict` (and changes nothing) when the
manifest shows both sides changed since the last run. Creates the directory
when absent; never creates a store. Engine: `lib/mount-index/sync/`.

Refused for a non-`database` `mountType`, for an archived character's vault,
while `conversionStatus` is `converting` or `deconverting` or `scanStatus === 'scanning'`
(409), and while another sync of the same store is running (409). A store whose last
conversion ended in `error` can be synced. A
`.quilltap-sync.json` belonging to a different store is a 409.

This schema is the **single source of truth** for `quilltap sync`'s flags —
the CLI does not re-validate.

**Request Body**:

```json
{
  "targetPath": "/Users/me/Documents/lore",
  "dryRun": false,
  "direction": "both",
  "prefer": "newer",
  "propagateDeletes": true,
  "useManifest": true
}
```

- `direction` — `both` (default) | `to-disk` | `to-store`; filtered-out work is reported as `skip`.
- `prefer` — `newer` (default) | `store` | `disk`; `store`/`disk` resolve every difference in that direction without consulting a clock.
- `propagateDeletes` — false suppresses every `delete` / `rmdir`.
- `useManifest` — false ignores (and does not write) `.quilltap-sync.json`; first-run rules then apply every time, so nothing is ever deleted.

**Response**: `200 OK` — a `SyncReport`:

```json
{
  "storeId": "…", "storeName": "Lore", "targetPath": "/Users/me/Documents/lore",
  "dryRun": false,
  "actions": [
    { "kind": "modify", "side": "store", "relativePath": "chapters/03.md",
      "entryKind": "file", "reason": "disk newer by 2h 14m", "outcome": "applied" }
  ],
  "summary": { "created": 3, "modified": 1, "deleted": 1, "touched": 1,
               "described": 0, "conflicts": 1, "skipped": 0, "failed": 0 },
  "warnings": [], "elapsedMs": 812
}
```

`kind` is one of `create` | `modify` | `delete` | `touch` | `describe` |
`mkdir` | `rmdir` | `conflict` | `skip`; `side` is the side that **changes**
(`null` for `conflict` / `skip`). Chunks and embedding vectors are never read
or written by the sync — the store's own post-write hooks re-index, because
the sync writes through the same chokepoints as every other writer.

#### `POST /api/v1/mount-points/[id]?action=reindex`

Re-run text extraction for the store's files (PDF and DOCX; text-native files only when they have no chunks yet) and re-chunk them. Without `force`, only links that need it are processed (never extracted, pending, failed or skipped); with `force`, every extractable link in scope is. Engine: `reindexLinks` (`lib/mount-index/reindex.ts`).

**Request Body** (optional; an empty body means the whole store):

```json
{ "path": "chapters", "force": false }
```

`path` scopes the work to a file or folder (and everything under it).

**Response**: `200 OK` — `{ mountPointId, mountName, processed, succeeded, failed, skipped, errors }`. A malformed JSON body is a `400`; an unknown store a `404`.

#### `POST /api/v1/mount-points/[id]?action=embed`

Queue `EMBEDDING_GENERATE` jobs for the store's chunks, using the default embedding profile only. Without `force`, only chunks with no embedding are queued; with `force`, every chunk in scope. Same optional `{ path?, force? }` body as `reindex`. Engine: `enqueueEmbeddingJobsScoped`.

**Response**: `200 OK` — `{ mountPointId, mountName, jobs: [{ id, kind: 'embed', status: 'queued' }], queued, skipped }`. No default embedding profile is a `500`.

#### `GET /api/v1/mount-points/[id]/files`

List indexed files plus the folder structure for a mount point.

**Response**: `200 OK`

```json
{
  "files": [...],
  "folders": ["images", "notes", "notes/2026"]
}
```

For filesystem/obsidian mounts the folder list is augmented with on-disk directories (so empty folders show up too). For database-backed mounts it comes from `doc_mount_folders`.

Each file is a `DocMountBrowserEntry`: the joined link and content fields **without `extractedText`** (read a file's text through the per-file route), plus `linkGroupId` (non-null for a deliberate hard link) and `linkCount` (how many links in any store share this file's content row, itself included). `linkCount > 1` with a null `linkGroupId` is dedup sharing, which forks on the next write.

#### `GET /api/v1/mount-points/[id]/files/[...path]`

Read a single file's content. This is the canonical per-file read for the CLI and the Scriptorium file browser/editor; it resolves text documents, database blobs, and on-disk files uniformly.

**Query Parameters**:
- `encoding` — `utf-8` (default for text-like files) or `base64` (default for binary). Any file can be read as `base64`.
- `offset`, `limit` — line window (UTF-8 reads only), mirroring `doc_read_file`.
- `raw=1` (or `Accept: application/octet-stream`) — stream the raw bytes instead of a JSON envelope (used as an `<img>`/download source). Response headers include `Content-Type`, `Content-Length`, and `X-File-Sha256`.
- `action=links` — instead of the content, every place the file's content appears: `{ linkGroupId, locations: [{ linkId, mountPointId, mountPointName, relativePath, grouped, self }] }`, the file itself first. `grouped` marks members of the same deliberate hard-link group; the rest share content by dedup only.
- `action=render-html` — a `.docx` rendered to HTML for the read-only viewer: `{ html }` (mammoth). Link targets other than `http(s):`, `mailto:` and `#anchor` are replaced with `#`; clients must still sanitise before inserting it. Any other file type is a `400`.

**Response** (JSON envelope): `200 OK`

```json
{
  "mountPointId": "mp-uuid",
  "relativePath": "notes/intro.md",
  "encoding": "utf-8",
  "content": "# Intro\n…",
  "mtime": 1737000000000,
  "sha256": "…",
  "sizeBytes": 1234,
  "mimeType": "text/markdown; charset=utf-8",
  "fileType": "markdown",
  "totalLines": 42,
  "truncated": false
}
```

#### `PUT /api/v1/mount-points/[id]/files/[...path]`

Write a single file. An existing file is **not** replaced unless `force` is `true`: the write answers `409 DEST_EXISTS` and the original is untouched. The check applies to the path the file is finally stored at, so on a database-backed store a bitmap sent as `pic.png` (stored as `pic.webp`) is refused when `pic.webp` already exists. With `expected_mtime` and no `force`, an existing file is still refused; send both to replace a file you opened and keep the conflict check. Routes through the canonical ingest pipeline (`storeMountFile`): native text lands in `doc_mount_documents`, binary in `doc_mount_blobs` (with image→WebP transcode and PDF/DOCX text extraction) on database mounts, or on disk for filesystem mounts.

**Request Body** (JSON):

```json
{ "content": "…", "encoding": "utf-8", "expected_mtime": 1737000000000, "force": false }
```

`encoding` is `utf-8` or `base64` (base64 lets you write any binary file as JSON). `expected_mtime` enables optimistic concurrency — a mismatch returns `409 Conflict` (code `CONFLICT`) so an editor can prompt to reload. Alternatively send `multipart/form-data` with a `file` field (plus optional `expected_mtime`/`force`) for large binaries.

**Response**: `200 OK` — `{ mountPointId, relativePath, kind, fileType, sha256, sizeBytes, mimeType, mtime }`. `relativePath` and `sha256` describe what was **stored**, which differs from what was sent when a database-backed store converted a bitmap to WebP. `PUT`, `PATCH` and `DELETE` on this route take no actions: any `?action=` is a `400` and nothing is written.

#### `DELETE /api/v1/mount-points/[id]/files/[...path]`

Delete a single file. `200 OK` with `{ deleted, mountPointId, path }`, or `404` when the path doesn't exist.

#### `PATCH /api/v1/mount-points/[id]/files/[...path]`

Update file metadata: `rename` (same-mount move) and/or `description` (binary blobs only; at most 10,000 characters).

**Request Body** (at least one field required):

```json
{ "rename": "notes/renamed.md", "description": "Cover art" }
```

#### `POST /api/v1/mount-points/[id]/folders`

Create a folder inside a mount point. The path is normalised and validated to prevent traversal or invalid filesystem segments.

**Request Body**:

```json
{
  "path": "notes/2026"
}
```

**Response**: `200 OK` — `{ success: true, path: "notes/2026" }`. Takes no actions: any `?action=` is a `400`. A store that is disabled or being converted answers `409 CONFLICT` and makes no folder (a disabled store was a `400` before 4.16); so does a folder-backed store whose `basePath` cannot be reached.

#### `GET /api/v1/mount-points/[id]/blobs`

List blob metadata (no bytes) for a mount point.

**Query Parameters**:
- `folder` (optional) — filter to a specific folder

**Response**: `200 OK` — `{ blobs: [{ id, mountPointId, relativePath, storedMimeType, sizeBytes, sha256, description, ... }] }`

#### `POST /api/v1/mount-points/[id]/blobs`

Upload a blob via `multipart/form-data`. Thin adapter over the canonical `storeMountFile` ingest pipeline (`assetStorage: 'database'`, so blob bytes stay in the mount-index DB even for filesystem mounts — keeping persisted `<img>` URLs resolvable). Image bitmaps are transcoded to WebP via `sharp`; WebP, SVG, and other MIME types are stored as-is. PDF and DOCX uploads have their text extracted into `doc_mount_blobs.extractedText` and are chunked for embedding so they become searchable. For new clients prefer the canonical `PUT .../files/[...path]` item route above.

**Form fields**:
- `file` (required) — the binary
- `path` (required) — relative path inside the mount point
- `description` (optional)

**Response**: `201 Created` — `{ blob: {...} }`. Takes no actions: any `?action=` is a `400` and nothing is uploaded.

#### `GET /api/v1/mount-points/[id]/blobs/[...path]`

Stream blob bytes. The catch-all `[...path]` segment carries the blob's `relativePath` so Markdown references like `![alt](images/avatar.webp)` resolve directly against this URL. If no blob matches, the endpoint falls back to `doc_mount_documents` so text documents (Markdown, txt, JSON, JSONL) can also be served from the same path.

Response headers include `Content-Type`, `Content-Length`, `Cache-Control: private, max-age=3600`, and `X-Blob-Sha256`.

**Query Parameters**:
- `download=1` - Serve as an `attachment` rather than `inline`. Every other header, `X-Blob-Sha256` and the cache policy included, is unchanged. See [`GET /api/v1/files/[id]`](#get-apiv1filesid) for why.

#### `PATCH /api/v1/mount-points/[id]/blobs/[...path]`

Update the blob's `description`. Same rules as `PATCH .../files/[...path]`: `description` is required and must be a string of at most 10,000 characters, and a missing or non-string field or a malformed JSON body is a `400` that leaves the caption alone. `404` when no blob sits at the path. A malformed percent-encoded path is a `400` on every `/blobs/[...path]` method. Takes no actions.

**Request Body**:

```json
{
  "description": "New description"
}
```

#### `DELETE /api/v1/mount-points/[id]/blobs/[...path]`

Delete the blob. The store is loaded first (`404` for an unknown one) and its real storage kind decides where the delete looks. If no blob is found at that path, the endpoint falls back to deleting the matching text document (and its chunks and `doc_mount_files` row).

#### File & folder operations (action dispatch)

Cross-mount and folder operations live on the `[id]` action-dispatch route (they take a destination mount or are mount-scoped, so they don't fit a single item path). All share the error-code → HTTP mapping in `lib/mount-index/file-op-status.ts` (404 not-found, 409 `DEST_EXISTS`/`CONFLICT`/`NOT_EMPTY`, 400 `INVALID_PATH`/`UNSUPPORTED`, 500 `VERIFY_FAILED`).

Each of them, and the `files` / `blobs` / `folders` item routes above (`PUT`, `PATCH`, `DELETE`, `POST`), is refused with `409 CONFLICT` while a store it would change is disabled or being converted (`assertStoreWritable`, see `capabilities` under `GET /api/v1/mount-points/[id]`). For `move-file`, `link-file` and `move-folder` that is either store; for `copy-file` and `copy-folder`, the destination only. `unlink-file` and a caption `PATCH` are writes and are refused the same way.

- `POST /api/v1/mount-points/[id]?action=write-file` — multipart `file`/`path`/`force` write (legacy; prefer `PUT .../files/[...path]`). Returns `{ sha256, sizeBytes, destPath, mountPointId }` describing what was **stored**. A database-backed store takes the bytes through `storeMountFile`, the same pipeline as an upload, so a bitmap image comes back with a `.webp` `destPath` and the WebP's `sha256`, and the write is refused (`409 DEST_EXISTS`) when a file already holds that stored path and `force` is not set. With `force` the file is replaced in place, never deleted first: a database store upserts the link (keeping its id, chunks, caption and policy flags), a folder store renames a checked temporary file over it, and a write that fails leaves the original.
- `POST /api/v1/mount-points/[id]?action=delete-file` — JSON `{ path }`. `200 { deleted: true, mountPointId, path }`, or `404` when nothing is at the path (the same answer as `DELETE .../files/[...path]`).
- `POST /api/v1/mount-points/[id]?action=move-file` — JSON `{ sourcePath, destMountPointId, destPath }`. Moves within a store or between two; never overwrites. Returns `{ strategy, sourceSha256, destSha256, sizeBytes, sourcePath, destPath, sourceMountPointId, destMountPointId }`, where `destPath` and `destSha256` describe what the destination holds. By storage:
  - database → database (`db-link`): the link row is re-pointed (`docMountFileLinks.moveLink`); its chunks, embeddings, caption and hard-link group go with it.
  - folder → folder (`rename`, or `byte-copy` across devices, verified before the original is removed): the index entry is re-pointed the same way, so nothing is re-embedded.
  - folder ↔ database (`byte-copy`): the destination is written and checked first, then the source is removed. The file is ingested afresh at the destination (its caption is not carried), and a bitmap image entering a database-backed store is stored as WebP, so `destPath` may end in `.webp` and the two shas differ.
  - A move inside one store also rewrites the path of any `chat_documents` row that has the file open (`sweepChatDocumentsAfterMove`).
  - A destination folder-backed store whose `basePath` cannot be reached is refused (`409 CONFLICT`); nothing is created.
- `POST /api/v1/mount-points/[id]?action=copy-file` — JSON `{ sourcePath, destMountPointId, destPath, force? }`. Copies. The result is an **independent** file. Between database-backed stores it is a second link (`docMountFileLinks.addLinkAt`) that shares a content-addressed row with the source until either side is written and then forks; it carries the source link's caption, extracted text and policy flags, and is chunked at once. Between folder-backed stores it is a byte copy (a copy-on-write clone where the disk supports one), never a hard link. Across storage kinds the bytes go through the destination's writer, as for `move-file`. `force` allows overwriting an existing destination, which is then replaced in place, never deleted first: the bytes go through the destination's writer with `overwrite` in every store pairing (a database destination keeps its link id, chunks, caption and policy flags; a folder destination gets a checked temporary file renamed over it and is re-indexed in place), so a copy that fails leaves the old file. A forced copy over an existing file between two database stores reports `strategy: 'byte-copy'`.
- `POST /api/v1/mount-points/[id]?action=link-file` — JSON `{ sourcePath, destMountPointId, destPath }`. Creates a **true hard link** (db→db link row or POSIX `fs.link`); never byte-copies. Both ends are enrolled in a `linkGroupId` (see DDL), so a later write through *either* path repoints both and re-chunks the sibling — unlike `copy-file`, which forks. Cross-storage or cross-device links return `400 UNSUPPORTED`. Never overwrites (`409 DEST_EXISTS`).
- `POST /api/v1/mount-points/[id]?action=unlink-file` — JSON `{ path }`. Takes the file out of its hard-link group: it keeps its current content and forks on its next write; a group left with one member dissolves. Returns `{ mountPointId, path, groupId, dissolved }` (`groupId: null` when it was in none). `404` for an unknown path.
- `POST /api/v1/mount-points/[id]?action=delete-folder` — JSON `{ path, recursive? }`. Without `recursive`, empty folders only (`409 NOT_EMPTY` otherwise). With `recursive: true`, every indexed file under it goes through the per-file delete (shared content is reclaimed only with its last link), then its folders, deepest first; a filesystem folder holding files the store does not index is refused (`409 CONFLICT`) before anything is deleted. Returns `{ mountPointId, path, deletedFiles }`.
- `POST /api/v1/mount-points/[id]?action=move-folder` — JSON `{ fromPath, toPath, destMountPointId? }`. Within one store, moves the folder and everything under it (database rows or `fs.rename` + link-row reconciliation). With another store's `destMountPointId`, moves file by file through `move-file` (a database → database move keeps each link's identity and hard-link group), then removes the emptied source folders; a failure part-way moves what had moved back.
- `POST /api/v1/mount-points/[id]?action=copy-folder` — JSON `{ fromPath, toPath, destMountPointId? }`. Copies the folder and everything under it, empty subfolders included, file by file through `copy-file`, into this store or another. Refused onto an existing folder (`409 DEST_EXISTS`) or into itself (`400 INVALID_PATH`); a failure part-way removes the copies made. Returns `{ mountPointId, fromPath, destMountPointId, toPath, files, folders }`.

Every file and folder operation publishes the `mountPoints` realtime topic scoped to each store it touched, so an open browser re-reads its listing.

> **Mount-point files vs. the file library (`/api/v1/files`).** These mount-point endpoints address content by **(mount, relative path)** and are the one surface for Scriptorium file CRUD. `/api/v1/files` is a separate **library** layer that addresses by **file id** and carries domain metadata the mount index has no columns for (category, generation prompt/model, `linkedTo` associations, tags, image dimensions, thumbnails, avatar back-references). Its uploads already persist bytes into mount stores via the storage bridges (which now funnel through `storeMountFile`), and `GET /api/v1/files/[id]` plus `/api/v1/files/proxy/[...key]` remain the stable, persisted read URLs for library assets. Use the mount-point routes for raw file content; use `/api/v1/files` for the library/metadata layer.

---

### Documents (Standalone Document Mode)

Chat-less Document Mode operations for the left rail's standalone document tabs. These reuse the same document core (`lib/documents/core/`, through `lib/documents/operator-doc-actions.ts`) as the chat-scoped document actions but create **no `chat_documents` rows and post no Librarian announcements** — no conversation is attached, so nothing is notified of edits. All actions resolve paths with the operator override (any enabled store is reachable). The `project` scope is not accepted here (no chat means no project context); project files are reachable through their project's official document store by mount name.

- `GET /api/v1/documents?action=accessible-stores` — every enabled store (the picker's chat-less "look everywhere"). Returns `{ stores, projectLibrary: null, generalLibrary }`; Quilltap General is held back from `stores` as `generalLibrary`, and character vaults are labelled by their owning character.
- `POST /api/v1/documents?action=recent-documents` — recently-opened documents across all chats (sourced from `chat_documents` history), deduped by file identity, `project`-scoped rows filtered out. Returns `{ documents }`.
- `POST /api/v1/documents?action=open-document` — JSON `{ filePath?, title?, scope? ('document_store' | 'general', default 'general'), mountPoint?, targetFolder? }`. Reads an existing file, or (no `filePath`) creates a collision-safe "Untitled Document.md" in `targetFolder`. Returns `{ document: { filePath, scope, mountPoint, mountPointName, displayTitle }, content, mtime, isNew, viewer? }` (`viewer` for a read-only store file — see [Chat Documents](#chat-documents-document-mode)); `mountPoint` is the store's **id** whatever reference the request gave, so a tab that keeps it survives a rename of the store, and `mountPointName` is the store's current name. `404` if a named file is missing.
- `POST /api/v1/documents?action=read-document` — JSON `{ filePath, scope?, mountPoint? }`. Returns `{ content, mtime }`, or `{ content: '', viewer }` for a read-only store file.
- `POST /api/v1/documents?action=resolve-document` — JSON `{ filePath, scope?, mountPoint? }`. The chat-less twin of the chat's `resolve-document`, used by a `qtap://` link rendered outside any chat (`components/providers/qtap-link-provider.tsx`, #248). Returns `{ exists, kind: 'document' | 'image' | 'other', mountPointId }` (the id of the store the address resolved into, `null` outside a document store); an unresolvable path (including `self`) reads as `{ exists: false, kind: 'other', mountPointId: null }`.
- `POST /api/v1/documents?action=write-document` — JSON `{ filePath, scope?, mountPoint?, content, mtime? }`. Mtime-checked write (`409` on conflict; `400` for a read-only store file; `423`, with the reason in `error`, while the store is being converted, as for a create, rename or delete here); document-store writes schedule re-index + embedding + stats refresh. Returns `{ success, mtime }`.
- `POST /api/v1/documents?action=rename-document` — JSON `{ filePath, scope?, mountPoint?, newTitle }`. Same basename semantics as the chat route (directory preserved, old extension inherited, separators rejected). `409` if the destination exists. Returns `{ document }`.
- `POST /api/v1/documents?action=delete-document` — JSON `{ filePath, scope?, mountPoint? }`. Returns `{ success }`.

---

### Terminals (Ariel)

The Terminals API spawns and manages PTY sessions attached to a chat, used by the Ariel terminal subsystem. Each session is broadcast in the Salon via a synthetic `ariel` `systemSender` announcement when it opens or closes.

#### `POST /api/v1/terminals`

Spawn a new terminal session and post an open-announcement to the chat.

**Request Body**:

```json
{
  "chatId": "chat-uuid",
  "label": "build server",
  "shell": "/bin/zsh",
  "cwd": "/Users/me/project",
  "cols": 120,
  "rows": 40
}
```

Only `chatId` is required.

**Response**: `201 Created` — `{ success: true, session: { id, chatId, label, shell, cwd, cols, rows, ... } }`.

#### `GET /api/v1/terminals?chatId=<id>`

List terminal sessions for a chat. Returns historical sessions from the database (live and exited).

**Response**: `200 OK` — `{ success: true, sessions: [...] }`.

#### `GET /api/v1/terminals/[id]`

Get a session's metadata along with the in-memory ring buffer (recent output). If the session is no longer tracked in memory (server restart, natural exit), the endpoint falls back to the database row so callers can distinguish "exited" from "never existed" — `ringBuffer` is `null` in that case.

**Response**: `200 OK` — `{ success: true, session: {...}, ringBuffer: string | null }`.

#### `POST /api/v1/terminals/[id]?action=kill`

Send `SIGTERM` to the session.

**Response**: `200 OK` — `{ success: true, ok: true }`.

#### `POST /api/v1/terminals/[id]?action=signal`

Send a custom signal.

**Request Body**:

```json
{
  "signal": "SIGINT"
}
```

Allowed signals: `SIGINT`, `SIGTERM`, `SIGHUP`.

#### `POST /api/v1/terminals/[id]?action=write`

Write input bytes to the session. This is the HTTP fallback for environments where the WebSocket channel is unavailable.

**Request Body**:

```json
{
  "data": "ls -la\n"
}
```

#### `DELETE /api/v1/terminals/[id]`

Kill the session (which triggers the close-announcement with the real exit code via the `onExit` handler) and delete the database row.

---

### System Backup & Restore

Modern backup and restore API (v1).

#### `POST /api/v1/system/backup`

Create a backup and stage it for download. Returns a temporary backup ID.

**Body (optional):**

```json
{ "compact": true }
```

`compact` defaults to `false`. When true the archive omits every embedding-derived payload — memory
embeddings are nulled and `conversation-chunks.json`, `tfidf-vocabularies.json`,
`embedding-status.json` and `doc-mount-chunks.json` are not written at all (no backup has written
`vector-entries.json` / `vector-index-metas.json` since 4.10: a memory's vector rides on its row;
a restore reads an older archive's `vector-entries.json` only to backfill a memory without one) — and the manifest records `compact: true`. Restore
keys off that flag to enqueue a full `EMBEDDING_REINDEX_ALL`. A malformed body is treated as absent
rather than rejected.

**Response**: `201 Created`

```json
{
  "success": true,
  "backupId": "uuid",
  "manifest": {
    "version": "2.9.0",
    "createdAt": "2026-01-15T12:00:00.000Z",
    "counts": {
      "characters": 10,
      "chats": 25,
      "messages": 500,
      "memories": 100,
      "files": 50
    }
  }
}
```

#### `GET /api/v1/system/backup/[id]`

Download a temporary backup by ID. The backup is a ZIP file containing all user data.

**Response**: `200 OK` (application/zip)

Returns the backup ZIP file for download. Backup expires after 30 minutes.

#### `POST /api/v1/system/restore?action=upload`

Restore is upload-then-reference: the backup is uploaded once, then previewed and restored by its `uploadId`. This avoids the Next.js `FormData` body limit, a second upload for the restore, and buffering a large ZIP in memory.

**Request**: the backup ZIP as the raw body (`Content-Type: application/octet-stream`), not `multipart/form-data`. The body is streamed to a temporary file in the OS temp directory.

**Response**: `200 OK`

```json
{ "success": true, "uploadId": "uuid", "size": 123456789 }
```

`400` when there is no body; `500` when the file could not be written (the partial file is removed). An upload not used within an hour is discarded (its temp file deleted) on the next request to this route. Uploads are held in the server process's memory, so a restart forgets them.

#### `POST /api/v1/system/restore?action=preview`

Preview an uploaded backup without restoring it. The upload is kept for the restore.

**Request**: JSON `{ "uploadId": "uuid" }`.

**Response**: `200 OK` — `{ success: true, preview }`, where `preview` has the same shape as the restore's `summary` (a `RestoreSummary`, `lib/backup/types.ts`) counted from the backup: `characters`, `chats`, `messages`, `tags`, `files`, `memories`, `profiles: { connection, image, embedding }`, `templates: { prompt, roleplay }`, `providerModels`, `projects`, `groups`, `llmLogs`, `npmPlugins` and `npmPluginNames` (plugins the backup holds; a restore never installs them), and the other per-table counts. `userInstalledThemes` is always `0` in a preview.

```json
{
  "success": true,
  "preview": {
    "characters": 10,
    "chats": 25,
    "messages": 500,
    "tags": 5,
    "files": 50,
    "memories": 100,
    "profiles": { "connection": 3, "image": 1, "embedding": 1 },
    "templates": { "prompt": 2, "roleplay": 1 },
    "providerModels": 40,
    "projects": 2,
    "npmPlugins": 1,
    "npmPluginNames": ["qtap-plugin-example"],
    "warnings": []
  }
}
```

`400` for a missing `uploadId` or one that is unknown or expired (`"Upload not found or expired"`); `500` when the ZIP cannot be read as a backup.

#### `POST /api/v1/system/restore`

Restore from an uploaded backup. Any other `?action=` is a `400`, never a restore.

**Request**: JSON

```json
{ "uploadId": "uuid", "mode": "replace", "keepArchivedCharacterBundles": true }
```

- `uploadId` (required) - from `?action=upload`
- `mode` (required) - `"replace"` (overwrite existing data) or `"new-account"` (import alongside it)
- `keepArchivedCharacterBundles` (optional, default `true`) - Replace mode only: spare archived-character `.qtap` bundles (`files` rows of category `ARCHIVE` and their bytes) from the pre-restore wipe. The tombstone character rows are replaced like everything else, so a spared bundle is loose — importable, not rehydratable. Pass `false` to wipe them too.

**Response**: `200 OK` — `{ success: true, summary }`, a `RestoreSummary` of what was restored (the same fields as the preview, with `npmPlugins: 0`, and `warnings`).

```json
{
  "success": true,
  "summary": {
    "characters": 10,
    "chats": 25,
    "messages": 500,
    "memories": 100,
    "files": 50,
    "tags": 5,
    "warnings": []
  }
}
```

`400` for an invalid body or an unknown or expired `uploadId`. The upload's temp file is deleted when the restore ends, whether it succeeded or not, so a retry needs a new upload.

---

### System Data Directory

Information about the Quilltap data directory location.

#### `GET /api/v1/system/data-dir`

Get data directory information.

**Response**: `200 OK`

```json
{
  "path": "/Users/user/Library/Application Support/Quilltap",
  "source": "platform-default",
  "sourceDescription": "Using macOS default location",
  "platform": "darwin",
  "isDocker": false,
  "isElectronShell": true,
  "shellVersion": "4.2.8",
  "shellCapabilities": ["SPELLCHECK_DICTIONARY", "NATIVE_NAV_MENU", "NATIVE_SHARE"],
  "canOpen": true,
  "hostPath": "/Users/user/Library/Application Support/Quilltap"
}
```

| Field | Description |
|-------|-------------|
| `path` | Absolute path to the data directory |
| `source` | `"environment"` (from env var) or `"platform-default"` |
| `platform` | `"darwin"`, `"linux"`, `"win32"` |
| `isDocker` | Whether running in Docker container |
| `isElectronShell` | Whether the Quilltap desktop shell spawned this server (`QUILLTAP_SHELL` is set) |
| `shellVersion` | The shell's version, or `null` |
| `shellCapabilities` | The flags the shell advertised in `QUILLTAP_SHELL_CAPABILITIES`: `SPELLCHECK_DICTIONARY`, `NATIVE_NAV_MENU`, and on macOS `NATIVE_SHARE`. Empty outside the shell **and in the shell's remote mode**, so the page detects a bridge feature by its method on `window.quilltap` (`types/quilltap-bridge.d.ts`), never by a flag |
| `canOpen` | Whether "open" action is supported |
| `hostPath` | The data directory as the host sees it (differs from `path` in Docker) |

#### `POST /api/v1/system/data-dir?action=open`

Open the data directory in the system file browser (not available in Docker).

**Response**: `200 OK`

```json
{
  "message": "Data directory opened in file browser",
  "path": "/Users/user/Library/Application Support/Quilltap"
}
```

---

### System Unlock

Database encryption key management. These endpoints are unauthenticated because they must be accessible before the app is fully operational (during locked mode and initial setup).

#### `GET /api/v1/system/unlock`

Returns the current database key state.

**Response**: `200 OK`

```json
{
  "state": "resolved"
}
```

| State | Description |
|-------|-------------|
| `needs-setup` | No encryption key exists yet (first run) |
| `needs-passphrase` | Key file is passphrase-protected and locked |
| `needs-vault-storage` | Env var pepper needs to be stored in .dbkey file |
| `resolved` | Key is available, database is accessible |

#### `POST /api/v1/system/unlock?action=setup`

First-run setup: generates encryption pepper, writes `.dbkey` file, and encrypts any existing plaintext databases — main, LLM logs, and mount index.

The conversion replaces the database files, so the handler suspends the database through `suspendDatabase()` (`lib/database/manager.ts`) beforehand and resumes it afterwards. A `200` therefore means the app is usable, not merely that the key was written. Never close the SQLite clients directly here: doing so leaves the backend caching a shut handle and wedges every repository call until restart (bug 64). If any database did not close cleanly (`suspendDatabase()` names it in `closeFailures`), the handler converts nothing — a handle still open on a file would write into the replaced copy — and leaves the conversion to the next start (Phase -0.5b); the reopen then normally fails on the still-plaintext files, so the response carries `requiresRestart: true`.

**Request Body**:

```json
{
  "passphrase": "optional-passphrase"
}
```

**Response**: `200 OK`

```json
{
  "success": true,
  "pepper": "hex-encoded-pepper-value",
  "requiresRestart": false,
  "message": "Encryption key generated and stored. Save this value — it will not be displayed again."
}
```

`requiresRestart` is `true` when the encryption conversion succeeded but the database could not be reopened in-process. The response still carries the pepper — it is displayed exactly once, so it is never withheld behind an error — and the setup screen shows a restart notice alongside it. No data is lost; the next start opens the converted files normally.

#### `POST /api/v1/system/unlock?action=unlock`

Unlock database with passphrase. Supports both current `.dbkey` format and legacy pepper vault migration.

**Request Body**:

```json
{
  "passphrase": "your-passphrase"
}
```

**Response**: `200 OK`

```json
{
  "success": true
}
```

#### `POST /api/v1/system/unlock?action=store`

Store an existing environment variable pepper into the `.dbkey` file.

**Request Body**:

```json
{
  "passphrase": "optional-passphrase"
}
```

**Response**: `200 OK`

```json
{
  "success": true
}
```

#### `POST /api/v1/system/unlock?action=change-passphrase`

Change the passphrase protecting the `.dbkey` file. Requires the app to be in `resolved` state.

**Request Body**:

```json
{
  "oldPassphrase": "current-passphrase",
  "newPassphrase": "new-passphrase"
}
```

**Response**: `200 OK`

```json
{
  "success": true
}
```

#### `POST /api/v1/system/unlock?action=lock`

Re-lock the application: stop the background-job child, suspend the database and clear the pepper from memory. Used by the auto-lock idle timer. Requires the `resolved` state and a user passphrase (there is nothing to unlock with otherwise).

Suspension goes through `suspendDatabase()`, which closes the main, LLM-logs, and mount-index handles while keeping the cached backend instance. The instance lock (`data/quilltap.lock`) is kept, with its heartbeat, for as long as the instance is locked. The matching `?action=unlock` calls `resumeDatabase()` to reopen them, so the lock → unlock cycle needs no restart, and it does not run start-up again: the start-up phase goes back to `complete`. (An unlock of a server that started locked has no suspended database to reopen and runs the deferred start-up instead.) Rebuilding the backend instead would work at the handle level but drop the per-table column metadata that already-initialized repositories never re-register.

The job child is stopped first (`suspendProcessor`): its running jobs get up to four seconds to finish, and one that does not is returned to the queue and retried after the unlock. The request does not answer until the child has exited, so it can take a few seconds. `?action=unlock` starts the processor again (`resumeProcessor`) once the databases are open.

**Request Body**: `{}`

**Response**: `200 OK`

```json
{
  "success": true
}
```

**Errors**: `400` if the app is not unlocked, or if no user passphrase is set.

---

### System Migration Warnings

Migration warning notifications generated during server startup (e.g., unrecoverable API keys after column migration). Unauthenticated as it runs during startup.

#### `GET /api/v1/system/migration-warnings`

Returns pending migration warning notifications. Returns empty array if already notified or none occurred.

**Response**: `200 OK`

```json
{
  "success": true,
  "ready": true,
  "warnings": [
    {
      "type": "unrecoverable-api-keys",
      "message": "Some API keys could not be decrypted after migration",
      "details": {}
    }
  ]
}
```

#### `POST /api/v1/system/migration-warnings`

Marks migration warnings as acknowledged. Call after displaying notifications to prevent re-notification.

**Response**: `200 OK`

```json
{
  "success": true,
  "message": "Migration warnings marked as notified"
}
```

---

### System Navigation

The navigation registry (`lib/navigation/registry.ts`) as the Electron shell reads it, to build a native menu bar. Unauthenticated, like startup-status: the listing is static and carries no user data.

#### `GET /api/v1/system/navigation`

**Response**: `200 OK`

```json
{
  "version": 1,
  "top": [
    { "id": "home", "label": "Home", "type": "destination", "href": "/" },
    { "id": "characters", "label": "Characters", "type": "destination", "href": "/aurora" }
  ],
  "groups": [
    { "id": "objects", "label": "Objects", "items": [
      { "id": "atlas", "label": "The Atlas", "type": "destination", "href": "/workspace?open=atlas" }
    ] }
  ],
  "pinned": [
    { "id": "help", "label": "Help", "type": "action" },
    { "id": "about", "label": "About", "type": "destination", "href": "/about" }
  ]
}
```

`groups` is the four menus in rail order (Conversations, Objects, Library, Studio); `pinned` is Help, Quick-hide, Settings, then the profile menu's Profile and About. No icon, tab kind or activator detail is included. `version` rises only when an existing field changes meaning or goes away.

**Activation.** A menu click sends the item **id** to the page through `window.quilltap.onNavigate(handler)` (declared in `types/quilltap-bridge.d.ts`; the shell's preload supplies it). The page runs the same activator a rail click runs. When the page has registered no handler (starting up, the unlock screen), the shell loads a destination's `href` and does nothing for an action.

---

### LLM Logs

#### `GET /api/v1/llm-logs`

List LLM logs with filters.

**Query Parameters**:
- `messageId` - Filter by message ID
- `chatId` - Filter by chat ID
- `characterId` - Filter by character ID
- `type` - Filter by log type (CHAT_MESSAGE, TOOL_CONTINUATION, MEMORY_EXTRACTION, CHARACTER_WIZARD, etc.)
- `standalone` - Set to 'true' for logs without entity associations
- `limit` - Max results (default 50, max 100; with `includeMessages=true` default and max 500). A missing, non-numeric or non-positive value is the default.
- `offset` - Rows to skip (non-negative; anything else is 0)

The recent, `type`, `standalone`, `chatId` and `characterId` listings page in SQL and report `total` as the count of every matching row. The `messageId` and `includeMessages=true` listings load the whole set and page it in memory; `total` is that set's size.

**Response**: `200 OK`

```json
{
  "logs": [
    {
      "id": "log-uuid",
      "type": "CHAT_MESSAGE",
      "messageId": "msg-uuid",
      "chatId": "chat-uuid",
      "characterId": "char-uuid",
      "request": {
        "model": "gpt-4",
        "messages": [...],
        "temperature": 0.8
      },
      "response": {
        "choices": [
          {
            "message": {
              "role": "assistant",
              "content": "Response text"
            }
          }
        ],
        "usage": {
          "prompt_tokens": 100,
          "completion_tokens": 50,
          "total_tokens": 150
        }
      },
      "timestamp": "2026-01-23T10:00:00.000Z",
      "durationMs": 1500
    }
  ],
  "count": 1,
  "total": 50,
  "limit": 50,
  "offset": 0
}
```

#### `GET /api/v1/llm-logs/[id]`

Get a single log entry by ID.

**Response**: `200 OK`

```json
{
  "id": "log-uuid",
  "type": "CHAT_MESSAGE",
  "messageId": "msg-uuid",
  "chatId": "chat-uuid",
  "characterId": "char-uuid",
  "request": {...},
  "response": {...},
  "timestamp": "2026-01-23T10:00:00.000Z",
  "durationMs": 1500
}
```

#### `DELETE /api/v1/llm-logs/[id]`

Delete a log entry by ID.

**Response**: `200 OK`

```json
{
  "message": "Log deleted"
}
```

---

### Theme Assets & Fonts

Static asset routes for installed theme bundles. These sit outside `/api/v1/` because they are unauthenticated asset endpoints. Both take `bundle:<themeId>/<path>` and serve from a registered bundle first; failing that, from a [theme draft](#theme-drafts) with that id when the request's `?v=` equals the draft's manifest version, sent `Cache-Control: no-cache` (`lib/themes/drafts/serve.ts`). Anything else is a 404.

#### `GET /api/themes/assets/[...path]`

Serve a theme's images and its font licence file. Only the files the theme's manifest references are served (icons, preview images, subsystem images, font licences); any other path in the bundle is a 404. Images and plain text only.

#### `GET /api/themes/fonts/[...path]`

Serve theme fonts.

---

### Themes (v1)

Modern theme management API with bundle support and registry integration.

#### `GET /api/v1/themes`

List all installed themes, the themes found but refused, and statistics.

**Authentication**: Not required (runs before auth is available)

**Response**: `200 OK`

```json
{
  "themes": [...],
  "refused": [
    {
      "id": "old-theme",
      "name": "Old Theme",
      "version": "1.0.0",
      "reason": "earlier-format",
      "source": "bundle",
      "message": "..."
    }
  ],
  "stats": {
    "total": 7,
    "withDarkMode": 7,
    "refused": 1
  }
}
```

`themes` includes the default theme. A refused theme is one made for an earlier Quilltap: a version 1 bundle among the installed themes (`reason: "earlier-format"`, `source: "bundle"`, uninstallable with `DELETE`) or a theme declared by a plugin (`reason: "plugin-theme"`, `source: "plugin"`, `pluginName` set; the plugin still loads). Refused themes are never registered and never applied.

#### `GET /api/v1/themes?action=registry`

Browse themes from all enabled registry sources.

**Query Parameters**:
- `q` (optional) - Search query to filter registry themes

**Response**: `200 OK`

```json
{
  "themes": [...]
}
```

#### `GET /api/v1/themes?action=registry-sources`

List configured theme registry sources.

**Response**: `200 OK`

```json
{
  "sources": [...]
}
```

#### `GET /api/v1/themes?action=updates`

Check for available theme updates across installed bundle themes.

**Response**: `200 OK`

```json
{
  "updates": [...]
}
```

#### `POST /api/v1/themes?action=install`

Install a `.qtap-theme` bundle via multipart upload. A bundle whose `formatVersion` is earlier than 2 is refused with a `400` before anything is written.

**Request**: `multipart/form-data`
- `theme` (required) - The `.qtap-theme` file

**Response**: `201 Created`

```json
{
  "message": "Theme installed successfully",
  "themeId": "my-theme",
  "version": "1.0.0"
}
```

#### `POST /api/v1/themes?action=install-from-url`

Install a `.qtap-theme` bundle from a URL.

**Request Body**:

```json
{
  "url": "https://example.com/my-theme.qtap-theme"
}
```

**Response**: `201 Created`

```json
{
  "message": "Theme installed successfully",
  "themeId": "my-theme",
  "version": "1.0.0"
}
```

#### `POST /api/v1/themes?action=add-source`

Add a theme registry source.

**Request Body**:

```json
{
  "name": "My Registry",
  "url": "https://registry.example.com/themes.json",
  "publicKey": "optional-ed25519-public-key"
}
```

**Response**: `201 Created`

```json
{
  "message": "Registry source added",
  "source": { ... }
}
```

#### `POST /api/v1/themes?action=remove-source`

Remove a theme registry source.

**Request Body**:

```json
{
  "name": "My Registry"
}
```

**Response**: `200 OK`

```json
{
  "message": "Registry source \"My Registry\" removed"
}
```

#### `POST /api/v1/themes?action=refresh`

Refresh all registry indexes.

**Response**: `200 OK`

```json
{
  "message": "Refreshed registries, found 12 themes",
  "themeCount": 12
}
```

#### `POST /api/v1/themes?action=install-registry`

Install a theme from a registry source.

**Request Body**:

```json
{
  "themeId": "theme-id",
  "registryUrl": "https://registry.example.com/themes.json"
}
```

**Response**: `201 Created`

```json
{
  "message": "Theme installed from registry",
  "themeId": "theme-id",
  "version": "1.0.0"
}
```

#### `GET /api/v1/themes/[themeId]`

Get metadata for a single theme.

#### `GET /api/v1/themes/[themeId]?action=tokens`

What the client needs to apply the theme: `{ css, choices, features, fonts, icons, subsystems, images }`. `css` is everything the injector writes, compiled and validated server-side in order (font faces, tokens, icon overrides, scoped custom CSS); `choices` (e.g. `{ density: "comfortable" }`) and `features` (`pageBackground`, `focusRing`, `scrollbar`) become `data-qt-*` attributes on `<html>` (`applyThemeToDom`). The default theme's `css` is empty: the app's own stylesheet is the default.

#### `GET /api/v1/themes/[themeId]?action=export`

Export the theme as a downloadable `.qtap-theme` bundle, as installed (`formatVersion: 2`). The default theme has no bundle and returns `400`.

#### `DELETE /api/v1/themes/[themeId]`

Uninstall a bundle theme, or a refused version 1 bundle. A plugin's refused theme cannot be uninstalled here (`400`); disable or remove the plugin instead.

---

### Theme Drafts

Calliope's Atelier (the theme editor, Calliope Live Spec D). A draft is the folder `Themes/<id>/` in Quilltap General holding an unpacked version 2 bundle — no database row; dates come from the store. `lib/themes/drafts/` is the only code that knows the location. Any document edit may change a draft's files, so a file that does not parse is an issue on the draft, not an error from the route. Validation is the installed-bundle loader's (`loadThemeFromSource`). An install publishes the `themes` realtime topic (which also refreshes draft queries); draft saves publish nothing — two editors of one draft are reconciled by the revision check.

Errors: `400` a malformed upload or an operation refused for a reason the caller can act on (an unknown icon, a missing image); `404` unknown draft; `409` stale `revision` (`{ currentRevision }`), stale `manifestRevision` (`{ currentManifestRevision }`), a file still in use (`{ path, usedBy: string[] }`) or an unreadable `theme.json` on a manifest write; `413` an upload over a bundle limit; `422` an upload refused (wrong type, contents that do not match the extension), a manifest edit that would leave `theme.json` invalid, or an install refused (`{ errors: string[] }`); `503` Quilltap General unavailable.

#### `GET /api/v1/theme-drafts`

`{ drafts: DraftSummary[] }` — `{ id, name, updatedAt, errorCount, warningCount }` each.

#### `POST /api/v1/theme-drafts`

Create a draft. Body (strict): `{ name: string (1–100), from?: string }`. Without `from`, an empty tokens document (the default theme); with it, a copy of every file of the registered theme `from` under a new id (derived from `name`, de-duplicated) at version `0.1.0`. An unknown `from` is `400`. Returns `201` `{ draft: DraftDetail }`.

#### `POST /api/v1/theme-drafts?action=import`

Calliope Live Spec G. Open a `.qtap-theme` as a new draft. `multipart/form-data` with exactly one file in `file` and no other field. The upload must state its `Content-Length` (`411` otherwise), and one past the bundle limit (`MAX_BUNDLE_SIZE`) is refused with `413` before the body is read. The archive is validated and extracted by `lib/themes/bundle-archive.ts`, under every check an install runs, into a temporary directory that is always removed. Refusals carry `{ errors: string[], reason }`: `reason: 'refused'` (`422`) for a version 1 bundle, with the earlier-theme message; `'invalid'` (`422`) for one that would not install; `'limit'` (`413`). The draft keeps the bundle's name and version and takes the bundle's id, or the next free one (`rains-2`); nothing existing is replaced. Returns `201` `{ draft: DraftDetail, bundleId, idChanged }`.

#### `GET /api/v1/theme-drafts/[id]`

`{ draft: DraftDetail }`: `id`, `manifest` (parsed, or `null`), `tokens` (or `null` when missing or unparseable), `revision` (content hash of `tokens.json`, or `missing`), `uri` (the folder's `qtap://` address), `compiled` (`{ fontFaces, icons, custom }` — the parts the editor cannot change yet, compiled server-side; empty when invalid), `subsystems` (manifest overrides with image paths turned into draft asset URLs), `issues` (`{ severity, message, file?, line? }[]` — `file` is the bundle path and `line` the 1-based line where the engine knows them, Spec G), `updatedAt`, `version`, `mountPointId` (Quilltap General, for a Scriptorium link), `styles` (`{ path, text, revision }` — the custom stylesheet named by `stylesPath`, `revision` its content hash — or `null` when the manifest names none), `images` (`{ path, type, url }[]` — every image file), `manifestRevision` (content hash of `theme.json`, sent back with every manifest or file operation), `files` (`{ path, size, kind, users, usedBy, unused, font? }[]` — `kind` is `manifest` / `tokens` / `styles` / `font` / `licence` / `image` / `other`; `users` are `BundleFileUse` entries from `bundleFileUsage` (`lib/themes/engine/usage.ts`) and `usedBy` the same in words; `unused` marks a font or image nothing refers to; `font` is what a font file says it is — family, weight, style, variable, embedding, licence, licence URL — or `null` when unreadable) and `totals` (`{ files, bytes, limits: { files, bytes, fileBytes } }`, the limits from `bundle-archive`).

#### `GET /api/v1/theme-drafts/[id]?action=export&form=theme|draft`

Download the draft as a `.qtap-theme` archive (`application/zip`, `Content-Disposition: attachment`). `form` (strict query; default `draft`, anything else `400`):

- `theme` — the installable build, made by the same step as `?action=install` (`writeBuiltDraft`): unused fonts and images left out, raster images as WebP, TrueType / OpenType fonts as WOFF2, references rewritten. Named `<id>-<version>.qtap-theme`.
- `draft` — every file as stored: originals kept, nothing converted, unused files included. Named `<id>-<version>-draft.qtap-theme`; opening it with `?action=import` gives back the same draft.

Neither installs anything or bumps the draft's version. `422 { errors }` while the draft has validation errors or a file will not convert; the packed archive is also run through `validateThemeBundle`, so an exported file always installs and imports. Writes nothing. `exportDraft(id, form)` (`lib/themes/drafts/service.ts`).

#### `PUT /api/v1/theme-drafts/[id]`

Save the tokens or the custom stylesheet. Body (strict), one of:

- `{ revision: string, tokens: ThemeTokensDocument }` — `tokens.json`;
- `{ stylesRevision: string, css: string }` — the stylesheet named by `stylesPath` (Spec G; `400` when the manifest names none, `413` past the per-file limit). The text is written exactly as sent; CSS the scoper refuses is still saved, and its errors come back as draft issues with `file` and `line`.

Written only when the revision matches the stored file, else `409 { currentRevision }`. The name, description and every other manifest field are changed through `?action=set-manifest`. Returns `{ draft: DraftDetail }`.

#### `DELETE /api/v1/theme-drafts/[id]`

Delete the draft folder. A theme installed from it stays installed.

#### Manifest and file operations — `POST /api/v1/theme-drafts/[id]?action=…`

Calliope Live Spec F. The client never writes `theme.json` or a draft file directly: each change is a named operation (`lib/themes/drafts/operations.ts`, uploads checked by `uploads.ts`). Every operation except `read-font` takes the `manifestRevision` it read and is refused with `409 { currentManifestRevision }` when `theme.json` has moved on; each returns `{ draft: DraftDetail }`, plus `path` (the stored file) for an upload and `deleted` (paths) where a file went with it.

Uploads are `multipart/form-data` with exactly one file in `file` and every other field once, as text, held to a strict schema. The stored name is built by the server from the browser's (diacritics folded, unsafe characters turned into `-`, `-2`, `-3`… on a collision compared without case) in a fixed folder: `fonts/` (fonts, and `.txt` / `.md` licence files), `images/`, `icons/`. A font's or raster image's extension must agree with its leading bytes. Limits are the bundle's (`MAX_FILE_SIZE`, `MAX_FILE_COUNT`, `MAX_BUNDLE_SIZE`): `413` past one.

| Action | Body | Effect |
|---|---|---|
| `read-font` | multipart: `file` | Reads a font's tables and writes nothing. `{ font: { read: true, info } }` or `{ font: { read: false, reason, guess, format } }` (a guess from the file name). |
| `add-font` | multipart: `file`, `manifestRevision`, `license`, optional `family`, `weight`, `style`, `display`, `licenseFile` | Stores a `.woff2` / `.woff` / `.ttf` / `.otf` and adds a `fonts[]` entry; omitted family/weight/style come from the font's own tables. |
| `update-font` | `{ manifestRevision, index, fields: { family?, weight?, style?, display?, license?, licenseFile? } }` | Changes one `fonts[]` entry; `null` clears an optional field. |
| `remove-font` | `{ manifestRevision, index }` | Drops the entry, and its file when nothing else uses it. |
| `add-licence-file` | multipart: `file` (`.txt` / `.md`), `manifestRevision` | Stores a licence text under `fonts/`; name it from a font with `update-font`. |
| `add-image` | multipart: `file`, `manifestRevision` | Stores a PNG, JPEG, GIF, WebP, AVIF or SVG under `images/`. |
| `remove-file` | `{ manifestRevision, path }` | Deletes a draft file; `409 { path, usedBy }` while anything uses it (`bundleFileUsage`). Only image, font and licence files may be removed (`400` otherwise). |
| `set-icon` | multipart: `file` (`.svg` / `.webp`), `manifestRevision`, `name` | Stores the file under `icons/` and points `iconOverrides[name]` at it; an unknown icon name is `400`. The file it replaces goes when nothing else uses it. |
| `clear-icon` | `{ manifestRevision, name }` | Removes the override, and its file when nothing else uses it. |
| `set-subsystem` | `{ manifestRevision, subsystem, fields: { name?, description?, thumbnail?, backgroundImage? } }` | Sets one subsystem override; an empty field clears it, `'none'` means no picture, an image must be an image file in the draft, and an unknown subsystem is `400`. |
| `set-styles-file` | `{ manifestRevision }` | Names `styles.css` as the stylesheet (`stylesPath`), creating it empty when absent (Spec G). |
| `clear-styles-file` | `{ manifestRevision, deleteFile? }` | Removes `stylesPath` from the manifest first, then deletes the file only when `deleteFile` is `true`. |
| `set-manifest` | `{ manifestRevision, fields: { name?, description?, author?, license?, tags?, supportsDarkMode?, previewImage? } }` | Sets the named manifest fields. `author` is a string or `{ name, email?, url? }` and optional only (not nullable); `description`, `license` and `previewImage` take `null` to clear. A result the manifest schema refuses is `422 { errors }`. |

#### `POST /api/v1/theme-drafts/[id]?action=install`

Install the draft: `422` while it has validation errors, or when its id belongs to a bundled theme. Otherwise its files are copied to a temporary directory, raster images converted to WebP there (`lib/themes/convert-images.ts`; the draft keeps its originals), packed, and installed through the ordinary bundle install, replacing an earlier install; the theme is registered without a restart (`lib/themes/hot-load.ts`). Then the draft's patch version is bumped, so draft and install never share asset URLs. Font and image files nothing uses (`unused` in the detail) are left out of the copy; TrueType and OpenType fonts are converted to WOFF2 there (`lib/themes/convert-fonts.ts`; WOFF and WOFF2 are packed as is), and a font that will not convert refuses the install (`422`). Returns `{ result: { themeId, version, draftVersion, conversion: { converted, reencoded, skippedAnimated }, fontConversion: { [original]: newPath }, leftOut: string[] } }`.

---

### Search

#### `GET /api/v1/ui/search?q=query`

Global search (substring, case-insensitive) across every searchable entity. This
is the endpoint behind the ⌘K search bar; the response shape is
`SearchResponse` in [`components/search/types.ts`](/components/search/types.ts),
returned **unwrapped** (no `{ data }` envelope).

**Query Parameters**:
- `q` — search query (required, minimum 2 characters; shorter → `400`)
- `types` — comma-separated list of types to search. Valid values:
  `chats`, `characters`, `documents`, `tags`, `messages`, `memories`.
  Unrecognised names are ignored; an empty or absent list searches all types.
- `perType` — results per type (default `5`, clamped to `1`–`50`; a value
  that is not a number means the default)
- `offset` — results of the one requested type to skip (default `0`). Allowed
  only when exactly one type is searched; with several types, or none named,
  any `offset` is `400`.

`limit` is not read (it was removed in 4.17 with the flat `results` list).

**Response**: `200 OK`

```json
{
  "query": "manifesto",
  "groups": [
    { "type": "chats", "total": 1, "hasMore": false, "results": [ { "id": "...", "type": "chats", "name": "A manifesto", "url": "...", "...": "..." } ] },
    { "type": "documents", "total": 40, "hasMore": true, "results": [ "... up to perType ..." ] }
  ],
  "totalCount": 41,
  "countsByType": { "chats": 1, "documents": 40 }
}
```

`groups` holds one entry per type with at least one match, in the fixed
order `chats`, `characters`, `documents`, `tags`, `messages`, `memories`
(`ALL_SEARCH_TYPES`). Each group's `results` are at most `perType` long, from
`offset`; `total` counts every match of that type and `hasMore` says more
follow. `totalCount` and `countsByType` count the whole match set, before the
per-type bound.

Every result carries `id`, `type`, `name`, `matchedField`, `matchedValue`,
`snippet`, `url`, `matchPriority`, `createdAt` and `updatedAt`, plus per-type
extras. `matchPriority` is `0` a name or title equal to the query, `1` a name
or title containing it, `2` a body (description, message, memory summary,
document text) containing it, `3` a body matched by token only (a message
search hit without the literal phrase). Chat titles and character, tag and
document file names are names; a document's relative path ranks `1` with its
name (`lib/mount-index/document-text-search.ts`). Inside a group, results sort by
`matchPriority`, then `updatedAt` descending.

**Type notes**:
- `messages` searches message content and links back to `/salon/<chatId>?msg=<id>`.
- `memories` searches memory summaries per character.
- `tags` matches tag names. Each result's `usageCount` is the number of characters and chats carrying the tag, and its `url` is `/settings?section=tags` (no page lists what carries a tag).
- `documents` searches file names, relative paths, and extracted document text
  across every **enabled** document store — character vaults included, the
  vaults of *archived* characters excluded. Documents flagged
  `character_read: false` are included (that flag gates characters, not the
  operator), and only file types Document Mode can open are searched
  (`markdown`, `txt`, `json`, `jsonl`). Extras on the result:
  `mountPointId` (what a result is opened with, and what the deep link
  carries, so both survive a rename of the store), `mountPointName` (for
  display), `storeType` (`documents` | `character`), and `relativePath`. The `url` is the **standalone** Document
  Mode deep link
  (`/workspace?open=document-standalone&scope=document_store&mountPoint=…&filePath=…`),
  which attaches the document to no conversation; the search UI upgrades a
  plain left click to an in-chat open when a Salon is focused. Implementation:
  [`lib/mount-index/document-text-search.ts`](/lib/mount-index/document-text-search.ts).

---

### Search & Replace

Bulk search-and-replace. `execute` and `preview` are scoped to one chat or one character and cover messages and memories. The `global-*` actions cover every class of record in the instance.

#### `POST /api/v1/search-replace?action=execute`

Execute a search/replace operation.

**Request Body**:

```json
{
  "scope": { "type": "chat", "chatId": "chat-uuid" },
  "searchText": "old name",
  "replaceText": "new name",
  "includeMessages": true,
  "includeMemories": true
}
```

**Scope Options**:
- `{ "type": "chat", "chatId": "uuid" }` - Scope to a specific chat
- `{ "type": "character", "characterId": "uuid" }` - Scope to a specific character

**Response**: `200 OK`

Returns execution results with counts of replacements made.

#### `POST /api/v1/search-replace?action=preview`

Preview counts for a search/replace operation without executing.

**Request Body**: Same as `execute`.

**Response**: `200 OK`

Returns preview counts of matches found.

**Note**: A POST with no action parameter returns `400 Bad Request` with message "Action parameter required: execute, preview, global-execute, global-preview or global-stop".

`execute` answers `409` while a global replace is running: the two never overlap (`lib/search-replace/run-lock.ts`, #441).

Both scoped actions match exactly and case-sensitively. They rewrite `message` rows spoken as USER or ASSISTANT (a staff row's `opaqueContent` with its `content`), never a TOOL row, and queue a conversation render for each chat they change.

#### `POST /api/v1/search-replace?action=global-preview`

Count what a replace across the whole instance would change, class by class. Writes nothing. This is the Library's Search & Replace tab (`/search-replace`).

**Request Body** (strict: an unknown field is a `400`):

```json
{
  "searchText": "Old Town",
  "replaceText": "New Town",
  "caseSensitive": true,
  "wholeWord": true,
  "targets": ["messages", "memories", "documents"]
}
```

- `searchText`: 1 to 1000 characters, with at least one that is not whitespace. Matched literally.
- `replaceText`: up to 1000 characters, written literally; empty deletes the term. Must differ from `searchText`.
- `wholeWord`: no letter, digit or underscore directly before a term that starts with one, or after a term that ends with one.
- `targets`: at least one class id from `REPLACE_TARGETS` (`lib/search-replace/targets.ts`): `messages`, `staff-messages`, `chat-titles`, `summaries`, `memories`, `characters`, `groups`, `projects`, `documents`, `scenarios`, `mail`, `atlas`, `wardrobe`, `inventory`, `disguises`.

**Response**: `200 OK`

```json
{
  "targets": [
    {
      "id": "messages",
      "records": 12,
      "occurrences": 31,
      "samples": [
        { "location": "Chat: The Long Night", "excerpt": { "before": "We met in ", "match": "Old Town", "after": " at dusk." } }
      ],
      "notes": []
    }
  ],
  "totalRecords": 12,
  "totalOccurrences": 31
}
```

One entry per requested class, in catalogue order, with up to 8 samples each (`field` names the part of the record where there is more than one). A class that could not be searched answers with zeros and a note. `notes` also reports files and stores that were skipped.

#### `POST /api/v1/search-replace?action=global-execute`

Rewrite the term in the requested classes. Same body as `global-preview`, plus an optional `progressId` (a UUID the caller makes up) to publish progress under. The request blocks until the replace is done; the run goes on if the client goes away, and `global-status` reports it and its result. It cannot be undone, and there is no transaction across classes: a record that fails is reported and the rest continue. `global-stop` ends it before its next record.

Each class is written through its own door, which is what keeps embeddings in step: a memory is embedded again before it is written, a document's write re-chunks it and queues its embedding, and a chat whose messages changed has a conversation render queued.

**Response**: `200 OK`

```json
{
  "targets": [
    {
      "id": "memories",
      "recordsChanged": 40,
      "occurrences": 52,
      "reembedded": 38,
      "reembedQueued": 0,
      "errors": ["Memory of Ada was left unchanged: its new text could not be embedded (…)"],
      "errorCount": 1,
      "notes": []
    }
  ],
  "totalRecordsChanged": 40,
  "totalOccurrences": 52,
  "totalErrors": 1,
  "durationMs": 18234,
  "stopped": false
}
```

`reembedQueued` counts conversations for the two message classes and records rewritten for the others. `errors` holds the first 20 failures; `errorCount` is the total. `stopped` is true when `global-stop` ended the run early; a class it never reached answers zero with a "Not started" note, and the class it stopped in carries a "Stopped part-way" note.

**Errors**: `400` for an invalid body; `409` when a global replace is already running (one at a time per instance) or a scoped `execute` or a character's Rename / Replace (`POST /api/v1/characters/[id]?action=rename`) is in progress. Nothing is written for a refused run.

#### `GET /api/v1/search-replace?action=global-status`

What global replace is running, and how the last one ended (#441). The page reads it on load to re-attach to a run it did not start: it follows `running.progressId` on `global-progress` (which replays the backlog) and reads `last` once `running` is null.

```json
{
  "running": {
    "progressId": "00000000-0000-4000-8000-00000000feed",
    "startedAt": "2026-12-05T20:00:00.000Z",
    "searchText": "Bob",
    "replaceText": "Robert",
    "caseSensitive": true,
    "wholeWord": true,
    "targets": ["messages", "memories"],
    "stopRequested": false
  },
  "last": {
    "progressId": "…",
    "finishedAt": "…",
    "outcome": "completed",
    "result": { "…": "as global-execute" },
    "error": null
  },
  "scopedRuns": 0
}
```

`last.outcome` is `completed`, `stopped` or `failed` (then `result` is null and `error` says why). Only the most recent run is kept, in memory; a restart forgets it.

#### `POST /api/v1/search-replace?action=global-stop`

Ask the running global replace to stop before its next record. Records already rewritten stay rewritten. Answers `{ "stopRequested": true }`, or `409` when nothing is running.

#### `GET /api/v1/search-replace?action=global-progress&id=<progressId>`

Server-sent events for a running replace, on the operation-progress bus. The backlog is replayed to a reader that attaches late. Each `data:` frame is one of:

- `{ "kind": "target", "targetId": "messages", "label": "Messages & Staff announcements", "index": 1, "total": 4, "ts": … }` when a step begins. A step may serve several classes.
- `{ "kind": "progress", "targetId": "messages", "done": 12, "total": 40, "ts": … }` at most every 200 ms, and always for the last record.
- `{ "kind": "done", "ts": … }` or `{ "kind": "error", "message": "…", "ts": … }`, after which the stream closes.

`400` when `id` is missing or not a UUID.

---

### Agent Runs

#### `GET /api/v1/system/agent-runs?scope=<chatId | workbench>`

The tool loops with no stream of their own that are under way in one scope: a Carina answerer, Brahma consulted inline (`@Brahma`), or a custom tool's researched consult. `scope` is required and is the id of the chat the run was started from, or `workbench` for a trial on Pascal's Workbench; without it the answer is `400`. Read-only, from memory (`lib/agent-runs/registry.ts`), sent with `Cache-Control: no-store`. A run is listed from the moment its loop starts to the moment it ends, and nothing is kept afterwards. The `agentRuns` realtime topic, scoped by the same value, says when to read again.

```json
{
  "runs": [
    {
      "id": "8eddc3b8-b3c9-447e-8a48-85732bb80d1c",
      "scope": "4e78e897-5b98-4f7a-991e-0510995ef8b5",
      "kind": "custom-tool-research",
      "actor": "Pascal",
      "subject": "The Club Archive",
      "startedAt": 1796095605408,
      "toolCalls": [
        { "name": "lookup_group", "arguments": { "group": "Aeronauts Club" }, "pending": false, "success": true },
        { "name": "run_sql", "arguments": { "sql": "SELECT name FROM characters" }, "pending": true }
      ],
      "reasoning": "The roster first, then the letters."
    }
  ]
}
```

- `kind` is `carina`, `brahma` or `custom-tool-research`. `actor` is who is at work (the answerer's name, `Brahma`, `Pascal`); `subject` is a custom tool's title, otherwise `null`.
- `toolCalls` is in call order. Tool results are never included; each argument is flattened to a string, number or boolean of at most 300 characters; `error` (at most 300 characters) is present on a failed call.
- `reasoning` is the current model call's reasoning so far (the last 12,000 characters), for display only.
- Runs are listed oldest first. An empty list means nothing is running in that scope.

---

### Background Jobs

#### `GET /api/v1/system/jobs`

Get queue status and jobs.

**Query params:**

| Param | Effect |
|---|---|
| `includeJobs=true` | include the 50 most recent job rows (implies `includeByType`) |
| `includeByType=true` | include the per-job-type active breakdown |
| `chatId=<id>` | include pending jobs for that chat |

`activeByKind` is always present and is what the toolbar chips poll. It groups
work by *activity kind* (`memory`, `embedding`, `summary`, `danger`, `image` —
see `lib/background-jobs/activity-kinds.ts`) and merges two sources: active
`background_jobs` rows, and non-job work registered with the in-process activity
registry (`lib/background-jobs/activity-registry.ts`), which is how inline work
like the `generate_image` tool or a live Concierge classification gets counted.
`startedByKind` is a monotonic per-kind count of completed spans, so a client can
tell that work passed through between two polls.

`activeByType` costs a full read of every active row, so it is opt-in via
`includeByType`.

**Response**: `200 OK`

```json
{
  "stats": {
    "pending": 5,
    "processing": 1,
    "completed": 100,
    "failed": 2,
    "activeTotal": 6
  },
  "activeByKind": {
    "memory": 2,
    "embedding": 0,
    "summary": 1,
    "danger": 0,
    "image": 1
  },
  "startedByKind": {
    "memory": 41,
    "embedding": 903,
    "summary": 88,
    "danger": 152,
    "image": 12
  },
  "jobs": [
    {
      "id": "job-uuid",
      "type": "MEMORY_EXTRACTION",
      "status": "pending",
      "priority": 200,
      "estimatedTokens": 1500,
      "createdAt": "2025-01-19T10:00:00.000Z"
    }
  ],
  "totalEstimatedTokens": 15000
}
```

#### `POST /api/v1/system/jobs`

Enqueue a background job by hand (an operator tool; no UI calls it). Body (strict): `type` (a `BackgroundJobType`), `payload` (an object), optional `lane` (`foreground`, `indexing`, `conversation` or `backfill`; default: the job type's lane from `lib/background-jobs/job-lanes.ts`) and `maxAttempts` (integer 1–20). The old `priority` field is gone; sending it is a `400`, as is any malformed body. The payload is not yet checked per job type. Answers `201 { jobId, message }`.

#### `GET /api/v1/system/jobs/[id]`

Get job details.

#### `DELETE /api/v1/system/jobs/[id]`

Delete a job.

#### `POST /api/v1/system/jobs/[id]?action=pause`

Pause a job.

#### `POST /api/v1/system/jobs/[id]?action=resume`

Resume a paused job.

#### `/api/v1/system/tools` — layout

The route is a dispatch table; each feature lives in `lib/system-tools/` (`delete-data.ts`, `tasks-queue.ts`, `export.ts`, `import.ts`, `almanack-reports.ts`, `ai-import.ts`) with its Zod body and query schemas beside its handlers. A malformed body or query is the middleware's `400` (`{ error: 'Validation error', message, details }`, the old wording in `message`). Newly refused: an export `POST` with no `type`, an unknown export `scope`, a non-object `exportData` on `import-execute`, and a malformed `capabilities-report-generate` body (an empty body is still an untracked run). The `tasks-queue` `POST` still takes `{ action: 'start' | 'stop' }` in the body (a conformance item, §1.3), now validated.

#### `POST /api/v1/system/tools?action=delete-data`

Delete all user data (the Delete All Data card).

**Body:**
```json
{ "confirm": "DELETE_ALL_MY_DATA", "keepArchivedCharacterBundles": true }
```

`confirm` is required verbatim. `keepArchivedCharacterBundles` (optional, default `true`) spares archived-character `.qtap` bundles (`files` rows of category `ARCHIVE` and their on-disk bytes) from the wipe; the character rows themselves are deleted, so what survives is a loose, importable bundle. Pass `false` to wipe the bundles too. The response `summary` includes `archiveBundles` (bundles present) and `archiveBundlesKept`; `files` counts only the files actually deleted.

#### `GET /api/v1/system/tools?action=delete-data-preview`

Count-only preview for the deletion above; the summary's `archiveBundles` reports the bundles on hand (nothing is deleted).

#### `POST /api/v1/system/tools?action=tasks-queue-start` / `?action=tasks-queue-stop`

Start or stop the background-job processor (no body). Formerly `POST ?action=tasks-queue` with `{ action: 'start' | 'stop' }`, which still answers for one release.

#### `GET /api/v1/system/tools?action=tasks-queue`

Get tasks queue status. The response includes `maxConcurrentJobs` — the current global background-job concurrency cap. Each entry in `jobs` carries `priority` and `lane` (`foreground`, `indexing`, `conversation`, `backfill`, or `null` for a stored priority that names no lane). `jobs` is in the order the jobs will run: running jobs first, then claimable jobs by lane and age, then jobs not yet claimable (a retry in backoff, a held or paused job) by `scheduledAt`.

#### `GET /api/v1/system/tools?action=job-concurrency`

Get the global background-job concurrency cap (how many jobs of any type the dispatcher runs at once).

**Response:**
```json
{ "success": true, "concurrency": 4 }
```

#### `POST /api/v1/system/tools?action=job-concurrency`

Set the global background-job concurrency cap. Applies within ~2 s without a restart.

**Body:**
```json
{ "concurrency": 8 }
```

`concurrency` is an integer in the range 1–32. Returns `{ "success": true, "concurrency": 8 }`.

#### `GET /api/v1/system/tools?action=export-entities`

List the entities of one export type, for the export wizard's selection step.

**Query Parameters:**
- `type` (required) — an `ExportEntityType`: `characters`, `chats`, `roleplay-templates`, `prompt-templates`, `connection-profiles`, `image-profiles`, `embedding-profiles`, `tags`, `projects`, `groups`, `document-stores`, `files`, `provider-models`, `plugin-configs`, `instance-settings`.

**Response:**
```json
{
  "success": true,
  "entities": [{ "id": "…", "name": "…", "memoryCount": 12 }],
  "totalMemoryCount": 12
}
```

`memoryCount` / `totalMemoryCount` are present only for `characters` and `chats`.

Scoping notes, because they are not uniform:

- `document-stores` and `provider-models` are **instance-scoped** — they come from the global repositories, not the user-scoped ones.
- `prompt-templates` and `roleplay-templates` exclude built-ins (`isBuiltIn`), which are seeded from `prompts/` on every instance.
- `files` excludes backup files (`category === 'BACKUP'` or `folderPath === '/backups'`), mirroring the backup service's own rule.
- `instance-settings` is keyed by **setting key**, not a UUID — the table has no id column — and omits the keys that only make sense inside the exporting instance (the three mount-point pointers, `lastMaintenanceSweepAt`, `highest_app_version`).

An unknown `type` returns 400.

#### `POST /api/v1/system/tools?action=export`

Create a `.qtap` export, streamed as NDJSON (`Content-Disposition: attachment; filename="quilltap-<type>-<date>.qtap"`).

**Body:**
```json
{ "type": "characters", "scope": "selected", "selectedIds": ["uuid"], "includeMemories": false }
```

`type` is an `ExportEntityType` (see `export-entities`). `scope` is `all` (default) or `selected`.

#### `GET /api/v1/system/tools?action=export-preview`

Preview what an export would contain.

**Query Parameters:**
- `type` (required) — an `ExportEntityType`
- `scope` — `all` (default) or `selected`
- `selectedIds` — comma-separated ids, for `selected`
- `includeMemories` — `true` to count memories

Returns the preview object. 400 if `type` is missing.

#### `POST /api/v1/system/tools?action=import-preview`

Preview an import without writing anything. Send `multipart/form-data` with `file` (a `.qtap`, NDJSON or legacy JSON), or a JSON body `{ "exportData": {…} }` for older clients. A file that is not `quilltap-export` v1.0 returns 400.

#### `POST /api/v1/system/tools?action=import-execute`

Run the import. Send `multipart/form-data` with `file` and an `options` JSON string, or a JSON body `{ "exportData": {…}, "options": {…} }`.

**Options:**
```json
{ "conflictStrategy": "skip", "importMemories": false, "selectedIds": { "characters": ["uuid"] } }
```

`conflictStrategy` is required: `skip`, `replace` (alias of `overwrite`), `overwrite`, or `duplicate`. `selectedIds` (optional) limits the import to the listed ids per entity type. Returns the import result (`success`, `imported`, `skipped`, `warnings`, `importedCharacterIds`, …).

#### `POST /api/v1/system/tools?action=ai-import-stream`

Generate characters from source material with an LLM, streamed as Server-Sent Events (`text/event-stream`, one `data: {…}` progress event per line).

**Body:**
```json
{
  "profileId": "uuid",
  "sourceFileIds": ["uuid"],
  "sourceText": "",
  "includeMemories": true,
  "includeChats": false,
  "existingResult": null,
  "regenerateSteps": null
}
```

`profileId` is required, and at least one of `sourceFileIds` / `sourceText` must be non-empty (400 otherwise). `existingResult` and `regenerateSteps` re-run selected steps against an earlier result.

#### The Almanack actions

The Almanack (system report) is served by five `capabilities-report-*` actions; the names predate the rename and are kept so saved links keep working. Reports are Markdown files in the `/reports` folder.

- `POST …?action=capabilities-report-generate` — generate and save a new report. Optional body `{ "progressId": "uuid" }` correlates the progress stream. Returns `{ "success": true, "reportId", "filename", "storageKey", "size", "content" }`; `reportId` is the file id the other actions key off.
- `GET …?action=capabilities-report-progress&id=<progressId>` — Server-Sent Events of phase progress for a run. Replays the backlog (including a terminal `done`/`error`) so a reopened card can re-attach. 400 without `id`.
- `GET …?action=capabilities-report-list` — `{ "reports": [{ "id", "filename", "storageKey", "createdAt", "size" }] }`, newest first.
- `GET …?action=capabilities-report-get&reportId=<id>` — `{ "reportId", "filename", "content", "size" }`. With `&download=true`, returns the Markdown as an attachment. 404 if not found.
- `POST …?action=capabilities-report-delete` — body `{ "reportId": "uuid" }`; deletes the report and its file. Returns `{ "success": true }`.

---

### LLM Tools

Endpoints for managing LLM tools available during chat conversations.

#### `GET /api/v1/tools`

List all available LLM tools that can be enabled/disabled per chat.

The built-in tools are `BUILT_IN_TOOL_PICKER` (`lib/tools/tool-picker.ts`): one entry per declared tool, either listed (name, description, category, definition, availability `requires`) or unlisted with a reason. The tool-definitions snapshot test fails on a declared tool with no entry. Unlisted: the Brahma-only tools, `request_full_context`, `submit_final_response`, and five tools no surface offers (`doc_move_folder` and the four `doc_*_blob` tools are executable, but `buildTools` never adds them to a tool list).

**Query Parameters:**
- `chatId` (optional) - Chat ID to check tool availability in context
- `includeSchemas` (optional, `true`) - include each tool's `parameters` JSON Schema (every listed built-in now has one)

**Response:**
```json
{
  "tools": [
    {
      "id": "generate_image",
      "name": "Generate Image",
      "description": "Generate images using AI image generation providers",
      "source": "built-in",
      "category": "media",
      "available": true
    },
    {
      "id": "search",
      "name": "Search",
      "description": "Search across the Scriptorium — character memories, past conversations, and document stores",
      "source": "built-in",
      "category": "memory",
      "available": true
    },
    {
      "id": "web_search",
      "name": "Web Search",
      "description": "Search the web for current information",
      "source": "built-in",
      "category": "search",
      "available": false,
      "unavailableReason": "Web search must be enabled in the connection profile"
    },
    {
      "id": "project_info",
      "name": "Project Info",
      "description": "Access project information and files (trimmed actions in v4.3)",
      "source": "built-in",
      "category": "project",
      "available": false,
      "unavailableReason": "Chat must be associated with a project"
    },
    {
      "id": "doc_read_file",
      "name": "Doc: Read File",
      "description": "Read a file from a document store (Scriptorium)",
      "source": "built-in",
      "category": "documents",
      "available": true
    },
    {
      "id": "self_inventory",
      "name": "Self Inventory",
      "description": "Introspect character: loaded memories, wardrobe, vault access, current outfit",
      "source": "built-in",
      "category": "self",
      "available": true
    },
    {
      "id": "help_search",
      "name": "Help Search",
      "description": "Search Quilltap help documentation for features, settings, and usage guidance",
      "source": "built-in",
      "category": "help",
      "available": true
    }
  ],
  "count": 6
}
```

**Built-in Tools (v4.3):**

The full list lives in `lib/tools/*-tool.ts`. Highlights:

| Tool ID | Description | Context Requirements |
|---------|-------------|---------------------|
| `generate_image` | AI image generation (Lantern) | Requires image profile on character |
| `search` | Unified search over memories, conversations, and Scriptorium documents (renamed from `search_memories`; the old name still works as a parser alias) | Always available |
| `web_search` | Web search via the configured search provider plugin | Requires web search enabled in connection profile |
| `help_search` / `help_navigate` / `help_settings` | Search and navigate the in-app help system | Always available |
| `project_info` | Project file access (trimmed action set in v4.3) | Chat must be in a project |
| `doc_read_file` / `doc_write_file` / `doc_str_replace` / `doc_grep` / `doc_list_files` / `doc_open_document` / `doc_focus` / `doc_create_folder` / `doc_delete_folder` / `doc_delete_file` / `doc_move_file` / `doc_move_folder` / `doc_copy_file` / `doc_insert_text` / `doc_read_heading` / `doc_update_heading` / `doc_read_frontmatter` / `doc_update_frontmatter` / `doc_read_blob` / `doc_write_blob` / `doc_list_blobs` / `doc_delete_blob` | Document-store (Scriptorium) read/write tools — replaces the old `file_management` tool | Document store available; some require Document Mode |
| `self_inventory` | Character introspection (loaded memories, wardrobe, vault access) | Always available |
| `state` | Persistent chat state (Pascal: inventory, stats, counters) | Always available |
| `rng` | Dice / coin / random rolls (Pascal) | Always available |
| `whisper` | Send a private message to a specific character | Multi-character chats |
| `read_conversation` | Read prior conversation history with filters | Always available |
| `upsert_annotation` | Add or revise the character's own conversation annotation (`delete_annotation` was removed in 4.16) | Always available |
| `wardrobe_list` / `wardrobe_read` / `wardrobe_wear` / `wardrobe_take_off` | Browse/inspect/wear/remove wardrobe items (own + project + Quilltap General) | `canDressThemselves` |
| `wardrobe_create` / `wardrobe_update` / `wardrobe_archive` | Author/edit/retire wardrobe items (own items only for edit/archive) | `canCreateOutfits` |
| `inventory_list` / `inventory_read` / `inventory_equip` / `inventory_unequip` / `inventory_create` / `inventory_update` / `inventory_archive` / `inventory_give` | The objects a character carries (category `inventory`): list with states, read one, equip / unequip (equipping a ref that names only an archetype makes an instance of the character's own; `inventory_pick_up` was folded into `inventory_equip` in 4.16), make / amend / archive their own, give one of their own to another participant | `canManageInventory` (null = on); never on the Brahma Console or the Scenario Builder |
| `log_create_entry` / `log_grep` / `log_read` | The Log (category `log`, group "The Log"): write a line stamped with the current chat and character; JavaScript-regex search over every entry; read by chat, character (name or id) and ISO-8601 date range. grep/read answer `{ entries: [{ id, message, conversationId, characterId, characterName, createdAt }], count, limit }` over the whole instance. Store: `log_entries` in the LLM logs database | On by default in the Salon; per-chat/project tool settings can switch each off; never on the Brahma Console |
| `read_memory` / `edit_memory` | The calling character's own memories (category `memory`, group "The Commonplace Book"): read one by id as `{ memory, context }`; edit takes the whole `memory` object back and writes the changed fields through `updateMemory`. Keystones refused | `canEditMemories` (default off) |
| `submit_final_response` | Agent-mode wrap-up | Agent mode only |
| `request_full_context` | Request full context expansion | Context compression enabled |

**Notes:**
- When `chatId` is provided, the response includes `available` and `unavailableReason` fields
- Plugin-provided tools are also included with `source: "plugin"`
- The `request_full_context` tool is intentionally excluded (always available when context compression is enabled)

---

### Plugins (v1)

Modern plugin management API under `/api/v1/`.

#### `GET /api/v1/plugins`

List all registered plugins with system stats.

**Query Parameters**:
- `filter=installed` - List only enabled/installed plugins

**Response**: `200 OK`

```json
{
  "plugins": [...],
  "stats": {
    "total": 15,
    "enabled": 14,
    "disabled": 1,
    "errors": 0,
    "initialized": true
  },
  "errors": [],
  "count": 15
}
```

#### `GET /api/v1/plugins?action=check-upgrades`

Check for available plugin upgrades with enhanced metadata including breaking change detection. Reads only; installs nothing. An upgrade whose newest version fails this Quilltap's compatibility check carries `needsQuilltapVersion` (the range its manifest asks for); the Upgrades view shows it without an install button.

**Response**: `200 OK`

```json
{
  "upgrades": [
    {
      "packageName": "qtap-plugin-example",
      "currentVersion": "1.0.0",
      "latestVersion": "1.1.0",
      "isNonBreaking": true
    },
    {
      "packageName": "qtap-plugin-other",
      "currentVersion": "2.0.0",
      "latestVersion": "3.0.0",
      "isNonBreaking": false,
      "needsQuilltapVersion": ">=5.0.0"
    }
  ],
  "lastChecked": "2026-01-15T12:00:00.000Z",
  "count": 1
}
```

#### `POST /api/v1/plugins?action=search`

Search the npm registry for Quilltap plugins.

**Request Body**:

```json
{
  "query": "openai",
  "type": "all"
}
```

**Validation**:
- `query`: Required, min 1 character
- `type`: Optional, one of `"provider"`, `"theme"`, `"tool"`, `"all"` (default: `"all"`)

**Response**: `200 OK`

```json
{
  "results": [
    {
      "name": "qtap-plugin-openai",
      "version": "1.0.5",
      "description": "OpenAI provider plugin",
      "author": "Foundry 9",
      "keywords": ["quilltap", "plugin", "openai"],
      "updated": "2026-01-15",
      "score": 0.95,
      "links": { ... }
    }
  ],
  "count": 1
}
```

#### `POST /api/v1/plugins?action=install`

Install or upgrade a plugin from npm. `version` is optional; without it the registry's `latest` is installed. The download is extracted into a staging folder and checked there (package name, manifest, Quilltap compatibility, main file); only then is it swapped in for the working copy by rename, and the plugin system reloaded. If the new version fails to load, the previous copy is put back and the response is a `400` whose error reads `Kept version X: <reason>`. A failed or refused install never removes the working copy.

**Request Body**:

```json
{
  "packageName": "qtap-plugin-example",
  "version": "1.0.0"
}
```

**Response**: `201 Created`

```json
{
  "success": true,
  "message": "Plugin installed successfully",
  "plugin": {
    "name": "qtap-plugin-example",
    "version": "1.0.0",
    "manifest": { ... }
  }
}
```

#### `POST /api/v1/plugins?action=uninstall`

Uninstall a plugin.

**Request Body**:

```json
{
  "packageName": "qtap-plugin-example"
}
```

**Response**: `200 OK`

```json
{
  "success": true,
  "message": "Plugin uninstalled successfully"
}
```

#### `GET /api/v1/plugins/[name]`

Get details for a single plugin.

#### `GET /api/v1/plugins/[name]?action=get-config`

Get the plugin's current configuration.

#### `PUT /api/v1/plugins/[name]`

Enable or disable the plugin. The choice is saved first (`persistPluginEnablement`), so it survives a restart. The plugins are then reloaded (`reloadPlugins`, `lib/plugins/loader.ts`): every capability registry (providers, tools, search, moderation, system prompts, plugin API routes) is rebuilt from the plugins now on, the background-job child is sent `plugins-changed` and reloads its own, and the built-in prompt templates are re-seeded. The change applies to the next request; no restart is needed.

**Request Body:** `{ "enabled": boolean }`

**Response:** `200 OK` with `{ success, message, name, enabled }`; `404` when no plugin has that name or package name.

#### `POST /api/v1/plugins/[name]?action=set-config`

Update the plugin's configuration.

---

### Projects

Project management endpoints for organizing chats, files, and characters.

#### `GET /api/v1/projects`

List all projects for the current user.

#### `POST /api/v1/projects`

Create a new project.

**Request Body:**
```json
{
  "name": "My Project",
  "description": "Optional description",
  "instructions": "Optional system prompt instructions",
  "allowAnyCharacter": true
}
```

`allowAnyCharacter` defaults to `true`. When `false`, only characters on `characterRoster` may use their tools on the project's files and the project tier of the shared wardrobe (see `lib/projects/roster-access.ts`); chat membership is never restricted.

#### `GET /api/v1/projects/[id]`

Get project details with enriched character roster and counts.

#### `PUT /api/v1/projects/[id]`

Update project properties.

**Request Body:**
```json
{
  "name": "Updated Name",
  "description": "Updated description",
  "instructions": "Updated instructions",
  "allowAnyCharacter": true,
  "color": "#3b82f6",
  "icon": "folder"
}
```

Every field is optional. Also accepted (all nullable): `characterRoster` (array of ids), `defaultAgentModeEnabled`,
`defaultAvatarGenerationEnabled`, `defaultImageProfileId`, `defaultRoleplayTemplateId`,
`defaultAlertCharactersOfLanternImages`, `answerConfirmationOverride` (`"ON"` / `"OFF"`),
`brahmaConnectionProfileId` (the engine for `@Brahma` in this project's chats), `webSearchProviderName` (the
`search_web` provider for this project's chats, a search plugin's `providerName`; a name no installed search
plugin has is a `400`), and `backgroundDisplayMode`
(`"latest_chat"` / `"theme"`, not nullable). Schema: `lib/api/contract/schemas/projects.ts`.

Returns the same enriched project as `GET` (roster entries are objects, not ids).

#### `DELETE /api/v1/projects/[id]`

Delete a project. Chats and files are disassociated (not deleted).

#### `POST /api/v1/projects/[id]?action=add-character`

Add a character to the project roster. Archived characters are refused (400). This is the only way onto the roster; creating a chat does not add its participants.

**Request Body:**
```json
{
  "characterId": "uuid"
}
```

#### `DELETE /api/v1/projects/[id]?action=remove-character`

Remove a character from the project roster.

**Request Body:**
```json
{
  "characterId": "uuid"
}
```

#### `GET /api/v1/projects/[id]?action=list-characters`

List the project's character roster.

**Response:**
```json
{
  "characters": [{ "id": "uuid", "name": "Alice", "tags": [] }],
  "count": 1
}
```

Roster entries whose character no longer exists are omitted.

#### `GET /api/v1/projects/[id]?action=list-chats`

List chats in the project with pagination.

**Query Parameters:**
- `limit` - Number of chats to return (default: 20)
- `offset` - Offset for pagination (default: 0)

#### `POST /api/v1/projects/[id]?action=add-chat`

Associate a chat with the project.

**Request Body:**
```json
{
  "chatId": "uuid"
}
```

#### `DELETE /api/v1/projects/[id]?action=remove-chat`

Remove a chat from the project.

**Request Body:**
```json
{
  "chatId": "uuid"
}
```

#### `GET /api/v1/projects/[id]?action=list-files`

List the project's files. When the project has a linked primary document store, the store's files are listed (each with `mountPointId` and `relativePath`); otherwise the legacy files table is filtered by `projectId`.

**Response:**
```json
{
  "files": [{ "id": "uuid", "originalFilename": "notes.md", "mimeType": "text/markdown", "size": 1024, "category": "DOCUMENT" }],
  "count": 1
}
```

#### `POST /api/v1/projects/[id]?action=add-file`

Associate an existing file with the project.

**Request Body:**
```json
{
  "fileId": "uuid"
}
```

Returns `{ "success": true }`. 404 if the project or file does not exist.

#### `DELETE /api/v1/projects/[id]?action=remove-file`

Remove a file's association with the project. The file itself is not deleted.

**Request Body:**
```json
{
  "fileId": "uuid"
}
```

#### `POST /api/v1/projects/[id]?action=update-tool-settings`

Update default tool settings for new chats in the project.

**Request Body:**
```json
{
  "defaultDisabledTools": ["tool_id_1", "tool_id_2"],
  "defaultDisabledToolGroups": ["plugin:mcp"]
}
```

**Response:**
```json
{
  "success": true,
  "defaultDisabledTools": ["tool_id_1", "tool_id_2"],
  "defaultDisabledToolGroups": ["plugin:mcp"]
}
```

When a new chat is created within a project, it inherits these default tool settings. Existing chats are not affected.

#### `GET /api/v1/projects/[id]/mount-points`

List the mount points (document stores) linked to a project. Returns `{ mountPoints, officialMountPointId }`; `officialMountPointId` names the project's own store (or `null`), which the folder browser opens for the project.

#### `POST /api/v1/projects/[id]/mount-points`

Link a mount point to the project. Body: `{ mountPointId }`.

#### `DELETE /api/v1/projects/[id]/mount-points`

Unlink a mount point from the project: `?mountPointId=`. The JSON body `{ mountPointId }` this used to take is still read for one release (with a logged warning). No such link is a `400`.

The project and group routes are one factory, `createOwnerMountLinkRoutes` (`lib/mount-index/owner-mount-links-routes.ts`); both answer the same shapes and both send a malformed body to the middleware's `400`.

#### `GET /api/v1/projects/[id]/wardrobe`

List the project's wardrobe items (the project tier of the four-tier wardrobe model: character vault > group stores > project stores > Quilltap General), read from the project's `Wardrobe/` folder.

#### `POST /api/v1/projects/[id]/wardrobe`

Create a project wardrobe item. Body: `{ title, description?, types, appropriateness?, isDefault?, componentItemIds?, replace? }`.

#### `GET /api/v1/projects/[id]/wardrobe/[itemId]`

Fetch one project wardrobe item.

#### `PUT /api/v1/projects/[id]/wardrobe/[itemId]`

Update one project wardrobe item.

#### `DELETE /api/v1/projects/[id]/wardrobe/[itemId]`

Delete one project wardrobe item.

---

### Groups

Character groups bundle several characters and their shared document stores. Group **state** is documented separately under [Group State](#group-state); these endpoints cover the group itself, its membership, and its linked stores.

#### `GET /api/v1/groups`

List all groups. With `?characterIds=<id,id,...>`, only the groups any of those characters belongs to (ids the user cannot read are ignored) — the Scenario Builder's save targets.

#### `POST /api/v1/groups`

Create a new group.

#### `GET /api/v1/groups/[id]`

Get group details.

#### `PUT /api/v1/groups/[id]`

Update a group.

#### `DELETE /api/v1/groups/[id]`

Delete a group.

#### `GET /api/v1/groups/[id]?action=members`

List the group's member characters.

#### `POST /api/v1/groups/[id]?action=addMember`

Add a character to the group.

#### `DELETE /api/v1/groups/[id]?action=removeMember`

Remove a character from the group.

A group's linked document stores are managed through `/api/v1/groups/[id]/mount-points` (below), not through `?action=` verbs.

#### `GET /api/v1/groups/[id]/mount-points`

List the mount points linked to a group. Returns `{ mountPoints, officialMountPointId }`, as the project route does.

#### `POST /api/v1/groups/[id]/mount-points`

Link a mount point to the group. Body: `{ mountPointId }`.

#### `DELETE /api/v1/groups/[id]/mount-points`

Unlink a mount point from the group: `?mountPointId=` (the old JSON body is read for one release).

#### `GET /api/v1/groups/[id]/wardrobe`

List the group's wardrobe items (the group tier of the four-tier wardrobe model: character vault > group stores > project stores > Quilltap General), read from the group's official store `Wardrobe/` folder. Ensures the store and folder first.

#### `POST /api/v1/groups/[id]/wardrobe`

Create a group wardrobe item. Body: `{ title, description?, imagePrompt?, types, appropriateness?, isDefault?, componentItemIds?, replace? }` (same schema as project wardrobe).

#### `GET /api/v1/groups/[id]/wardrobe/[itemId]`

Fetch one group wardrobe item.

#### `PUT /api/v1/groups/[id]/wardrobe/[itemId]`

Update one group wardrobe item.

#### `DELETE /api/v1/groups/[id]/wardrobe/[itemId]`

Delete one group wardrobe item. Cleans up equipped references across chats first.

---

### Scenarios

Every scenario is addressed through one chokepoint, `resolveScenarioLocation` / `lookupScenarioRef` (`lib/scenarios/location.ts`): a location is one owner's `Scenarios/` folder — a character vault, a project's or group's official store, or Quilltap General — and a `{ mountPointId, path }` ref names any scenario in any of them.

Scenarios are Markdown files (with frontmatter: `name`, `description`, `isDefault`, `archived`, body) kept in a `Scenarios/` folder. They exist at three file-backed tiers — **general** (instance-wide "Quilltap General" store), **project**, and **group** — that share an identical endpoint shape. Each collection endpoint ensures the backing store and its `Scenarios/` folder exist first, so callers don't wait for the next startup heal pass. Frontmatter is parsed and default-conflict resolution is applied on read.

**Archived scenarios.** A file carrying `archived: true` is excluded from every list response unless the request passes **`?includeArchived=true`**; absence of the key means active, and the serializer never writes `archived: false`. The parameter is honoured by all three tiers' collection GETs, by the participant-aggregate route below, and by the item-level `PUT`/`POST ?action=rename`/`DELETE` on the freshly-listed scenarios they return (so a manager with "Show archived" ticked gets back a list that still contains the row it just changed). Two rules hold regardless of the parameter:

- An archived scenario **never wins default-conflict resolution** — its `isDefault` comes back `false` even when it is being listed, and `rawIsDefault` still reflects what the file claims.
- A location's `read` ignores the flag entirely, so a chat that already resolved an archived scenario keeps working.

`archived` is also accepted on the create and update bodies. On `PUT` it is **optional and preserving**: the endpoint rewrites the whole file from the request body, so omitting `archived` keeps the file's current state rather than silently un-archiving it.

For the single-scenario endpoints, `[scenarioPath]` is the URL-encoded filename relative to `Scenarios/`; the bare filename (with or without `.md`) is accepted and the `Scenarios/` prefix is applied server-side. `..` segments are rejected.

**General tier**

- `GET /api/v1/scenarios` — list general scenarios. Tolerates the pre-migration race (returns an empty list with `mountPointId: null`).
- `GET /api/v1/scenarios?action=everywhere[&includeArchived=true]` — every scenario in the instance, for the scenario browser. Response `{ sources: [{ scope, id, name, mountPointId, scenarios: [{ path, scenarioId?, filename, name, description?, isDefault, archived, excerpt, updatedAt }], warnings }] }`, sources ordered General, projects, groups, characters (each A–Z). Bodies are **not** included — `excerpt` is the first 240 characters, whitespace-collapsed. Owners with an empty folder are listed; owners without a store are skipped and never provisioned; archived characters are omitted. One document query serves every owner. `scenarioId` (character rows only) is the id `scenarioId` picks carry.
- `GET /api/v1/scenarios?action=read&mountPointId=<uuid>&path=<Scenarios/x.md>` — one scenario with its body, by ref: `{ scenario, owner: { scope, id, name, mountPointId } }`. 400 for a ref that names no scenario owner (or a path outside `Scenarios/`), 404 for a missing file.
- `POST /api/v1/scenarios` — create a general scenario. Body: `{ filename, name?, description?, isDefault?, archived?, body }`. Rejects writes during the pre-migration window.
- `GET /api/v1/scenarios/[scenarioPath]` — read one.
- `PUT /api/v1/scenarios/[scenarioPath]` — update content + frontmatter.
- `POST /api/v1/scenarios/[scenarioPath]?action=rename` — rename the file.
- `DELETE /api/v1/scenarios/[scenarioPath]` — delete the file.

**Project tier**

- `GET /api/v1/projects/[id]/scenarios` · `POST /api/v1/projects/[id]/scenarios`
- `GET`/`PUT`/`DELETE /api/v1/projects/[id]/scenarios/[scenarioPath]` · `POST …?action=rename`

**Group tier**

- `GET /api/v1/groups/[id]/scenarios` · `POST /api/v1/groups/[id]/scenarios`
- `GET`/`PUT`/`DELETE /api/v1/groups/[id]/scenarios/[scenarioPath]` · `POST …?action=rename`

#### `GET /api/v1/groups?action=scenarios&characterIds=<id,id,...>[&includeArchived=true]`

Formerly `/api/v1/groups/scenarios`. The old path was removed in 4.14.

The New Chat dialog's participant-union aggregation: for every group that **any** of the supplied prospective participants belongs to, returns that group's `Scenarios/` entries grouped under the group's name. This is the one sanctioned exception to a group's otherwise strict per-responding-character isolation — scenarios are a chat-creation-time menu, not a per-turn access grant, so this route must never feed the per-turn tier resolver.

---

### Help Docs

Help documentation endpoints for in-app help system.

#### `GET /api/v1/help-docs`

List all help documents (metadata only). Loads and caches the help bundle on first request.

**Response**: `200 OK`

```json
{
  "documents": [...]
}
```

#### `GET /api/v1/help-docs?action=chat-count`

Get the count of salon chats (non-help chats) for the current user.

**Response**: `200 OK`

```json
{
  "count": 42
}
```

#### `GET /api/v1/help-docs/[id]`

Get a single help document, including its rendered content.

---

### Help Chats

Help chat system for in-app character-assisted help with tool use and streaming responses.

#### `GET /api/v1/help-chats`

List help chats for the current user, sorted by most recently updated.

**Response**: `200 OK`

```json
{
  "chats": [
    {
      "id": "chat-uuid",
      "title": "Help: Alice",
      "updatedAt": "2026-01-15T12:00:00.000Z",
      "participants": [...],
      "messageCount": 5,
      "helpPageUrl": "/settings?tab=chat"
    }
  ]
}
```

#### `GET /api/v1/help-chats?action=eligibility`

Check which characters are eligible for help chats (have help tools enabled and tool-capable connection profiles).

**Response**: `200 OK`

```json
{
  "eligible": true,
  "characters": [
    {
      "id": "char-uuid",
      "name": "Alice",
      "avatarUrl": "/api/v1/files/file-uuid",
      "defaultHelpToolsEnabled": true,
      "connectionProfileId": "profile-uuid",
      "hasToolCapableProfile": true
    }
  ],
  "reasons": []
}
```

#### `POST /api/v1/help-chats`

Create a new help chat.

**Request Body**:

```json
{
  "characterIds": ["char-uuid-1"],
  "pageUrl": "/settings?tab=chat"
}
```

**Validation**:
- `characterIds`: Required, array of UUIDs, min 1 character
- `pageUrl`: Required string
- At least one character must have `defaultHelpToolsEnabled: true`

**Response**: `201 Created`

```json
{
  "chat": { ... }
}
```

#### `GET /api/v1/help-chats/[id]`

Get help chat details with enriched participants and message count.

**Response**: `200 OK`

```json
{
  "chat": { ... }
}
```

#### `PATCH /api/v1/help-chats/[id]`

Rename a help chat.

**Request Body**:

```json
{
  "title": "New Title"
}
```

**Response**: `200 OK`

```json
{
  "chat": { ... }
}
```

#### `PATCH /api/v1/help-chats/[id]?action=update-context`

Update the page context for a help chat. Injects a system message noting the navigation.

**Request Body**:

```json
{
  "pageUrl": "/settings?tab=system"
}
```

**Response**: `200 OK`

```json
{
  "chat": { ... }
}
```

#### `DELETE /api/v1/help-chats/[id]`

Delete a help chat.

**Response**: `200 OK`

```json
{
  "message": "Help chat deleted successfully"
}
```

#### `GET /api/v1/help-chats/[id]/messages`

Load messages for a help chat.

**Response**: `200 OK`

```json
{
  "messages": [...]
}
```

#### `POST /api/v1/help-chats/[id]/messages`

Send a message to a help chat and receive a streaming response.

**Request Body**:

```json
{
  "content": "How do I configure a connection profile?"
}
```

**Response**: Server-Sent Events (`text/event-stream`)

Streams the help character's response in real-time as stream frames (`lib/chat/stream-frames.ts`), including tool calls (help search, file management, etc.): `content`, `status`, `toolsDetected` / `toolResult`, `done` per character, and — with more than one character — `turnStart`, `turnComplete` and a closing `chainComplete`.

---

### System Deployment

#### `GET /api/v1/system/deployment`

Returns deployment information. This endpoint is unauthenticated as it is needed during app initialization.

**Authentication**: Not required

**Response**: `200 OK`

```json
{
  "isUserManaged": true,
  "isHosted": false
}
```

| Field | Description |
|-------|-------------|
| `isUserManaged` | `true` for self-hosted deployments |
| `isHosted` | `true` for hosted/cloud deployments (inverse of `isUserManaged`) |

---

### System Home

#### `GET /api/v1/system/home`

Returns the home dashboard payload for the workspace home tab, built by the shared `home-data` service (`lib/services/home-data.service.ts`).

```jsonc
{
  "displayName": "Charlie",
  // Newest first, up to 12 (more than the page shows, so quick-hide has spares). Salon chats only.
  "recentChats": [{
    "id": "…", "title": "…", "lastMessageAt": "…",
    "storyBackgroundUrl": "…",                        // the picture's path, or null
    "project": { "id": "…", "name": "The Estate", "color": null },   // or null
    "summaryExcerpt": "One plain line cut from the context summary.", // or null
    "conciergeState": "moderated",
    "participants": [ /* id, isActive, displayOrder, character { id, name, defaultImage, tags } */ ],
    "_count": { "messages": 93 }
  }],
  // Most recently active first, up to 12.
  "projects": [{ "id": "…", "name": "…", "description": null, "color": null, "chatCount": 5, "lastActivity": "…" }],
  // Favourites, then most used; up to 48. NPCs and user-controlled characters are left out.
  "characters": [{
    "id": "…", "name": "…", "title": null, "isFavorite": true, "chatCount": 12, "tags": [],
    "defaultImage": { "id": "…", "filepath": "…" }, "defaultConnectionProfileId": null,
    // The newest salon chat the character sits in, with what quick-hide asks about that chat. Or null.
    "latestChat": { "id": "…", "title": "…", "characterTags": [], "conciergeState": "moderated" }
  }],
  // Every character the page could show, the ones in `characters` included.
  "characterTotal": 43
}
```

There is no "continue last" chat id: the resume card is the newest chat quick-hide allows, which only the client can decide. `summaryExcerpt` is `summaryExcerpt()` (`lib/chat/summary-excerpt.ts`) over `contextSummary`; the summary itself is not sent.

**Response**: `200 OK` — the home dashboard data object.

---

### System Dynamic Backgrounds

The collage painted behind the home, project and character pages when `chatSettings.dynamicBackgrounds.enabled` is on. Everything about pools, eligibility, layout and composition is `lib/dynamic-backgrounds/`; the route parses and serves. The query is a strict schema: `scope` is `home` | `project` | `character`; `id` (UUID) is required for `project` / `character` and refused for `home`; `orientation` is `landscape` (default, 1920×1080) or `portrait` (1080×1920). Any other parameter — including any attempt to pass the uncensored rule — is a `400`, as is an unknown `?action=`.

#### `GET /api/v1/system/dynamic-backgrounds?scope=…&id=…&orientation=…`

```jsonc
{ "enabled": true, "available": true, "count": 41, "refreshMinutes": 3,
  "url": "/api/v1/system/dynamic-backgrounds?action=image&scope=home&orientation=landscape&seed=9f3a1c…" }
```

`url` is `null` when the setting is off or fewer than 3 distinct fit pictures remain after filtering (`available: false`). Every call mints a fresh random `seed`, which is what makes each refresh a new collage. An unknown project is a `404`; a missing or archived character simply has no pool.

#### `GET /api/v1/system/dynamic-backgrounds?action=image&scope=…&id=…&orientation=…&seed=…`

`image/webp`, served inline through `serveStoredBytes` (`nosniff`, sandbox CSP; the path is left out of the page CSP in `next.config.js`). Settings, pool and the uncensored filter are re-resolved on the request. Deterministic for (scope, id, orientation, seed, pool); the last 8 composed collages are cached in process. `404` when the setting is off, the pool is below the floor, the project is unknown, or fewer than 3 pictures could be read. Nothing is stored.

---

### System Autonomous Rooms

#### `GET /api/v1/system/autonomous-rooms`

List every autonomous room owned by the authenticated user, with enough context for the Settings → System management surface to render `runState` badges, last/next run, budgets consumed, and to route into a transcript on demand. (Per-room control lives under [Autonomous Room Control](#autonomous-room-control).)

---

### System Browse Directory

#### `GET /api/v1/system/directories?path=/some/path`

Formerly `/api/v1/system/browse-directory` (a verb in the path). The old path was removed in 4.14.

List the immediate subdirectories of the given path for the directory-picker UI. Returns the resolved path and its subdirectories. With no `path`, lists the user's home directory.

---

### System Conversation Summaries

Backfill utility for the Commonplace Book's relevant-conversations retrieval.

#### `POST /api/v1/system/conversation-summaries?action=regenerate`

Enqueue a background job that re-mirrors every summarized chat's context summary into its participant character vaults (the files the retrieval reads). Returns immediately; the work runs in the background.

#### `GET /api/v1/system/conversation-summaries?action=regenerate`

Report whether a regeneration is currently in flight.

---

### System Image Aesthetics

Read/write the instance-wide "Default Aesthetic" files behind the two editors on the Images settings tab. The doc-store file is the source of truth; the editors are views over it. Single tier — no fallback.

#### `GET /api/v1/system/image-aesthetics?kind=lantern|aurora`

Read the Quilltap General store's aesthetic file. `kind=lantern` → `lantern-aesthetics.md` (general/scene look); `kind=aurora` → `aurora-aesthetics.md` (how people and outfits are depicted).

#### `PUT /api/v1/system/image-aesthetics?kind=lantern|aurora`

Write that file — or, when the body is empty, delete it.

---

### System Startup Status

#### `GET /api/v1/system/startup-status`

Return the live state of server startup — coarse phase plus the event stream, current label, and sub-progress — to drive the loading-screen UI.

**Authentication**: Not required. The loading screen runs before any session exists; the only data exposed is generic "what the server is doing right now," so no user data leaks.

---

### System Status

#### `GET /api/v1/system/status`

Say which server answers on this port: that it is Quilltap, its version, whether start-up has finished, whether the database is waiting for its passphrase, and which instance-lock record this process holds. Scripts and the CLI call it to confirm that the server on a port is the one holding an instance's lock before they act on that instance.

**Authentication**: Not required. It answers as soon as the HTTP server listens, whatever the start-up phase, and while the instance is locked (it never answers `423` or `503`). An undeclared `?action=` is a `400`, as on every route.

**Response**: `200 OK`, sent with `Cache-Control: no-store`. These six keys and nothing else — no path, hostname, port, or job or migration counts:

```json
{
  "service": "quilltap",
  "version": "4.17.0",
  "uptimeSeconds": 512,
  "ready": true,
  "locked": false,
  "lock": { "pid": 4312, "startedAt": "2026-12-07T14:02:11.418Z" }
}
```

- `service` — always `"quilltap"`.
- `version` — the server's `package.json` version.
- `uptimeSeconds` — whole seconds since the server process started.
- `ready` — start-up has finished (`startupState.isReady()`).
- `locked` — the database is waiting for its passphrase. A server that started locked has not taken the instance lock yet, so it answers `lock: null` until it is unlocked; a server locked later (auto-lock or `?action=lock`) keeps its lock and still sends it.
- `lock` — the `pid` and `startedAt` of the lock record this process wrote to `<instance>/data/quilltap.lock`, or `null` while it holds no lock (before start-up takes it, after a locked start until the unlock, or after an instance-lock conflict).

**Matching a server to a lock file.** A client that has read the instance's lock file compares two values, as they are, never sending them:

| Outcome | Meaning |
|---|---|
| The file's `pid` equals `lock.pid` **and** its `startedAt` equals `lock.startedAt` (compared as strings) | This server holds that lock. |
| Either differs | Another process answers on that port. |
| `lock` is `null` | Not confirmed yet; retry until the client's own time limit. With `locked: true` it stays `null` until someone unlocks the instance. |
| `404` | A server older than this endpoint. |

These are the same two fields the server's heartbeat uses to recognise its own record; the record's hostname is a label, not identity, and is left out. `GET /api/health` is unchanged and still answers `503`/`423`/`409` by start-up state.

---

### System Realtime Stream

#### `GET /api/v1/system/realtime/stream` (WebSocket)

A single multiplexed WebSocket carrying **invalidation hints** — never data — from the server to every
connected tab. The client maps each hint onto a TanStack Query invalidation, so this REST API remains
the single source of truth for what the data *is*; the socket only says *when to look again*.

Not a Next.js route handler: the upgrade is dispatched from `server.ts`'s `upgrade` listener to
`lib/realtime/ws.ts`, the same way the terminal stream is.

**Authentication**: `lib/realtime/upgrade-auth.ts` — a live session, the instance not in locked mode,
and an `Origin` (when present) whose host matches `Host`. Browsers do not apply CORS to WebSocket
upgrades, so that origin check is what stops another site opening a socket against a localhost
instance; a request with no `Origin` at all is treated as a non-browser client and allowed. A refusal
closes with `1008`.

**Server → client**:

```json
{ "v": 1, "topic": "chats", "id": "chat-uuid", "at": 1787763506398 }
```

- `topic` — a `lib/query/keys.ts` namespace name. Canonical values live in `REALTIME_TOPICS`
  (`lib/schemas/realtime.types.ts`): `jobs`, `autonomousRooms`, `chats`, `projects`, `characters`,
  `mountPoints`, `memories` (scoped by chat id), `inventory`, `wardrobe`, `storytellerRounds` and
  `customToolInterventions` (both scoped by chat id). Clients **must ignore topics they don't recognise** — an older tab meeting a newer
  server is the normal case after an upgrade.
- `id` — present only when the change is row-scoped; absent means the whole namespace.
- `at` — server ms, for log correlation only. Clients must not order, dedupe, or expire on it.

**Client → server**: `{"type":"ping"}` only, answered `{"type":"pong"}`. There is no subscribe verb —
every event goes to every connected client (a single-user instance has a handful of tabs and an event
is ~40 bytes), and invalidating a query key nothing is watching is already a no-op.

**Coalescing**: the bus debounces per `topic:id` on a 250 ms trailing edge, so a job storm becomes one
event. Clients must therefore tolerate both duplicates (invalidation is idempotent) and gaps — on
(re)connect a client invalidates every prefix it knows about, which is what makes a missed event a
latency problem rather than a correctness one.

---

### System Plugin Initialization

#### `GET /api/v1/system/plugins?action=state`

Formerly `GET /api/v1/system/plugins/initialize`. The old path was removed in 4.14.

Returns the current plugin initialization status without triggering initialization.

**Authentication**: Not required (runs during startup before auth is available)

**Response**: `200 OK`

```json
{
  "success": true,
  "state": { ... }
}
```

#### `POST /api/v1/system/plugins?action=initialize`

Formerly `POST /api/v1/system/plugins/initialize`. The old path was removed in 4.14.

Triggers plugin system initialization. Scans and loads all plugins. This endpoint is idempotent.

**Authentication**: Not required (runs during startup before auth is available)

**Response**: `200 OK`

```json
{
  "success": true,
  "result": {
    "success": true,
    "warnings": [],
    "errors": []
  }
}
```

---

### System Plugin Update Check

The startup plugin update check and its one-time notice. Unauthenticated as it runs during startup. Startup only checks for updates; it installs nothing (the user installs from Settings > Plugins > Upgrades, `POST /api/v1/plugins?action=install`).

#### `GET /api/v1/system/plugins?action=upgrades`

Formerly `GET /api/v1/system/plugins/upgrades`. The old path was removed in 4.14.

Returns what the startup update check found. The check runs after plugins load, in the background, and only when an npm-installed plugin exists.

**Authentication**: Not required

**Response**: `200 OK`

```json
{
  "success": true,
  "ready": true,
  "pending": false,
  "notify": true,
  "check": {
    "checkedAt": "2026-12-07T12:00:00.000Z",
    "available": [
      { "packageName": "qtap-plugin-example", "currentVersion": "1.0.4", "latestVersion": "1.0.5", "isNonBreaking": true }
    ],
    "needsNewerQuilltap": [
      { "packageName": "qtap-plugin-other", "currentVersion": "2.0.0", "latestVersion": "3.0.0", "isNonBreaking": false, "needsQuilltapVersion": ">=5.0.0" }
    ]
  }
}
```

| Field | Description |
|-------|-------------|
| `ready` | `false` if server startup is not yet complete |
| `pending` | `true` while the update check is still running |
| `notify` | `true` when `check.available` is not empty and the notice has not been shown |
| `check` | `null` until the check finishes, or when there was no npm-installed plugin to check |
| `check.needsNewerQuilltap` | Updates whose newest version fails this Quilltap's compatibility check; shown, not offered |

#### `POST /api/v1/system/plugins?action=mark-upgrades-notified`

Formerly `POST /api/v1/system/plugins/upgrades`. The old path was removed in 4.14.

Mark the update notice as shown, so a refresh does not repeat it.

**Authentication**: Not required

**Response**: `200 OK`

```json
{
  "success": true,
  "message": "Upgrades marked as notified"
}
```

---

### System Pepper Vault (Deprecated)

> **Deprecated**: This endpoint has been replaced by `/api/v1/system/unlock`. All methods return `410 Gone`.

#### `GET /api/v1/system/pepper-vault`

**Response**: `410 Gone`

```json
{
  "error": "Gone",
  "message": "The pepper-vault endpoint has been replaced by /api/v1/system/unlock",
  "replacement": "/api/v1/system/unlock"
}
```

#### `POST /api/v1/system/pepper-vault`

**Response**: `410 Gone` (same body as GET)

---

### File Proxy

Serves files stored in the local filesystem through the API with authentication and ownership verification.

#### `GET /api/v1/files/proxy/[...key]`

Download a file by storage key. The key is the path segments of the file's storage key.

**Query Parameters**:
- `download=1` - Serve as an `attachment` rather than `inline`. See [`GET /api/v1/files/[id]`](#get-apiv1filesid) for why.

**Response**: File binary with appropriate headers:
- `Content-Type` - File MIME type
- `Content-Length` - File size
- `Content-Disposition` - `inline` with filename by default, `attachment` under `?download=1` (supports RFC 5987 for Unicode filenames)
- `Cache-Control` - `private, no-cache`
- `ETag` - the row's `sha256` and `size` (absent when the row has no `sha256`)

A matching `If-None-Match` is answered `304 Not Modified` with no body, as for
[`GET /api/v1/files/[id]`](#get-apiv1filesid).

**Error Responses**:
- `404 Not Found` - File not found in database or storage key not provided
- `403 Forbidden` - File does not belong to the authenticated user

---

## SDK Examples

### JavaScript/TypeScript

```typescript
// Send message with streaming
async function sendMessage(chatId: string, content: string) {
  const response = await fetch(`/api/v1/messages?chatId=${chatId}`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ content }),
  });

  const reader = response.body?.getReader();
  const decoder = new TextDecoder();

  while (true) {
    const { done, value } = await reader!.read();
    if (done) break;

    const chunk = decoder.decode(value);
    const lines = chunk.split('\n\n');

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        const data = JSON.parse(line.slice(6));

        if (data.type === 'token') {
          process.stdout.write(data.content);
        } else if (data.type === 'tool_call') {
          console.log('Tool called:', data.name);
        } else if (data.type === 'done') {
          console.log('\nMessage ID:', data.messageId);
        }
      }
    }
  }
}

// Toggle character favorite
async function toggleFavorite(characterId: string) {
  const response = await fetch(`/api/v1/characters/${characterId}?action=favorite`, {
    method: 'POST',
    credentials: 'include',
  });
  return response.json();
}
```

### Python

```python
import requests

# List characters
response = requests.get(
    'https://yourdomain.com/api/v1/characters',
    cookies={'quilltap-session': 'your-session-cookie'}
)
data = response.json()
characters = data['characters']
```

## Versioning

Current API version: **v4.3-dev**

All core endpoints use the `/api/v1/` prefix. Legacy routes (without prefix) were removed in v2.8.

The API follows semantic versioning. Breaking changes are avoided where possible.

## Support

- Report issues: https://github.com/foundry-9/quilltap-server/issues
- Documentation: https://github.com/foundry-9/quilltap-server/tree/main/docs
