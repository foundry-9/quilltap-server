# Quilltap API

The HTTP API of a Quilltap server. The bundled web app and the `quilltap` CLI are its clients; scripts and agents may call it too.

This file has two parts. The [endpoint reference](#endpoint-reference) at the end is **generated** from the API registry in `lib/api/contract/` by `scripts/generate-api-reference.ts`: every route, verb and `?action=`, with its effect, a one-line summary and its body and query fields. Do not edit it by hand; change the registry and run `npm run generate:api-reference`. Everything before it is written by hand and says what the tables cannot: how to call the API, the error body, streaming, paging, the routes outside the registry, and [notes by resource](#notes-by-resource). `npm run lint` fails when the generated part is stale, or when the hand-written part (or a help page) names a `VERB /api/v1/…` route, verb or `?action=` the registry does not have.

## Contents

- [Calling the API](#calling-the-api)
- [Compatibility](#compatibility)
- [Errors and status codes](#errors-and-status-codes)
- [Validation, paging and downloads](#validation-paging-and-downloads)
- [Streaming](#streaming)
- [Routes outside the registry](#routes-outside-the-registry)
- [The status and schema endpoints](#the-status-and-schema-endpoints)
- [Notes by resource](#notes-by-resource)
- [Endpoint reference](#endpoint-reference) (generated)

## Calling the API

- **Base URL.** The server's own origin, `http://localhost:3000` by default for a development server. Every route is under `/api/v1/`, except the few in [Routes outside the registry](#routes-outside-the-registry).
- **No login.** Quilltap has one user per instance, and every request acts as that user. `GET /api/v1/session` answers with that user. What keeps other web pages out is the request-origin check (`checkRequestOrigin`, `lib/api/request-origin.ts`): an unknown `Host` is refused (a host name, or on a server bound to loopback an IP address that is not loopback, that neither `BASE_URL` nor `QUILLTAP_ALLOWED_HOSTS` names), a cross-site or cross-origin browser request is refused, and the API never sends CORS headers. The server binds `127.0.0.1` unless `QUILLTAP_HOST` / `--host` says otherwise.
- **Route shape.** A collection is `/api/v1/<resource>` (`GET` lists, `POST` creates); an item is `/api/v1/<resource>/[id]` (`GET`, `PUT` or `PATCH`, `DELETE`); a server feature is `/api/v1/system/<feature>`. Some URL names differ from the feature's house name (`mount-points` is the Scriptorium, `brahma-console` is Brahma); the [resource table](#resources) gives each mapping.
- **Actions.** An operation that is not plain CRUD is a `?action=<name>` on its route: `POST /api/v1/characters/[id]?action=favorite`, `GET /api/v1/characters/[id]?action=export`. Each verb declares its own actions. With no `?action=`, a verb does its default (the `—` row in the reference); a verb with no default answers a request without an action with `400` `Action parameter required`. An action the verb does not declare is a `400` with `error: "Unknown action: <name>"` and `availableActions` (the verb's declared names, `[]` when it takes none). That check runs before the handler and before the start-up wait, so an invented action never reaches a default that creates, deletes or restores, and it is a `400` even on a locked or starting server.
- **The server.** Every `/api/**` request is answered by Quilltap's own router over the route files in `server/routes/` (`server/http/router.ts`). A path no route answers is a `404` with the error body; a verb a route does not export is a `405` with an `Allow` header; a trailing slash is answered as the path without it, not redirected; an `OPTIONS` is a `204`. A JSON or text answer of 1 KB or more is compressed (gzip, or Brotli when the client prefers it) when the client accepts it; an event stream never is. Every answer carries the security headers (`server/http/security-headers.ts`) unless it set the header itself, as the stored-bytes routes do with their sandbox policy.
- **Bodies.** JSON bodies are sent with `Content-Type: application/json`. Uploads are `multipart/form-data`; the [notes](#notes-by-resource) name the fields where a route takes one. A body that fails its schema is a `400` (see below).

## Compatibility

The bundled web app and CLI ship with the server and are the clients the API is built for. Shapes may change between releases; every change a client could notice gets a line in `docs/CHANGELOG.md`. There is no `/api/v2` and no plan for one. `GET /api/v1/system/api-schema` serves the current shape with a `hash`, so a client can tell when it changed.

Since 4.17 no response carries a `userId` on a stored row: characters, chats, files (including the project files list and the file serializer), tags, the three profile kinds, API keys, plugin configs, background jobs, LLM logs, prompt and roleplay templates, and the SillyTavern import result's chat and tags. Quilltap has one user per instance and the field said nothing. A built-in template is told from a user's by `isBuiltIn`.

## Errors and status codes

Every error is one shape, `ErrorResponse` (`lib/api/contract/errors.ts`), built only by `errorResponse` and `categoryErrorResponse` in `lib/api/responses.ts`. Most are a single key: `error` holds the sentence a person reads.

```json
{
  "error": "Character not found"
}
```

Beside it a route may add `code`, a stable machine code (`EMBEDDING_FAILED`, a file-operation code, an image generation code such as `NO_API_KEY`), `details`, machine data rather than a sentence, and keys of its own (`unlockUrl`, `pepperState`, `projectId`). The unknown-action and action-required `400`s carry `availableActions`.

A few answers are a category: `error` is a label and `message` is the sentence. A body that fails its schema answers `400` with `error` `"Validation error"`, `message` the readable summary of the issues (`name: Name is required; maxContext: …`) and `details` the Zod issues; the plugin route dispatcher (`/api/plugin-routes/…`) answers `"Not Found"`, `"Method Not Allowed"`, `"Service Unavailable"` or `"Internal Server Error"` the same way, and so does the retired pepper-vault route (`"Gone"`).

```json
{
  "error": "Validation error",
  "message": "name: Name is required",
  "details": [{ "path": ["name"], "message": "Name is required" }]
}
```

To show a failure, read `message` when it is present, else `error`. That is `errorSentence` (`lib/api/contract/errors.ts`), which the web client (`apiErrorMessage`, `fetchJson`) and the CLI both use; `__tests__/unit/lib/api/error-body-cases.fixture.json` lists bodies and the sentence each shows. `GET /api/v1/system/api-schema` gives this shape as JSON Schema under `conventions.error`.

Status codes in use:

- `200` OK; `201` Created; `304` Not Modified (stored bytes whose `ETag` matched)
- `400` Bad Request: a body that fails its schema, an unknown or missing action, or a request the route refuses
- `404` Not Found
- `409` Conflict: a name already taken, or a write that lost a race (with a `code` where the route has one). `FIXED_PATH_OCCUPIED`, answered by the middleware, means an uploaded file that is not a document sits where Quilltap keeps a file of its own (a character's vault file, `state.json`, an aesthetic or dressing-instructions file); the message names the file, and nothing was written or cleared (#1033). A change that has to be kept in a document store that is frozen (switched off) or being converted is a `409` too, with the store's name and the reason in `error` and nothing written: a character's, project's or group's fields and state, scenarios, wardrobe and Inventory items, uploads, album saves, captions, tags, and a generation whose picture could not be kept, before the provider is called (#1507). The Document Mode routes answer `423`
- `410` Gone: a retired route (`/api/v1/system/pepper-vault`)
- `423` Locked: the database is waiting for its passphrase; the body carries `unlockUrl`. A request let in before a lock gets the same answer if the lock cuts it off
- `429` Too Many Requests: only the failed-passphrase throttle on `POST /api/v1/system/unlock`; there is no general rate limiter
- `500` Internal Server Error. With the code `INVALID_ROW`: a stored row is there but damaged, and `details` holds its `table` and `id`. Asking again does not help. Many reads do not report a damaged row yet: it is a `404`, or missing from a list
- `503` Service Unavailable: start-up has not finished, the instance still needs first-run setup, start-up has stopped for good, or a store it needs is unavailable. With the code `READ_FAILED`: the database could not answer (it was locked, for example), so nothing is known about what was asked for, and the client may try again. Many reads do not report this yet: a `404`, an empty list or a general `500` can still stand for a failed read. A start-up that has stopped (an instance-lock conflict, a version-guard block, a missing or empty file of the instance, the `failed` phase) is answered at once with `{ error: 'Start-up stopped', reason, errorMessage, statusUrl }`, where `reason` is `lock-conflict`, `version-blocked`, `file-unavailable` or `failed`, plus `instanceLockConflict`, `versionGuardBlock` or `fileProblem` as `GET /api/v1/system/startup-status` gives them. A start-up that is still running is waited for up to 30 seconds. If its database migrations have still not run by then, the answer is `503` `{ error: 'Start-up in progress', phase, statusUrl }` with a `Retry-After` header (seconds), so the client tries again; once they have run, the request is let through (#611). The context-free routes (`/api/health`, `/api/v1/system/status`, `/api/v1/system/startup-status`, `/api/v1/system/unlock`, the theme list, one theme's metadata and its `?action=tokens`, and the other `createContextFreeHandler` routes) do not pass this gate (the theme routes' writes and their registry and export actions do), so the start-up screen can still say why

## Validation, paging and downloads

- **A body that fails its schema is a `400`**, answered by the middleware (`createContextHandler` maps a thrown `ZodError` to `validationError`, with `details` the Zod issues). A route parses with `.parse()` and lets the error through: it never catches a `ZodError` into a `500`, and a present-but-invalid body is never read as "field absent".
- **Paging** is read by `readPagination(req, { defaultLimit, maxLimit })` (`lib/api/query-params.ts`): `limit` clamped to `[1, maxLimit]`, a missing, non-numeric or non-positive value meaning the default, `offset` a non-negative integer. The paged lists and where their total is:
  - `GET /api/v1/llm-logs`: `{ logs, count, total, limit, offset }`.
  - `GET /api/v1/projects/[id]?action=list-chats`: `{ chats, pagination: { total, offset, limit, hasMore } }`.
  - `GET /api/v1/characters/[id]?action=chats`: `{ chats, total }`.
  - `GET /api/v1/chats` reads `limit` only (no `offset`, no total): `{ chats }`.
- **A download's filename** is set by `buildContentDisposition(name, 'attachment' | 'inline')` (`lib/api/content-disposition.ts`): ASCII `filename="…"` with `"` and `\` escaped, plus `filename*=UTF-8''…` for a non-ASCII name. Byte routes that take `download=1` switch `Content-Disposition` from `inline` to `attachment` and change nothing else.

## Streaming

An operation marked `sse` in the reference answers `text/event-stream`. Each `data:` line is one JSON frame; keep-alives are SSE comments (`: keep-alive`). The Salon's frames (a turn, a swipe, a chat's opening, the Scenario Builder's agent run) are one union on `kind`, defined and validated in `lib/chat/stream-frames.ts`; clients parse them with `parseFrame`. A short turn and the frame kinds are in [Notes: messages](#notes-messages). A failure before the stream opens is an ordinary JSON error, so check the status before reading the body as a stream.

A few operations marked `bytes` stream NDJSON instead (an export, `extract-memories-dry-run`); their notes say so.

## Routes outside the registry

- `GET /api/health` is in the registry for the reference, but is not wrapped by the request middleware: it answers `200` only when start-up has finished (`startupState.isReady()`) and the database, file storage and table structure are healthy; `423` while the instance is locked; `409` for an instance-lock conflict, a version-guard block, or a database file that is missing or empty (`fileProblem`), each with `startupPhase: 'failed'` and the reason in `errorMessage`; and `503` otherwise, including while start-up runs again after an unlock and once it has failed (with `startupPhase`, and `errorMessage` when start-up failed) (#921).
- `/api/plugin-routes/[...path]` dispatches to routes that plugins declare; its shape is each plugin's. An unknown path answers `404` and a verb the route does not declare `405`; a handler file that fails to load, or a declared verb it does not export, `503`; a handler that throws, `500`; each with `error` as the category and `message` as the sentence. Before a route is looked up, every request (every verb, OPTIONS and `requiresAuth: false` routes included) passes the middleware's readiness gate, `checkServerReadiness()`: it waits for start-up, and answers `423` `{ error: 'Locked', unlockUrl: '/unlock', pepperState }` while the instance is locked, `503` `{ error: 'Setup required', setupUrl: '/setup', pepperState }` while it needs setup and `503` `{ error: 'Start-up stopped', … }` once start-up has stopped for good, as a `/api/v1/` route does; the `?action=` registry check does not apply. The handler file is required by the plugin loader (`loadPluginRouteHandler`), lent the SDK and `zod`, and kept until the plugin's version changes. No session is asked for and nothing answers `401`: the handler is passed the single user's id ([PLUGIN_MANIFEST.md](PLUGIN_MANIFEST.md#apiroutes)).
- `/api/themes/assets/[...path]` and `/api/themes/fonts/[...path]` serve installed theme bundles' images, licence files and fonts, as `bundle:<themeId>/<path>`. Only files the theme's manifest references are served. Failing a registered bundle, they serve a theme draft with that id when the request's `?v=` equals the draft's manifest version (`lib/themes/drafts/serve.ts`). Only an installed bundle's file asked for with `?v=` equal to its installed version is sent as `immutable`; everything else has the browser check each use (`private, no-cache` with an `ETag`). Anything else is a `404`.
- `/api/v1/system/realtime/stream` (WebSocket, upgraded by `server/main.ts` into `lib/realtime/ws.ts`) carries invalidation hints, never data. A frame is `{ "v": 1, "topic": "chats", "id": "chat-uuid", "at": 1787763506398 }`: `topic` is a `lib/query/keys.ts` namespace from `REALTIME_TOPICS` (`lib/schemas/realtime.types.ts`), or `all`, sent without an `id` when a restore, an import, Delete All Data or a relink from a backup has ended, whole or halfway: read everything again; `id` is present only for a row-scoped change, and `at` is server milliseconds for log correlation only. Clients must ignore topics they don't recognise. The client sends only `{"type":"ping"}`, answered `{"type":"pong"}`; there is no subscribe, and every event goes to every client. The first frame on an accepted socket is normally `{"type":"ready"}`. A refusal can only come after the WebSocket handshake, so the browser's `open` event does not mean the server accepted the socket: a client treats the connection as up (resets its backoff, runs its catch-up) only once the ready frame or a hint arrives. The bus debounces per `topic:id` on a 250 ms trailing edge, so clients must tolerate duplicates and gaps, and on (re)connect a client invalidates every prefix it knows. The upgrade is checked by `lib/realtime/upgrade-auth.ts` (a live session, the instance not locked, and the request-origin check); a refusal closes with `1008` and sends no ready frame.
- `/api/v1/terminals/[id]/stream` (WebSocket, upgraded by `server/main.ts` into `lib/terminal/ws.ts`) is a terminal session's input and output.

## The status and schema endpoints

Both answer without the request context, so they work in every start-up phase and while the instance is locked.

### `GET /api/v1/system/status`

Says which server answers on this port: that it is Quilltap, its version, whether start-up has finished, whether the database is waiting for its passphrase, and which instance-lock record this process holds. Scripts and the CLI call it to confirm that the server on a port is the one holding an instance's lock before they act on that instance. It never answers `423` or `503`.

The answer is `200`, sent with `Cache-Control: no-store`. These six keys and nothing else — no path, hostname, port, or job or migration counts:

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

### `GET /api/v1/system/api-schema`

The whole registry as JSON, built once per process by `buildApiSchema()` (`lib/api/contract/index.ts`), the same value this file's reference is generated from. It takes no query parameters and no actions.

```json
{
  "schemaVersion": 1,
  "quilltapVersion": "4.17.0",
  "hash": "<sha256 of the canonical JSON of resources>",
  "conventions": {
    "actionParameter": "action",
    "effects": { "read": "…", "write": "…", "destructive": "…" },
    "error": { "$schema": "http://json-schema.org/draft-07/schema#", "type": "object", "…": "…" }
  },
  "resources": [
    {
      "name": "tags",
      "houseName": null,
      "summary": "Tags on characters, chats, …",
      "routes": [
        {
          "path": "/api/v1/tags",
          "verbs": {
            "GET": {
              "default": { "summary": "List tags with usage counts, …", "effect": "read", "agentOnly": false, "returns": "json", "input": null, "query": { "…": "…" }, "response": null },
              "actions": {}
            }
          }
        }
      ]
    }
  ]
}
```

- Resources are in name order, routes in path order, verbs in `GET`, `POST`, `PUT`, `PATCH`, `DELETE` order, and actions in name order. `default` is `null` when a verb takes only actions.
- `input` (the JSON body) and `query` (the query parameters other than `action`) are JSON Schema draft 7 for the input side of the route's Zod schema, or `null` when the route declares none. A transform or refinement that JSON Schema cannot express becomes an unconstrained schema rather than an error.
- `response` names a shared response type, and is `null` until the routes declare them.
- `hash` changes exactly when the API's shape does (not when only the version does), so a client can cache by it.

## Notes by resource

What a route does that its row in the reference cannot say: side effects, ordering and precedence, refusals with an unusual status, and examples of a stream or an upload. Each block is headed by the registry resource it belongs to; resources that are plain CRUD have none.

### Notes: api-keys

#### Validation and errors

- Every body on `/api/v1/api-keys` and `/api/v1/api-keys/[id]` is a strict schema in `lib/api-keys/api-key-input.ts`. A malformed one is the middleware's `400` with a readable `message` (for example `Label is required`, `Passphrase must be at least 8 characters`, `Invalid file format`, `Unsupported file version: N`).
- On create, `provider` and `label` are trimmed and must be non-blank; `apiKey` is stored exactly as sent. An unregistered provider is accepted with a logged warning, since its plugin may arrive later.
- Create takes an optional `reuseMatching: boolean` (the setup wizard and Quick Setup send `true`, #646). With it, an active stored key whose provider is the same provider (the catalogue's `isSameProvider`) and whose decrypted value is the same is answered instead of storing a second row: `200` with that key's `id`, `label` and the rest, and `apiKey.reused: true`. Otherwise the answer is `201` with `reused: false`. Stores are serialized in the process, and the comparison reads every key strictly (`getApiKeysOrThrow`), so a failed read is a `500`, never a duplicate. The key itself is never in the answer. Either way the key is offered to profiles that lack one (`associations`).
- Create, a `PUT` that changes `apiKey` or sends `isActive: true`, `import` and `auto-associate` then release the embedding jobs held for want of a key (#648): every `HELD` `EMBEDDING_GENERATE` job whose embedding profile now resolves a key (`resolveProfileApiKey`) moves to `PENDING`. Saving an embedding profile with a different `apiKeyId` does the same.
- A key with `isActive: false` is switched off: nothing sends it. A request that names it (a model list, a probe, a generated image) answers `400` with a message that names the key, or `200` with `valid: false` where the action reports a key check.
- `import-preview` answers `200` with `{ valid: true, signatureValid, keyCount, keys, duplicateCount }` (a failed signature check is logged, not refused). A well-formed file that will not open (wrong passphrase, damaged payload) answers `400` with `{ valid: false, error: "Invalid passphrase or corrupted file" }`. Any other failure is the middleware's to answer.
- `import` and `import-preview` decide what a duplicate is with one function, `planKeyImport` (`lib/api-keys/import-keys.ts`): a key stored for the same provider (`isSameProvider`) under the same label, or the same key a second time in the file. In the preview the second kind has `isDuplicate: true` and no `existingId`. A key of the file never replaces another key of the file: a second one with the same provider and label and another value takes another stored key of that name, or a label of its own. With `replace`, the stored key under the same spelling of the provider is taken before one under another spelling (`GOOGLE` before `GOOGLE_IMAGEN`), and one with the same value before one with another, over the whole file. Both read the stored keys strictly, so a failed read is a `503` with the code `READ_FAILED` and nothing is stored. `import` holds the lock that serializes stores from its read to its last write. A key that could not be written, or whose stored key to replace is gone, is named in `errors`, and the rest are imported.

#### Testing a key

`POST /api/v1/api-keys/[id]?action=test` detects whether the key's provider is an LLM or a search provider and calls that plugin's `validateApiKey`. An optional `baseUrl` in the body overrides an LLM provider's endpoint. A search provider is always tested at the base URL its searches use, its declared default (`resolveSearchBaseUrl`, `lib/plugins/search-base-url.ts`), and a `baseUrl` in the body is ignored for it (#607). A valid key answers `200` with `{ valid: true, provider, message }` and records the key's last use; an invalid key answers `400` with `{ valid: false, provider, error }`. A key that is switched off is not sent: `400` with the same body. A missing key is `404`, and a failure of the test itself `500`.

### Notes: atlas

Routes: [`atlas`](#atlas). One `.md` file per entry under a tier's `Atlas/` folder (body is `knowledge`); four tiers, one factory (`lib/atlas/routes/atlas-route-factory.ts`) on the shared item-route preamble.

#### Names and refusals

- Every entry carries `origin` and `mountPointId`. 404s name the tier: `Atlas entry`, `Group atlas entry`, `Project atlas entry`, `General atlas entry`. An unknown `?action=` is 400 on every verb.
- `NAME_TAKEN` (409, with `name`, `existingId`): a live entry in the tier already has that name, case-insensitively. Create, rename, restore and transfers all check it. `INVALID_SHAPE` is a 400. A write to an archived character's vault is 409.
- Aliases are trimmed, de-duplicated case-insensitively and never repeat the name. `graphicPrompt` has no length limit (the editor warns past 200). `duplicate` and `copy-items` name copies "(copy)" with no picture on a duplicate.
- `GET ?action=overlaps` lists terms this tier's live entries share with another reachable entry (a character's own pool; a shared tier plus General) or with any character's name or alias, for the editor's notices.

#### Transfers and pictures

- `POST /api/v1/atlas?action=move-to-tier` / `?action=copy-to-tier` take `{ entryId, from, to }`. A move keeps the id, a copy mints one; folder and pictures travel; a live same-name entry at the destination is `NAME_TAKEN`.
- `/api/v1/atlas/[entryId]/images` is the shared item images route over `Atlas/images/<entryId>/`; `generate` draws `graphicPrompt ?? name` (log type `ATLAS_ENTRY_IMAGE`). Atlas pictures are never sent to an image model as references. `DELETE` on an entry removes its pictures.

#### Drafting from lore

- `POST /api/v1/atlas?action=draft-from-lore` (`lib/atlas/routes/lore-draft.ts`, `lib/services/atlas-lore/atlas-lore.service.ts`) has Brahma draft one entry and files nothing; the client creates through the ordinary `POST`. `priorDraft` and `revision` go together; a `general` target has no `id`, any other needs one. With no `connectionProfileId` it uses Brahma's profile for the target (`resolveBrahmaConnectionProfileForProject`: the project's `brahmaConnectionProfileId`, then the global inline profile, then the default). 404 for a profile not the user's; 400 for a tool-less profile with `searchStores`, or a key that will not resolve.
- Stream frames (`lib/chat/stream-frames.ts`): `toolsDetected` / `toolResult`, `status`, `reasoning`, then `agentResult` (`result.draft` with `name`, `aliases`, `graphicPrompt`, `knowledge`; `endedWithoutReason: true` on the frame when the draft may be missing its ending, #1112) or `error` with `errorType: 'atlas_lore_draft_failed'`. With stores open the run is the read-only operator surface under an effect ceiling of `read`; closed, only `submit_final_response`. Logged as `ATLAS_LORE_DRAFT`.
- `GET /api/v1/atlas?action=lore-defaults` (with `scope` and `id`) answers `{ brahmaProfileId }`, null when the user has no profiles.

### Notes: brahma-console

Routes: [`brahma-console`](#brahma-console). Engine: `lib/services/brahma-console/` on `lib/services/console-engine/`.

#### What a Console chat is

- `chatType: 'brahma'`: forms no memories and is never moderated by the Concierge. A Salon reaches it as the `@Brahma` Carina answerer.
- `mode: 'writing'` (fixed at creation) makes a Writing Assistant conversation: read-only tools (`effectCeiling: 'read'`), a manifest of the operator's named sources in the prompt (`lib/brahma-console/writing-context.ts`), and each successful answer saved with `systemKind: 'writing-output'`. `context` is accepted only with `mode: 'writing'`; otherwise 400.
- A context ref is `{ kind: 'chat' | 'project' | 'store', id }` or `{ kind: 'general' }`. A `store` id is a `doc_mount_points.id`; a `chat` must be a Salon or autonomous conversation. Every ref must resolve, or the request is a 400. Creating a chat requires at least one connection profile; `connectionProfileId` defaults to the default profile.
- `PATCH /api/v1/brahma-console/[id]?action=set-context` replaces the whole list and takes effect from the next turn; it is a 400 on a chat not in Writing Assistant mode. `GET /api/v1/brahma-console/[id]` answers `contextRefs` (as stored) and `context` (resolved); both are null outside Writing Assistant mode.

- `POST /api/v1/brahma-console/[id]?action=stop-turn` stops the reply being written through the Salon's own door (`lib/chat/turn-control.ts`): the run keeps what had streamed as its reply, keeps the tool rows it has, and starts no further tool or model call. It answers `{ stopped, settled }` once the run has ended or after 15 s; `stopped: 0` means nothing was running. Dropping the request does not stop a run, which goes on to its end.

#### Attachments

- `POST /api/v1/brahma-console?action=upload` takes multipart field `file` (the Salon's size limit, any type). It is not bound to a chat: the file is stored flat at `Brahma/<free name>` in Quilltap General, and the attachment id is the mount-file link id (`lib/brahma-console/attachments.ts`). Images are transcoded as everywhere, so the stored name follows the stored bytes. An `.svg` kept as a document answers `mimeType: 'text/plain'` and `isImage: false`, because the model is sent its code (#1014).
- `?action=discard-upload` deletes the file only while it is still directly under `Brahma/`; it answers `{ outcome: 'deleted' | 'kept-moved' | 'missing' }`. The daily maintenance deletes an upload that was neither sent nor discarded a week after it was made, unless it was moved, renamed or edited, is filed for something, or is a character's portrait (`sweepUnsentConsoleUploads`, #1055).
- Each `fileIds` entry on `POST /api/v1/brahma-console/[id]/messages` must be a link under `Brahma/` in General, else 400. `content` may be empty when `fileIds` is not.
- Deleting a chat deletes its attachments that are still directly under `Brahma/`; a file the user moved elsewhere is kept. The answer counts `attachmentsDeleted` and `attachmentsKept`. `attachmentListsUnreadable` is the number of messages whose list of attachments is damaged; a file that only such a message names stays, and the files of the other messages go. It is `null` when the messages could not be read, and every file then stays.

#### Saving output

`POST /api/v1/brahma-console/[id]?action=save-output` reads the content from the stored `writing-output` message (the client does not send it) and writes `<filename>.md` through `lib/documents/core/`. A `folderPath` that leaves the store, or that runs through an uploaded file, is a 400. An existing file with `onConflict` absent or `'fail'` is a 409, and so is one that was changed while `'overwrite'` was writing over it: the change is kept, and the answer has the code `CHANGED_ELSEWHERE` (409 means only these two). A save that fails leaves no file; a store that is being converted answers 423 with the reason in `error`. The answer's `address` is `qtap://<Store Name>/<path>`.

#### Streaming

The messages POST streams Salon stream frames (see [Streaming](#streaming)); its `done` frame carries `systemKind`, and may carry `endedWithoutReason` (#1107), as Calliope's may; a stopped or salvaged reply never does.

### Notes: calliope

Routes: [`calliope`](#calliope). Same console engine as Brahma (`lib/services/console-engine/`, persona `CALLIOPE_PERSONA`).

#### Conversations

A conversation (`chatType: 'calliope'`) is about one theme draft (`chats.themeDraftId`) and is deleted with its draft. It has no memory and no Concierge, and is kept out of global search. `POST /api/v1/calliope` is a 404 when the draft does not exist; the profile defaults to Calliope's own setting, then the default profile. Reference pictures upload, discard and delete, and are swept when never sent, exactly as the Console's attachments are, under `Calliope/` in Quilltap General (`lib/console-engine/attachments.ts`), and deleting a conversation answers the same three counts. `POST /api/v1/calliope/[id]?action=stop-turn` stops her reply as the Console's does.

#### Proposals

- Calliope's tools are the five `theme_*` tools under `effectCeiling: 'read'`. She proposes with `theme_propose` and never writes the draft. A proposal is the stored `theme_propose` TOOL row; the decision (`kept` / `discarded`) is recorded on that row, and `stale` is derived on every read by re-judging the proposal against the draft as it now is (`lib/calliope/proposals.ts`, `lib/themes/assist/`).
- A proposal's `state` is `offered`, `kept`, `discarded` or `stale`; `review` (null when stale) gives the operations in words, the warnings it introduces, the issues it clears and the contrast pairs it breaks and mends.
- `?action=keep` records the decision but does not write the draft: the editor applies the returned `operations` through its own edit path (one undo step; CSS through the stylesheet's save). 409 when already decided or no longer applicable.
- `?action=try` answers `{ proposalId, tokens, custom }`, where `custom` is the result's custom CSS validated and scoped exactly as an install would (`previewProposal`). 409 when it no longer applies.
- `?action=discard` is a 409 if the proposal was already decided.
- `GET /api/v1/calliope/[id]/messages` answers the messages plus `proposals` judged against the current draft, and `draftMissing: true` when the draft is gone.

### Notes: characters

Routes: [`characters`](#characters).

#### Listing and the archive filter

- `GET /api/v1/characters` defaults to `archived=exclude`, so archived characters never appear as chat, group, mail or image candidates; `include` and `only` opt in. Each row carries `archivedAt` (null when live). NPCs are characters with `npc: true`; filter them with `npc=true` and create them with `npc: true` in the body.
- `controlledBy: "user"` makes a user-controlled character (the operator's own seat).

#### Import and the AI wizard

- `POST /api/v1/characters?action=import` takes a multipart `file` (a PNG card, a `.charx` archive or a `.json` card: Character Card V3, V2, V1 or Pygmalion; the format is read from the bytes, not the name) or a JSON body (`{ characterData }` or the card object itself). A PNG card's image, or a CharX archive's main icon, becomes the new character's avatar in its vault. The card's tags become tags by name (`tags.findOrCreateByName`). An unreadable file or a card with no name is a 400.
- `GET /api/v1/characters/[id]?action=export&format=json|png`: `json` is a V2 card with the V1 fields mirrored at the top level (what SillyTavern exports); `png` is the avatar (converted to PNG, or a placeholder) carrying base64 `chara` (V2) and `ccv3` (V3) tEXt chunks.
- `?action=ai-wizard` generates `name` first when it is requested; the other fields then run in parallel, at most `characterGeneration.maxParallelCalls` at a time (`GET /api/v1/settings/character-generation`). `generated` lists fields in request order.
- `?action=ai-wizard-stream` sends one `data: {...}` line per wizard progress event and closes when generation finishes. Several `field_start` events can arrive before the first `field_complete` / `field_error`, and fields settle in any order. A document that was cut (50,000 characters) or holds only white space gives one `source_note` event before the first field: `{ type: 'source_note', note: { filename, kind: 'cut' | 'skipped', detail } }`. A document that cannot be read ends the run with an error instead.
- On both wizard actions `imageId` and `documentId` are stored files' link ids (an upload or a gallery entry answers one); any other id is a 400 naming the field.

#### Built-in reset

`POST /api/v1/characters?action=reset-builtins` re-seeds the bundled built-in characters under their existing ids, so chats and links keep resolving. Their chats and images are kept; memories are re-imported and avatars re-seeded.

#### Updating a character

- `PUT /api/v1/characters/[id]` is strict (`updateCharacterSchema`, `lib/characters/api-schemas.ts`): an unknown key is a 400 naming it. Server-owned fields (`id`, timestamps, the archive tombstone, `characterDocumentMountPointId`, `defaultImageId`, `tags`, `partnerLinks`, `avatarOverrides`) and the sub-collections (`systemPrompts`, `scenarios`) are refused; use the per-item routes and actions. `physicalDescription: null` clears it. `defaultSystemPromptId` goes through `setDefaultSystemPrompt`: an id that is not one of the character's prompts is a 400 and nothing is saved; if the prompt is deleted while the save runs, the answer is a 409 that says the other fields were saved. An empty profile select (`''`) clears it. Publishes the `characters` realtime topic.
- `PUT ?action=patch-metadata` merges `set` / `unset` into the fact sheet under the character's write chain, leaving every other key alone, e.g. `{ "set": { "faction": "Example Guild" }, "unset": ["oldKey"] }`. 409 when `metadata.json` exists but is not a JSON object.
- Most character-returning actions (`favorite`, `avatar`, `toggle-controlled-by`, `toggle-carina`, `PUT`) answer `{ character }`. `toggle-controlled-by` turns `user` into `llm` and anything else into `user`. `toggle-carina` treats an unset `canBeCarina` as off. Each is a 409 for an archived character, as is a `rename` that changes the character's own fields.
- `set-default-partner`: 404 when the partner does not exist; 400 when it is not user-controlled or is the character itself.

#### Vault health and repair

- `GET ?action=vault-health` reads the row and file list directly, so it works on a character whose plain `GET` answers 503. It reports each layout file (present, parses, error), which files `repair-vault` would put right (`repairable`: absent ones it may seed, and `properties.json` when an upload holds its path) and which present files need the operator (`needsAttention`). An uploaded file that is not a document at a layout path is reported as present and not parsing.
- `POST ?action=repair-vault` seeds only absent `properties.json` / `metadata.json` (or scaffolds a missing vault). A present file is never rewritten; an upload that is not a document at `properties.json` is renamed aside first (#1033). 409 for an archived character.

#### Prompts, scenarios and subprompts

- Prompt, scenario and subprompt writes each touch one item. Ids are stable (frontmatter `id:`): the id a `POST` returns is what every later read returns, and a rename keeps it. A character's first prompt is its default. Each write publishes the `characters` realtime topic; a write to an archived character is a 409.
- Scenarios: `archived` is stored as `archived: true` in the file's frontmatter and omitted when active. `GET` hides archived scenarios unless `includeArchived=true`, but this is a response filter only: `character.scenarios` always carries archived entries, because the vault write overlay deletes every `Scenarios/` file the array leaves out. Filter at the API boundary, never at the vault read.
- `DELETE /api/v1/characters/[id]/scenarios` also clears `defaultScenarioId` in the same request when it names the removed scenario.
- Subprompts are Markdown files in the vault's root `Subprompts/` folder (frontmatter `id` and `title`, body is the instruction). The id is the frontmatter `id` when it is a valid id, else the file name without `.md`; ids compare without regard to case. A chat picks them per seat through `participants[].selectedSubpromptIds`. Every write stamps the id into the frontmatter, so a file renamed within `Subprompts/` after it has been saved once keeps its id; a file never saved through these routes is known by its file name until it is. `[subpromptId]` finds the file by id wherever it is, and each subprompt's `path` is the file's real path. Two files claiming one id (a copy): the one named for the id keeps it, else the first in path order; each other takes its file name (`-2`, `-3` when that is taken), which its next `PUT` stamps. `GET` sorts by title; a missing folder lists as empty. `POST` creates the folder on first use and derives the id from the title, skipping any id or file name already in use (`-2`, `-3`); 409 for an archived character, 400 for a blank title or body. The id never changes on `PUT`. A `PUT` is in force from the next turn of every chat with the subprompt in play; a `DELETE` strikes the id from every seat that had it. Both also recompile the stored identity stacks of those seats, which no turn reads.

#### Delete and cascade preview

- `GET ?action=cascade-preview` counts what a delete would take. `exclusiveChats` are chats where this is the only LLM-controlled character (user-controlled seats do not count); `exclusiveCharacterImageCount` is the character's portraits, where Quilltap stores them in its own vault, that nothing else uses; `exclusiveChatImageCount` is the pictures that go only when those chats go too: the ones generated in them or uploaded into their composers, and a portrait that such a chat also uses. A picture that a line of another chat carries as an attachment, or that is the operator's profile picture, is not counted; one that a line only shows as an image in its text is counted. A file that was only attached to a chat, or chosen as a portrait from the Library, an album or a store, is never counted. `imagesUnchecked` is null, or the reason why it cannot be told which pictures may go; both counts are then 0. It also answers for a character with a broken vault, or whose row does not validate; a missing character is a 404, and memories that cannot be counted are a 500. Pass `cascadeChats=true` / `cascadeImages=true` to `DELETE` to remove them.
- `DELETE /api/v1/characters/[id]` takes no `?action=` (any is a 400). It answers `{ success, deletedChats, deletedImages, deletedMemories, keptImages, imagesUnchecked }`; 409 with nothing deleted when `cascadeImages=true` and it cannot be told which pictures may go; 404 when there is no such character, or another delete took it while this one ran; 500 when the cascade fails: a memory, or a chat that `cascadeChats=true` asked for, that cannot be read or deleted keeps the character, though chats deleted before it are gone; a second try finishes, but leaves the pictures of the chats that went before. A deleted character leaves its groups, the rosters of projects and other characters' `defaultPartnerId` and `partnerLinks`; a step of that which fails is logged and does not change the answer. A character with a broken vault, or whose row does not validate, can still be deleted (`findForDelete` reads the columns it needs and nothing else). The uses are read again before the pictures go, and `keptImages` counts the ones that were to go and are still there (one that something else deleted meanwhile is in neither number); `imagesUnchecked` gives the reason when that second read failed, and is null otherwise.
- `GET ?action=export` is a 400 for an archived character: a tombstone export would carry only the pruned vault. Rehydrate first, or use `quilltap characters export`.

#### Archive and rehydrate

- `POST ?action=archive` writes the encrypted `.qtap` bundle (`files/<archiveFileId>/character-archive.qtap`, described by its `bundle.json` sidecar), verifies it, commits the tombstone (`archivedAt` + `archiveFileId`), then parks the character's chat seats at absent (each records its prior status in `archivedFromStatus`; removed seats are left alone), then prunes the vault: mail, non-avatar photos, conversation summaries, its own memories and their embeddings go. Managed fields, avatar, wardrobe, every image in its per-chat avatar timeline and every disguise portrait still shown in a chat stay. `pruneComplete: false` means the tombstone committed but a prune step failed; calling again re-runs only the prune. 400 when this server process has not seen the passphrase (unlock first).
- `POST ?action=rehydrate` decrypts the bundle (checking the recorded sha256), imports it with preserved ids in skip-if-present mode (ids already in the character's own vault are skipped; ids anywhere else refuse the whole import), clears the tombstone, returns each parked seat to its `archivedFromStatus` (active when none was recorded), re-chunks restored documents and queues re-embedding. The bundle file stays in the library. A tombstone with no `archiveFileId` just un-flags (`restored` absent, `archiveBundleFileId` null). 400 with a named diagnosis when the bundle predates a passphrase change, the passphrase has not been seen, the bundle file is missing, or the import fails; 500 when the bundle fails digest, format or integrity checks. Every failure leaves the character archived, and re-running is safe.
- `DELETE /api/v1/files/[id]` refuses (400, code `ARCHIVE_BUNDLE_HELD`) to delete a bundle a still-archived character points at unless `force=true`.

#### Rename / Replace

`POST ?action=rename` (`runCharacterRename`, `lib/services/character-rename.service.ts`) applies `{ oldValue, newValue, caseSensitive? }` pairs in order (case-insensitive by default; at least one pair, else 400) across the character's fields, system prompts, physical descriptions, memories (text and keywords), and the titles and spoken USER / ASSISTANT messages of its chats. `dryRun` defaults to `true`. Memories go through `updateMemory` (re-embedded, archive and Commonplace Book mirror refreshed); messages through `replaceInChatMessages`, all validated before any is written. `errors` lists what an executed run could not write. An executed run holds the shared Search & Replace lock and is refused with 409 while the Library's Search & Replace is running.

#### Stats and history

- `GET ?action=stats` answers `{ stats, groups, vault }`. `photos` counts album members only, not avatar history. `inventory` counts the character's own `Inventory/` shelf (archived excluded): `objects` (non-archetypes), `archetypes`, `kits`, and `carriedByDefault` (as `applyInventoryDefaults` selects). `knowledge`, `core`, `subprompts`, `mail`, `scenarioFiles` count vault files under `Knowledge/`, `Core/`, `Subprompts/`, `Mail/`, `Scenarios/`; `scenarios` is the length of `character.scenarios`. `characterFiles` / `characterFilesTotal` count managed vault files present, and `missingCharacterFiles` names the absent ones. `vault` is null when there is no linked store.
- `GET ?action=chats` answers `{ chats, total }`, sorted by last activity (`lastMessageAt`), default page 10, max 200; `total` counts the filtered set. `search` is trimmed; it matches any part of the chat title (case folded), or the messages through `chats.findChatIdsMatching`: the message index, by whole words with the last as a prefix, over what was said (no staff post, announcement, tool result or system note). Single letters, punctuation alone, and any term with a letter of a script written without spaces (Japanese, Chinese, Thai and the like) are looked for as a substring of the same messages. A search that cannot be read is a 500. Each chat carries its three newest messages and `summaryExcerpt` (null before the first summary).

#### Optimizer, external prompt and archive refresh

- `POST ?action=optimize-stream` needs `connectionProfileId`. `outputMode` is `apply` (default) or `suggestions-file`. With `useMemories: false`, non-blank `instructions` are required (400 otherwise). Events carry `type`: `start`, `step_start`, `step_complete`, `substep_start`, `substep_complete`, `suggestions_file_written`, `done`, `error` (`OptimizerProgressEvent`, `lib/services/character-optimizer.service.ts`). A suggestion pass that fails (the call failed, the answer was cut off at the token limit, it was not JSON, or it was JSON but not a list of suggestions, including a non-empty list in which no entry has a numeric `significance`) sends its `substep_complete` with empty `partialSuggestions` and the reason in `failure`; `done` then lists every such pass in `failedPasses` (`{ label, error }[]`, absent when all finished). A failure of the run itself, a cut-off analysis or the failure of every pass arrives as an `error` event, not an HTTP status.
- `POST ?action=generate-external-prompt` answers `{ prompt, tokensUsed }`; 500 with the reason in `error` on failure.
- `POST ?action=refresh-archive` queues a full re-render and re-embed (`fullReembed`, backfill lane) for each chat the character is in. A render already waiting for a chat becomes a full one and counts as queued. Answers `{ queued, failed, total }`; 500 when no chat could be queued or the character's chats could not be read.

#### Depiction guidelines

`depiction-guidelines.md` at the root of the character's own vault: single tier, no fallback. `GET` answers `{ content }`, `''` when absent or vault-less. A read that fails is an error (500), never empty content. `PUT` takes `{ content }`: blank content deletes the file, and a body that is unreadable or has no string `content` is a 400 that leaves the file alone. A character with no vault is a 400.

#### Photos

- The gallery lives in the vault's `photos/` folder (`lib/photos/character-gallery-service.ts`), separate from per-chat albums. `POST /api/v1/characters/[id]/photos` takes multipart (`file`, optional `caption`, repeated `tags`) or JSON with `linkId` (plus `caption`, `tags`) to copy an existing stored file in. `linkId` must be a link id; any other id, or a `fileId` field, is a 400 naming the field.
- `DELETE /api/v1/characters/[id]/photos/[linkId]` takes the mount-file link id. It nulls `defaultImageId` and any `avatarOverrides[].imageId` that named the photo.

#### Avatar rolls

- A roll is a cached portrait for one combination of outfit, provider, image profile and model (`lib/photos/avatar-rolls-service.ts`). Membership is a live link whose meta (`doc_mount_link_meta`) carries a `generationKey` and the character's id in its `tags`, never a path (from 4.18; an album copy made by a copy or hard link carries no `generationKey`, so it is not a roll). Listed newest first; each entry's `linkId` (also its `id`) is the roll's link, the id a chat or character should hold and the one the `[fileId]` path segment takes; there is no `fileId` field any more. `albumLinkId` is non-null when the bytes are already in `photos/`.
- `save-to-album` is idempotent: a roll already in the album answers its existing `linkId` with `alreadyInAlbum: true`. `set-avatar` saves to the album if needed and points `defaultImageId` at the album link, not the `files` row (every avatar pointer is a link id).
- `DELETE /api/v1/characters/[id]/avatar-rolls/[fileId]` takes the roll's link id (a `files.id` finds no roll: 404). `save-to-album` and `set-avatar` take the same segment. It first scrubs `chats.characterAvatars`, `avatarOverrides` and a legacy `defaultImageId` naming the file, then drops only the roll's own link and the cache row. An album copy of the same bytes is never removed. Answers `{ deleted, blobRemoved, chatsScrubbed, keptInAlbum }`.

#### Wardrobe pictures

`GET /api/v1/characters/[id]/wardrobe-images` (`lib/wardrobe/gallery-images.ts`) lists generated pictures of every wardrobe item in the character's pool (own vault, group stores, Quilltap General; no project tier), archived items included. An archived character answers an empty list.

#### Character wardrobe

- `GET /api/v1/characters/[id]/wardrobe?shared=true` returns the character's whole wearable pool (`loadWearablePool`, `lib/wardrobe/pool.ts`): own vault, then every group store, then the project tier, then Quilltap General; the first copy of an id wins. `projectId` names the project tier and wins over `chatId`; `chatId` folds in that chat's project (the project roster is not applied). Without `includeArchived`, archived items leave each tier before shadowing, so an archived personal copy never hides a live shared item with the same id. A tier that fails to read is skipped and logged. `projectId` appears in the response only with `shared=true`. No store is provisioned.
- The wardrobe rules under [`wardrobe`](#notes-wardrobe) apply to the character tier too.

#### Character Inventory, Atlas and disguises

The character tier shares the rules under [`inventory`](#notes-inventory), [`atlas`](#notes-atlas) and [`disguises`](#notes-disguises). Character-only: `GET /api/v1/characters/[id]/inventory?shared=true` lists the reachable pool (own > group > project > General) tagged by `origin`; `GET /api/v1/characters/[id]/disguises?action=reach` lists every disguise the character could wear (own vault, groups, project, General; not shadowed) as `{ characterId, projectId, disguises, unread }`.

### Notes: chat-files

Routes: [`chat-files`](#chat-files).

A file belongs to a chat when one of its link's subjects (`doc_mount_link_subjects`, which also hold message ids) is a chat that still exists: it was uploaded to that chat or made in it. A file filed for no such chat belongs to the chats whose messages carry it, as one attached from a document store does. Both `?action=tag` and DELETE are a 404 when the file is missing or no chat has it (nothing is deleted then), and a 500 when that cannot be read. When DELETE refuses a file in use (see [Delete refusal](#delete-refusal)), `details.filedForChats` holds the ids of the chats the file was uploaded to or made in. If the chat the delete is asked from is not among them, the delete takes an original that is kept somewhere else, and the client says so before it sends `dissociate=true`. `tag` is also a 404 for a missing character. Both take the link id a chat attachment or gallery entry holds; a retired `files.id` is a 404 (from 4.19). `tag` adds the character to the link meta's tags (from 4.18, never a `files` row); a file with no meta is a 404.

### Notes: chats

Only the chat actions for wardrobe-adjacent families and the operator's seat are noted here.

#### Inventory in a chat

- `GET /api/v1/chats/[id]?action=inventory` answers `{ inventory, projectId }`, keyed by character id: each entry has `equipped` (resolved objects) and `kits` (`'all' | 'some' | 'none'` per kit) for every seated character.
- `inventory-equip` / `inventory-unequip` take `{ characterId, ids }` (objects or kits) and post one Pascal line per call. Equip answers `{ equipped, created, skipped, alreadyEquipped }`; unequip `{ unequipped, notEquipped }`. `inventory-reset-defaults` clears the character's entry and re-applies the equipped-by-default set.
- `inventory-give` is the same give the `inventory_give` tool makes (`giveInventoryItem`, `lib/inventory/give.ts`): the file moves to the receiver's vault keeping its id, the giver stops carrying it in every chat, and Pascal posts one line. Answers `{ item, recipient: { id, name } }`. 409 `NOT_GIVABLE` (not the giver's own, a kit, the giver themselves, an archived or unseated receiver, a name that more than one character in the chat goes by) or `KIT_STRANDED`; an unseated giver is 400 `NOT_A_PARTICIPANT`.

#### Atlas mentions

`GET /api/v1/chats/[id]?action=atlas-mentions` searches every entry in the cast's view (present seats' vaults, the cast's groups, the project, General; shadowed by name) and returns, per entry, the first spoken line or Host `scenario` / `scenario-change` row that names it, with a card. Terms a workspace character answers to are excluded.

#### Who the operator plays

- `POST /api/v1/chats` refuses (400) an ordinary chat whose resolved seats include no character the operator plays, and an autonomous room with one; a seat that omits `controlledBy` takes the character's own (#671).
- A chat where the operator plays nobody (`chatType: 'salon'`, no present played or impersonated seat) refuses an operator post with 409 `OPERATOR_SEAT_REQUIRED`: a send on `POST /api/v1/chats/[id]/messages` or `POST /api/v1/messages` (continue mode is not a post), `inform`, `announcement` and `send-mail`.
- In an autonomous room, `impersonate`, `add-participant` (a seat played by `controlledBy: 'user'` or by the character's own flag) and `update-participant` to `controlledBy: 'user'` need `convertToSalon: true`; without it they answer 409 `AUTONOMOUS_ROOM_CONVERSION_REQUIRED` and change nothing. A seat that is not active or silent, or would not be after the update, cannot be taken (400). With it the room's run stops, its queued turns are cancelled, the chat becomes `chatType: 'salon'` with its schedule and budgets cleared, and the Host posts a `room-converted` notice, which gives a disguised character the disguise's name.

#### Disguises in a chat

- `POST /api/v1/chats/[id]?action=disguise` waits for a running turn chain and answers `{ data: { row, hostMessageId, impostorOf, outfitSkipped, mailReleased } }`. Refusals are `{ error, code }`: `RUN_IN_PROGRESS` (409, an autonomous run is running), `TURN_IN_PROGRESS` (409, no run is running, but a turn of the room is still being written), `SEAT_NOT_PRESENT`, `CHARACTER_ARCHIVED`, `DISGUISE_NOT_FOUND` (404), `NOT_REACHABLE`, `DISGUISE_ARCHIVED`, `ALREADY_WORN` (409), `NAME_IN_ROOM` (409), `NOT_DISGUISED`, `NO_SOURCE`.
- `GET ?action=disguise-ledger` answers `{ data: { rows, portraitUrls } }` (operator view).
- Arrivals in disguise: `POST /api/v1/chats` takes `disguiseSelections`, `?action=add-participant` takes `disguiseSelection`, and `?action=merge-conversation` takes `disguiseSelections` (each `{ characterId, mode: 'none' | 'chosen' | 'previous_chat', disguise?, inOnIt? }`). `GET /api/v1/chats?action=casting-defaults` answers `disguiseModes` and `previousDisguises`. A disguise that cannot be worn or saved refuses the arrival: no seat is added and no chat is made (`code`: `DISGUISE_NOT_FOUND` 404, `NOT_REACHABLE` 400, `DISGUISE_ARCHIVED`, `ALREADY_WORN` or `NAME_IN_ROOM` 409, `RECORD_FAILED` 500; 503 `READ_FAILED` for a failed read). `?action=send-mail` takes `toDisguiseId` in place of `toCharacterId`.

#### Casting and the opening

- `POST /api/v1/chats` is quick and calls no model. It validates, resolves every default once (`resolveCastingDefaults`), resolves the scenario, creates the row and its seats, applies the Concierge state and, for a continuation, replays the source chat's history, then answers `201 { chat }` with `chat.openingState: 'pending'`. The opening (dressing and packing in the Green Room, staff posts, greeting) runs later: when the Salon sends `POST /api/v1/chats/[id]/messages` with `{ continueMode: true, opening: true }`, when an autonomous room's run starts, or on `POST /api/v1/chats/[id]?action=open`. Owner: `lib/chat/opening/`.
- An absent key means "use the default"; `GET /api/v1/chats?action=casting-defaults` shows exactly what each default would be, because casting resolves the same way. The server names the chat from its LLM cast unless `title` is sent. An unknown character, project or source chat on `casting-defaults` is a `404`.
- Each participant object is strict: an unknown key is a `400`. The chat's image profile is the body's `imageProfileId`, else the project's default, else the primary character's `defaultImageProfileId`.
- The scenario keys (`scenario`, `scenarioRef`, `scenarioId`, `projectScenarioPath`, `groupScenarioPath` + `groupScenarioGroupId`, `generalScenarioPath`) form one override. Send any of them and exactly what was sent is used (an empty `scenario` alone means "no scenario"); send none and the default is the single LLM character's default scenario, else the project's, else Quilltap General's.
- A seat `outfitSelections` does not name gets the default mode: `previous_chat` when a continuation's source chat has an outfit for the character, else `llm_choose` for an LLM-controlled character with `canChooseOutfit`, else `default` (`defaultOutfitMode`, `lib/chat/opening/arrival.ts`). Choices are kept on the row (`openingPlan`) until the opening dresses everyone.
- `roleplayTemplateId` is tri-state: omitted falls back to project default, then the global default, then none; a UUID forces that template; explicit `null` means no template. An unresolvable UUID is `400 Roleplay template not found`.
- `conciergeState` defaults to the user's `conciergeSettings.newChatsStartAs` when the Concierge is on duty. `'moderated'` writes nothing; any other value goes through `applyConciergeFlip` while the chat is cast, before the opening, so the greeting is composed under the chosen state.
- An autonomous room is cast with `chatType: "autonomous"` plus the schedule, budget, visibility and destructive-tool fields that `update-settings` on `/api/v1/chats/[id]/autonomous-room` accepts.

#### The opening stream

- The Salon's opening stream (`POST /api/v1/chats/[id]/messages` with `{ continueMode: true, opening: true }`) walks `OPENING_PHASES`, resuming after the last recorded `openingPhase`. Each phase is narrated as a `{ kind: 'greenRoom', greenRoom: { event } }` frame (`phase`, `status`, `log`, `wardrobeStart`, `wardrobeResult`, `inventory`, `done`). A Salon chat then gets the greeting as an ordinary continue-mode turn (`purpose: 'opening'`: `turnStart`, `content`, `done`), and the stream ends with one `chainComplete`. A chat already opened answers with a bare `chainComplete`.
- The opening runs under the chat's turn-control handle: Stop skips the greeting and marks the chat opened; a send made meanwhile waits.
- An ordinary send to a chat never opened (`'pending'`, or `'running'` from a broken-off attempt) runs the opening first on the send's own stream, without the greeting, then the turn (`lib/services/chat-message/open-before-send.ts`). An autonomous room is left to its run start.
- `?action=open` runs the same opening for a non-Salon caller (CLI, script), draining the stream server-side, and answers `{ openingState }` when done.

#### Reading and updating a chat

- `GET /api/v1/chats/[id]` writes nothing. Housekeeping (re-enqueue lost chunk embeddings, close terminal sessions a restart orphaned, announce mail to the operator's characters) is `POST ?action=visit`, which the Salon posts before each full read.
- The chat carries `openingState` (`pending` / `running` / `done`; list payloads too) and a server-derived Concierge posture: `conciergeState`, `conciergeSetBy` (`operator` / `concierge` / null), `conciergeReason` (`manual` / `refusals` / `classifier` / `migration` / null) and `conciergeRefusalCount`. `isDangerousChat` and `dangerCategories` are classifier telemetry only.
- The chat carries `inheritedSettings`: for each setting resolved at use on the chat-setting ladder (`agentMode`, `answerConfirmation`, `coreWhisperEnabled`, `coreWhisperInterval`, `webSearchProvider`, `lanternImageAlerts`, `showThinking`, `turnSkipping`, `freshnessWindowMs`, `storyBackgroundImageProfile`, `brahmaInlineProfile`), `{ value, source, sourceName? }` resolved with the chat's own value skipped, which is what the setting's Inherit choice gives. `source` is `project`, `character`, `instance` or `default`; `sourceName` is the project's or character's name (the character rung is the first character seat). It is the first rung that holds a value: web search and the two profiles still pass over a candidate that cannot run when used. `agentModeEnabled` is the chat's own choice (null when it inherits); `resolvedAgentModeEnabled` and `agentModeSource` are no longer returned by the GET (the `toggle-agent-mode` action still answers them).
- `PUT /api/v1/chats/[id]` is validated by the strict `chatUpdateRequestSchema`: chat fields (`title`, `timelineMode`, `webSearchProviderName`, layout fields, `storytellerInviteFilter`, ...) go under `chat`, and any other top-level key is a `400`. `webSearchProviderName` must name an installed search plugin's provider (`null` inherits). `roleplayTemplateId` and `imageProfileId` (top-level or under `chat`) and `chat.projectId` must exist (`404`), and `removeParticipantId` must name a seat of the chat (`404`) that is not the last one present (`400`). All of these are checked before any write, so an update refused by one of them saves nothing. Client code writes through `patchChat` / `putChatUpdate` (`lib/chat/patch-chat.ts`) or `usePatchChat`.
- `conciergeState` on `PUT` goes through `applyConciergeFlip`, which writes state and provenance and posts the Concierge's announcement. It is a no-op when nothing would change, and re-attributes an Unmoderated chat to the operator when the operator confirms the Concierge's switch. `'moderated'` on a chat that is Unmoderated or Locked also deletes that chat's unfinished `CHAT_DANGER_CLASSIFICATION` jobs, a running one included, and clears the verdict and the refusal count; when the jobs or the verdict cannot be written, the request fails and the state is not changed. The retired four-state values are a `400`.
- `turnMode` on `PUT` is written through `ChatsRepository.setTurnMode`; leaving storyteller mode closes any open round.
- The update schema does not expose `scenarioText`: use `?action=scenario`, which recompiles and announces.

#### Export and cost

- `?action=export-markdown` is a deterministic transcript served as an attachment named after the chat title: opening scenario, participant and user messages (active swipe only), Pascal roll announcements, Carina and Brahma answers, user announcements, and the Host's continuation and merge notices. Each message is a `## Speaker — timestamp` heading on the chat's own clock (fictional time when configured). SYSTEM and TOOL messages, Staff housekeeping and LLM-only prompts are excluded.
- `?action=cost` totals every provider call made for the chat (turns, tool round-trips, failover attempts, regenerations, memory, titles, summaries, the classifier), accounted per call by `accountLLMCall` (`lib/services/usage-accounting.service.ts`). `promptTokens` is uncached input; cache reads and writes are separate, and `totalTokens` is all four. Cache tokens are priced at the model's cache rates, or the input rate when none is published. `detailed=true` adds per-message breakdowns, which sum only themselves, not the chat totals.

#### The profile by-hand work runs on

- `regenerate-title`, `rebuild-summary`, `queue-memories`, `reextract-memories`, `extract-memories-dry-run`, `recall-replay` and `reclassify-danger` all ask `resolveChatBackgroundModel` (`lib/llm/chat-background-model.ts`), the memory actions through `resolveChatExtractionProfileId`. The profile (its `anchor`) is that of the first present character seat, in seat order, that a model plays and whose profile still exists; else the default profile; else the first. A job the action queues carries it. The model called is what the Cheap LLM settings choose for that profile, or the uncensored desk in an Unmoderated chat; the danger check never goes to the desk.
- The action asks before it changes anything. With no connection profile at all it answers a `400`. When the profiles cannot be read, or a setting that chooses the model (`cheapLLMSettings`, `conciergeSettings`) is damaged or cannot be read, it fails. In each case nothing is cleared, withdrawn or queued: `rebuild-summary` keeps the summary, `reextract-memories` the memories and `reclassify-danger` the last verdict.

#### Summary rebuild

- `?action=rebuild-summary` withdraws the summary through `withdrawContextSummary` (`lib/chat/context-summary.ts`): one update clears `contextSummary`, `summaryAnchorMessageIds` and `lastSummaryTurn` and bumps `compactionGeneration`, then the Librarian's summary whisper is deleted and the copies are removed from every participant's vault (a failure of either is logged and does not stop the rebuild) (#1093). Only then does it enqueue one `CONTEXT_SUMMARY` job with `forceRegenerate: false`; the ordinary fold cadence rebuilds from turn 1 in `FOLD_TURN_BATCH` steps. The job carries [the profile by-hand work runs on](#the-profile-by-hand-work-runs-on); `400` when there is none. The summary is empty until it catches up; no conversation message is touched.
- `lastFullRebuildTurn` is deliberately kept: zeroing it would route a long chat into the single-shot `forceRegenerate` path, which does not fit a cheap model's window.
- `409` on an autonomous room whose run is `running` (pause it first), and while a turn of the room is still being written, whatever its run state. Publishes `chats` realtime.

#### Participants

- `controlledBy` on `add-participant` is durable seat ownership. It is distinct from impersonation (below). A seat played by `llm` gets the `connectionProfileId` sent; when that is missing or names a deleted profile, it gets the default profile, else the first, and the action is refused when there is none (`400`, or `404` for a deleted one). A character added back is held to the same rule, with the profile it had, else its character's own default, standing in for one that is not sent.
- `add-participant` refuses an archived character with 409 `CHARACTER_ARCHIVED`, and an unknown one with `404`, whether it is new or comes back. Nothing is changed; an autonomous room is not converted.
- `hasHistoryAccess` defaults to `false` for a new seat. `joinScenario`, when history access is off, becomes a Host announcement targeted at the new participant. Adding back a removed character takes both fields again: `hasHistoryAccess` left out keeps the stored value; with it off, the chat begins for the seat at its return; and `joinScenario` is announced with or without history access.
- `outfitSelection` modes: `default`, `manual` (`slots`, optionally `wornBundleIds`), `llm_choose`, `none`. Omitted on a fresh add, the default rule applies; omitted on reactivating a removed participant, their previous outfit is kept.
- The seat arrives through `seatArrival` (`lib/chat/opening/arrival.ts`), as an opener does: outfit, inventory, identity stack, Host welcome, Aurora's outfit whisper, avatar refresh when the chat generates avatars.
- `narrate: true` creates the seat at once and answers `text/event-stream` of `greenRoom` frames ending `{ greenRoom: { event: 'done' } }`; validation errors still answer JSON. Without it the action answers `{ participant, chat }` after arrival.
- `llm_choose` consults run concurrently, each with a 60 s timeout. `"deliberate": true` with empty slots dresses the character in nothing on purpose; empty slots without it, a failure or a timeout fall back to `default`.
- `default` merges all three wardrobe tiers (character vault, the chat project's stores, Quilltap General) before filtering on `isDefault`; defaults layer in the same slot by `createdAt` ascending, and a character's own copy of a shared item shadows it by id. `llm_choose` draws from the same merged pool.
- `rebuild-system-prompt` refreshes a stored copy that no turn reads: an edit of a character applies from its next reply without it. It is `400` for a participant that is not an LLM-controlled `CHARACTER`, `500` if compilation fails.

#### Merging conversations

- `merge-conversation` is the inverse of "Continue Elsewhere"; `[id]` is the target. Source characters not already present join as LLM-controlled (a source user character is converted); the target keeps its own user character.
- `characterIds` is an optional allowlist; an explicit empty array is `400`. Omitted `outfitSelections` entries default to `previous_chat`.
- An archived character is left out. The answer's `merge` lists `mergedCharacterIds`, `skippedAlreadyPresentCharacterIds`, `skippedArchivedCharacterIds` and `notSeated` (`{ characterId, reason }` for each who was not brought in, except those already present; when nobody came across because of one, the answer is that error).
- Posts a Host recap (`systemKind: "merge-from"`) in the target with the source's summary and a link, and a back-link (`systemKind: "merge-to"`) in the source. Turns are not replayed and the target's turn state is untouched.
- `400` when `sourceChatId` equals `[id]`, or when nobody is left to bring in, because each is already present or archived (no side effects).
- `409` when the source is an autonomous room that is running (`RUN_IN_PROGRESS`) or whose last turn is still being written (`TURN_IN_PROGRESS`); nothing is written. A room that is paused, stopped, finished or idle merges as a chat does.

#### Scenario changes

- `?action=scenario` resolves through `lib/chat/scenario-selection.ts`: `scenarioRef` > character `scenarioId` > `projectScenarioPath` > `groupScenarioPath` > `generalScenarioPath`, with free-text `scenario` layered beneath. Every kind becomes a `{ mountPointId, path }` ref read through `lib/scenarios/location.ts`. An empty body clears the scenario.
- `projectScenarioPath` resolves against the chat's own project. A `scenarioId` resolves against whichever active participant owns it; an unavailable vault is skipped.
- A `scenarioRef` whose path leaves `Scenarios/` or whose mount is not a character vault, a project or group official store, or Quilltap General is a `400`. A missing file fails soft, as do the other kinds (warning, fall through to the next tier).
- An ordinary save keeps the scene the chat has: when the request resolves to the chat's own source file and that file has changed, the stored body is kept (verified against `scenarioSource.bodySha256`) with the new notes beneath. Only `reload: true` takes the revised file; "Reload from source" is `{ scenarioRef, scenario: <notes>, reload: true }`.
- The chat stores `scenarioText`, `scenarioSource` (`{ mountPointId, path, bodySha256 }`, null for a custom scene) and `scenarioNotes`, written together only here and at creation.
- On a real change: rewrites the recipe, calls `compileAllIdentityStacks` (a failure is logged, not fatal) and posts a Host `systemKind: "scenario-change"` announcement. An identical recipe is a no-op with `changed: false`; a change of source or notes that leaves the text identical is written without recompiling or announcing. The chat-start `systemKind: "scenario"` message is never rewritten.
- `?action=scenario-source` reports `exists: false` when the file or its owner is gone, and `changed: true` when the file no longer hashes to `bodySha256`.

#### Absent mentions

- `?action=absent-mentions` (`lib/chat/absent-mentions.ts`) returns one entry per absent character: the first spoken, non-Staff message naming them, the text exactly as written (case-sensitive, letter-bounded) and their card. Answers `{ mentions }`.
- Names come from the name roster (`lib/chat/name-roster.ts`): the longest name at a place wins, a name outranks an alias, someone in the room outranks someone absent, a live character outranks an archived one, and a tie gets no chip. `longer` lists longer roster names that contain `text` (for example "Anna Lee" for "Anna"), so the client can skip those occurrences.
- "Absent" is `presenceOf`: not seated (removed seats count as absent), and not the operator's unseated persona.

#### Bulk re-attribution

- `bulk-reattribute` permanently deletes the memories extracted from the moved messages, except keystones, automatic episodes, marked fold memories (`FOLD_MEMORY_KEYWORD`) and the memories of a closed scene (`outlivesItsLine`). `sourceParticipantId: null` selects the operator's own lines (`isOperatorsOwnLine`: a `USER` message with no seat, not a Staff message or an announcement); `roleFilter` defaults to `both`. The same source and target is a `400`. Answers `{ messagesUpdated, memoriesDeleted }`.
- `POST /api/v1/messages/[id]?action=reattribute` moves one message. It answers `400`, changing nothing, when `newParticipantId` is not a participant in the chat or already has the message (#1016).

#### Stopping, raising a hand, turns

- `turn-queue`, `turn-dequeue`, `turn-query`, `turn-skip-user` and `turn-nudge` answer `state.queue`, the whole queue in order, and `GET /api/v1/chats/[id]` carries it as `turnQueue` (a JSON string, like `cycleOrderParticipantIds`). A character leaves the queue when it has had its turn. `turn-skip-user` keeps the queue, apart from the seat skipped.
- `GET /api/v1/chats/[id]` and the `transcript` action of `/api/v1/messages` carry `runOpen`: a reply is being written now, on whichever page's stream. The message lists of the Console, Calliope and the help chats carry it too, and so does the Console's `GET /api/v1/brahma-console/[id]` (`chat.runOpen`). Each is asked before the transcript is read, so `false` means that the messages in the same answer are complete; the realtime topic `chatRuns` says when a run has ended. A send that would start a second run in the same conversation answers 409 with `code: 'RUN_OPEN'` and stores nothing. A whisper, and a request to open a chat, wait instead.
- `stop-turn` (`lib/chat/turn-control.ts`) sets a rotating room (not autonomous) `isPaused: true` first, then stops listening to the provider, keeps the prose streamed so far as the reply (tools already run are kept, reasoning dropped), and closes with `chainComplete` reason `stopped`. A regeneration keeps nothing (see [Swipes](#swipes)). It answers once the stream settles or after 15 s; `stopped: 0` means no stream was open in this process.
- `raise-hand` (`raised` defaults to `true`) asks the next LLM turn, in a trailing Turn note, whether to `[YIELD]`; the stream reports a `handAnswered` event, and a yield ends the chain with `chainComplete` reason `yielded` (not paused). `active: false` means no stream was open, so the floor is already the operator's.
- `turn-query` is a `POST` because answering it redraws and stores a spent rotation.
- `turnMode: 'turns'` chains the rotation only until the cycle closes (every present seat has spoken or passed), then queues memory extraction and ends with `chainComplete` reason `turn_complete`.

#### Storyteller mode

- In `turnMode: 'storyteller'`, every public operator post opens a round instead of drawing a reply. The send (`POST /api/v1/messages?chatId=`) records the post, then streams a `storytellerRound` frame (the board), one `storytellerBid` per seat as bids land, `roundOpen { roundId }`, and `chainComplete` reason `round_open`. Bids still out after 45 s reach the board through the `storytellerRounds` realtime topic. A whisper or `@Name:` query opens no round; a continue-mode send runs one turn with no chain.
- `?action=storyteller-round` returns the open or running round, else the latest closed one (whose `bids` are empty).
- `storyteller-run`: seats run in rotation order unless `keepOrder: true` (then `participantIds` order, which also orders a simultaneous round's Act / Destroy tail). Only seats with bid status `bid` may be chosen, and a `destroy`-tier bid only alone (`400`); a round no longer open is `409`, and so, with `code: 'RUN_OPEN'`, is a selection sent while a reply is still being written in the chat. A round that is run or closed by another request after this one was validated ends the stream with an `error` frame, and no turn runs. The SSE stream sends `turnStart` before each sequential speaker, the turn's events, `turnComplete`, and one `chainComplete` (`user_turn`, `yielded`, or `stopped` with `paused: true`). With `simultaneous`, Simple and Lookup turns run concurrently (at most 4 per connection profile) and their frames carry `seat: { participantId, concurrent: true }`; Act and Destroy turns follow one at a time. Each turn runs under its bid's effect ceiling and stores the bid on its reply (`chat_messages.storytellerBid`).
- `storyteller-ask` adds one late bid for a seat that stayed quiet or failed; `storyteller-lie` closes the round with nobody chosen.

#### Impersonation

- Impersonation is an overlay, not an ownership change: `impersonate` records the participant in `impersonatingParticipantIds` and points `activeTypingParticipantId` at it, leaving `controlledBy` and the connection profile untouched. The attribution and turn-taking resolvers treat the seat as user-driven from the overlay.
- `stop-impersonate` only clears the overlay. `newConnectionProfileId` is a separate, deliberate seat reassignment (offered when the character has no default profile); it sets `connectionProfileId` only. Neither path writes `controlledBy`.

#### Chat avatars

- `?action=avatar-timeline` gives each character's dated avatars; the Salon draws each bubble with the avatar in force when it was written (`avatarAt`, `lib/chat/salon-avatar.ts`). Empty for a chat that has not bound an avatar since the timeline began.
- `toggle-avatar-generation` takes an optional `enabled`: the switch ends at that value, and a request for what it already is changes nothing. Without it the switch turns over. Turning it on queues generation for every LLM character present; a removed or absent one is not drawn.

#### Document stores for the chat

- `?action=accessible-stores` by default returns what the chat can reach: each present character's vault, the official and linked stores of those characters' groups (`isGroupStore: true`), and stores linked to the chat's project. `all=true` returns every store that may be read, frozen ones included, vaults labelled by owner. The project's official store (`projectLibrary`) and Quilltap General (`generalLibrary`) are always returned separately, each `null` when missing or out of sight (see [Notes: mount-points](#notes-mount-points)). `unread` names the tiers whose stores could not all be read (`{ tier, ownerId, error }`), so that `stores` may be missing some.
- `?action=group-stores` covers only the groups of user-controlled characters, for the file picker's "Group Files" section. `unread` names what could not be read, as for `accessible-stores`, so that `stores` may be missing some.

#### Wardrobe and outfits

- Every equipped slot is an array of item ids; slots layer. `EquippedSlotsSchema` (`lib/schemas/wardrobe.types.ts`) is the source of truth. A composite is stored as its own id and expanded only at read time. `hair` holds a hairdo, sits outside nudity semantics, and an empty `hair` is never reported (`WARDROBE_SLOT_META`).
- `?action=outfit-summary` resolves each character's slots against their own wearable pool by the rule every prompt path uses (`resolveEquippedOutfitForCharacter`): composites expanded, each leaf listed under every slot its `types` cover.
- `equip` modes: `wear` honors the item's `replace` flag (layer when off, replace when on); `replace` clears every slot the item covers first; `add_to_slot` appends; `remove_from_slot` removes the item, or clears the slot without `itemId`; `clear_slot`; `set_all` replaces everything atomically. `equip` is a deprecated alias for `wear`.
- `set_all`'s `wornBundleIds` is a claim: unreachable ids are dropped, survivors are expanded server-side, and an outfit is credited only when at least one of its garments was newly put on.
- Every mode commits through the wear ledger's chokepoint (`wardrobeWear.commitEquippedOutfit`) and records an `operator` entry in the outfit history.
- `?action=wardrobe-history` is ascending by index; entry `0` is what the character arrived in, one entry is added per Aurora announcement, and `isCurrent` marks the one worn now. An id the pool no longer holds comes back `{ title: null, missing: true }`, or `{ title: null, missing: false, unread: true }` while part of the wardrobe cannot be read. `source` is `chat-start`, `participant-added`, `merge`, `operator`, `character`, `pascal` or `seeded`; `changedBy` is a ready-made label (e.g. "the operator, as Alice"). An empty record answers `{ currentIndex: null, entries: [] }`; `400` without `characterId`.
- `wardrobe-rollback` is an operator change: one ledger commit, the avatar refresh and Aurora's announcement, with the history cursor moved to `index` (nothing appended). Archived or missing items are left off and reported in `skipped`, except an archived item already worn in the same slot. While part of the wardrobe cannot be read, an item that was not found is put back on, and its id is in `unverified`. `400` when there is no history, `index` is out of range, or it is already current.

#### Tools and automation

- `update-tool-settings` replaces both lists (each defaults to `[]`) and sets `forceToolsOnNextMessage`, so the next message announces the change to the model.
- `render-conversation` answers `{ jobId, isNew }`; `500` if the job cannot be queued.
- `?action=run-tool-choices` resolves for the character the tool would run as: the one named when they are an active character, otherwise the first active one (the rule `run-tool` applies). Read-only; nothing is provisioned. `args` is a JSON object of current form values, read only for dependent lists. A field path is a parameter name or `name[].field`; `fill` carries other arguments a choice fills in. A tool with no listed fields (a plugin's) answers `{ fields: {} }`, and an unreadable list is left out so its field stays a text box. Fields: `TOOL_FORM_FIELDS` (`lib/tools/operator-form/fields.ts`); lists: `resolveToolFormChoices` (`lib/tools/operator-form/resolve.ts`).
- `rng` `type` is dice sides (2–1000), `"flip_coin"` or `"spin_the_bottle"`; `preview: true` returns the result without posting.
- `toggle-agent-mode` with `enabled: null` inherits from project or character settings.

#### Memory extraction

- `queue-memories` queues one `MEMORY_EXTRACTION` job per turn (`listExtractionTurns`: one per user message, one per closing character line in an autonomous room, one for a greeting-only chat), and beside them one `other-fold` catch-up over the whole chat, unless `otherPass` is `turn`, and one `episode-fold` catch-up over its folded part (`enqueueWholeChatCatchups`). Neither is queued when a catch-up of the same pass is already queued, running or waiting for its retry (a queued one takes the new request's profile, and then reads on in a chat in use and outside the hourly limit). While a summary fold of the chat runs in the server process, the catch-ups wait for it and read only what it left. `jobCount` counts the turns only. The jobs carry [the profile by-hand work runs on](#the-profile-by-hand-work-runs-on); `400` when there is no connection profile or the chat has no turns, and a `409` while one of the settings that every extraction job reads is damaged (the five memory settings, `cheapLLMSettings`, `conciergeSettings`). Existing memories are not wiped.
- `reextract-memories` uses [the profile by-hand work runs on](#the-profile-by-hand-work-runs-on) and returns the same `400`s and `409` before touching anything, because every rebuild job would fail on a damaged one. Then it enqueues one `MEMORY_REGENERATE_CHAT` job, which retires the chat's memories (`retireChatMemories`; manual, keystone, cold and scene-close rows and digests with a surviving member spared, and the automatic episodes up to the last remembered scene close and the memories of a holder with no seat in the chat kept), clears the fold cursors and re-enqueues every turn plus the fold catch-ups. Deduplicated per chat while one is pending or running.
- `extract-memories-dry-run` (behind `quilltap dev memory-diff`) runs the live pipeline (`runExtractionDryRun`) without writing: every turn through the turn passes, then both fold passes (the episode pass resumes after the last remembered scene close, as a regenerate's does); admission embeds and decides without writing. `?concurrency=N` (default 4, max 32). Streams NDJSON lines: `start`, `candidate` (with `decision`, `extractionPass`, and `turnIndex` or `foldPass`), `turn`, `turn-error`, `fold`, `ping`, `done`, `fatal`.

#### Recall replay

- `recall-replay` (behind `quilltap dev recall-replay`) rebuilds the turn's recall query (`buildRecallQuery`) and runs the search twice, episodic signals inert (old path) and live (new path), returning both candidate tables, then the text-strategy fallback and the turn's `assembleRecall` over the live pool (`trace`, `pools`). Read-only.
- The anti-repetition ring is rebuilt from earlier replies' `[Recall:ring]` debug-log lines (`ringSource: 'debug-log'`), else the chat's current ring (`'chat'`). The distillation clock is the replayed turn's timestamp.
- `turnIndex` is 1-based (default last); `characterId` defaults to the first LLM-controlled participant; `limit` max 100. `memoryBudget` sizes the new path's head (`sizeMemoryPools`); the old path keeps a fixed 5-entry head.
- `tuning` applies to the new path only and is validated by `RecallTuningInputSchema` (`lib/memory/recall/tuning.ts`); unknown keys are a `400`, and omitting it gives byte-identical ranking. `signals` reuses a previous replay's distillation (which is not deterministic). `asOf` searches only memories created before the turn and decays against its clock, on both paths.
- Embeddings are memoised by text for the life of the server process.

#### Images and backgrounds

- `retry-image-uncensored` never changes the chat's Concierge state; Off duty does not block it. `409 { error: "locked" }` on a Locked chat, `409 { error: "no-understudy" }` when no uncensored image profile is available.
- With `toolMessageId`: re-runs a `generate_image` message's arguments on the uncensored understudy (`resolveUncensoredImageUnderstudy`, excluding the chat's image profile and every profile on the message's trail). The result is a new TOOL message filed 1 ms after the original, whose `routeTrail` keeps the original's refused and failed rows and ends on the understudy with `via: "concierge"`. The answer's `failed` counts the pictures that came back empty or could not be stored; the others are in `images`. A refused row on the original trail makes the Concierge post `refusal-rerouted`. `400` when the message is not `generate_image`, `502` when the understudy produced nothing.
- With `kind: "background"`: queues a story background with `forceUncensored: true`. `refusalMessageId` names the Lantern's `background-refused` bubble, whose trail's profiles are excluded from the understudy (`404` when there is no such bubble). The job abandons quietly if the chat became Locked or the understudy disappeared.

#### Custom tools in a chat

- Routes: `/api/v1/chats/[id]/custom-tools`. The roster is resolved fresh on every request, so a just-edited definition is live. The roll spec and outcome table are never returned; `definitionPath` and `mountName` let the UI link to the file.
- `references` is vocabulary, not odds (`collectToolVocabulary`, `lib/pascal/tool-vocabulary.ts`): each field records an occurrence in the definition's rendered strings, prompt, `when` keys, gates, effect targets or `$state` references, not an availability. `progress` and `progressWrites` report progression ids, not fields. Always present, all-false for a tool that quotes nothing.
- A character-tier store shadows farther tiers, so the roster is resolved per character participant and merged: a tool identical for everyone is listed once; one that differs is listed once per variant with a `characterLabel`. `asCharacterId` records the perspective and is replayed by `run`.
- A single-variant row's `asCharacterId` is the operator's own played character (`activeTypingParticipantId`, else the first present user-controlled participant), because the run reads that character's fact sheet and groups. When none qualifies it falls back to participant order and carries a `characterLabel`. `droppedForCap` appears only when the roster hit its cap.
- `?action=presets` walks the character's vault, group stores, project stores, then Quilltap General; the nearest preset of a name wins and farther ones are listed in `shadows` (`resolveToolPresetPool`, `lib/pascal/tool-preset-pool.ts`). `stores` is every store on the walk that is not frozen, nearest first (where a preset may be saved); presets of a frozen store are listed like the others; `unread` lists stores whose `Tools/` folder could not be listed. `400` for a malformed tool name, a character not in the chat, or a chat with no characters.
- `?action=run` uses the same run service as a model's `run_custom` and trigger phrases (`lib/pascal/run-service.ts`), with `invokedBy: 'user'`. It posts one Pascal message (`systemKind: 'custom-tool-result'`) and does not record that the operator reached for the tool. A failed run posts no Pascal message: Prospero announces it (`systemKind: 'custom-tool-error'`) and the route answers `400`, listing available names for an unknown tool.
- Without `asCharacterId`, `run` resolves the roster from the operator's own character (else participant order) but consults no fact sheet and no group state. `private: true` whispers the outcome to the operator alone.

#### Held runs (operator intervention)

- When `customToolIntervention` is on and an intervenable tool is reached by `run_custom` or a trigger phrase, the run is dealt and held inside the turn until the operator settles it (`server/routes/v1/chats/[id]/custom-tools/interventions.ts`). The final run is always recomputed server-side from the frozen snapshot, never taken from the client.
- `?action=interventions` lists pending holds, oldest first. `llmSkipped: true` replaces `llm` when nothing in the run reads the oracle's answer.
- `intervention-preview` writes nothing. `intervention-reask` drops a pinned `llmAnswer`; a researched consult is posed with the original seat and rolling character and the request waits for it; `400` when the tool consults no oracle. `intervention-resolve` takes `decision` `{ kind: 'deal', overrides }`, `{ kind: 'as-rolled' }` or `{ kind: 'veto' }`.
- `overrides` is a strict object (`lib/pascal/intervention/overrides.ts`); an override naming a field the author hid is a `400`. `404` for an unknown hold; `409` when it is already settled (first resolution wins).

#### Autonomous rooms

- Routes: `/api/v1/chats/[id]/autonomous-room`. Every action requires `chatType === 'autonomous'`; other chats answer `400`.
- The room's `GET`, and each row of `GET /api/v1/system/autonomous-rooms`, carry `runPausedAt`: when the run was paused, or `null`.
- `start` refuses while `runState` is `running`. `start` and `resume` are a `400` that changes nothing while the daily token budget is spent; a scheduled run is then skipped and its slot moved on. `pause` acts on a `running` room only: a `paused` room answers success and keeps its `runPausedAt` and its `runStateMessage`, and any other state is a `400` that changes nothing. A pause moves a `scheduleNextRunAt` that is already past on to the next slot, and leaves one still to come for the scheduled tick. A turn in progress finishes, and `runPausedAt` is then set to its end. `stop` bumps `currentRunId`, so a queued turn job exits through the stale-run guard. `resume` keeps the turn and token counters and the existing `currentRunId`.
- `update-settings` applies to a running run on its next turn; `null` clears a field. A changed cron recomputes `scheduleNextRunAt`, and an invalid cron is a `400`. `clampedDestructive: true` means the user-level destructive-tool policy forced the room's flag off.

#### The Post Office

- Delivered mail lands in the recipient's vault `Mail/` folder and is announced by the `suparna` Staff sender. Characters use the `send_mail`, `list_mail` and `read_mail` tools.
- `send-mail` enforces that, in a multi-character chat, a character can only send as itself.
- `?action=mailbox` never provisions: a character with no vault has no letters.

#### Announcements

- `POST /api/v1/chats/[id]?action=announcement`: `sender.kind` is `staff` (with `staffId`, a `systemSender` value such as `lantern` or `host`), `character` (with `characterId`, which must exist), `custom` (with `displayName`), or `fact`.
- A `fact` sender (the dialog's Deus Ex Machina tab) posts an established fact with no speaker: a public Host row with `systemKind: 'established-fact'`, no participant, and `content` = `opaqueContent` = the trimmed text, written by `postEstablishedFact` (`lib/services/announcer/writer.ts`). It then enqueues `ESTABLISHED_FACT_MEMORIES`, which admits the fact verbatim as one MANUAL memory for every non-removed LLM seat; an enqueue failure does not undo the post. A `fact` sender with non-empty `targetParticipantIds` is a 400.
- `targetParticipantIds` are chat participant ids, not character ids. Omitted, null or empty means public; otherwise the announcement is a whisper that only those participants' LLM contexts include. Each id is re-verified against the current participants; a removed participant or an id from another chat is a 400.
- `?action=announcement-preview` persists nothing. With `targetParticipantIds`, the character is told the remark is private and given those names instead of the room's roster, so it phrases an aside. Unresolvable ids are ignored here; `announcement` is the gate that rejects them.
- `?action=impersonation-voice-preview` restates a line the operator typed while impersonating a seat, in that character's voice. It persists nothing; the chosen line is then sent through the ordinary `POST /api/v1/messages` path, attributed to the seat as usual. The character gets its full per-turn system prompt (never tool instructions) plus the last 12 played messages as that seat sees them. `participantId` must be a present CHARACTER seat in the chat's `impersonatingParticipantIds`; the server re-derives this from the chat row. `connectionProfileId` / `systemPromptId` override the seat's own, which fall back to the character's defaults, then the instance default. A chat the Concierge has flagged uses the uncensored route. 404 for an unknown participant or character; 400 when the seat is not an impersonated present character seat, has no profile, or the provider call fails (the client treats this 400 as recoverable). The client gate is `chat_settings.impersonationVoiceMode` (`off` / `ask` / `always`); the server's gate is the impersonation overlay.

#### Informs

- An Inform is an out-of-character passage for LLM-controlled seats. Each target receives it verbatim as its own system block right after its system prompt on its next generation, and it is then consumed for that seat. A standing inform (`permanent: true`) is delivered on every generation in this chat until withdrawn with `?action=cancel-inform`.
- The transcript keeps a record: a Host message (`systemKind: 'inform'`) with exactly what was typed, public when every eligible seat was targeted and whispered otherwise. The record never reaches a model.
- Eligible seats are non-removed `CHARACTER` participants with `controlledBy: 'llm'`; silent and absent seats count. `targetParticipantIds: null` means every eligible seat at post time, and an explicit list that covers every eligible seat is treated as null. The answer's `targetParticipantIds` is the resolved audience (null for public). A record-write failure does not fail the post: `message` is then null and the batch still exists.
- `?action=inform` is a 400 when an id is not a current participant, names a seat that is not LLM-controlled, or the chat has no LLM-controlled seat; 404 for an unknown chat.
- `GET ?action=informs` omits rows whose seat has left and drops a batch with no pending seat. A standing batch lists every target still seated, delivered or not.
- `?action=cancel-inform` deletes only the batch's pending rows (every row of a standing batch). A seat that already read a one-shot keeps its consumed row, so a later swipe of that turn re-applies it. When nothing was ever delivered, the record message is deleted too; otherwise it stays. It publishes the `chats` realtime hint explicitly. Answers `{ success, removed, recordDeleted }`; 404 when this chat has no such batch. Another chat may hold the same batch id (a copy made by an import before 5.1); its rows are never touched.

#### Document Mode

- The chat-scoped actions (`open-documents`, `recent-documents`, `open-document`, `close-document`, `read-document`, `resolve-document`, `write-document`, `rename-document`, `delete-document`) all resolve paths with the operator override. The chat-less equivalents are the [`documents`](#documents) resource.
- `scope` is `project` (default), `document_store` or `general` (Quilltap General); `project` with no `filePath` on a chat with no project falls back to `general`. `mountPoint` may be the store's id, its name or a former name (`matchStoreRef`).
- Open documents are `chat_documents` rows that record the store by id, so they survive a store rename. A returned `document` has `mountPoint` (the store id, to send back) and `mountPointName` (current name, for display), both null outside a store.
- An unknown chat is `400 Chat not found`. Mutating actions post a Librarian announcement and return it as `librarianMessage` (or null).
- `open-document` with no `filePath` creates a blank document in `targetFolder`; a missing named file is a 404. It sets the chat's `documentMode` (default `split`); `close-document` without an id closes the earliest-opened, and `documentMode` returns to `normal` when the last one closes. `delete-document` deletes the file itself. These two and `rename-document` answer `400` for a field they do not know.
- `write-document`: a stale `mtime` is a 409; with `createOnly: true` the write makes a new file (`mtime` is not read) and a name anything holds is a 409 with nothing written; a read-only file, or a path the store refuses (a traversal, a link out of the store, a path under a file), is a 400 with the reason; a store being converted is a 423 with the reason in `error` (also for `open-document` creating a file, `rename-document` and `delete-document`). `diffContent` makes the Librarian announce the save.
- Every document action answers a path the store refuses with a 400 and a plain reason (`Could not read notes.md/a.md: part of that path is a file, not a folder`), and an unexpected failure with a 500 that carries at most the system's error code (`Failed to read document (EACCES)`). Neither names a place on the server's disk; the server's log has the whole error.
- `rename-document`: `newTitle` is the new basename in the same directory (old extension kept when omitted; separators rejected). Other chats' recent-document rows follow the rename. In a folder-backed store it is also a 423, with the reason in `error` and nothing moved, when the file was saved again, or another file was saved at the new name, while the rename was under way (#1109).
- `resolve-document` never returns bytes; it gates clickable `qtap://` links. Its `mountPointId` lets the link open by id whatever name the address used. Any resolution failure answers `{ exists: false, kind: 'other', mountPointId: null }`. The `self` mount resolves only when the chat has exactly one character participant.
- Read-only files: Document Mode edits text only. For any other store file, `open-document` and `read-document` return empty `content`, no `mtime`, and a `viewer` (`DocumentViewTarget`, `lib/folder-browser/document-actions.ts`; decided by `viewTargetFor` in `lib/documents/core/view-target.ts`). The client shows the bytes through `GET /api/v1/mount-points/[id]/files/[...path]` with `raw=1` (and `?action=render-html` for `.docx`). Files outside a store have no viewer.

#### Photo albums and the gallery

- `GET ?action=photo-albums` offers each participant with a character vault, the project's own store, every store linked to the project, and Quilltap General. `kind` is `character`, `project`, `document-store` or `general`. The album of a frozen store is `frozen: true`: it can be looked into, and takes no picture. One of the others is `isDefault`: the active impersonated user character, else the first user-controlled participant with a vault, else Quilltap General.
- `GET ?action=gallery` lists every image in the chat, from a single enumerator (`lib/photos/chat-gallery.ts`): uploads and library links, `generate_image` output, Generate Image output, `show_image` re-shows, Librarian attaches, story backgrounds and avatar repaints (superseded ones included), the cast's standing portraits, and images referenced only by Markdown in prose. Entries are deduped by content hash, else by `(idKind, id)`, and sorted newest first; portraits carry the character's `createdAt`, so they land at the end. An enumerator failure is a 500, never an empty list.
- `idKind` is `link` (a `doc_mount_file_links.id`): from 4.18 the uploads and generated pictures filed for the chat are enumerated from their links' subjects, not `files` rows, so no entry carries a `files.id`; a retired `files.id` quoted in prose is listed under its alias's link. `source` is `story-background`, `avatar`, `portrait`, `generated`, `attachment`, `kept` or `inline`. `isCurrent` marks the background or avatar on display. `deletable` is true only for chat-minted records (`attachment`, `generated`, `story-background`, `avatar`) filed for the chat, never the one on display.
- `POST ?action=save-image` is the chat-scoped twin of `POST /api/v1/chats/[id]/messages/[messageId]?action=save-image`: same body, album service (`lib/photos/save-image-to-album.ts`) and attribution rule (`lib/photos/save-attribution.ts`). The guard differs: it checks that `fileId` is in this chat's gallery (a link id; from 4.19 a retired `files.id` matches nothing), not attached to a message. The message-scoped route accepts an id the message's `attachments` name or a link filed for the message. 400 for a malformed body, an image not in the gallery, or any album error other than a duplicate; 409 `code: 'ALREADY_SAVED'` with `relativePath` and `keptAt` when the album already holds the bytes. The message-scoped route answers the same 409.

#### Files

- `GET /api/v1/chats/[id]/files` lists uploads and generated images newest first; `type` is `chatFile` or `generatedImage`.
- `POST /api/v1/chats/[id]/files` is multipart: `file` (required), `resolution` (`replace`, `keepBoth` or `skip`) and `conflictingFileId` for resolving a duplicate. `replace` writes the upload onto the file named, in the store it is in: it keeps its id, subjects and tags, gains the chat's, and loses its caption, dimensions and generation record. The answer is that same id, or a new file's when `conflictingFileId` names none. A store that takes no writes, a file on disk or a hard link when the upload has another extension, and a file on disk that has hard links, is a `409` with `code: CONFLICT`, and nothing has changed. A duplicate is answered with 200 `{ duplicate: true, conflictType, existingFile, newFile }`, not an error.
- `?action=attach-mount-file` takes `mountPointId` and `relativePath` (both required, 400 when missing). Blob-backed files attach from their blob row; native-text files with no blob row (`.md` / `.txt` / `.json` in a database store) are served to the Librarian as documents. An SVG the store keeps as a document is attached as the picture it is, with a description, like a blob. A path with neither is refused; a missing file is a 404. A file of a store that is out of sight (see Mount points) is a `409`, an upload the database holds included.
- `GET /api/v1/chats/[id]/qtap-target` takes `scope`, `filePath` and `mountPoint`, resolves them with the same access rules as Document Mode, and streams the raw bytes with the resolved content type; 404 when the target does not resolve, and 409 with the reason when its store is out of sight or may not be reached. It sends `Cache-Control: private, no-cache` with an `ETag` made from the bytes, and a matching `If-None-Match` gets a `304`. Global `qtap://` image links use it outside the Salon.

#### Messages under a chat

- `POST /api/v1/chats/[id]/messages` streams a turn exactly as `POST /api/v1/messages` does (see [`messages`](#notes-messages)); the logic lives in the chat message orchestrator service.
- `?action=retry-uncensored` regenerates an assistant message as a new swipe with the same semantics as `POST /api/v1/messages/[id]?action=swipe` (context strictly before the target, informs re-applied and never consumed) and the same question about the turn's memories, on the Concierge's uncensored text understudy (`resolveUncensoredTextUnderstudy`, excluding the responder's profile and every profile on the target's trail). The swipe's `routeTrail` keeps the original's refused/failed rows and ends on the understudy with `via: 'concierge'`. It never changes the chat's Concierge state. Without `stream=1` it answers 201 `{ message }`; with it, the swipe stream. 400 for a non-assistant or Staff message; 409 with `code: 'RUN_OPEN'` while any run is open in the chat, an opening included; 409 `{ error: 'locked' }` on a Locked chat; 409 `{ error: 'no-understudy' }` when no uncensored text profile is available.

### Notes: connection-profiles

#### Multi-character prefill

`multiCharacterPrefill` controls how a multi-character chat anchors a reply to the character whose turn it is. `true` appends an assistant message containing `[Character Name]`; `false` appends a prose instruction to the system prompt and leaves the request ending on a user message. Omitted on create, it is `false` for every provider. A stored `null` (old rows or old imports) resolves to `false` at use time.

Whether a profile runs a thinking turn is decided per profile by `evaluateThinkingTurn` (`lib/llm/thinking-turn.ts`): the plugin's `thinkingTurnRule` names the switching key in `parameters`, and when the profile has not chosen, the model's `thinksByDefault` decides. Thinking and prefill conflict: DeepSeek rejects the request, and Ollama's prefill suppresses reasoning. A thinking-off profile on either provider can keep the prefill, which is the stronger anchor.

#### Failover

- `fallbackProfileId` names another profile to try when a call fails outright (auth, rate limit, network, missing model, 5xx, empty response, moderation refusal). It must exist and must not be a `transport: 'courier'` profile; on `PUT` it may not be the profile itself. Cycles are legal: chains never recurse, so A→B, B→A stops after two attempts. Deleting a profile nulls this field on every profile that named it.
- `allowTierFallback` (default `false`) allows one further attempt, after the profile and its fallback both fail, with an automatically chosen profile at least as capable, preferring a different provider. The rule is `standInRefusal` (`lib/llm/model-capability.ts`): never a profile marked `isCheap` for one that is not; `capability` compared when both state one; otherwise `modelClass`, where a missing class matches only a missing class. In a dangerous-routed context the candidate must also be `isDangerousCompatible`.
- Any single call is capped at three attempts. Each attempt appears on the chat SSE stream as `stage: 'failing-over'`, and the final error names every profile tried and how it failed.

#### Validation

- The `POST` body is `ConnectionProfileCreateSchema` (`lib/llm/connection-profile-input.ts`), strict. `name`, `provider` and `modelName` are trimmed and required. `''` clears `apiKeyId`, `baseUrl`, `fallbackProfileId`, `modelClass`, `modelClassSource` and `capability`; `maxContext` of `0` or `''` means none; numeric strings are accepted for number fields. A sent `sortIndex` is ignored on create (the profile is appended).
- A name already in use is a `409`.
- `capability` is `light`, `workhorse`, `flagship` or `null` (not stated). `modelClassSource` is `derived`, `chosen` or `null` (unknown), and what is stored is settled by `settleModelClassSource` (`lib/llm/model-classes.ts`): no class means no source; a source sent with the write is kept; a class that changes with no source is `chosen`; a class written unchanged keeps the stored source.
- `PUT` takes any subset plus `sortIndex`. An absent key is left alone and `null` clears a nullable column; `null` for `maxImagesPerRequest` or `toolResultVerbatimTurns` means "not sent".
- A `courier` profile, whenever the transport after the write is `courier`, has `apiKeyId`, `baseUrl`, tools, web search, image upload and `isDangerousCompatible` forced off and `pseudoToolMode` forced to `auto`.
- `GET /api/v1/connection-profiles/[id]?action=context-window` answers `{ contextWindow, source, description }`: the window the profile's requests are budgeted against, where it came from (`ContextWindowInForceSource`, `lib/api/contract/responses/profiles.ts`), and one sentence for the form. For an Ollama profile with no window of its own it asks the server, but never loads a model. For a llama.cpp profile with no Max Context it reads the server's live catalog, which loads nothing (`server-reported`, or `server-unasked` when the server gives no figure).
- A bad `fallbackProfileId` is a `400` (`checkConnectionFallback`, checked first). An `apiKeyId` that names no key is a `404`, and a key saved for another provider is a `400` `API key provider does not match profile provider`: the key rule every profile kind shares (`lib/profiles/key-reference.ts`). A `courier` profile's key is not checked, since it is forced off.

#### Tags and auto-configure

- `GET /api/v1/connection-profiles/[id]` returns tags in the `{ tagId, tag }` envelope from `enrichWithTags`. `GET /api/v1/connection-profiles/[id]?action=get-tags` returns flat `{ tags: [{ id, name, visualStyle }] }` in the profile's tag order, via `resolveEditorTags` (shared by every entity's `get-tags`).
- `POST /api/v1/connection-profiles/[id]?action=auto-configure` takes no body and saves `maxContext`, `maxTokens`, `modelClass` (with `modelClassSource: 'derived'`), `capability` when the analysis judged one, and `max_tokens` merged into `parameters`. `temperature` and `top_p` are each saved only where a model suggested one and the profile has none or still has the form's starting value (`STARTING_SAMPLING`, 1 for both). `isDangerousCompatible` is never saved. Answers `{ profile, autoConfigureResult, keptSettings }`: the result also lists `searchSources`, and `keptSettings` names what was left as it was (`temperature`, `topP`, `isDangerousCompatible`, `pseudoToolMode`). `profileUpdateFromAutoConfigure` decides both.

### Notes: custom-tools

Routes: [`custom-tools`](#custom-tools).

#### Pascal's Workbench

- `GET /api/v1/custom-tools` lists every definition in every store that may be read, frozen ones included, with no per-invoker shadowing, no roster cap, and broken files included; resolved fresh per request. `attachments[].kind` is `general`, `project`, `group`, `character` or `unattached`, and a store may carry several.
- `?action=destinations` groups every store that is not frozen by attachment and lists the tool names each already carries, because a duplicate `name` within one store is rejected at load. `general` is `null` when unprovisioned; characters without a vault are omitted.
- `?action=preview` runs the definition through the live `executeCustomTool` core and posts and writes nothing; the RNG stays server-side. `metadata` is either a literal object or `{ characterId }`, which loads that character's real `metadata.json` (`404` unknown id, `422` broken vault).
- `inventory` mocks the rolling character's bag (states `equipped` / `carried` / `reachable` / `absent`; `count` defaults to 1 when equipped, else 0; at most 64 rows). An unnamed reference reads `absent`; no `inventory` means every inventory test declines.
- `llm` chooses the oracle: `{ output }` scripts the answer, `{ fail: true }` scripts a failure, `{ live: true }` makes the real consult. A live researched consult has no conversation; on `chat` reach it uses the character named by `metadata.characterId` and fails soft without one. The Concierge never reroutes it.
- No effect is applied; `effects` lists each as resolved. An invalid definition is a `400` with the loader's rejection sentence; a run-time refusal (such as an inverted range after `$param` substitution) is a `422`.
- `?action=audit` makes 10,000 draws with roll and outcome matching only (no rendering). The body is the preview body without `private`; `inventory` is held fixed and `metadata` is threaded into the match so metadata-gated rows can fire.

### Notes: disguises

Routes: [`disguises`](#disguises). One `.md` file per disguise under a tier's `Disguises/` folder (body headings `## Identity`, `## Description`, `## Physical description`, `## Notes for the wearer`); four tiers, one factory (`lib/disguises/routes/disguise-route-factory.ts`). Design of record: [features/complete/disguises.md](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/disguises.md).

#### Refusals and cascades

- Every disguise carries `origin` and `mountPointId`. Refusals use `details.code`: `NAME_TAKEN` (409), `INVALID_SHAPE` (400).
- `DELETE` removes the file, its portraits and the letters held for it. `?action=held-mail` lists letters waiting for the disguise; `discard-held-mail` takes `ids` or `'all'`.
- `move-to-tier` / `copy-to-tier` exist only on the General collection (`POST /api/v1/disguises`). Portraits go through `createItemImagesRoute` with log type `DISGUISE_IMAGE`.

### Notes: documents

Routes: [`documents`](#documents).

#### Chat-less Document Mode

These actions use the same document core as the chat-scoped document actions (`lib/documents/core/`, through `lib/documents/operator-doc-actions.ts`) but create no `chat_documents` rows and post no Librarian announcements. Paths resolve with the operator override, so any store that may be read is reachable, a frozen one for reading only. The `project` scope is not accepted; reach project files through the project's document store by name.

- `accessible-stores` answers `{ stores, projectLibrary: null, generalLibrary }`; Quilltap General is held back from `stores` as `generalLibrary`, and character vaults are labelled by their character.
- `recent-documents` draws on `chat_documents` history, dedupes by file identity and drops `project`-scoped rows.
- `open-document` with no `filePath` creates a collision-safe "Untitled Document.md" in `targetFolder`. The answer's `document.mountPoint` is always the store id, whatever reference was sent, so a tab survives a store rename; `mountPointName` is the current name. A read-only store file comes back with a `viewer` instead of editable content. A named file that is missing is a `404`.
- `resolve-document` backs `qtap://` links rendered outside any chat (`web/src/app/surfaces/qtap-links/`). It answers `{ exists, kind, mountPointId }`; an unresolvable path (including `self`) is `{ exists: false, kind: 'other', mountPointId: null }`.
- `read-diagram-source` takes `{ href }`, a Markdown image link's target, and answers `{ engine, source }`: the source text of the diagram file (`.svg`, `.mmd`, `.mermaid`, `.dot`, `.gv`) it names, so the Salon and the Scriptorium can draw `![flow](qtap://Notes/flow.mmd)` as the diagram (#768). A `qtap://` target is resolved and read as the operator; an `http(s)` URL is fetched on the server through `safeFetch` (public addresses only), never by the browser. The source is capped at 1 MB. A relative target (`../diagrams/flow.mmd`, #769) is read when the body also carries `document: { scope, mountPoint, filePath }`, the document that holds the link (`mountPoint` is the store's id, so a renamed store still resolves): the path is joined to that document's folder, contained by `resolveInside` so it cannot leave the document's own store, and read by the same resolver and read as a `qtap://` target. Without `document` a relative target is not a diagram link. A link that is not a diagram file's, too large, not UTF-8 or (relative) climbing out of its store is a `422`, one that names nothing readable a `404`, a failed or refused fetch a `502`; `code` says which (`not-a-diagram-link`, `too-large`, `not-text`, `outside-store`, `not-found`, `fetch-failed`), and the renderer then shows the plain link.
- `write-document` is mtime-checked: `409` when the file changed since it was read; with `createOnly: true` it makes a new file instead (`mtime` is not read), and `409` means something already holds the name and nothing was written; `400` for a read-only store file, or for a path the store refuses (a traversal, a link out of the store, a path under a file), with the reason. Writes to a document store schedule re-index, embedding and a stats refresh.
- `rename-document` keeps the directory, inherits the old extension and rejects separators; `409` if the destination exists.
- Every action answers a path the store refuses with a `400` and a plain reason, and an unexpected failure with a `500` that carries at most the system's error code (`Failed to delete document (EACCES)`). Neither names a place on the server's disk; the server's log has the whole error.
- A write, create, rename or delete refused because the store is frozen or being converted is a `423` with the store's reason in `error` (`lib/documents/operator-doc-http.ts`), because `409` already means a content or name conflict on these routes. A `rename-document` in a folder-backed store is also a `423`, with the reason in `error` and nothing moved, when the file was saved again, or another file was saved at the new name, while the rename was under way (#1109). A `write-document` to a folder-backed store is a `423` too, with the reason in `error`, when the file has a hard link in another store that is frozen or being converted, when its hard links cannot all be found, or when another program saved or replaced the file during the save; where a safety copy (`.qtkeep`) was kept, the sentence names it. When the disk refused the save and the old text could not be put back, the answer is a `500` whose `error` names the copy.

### Notes: embedding-profiles

#### Providers

Any provider an installed plugin offers embeddings for (the provider catalogue's `providerServes`) is accepted, bundled or third-party. `?action=list-providers` (agent-only) answers the names of those providers; the editor reads `GET /api/v1/providers?capability=embedding` instead. Create, a `PUT` that names a provider, and `?action=test` answer `400` `Provider <name> is not available` otherwise.

#### Validation

The body is `EmbeddingProfileCreateSchema` (`lib/embedding/embedding-profile-input.ts`), strict. `''` or `null` clears `apiKeyId` and `baseUrl`; `normalizeL2` defaults to `true`. `PUT` takes any subset; `null` clears. An `apiKeyId` that names no key is a `404`, and a key saved for another provider than the profile's (after the write) is a `400` `API key provider does not match profile provider`, as for connection profiles.

Names are unique among embedding profiles, ignoring case and surrounding spaces (`isNameTaken`, backed by `idx_embedding_profiles_userId_name`): a create or rename onto a taken name is a `409` `An embedding profile named "<name>" already exists`. A profile may keep its own name in another case. Saving with `isDefault: true` makes it the only default (`makeDefault`).

#### Re-embedding side effects

- `POST /api/v1/embedding-profiles` with `isDefault: true` queues the re-embedding of everything with the new profile. A `BUILTIN` profile, which is new and so has no vocabulary, gets `EMBEDDING_REFIT` first.
- `PUT /api/v1/embedding-profiles/[id]` invalidates all embeddings and enqueues `EMBEDDING_REINDEX_ALL` when the change alters what the default profile produces (the profile becomes the default, or a default profile's provider, model or dimensions change). A `BUILTIN` profile goes through refit, unless it has a vocabulary and there are no memories to fit a new one on: then it gets `EMBEDDING_REINDEX_ALL`. Changing only `truncateToDimensions` enqueues the local Matryoshka re-apply when narrowing and a full reindex when widening (for a `BUILTIN` profile, with the vocabulary it has). `reembeddingTriggered` in the response reports whether anything was queued.
- A `BUILTIN` profile with no vocabulary, when there are no memories to fit one on, queues nothing and invalidates nothing on any of these paths. The refit is queued once there are memories.
- `?action=refit` is for `BUILTIN` profiles only (other providers get `400`). A full reindex follows it if the profile is still the default when the refit ends; for a profile that is not the default, only the vocabulary is rebuilt, and `message` says so.
- `?action=reindex` and `?action=reapply` answer `400` for a profile that is not the default, as do `EMBEDDING_REINDEX_ALL` and `EMBEDDING_REAPPLY_PROFILE` on `POST /api/v1/system/jobs`. Such a job ends without changing anything if its profile has stopped being the default by the time it runs. `EMBEDDING_REINDEX_ALL` on that route is also a `400` for a `BUILTIN` profile with no vocabulary yet: start `EMBEDDING_REFIT`.
- `?action=reindex` takes optional `scope`: `all` (default; invalidates every embedding status row first) or `mismatched-dim` (only rows whose stored dimension differs from `truncateToDimensions`, or `dimensions` when unset; `400` if neither is set). A field it does not know is a `400`. Answers `{ message, jobId, scope, invalidatedCount }`. At scope `all`, a `BUILTIN` profile with no vocabulary yet gets a refit, which re-embeds everything when it ends, and `message` says so; with no memories to fit, nothing is queued and `jobId` is `null`.
- `?action=reapply` slices and renormalizes stored vectors to `truncateToDimensions` without calling the provider, backing up each affected database first. `400` if `truncateToDimensions` is unset.

#### Test and model lists

These three are agent-only adapters over the provider door (see "Model lists and probes" under the models notes); the editor lists and probes through `POST /api/v1/models`.

- `POST /api/v1/embedding-profiles?action=test` stores nothing. A `BUILTIN` profile succeeds without a call; an unknown `apiKeyId` is a `404`; a provider failure is still a `200` with `{ success: false, error }`.
- `GET ?action=list-models` returns `{ provider, models }` with `provider`, otherwise every provider's models grouped by name; either way the result is cached in `provider_models`.
- `GET ?action=fetch-models` asks the provider what it has installed. `provider` is required. A blank `baseUrl` means the provider's default address. An `apiKeyId` that matches no key is a `404`; a provider that requires a key and gets none is a `400`. Local providers, and plugins without `getAvailableModels`, answer an empty list. Fetched models found in the static catalogue get its name, dimensions and description merged in; every returned model has `installed: true`.

### Notes: files

Routes: [`files`](#files). The file library addresses content by file id and carries metadata the mount index has no columns for (category, generation prompt and model, `linkedTo` associations, tags, dimensions, thumbnails, avatar back-references). Its uploads land in document stores through `storeMountFile`. For raw content by (store, path), use `mount-points` instead.

#### Ids

A stored file's id is its document-store link id (`doc_mount_file_links.id`). Every route here that answers a file answers that id as `id`, and every byte URL it builds is `/api/v1/files/<linkId>`. From 4.18 no `files` row describes a stored file (refactor 4.17 Phase 8 part 2): `GET /api/v1/files` and the upload answer the link id as `fileId` too; an archive bundle answers its bundle id (`characters.archiveFileId`) in both. From 4.19 (refactor 4.17 Phase 11) there is no `files` table: an archive bundle is described by its `bundle.json` sidecar beside it. From refactor 4.17 Phase 5 a reference names a link id and nothing else: `resolveStoredFile` (`lib/files/stored-file-ref.ts`) finds a link by its id and answers nothing for a `files.id`. Only the byte routes (`/api/v1/files/[id]`, `/api/v1/images/[id]`) still take an old `files.id` from a pasted URL or quoted prose, through its alias (`doc_mount_link_aliases`). A route that stores a reference (character `?action=avatar`, chat `?action=set-avatar`, the profile avatar, an item's picture, a message's attachments, a project's files, a gallery save) refuses an id that is not a link's with a 400 whose message names the body field, and a body that still sends the retired `fileId` (or `fileIds`) field is a 400 naming that field: send `linkId` (or `linkIds`).

#### Upload

`POST /api/v1/files?action=upload` takes `multipart/form-data` with fields `file` (required), `projectId`, `folderPath` and `tags` (a JSON string of tag associations). A project upload lands in the project's own store under `folderPath`; a project-less one in Quilltap Uploads under `folderPath`, from the store's root (at the root, `uploads/`, or `images/` for a picture), so the folder lives on the file's path. A file Quilltap filed under the same name in that same folder of that store is replaced (never one in another folder): the upload is written onto it, so it keeps its id, its subjects and its tags, gains the upload's own, and loses its caption, dimensions and generation record. The answer is `200` with that id; a new file is `201`. An upload of the bytes the file already has only adds the subjects and tags. A store that takes no writes, or a file that cannot be replaced (see the chat upload), is a `409` with `code: CONFLICT`. A failed write leaves the earlier file as it was. Chat uploads (`POST /api/v1/chats/[id]/files`) answer the stored file's link id; a project-less upload of bytes already filed in Quilltap Uploads answers that existing link instead of writing a second copy, and a project upload is checked for the same bytes or name among the files in the project's own store and the files filed for the project by subject (an older file's project, moved onto its link in 4.19).

`GET /api/v1/files` lists every stored file (a live link with meta, in any store) and every archive bundle (from its `bundle.json` sidecar), newest first. `category` filters by the meta's category (`ARCHIVE` lists the bundles; `BACKUP` is accepted and lists nothing: nothing has written a backup row for several releases); `projectId` keeps files in that project's own store; `filter=general` keeps files in no project's own store; `folderPath` keeps files in that folder of their store. `description` is the link's caption (4.19 moved every older row's caption onto its link). A file whose bytes are gone is not listed.

#### Serving bytes and caching

- `GET /api/v1/files/[id]` (and its `?action=thumbnail`) takes a link id, or a retired `files.id` through its alias. It serves the link's bytes when the id resolves to one; otherwise `GET` serves an archive bundle by its id (bytes, name and type from its sidecar), and anything else is a `404`. A file on disk in a store that is out of sight is a `409` with the reason, for the file and for the thumbnail. A thumbnail is cached under the link's id and its content's hash. It answers `Cache-Control: private, no-cache` with a strong `ETag` built from the content's `sha256` and `size`; a thumbnail's tag adds its edge size and a version (`t150v2`), which retires the tags sent before 5.0.1, when an old picture could go out under the new content's tag. A matching `If-None-Match` (or `*`) gets `304` with no body, before any bytes are read or a thumbnail generated. An archive bundle's tag adds its sidecar's `updatedAt`, since a passphrase change re-encrypts the bytes under the same plaintext digest. Helpers, all in `lib/api/serve-stored-bytes.ts`: `storedBytesETag`, `ifNoneMatchHits` and `notModifiedResponse` for the answer before the bytes are read, and `serveStoredBytes`, given the tag as `validator`, which sets the headers.
- A server-side cached thumbnail is kept under the link's id, the size and the first 16 hex digits of the content's sha256 (`_thumbnails/<linkId>_<size>_<hash>.webp`), so bytes changed under the same id (a forced upload, a sync, an edit on disk once it is rescanned) get a new thumbnail. An overwrite upload or a delete drops the current content's entries at the common sizes; the daily sweep drops the rest.
- `download=1` (or `true`) on `GET /api/v1/files/[id]` and `GET /api/v1/mount-points/[id]/blobs/[...path]` changes only `Content-Disposition` from `inline` to `attachment`; a non-ASCII filename still carries an RFC 5987 `filename*`. It lets the client hand a URL to the browser (or the Electron shell's download handler) instead of buffering a Blob. Client helpers: `downloadImageUrl` and `downloadGalleryEntry` in `lib/download-utils.ts`.
- `404` covers both a missing row and a row whose content is gone (a dangling pointer into a deleted store, or a storage key with nothing behind it). That is permanent: fall back, don't retry. `500` means the read itself failed.

#### Delete refusal

Every route that deletes a stored file goes through one door, `deleteStoredFile(linkId, { dissociate })` (`lib/files/delete-stored-file.ts`): `DELETE /api/v1/files/[id]`, `/api/v1/images/[id]`, `/api/v1/chat-files/[id]`, `/api/v1/photos/[id]`, `/api/v1/characters/[id]/photos/[linkId]`, `/api/v1/characters/[id]/avatar-rolls/[fileId]`, `DELETE` on `/api/v1/mount-points/[id]/files/[...path]` and `/blobs/[...path]`, and `POST /api/v1/mount-points/[id]?action=delete-file` (the CLI's `stores delete`), which takes `dissociate: true` in its JSON body instead of the query. The door works by link id, so a link with no `files` row deletes like any other. It counts the file's uses (a character's portrait or chat avatar, every message whose `attachments` name it, whoever attached it, and the operator's profile picture) under the link id. A file in use is refused with `400`, `details.code: "FILE_HAS_ASSOCIATIONS"` and `details.associations` (`{ characters: [{ id, name, usage }], messages: [{ chatId, chatName, messageId }] }`, with `profile: true` when it is the profile picture). With `dissociate=true` the door goes ahead: it removes the link where it now is (a moved link included) with its meta, subjects and aliases, drops cached thumbnails, and then takes the file out of those uses (a message that carried it gets a note that its attachment was deleted). A delete that is refused or fails leaves the uses as they were. Content another link still holds stays. A frozen store refuses with `409`. Deletes are permanent. In a folder-backed store a file on disk and an upload with other bytes can have one path: a delete by path (`files/[...path]`, `delete-file`) then removes the file on disk and answers with `uploadKept: true`, and a delete by id or through `/blobs/[...path]` removes the upload and leaves the file. When the file goes, the documents open on it in Document Mode are closed, in every chat, and the Librarian tells those chats (#1151).

On `DELETE /api/v1/files/[id]`, `force=true` also means `dissociate=true`, and for an archive bundle (an id that is no link, alias or stored file) it discards a bundle that still holds the only copy of archived effects (without it, `400 ARCHIVE_BUNDLE_HELD`).

### Notes: groups

#### Group state

- Groups are instance-global (existence check only). `GET /api/v1/groups/[id]?action=get-state` returns the group's own state with no parent tier; the cascade merge happens on the chat.
- The group, project and General (`GET /api/v1/settings/general-state`) state reads also return `unreadable`: `null`, or `{ raw, error }` when the store's `state.json` exists but every reader treats it as `{}` (not valid JSON, or valid JSON that is not an object). `state` is then `{}`; the State dialog shows `raw` and refuses to save until it is edited (#700). A state that cannot be read at all is a `500` (a `503` for a project whose store is unavailable), never an empty `state`.
- In the chat's `GET /api/v1/chats/[id]?action=get-state`, the cascade is chat → project → group → general, narrower tiers winning. The group tier is the union of groups across the chat's active character participants and merges only when exactly one applies: `groupTier.status` is `none`, `single` (merged, `appliedGroupId` set) or `ambiguous` (skipped from the merged view; edit per group). `projectState`, `groupState` and `generalState` are omitted when empty. `PUT ?action=set-state` on the chat replaces only the chat tier. An inherited tier that could not be read is left out like an empty one and named in `unreadableTiers` (`project`, `group`, `general`; the field is left out when all were read).

#### Listing and membership

- `GET /api/v1/groups?characterIds=...` lists only the groups any of those characters belongs to (unreadable ids are ignored); the Scenario Builder uses it for save targets.
- `?action=addMember` refuses archived characters.

#### Scenarios across groups

`GET /api/v1/groups?action=scenarios` is the New Chat dialog's participant-union menu: for every group that any of the given prospective participants belongs to, it returns that group's scenarios grouped under the group's name. It is the one sanctioned exception to a group's per-responding-character isolation: scenarios are a chat-creation menu, not a per-turn access grant, so this route must never feed the per-turn tier resolver. `unread` (`{ tier, ownerId, error }`) names each group whose scenarios could not be read, and each character who could not be, so that `groupScenarios` may be missing theirs. When a character's memberships cannot be read, it is a `503` `READ_FAILED`.

#### Stores and wardrobe

The group wardrobe is read from the group's official store `Wardrobe/` folder; the collection route ensures the store and folder exist first. Linked stores share the project factory (see [projects](#notes-projects)).

### Notes: health

#### Status codes

`200` when start-up has finished and every service is healthy; `503` when any is `degraded` or `unhealthy`, while start-up is still running (also after an unlock), and once start-up has failed. A `503` for start-up carries `startupPhase`, and `errorMessage` when start-up failed. Locked mode answers `423` without touching the database. An instance-lock conflict or a version-guard block answers `409`.

#### Structure check

`services.structure` reports the boot-time structural table check (`lib/startup/verify-structural-tables.ts`). When a mount-index, LLM-logs or `help_doc_chunks` table is damaged or its database is unavailable, it is `degraded` and carries a `problems` array of messages (for example, a missing column). Reads through that table answer empty until it is repaired.

### Notes: help-chats

#### Eligibility and creation

A character is eligible for help chats when it has help tools enabled (`defaultHelpToolsEnabled`) and a tool-capable connection profile. Creating a help chat requires at least one of the chosen characters to have `defaultHelpToolsEnabled: true`.

#### Page context

`PATCH /api/v1/help-chats/[id]?action=update-context` also adds a system message to the chat noting the navigation. `POST /api/v1/help-chats/[id]?action=stop-turn` stops the reply being written as the Console's does; with more than one character, no further one is asked.

#### Streaming

`POST /api/v1/help-chats/[id]/messages` streams stream frames (`lib/chat/stream-frames.ts`): `content`, `status`, `toolsDetected` / `toolResult`, and `done` per character; with more than one character, `turnStart`, `turnComplete` and a closing `chainComplete`. A `done` may carry `endedWithoutReason`, as in the Salon (#1107), but not for a stopped reply.

### Notes: image-profiles

#### Validation

The body is `ImageProfileCreateSchema` (`lib/image-gen/image-profile-input.ts`), strict. `''` clears `apiKeyId` / `baseUrl` (on `PUT`, `null` does too). An unavailable provider is a `400`; an `apiKeyId` that names no key is a `404`, and a key saved for another provider than the profile's (after the write) is a `400` `API key provider does not match profile provider`, as for connection profiles. Names are unique among image profiles, ignoring case and surrounding spaces (`isNameTaken`, backed by `idx_image_profiles_userId_name`): a create or rename onto a taken name is a `409` `An image profile named "<name>" already exists`. A profile may keep its own name in another case. Saving with `isDefault: true` makes it the only default (`makeDefault`).

#### Parameters and LoRAs

- `parameters` is an open bag. Host-owned keys (`size`, `aspectRatio`, `quality`, `style`, `n`, `seed`, `guidanceScale`, `steps`, `negativePrompt`) map to named `ImageGenParams` fields; every other key is forwarded to the plugin as `ImageGenParams.profileParameters`.
- `parameters.loras` is reserved: a list of `{ source, scale, triggerPhrase?, label? }`, validated on `POST` and `PUT` by `ImageLoraSpecSchema` (`lib/schemas/profile.types.ts`). `source` must be non-empty and `scale` a finite number in 0–10; a malformed list is a `400` with the issue under `parameters.loras` and nothing written.
- A list longer than the model's cap is stored as given; `capLoras` (`lib/image-gen/lora-support.ts`) fits it at request time: it leaves out sources of a kind the model does not take (for a model that takes a URL and no repository, also a HuggingFace page that is not the file, and an `http://` address), applies the cap, clamps each `scale` to the model's range, and logs each change. The profile editor marks the same rows through the same `loraStandings` (`lib/image-gen/lora-standing.ts`).

#### Model lists and options

- `GET ?action=list-models` (agent-only; the editor uses `POST /api/v1/models` with `capability: 'image'`, the same provider door): with `apiKeyId`, or with none for a provider whose plugin needs no key, the provider's API is queried and filtered to image-producing models. `source` is `provider` for a live fetch or `builtin` for the plugin's curated list (no key, or the live fetch failed, with the reason in `fetchError`). Only live lists are cached in `provider_models`. `loraSupport` is keyed by model id and lists only models that support adapters (resolved server-side: exact id, then longest-prefix family, then provider constraint); a model absent from it takes no LoRAs.
- `GET ?action=list-providers` (agent-only) answers `{ providers, count }`, each `{ value, label, defaultModels, apiKeyProvider, legacyNames }`: an adapter over the provider catalogue's image providers (`defaultModels` is the catalogue's `imageModels` ids). The editor reads `GET /api/v1/providers?capability=image` instead.
- `GET ?action=options-schema` answers from the plugin's `getImageProviderOptionsSchema` hook (same `ProviderOptionsSchema` type and renderer as the LLM side). `model` matters here, so the editor refetches when the model changes. A provider without the hook answers `optionsSchema: null`; a hook that throws is logged and treated the same way. A field's `appliesToModels` (exact id, `*` glob or family prefix) limits it to those models; a field without it, or any field when the model is unknown, always renders.

#### LoRA metadata lookup

`POST /api/v1/image-profiles?action=lora-metadata` asks HuggingFace (`lib/image-gen/huggingface-lookup.ts`) what it declares about a LoRA source. It is a `POST` because the optional `hfToken` is a credential; the token widens the lookup to private and gated repos and is never logged or echoed.

- `source` is `owner/name` or any `huggingface.co` URL (including a `/resolve/main/...safetensors` link). A weights URL on any other host answers `not-a-repo-id` without a network call.
- Always `200`: `{ ok: true, facts }` or `{ ok: false, reason, repoId, url, detail }`. `reason` is one of `not-a-repo-id`, `missing-or-private`, `not-found`, `rate-limited`, `timeout`, `network`, `http`.
- It renders no compatibility verdict on purpose: matching provider model ids to HuggingFace `base_model` strings is unreliable, and a false "won't work" is worse than none.
- `facts.baseModels` merges `cardData.base_model` with `base_model:adapter:…` tags, card first, deduplicated. `facts.triggerPhrase` is `cardData.instance_prompt`.
- Without a token, HuggingFace answers "no such repo" and "private" identically (`401`), so that case is always `missing-or-private`; `not-found` only appears once a token is sent.

#### Generation

`POST /api/v1/image-profiles/[id]?action=generate` takes `{ prompt, count?, size?, quality?, style?, aspectRatio?, negativePrompt?, chatId?, parameters?, fileForChat?, useScene?, progressId? }`. `parameters` overrides the profile's stored `parameters` for this call only (`null` clears one; `loras`, `model`, `prompt` and `n` are ignored), and never applies to a Concierge understudy. `fileForChat: false` stores the pictures with no chat subject, tags or Lantern notice; `POST /api/v1/chats/[id]?action=keep-generated-images` files the ones the user keeps. `useScene: true` (needs `chatId`) treats the prompt as the brief for a picture built from the chat's scene (`prepareScenePicture`); `{{placeholders}}` in it pin figures. With a `progressId` (a UUID), the stages (`preparing`, `reading-scene`, `expanding`, `crafting`, `painting`, `saving`) are published as `{ kind: 'stage', stage, label, ts }` events, then `done` or `error`, readable at `GET /api/v1/image-profiles?action=generate-progress&id=<progressId>` (SSE, buffered per id, so a reader opened late misses nothing). With a `chatId`, `{{me}}`, `{{I}}` and `{{char}}` are the user's seat in that chat: the first seat the user owns (the one the Generate Image dialog's Quick Insert names), else a seat the user is impersonating; `{{user}}` is then the first seat the model plays. A chat with no such seat has no caller, and those placeholders take the chat's first character (logged at `warn`). Success is `201` `{ success, data, failed, expandedPrompt, metadata }`; `failed` counts the pictures of the answer that came back empty or could not be stored (`data` holds the others), `expandedPrompt` is the prompt sent (expanded, or crafted from the scene) and `metadata` adds `profileName` (the profile that answered), `durationMs` and, after a reroute, `routeTrail`. A failed or refused generation is a `400` with the image tool's sentence (for a provider failure, `Image generation failed: <the provider's reason>`) in `error`, its code (`PROVIDER_ERROR`, `NO_PICTURES` when the provider answered with none, `STORAGE_ERROR`, `NO_PROMPT`, `NO_SCENE`, `UNKNOWN_ERROR` and the like) in `code`, and beside them `provider`, `model`, `profileName` and `failure`: `{ stage, kind, summary, detail?, durationMs, profilesTried }` (`ImageGenerationFailure`, `lib/image-gen/generation-record.ts`). `kind` is one of `timeout`, `unreachable`, `refused`, `rejected-request`, `bad-key`, `rate-limited`, `provider-error`, `no-key`, `profile-unavailable`, `invalid-request`, `no-prompt`, `storage`, `unknown`.

### Notes: images

#### Upload or import

`POST /api/v1/images` takes either `multipart/form-data` with `file` and an optional `tags` JSON string, or a JSON body with `url` (and optional `tags`) to import from a URL. A picture it will not take (a type other than JPEG, PNG, GIF, WebP, AVIF or SVG, over 10 MB, or an address that cannot be reached or answers with an error) is a `400` with the reason (`ImageRefusedError`, `lib/images.ts`); a failure to store the picture is a `500`.

#### Generation

In `POST /api/v1/images?action=generate`, `profileId` names an image profile (from 4.17; before, it named a connection profile, whose text model was sent to the image provider). Its key comes through `resolveProfileApiKey`, so a provider that needs no key draws with `''`; a profile that needs a key and has none is a `400`, and so is a connection profile's id (the message says it is not an image profile) or an id that names no profile. The Concierge's pre-flight reroutes (an Unmoderated chat named by `chatId`, a prompt the pre-screen flags) and the post-hoc failover go to the uncensored image desk, as the other image-profile paths do. `options.orientation` (`portrait` | `landscape` | `square`) asks for a shape rather than a size; `buildImageGenParams` (`lib/image-gen/params-builder.ts`) maps it onto the provider's own mechanism, and it outranks `size` and `aspectRatio`. The avatar picker sends `portrait`. The answer is `{ data, metadata }`, where `metadata` names the prompt, provider, model and count. When the provider fails or refuses and the Concierge paints nothing instead, the answer is `502` `Image generation failed: <the provider's reason>`.

#### Ids

Every image this resource answers is named by its link id and read from the link and its meta, never a `files` row (from 4.18): `GET /api/v1/images` lists every live link whose meta says `IMAGE`, with `id` and `fileId` both the link id, tags from the meta and `_count` counting references to the link; a picture whose bytes are gone is not listed. `POST` (upload, import and `?action=generate`) answers link ids and writes no row; an upload of bytes already stored with meta anywhere answers that stored file. `GET /api/v1/images/[id]` answers `id`, `linkId` and `fileId` as the link id; a retired `files.id` whose bytes are gone is a `404`. `[id]` accepts a link id, or an old `files.id` through its alias (see [Notes: files](#notes-files)). The tag actions edit the meta's tags and take a link id only (a retired `files.id` is a `404` from 4.19); a stored file with no meta is a `404`. `DELETE` goes through the delete door (see [Delete refusal](#delete-refusal)), which counts a picture's uses. `GET /api/v1/images` is agent-only from 4.18: the avatar pickers browse the Library's views instead.

#### Album link ids

`GET /api/v1/images/[id]` also accepts the link id of a picture with no meta (an album copy kept before 4.18). It then answers a slim record (`id`, `linkId`, `filename`, `mimeType` and `characterGalleryLinks` as `{ characterId, characterName, linkId }`) so the image viewer can open it. A link that is not an image is a `404`. `DELETE /api/v1/images/[id]` with such a link id deletes the picture through the delete door like any other (from 4.18; before, it answered `409` `ALBUM_PICTURE`).

### Notes: inventory

Routes: [`inventory`](#inventory). One `.json` file per object under a tier's `Inventory/` folder; four tiers, one factory (`lib/inventory/routes/inventory-route-factory.ts`) sharing the wardrobe's folder preamble and folder rules.

#### Resolved objects

Every object on the wire is resolved: an instance carries its archetype's fields where it does not override them, plus `overriddenFields`, `parentMissing`, `parentName` and `origin`. On an instance `PUT`, a field set to `null` overrides the archetype with "none"; `clear-override` makes the named fields inherit again; `detach` bakes the resolved values in and drops `parentId`. 404s name the tier: `Inventory object`, `Group inventory object`, `Project inventory object`, `General inventory object`.

#### Refusal codes

Refusals answer 409 (or 400) with `details.code`: `ARCHETYPE_IN_USE` (with `dependents`, `holders`), `ARCHIVED_DEPENDENTS` (with `characters`), `NOT_COPYABLE`, `CAP_EXCEEDED` (with `itemId`, `itemName`, `cap`), `INVALID_PARENT`, `KIT_NESTING`, `KIT_STRANDED` (a move that would leave kits naming an object they can no longer reach; with `itemId`, `kits`), `NOT_EQUIPPABLE`, `NOT_GIVABLE`, and the 400s `INVALID_SHAPE`, `NOT_A_PARTICIPANT`, `INVALID_SVG`. A write to an archived character's vault is 409.

#### Writes

- `POST` creates a standalone object, archetype or kit. A kit's members must resolve from this tier and cannot be kits. `svg` is sanitized (16 KB max).
- `?action=instantiate` makes a sparse instance of a reachable archetype. `?action=duplicate` copies beside the original, titled "(copy)" and keeping its name; `NOT_COPYABLE` when `canCopy` is false. `copy-items` refuses any object with `canCopy: false`.
- `PUT` with `archived: true` also puts the object down in every chat that carries it (`dropCarriedByEveryone`), so a restore does not re-equip it. `imageFileId` must be one of the object's own pictures.
- `DELETE` of an object, and a move of one, is a 409 `ID_SHARED` while another file in the same store carries its id; `error` names the files, and nothing is changed. The Wardrobe, the Atlas and the Disguises answer the same.
- `DELETE` of an archetype with dependents is `ARCHETYPE_IN_USE` unless `force=true`, which bakes every instance and then deletes it. When it cannot be deleted, or was edited meanwhile (409 `CHANGED_MEANWHILE`), the instances are linked to it again (refused with `ARCHIVED_DEPENDENTS` while an archived character holds one). A deleted object leaves its tier's kits. Answers `{ success, detached }`.

#### Transfers between tiers

`POST /api/v1/inventory?action=move-to-tier` / `?action=copy-to-tier` take `{ itemId, from: { scope, id }, to: { scope, id } }`. A move keeps the id (equipped sets and kits still name it); a copy mints one and is refused when the resolved `canCopy` is false. The folder path is kept and pictures travel. A move beaten to the source by another move is taken back and answered 409 `code: 'MOVED_ELSEWHERE'`, and so is one whose item was edited at the source meanwhile (`CHANGED_MEANWHILE`).

#### Pictures

`/api/v1/inventory/[itemId]/images` is the wardrobe images route over `Inventory/images/<itemId>/`, without `link-image`. An instance with no pictures of its own lists its archetype's (`inherited: true`), and `save-to-store` can file those too. `generate` draws `imageDescription ?? description ?? name`; log type `INVENTORY_ITEM_IMAGE`.

### Notes: llm-logs

#### Paging

- `limit` defaults to 50 (max 100); with `includeMessages=true` the default and max are 500. A missing, non-numeric or non-positive `limit` is the default; a bad `offset` is 0.
- Every listing is newest first. All but the `messageId` one page in SQL, logs of the same instant go by `id`, and `total` counts every matching row; an `offset` past the end answers no rows and the same `total`. The `messageId` listing loads its whole set and pages it in memory; `total` is that set's size.
- `chatId` with `includeMessages=true` lists the logs written with that `chatId` and those tied only to one of the chat's messages. It is a 500 when the message ids, the page or the count cannot be read, never a shorter list.
- `standalone=true` lists logs with no message, chat or character association.

### Notes: memories

Routes: [`memories`](#memories). Rules: [memory.md](rules/memory.md).

#### Listing

- `GET /api/v1/memories` needs `characterId` or `chatId`; without either it is a 400. With `characterId`, `sortBy` is one of `createdAt` (default), `updatedAt`, `importance`, `reinforcedImportance`, `reinforcementCount`, `lastAccessedAt`, `occurredAt`; an unknown value is a 400. An unknown `tier` is ignored (omitted lists both). Without `limit` every match is returned and `offset` is ignored; `totalCount` is always the number of matches.
- Rows carry `tier` (`hot` / `cold`), `supersededById` (the digest that replaced an archived row), `consolidatedFrom` and `consolidatedAt`.
- Reading a memory (GET or `?action=search`) never stamps `lastAccessedAt`; only delivery to a model does. Search includes cold rows.

#### Creating and editing

- `POST /api/v1/memories` always goes through the memory gate (`admitCandidate`, `lib/memory/admission`) and stores `source: 'MANUAL'`, `witnessedContext: 'manual'`; a client-sent `source` or `skipGate` is ignored. Blank `content` or `summary` (after trimming) is a 400. `projectId` defaults to the chat's project; an unknown `projectId` or `chatId` is a 404.
- It answers 201 `{ memory, action }` when a row was inserted (`insert` or `insert-linked`), and 200 with the existing row when admission folded the write in (`reinforce`, `absorb`, `promote-and-reinforce`). A hand-written memory never folds into an `AUTO` row; it is inserted and linked instead. Folded into a `MANUAL` row or digest, it raises that row's `importance` when higher. 502 when the embedding could not be generated; 409 when the character is archived (admission refuses it, `holder-archived`), and nothing is written.
- `PUT /api/v1/memories/[id]` goes through `updateMemory` (`lib/memory/admission/update-memory.ts`): a text change re-embeds before the write (502 and no change if that fails; 409 and no change if the memory's text kept changing while it was being embedded, #1076); an optional `loaded` object holds the values the caller had read, exactly as read, in the fields it changes (`content`, `summary`, `keywords`, `importance`, `keystone`), and if one of those fields has been changed since to something other than what the edit sets, the answer is 409 naming the fields and nothing is written (#1095); without `loaded`, the edit wins on the same field; `importance` recomputes `reinforcedImportance`; `relatedMemoryIds` must name memories of the same character (else 400) and is written on both sides; the character's frozen archive is invalidated; editing a hot digest rewrites its `Commonplace/` mirror file.

#### Maintenance

- `?action=maintain` runs one `MEMORY_MAINTENANCE` per character, phases always in the order `fold-near-duplicates` → `consolidate` → `demote` → `retire` → `mirror`. Naming `consolidate` brings `mirror` (`withImpliedPhases`). Phases a manual request names run regardless of the enable switches and per-phase toggles (recorded as `exemptPhases`); scheduled or watermark phases obey them, even when merged into the same waiting job. `retire` always needs `coldRetentionDays`. Omitted `characterId` means every character; a field it does not know, in `settings` too, is a `400`.
- `dryRun: true` runs in-process and writes nothing (`maxClustersPerRun` default 10, at most 40; 120 s budget); with `characterId` it answers `{ report }`, without it `{ reports }` (one per live character) and is allowed only when no phase calls a model (no `consolidate`, else 400). Otherwise it enqueues one job per character, deduped: a waiting job widens to the phases asked for; a running job never absorbs a request, so a new one waits. Answers `{ jobId, jobIds }`.
- `settings.consolidation` is a patch over the stored knobs; its `clusterThreshold` applies to dry and real runs.
- `?action=repair` (`repairMemoryGraph`, `lib/memory/repair.ts`; behind `quilltap memories validate --repair`) finds links to missing rows in `relatedMemoryIds`, `consolidatedFrom` and `supersededById`, and rows with no embedding. A live run scrubs the links (`scrubDanglingMemoryLinks`), retires a digest whose members are all gone, and queues up to 2,000 `EMBEDDING_GENERATE` jobs (rows with a pending job are skipped). Omitted `characterId` means every memory in the instance; a field it does not know is a `400`. A failed scan is a 500, never an empty report.
- `?action=maintenance-status` reads a ledger kept in server memory, seeded once per process from recent `MEMORY_MAINTENANCE` job rows.
- `?action=character-memory-counts` sorts by `demotable` descending. `demotable` is hot AUTO rows, the only number the cap is measured against; `protected` (hot MANUAL rows and digests) never counts.

#### Embeddings and the index

- `PUT ?action=embeddings` drops the in-process vector cache and reloads it from the memory rows (`memories.embedding` and `memories.tier`), so cold rows stay out of hot-only recall. `failed` counts memories with no embedding.
- `GET ?action=backfill-embeddings`: `remaining` counts memories with no embedding; `inFlight` counts PENDING/PROCESSING `EMBEDDING_GENERATE` jobs with `entityType: 'MEMORY'`.
- `?action=anchor-gate-probe` is a measurement-only developer tool (`quilltap dev anchor-probe`). It writes nothing and costs up to about 7 embedding calls per sampled row.

#### Regenerate all

`POST ?action=regenerate-all` first reads the five memory settings and the preferences that choose the model, as every job of the sweep will. It then chooses the profiles that the job payload carries: the default cheap profile, else the default profile, else the first, and the uncensored one for Unmoderated chats. With no connection profile it answers a 400, with a damaged memory, Cheap LLM or Concierge setting a 409, and if the settings or the profiles cannot be read, a 503; in each case no job is deleted. Only then does it delete every unfinished `MEMORY_REGENERATE_ALL`, `MEMORY_REGENERATE_CHAT` and `MEMORY_EXTRACTION` job, the ones waiting for a retry and the paused ones included (a scene close's own extraction jobs, `pass: 'scene-close'`, are left) and enqueue a fresh fan-out.

#### Settings actions

Every `*-config` POST is a patch validated by the settings façade's own schema (`patchSchemaOf`): an omitted field keeps its stored value. In `maintenance-config`, `phases` takes the switches that change and `perCharacterCapOverrides` the characters that change: a cap to set, `null` to take that character's away; the others keep theirs. All are instance-wide. Memory caps (`perCharacterCap`, overrides, `maintain`'s `settings.cap`) are integers 100–100,000. In `consolidation-config`, `tfidfClusterThreshold` replaces `clusterThreshold` when the default embedding profile is BUILTIN, and `coldRetentionDays: null` never deletes cold rows.

A `*-config` GET answers `503` (`READ_FAILED`) when the setting cannot be read, never the defaults. When the stored value is damaged, it answers in `settings` what a save would keep of it, with `damaged: true` beside `settings`; the field is left out otherwise. A POST of `{}` then stores what is shown.

### Notes: messages

Routes: [`messages`](#messages).

#### Transcript

`GET /api/v1/messages?action=transcript` is the Salon's authoritative transcript read, the same projection embedded in `GET /api/v1/chats/[id]` (attachments resolved, simple messages pre-rendered to HTML, off-scene author cards), built by `lib/chat/transcript-projection.ts`. A realtime `chats` or `chatRuns` hint for the chat drives it, and so does any `chatLists` hint, which is how a rename made elsewhere is announced. When `knownVersion` still matches the chat's `transcriptVersion` the answer is only `{ unchanged: true, version, runOpen, title }`; otherwise it is `{ unchanged: false, version, runOpen, title, messages, offSceneCharacters, count }`. The unchanged answer carries `title` because a retitle does not move `transcriptVersion` (#1040).

#### Sending and the stream

- Attachments go in `linkIds`, each a stored file's link id (the composer's upload answers one). An id that names no link is a 400 naming `linkIds`; the retired `fileIds` field is a 400 naming it. `content` may be empty when `linkIds` names a file: the USER message is stored with empty content and its attachments (#1094). A send with only `pendingToolResults` stores no USER message.
- `isEstablishedFact: true` posts the operator's line as an established fact: stored on the USER row as `chat_messages.isEstablishedFact` and framed for every model at read time by `lib/chat/established-fact.ts`. It is a 400 with non-empty `targetParticipantIds` (a fact is public) or empty `content`.
- The reply is SSE. Each `data:` line is one Salon stream frame, a union on `kind` defined and validated in `lib/chat/stream-frames.ts` (clients parse through `parseFrame`). Keep-alives are SSE comments (`: keep-alive`). A short turn looks like:

```
data: {"kind":"turnStart","participantId":"participant-uuid","characterName":"Alice","chainDepth":0}

data: {"kind":"content","text":"I"}

data: {"kind":"content","text":"'m doing well"}

data: {"kind":"done","outcome":"finished","messageId":"msg-uuid","participantId":"participant-uuid","usage":{},"toolsExecuted":false}

data: {"kind":"chainComplete","reason":"user_turn","nextSpeakerId":null,"chainDepth":0}
```

- `content` is a delta (append); `reasoning` is cumulative (replace) and display-only. `done` closes one turn with `outcome` `finished`, `skipped` (a pass), `yielded` (to the raised hand), `stopped` (hard stop before prose) or `empty` (with `emptyResponseReason`). `endedWithoutReason: true` on a `finished` one means the reply is saved but may have been cut off: its provider always gives a finish reason (OpenRouter, llama.cpp) and gave none (#1091). `chainComplete` ends the stream; when a failed chained turn is why (`reason: 'error'`, `paused: true`), its `failure` holds `characterName` and `reason`. `error` means the turn failed after the stream opened (`userMessagePersisted`, `pendingToolResultsPersisted` say what was kept). On an opening (`opening: true`), `error` may also report a greeting that failed; it is sent after the chat is recorded as opened and is followed by `chainComplete`. `posted` delivers a message the server already saved mid-turn (`what`: `carinaAnswer`, `hostAnnouncement` or `pascalResult`); a `carinaAnswer` may carry `endedWithoutReason: true`, as on `done` (#1107). Other kinds: `status`, `fileProcessing`, `toolsDetected`, `toolResult`, `turnComplete`, `pendingExternalTurn` (Courier placeholder), `storytellerRound` / `storytellerBid` / `roundOpen`, `handAsked` / `handAnswered`, `confirmationResult`, `greenRoom` (a chat's opening narration), `swipeDone` (swipe streams only) and `agentResult` (one-shot agent runs, never a Salon turn; it carries `endedWithoutReason: true`, as on `done`, when the draft may be missing its ending, #1112). Any frame may carry `seat: { participantId, concurrent: true }` for a Storyteller all-at-once turn.

#### Swipes

`POST /api/v1/messages/[id]?action=swipe` with `swipeIndex` switches the group to that existing variant; without it, it generates a new one (201 `{ message }`). With `stream=1` (generating only) it streams `status` (stages `gathering`, `sending`, `regenerating`, `saving`), `content` deltas, cumulative `reasoning`, and finally `swipeDone` with the persisted swipe (and `endedWithoutReason`, as on `done`), or `error`. A failure before the stream opens (unknown, non-assistant or Staff message) is an ordinary JSON error, so check `res.ok` before reading the body as a stream. So is the 409 `RUN_OPEN` for a chat where a run is open, an opening included. **A 200 with JSON is the question about the turn's memories**, with or without `stream=1`: the body and the parameters (`memoryAction`, `skipConfirmation`, `warnedOf`) are those of `DELETE /api/v1/messages/[id]` below, and nothing was generated. Check the content type before reading a stream. It is asked when the turn has memories and no `memoryAction` is given, or when one that removes them is not covered by the stored `onSwipeRegenerate` with `onSwipeRegenerateCoversTurn: true`; an answer with `skipConfirmation=true` is asked again when `warnedOf` is exceeded. `DELETE_MEMORIES` and `REGENERATE_MEMORIES` do the same here: once the new version is filed, the turn's memories are retired and one `MEMORY_EXTRACTION` reads the turn again; with no profile for that they stay. `KEEP_MEMORIES` leaves them and reads nothing. Memories written by hand are not counted and stay, `rereadable` is always true, and a turn with no memories asks nothing and is read again. `swipeDone` has `memoryTrouble`, `not-removed` or `not-reread`, when that part failed. A regeneration is itself a run: `runOpen` reports it and `stop-turn` ends it. A stopped one files nothing and closes with `error`, `errorType: 'stopped'`.

#### Editing and deleting

- `GET /api/v1/messages/[id]?action=edit-impact` (`assessMessageEditImpact`, `lib/services/chat-message/message-edit-impact.ts`): `laterLlmCalls` counts the chat's `llm_logs` rows after the message, less its own and its swipe siblings' rows; `laterCharacterLines` is the signal when logging is off; `seenByLlm` is true when either is non-zero. `memorySource` is `turn`, `carina`, `established-fact` or null. `canRegenerateMemories` needs memories and an extraction profile (`resolveChatExtractionProfileId`; an established fact needs none).
- `PUT /api/v1/messages/[id]` edits any message, including Staff rows, and clears `opaqueContent` so opaque chats send the edited text. `regenerateMemories: true` retires the memories the old text formed (`retireMemories`, reason `message-edit`) and enqueues the source's job (`MEMORY_EXTRACTION` with `backfill: true`, `CARINA_MEMORY_EXTRACTION` or `ESTABLISHED_FACT_MEMORIES`); nothing is retired when no profile is available. Answers `{ message, memoriesRetired, memoryJobId, memoryRegenerateFailed }`.
- `DELETE /api/v1/messages/[id]` deletes the message, or its whole swipe group. Unless `skipConfirmation=true` says that the person was asked, it deletes nothing and answers `{ requiresConfirmation: true, memoryCount, memoryCountBeyondLine, savedAction, memorySource, rereadable, messageIds, isSwipeGroup }` in two cases: no `memoryAction` is given and the turn has memories, or `memoryAction` (then taken for a saved choice, and answered back as `savedAction`) would remove memories tied to other messages of the turn and is not covered by the stored setting. It is covered when `memoryCascadePreferences` holds that very action in `onMessageDelete` with `onMessageDeleteCoversTurn: true`, the mark that the person who saved it was told that it takes the whole turn's; then it acts at once. The server reads the setting itself. `memoryCountBeyondLine` is how many memories belong to other messages. `KEEP_MEMORIES` never asks. `REGENERATE_MEMORIES` does not ask when something of the turn is left but cannot be read again (no profile, or a damaged memory setting), since the memories stay then; it does ask when nothing of the turn is left to read, since the memories go then. Send the person's answer as `memoryAction` with `skipConfirmation=true` and `warnedOf`, the `memoryCountBeyondLine` they were shown. When more memories of other messages would go by now, nothing is deleted and the question comes back with the new numbers and `savedAction` null; when as many or fewer would, it acts. Without `warnedOf`, `skipConfirmation=true` acts whatever the number is. `skipConfirmation=true` without `memoryAction` deletes the message and keeps every memory. A `warnedOf` that is not a whole number is a `400`. `memoryCount` is the whole turn's (`memoriesOfLines`), without keystones, automatic episodes, marked fold memories and the memories of a closed scene, which always stay; `memorySource` is as in `edit-impact`; `rereadable` is false when nothing extraction reads would be left of the turn. A blank reply, a silent line and a tool row fed no memories, so for one only what is stamped with that very message counts, usually nothing; the message that opened the turn counts the whole turn's even when it is blank. `memoryAction` is `KEEP_MEMORIES`, `DELETE_MEMORIES` (retire the counted ones, reason `message-cascade`) or `REGENERATE_MEMORIES` (retire them and enqueue one `MEMORY_EXTRACTION` that reads what is left of the turn; when the message opened the turn, only the lines that join the turn before). The message goes first: a delete that fails is a `500` with the message and the memories as they were, and a message that is not there, or went meanwhile, is a `404`. Then it answers `{ success: true, memoriesDeleted, memoryJobId, memoryDeleteFailed, memoryRegenerateFailed }`. `memoryDeleteFailed` means the message is gone but memories that were to go could not be removed, and some or all may still be there. `memoryRegenerateFailed` means a reread was asked for and none is coming: with no profile, or a damaged memory setting, the old memories stay on purpose (`memoriesDeleted` 0, `memoryDeleteFailed` false); a failed removal sets both. When nothing of the turn is left to read, the memories go, `memoryJobId` is null and nothing failed.

### Notes: models

#### Model lists and probes (the provider door)

`POST /api/v1/models` and `POST /api/v1/models?action=probe` are the one door the app uses to list a provider's models and to probe it, for every kind of profile (`lib/plugins/provider-door.ts`). `capability` is `chat` (the default), `image` or `embedding`. Every list and probe resolves its target through `resolveProviderTarget` (`lib/plugins/provider-target.ts`), which also serves the model-management actions: `provider` matches case-insensitively; an `apiKeyId` that names no stored key is a `404`; a stored key saved for another provider (a legacy name of the same plugin counts as the same provider) is a `400` `API key provider does not match the requested provider`, and nothing is sent.

- **Lists.** A chat list answers `{ provider, models, modelsWithInfo, count }` as it always has: a provider that requires a base URL or key answers `400` when it is missing, and the list is cached in `provider_models` (`modelType: 'chat'`, with the base URL). An image or embedding list adds `source` (`provider` when the provider answered, `builtin` for the plugin's own list) and, when asking the provider failed, `fetchError`; an image list adds `supportedModels` and `loraSupport`. `source` in the body chooses: `builtin` never asks the provider; `provider` (embedding) asks the provider alone, a failure being a `500`; `auto` (the default) asks when it can and falls back to the plugin's list (for embeddings, also when the provider lists no models). An image list asks live with a stored key, or with none for a provider whose plugin needs none, and caches only a live list (`'image'`); an embedding list caches only the plugin's declared list (`'embedding'`). In a chat list's `modelsWithInfo`, `supportsThinking` and `thinksByDefault` come from the plugin's static `getModelInfo()` catalogue and are absent for models it does not list. `supportsThinking` is a capability; `thinksByDefault` means the model reasons even when the profile never asked, which the profile editor uses to warn about `multiCharacterPrefill`.
- **Saved models.** `GET /api/v1/models` answers the models saved in `provider_models`. A saved list replaces the one before it for the same provider, `modelType` and base URL, so a model the provider no longer lists is removed; an empty list removes nothing (#1086). Rows are not kept per key: the last list saved stands.
- **Probes.** Chat without `modelName` checks the key and address (`testProviderConnection`); chat with `modelName` sends one short test message (`parameters` carries `temperature`, `max_tokens`, default 50, and `top_p`); image lists the provider's models with the key (a provider that needs a key is refused without one); embedding embeds one short text with `modelName` and `dimensions` (the built-in embedder answers that it needs no connection). `apiKey` is a key that has not been stored (the setup wizard tests before it saves): it is used instead of `apiKeyId`, never stored, logged or echoed. A refused request (the target refusals above, a missing required key or base URL, a provider that is not available) is a 4xx `{ error }`. A provider that was asked answers `200` with `{ ok, capability, provider }` and either the line to show (`message`, with `modelName` and `responsePreview` for a test message, `modelCount` for an image key, `dimensions` for an embedding) or `error`.
- **The older actions** — connection-profile `?action=test-connection` and `?action=test-message`, image-profile `?action=list-models` and `?action=validate-key`, embedding-profile `?action=list-models`, `?action=fetch-models` and `?action=test` — are agent-only adapters over the same door. Each keeps its own response bodies; each refuses a stored key saved for another provider with the status and sentence above (`validate-key` as `{ valid: false, message }`, `test-connection` as `{ valid: false, provider, error }`). `validate-key` answers an `apiKeyId` that names no stored key with `404` `{ error: 'API key not found' }` (#557); a key the provider rejects is still `200` `{ valid: false, message }`.

#### Server model management

- The `server-state`, `load`, `unload`, `download` and `remove` actions only work for a provider with `managesModels` in `GET /api/v1/providers` (llama.cpp in router mode); any other provider is a `400`. An unreachable server, or a refusal from it, is a `400` carrying its message.
- `server-state` model `status` is one of `downloading`, `incomplete` (paused download), `unloaded`, `loading`, `loaded`, `sleeping`, `unknown`. A server that cannot manage models answers `manageable: false` with a `reason` and no models.
- `download` takes a Hugging Face name (`user/model` or `user/model:quant`) and returns once the server accepts it; poll `server-state` for progress. `unload` on a downloading model pauses it; `download` on an `incomplete` one resumes it.

### Notes: mount-points

Routes: [`mount-points`](#mount-points). Store kinds: `filesystem` (a host directory with a watcher), `obsidian` (a filesystem store that skips `.obsidian/` and `.trash/` by default) and `database` (bytes live in `quilltap-mount-index.db`; no `basePath`). `storeType` is `documents` or `character` (a character's vault).

#### Listing and the Uploads store

`GET /api/v1/mount-points` marks exactly one row `isUploadsStore: true`, the Quilltap Uploads store (`instance_settings.userUploadsMountPointId`), or none if it was never provisioned. Clients find that store by this flag, never by name. Each row also has `mayDeconvert`: `true` for a database store that `deconvert` accepts by its owner, `false` for a folder store and for one that must stay in the database (a character's vault, a project's or group's own store, and the stores every instance has: Quilltap General, Quilltap Uploads and Lantern Backgrounds). It is absent when the owners could not be read. `strandedInFolder` is `true` for one of those three that an earlier version moved out to a folder, where Quilltap does not use it; `convert` brings it back. It is absent when the pointers could not be read. `ownerArchived` is `true` for the vault of an archived character, which takes nothing new: a write, an upload, a new folder, or a file moved, copied or linked in is a `409` with `storeShut: true`, and a delete or a move out goes on. It is absent when the characters could not be read. `GET /api/v1/mount-points/[id]` answers all three too, and its `capabilities` follow them. `mayDeconvert` says nothing about a scan or conversion in progress; `capabilities.canConvert` does.

#### Stray files

- `GET /api/v1/mount-points?action=stray-files` counts the files lying loose in the instance's `files/` directory, read from the directory itself (no row describes them). It changes nothing. Not counted: what the `files/` scanner skips (`_thumbnails/`, the store migrations' `*_archive` directories and their `_vN` second passes, hidden files, `.meta.json` sidecars), an archive bundle directory (`files/<uuid>/` holding `character-archive.qtap` or `bundle.json`), and the legacy `files/<projectId>/` directory of a project that names no official store (the doc tools still use it as the project's files). `strayCount = duplicateCount + uniqueCount`. A duplicate has exactly the bytes (the same SHA-256) of content a document store holds, or of another stray earlier in path order; a unique one is held nowhere else. A picture's original is not a duplicate of the WebP a store made from it. `totalSize` and `uniqueSize` are byte counts. Until the start-up filing (`settleLegacyFileReferences`, instance setting `fileReferenceRetarget`) has finished, the answer is all zeros with `waitingForStartupFiling: true` (else `false`) and the directory is not read. A file is hashed only when its size matches some stored content's or another stray's, and its hash is cached by path, size and modification time. Rules: `lib/files/stray-files.ts`.
- `POST /api/v1/mount-points?action=settle-stray-files` deletes duplicates in either mode. With `mode: "file"`, each unique stray is written into the Uploads store under `recovered/` (meta: category `IMAGE` or `DOCUMENT` by type, source `UPLOADED`), then the loose file is removed. With `mode: "discard"`, the loose file is deleted. A file saved again after it was checked or read is not removed, nor is a duplicate whose original was changed or removed meanwhile: each is one of the `errors`, and the next survey counts it again (under `mode: "file"` the earlier bytes may be in `recovered/` by then). Until the start-up filing has finished it touches nothing and answers 409. The answer adds `mode`, `filed`, `discarded` and `errors` (one `"<path under files/>: <reason>"` per failed file; the rest still settle) to the survey's counts.

#### Searching

- `GET /api/v1/mount-points?action=search-files` matches a case-insensitive substring of the file name or relative path; it never searches content. `limit` is 1–50 (default 20); a missing `q` or out-of-range `limit` is a `400`. Every store that may be read is searched, frozen ones and character vaults included, except archived characters' vaults (if those can't be told apart, no vault is searched, and the answer has `vaultsUnread: true`). `unreadStores` counts the stores left out because their rows could not be read; it is absent when there are none. Documents marked `character_read: false` are listed. Results rank exact name, then name prefix, then name substring, then path substring, with ties to the shorter path and then alphabetically; `limit` applies after ranking. Each result's `uri` follows `docStoreUriFor` (the store name, or its UUID when the name is ambiguous or reserved), and the composer writes it as `#[relativePath](uri)`. Search: `lib/mount-index/document-file-search.ts`.
- `POST /api/v1/mount-points?action=semantic-search` embeds the query with the default embedding profile at interactive priority; an embedding failure is `400` with `code: "EMBEDDING_FAILED"`. `top` defaults to 20 (max 500) and `threshold` to 0.5. It is the operator's search, and still leaves out every document that is closed to embedding (`embed: false`, and `character_read: false`, which closes that too), whatever vectors it has; `?action=search-files` and a text search find those. With neither `mountPointIds` nor `projectId` it covers the stores that `?action=search-files` does, and has the same `unreadStores` and `vaultsUnread` when some could not be read.

#### Store administration and refusal codes

Create, `PATCH`, `scan`, `convert` and `deconvert` go through `lib/mount-index/store-admin.ts`. Operator-actionable refusals are answered `{ error, code }` by `storeAdminFailure` (`lib/api/store-admin-failure.ts`):

| `code` | Status | Meaning |
|---|---|---|
| `NOT_FOUND` | `404` | No such store |
| `INVALID` | `400` | The request cannot apply to this store (wrong storage kind, bad target path) |
| `CONFLICT` | `409` | The store's state forbids it now (name taken, conversion or scan in progress, a live character vault, or a `deconvert` of a store that must stay in the database) |
| `UNAVAILABLE` | `409` | The store's folder cannot be reached |
| `INCOMPLETE` | `500` | Valid, but not carried out in full; nothing was changed |

- Create: `basePath` is required for `filesystem` and `obsidian`, ignored for `database`. The answer may carry `warning` when `basePath` is not reachable now. Watchers attach asynchronously. A character-scoped database store gets a preset folder layout. When a read that it needs fails, it is a `503` `READ_FAILED`.
- `PATCH /api/v1/mount-points/[id]`: `mountType` cannot cross between `database` and a folder type (`409 CONFLICT`; use `convert` / `deconvert`). `filesystem` ↔ `obsidian` is allowed. Flipping a database store's `storeType` to `character` scaffolds missing preset folders. A new `name` must be free case-insensitively (`409`), and a live character vault cannot be renamed here (rename the character). When whose store it is cannot be read, a rename or a change of type is a `503` `READ_FAILED` and changes nothing. A rename keeps the old name in `formerNames` (read-only) so addresses written under it still resolve until another store takes the name, and publishes a `mountPoints` realtime hint.
- `DELETE /api/v1/mount-points/[id]` detaches the watcher and deletes chunks, files, database documents and blobs, and project links. It is refused (`409 CONFLICT`) while a conversion or scan holds the store (checked again inside the deleting transaction) and for a live character vault. When whose store it is cannot be read, it is a `503` `READ_FAILED` and nothing is deleted. Deleting Quilltap General, Quilltap Uploads or Lantern Backgrounds makes that store again at once, empty and with a new id. If that fails, the store is still deleted and the answer has a `warning` that says so.

#### Capabilities and the write guard

**`enabled` is the inverse of what a person sees as Frozen.** A store with `enabled: false` is frozen: it is read, listed and searched like any other, nothing is written into it, and it is neither scanned nor embedded. Two kinds of store have `enabled: false` and are out of sight of every reader (`storeOutOfSight`, `lib/mount-index/capabilities.ts`): one that an import is still building (`conversionStatus` is set too), and a folder store that no scan has finished (`lastScannedAt` is null), because an import or a backup may name any folder. Of the second kind the database's own uploads are served to a person's own view (`GET …/blobs/<path>`, `…/files/<path>`, `GET /api/v1/files/<id>` and its thumbnail, `GET …/qtap-target`, an export), and nothing of it goes to a chat or a model; any other read of its bytes is a `409` or a `404`. Nothing under its folder is opened, listed or looked at, so no answer depends on what the folder holds, and its file listing holds only what the index has. The one exception is a change to a file that has other names on disk: they are looked for in every folder store, and the `409` names the store and no path in it. A store that is frozen during its first scan gets no `lastScannedAt`. Creating a folder store and unfreezing one start a scan behind the answer. `PATCH` with `enabled: false` is a `409` for Quilltap General, Quilltap Uploads and Lantern Backgrounds; `builtIn: true` marks those in the list and the single answer, and is absent when the pointers could not be read.

`GET /api/v1/mount-points/[id]` returns a computed, unpersisted `capabilities` block (`canWrite`, `canDelete`, `canCreateFolder`, `canMoveIn`, `canMoveOut`, `canConvert`) from `deriveMountCapabilities` (`lib/mount-index/capabilities.ts`). A store is quiescent when it is not frozen and not mid-conversion; mutating flags need quiescence, and `canConvert` also needs no scan running. UIs gate their verbs on this block. The server enforces the same flags (`assertStoreWritable`): any route that writes, deletes, makes or moves a folder, or moves, copies or links a file into a store answers `409 CONFLICT` and changes nothing when the flag is false, with an `error` naming the store and the reason. A move or hard link is also refused when the source store is in that state; a copy out of it is allowed. Reads are never refused by these flags.

#### Scan

`POST /api/v1/mount-points/[id]?action=scan` is `409 CONFLICT` for a store that is frozen, and `503` `READ_FAILED` when a read that it needs fails. It queues embedding jobs for the store's chunks that have no vector. When the files were indexed and those jobs could not be queued, the answer is still a success, with `embeddingJobsEnqueued: 0` and a `warning`. `scanResult` also reports `filesInCloud` (files left unread because a cloud-sync provider evicted them) and `foldersPruned`. An unreadable `basePath` is never treated as empty: the scan is refused `409 UNAVAILABLE`, `scanStatus` becomes `error`, and nothing is removed from the index. An unreadable subdirectory is reported in `scanResult.errors` and its indexed files are kept.

#### Files left by interrupted saves

A save that is cut off leaves a hidden file in the folder of a folder-backed store: the unfinished new text (`.qtwrite`) or the text from before the save (`.qtkeep`). Quilltap deletes neither by itself (`lib/mount-index/store-leftovers.ts`).

- `GET /api/v1/mount-points/[id]?action=leftovers` answers `{ leftovers, notShown, notRead, lookedAt }` (`StoreLeftovers`, `lib/mount-index/store-leftovers.types.ts`). Each has `path`, `kind` (`unfinished-save` or `earlier-text`), `sizeBytes`, `mtimeMs`, `documentPath` (`null` when the name was cut and does not say) and `documentExists` (`null` when unknown). It describes at most 200, and `notShown` counts the rest; `notRead` counts the folders and files that could not be looked at. The file of a running save is not listed. It goes by the last scan, or by a walk made for the first request and kept for an hour, and looks at each file again. Folders that the exclude patterns leave out are not walked. A frozen store answers; a store that no scan has finished, or whose folder cannot be read, is a `409 CONFLICT`, never an empty list. A database store answers an empty list with `lookedAt: null`.
- `POST …?action=remove-leftover` with `{ path, sizeBytes, mtimeMs }` as listed deletes that file for good and answers `{ mountPointId, path }`.
- `POST …?action=keep-leftover`, with the same body, makes it a visible, indexed file and then removes the hidden one: under its document's name when nothing is there, else beside it as `name (earlier text).ext` or `name (unfinished save).ext`, numbered when taken. It replaces nothing. It answers `{ mountPointId, path, keptAs, leftoverRemoved }`; `leftoverRemoved: false` means that the hidden file is still there too. A `path` whose name was cut is a `400 UNSUPPORTED`.
- Both are `409 CONFLICT` for a store that takes no write (with `storeShut: true`), for a file that changed since it was listed, and for one that a running save may own; `404 SOURCE_NOT_FOUND` when it has gone; `400 INVALID_PATH` for a path that is not the name of such a file or leaves the store.

#### Convert and deconvert

- `convert` moves a folder store's files into the database, detaches the watcher and clears `basePath`; `conversionStatus` goes `converting` → `idle` or `error`. Non-UTF-8 text is stored as a blob byte for byte. Links whose content was already in the database count in `filesMigrated` and `filesAlreadyInDatabase`; a file the disk reports gone (`ENOENT`) loses its link and counts in `filesSkipped`. `leftBesideUploads` names each file that stays in the folder and out of the store, because an upload with other bytes has its path; the store keeps the upload. `500 INCOMPLETE` (folder unreachable, an unreadable file, or the index list shorter than the link count) leaves the store folder-backed with `conversionStatus: 'error'` and no link deleted. Entries already moved go back to their files in the folder, except one whose file has gone, which keeps its copy in the database. If the folder cannot be reached, they go back at the first scan or conversion that can reach it.
- `deconvert` writes to `targetPath`, an absolute path that is empty or does not exist yet. A character's vault (archived characters included), a project's or group's own store, and Quilltap General, Quilltap Uploads and Lantern Backgrounds are refused with `409 CONFLICT`, and nothing is written. A store that became one of these while its files were being written is refused with `409 CONFLICT` too; nothing in the store changes, and the message says that the target holds a copy. Order: write every file, make a directory for every folder (empty ones included; `deconvertResult.foldersWritten` counts them) and verify each file against its SHA-256; only then switch the store to `filesystem`, repoint links at the files on disk (link ids, chunks and embeddings kept), scan, and collect unreferenced database payloads. Any write or verify failure, or a count mismatch, is `500 INCOMPLETE` with nothing in the database changed and the partial copy left in place. `400 INVALID` also covers a target that is not writable or, in a container, not on a host-shared path.
- When a read that they need fails, `convert` and `deconvert` are a `503` `READ_FAILED`. A `deconvert` whose files were written by then is a `500` whose message says that the target holds a copy.
- An interrupted conversion is not resumed: at startup `settleInterruptedStoreWork` marks a store left `converting` or `deconverting` as `error` and clears a stale `scanning`.

#### Sync

`POST /api/v1/mount-points/[id]?action=sync` mirrors a database store and a server-local directory both ways (engine: `lib/mount-index/sync/`). It compares by SHA-256 first and `lastModified` second, copies whichever side changed, and reports a `conflict` (changing nothing) when the `.quilltap-sync.json` manifest shows both changed, or one side edited what the other deleted. The manifest keeps the last agreed entry of a conflicted path, so later runs report the conflict again until it is resolved. It creates the directory if absent, never a store. `prefer: store|disk` resolves every content difference that way without a clock, and restores a file the other side deleted, but never deletes an edited one; `propagateDeletes: false` suppresses deletes; `useManifest: false` neither reads nor writes the manifest, so first-run rules apply and nothing is deleted. Refused with `400` for a non-database store or an archived character's vault, and with `409` for a store that is converting or scanning, a frozen store when the run would change it, a sync already running on the store, or a manifest belonging to another store; a store whose last conversion ended in `error` can sync. A frozen store takes a run that only reads it: `direction: to-disk`, or `dryRun` in any direction. Every other refusal holds in every `direction` and with `dryRun`, and changes nothing on either side. The store is asked again just before the first change, and one that was deleted by then is a `404`. (A folder that was missing may have been made by then, and is left empty.) A sync that has already begun finishes, also when the store is frozen meanwhile. What is on disk but could not be read (no permission, text that is not UTF-8) is never a deletion: neither side is touched at or beneath it, and the report carries a `skip` with `outcome: 'failed'` for each such path, counted in `summary.failed`. A folder deleted on one side is not removed from the other while it holds something the sync does not carry (a dot-file, a leftover temporary file); that is a `skip` whose `reason` names it, not a failure (#1075). Two rows of the store that differ only in the case of an accented letter (`Café.md`, `CAFÉ.md`), or a file and a folder at one path, are one path to the sync: every row after the first is a `conflict` whose `reason` names the first, and neither side is touched at or beneath that path. A file, caption or description file that changed on the side to be changed after the sync read it is left as it is: that action has `outcome: 'failed'`, and the next run compares again. A target directory that cannot be listed is a `400`, and a store whose list comes up short of its row count a `500`; neither changes anything. Each report action has a `kind` (`create`, `modify`, `delete`, `touch`, `describe`, `mkdir`, `rmdir`, `conflict`, `skip`) and the `side` that changes (`null` for `conflict` and `skip`). The sync writes through the normal chokepoints, so the store's hooks re-index; it never touches chunks or vectors. This schema is the source of truth for the `quilltap stores sync` CLI flags.

#### Reindex and embed

- `reindex` re-runs extraction (PDF and DOCX; text files only when they have no chunks) and re-chunks. Without `force` only links that need it are processed; `path` scopes to a file or folder. Engine: `reindexLinks` (`lib/mount-index/reindex.ts`). It is `409` for a store that is frozen or being converted.
- `embed` queues `EMBEDDING_GENERATE` jobs with the default embedding profile only; without `force`, only chunks lacking an embedding. Chunks of a file that does not allow embedding, or of a store that is frozen, is being converted or whose folder is away, are not queued and count in `skipped`. Engine: `enqueueEmbeddingJobsScoped`. No default embedding profile is a `500`.

#### Files, folders and blobs

- `GET /api/v1/mount-points/[id]/files` lists files without `extractedText`, plus folders (on-disk directories for folder stores, so empty ones show; `doc_mount_folders` for database stores), and `albumFolder`: where the store's album is filed when its `photos` folder is a symbolic link to another folder of the store, else `null` (files and folders are listed where they really are, #1150). Each file carries `linkGroupId` (non-null for a deliberate hard link) and `linkCount`; `linkCount > 1` with a null `linkGroupId` is dedup sharing, which forks on the next write. From 4.18 each file also carries `meta` (`LinkMetaSummary`: `category`, `source`, `width`, `height`, `generationModeration`, `tags`, `isAvatarRoll`), joined from the link's `doc_mount_link_meta` row in the same query, or `null` for a file Quilltap wrote no meta for (a document, a file indexed from a folder).
- `GET /api/v1/mount-points/[id]/files/[...path]` is the canonical per-file read. Any file can be read as `base64`; `offset`/`limit` apply to UTF-8 reads only. A UTF-8 read of a file that is not valid UTF-8 carries `notUtf8: true` (absent otherwise; it speaks of the whole file, whatever the line window): `content` then has U+FFFD for whatever did not decode, so show it and never write it back. `raw=1` (or `Accept: application/octet-stream`) streams bytes with `X-File-Sha256`, under the same `Cache-Control`, `ETag` and `304` rule as the blob route below. `?action=links` lists the file itself first; `grouped` marks hard-link group members. `?action=render-html` replaces link targets other than `http(s):`, `mailto:` and `#anchor` with `#`; clients must still sanitize. Any non-.docx file is a `400`.
- `PUT /api/v1/mount-points/[id]/files/[...path]` goes through `storeMountFile`. An existing file is refused `409 DEST_EXISTS` unless `force` is true; the check is against the stored path, so on a database store a bitmap sent as `pic.png` (stored as `pic.webp`) collides with an existing `pic.webp`. `expected_mtime` without `force` still refuses an existing file; send both to replace a file you opened with a conflict check (a mismatch is `409 CONFLICT`, for a document, for an upload in a database store, and for an upload that a folder store keeps in the database). In a database store both are checked with the write itself, so a file that arrives or is saved while the request is being handled is not replaced. The answer's `mtime` is the stored one: send it as the next `expected_mtime`. A path that holds nothing is written whatever `expected_mtime` says. Text (a JSON body whose `encoding` is not `base64`) that contains U+FFFD does not replace a file that is not valid UTF-8: it is most likely what was read from it, and the answer is `400 NOT_UTF8` with nothing written, `force` or not (L195). Text without U+FFFD, `base64` and `multipart` replace such a file as any other. Large binaries can go as `multipart/form-data` with a `file` field plus optional `expected_mtime` and `force`. The answer's `relativePath` and `sha256` describe what was stored. `converted` is true when the store re-encoded a picture, so `sha256` is not of the bytes sent; the path alone does not show it, because a lossless WebP of 512 KB or more is re-compressed under the same path (#1097). `PUT`, `PATCH` and `DELETE` here take no actions: any `?action=` is a `400`.
- `PATCH` on a file: `description` applies to binary blobs and to an SVG kept as a document (at most 10,000 characters); on any other text document it is a `400`, as it is with a `rename` that takes such an SVG away from `.svg`. In a folder-backed store, `rename` and `description` in one request are a `400` where a file on disk and an upload with other bytes have the path, and nothing is renamed: the rename is the file's and the description the upload's, so send them apart.
- `POST /api/v1/mount-points/[id]/folders` normalizes the path against traversal; it is `409 CONFLICT` for a frozen or converting store or an unreachable `basePath`, `409 PATH_TAKEN` at or below the path of a file of a database store, and `400 INVALID_PATH` at or below the path of an upload whose bytes a folder store keeps in the database. Any `?action=` is a `400`.
- `POST /api/v1/mount-points/[id]/blobs` (multipart: `file` and `path` required, `description` optional: left out, the caption of a file being replaced is kept; sent empty, it is cleared) always stores bytes in the mount-index database, even for folder stores, so persisted `<img>` URLs keep resolving. In a folder store, a `path` through a linked folder is filed where that folder really is (the answer's `relativePath` says where). It is `400 INVALID_PATH` below a file or another upload, or where the path leaves the store, and `409` when a file or a folder on disk has the path (`DEST_EXISTS`) or the store's folder cannot be reached (`CONFLICT`). Bitmaps are transcoded to WebP; PDF and DOCX text is extracted and chunked. It answers `{ blob }`, or `{ document }` for a text file that the store keeps as a document. New clients should prefer `PUT .../files/[...path]`. Any `?action=` is a `400`.
- `GET /api/v1/mount-points/[id]/blobs/[...path]` carries the blob's `relativePath`, so Markdown like `![alt](images/avatar.webp)` resolves against it. With no blob at the path it falls back to text documents. In a folder store, `GET`, `PATCH` and `DELETE` also find an upload named through a linked folder (a symbolic link), and act on the upload's own entry. `DELETE` here, on `/files/[...path]` and in `?action=delete-file` deletes a symbolic link as the link, one that leads nowhere included; a link that leads out of the store or round in a circle is refused (`400 INVALID_PATH`). It sends `X-Blob-Sha256`, and `Cache-Control: private, no-cache` with an `ETag` made from the bytes it sends; a matching `If-None-Match` gets a `304` with no body. A malformed percent-encoded path is a `400` on every method.
- `DELETE` on a blob path looks where the store's real storage kind says, and falls back to deleting a matching text document with its chunks and file row.

#### File and folder operations

The `[id]` actions answer a refusal with the status its class gives the code (`FileOpError`, `lib/mount-index/file-op-error.ts`; `DatabaseStoreError`, `lib/mount-index/database-store-error.ts`): `404` not found; `409` `DEST_EXISTS`, `CONFLICT`, `NOT_EMPTY`, `PATH_TAKEN`; `400` `INVALID_PATH`, `UNSUPPORTED`, `NOT_UTF8` (only the JSON `PUT` above); `500` `VERIFY_FAILED`. The write guard checks both stores for `move-file`, `link-file` and `move-folder`, and the destination only for `copy-file` and `copy-folder`. Every operation publishes the `mountPoints` realtime topic for each store it touched. The answers of `write-file`, `move-file`, `copy-file` and `link-file` carry `converted`, as the `PUT` above does; it is always false for `link-file`, for a folder-store destination and for a `db-link` copy or move.

One path of a database store is a file or a folder, not both. A write, move, copy, hard link or upload that would put a new file at the path of a folder, a new folder at the path of a file, or anything below a file is `409 PATH_TAKEN`, with or without `force`, and changes nothing. The message names the part of the path in the way. A file that is being moved is not in its own way: `notes.md` can go to `notes.md/notes.md`. This holds for the actions here, for `PUT .../files`, `POST .../blobs` and `POST .../folders`, and for the routes that create, file or move a wardrobe item, an Inventory object, an Atlas entry or a disguise, or make a folder of them. The file of such a pair (from an earlier version, or from `convert`) can still be saved, moved away and deleted through these file operations, and so can the files already below it; but until the file is renamed or moved, a new file, a new folder or a rename below it is refused, and `copy-folder`, and `move-folder` into another store, refuse a folder that contains a pair (all `409 PATH_TAKEN`). The Document Mode routes answer a save there with a `400` and the same sentence, because a `409` from them means that the document changed.

- `write-file` (multipart `file`, `path`, `force`; legacy) behaves like `PUT .../files/[...path]`: a database store may return a `.webp` `destPath`. With `force` a file is replaced in place, never deleted first (a database store keeps the link id, chunks, caption and policy flags; a folder store renames a checked temporary file over it), so a failed write leaves the original.
- `write-file` and `copy-file` without `force`, and `move-file` always, never overwrite, not even a file that arrives at the destination while the request is under way (`409 DEST_EXISTS`; a move within one database store, or between two, that meets such a file also moves nothing, but can answer `CONFLICT` or a `500`).
- `move-file` picks its strategy by storage: database → database (`db-link`) repoints the link row, keeping chunks, embeddings, caption and hard-link group; folder → folder (`rename`, or verified `byte-copy` across devices and where the disk has no hard links) repoints the index entry, so nothing is re-embedded, and is `409 CONFLICT` with the source left in place when either name was saved over during the move (#1109); folder ↔ database (`byte-copy`) writes and checks the destination first and re-ingests (a bitmap becomes WebP, so the shas differ and `converted` is true). A caption goes along into a database store; a captioned file is `400 UNSUPPORTED` into a folder store. The source is removed only while it is what was copied: if the file or its caption was saved again meanwhile, or the file was deleted or moved, the answer is `409 CONFLICT`, the source is left as it is and the copy is removed (unless the copy was edited meanwhile; then it stays too). A move within one store also rewrites open `chat_documents` paths (`sweepChatDocumentsAfterMove`). An unreachable destination folder store is `409 CONFLICT`.
- `copy-file` produces an independent file. Between database stores it is a second link sharing a content-addressed row until either side is written, carrying caption, extracted text and policy flags; between folder stores a byte copy (copy-on-write clone where supported), never a hard link. `force` replaces in place through the destination's writer, so a failed copy leaves the old file; a forced database-to-database copy reports `strategy: 'byte-copy'`.
- `link-file` makes a true hard link and never byte-copies or overwrites. Both ends join a `linkGroupId`, so a write through either path repoints both and re-chunks the sibling. A link that cannot be recorded in the index is not made: the answer is `500 VERIFY_FAILED` in a folder store, and the new name is taken away again, unless it is the file's last name by then or cannot be removed; the message says when it was left. Folders made for it stay, empty (only where a store keeps no index entry for a name does the link on disk stand without a group). A file at the destination, also one that arrives meanwhile, is `409 DEST_EXISTS`. Cross-storage or cross-device is `400 UNSUPPORTED`.
- `unlink-file` takes a file out of its hard-link group; it keeps its content and forks on its next write, and a group left with one member dissolves (`groupId: null` when it was in none).
- `delete-folder` without `recursive` removes empty folders only (`409 NOT_EMPTY`). With `recursive`, every indexed file goes through the stored-file delete (`deleteStoredFiles`; shared content is reclaimed with its last link), then folders deepest first. A folder that is a symbolic link is deleted as the link, with or without `recursive`, and what it leads to stays. Two things refuse a recursive delete before anything is deleted: a filesystem folder holding unindexed files (`409 CONFLICT`), and a file inside that is in use (`400` `FILE_HAS_ASSOCIATIONS` with the uses of all the files in `details.associations`, as every other stored-file delete answers). Send `dissociate: true` in the body to take the files out of those uses and delete the folder.
- `move-folder` within a store moves rows or renames on disk; into another store it moves file by file through `move-file`, removes the emptied source folders, and rolls back on a failure part-way. Between a folder store and a database store every file is copied before the first source is removed. A source that was changed after it was copied ends the move with `409 CONFLICT`: it and the files after it stay in the source folder, and the files already moved stay at the destination and are named in the message. A folder that is itself a symbolic link moves as the link within its store and is `400 UNSUPPORTED` for another store. A destination path below a file is `400 INVALID_PATH`. On a disk that keeps letter case, `lore` is refused with `409 DEST_EXISTS` while `Lore` has files in the index, unless the move only changes the case of the folder's own name; `copy-folder` refuses it too.
- `copy-folder` copies file by file through `copy-file`, empty subfolders included. Refused onto an existing folder (`409 DEST_EXISTS`) or into itself (`400 INVALID_PATH`); a failure part-way removes the copies made. A folder reached through a symbolic link is copied from where it really is. `leftOut` in the answer lists the source paths that were not copied: files the store does not index, and symbolic links (names `isOsCruftName` knows, such as `.DS_Store`, are not listed).

### Notes: photos

Routes: [`photos`](#photos). Service: `lib/photos/user-gallery-service.ts`.

- The gallery is a roll-up of the `photos/` folder in every non-character store that may be read, frozen ones included, deduped by SHA-256. Saves land in `<userUploadsMountPointId>/photos/`. Character vaults are left out; each is its character's own album.
- `GET /api/v1/photos` with `album=<mountPointId>` lists that one store's `photos/` folder instead, character vaults included; 404 for an unknown album or one that is out of sight. With `q` the photos are ranked by meaning; an embedding failure is `400` with `code: "EMBEDDING_FAILED"`. `?action=albums` lists every album that can be looked into. The album of a frozen store has `frozen: true` and takes no picture, and archived character vaults are left out.
- `POST /api/v1/photos` takes `linkId`, a stored file's link id; any other id is a 400 naming `linkId`, and a `fileId` field is a 400 naming `fileId`. Saving the same bytes twice is refused.
- `[id]` is a `doc_mount_file_links.id` (the `linkId` from list or save). DELETE refuses a link in a character vault; use `DELETE /api/v1/characters/[id]/photos/[linkId]`. It cascades to chunks, and garbage collection drops the file row when this was its last link.

### Notes: plugins

#### Install and upgrade

`POST /api/v1/plugins?action=install` checks the downloaded tarball against the registry's integrity value for the version (`dist.integrity`'s entries of its strongest algorithm, sha512 / sha384 / sha256, of which the bytes must match one; or `dist.shasum` when `integrity` is absent or holds none of those) and refuses it with `400`, before extracting anything, on a mismatch or when no value can be checked. A reload after the swap that cannot load the plugins counts as a failed check: the previous copy is put back. It then extracts the download into a staging folder and checks it there (package name, manifest, Quilltap compatibility, main file); only then does it replace the working copy by rename and reload the plugins. If the new version fails to load, the previous copy is put back and the answer is `400` with the error `Kept version X: <reason>`. A failed or refused install never removes the working copy. Success is `201`.

With a `version`, exactly that version is installed, an older one included. Without one, the version is the newest whose `package.json` stamp this Quilltap accepts, chosen as the update check chooses (stable versions up to the `latest` tag, `latest` itself, the installed version, and, when the installed version is a prerelease, any version above it; precedence by semver, a prerelease below its release). That choice is then held against the installed version: older is refused with `409` and `{ error, details: { code: 'WOULD_DOWNGRADE', installedVersion, newestVersion } }`; equal is `200` `{ success: true, unchanged: true, message, plugin: { name, version } }`. Neither downloads anything.

`GET /api/v1/plugins?action=check-upgrades` installs nothing and records nothing. It answers `{ upgrades, failed, lastChecked, count }`. Each upgrade is judged by the contract stamp each published version's `package.json` carries in the packument, among the versions newer than the installed one by the rule above: one this Quilltap cannot run carries `needsQuilltapVersion` (the newer contract or SDK it needs) or `builtForOlderContract` (the refusal: an older contract, or no `package.json` stamp at all), and the UI shows it without an install button and leaves it out of the Upgrades count. `failed` lists the npm plugins the check could not ask npm about (`{ packageName, pluginTitle, currentVersion, error }`); such a plugin is not in `upgrades` and must not be read as up to date. A check that cannot run at all is a `500`. `count` is `upgrades.length`. `quilltap plugins check` reads it (a `failed` plugin is `check-failed`), and `quilltap plugins upgrade` installs each version it offers with `?action=install` and an explicit `version`, as the Upgrade button does.

#### The list

`GET /api/v1/plugins` answers `{ plugins, stats, errors, count }`. Each plugin carries the registry's facts (`name`, `title`, `version`, `enabled`, `capabilities`, `source`, `packageName`, `contract` and `sdkVersion` from its stamp, `hasConfigSchema`), `registryErrors` (a capability registry's refusals, and a tool plugin that did not list its tools within 30 seconds when last asked) and `loadErrors` (why the last load could not take it although it is switched on: its module failed to load, or lacked an export a capability needs; `getPluginLoadFailures()`, `lib/plugins/loader.ts`). `errors` are the plugins the scan refused (`{ name, error, source, packageName }`). `stats.errors` counts only those; the Plugins card's Errors count and the settings attention strip add the switched-on plugins with `loadErrors` (`pluginProblemCount`, `lib/query/entity-lists.ts`). `quilltap plugins ls` reads it.

#### Configuration and stored secrets

`GET /api/v1/plugins/[name]?action=get-config` answers `{ pluginName, pluginTitle, configSchema, config, hasUserConfig }`, or a 500 when the saved settings cannot be read. `config` is the configuration a tool call gets (the manifest's defaults, the tool plugin's own defaults, then the saved settings), with one difference: a stored secret is never in it. A field the manifest types as `password` or marks `secret: true`, and any stored key the manifest does not declare, is answered as the placeholder `__stored_secret__` when it holds a value. A blank value, and a value equal to the plugin's default, are answered as they are.

`POST ?action=set-config` validates `config` against the schema and merges it over what is stored. A secret field sent as the placeholder is left as it is stored (the placeholder itself is never stored, and no default is applied); any other value replaces the stored one, and an empty string clears it. Its answer's `config` is the same masked configuration `get-config` answers. There is no action that returns a stored secret.

#### Enable and disable

`PUT /api/v1/plugins/[name]` saves the choice first (`persistPluginEnablement`), so it survives a restart, then reloads the plugins (`reloadPlugins`, `lib/plugins/loader.ts`): every capability registry (providers, tools, search, moderation, system prompts, plugin API routes) is rebuilt, the background-job child is sent `plugins-changed` and reloads its own, and the built-in prompt templates are re-seeded. The change applies to the next request, and the answer is `200`. When the reload cannot load the plugins (the saved choices could not be read), the choice is still saved and the answer is `202` `{ success: true, pending: true, message, name, enabled }`: it takes effect at the next full load, which also sends the job child `plugins-changed` and re-seeds the prompts then. `[name]` matches a plugin name or package name; neither is `404`.

#### Reload

`POST /api/v1/plugins?action=reload` rescans the three plugin folders and runs the same `reloadPlugins()` as a switch, with the job child told and the built-in prompts re-seeded. It takes no body. `quilltap plugins link` and `unlink` call it after changing an instance's `plugins/dev/` folder, so a development plugin loads without a restart. It answers `{ success, kind, stats, errors, plugins }`: the reload's result (`kind` is `'loaded'`, `'themesOnly'` or `'failed'`; a failed reload is still a `200`, with `success: false`) (`errors` are `{ plugin, error }`), and each registered plugin's `name`, `version`, `source` (`included`, `npm` or `linked`), `enabled` and `registryErrors` (a capability registry's refusals, as on the plugin's card).

### Notes: projects

#### Roster

- `allowAnyCharacter` defaults to `true`. When `false`, only characters on the roster may use their tools on the project's files and the project tier of the shared wardrobe and Inventory (`lib/projects/roster-access.ts`). Chat membership is never restricted.
- `?action=add-character` is the only way onto the roster; creating a chat does not add its participants. Archived characters are refused with `400`.
- `?action=list-characters` omits roster entries whose character no longer exists. `GET` and `PUT` on `/api/v1/projects/[id]` return roster entries as objects, not ids.

#### Fields and defaults

- `webSearchProviderName` must be an installed search plugin's `providerName`; any other name is `400`. `brahmaConnectionProfileId` is the engine for `@Brahma` in the project's chats. Schema: `lib/api/contract/schemas/projects.ts`.
- `?action=update-tool-settings` sets the defaults new chats in the project inherit; existing chats are not affected.

#### Files and delete

- `?action=list-files` lists the linked primary document store's files (each with `mountPointId` and `relativePath`) when there is one; otherwise it lists the files filed for the project by subject (`doc_mount_link_subjects`; an older file's `projectId` was moved onto its link as that subject in 4.19), each by its link id, the id `add-file` / `remove-file` take.
- `?action=add-file` (agent-only) moves the file named by `linkId` into the project's own store (the store `list-files` lists) at the same relative path, through the store browser's Move door, so its link id is kept. A file already there succeeds with nothing moved. Only a file in Quilltap Uploads or another project's own store is taken; one in a character vault, a group store, Quilltap General, Lantern Backgrounds or any other store is a `400` that says why. A project with no store of its own, or a folder-backed store at either end of the move, is a `400`; a file already at that path in the project's store is `409 { code: 'DEST_EXISTS', path }`.
- `?action=remove-file` moves a file in the project's store out to Quilltap Uploads at the same relative path (`409 { code: 'DEST_EXISTS', path }` when Uploads already holds that path); a file not in the project's store succeeds with nothing moved. Either way the project's id is taken off the file's subjects, so a file filed for the project by subject stops counting as the project's; a move that is refused leaves it. `DELETE /api/v1/projects/[id]` detaches chats and files (the project's id leaves every file's subjects) and deletes none of them. Its store links and its running history go with it; its own store stays. It reads nothing of the store, so one that is damaged or gone does not prevent it. A `500` means that nothing was changed. The same holds for `DELETE /api/v1/groups/[id]`, which also takes the memberships, and which answers a `503` `READ_FAILED` when something that goes with the group could not be read.

#### Linked stores

`/api/v1/projects/[id]/mount-points` and `/api/v1/groups/[id]/mount-points` are one factory, `createOwnerMountLinkRoutes` (`lib/mount-index/owner-mount-links-routes.ts`). `GET` answers `{ mountPoints, officialMountPointId }`, with `unread`, the ids of the linked stores whose rows could not be read, when there are any; `officialMountPointId` is the owner's own store (or `null`), which the folder browser opens. Unlinking a store that is not linked is `400`.

#### Wardrobe

The project tier sits in the wardrobe lookup order character vault, group stores, project stores, Quilltap General, and is read from the project store's `Wardrobe/` folder. Deleting an item first clears equipped references to it across chats (`cleanupEquippedRefs`); this holds for the group tier too.

### Notes: providers

#### Entry shape

- The route is the provider catalogue (`listProviderFacts`, `lib/plugins/provider-catalogue.ts`): every fact the host knows about a provider, read from the plugin registries at request time, so a plugin enabled, disabled, installed or upgraded shows on the next request. Before plugins have loaded the list is empty.
- Answers `{ providers, count }`: LLM providers first, then search providers, told apart by `type` (`llm` or `search`). `?capability=chat|image|embedding|search` keeps only the providers that serve that kind (`count` counts what is returned); any other value is a `400`.
- Every entry also carries the catalogue's facts: `kinds` (the kinds it serves: `chat`, `image`, `embedding` from the plugin's parts, `search` for a search plugin), `runsLocally` (it runs models on the user's own hardware: Ollama and llama.cpp), `legacyNames` (older names stored rows may still carry; `GOOGLE_IMAGEN` for Google), `attachmentSupport` (the plugin's declaration of what a chat request may carry, or `null` without a chat part), `imageModels` (the plugin's declared image models, or its image provider's own model list as `{ id, name }` when it declares none) and `embeddingModels` (its declared embedding models). A search entry has `runsLocally: false`, `legacyNames: []`, `attachmentSupport: null` and empty model lists.
- A legacy name is resolved when the catalogue is asked about it (`getProviderFacts`); stored rows keep the name they were saved with, and the list never shows a legacy name as a provider of its own.
- Every entry carries `icon`: the plugin's icon data, or `null`. The badge (`web/src/app/ui/provider-icon.ts`) draws the `abbreviation` on a neutral tile when it is `null`.
- LLM entries also carry `capabilities`, `optionsSchema` (the plugin's `getProviderOptionsSchema()` output, or `null`), `thinkingTurnRule` and `managesModels`. Search entries carry none of these.
- `thinkingTurnRule` (`{ optionKey, enabledValues, disabledValues }` or `null`) names the `parameters` key that turns reasoning on or off. It is declarative so the browser's connection-profile editor gets the same answer as the server, to warn when `multiCharacterPrefill` is on for a thinking model.
- `managesModels` is true when the provider's own server can download, load, unload and delete models (the `POST /api/v1/models` actions).

#### API key requirements

An LLM provider's `configRequirements.acceptsApiKey` says whether the provider *may* hold a key; `requiresApiKey` says whether it *must*. When `acceptsApiKey` is absent it equals `requiresApiKey`, so read the pair through `providerAcceptsApiKey` (`lib/llm/api-key-support.ts`). Only `OPENAI_COMPATIBLE` sets them apart (`false` / `true`), since it serves both unauthenticated local runtimes and hosted endpoints with a bearer token.

### Notes: roleplay-templates

#### Input schema

Create and update bodies derive from one strict input object in `lib/roleplay-templates/template-input.ts`. `narrationDelimiters` is a string, an `[open, close]` pair, or `null` for unmarked prose; a blank `description` means none. Tags are attached after create with the tag actions; update also accepts `tags`.

### Notes: scenario-builder

Routes: [`scenario-builder`](#scenario-builder). Service: `lib/services/scenario-builder/`; request schema `lib/scenario-builder/request-schema.ts`.

#### A run

- A run is ephemeral: no chat, messages or participant. The only durable trace is LLM log rows typed `SCENARIO_BUILDER`. It runs in the parent process inside the route, never as a background job. Closing the request aborts the loop.
- `mode: 'real'` gives the Host `search_web`, `curl` (when available) and the stores; `'in-world'` gives the stores only.
- `characterIds` scopes the stores (cast vaults and their groups' stores) and is never shown to the model; ids the user cannot read are dropped. `projectId` adds the project's stores. `chatId` must be a `salon` or `autonomous` chat and adds its `scenarioText` and `contextSummary` to the model's message. `priorDraft` and `revision` go together or not at all (400).
- Errors before the stream opens: 400 for validation, a profile with `allowToolUse: false`, a missing API key or a wrong chat type; 404 for a foreign profile or chat.

#### Stream

Frames: `toolsDetected`, `status` (`tool_executing`), `toolResult`, `reasoning` (cumulative: replace, do not append), `error` (Host-voiced `message`, with `errorType` / `details`), and a terminal `agentResult` whose `result` is `{ scenario, webAvailable }` (with `endedWithoutReason: true` on the frame when the scene may be missing its ending, #1112). There are no `content` frames: the scene arrives whole.

#### Capabilities

`GET /api/v1/scenario-builder?action=capabilities` answers `{ webSearchConfigured, curlConfigured }`: whether a search provider is configured, and whether the curl plugin has at least one allowed URL pattern. The dialog combines this with the chosen profile's `allowWebSearch` to warn that real mode will run without the web.

### Notes: scenarios

#### Location

Every scenario is addressed through one chokepoint, `resolveScenarioLocation` / `lookupScenarioRef` (`lib/scenarios/location.ts`). A location is one owner's `Scenarios/` folder (a character vault, a project's or group's official store, or Quilltap General), and a `{ mountPointId, path }` ref names any scenario in any of them.

Scenarios are Markdown files with frontmatter (`name`, `description`, `isDefault`, `archived`). The general, project and group tiers share one endpoint shape (`/api/v1/scenarios`, `/api/v1/projects/[id]/scenarios`, `/api/v1/groups/[id]/scenarios`). Each collection route ensures the backing store and its `Scenarios/` folder exist first. Frontmatter is parsed and default-conflict resolution applied on read.

`[scenarioPath]` is the URL-encoded filename relative to `Scenarios/`; a bare filename, with or without `.md`, is accepted and the prefix applied server-side. `..` segments are rejected. `PUT` answers `409` and changes nothing when the file's frontmatter is there and cannot be read (a YAML error, or no closing `---`).

`PUT` changes only the fields it names (`name`, `description`, `isDefault`, `archived`, `body`, all optional), in the file as it is when it is written. An empty `description` removes it, `false` removes a flag, and any other property in the frontmatter stays. A file that was deleted meanwhile is a `404` and is not made again; one that somebody else saved at the same moment, twice in a row, is a `409` with nothing of the request saved. `POST` never replaces a file: a name that is taken is a `400`, also when two requests ask for it at once.

#### Archived scenarios

- A file with `archived: true` is left out of every list unless the request passes `includeArchived=true`. A missing key means active; the serializer never writes `archived: false`.
- `includeArchived` is honored by every tier's collection `GET`, by `GET /api/v1/groups?action=scenarios`, and by item-level `PUT`, `POST ?action=rename` and `DELETE`, which return a freshly listed set that still contains the row just changed.
- An archived scenario never wins default-conflict resolution: its `isDefault` is `false` even when listed, while `rawIsDefault` reflects what the file says.
- A location's read ignores the flag, so a chat that already resolved an archived scenario keeps working.
- On `PUT`, omitting `archived` keeps its current state, as for every field.

#### General tier specifics

- `GET /api/v1/scenarios` tolerates the pre-migration window (an empty list with `mountPointId: null`); `POST` refuses writes during it.
- `?action=everywhere` answers `{ sources }`, ordered General, projects, groups, characters (each A–Z). Bodies are not included: `excerpt` is the first 240 characters, whitespace collapsed. Owners with an empty folder are listed; owners without a store are skipped and never provisioned; archived characters are omitted. `scenarioId` (character rows only) is the id that scenario picks carry.
- `?action=read` answers `{ scenario, owner: { scope, id, name, mountPointId } }`. `400` for a ref that names no scenario owner or a path outside `Scenarios/`; `404` for a missing file.

### Notes: search-replace

#### Scoped replace

`execute` and `preview` work in one chat or one character (`scope: { type: "chat", chatId }` or `{ type: "character", characterId }`) over messages and memories. They match exactly and case-sensitively. They rewrite USER and ASSISTANT `message` rows (a staff row's `opaqueContent` with its `content`), never a TOOL row, and queue a conversation render for each chat they change. `execute` answers `409` while a global replace is running; the two never overlap (`lib/search-replace/run-lock.ts`).

#### Global replace

- The body is strict (an unknown field is `400`). `searchText` is 1–1000 characters with at least one non-whitespace, matched literally; `replaceText` is up to 1000 characters, written literally (empty deletes the term) and must differ from `searchText`. `wholeWord` means no letter, digit or underscore directly before a term that starts with one, or after a term that ends with one. `targets` are class ids from `REPLACE_TARGETS` (`lib/search-replace/targets.ts`).
- `global-preview` writes nothing and answers one entry per requested class, in catalogue order, with up to 8 samples each. A class that could not be searched answers zeros and a note; `notes` also reports skipped files and stores.
- `global-execute` takes an optional `progressId` (a UUID the caller makes up) to publish progress under. The request blocks until done; the run continues if the client goes away, and `global-status` reports it. It cannot be undone and there is no transaction across classes: a record that fails is reported and the rest continue. Each class is written through its own door, which keeps embeddings in step: a memory is re-embedded before it is written, a document write re-chunks and queues its embedding, and a chat whose messages changed gets a conversation render queued.
- In the result, `reembedQueued` counts conversations for the two message classes and records rewritten for the others. `errors` holds the first 20 failures; `errorCount` is the total. `stopped` is true when `global-stop` ended the run; a class never reached answers zero with a "Not started" note, and the class it stopped in carries a "Stopped part-way" note.
- `409` when a global replace is already running (one per instance), or a scoped `execute` or a character rename (`POST /api/v1/characters/[id]?action=rename`) is in progress. Nothing is written for a refused run.
- `global-stop` stops before the next record; records already rewritten stay rewritten.

#### Status and progress

- `global-status` answers `{ running, last, scopedRuns }`. A page re-attaches to a run it did not start by following `running.progressId` on `global-progress` and reading `last` once `running` is null. `last.outcome` is `completed`, `stopped` or `failed` (then `result` is null and `error` says why). Only the most recent run is kept, in memory; a restart forgets it.
- `global-progress` is SSE on the operation-progress bus and replays the backlog to a late reader. `400` when `id` is missing or not a UUID. Frames:
  - `{ kind: "target", targetId, label, index, total, ts }` when a step begins (a step may serve several classes);
  - `{ kind: "progress", targetId, done, total, ts }` at most every 200 ms, and always for the last record;
  - `{ kind: "done", ts }` or `{ kind: "error", message, ts }`, after which the stream closes.

### Notes: settings

#### Chat settings

- `GET /api/v1/settings/chat` returns the instance settings from `readInstanceSettingsForEdit()`: every setting, with the defaults when nothing is saved, and never the row's `id`, `userId` or timestamps. A stored setting that is damaged comes with the fields that are still good, and the `PUT` answers the same. A failed read is a `503` `READ_FAILED`. A read writes nothing; the first `PUT` creates the row.
- The `PUT` body is `ChatSettingsPutSchema` (`nestedPatchSchemaOf(InstanceSettingsSchema)`, strict): every key optional, none defaulted. An unknown top-level key or malformed value is a `400` with the Zod issues. `id`, `userId`, the timestamps and `defaultTimestampConfig` are not writable. The write goes through `updateInstanceSettings`, and the response is the new settings, without the row's `id`, `userId` or timestamps.
- A nested object may be sent in part, down to the fields inside `conciergeSettings.display` and `conciergeSettings.preScreen`. The fields sent are laid over what is stored, inside the write, and the result is validated: an omitted field keeps its stored value (its default when nothing is stored), and `null` clears a field that can be empty. A whole object is accepted too. Unknown nested keys are dropped, and `null` for a nested object is refused. `tagStyles` is a map and is replaced whole.
- `timezone` takes an IANA name the runtime accepts, or `null` to clear; an unknown zone is a `400`. A `defaultRoleplayTemplateId` that names no template is a `400`.
- The retired Concierge keys (`dangerousContentSettings`, top-level `uncensoredImageDescriptionProfileId`, `cheapLLMSettings.imagePromptProfileId`) are rejected with `400` so a stale client fails loudly.
- `customToolTriggers` (default `false`) and `customToolIntervention` (default `true`) are ignored while `customTools` is off.

#### Instance-wide settings

Every route under `/api/v1/settings/` except `chat`, `general-state` and `text-replacements` reads and writes one key of `instance_settings`, not a `chat_settings` column. Each `PUT` merges the body over the stored value before validating, so a partial body is a partial update (`{}` is a no-op). A `GET` answers `500` when the row cannot be read, never the defaults. When the stored value is damaged, it answers what a save would keep of it, with `damaged: true` beside it; the field is left out otherwise, is never stored, and is ignored in a `PUT` body.

- `data-retention`: `staleChatDays`, integer 1–3650. Drives the daily maintenance sweep's cache collapse and generated-image collapse (`resolveStaleChatDays`).
- `character-log`: `retentionDays`, integer 0–3650; `0` (the default) keeps every line. The daily cleanup scheduler prunes `log_entries` by it whether or not LLM logging is on.
- `character-generation`: `maxParallelCalls`, integer 1–16. Caps concurrent model calls in an AI Wizard, Refine from Memories and Instructions, or Summon From Lore run; applies from the next run.
- `chat-parallel-calls`: `maxParallelCalls`, integer 1–16, never clamped. Caps calls within a chat that do not read each other's answers: the read-only tool calls of one model response (`processToolCalls`), the model calls of one memory extraction, and the memory passes and title after a context-summary fold. It never makes two characters reply at once; `1` runs everything in sequence. Both `GET` and `PUT` also return `backgroundRoute` (the cheap model a chat on the default profile would use and whether it is local, or `null`); it is computed, never stored, and ignored in a `PUT` body.
- `web-search`: `providerName` is a search plugin's provider name or `null` for automatic. Resolution (`resolveSearchProvider`) tries the chat's `webSearchProviderName`, then the project's, then this one, then every other runnable provider, skipping any without a key and falling through when a search fails. `PUT` requires an installed search provider (`InstalledSearchProviderNameSchema`, `lib/tools/web-search-provider-name.ts`), else `400`; `null` is always accepted so a removed plugin's choice can be cleared. Restores and imports are not checked. Both verbs also return `providers` (every registered search provider in registration order, with `ready`), computed and never stored.
- `brahma-console`: `maxAgentTurns` (default 10, at least 1, no upper bound) is read by both the streaming Console and the one-shot `@Brahma` path through `resolveBrahmaMaxAgentTurns`. `inlineConnectionProfileId` is the engine for `@Brahma` in the Salon: `resolveInlineBrahmaConnectionProfile` tries the chat's project's `brahmaConnectionProfileId`, then this, then the default profile; a stale id falls through with a warning.
- `calliope`: `connectionProfileId` is the profile a new conversation starts on and a conversation falls back to when its pinned profile is gone (`null` = default profile; a stale id falls through). `maxAgentTurns` defaults to 25, at least 1, no upper bound. Read by `CALLIOPE_PERSONA` (`lib/services/calliope/persona.ts`).
- `taboo`: `phrases` are rendered into the cache-stable universal part of every character's system prompt on conversational turns; an empty list renders no section. At most 500 phrases of 1–200 characters after trimming. The response echoes what was stored: trimmed, empties dropped, case-insensitive duplicates dropped (first kept), submitted order preserved.

The duplicate/stale-query guard stops a self-repeating agent loop regardless of either turn budget.

#### Text replacement rules

Global, literal-string, word-boundary replacements that the Lexical composer plugin applies to typed input. Rules are not user-scoped.

#### General state

- `/api/v1/settings/general-state` is the bottom tier of the state cascade. It has no entity row: it is a `state.json` document at the root of the singleton Quilltap General mount (`instance_settings.generalMountPointId`), seeded idempotently at startup. `GET` answers `{}` when the mount is not yet provisioned; when the store's id or the file cannot be read, `GET` and `DELETE` are a 500 and nothing is written. `PUT` is validated by `stateBodySchema`; `DELETE` answers `{ previousState }`.

### Notes: system

#### Backup

`POST /api/v1/system/backup` accepts an optional `{ compact: true }`; a malformed body is treated as absent. A compact archive nulls memory embeddings and omits `conversation-chunks.json`, `tfidf-vocabularies.json`, `embedding-status.json` and `doc-mount-chunks.json`, and the manifest records `compact: true`; restoring it asks for a full re-embed with the default profile (`EMBEDDING_REINDEX_ALL`; for a `BUILTIN` default with no vocabulary, `EMBEDDING_REFIT` first, or nothing when there are no memories; a `BUILTIN` default that already has a vocabulary, as `new-account` mode can leave it, is not refitted), queues the renders of the restored chats, and scans the document stores again behind the answer, which makes the chunks the archive left out. The answer's `manifest.warnings` names whatever could not be read, or did not validate, and so is not in the archive (a table, a damaged chat, a stored file's bytes, search data); it is absent when the backup is whole, and the restore preview returns the same list as `warnings`. A compact backup does not read the tables it omits, so they never appear in `warnings` or `unread` (#1013). `manifest.unread` names the same unread parts in a form restore can act on (`{ kind, name?, count?, contents }`, `BackupUnreadPart` in `lib/backup/types.ts`); search data, which can be made again, and `plugin_configs` and `provider_models`, which a restore does not clear, are only in `warnings`. It is absent when it would be empty. A chat's `system` events travel with its messages and are not counted in `counts.messages` (#989). A restore reads an older archive's `vector-entries.json` only to backfill a memory that has no vector. The answer carries a `backupId` for `GET /api/v1/system/backup/[id]`.

#### Restore

Restore is upload-then-reference, which avoids a multipart body limit, a second upload and buffering the zip in memory.

- `POST /api/v1/system/restore?action=upload` takes the zip as a raw body (`Content-Type: application/octet-stream`), not multipart, and streams it to a temp file. It answers `{ uploadId, size }`; `400` with no body, `500` if the file could not be written (the partial file is removed). Uploads unused for an hour are deleted by a sweep that runs each minute, and their ids live in process memory, so a restart forgets them.
- `?action=preview` answers `{ preview }`, a `RestoreSummary` (`lib/backup/types.ts`) counted from the backup and kept for the restore. `npmPluginNames` lists plugins the backup holds, which a restore never installs; `userInstalledThemes` is always 0 in a preview. `unread` lists the parts the backup lacks that a replace would delete (`manifest.unread` without the kind `files-on-disk`, since a restore leaves installed themes and plugins alone); not empty means a replace needs `acceptMissingData`. `newerVersion` is there only when a newer Quilltap made the backup, and names its version: a replace is then refused. An unknown or expired `uploadId` is `400` (`"Upload not found or expired"`); an unreadable zip is `500`.
- `POST /api/v1/system/restore` with no action restores; an unknown `?action=` is a `400`, never a restore. The summary's `embeddingProfilesNeedingKey` names the embedding profiles that need an API key and have none once the restore is done (a backup leaves keys out); their embedding jobs are held until a key is saved (#648). `keepArchivedCharacterBundles` (default `true`, replace mode only) spares archived-character `.qtap` bundles (`files/<id>/` with their `bundle.json` sidecars) from the wipe; their tombstone character rows are still replaced, so a spared bundle is importable, not rehydratable. In replace mode, a backup whose manifest names parts it could not read (`unread`) is refused before anything is deleted: `409`, code `BACKUP_INCOMPLETE`, the parts in `details.unread`. Send the same `uploadId` with `acceptMissingData: true` (default `false`) to go ahead; `new-account` is never refused for it, and a backup without the field restores as before (#1001). In replace mode a backup that a newer Quilltap made (`manifest.appVersion` against this server's own, compared as the version guard compares) is refused before anything is deleted, whatever was accepted: `409`, code `BACKUP_FROM_NEWER_VERSION`, with `details.newerVersion` and `details.currentVersion`. `new-account` goes on, with a warning in the summary; a version that is missing or unreadable counts as older. A replace that cannot stop the running background jobs is refused before anything is deleted: `409`, code `JOBS_STILL_RUNNING`. A `new-account` that cannot read the tags here stops before anything is written: `503`, code `TAGS_UNREADABLE`. The temp upload is deleted when the restore succeeds. After a failure it is kept for another hour, so the same `uploadId` can be tried again; a lock deletes it.

#### Data directory

`GET /api/v1/system/data-dir`: `source` is `environment` or `platform-default`; `hostPath` is the directory as the host sees it (differs from `path` under Docker). `shellCapabilities` echoes `QUILLTAP_SHELL_CAPABILITIES` and is empty outside the Electron shell and in its remote mode, so the page detects a bridge feature by its method on `window.quilltap` (`types/quilltap-bridge.d.ts`), never by a flag.

#### Unlock and lock

These routes work before the app is operational (locked mode, first-run setup). `GET /api/v1/system/unlock` reports `state`: `needs-setup` (no key yet), `needs-passphrase` (key file locked), `needs-vault-storage` (an environment pepper must be stored in `.dbkey`) or `resolved`.

- `?action=setup` generates the pepper, writes `.dbkey` and encrypts existing plaintext databases (main, LLM logs, mount index). It suspends the database with `suspendDatabase()` (`lib/database/manager.ts`) around the conversion and resumes it, so a `200` means the app is usable; never close the SQLite clients directly here, which leaves the backend caching a shut handle. If any database fails to close cleanly, nothing is converted and the conversion is left to the next start. The pepper is returned exactly once, even when `requiresRestart: true` (converted but not reopenable in-process; no data lost).
- `?action=unlock` also migrates a legacy pepper vault. When the key is already in hand (`resolved` or `needs-vault-storage`, for example because another tab unlocked first) it answers `409` with code `ALREADY_UNLOCKED`: the passphrase is not tested, and the attempt throttle is neither raised nor cleared. A client reads the state again with `GET` and goes on to the app.
- `?action=lock` needs the `resolved` state and a user passphrase (`400` otherwise). While something that must finish is running (making or restoring a backup, a `.qtap` import or export, deleting all data, start-up after an unlock) it answers `409` with code `LOCK_MUST_WAIT` and a sentence naming it; with `{ "auto": true }` in the body, as the idle timer sends, it waits instead and locks when that ends, so the request can stay open for as long. It ends every terminal first (`ptyManager.suspend`: SIGHUP, SIGKILL after three seconds, each socket told `exit` and closed; none opens again until the unlock) and, beside them, every run in progress (`stopRunsForLock`, `lib/process/stoppable-runs.ts`: every other request past the readiness gate, the streams they answer with and the work they leave behind; each gets up to five seconds to save what it had and ends its stream), deletes the backups waiting for download and the uploads waiting for a restore (`discardTemporaryArchives`; their ids then answer as expired ones do), then stops the job child (`suspendProcessor`: running jobs get up to four seconds, and an unfinished one is requeued and retried after unlock), so the request can take a few seconds. It then suspends the main, LLM-logs and mount-index handles while keeping the backend instance and its column metadata, and clears the pepper from memory. The instance lock (`data/quilltap.lock`) and its heartbeat are kept while locked. The matching unlock calls `resumeDatabase()`, `resumeProcessor`, `ptyManager.resume` and `allowRunsAfterUnlock`, needs no restart and does not rerun start-up; an unlock of a server that started locked runs the deferred start-up instead.
- `?action=change-passphrase` requires the `resolved` state. A wrong old passphrase is a `401`. It shares one attempt throttle with `unlock`: while a wait is in force either answers `429` with a `Retry-After` header and `details.retryAfterSeconds`.
- The key actions run one at a time, in the order they were asked for (`createKeyedLock`), so a lock and an unlock never overlap.

#### Migration warnings

Warnings come from server start-up (for example API keys that could not be decrypted after a column migration). `GET /api/v1/system/migration-warnings` answers an empty list once they have been acknowledged; call `POST` after showing them.

#### Navigation

`GET /api/v1/system/navigation` serves the navigation registry (`lib/navigation/registry.ts`) for the Electron shell's native menu bar; it is static and carries no user data. It answers `{ version, top, groups, pinned }`: `groups` are the four rail menus in order (Conversations, Objects, Library, Studio) and `pinned` is Help, Quick-hide, Settings, Profile and About. No icons, tab kinds or activator details are included, and `version` rises only when a field changes meaning or goes away. A menu click sends the item id to the page through `window.quilltap.onNavigate(handler)`, which runs the same activator as a rail click; with no handler registered (start-up, unlock screen) the shell loads a destination's `href` and ignores an action.

#### Agent runs

`GET /api/v1/system/agent-runs` lists the tool loops with no stream of their own running in one scope: a Carina answerer, `@Brahma` consulted inline, or a custom tool's researched consult. `scope` is the id of the chat the run started from, or `workbench` for a trial on Pascal's Workbench; without it the answer is `400`. Read from memory (`lib/agent-runs/registry.ts`) with `Cache-Control: no-store`; a run is listed only while its loop runs. The `agentRuns` realtime topic, scoped the same way, says when to read again.

- Answers `{ runs }`, oldest first. `kind` is `carina`, `brahma` or `custom-tool-research`; `actor` is who is at work; `subject` is a custom tool's title, otherwise `null`.
- `toolCalls` are in call order. Tool results are never included; each argument is flattened to a string, number or boolean of at most 300 characters; `error` (at most 300 characters) is present on a failed call.
- `reasoning` is the current model call's reasoning so far (the last 12,000 characters), for display only.

#### Background jobs

- `GET /api/v1/system/jobs` always includes `activeByKind`, which the toolbar chips poll. It groups work by activity kind (`memory`, `embedding`, `summary`, `danger`, `image`; `lib/background-jobs/activity-kinds.ts`) and merges active `background_jobs` rows with non-job work registered in the in-process activity registry (`lib/background-jobs/activity-registry.ts`), such as the `generate_image` tool or a live Concierge classification. `startedByKind` is a monotonic per-kind count of completed spans, so a client can tell that work passed through between polls. `failedByKind` counts, per kind, the jobs whose last attempt failed and which will be retried (status `FAILED` with attempts left); a `DEAD` job (out of attempts) and a `HELD` job are in neither count. A job is `HELD` for its chat's next turn (an automatic avatar refresh) or for an API key (an embedding job whose profile needs one and has none); the Tasks Queue listing (`GET /api/v1/system/tools?action=tasks-queue`) marks the first `awaitingTurn` and the second `awaitingKey`. A chip with failures shows a failure state. `activeByType` reads every active row, so it is opt-in (`includeByType=true`, implied by `includeJobs=true`, which adds the 50 most recent jobs).
- `POST /api/v1/system/jobs` (strict body) starts a job by hand: `type`, `payload` (an object) and optional `maxAttempts` (1–20). Each type runs in its own lane (`lib/background-jobs/job-lanes.ts`); the body cannot choose one, and a `lane` key is a `400` (the body is strict; #612). Only the types in `OPERATOR_JOB_PAYLOAD_SCHEMAS` (`lib/schemas/job.types.ts`) start here: `LLM_LOG_CLEANUP` (`{}`: prunes by the saved retention settings), `EMBEDDING_REFIT` (`{ profileId, triggerReindex? }`), `EMBEDDING_REINDEX_ALL` (`{ profileId, scope?: 'all' | 'mismatched-dim' }`), `EMBEDDING_REAPPLY_PROFILE` (`{ profileId }`), `CONVERSATION_RENDER` (`{ chatId, fullReembed? }`) and `REGENERATE_CONVERSATION_SUMMARIES` (`{}`). Any other type is a `400` whose `error` names the listed types and whose `details.startableTypes` lists them; a payload that fails its type's schema (strict: an unknown field is refused) is a `400` validation error. Each type is queued through its own enqueue function (`enqueueOperatorJob`), so its dedupe rule and attempt limit apply; a request a queued job absorbs answers with that job's id. Answers `201 { jobId, message }`.

#### System tools

`/api/v1/system/tools` is a dispatch table; each feature lives in `lib/system-tools/` (`delete-data.ts`, `tasks-queue.ts`, `export.ts`, `import.ts`, `almanack-reports.ts`, `ai-import.ts`) with its body and query schemas beside its handlers. A malformed body or query is the middleware's `400`.

- `delete-data`: `confirm` must be `DELETE_ALL_MY_DATA` verbatim. `keepArchivedCharacterBundles` (default `true`) spares archived-character `.qtap` bundles (their bytes and `bundle.json` sidecars); the character rows are still deleted, so what survives is a loose, importable bundle. The `summary` reports `archiveBundles` (the bundles kept, or the ones deleted when they go too) and `archiveBundlesKept`; `warnings`, when present, lists in sentences what could not be deleted or went wrong; `files` counts the stored files (links with meta) deleted. From 4.19 there is no `backups` count. `delete-data-preview` returns the same counts and deletes nothing; its `warnings` names a database that is not open, whose contents are neither counted nor deleted. `409` with code `JOBS_STILL_RUNNING` means that a running background job could not be stopped, and nothing was deleted.
- `tasks-queue` lists `jobs` in run order: running jobs, then claimable jobs by lane and age, then jobs not yet claimable (retry backoff, held or paused) by `scheduledAt`. Each job carries `priority` and `lane` (`null` for a stored priority that names no lane). It also reports `maxConcurrentJobs`.
- `job-concurrency` (`POST`, `{ concurrency }`, integer 1–32) applies within about 2 seconds without a restart.
- `export-entities` scoping: `document-stores` and `provider-models` are instance-scoped; `prompt-templates` and `roleplay-templates` exclude built-ins; `files` lists every stored file with meta (`listExportableLibraryFiles`; archive bundles are not stored files); `instance-settings` is keyed by setting key, not id, and lists only the keys the instance-settings registry declares portable (class `preference` or `setting`), never a `state` key (the mount-point pointers, `lastMaintenanceSweepAt`, `highest_app_version`, one-shot upgrade markers) or an unregistered one. `memoryCount` / `totalMemoryCount` appear only for `characters` and `chats`. An unknown `type` is `400`.
- `export` streams NDJSON as `quilltap-<type>-<date>.qtap`; body `{ type, scope: "all" | "selected", selectedIds, includeMemories }`. A read that fails breaks the stream off, so a file without its footer is not an export. What was too damaged to export is counted in the footer (`omitted: [{ kind, count, of? }]`), and `import-execute` answers a warning for each entry.
- `import-preview` and `import-execute` take `multipart/form-data` with `file` (`.qtap`, NDJSON or legacy JSON; `import-execute` adds an `options` JSON string), or a JSON body `{ exportData, options }`. A file that is not `quilltap-export` v1.0 is `400`. `options.conflictStrategy` is required: `skip`, `overwrite`, `replace` (alias of `overwrite`) or `duplicate`; `selectedIds` limits the import per entity type.
- `ai-import-stream` emits one `data: {...}` progress event per line. `profileId` is required, and at least one of `sourceFileIds` / `sourceText` must be non-empty (`400` otherwise). Each `sourceFileIds` entry must be a stored file's link id (400 naming `sourceFileIds` otherwise). `existingResult` with `regenerateSteps` re-runs selected steps against an earlier result. Each source file that was cut (50,000 characters) or left out gives one `source_note` event before the first step: `{ type: 'source_note', note: { filename, kind: 'cut' | 'skipped', detail } }`. The run goes on with the rest.

#### The Almanack

The Almanack (system report) is served by the `capabilities-report-*` actions; the names predate the rename. Reports are Markdown files in the `/reports` folder, keyed by file id (`reportId`).

- `capabilities-report-generate` takes an optional `{ progressId }` to correlate the progress stream; an empty body is an untracked run.
- `capabilities-report-progress` replays the backlog, including a terminal `done` / `error`, so a reopened card can re-attach. `400` without `id`.
- `capabilities-report-list` is newest first. `capabilities-report-get` with `download=true` returns the Markdown as an attachment; `404` when not found.
- `capabilities-report-delete` deletes the report and its file.

#### Home

`GET /api/v1/system/home` is built by `lib/services/home-data.service.ts`.

- `recentChats`: Salon chats only, newest first, up to 12 (more than the page shows, so quick-hide has spares). `summaryExcerpt` is one plain line from `summaryExcerpt()` (`lib/chat/summary-excerpt.ts`) over the context summary; the summary itself is not sent.
- `projects`: most recently active first, up to 12.
- `characters`: favorites, then most used, up to 48; NPCs and user-controlled characters are left out. `latestChat` is the newest Salon chat the character is in, with what quick-hide needs, or `null`. `characterTotal` counts every character the page could show.
- `characters[].groups`: the character's groups as `GroupBadge`s (`lib/groups/group-badge.types.ts`), ordered by name, the description cut to a 240-character excerpt (`groupDescriptionExcerpt`). One read of the membership table and one `groups.findByIds` for all characters; a degraded mount index gives `[]`.
- `characters[].progressions`: the parsed progressions (`parseProgressions`) whose end is still ahead, pending or active, keyed by id. Nothing else of `metadata` is sent. The portrait card keeps the ones active when it opens.
- There is no "continue last chat" id: only the client can decide which chat quick-hide allows.

#### Dynamic backgrounds

All pool, eligibility, layout and composition logic is in `lib/dynamic-backgrounds/`; the route parses and serves. The query is strict: `id` is required for `project` / `character` and refused for `home`; `orientation` `landscape` is 1920×1080 (default), `portrait` 1080×1920. Any other parameter is `400`.

- The default `GET` answers `{ enabled, available, count, refreshMinutes, url }`. `url` is `null` when the setting is off or fewer than 3 distinct fit pictures remain (`available: false`). Every call mints a fresh random `seed`, which makes each refresh a new collage. An unknown project is `404`; a missing or archived character has no pool.
- `?action=image` returns `image/webp` through `serveStoredBytes`. Settings, pool and the uncensored filter are resolved again on the request. Output is deterministic for (scope, id, orientation, seed, pool); the last 8 collages are cached in process. `404` when the setting is off, the pool is below the floor, the project is unknown, or fewer than 3 pictures could be read. Nothing is stored.

#### Conversation summaries

`POST /api/v1/system/conversation-summaries?action=regenerate` returns immediately; the queued job re-mirrors every summarized chat's context summary into its participants' vaults, which the Commonplace Book's relevant-conversations retrieval reads.

#### Image aesthetics

`/api/v1/system/image-aesthetics` reads and writes Quilltap General's default aesthetic files: `kind=lantern` is `lantern-aesthetics.md` (general scene look), `kind=aurora` is `aurora-aesthetics.md` (how people and outfits are depicted). The file is the source of truth; there is no fallback tier. `GET` answers `{ content }`, `''` when the file is absent; a read that fails, of the store's id too, is an error (500), never empty content. `PUT` takes `{ content }`: blank content deletes the file, and a body that is unreadable or has no string `content` is a 400 that leaves the file alone. `GET` and `PUT /api/v1/projects/[id]?action=aesthetic` follow the same rules for the project's own files.

#### Plugin start-up routes

- `system/plugins` runs under `createContextFreeHandler`, so it answers on the unlock screen and during start-up. `GET ?action=state` reports the plugin system's initialization state without starting it; `POST ?action=initialize` loads the plugins and is idempotent; until the instance is unlocked and this process's start-up has run its database migrations it loads the theme registry only and no plugin module (as it does when the saved on/off choices cannot be read), and the full load happens after that. A `200` initialize answer carries `kind` (`'loaded'` or `'themesOnly'`) beside `success`, and `result`, the load's own report: when `kind` is `'loaded'`, `result.unreadFolders` lists any plugin folder that could not be read during the scan. A load that failed, or a theme-only load with errors, is a `500` (`"Plugin initialization failed"`) with no `kind`.
- The start-up update check runs after plugins load, in the background, and only when an npm-installed plugin exists. It installs nothing; the user installs from **Settings > Plugins > Upgrades** (`POST /api/v1/plugins?action=install`). `GET /api/v1/system/plugins?action=upgrades` answers `ready` (start-up finished), `pending` (the check is still running), `notify` (`check.available` is not empty and the notice has not been shown) and `check` (`null` until the check finishes or when nothing was checked). `check.needsNewerQuilltap` lists updates whose newest version fails this Quilltap's compatibility check; they are shown, not offered. `POST ?action=mark-upgrades-notified` marks the notice shown so a refresh does not repeat it.

#### The retired pepper vault

`GET` and `POST /api/v1/system/pepper-vault` answer `410 Gone` with `replacement: "/api/v1/system/unlock"`. The unlock route replaced them.

### Notes: tags

Routes: [`tags`](#tags).

`POST /api/v1/tags` takes `name` only (1–50 characters); a new tag starts with `quickHide: false`, and `quickHide` and `visualStyle` are set afterward with `PUT /api/v1/tags/[id]`. A name that already exists (case-insensitive) creates nothing and answers 200 `{ tag }` with the existing tag; a new tag is 201.

### Notes: terminals

#### Announcements and lifecycle

Opening and closing a session posts an announcement in the chat from the `ariel` system sender. `GET /api/v1/terminals?chatId=` lists the chat's sessions from the database, live and exited, newest first, each with `live`: `true` while this server's PTY manager is running it (#559). A row with no `exitedAt` that is not live is a shell that died with an earlier server process. Every running session has a row (the spawn writes it before the session is tracked), so the list holds every live session; one whose row a `DELETE` has just removed while its shell exits is not listed. `GET /api/v1/terminals/[id]` falls back to the database row once the session is no longer tracked in memory (restart, natural exit), with `ringBuffer: null`, so callers can tell "exited" from "never existed". `?action=kill` sends SIGHUP and then SIGKILL if the session is still running (`ptyManager.terminate`). `?action=write` is the HTTP fallback when the WebSocket channel is unavailable. `DELETE /api/v1/terminals/[id]` ends the session (the close announcement carries the real exit code) and deletes its row.

### Notes: theme-drafts

Routes: [`theme-drafts`](#theme-drafts).

#### Storage

A draft is the folder `Themes/<id>/` in Quilltap General holding an unpacked version 2 bundle; there is no database row, and dates come from the store. `lib/themes/drafts/` is the only code that knows the location. Any document edit can change a draft's files, so a file that does not parse is reported as an issue on the draft, not as a route error. Validation is the installed-bundle loader's (`loadThemeFromSource`).

An install publishes the `themes` realtime topic (which also refreshes draft queries), as an uninstall does. Draft saves publish nothing; two editors of one draft are reconciled by the revision checks.

#### Errors

- `400`: a malformed upload, or an operation refused for a reason the caller can fix (unknown icon name, unknown subsystem, missing image, unknown `from` theme).
- `404`: unknown draft.
- `409`: stale `revision` (`{ currentRevision }`), stale `manifestRevision` (`{ currentManifestRevision }`), a file still in use (`{ path, usedBy }`), or an unreadable `theme.json` on a manifest write.
- `411`: an import without `Content-Length`.
- `413`: an upload over a bundle limit (`MAX_FILE_SIZE`, `MAX_FILE_COUNT`, `MAX_BUNDLE_SIZE` from `lib/themes/bundle-archive.ts`).
- `422`: an upload refused (wrong type, contents that do not match the extension), a manifest edit that would leave `theme.json` invalid, or an install or export refused (`{ errors: string[] }`).
- `503`: Quilltap General unavailable.

#### Create and import

- `POST /api/v1/theme-drafts` without `from` makes an empty tokens document (the default theme). With `from`, it copies every file of that registered theme under a new id derived from `name` (de-duplicated) at version `0.1.0`. Answers `201 { draft }`.
- `POST /api/v1/theme-drafts?action=import` takes `multipart/form-data` with exactly one file in `file` and no other field. An upload past `MAX_BUNDLE_SIZE` is refused with `413` before the body is read. The archive is validated and extracted by `lib/themes/bundle-archive.ts` under every check an install runs, into a temporary directory that is always removed. Refusals carry `{ errors, reason }`: `refused` (`422`, a version 1 bundle), `invalid` (`422`, would not install), `limit` (`413`). The draft keeps the bundle's name and version and takes its id, or the next free one (`my-theme-2`); nothing existing is replaced. Answers `201 { draft, bundleId, idChanged }`.

#### Draft detail

`GET /api/v1/theme-drafts/[id]` answers `{ draft }`. Fields a client needs to know about:

- `revision` is the content hash of `tokens.json` (or `missing`); `manifestRevision` is the hash of `theme.json`; `styles.revision` is the hash of the custom stylesheet (`styles` is `null` when the manifest names none).
- `tokens` and `manifest` are `null` when missing or unparseable.
- `compiled` holds the parts the editor cannot change (font faces, icons, custom CSS), compiled server-side; empty when invalid.
- `issues` are `{ severity, message, file?, line? }`, with the bundle path and 1-based line where the engine knows them.
- `files` lists every file with `kind` (`manifest`, `tokens`, `styles`, `font`, `licence`, `image`, `other`), `users` (from `bundleFileUsage`, `lib/themes/engine/usage.ts`), `usedBy` (the same in words), `unused` (a font or image nothing refers to) and `font` (what the font file says about itself, or `null` when unreadable).
- `totals` carries file and byte counts with the bundle limits.
- `mountPointId` is Quilltap General's, for a Scriptorium link.

#### Saving tokens and stylesheet

`PUT /api/v1/theme-drafts/[id]` takes one of `{ revision, tokens }` (writes `tokens.json`) or `{ stylesRevision, css }` (writes the stylesheet named by `stylesPath`; `400` when the manifest names none, `413` past the per-file limit). A file is written only when its revision matches, else `409`. CSS the scoper refuses is still saved; its errors come back as draft issues with `file` and `line`. Manifest fields change only through `?action=set-manifest`.

#### Manifest and file operations

The client never writes `theme.json` or a draft file directly; each change is a named `POST ?action=` operation (`lib/themes/drafts/operations.ts`, uploads checked by `uploads.ts`).

- Every operation except `read-font` takes the `manifestRevision` it read, and is refused with `409 { currentManifestRevision }` when `theme.json` has moved on. Each answers `{ draft }`, plus `path` for an upload and `deleted` (paths) where a file was removed with it.
- Uploads (`read-font`, `add-font`, `add-licence-file`, `add-image`, `set-icon`) are `multipart/form-data` with exactly one file in `file` and every other field once, as text, against a strict schema. `add-font` takes `manifestRevision`, `license`, and optional `family`, `weight`, `style`, `display`, `licenseFile`; omitted family, weight and style come from the font's own tables. `set-icon` takes `name`.
- The server builds the stored name from the browser's (diacritics folded, unsafe characters turned into `-`, `-2`, `-3`... on a case-insensitive collision) in a fixed folder: `fonts/` (fonts and `.txt` / `.md` licence files), `images/`, `icons/`. A font's or raster image's extension must agree with its leading bytes.
- Accepted files: fonts `.woff2` / `.woff` / `.ttf` / `.otf`; images PNG, JPEG, GIF, WebP, AVIF, SVG; icons `.svg` / `.webp`.
- `read-font` writes nothing and answers `{ font: { read: true, info } }` or `{ font: { read: false, reason, guess, format } }` (a guess from the file name).
- `remove-font`, `clear-icon` and a replaced icon delete the file only when nothing else uses it. `remove-file` removes only image, font and licence files (`400` otherwise) and answers `409 { path, usedBy }` while anything uses the file.
- In `update-font`, `null` clears an optional field. In `set-subsystem`, an empty field clears it, `'none'` means no picture, and an image must be an image file in the draft.
- `clear-styles-file` removes `stylesPath` from the manifest first, then deletes the file only when `deleteFile` is `true`. `set-styles-file` names `styles.css`, creating it empty when absent.
- `set-manifest`: `author` is a string or `{ name, email?, url? }` and is optional but not nullable; `description`, `license` and `previewImage` take `null` to clear. A result the manifest schema refuses is `422 { errors }`.

#### Install

`POST /api/v1/theme-drafts/[id]?action=install` is `422` while the draft has validation errors, or when its id belongs to a bundled theme. Otherwise:

1. Files are copied to a temporary directory, leaving out fonts and images nothing uses. Raster images become WebP (`lib/themes/convert-images.ts`); TrueType and OpenType fonts become WOFF2 (`lib/themes/convert-fonts.ts`; WOFF and WOFF2 are packed as is). A font that will not convert refuses the install (`422`). The draft keeps its originals.
2. The result is packed and installed through the ordinary bundle install, replacing an earlier install, and registered without a restart (`lib/themes/hot-load.ts`).
3. The draft's patch version is bumped, so draft and install never share asset URLs.

Answers `{ result: { themeId, version, draftVersion, conversion, fontConversion, leftOut } }`.

#### Export

`GET /api/v1/theme-drafts/[id]?action=export` returns `application/zip` as an attachment. `form` is strict (default `draft`; anything else `400`):

- `theme`: the installable build, made by the same step as install (`writeBuiltDraft`). Named `<id>-<version>.qtap-theme`.
- `draft`: every file as stored, unconverted, unused files included. Named `<id>-<version>-draft.qtap-theme`; importing it gives back the same draft.

Neither installs anything nor bumps the version. `422 { errors }` while the draft has validation errors or a file will not convert. The packed archive is run through `validateThemeBundle`, so an exported file always installs and imports. Owner: `exportDraft(id, form)` in `lib/themes/drafts/service.ts`.

#### Delete

Deleting a draft removes only its folder; a theme installed from it stays installed.

### Notes: themes

#### Refused themes

`GET /api/v1/themes` answers `{ themes, refused, stats }`. `themes` includes the default theme. A refused theme was made for an earlier Quilltap and is never registered or applied: a version 1 bundle among the installed themes, `reason: "earlier-format"`, `source: "bundle"`. `DELETE /api/v1/themes/[themeId]` uninstalls a bundle theme, forgets a refused one, or removes a matching bundle folder on disk even if it was not yet registered in memory.

#### Install

`POST /api/v1/themes?action=install` takes `multipart/form-data` with the bundle in `theme`. A bundle whose `formatVersion` is below 2 is refused with `400` before anything is written. Installs answer `201 { themeId, version }`.

#### Tokens and export

- `GET /api/v1/themes/[themeId]?action=tokens` answers `{ css, choices, features, fonts, icons, subsystems, images }`. `css` is everything the client injects, compiled and validated server-side in order: font faces, tokens, icon overrides, scoped custom CSS. `choices` (e.g. `density`) and `features` (`pageBackground`, `focusRing`, `scrollbar`) become `data-qt-*` attributes on `<html>` (`applyThemeToDom`). The default theme's `css` is empty: the app's own stylesheet is the default.
- `GET /api/v1/themes/[themeId]?action=export` returns the bundle as installed (`formatVersion: 2`). The default theme has no bundle and answers `400`.

#### Registries

- `GET /api/v1/themes?action=registry` answers `{ themes, registries }`. Browsing may use a cached index up to an hour old; `registries` holds one `{ name, url, ok, themeCount, error }` reach row per enabled registry (and non-disabled unusable source). When a fetch fails but an older verified cache copy exists, its themes stay in `themes` while its reach row reports `ok: false`, the earlier count, and the reason in `error`.
- `POST /api/v1/themes?action=refresh` always asks every enabled registry (bypassing the cache TTL) and answers `200 { message, themeCount, registries }`, even when one or more registries failed (`registries` reports each outcome).
- `GET /api/v1/themes?action=registry-sources` answers `{ sources, unusable }`, where `unusable` lists rows of `sources.json` that did not fit the schema as sanitized `{ name, enabled }` objects (never raw rows).
- `POST /api/v1/themes?action=add-source` answers `201 { message, source }`, `409` when the name is already taken (including by an unusable row), or `400` for other validation failures.
- `POST /api/v1/themes?action=remove-source` answers `200 { message, source }` with the sanitized removed row (`name`, `url`, `enabled`, `publicKey`, `lastFetched`), or `404` when no registry has that name.

### Notes: tools

#### The tool picker

Built-in tools come from `BUILT_IN_TOOL_PICKER` (`lib/tools/tool-picker.ts`): every declared tool has an entry, either listed (name, description, category, definition, availability requirement) or unlisted with a reason; the tool-definitions snapshot test fails on a declared tool with no entry. Unlisted are the Brahma Console and research-kit tools, Calliope's theme tools, `request_full_context` (always offered, never switchable), `submit_final_response`, and five executable tools no surface offers (`doc_move_folder` and the four `doc_*_blob` tools).

- With `chatId`, each tool carries `available` and, when unavailable, `unavailableReason`. A tool that a character's last turn left out because the model's context window had no room for it also carries `withheldForRoom: [{ characterName, modelName }]`; this is kept in server memory, so a chat with no turn since the start has none.
- Plugin tools are included with `source: "plugin"`. When their saved settings cannot be read, only the built-in tools are listed, still with a `200` (#1080).
- With `includeSchemas=true`, each tool carries its `parameters` JSON Schema.

### Notes: ui

#### Global search

`GET /api/v1/ui/search` is the ⌘K search bar. The response is `SearchResponse` (`lib/schemas/search.types.ts`), returned unwrapped (no `{ data }` envelope): `{ query, groups, totalCount, countsByType }`. When documents were searched and some could not be, it also has `unreadStores` (how many stores could not be read) or `vaultsUnread: true` (no character's vault was searched, because the archived ones could not be told apart).

- `q` needs at least 2 characters (`400` otherwise). `types` is comma-separated from `chats`, `characters`, `documents`, `tags`, `messages`, `memories`; unknown names are ignored and an empty list searches all. `perType` defaults to 5, clamped to 1–50. `offset` is allowed only when exactly one type is searched; otherwise any `offset` is `400`.
- `groups` has one entry per type with at least one match, in the fixed order above (`ALL_SEARCH_TYPES`). Each group's `results` hold at most `perType` from `offset`; `total` counts every match of that type and `hasMore` says more follow. `totalCount` and `countsByType` count the whole match set.
- Of `messages` (the newest) and `documents`, a search reads 100 matches. When more match, the group has `capped: true` (absent otherwise): its `total` is 100, `hasMore` is `false` on the page that reaches it, and that type's entry in `countsByType`, and `totalCount`, are at least that many. The rest cannot be paged to.
- `matchPriority`: `0` a name or title equal to the query, `1` a name or title containing it, `2` a body (description, message, memory summary, document text) containing it, `3` a body matched by token only, or a memory whose content holds the query and whose summary does not (for a memory, case is ignored for the letters A to Z only). A document's relative path ranks `1` with its name. Within a group, results sort by `matchPriority`, then `updatedAt` descending.

Type notes:

- `messages` results link to `/salon/<chatId>?msg=<id>`.
- `memories` are paged and counted in SQL over every character that still exists. A failed read is a `500`, not an empty group.
- `tags`: `usageCount` is the number of characters and chats carrying the tag; `url` is `/settings?section=tags`.
- `documents` searches file names, relative paths and extracted text across every document store that may be read, frozen ones included, character vaults included and archived characters' vaults excluded. Documents with `character_read: false` are included (that flag gates characters, not the operator). Only `markdown`, `txt`, `json` and `jsonl` files are searched. Results carry `mountPointId` (used to open the result, so it survives a store rename), `mountPointName`, `storeType` and `relativePath`; `url` is the standalone Document Mode deep link, which the search UI upgrades to an in-chat open when a Salon is focused. Owner: `lib/mount-index/document-text-search.ts`.

### Notes: user

#### Profile and avatar

- `PUT /api/v1/user/profile`: `null` clears `name` or `email`; an empty string is a `400`.
- `PATCH /api/v1/user/profile?action=set-avatar`: `imageId` must be a stored file's link id (400 naming `imageId` otherwise); `imageId: null` clears the avatar. Any other action on `PATCH` is a `400`.

#### Theme preference

`PUT /api/v1/user/profile?action=theme-preference` merges the sent fields over the stored ones. A `colorMode` outside `light` / `dark` / `system`, or an `activeThemeId` the theme registry does not know (`null` means the default theme), is a `400`. `GET` with this action returns the default preference when none is saved, and writes nothing.

### Notes: wardrobe

Routes: [`wardrobe`](#wardrobe). The same rules hold on the character, project and group wardrobe routes; one implementation serves all four tiers (`lib/wardrobe/routes/wardrobe-route-factory.ts`, sharing its preamble with the Inventory's in `lib/mount-index/item-folder-routes.ts`).

#### Read-time annotations

- Every collection read and single-item `GET` tags each item with `origin` (`{ scope, id, name }`; `id` null and name `"Quilltap General"` for General) and `wear` (`{ wearCount, firstWornAt, lastWornAt, lastWornChatId }`, totals across every wearer; zeros and nulls when never worn). Neither is persisted, exported or accepted on write. `lastWornChatId` may name a deleted chat. Clients build URLs with `wardrobeCollectionUrl()` / `withWardrobeArchivedParam()` / `wardrobeCollectionActionUrl()` and chip text with `wardrobeOriginLabel()` (`lib/wardrobe/wardrobe-container.ts`).
- `?action=wear-history` lists `history.wearers` most recent first; `characterId: null` is the unattributed row. Names resolve raw, so a broken vault costs a label, not a 500; a deleted character is "a departed character". `lastWornChat` is null when the chat is gone.
- A wear is one transition from not worn to worn, for one character in one chat, by any path. Re-saving the same outfit is not a wear; taking it off and on again is. Wearing an outfit credits the outfit once plus each garment it actually put on. Merges are not wears.
- The outfit-selection LLM never receives archived items at any tier (`loadWearablePool`'s `wearable()`).

#### Writes, tiers and provisioning

- `POST` and `PUT` answer `{ wardrobeItem }` serialized like `GET`. Collection `GET`s also return the tier's `mountPointId`.
- No `GET` provisions a store: a project or group without one, or an unprovisioned General, lists as `{ mountPointId: null, wardrobeItems: [] }`. Writes (create, duplicate, `create-folder`, `instructions`) provision a missing project or group store; a write to an unprovisioned General is a 500.
- A component cycle is a 400. A `PUT` answers 404 for a missing item before checking `imageFileId`. A write to an archived character's vault is a 409.
- A composite's `types` are recomputed from its components (`buildCompositeTypes`) and only widen: a `PUT` that changes components without restating `types` keeps every slot already claimed.
- `archived: boolean` on `PUT` maps to `archivedAt` through `archivedPatch()` (`lib/mount-index/item-rules.ts`): re-archiving keeps the original timestamp, `false` restores, omitting leaves it. Archiving does not unequip a garment being worn.
- `imageFileId` on `PUT` must be one of the item's own pictures (400 otherwise); create bodies never carry it. A picture is named by its link id (for a picture whose row records no link, its alias's link); a new `files.id` is refused, but sending back the value the item already stores is always accepted. A picture no link holds (its bytes are gone) is listed under its row id and cannot be made current. The picture routes (`?action=set-current`, `delete-image`, and the wardrobe's `link-image`) take `linkId` (a `fileId` field is a 400 naming it), and list, upload and `generate` answer link ids.
- `DELETE` removes all character references first, then the item's pictures (links and `files` rows) after the item is gone.
- 404 messages name the tier: `Wardrobe item`, `Group wardrobe item`, `Project wardrobe item`, `Archetype wardrobe item` (General).

#### Folders

- Every item carries `folder`, its path under the tier's `Wardrobe/` (`''` is the top level), derived from the file path and never stored. `resolveWardrobeFolder` (`lib/wardrobe/folders.ts`) uses an existing folder in any casing exactly as stored; a new part is sanitized like a file name, at most 8 deep, never `.`, `..` or `images`; anything else is a 400. Folders never affect the wearable pool; transfers keep an item's folder.
- `folders` lists every folder (empty ones included, `images/` excluded) sorted by path; `itemCount` counts non-archived items directly inside.
- `create-folder` is idempotent and case-insensitive and creates ancestors. `rename-folder` takes one segment; a sibling with the name in any casing is a 409, a missing folder a 404. `delete-folder` moves items (archived included) and subfolders up to the parent, merging case-insensitively; a folder holding non-item files, or a subfolder of its own name, is a 409 before anything moves.
- `move-items` / `copy-items`: an id not filed in this tier (a borrowed item) is a 400 naming it, before anything moves. `components` covers a composite's same-tier components, nested ones included: `move` files them in the same batch, `copy` makes `(copy)` copies and rewires the outfits to them (`fileItemsToFolder`, `lib/wardrobe/folder-filing.ts`). Copies get fresh ids, `(copy)` titles (`nextCopyTitle`) and their pictures.
- `duplicate` copies every editable field beside the original (a composite's `componentItemIds` verbatim, members not cloned), with no picture, not archived, titled against every title in the tier (`Cloak` → `Cloak (copy)` → `Cloak (copy 2)`). Answers 201.

#### Batch tools

- `pronoun-guidance` (`changePronounGuidance`, `lib/wardrobe/item-mutations.ts`, the only batch writer of guidance) applies a delta (`add` / `remove` a subject of `he`/`she`/`they`/`it`, or `clear`) to 1–1000 items, and with `components: 'apply'` to every same-tier component (nested and archived included). Only items whose list would change are written; `items` lists those.
- `optimize-image-prompts` (`lib/wardrobe/prompt-optimizer.ts`) has the cheap LLM review the tier's own garments' `imagePrompt` in batches of 12, skipping archived items and composites; proposals are clamped to 200 characters; it writes nothing. No connection profile is a 400. `apply-image-prompts` writes the chosen cues (clamped), skipping composites and ids not in this tier.
- `instructions` is the tier's dressing-instructions file; `GET` answers null when absent and never provisions. `POST` with null or blank clears it.

#### Item pictures

- `/api/v1/wardrobe/[itemId]/images` serves every tier; `scope` and `id` name the container (no `id` for `general`), and the item must live there (404 otherwise). Handlers: `createItemImagesRoute` (`lib/mount-index/item-images-route.ts`), shared with the Inventory, Atlas and disguises; clients build URLs with `wardrobeItemImagesUrl()`. Writes against an archived character's item are 409. A `POST` without an action is a 400.
- `generate` resolves the profile override → `chatSettings.wardrobeImageSettings.imageProfileId` → default image profile (none usable: 400). A character's own item is drawn worn by its owner; a shared item catalogue style. It goes through `generateImageWithConciergeFailover` (`purpose: 'wardrobe'`): an unrerouted refusal is 422 with `details: { trail, refused: true }`; any other provider failure is 502 with the same `details` shape.
- `upload` takes multipart `file` (JPEG, PNG, WebP or GIF, up to 10 MB) and optional `kind`. `link-image` (wardrobe only) copies an existing image file's bytes into the item, de-duplicated by sha256; a non-image or unreadable file is a 400. `delete-image` makes the next-newest current.
- `set-current`, `delete-image` and `save-to-store` refuse a file not linked to the item (400). `save-targets` lists every store that is not frozen except archived characters' vaults, General flagged `isDefault`. `save-to-store` files a copy into the store's `photos/` via `saveImageToAlbum`, captioned with the item's title by default; an archived character's vault as target is 409, and a store already holding the picture is 409 `{ code: 'ALREADY_SAVED', keptAt, relativePath }`. The item itself is not written, so a picture can be copied out of an archived character's wardrobe.

#### Transfers between tiers

- `POST /api/v1/wardrobe?action=move-to-tier` / `?action=copy-to-tier` (`transferWardrobeItem`, `lib/wardrobe/transfers.ts`). The source is either `sourceCharacterId` (probed in order: the character's vault, the source project's store, the character's group stores, General) or an explicit `source: { scope, id? }`; the destination is `{ scope, id }`.
- Refusals: 404 when the item is in none of the probed tiers; 400 for an invalid destination, the same source and destination, or an id already taken there; 409 `code: 'MOVED_ELSEWHERE'` when another move took the item first, or `code: 'CHANGED_MEANWHILE'` when the item or a component that moves with it was edited meanwhile (either way this move is taken back); 409 for an archived character.
- For a composite, `components: 'move' | 'copy' | 'none'` brings the same-container closure of its components, all or nothing. `copy` mints new ids and rewrites `componentItemIds`; a copy-to-tier with `components: 'move'` is refused. Pictures travel: a move re-links them and re-points the `files` rows of pictures stored before 4.18; a copy gives the new item its own copies (links with their meta, no rows). Every planned id is checked at the destination before any write; a post-write check reports `componentsTransferred` (and `unresolvedComponentIds` if it fails).

#### Import from Instructions

- `POST /api/v1/wardrobe?action=design-from-instructions` (General collection only; the target tier is in the body) streams a proposal and writes nothing; the client creates the pieces through the ordinary `POST`. `searchStores` (default true) opens the read-only operator surface; `searchWeb` (default true) adds `search_web` / `curl` when configured, and an unreachable web is not an error. Everything runs under `effectCeiling: 'read'`. `priorProposal` and `revision` travel together.
- Refusals before the stream opens: 400 validation; 404 for a missing, foreign or archived character, an unresolvable target (nothing is provisioned) or a profile not the user's; 400 for a tool-less profile when tools would be built, or a profile with no usable API key.
- Frames (`lib/chat/stream-frames.ts`): `status`, `toolsDetected` / `toolResult`, cumulative `reasoning`, then one terminal frame: `agentResult` (`result.proposal` with `items`, `outfit`, `reuse`, `notes`; `result.reach`; `endedWithoutReason: true` on the frame when the proposal may be missing its ending, #1112) or `error` with `errorType` `wardrobe_design_failed` / `wardrobe_design_unreadable` / `wardrobe_design_empty`. Closing the request aborts the run. LLM log type `WARDROBE_INSTRUCTION_DESIGN`.
- `GET ?action=design-defaults` answers the default connection profile and whether web search and `curl` are configured.

#### Image analysis and avatar preview

- `POST /api/v1/wardrobe?action=analyze-image` takes a base64 `image` (up to 14 MB), `mimeType` and optional `guidance`, and answers `proposedItems`, `proposedOutfit`, `provider`, `model`. `GET ?action=analyze-image` lists the vision profiles the dialog may offer.
- `POST /api/v1/wardrobe?action=preview-avatar` (`{ characterId, equippedSlots, imageProfileId? }`) draws a one-off avatar for an outfit snapshot. It is saved as an avatar roll under `images/history/` in the character's vault and linked into its `photos/`, but never written to `avatarOverrides` or any chat's `characterAvatars`. The answer's `fileId` is the roll's link id. `albumLinkId` is null when the album copy failed (the preview is still returned); `rerouted` is true when the Concierge moved the request, and `trail` lists the profiles tried (null when only one).

<!-- api-reference:start -->
<!-- Generated by scripts/generate-api-reference.ts from the registry in lib/api/contract/. Do not edit by hand: run `npm run generate:api-reference`. -->

## Endpoint reference

Generated from the API registry (`lib/api/contract/`), the same data `GET /api/v1/system/api-schema` serves. Registry hash: `5dc80f60dfa3e8dbc209d15462416968dc077d5d2e2be77ff7d1d40c520a87e6`.

Each route lists its verbs. A row with no action (—) is what the verb does without `?action=`; a verb with only action rows takes only actions, and a request without one is a `400`. Effects: `read` changes no stored state (it may call a provider); `write` creates or changes stored state; `destructive` deletes, overwrites without history, restores, or cannot be undone by another call. "Agent-only" marks an operation kept for scripts and agents that the web client never calls. Under each table, the body and query fields an operation declares (top-level fields only; an operation whose route reads its body another way declares none).

### Resources

| Resource | House name | What it is | Routes |
|---|---|---|---|
| [`api-keys`](#api-keys) | Saquel Ytzama | Provider API keys, stored encrypted and shown masked | 2 |
| [`atlas`](#atlas) | The Atlas | The Atlas at Quilltap General: named things that are not characters, their folders and pictures | 3 |
| [`brahma-console`](#brahma-console) | Brahma | The Console: character-less, memory-free model chats, including Writing Assistant conversations | 3 |
| [`calliope`](#calliope) | Calliope | Calliope's conversations: a character-less, memory-free theme assistant about one theme draft, and her proposals | 3 |
| [`characters`](#characters) | Aurora | Characters: their fields, vaults, prompts, scenarios, photos, plugin data, wardrobe, inventory, disguises and Atlas | 22 |
| [`chat-files`](#chat-files) |  | Stored files seen as chat attachments: tagging one with a character and deleting it | 1 |
| [`chats`](#chats) | The Salon | Chats: conversations with their participants, turns, messages, Document Mode and per-chat tools | 8 |
| [`connection-profiles`](#connection-profiles) |  | Connection profiles: an LLM provider, model, key and settings that chats and characters run on | 2 |
| [`custom-tools`](#custom-tools) | Pascal the Croupier | Pascal's Workbench: custom tool definitions kept in document stores, and the bench that tests them | 1 |
| [`disguises`](#disguises) |  | Disguises at Quilltap General: faces a character can wear in a chat, their folders, portraits and held mail | 3 |
| [`documents`](#documents) |  | Document Mode operations on open documents (here the chat-less editor), not the document stores themselves | 1 |
| [`embedding-profiles`](#embedding-profiles) |  | Embedding profiles: the provider and model that turn memories, documents and help into vectors | 2 |
| [`files`](#files) |  | Stored files by link id: uploads, project files, archive bundles and their bytes by id | 2 |
| [`groups`](#groups) |  | Character groups: members, standing instructions, state, and a document store with Scenarios and Knowledge folders | 13 |
| [`health`](#health) |  | The health check for monitoring (outside /api/v1, unwrapped, takes no actions) | 1 |
| [`help-chats`](#help-chats) |  | Help chats: conversations with help-enabled characters about the page the user is on | 3 |
| [`help-docs`](#help-docs) |  | The bundled help documents the Guide shows and searches | 2 |
| [`image-profiles`](#image-profiles) | The Lantern | Image profiles: the image provider, model, key and defaults that pictures are generated with | 2 |
| [`images`](#images) | The Lantern | Stored files as images: the image gallery's view, with uploads, URL imports, generation and their tags | 2 |
| [`inventory`](#inventory) | the Inventory | The Inventory at Quilltap General: objects and archetypes, their folders and pictures | 3 |
| [`llm-logs`](#llm-logs) |  | Logs of the requests sent to LLM providers and their responses | 2 |
| [`memories`](#memories) | The Commonplace Book | Character memories, their embeddings, and the maintenance, extraction and recall settings that govern them | 2 |
| [`messages`](#messages) |  | Salon chat messages: listing, sending, editing, swiping, re-attributing and deleting them | 2 |
| [`model-classes`](#model-classes) |  | LLM model classes: the capability tiers a connection profile may name | 1 |
| [`models`](#models) |  | Provider models: the cached model lists, the one door that lists and probes a provider for chat, image and embedding profiles, and, for providers that manage their own models, the provider's server | 1 |
| [`mount-points`](#mount-points) | The Scriptorium | Document stores: folders on disk or in the database, with their files, folders, blobs and search index | 7 |
| [`photos`](#photos) |  | Stored files as gallery entries: the /photos view, the user's saved pictures and every album it can show | 2 |
| [`plugins`](#plugins) | The Foundry | Plugins: the registered ones, npm search, install, upgrade, enablement and per-plugin configuration | 2 |
| [`projects`](#projects) | Prospero | Projects: a character roster, chats and files, instructions, state, and a document store of their own | 13 |
| [`prompt-templates`](#prompt-templates) |  | System prompt templates: the built-in set and the user's own | 2 |
| [`providers`](#providers) |  | The LLM and search providers registered by plugins | 1 |
| [`roleplay-templates`](#roleplay-templates) | Aurora | Roleplay templates: formatting instructions, delimiters and rendering patterns added to character system prompts | 2 |
| [`scenario-builder`](#scenario-builder) | The Host | The Scenario Builder: the Host researches and drafts a starting scene; nothing is stored | 1 |
| [`scenarios`](#scenarios) |  | Scenario files in the Quilltap General store's Scenarios folder, and the catalogue of every scenario in the instance | 2 |
| [`search-replace`](#search-replace) |  | Search and replace: within one chat or character, or across the whole instance | 1 |
| [`session`](#session) |  | The current session: always the instance's single user | 1 |
| [`settings`](#settings) | The Foundry | Settings: chat settings, instance-wide settings, general state and text replacement rules | 13 |
| [`system`](#system) |  | The server itself: start-up, unlock, backup and restore, background jobs, plugins, export and import, and system tools | 22 |
| [`tags`](#tags) |  | Tags on characters, chats, connection, image and embedding profiles, and files | 2 |
| [`terminals`](#terminals) | Ariel | Terminal sessions opened in a chat | 2 |
| [`theme-drafts`](#theme-drafts) | Calliope | Theme drafts edited in the Atelier: tokens, stylesheet, manifest, fonts, icons and images, kept under Themes/ in Quilltap General | 2 |
| [`themes`](#themes) | Calliope | Installed themes, .qtap-theme bundles, and the theme registries they can be installed from | 2 |
| [`tools`](#tools) |  | The LLM tools a chat can enable: built-in and plugin-provided | 1 |
| [`ui`](#ui) |  | Endpoints that serve the interface itself: global search | 1 |
| [`user`](#user) |  | The instance's single user: profile, avatar and theme preference | 1 |
| [`wardrobe`](#wardrobe) |  | The Wardrobe at Quilltap General: garments and outfits, their folders and pictures, and the tools that design them | 3 |

### `api-keys`

**Saquel Ytzama.** Provider API keys, stored encrypted and shown masked.

#### `/api/v1/api-keys`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List API keys, masked |  | json |
| POST | — | write | Store a new API key for a provider |  | json |
| POST | `auto-associate` | write | Attach API keys to connection, image and embedding profiles that lack a valid one |  | json |
| POST | `export` | read | Export every API key as a JSON file sealed with a passphrase |  | json |
| POST | `import` | write | Import API keys from a sealed export file, skipping, replacing or renaming duplicates |  | json |
| POST | `import-preview` | read | Open a sealed export file and list its keys and which are duplicates |  | json |

- `GET` response: `ApiKeyListResponse`

#### `/api/v1/api-keys/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one API key, masked |  | json |
| POST | `test` | read | Test an API key against its provider and record its last use when valid; calls the provider |  | json |
| PUT | — | write | Update an API key's label, active flag or key value |  | json |
| DELETE | — | destructive | Delete an API key |  | json |

### `atlas`

**The Atlas.** The Atlas at Quilltap General: named things that are not characters, their folders and pictures.

#### `/api/v1/atlas`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's Atlas entries |  | json |
| GET | `export-lorebook` | read | The tier's entries (or one folder's) as a SillyTavern World Info file |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| GET | `lore-defaults` | read | The Brahma profile a lore draft filed in the named tier would use |  | json |
| GET | `overlaps` | read | The terms the tier's entries share with other reachable entries or with characters |  | json |
| POST | — | write | Create an Atlas entry in the tier's store |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `copy-to-tier` | write | Copy an item to another tier's store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `draft-from-lore` | read | Stream Brahma's draft of an entry from lore; calls the LLM provider; files nothing |  | sse |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `import-lorebook` | write | File a SillyTavern World Info file or character book as Atlas entries in the tier |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `move-to-tier` | write | Move an item to another tier's store |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string
- `GET ?action=export-lorebook` query: `folder` string; `includeArchived` string
- `GET ?action=lore-defaults` query: `scope` string; `id` string
- `POST ?action=import-lorebook` body: `lorebook` any, required; `name` string | null; `folder` string | null

#### `/api/v1/atlas/[entryId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one Atlas entry |  | json |
| PUT | — | write | Update an Atlas entry; `archived` archives it, `imageFileId` picks its current picture |  | json |
| DELETE | — | destructive | Delete an Atlas entry |  | json |

#### `/api/v1/atlas/[entryId]/images`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the item's pictures, newest first, and which is current |  | json |
| GET | `save-targets` | read | List the stores the viewer's Save may file a copy of a picture in |  | json |
| POST | `delete-image` | destructive | Delete one of the item's pictures |  | json |
| POST | `generate` | write | Generate a picture of the item and make it current; calls the image provider |  | json |
| POST | `save-to-store` | write | File a copy of one of the item's pictures in a store's photos |  | json |
| POST | `set-current` | write | Make one of the item's pictures its current one |  | json |
| POST | `upload` | write | Upload a picture for the item (multipart) and make it current |  | json |

- `GET` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `GET ?action=save-targets` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=delete-image` body: `linkId` string, required; `fileId` refused (400)
- `POST ?action=delete-image` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=generate` body: `imageProfileId` string | null
- `POST ?action=generate` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=save-to-store` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=set-current` body: `linkId` string, required; `fileId` refused (400)
- `POST ?action=set-current` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=upload` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string

### `brahma-console`

**Brahma.** The Console: character-less, memory-free model chats, including Writing Assistant conversations.

#### `/api/v1/brahma-console`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the Console chats, most recent first |  | json |
| POST | — | write | Create a Console chat, or a Writing Assistant conversation with its context |  | json |
| POST | `discard-upload` | destructive | Remove an attachment dropped before sending, while it is still under Brahma/ |  | json |
| POST | `upload` | write | Store an attachment (multipart) under Brahma/ in Quilltap General |  | json |

- `POST` body: `connectionProfileId` string (uuid); `mode` 'writing'; `context` object[]
- `POST ?action=discard-upload` body: `fileId` string (uuid), required

#### `/api/v1/brahma-console/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one chat's details: mode and resolved Writing Assistant context |  | json |
| POST | `save-output` | write | Save a Writing Assistant output to a document store as Markdown; 409 when a file is there unless overwriting, or (code CHANGED_ELSEWHERE) when it changes while it is overwritten |  | json |
| POST | `stop-turn` | write | Stop the reply being written, keeping what streamed; answers how many runs it stopped |  | json |
| PATCH | — | write | Rename the chat |  | json |
| PATCH | `set-context` | write | Replace a Writing Assistant conversation's context |  | json |
| PATCH | `set-model` | write | Switch the chat's connection profile |  | json |
| DELETE | — | destructive | Delete the chat with its attachments still under Brahma/ |  | json |

- `POST ?action=save-output` body: `messageId` string, required; `mountPointId` string (uuid), required; `folderPath` string; `filename` string, required; `onConflict` 'fail' | 'overwrite'
- `PATCH` body: `title` string, required
- `PATCH ?action=set-context` body: `context` object[], required
- `PATCH ?action=set-model` body: `connectionProfileId` string (uuid), required

#### `/api/v1/brahma-console/[id]/messages`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Load the chat's messages with their attachments resolved |  | json |
| POST | — | write | Send a message and stream the reply; calls the LLM provider |  | sse |

- `POST` body: `content` string, required; `fileIds` (string (uuid))[]

### `calliope`

**Calliope.** Calliope's conversations: a character-less, memory-free theme assistant about one theme draft, and her proposals.

#### `/api/v1/calliope`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the conversations about a theme draft, most recent first |  | json |
| GET | `picture-route` | read | Report what a Send would do with an attached picture: whether the model reads it, and which describer would write a description instead; calls no provider |  | json |
| POST | — | write | Open a conversation about a theme draft |  | json |
| POST | `discard-upload` | destructive | Remove an upload dropped before sending, while it is still under Calliope/ |  | json |
| POST | `upload` | write | Store a reference picture (multipart) under Calliope/ in Quilltap General |  | json |

- `GET` query: `draftId` string, required
- `GET ?action=picture-route` query: `chatId` string (uuid); `tried` string
- `POST` body: `draftId` string, required; `connectionProfileId` string (uuid)
- `POST ?action=discard-upload` body: `fileId` string (uuid), required

#### `/api/v1/calliope/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one conversation's details |  | json |
| POST | `discard` | write | Discard a proposal |  | json |
| POST | `keep` | write | Keep a proposal: re-judge it against the draft, record the decision and return its operations; 409 when stale |  | json |
| POST | `stop-turn` | write | Stop the reply being written, keeping what streamed; answers how many runs it stopped |  | json |
| POST | `try` | read | Get a proposal's result for the live preview: its tokens and scoped custom CSS; records nothing |  | json |
| PATCH | — | write | Rename the conversation |  | json |
| PATCH | `set-model` | write | Switch the conversation's connection profile |  | json |
| DELETE | — | destructive | Delete the conversation with its attachments still under Calliope/ |  | json |

- `POST ?action=discard` body: `proposalId` string, required
- `POST ?action=keep` body: `proposalId` string, required
- `POST ?action=try` body: `proposalId` string, required
- `PATCH` body: `title` string, required
- `PATCH ?action=set-model` body: `connectionProfileId` string (uuid), required

#### `/api/v1/calliope/[id]/messages`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Load the messages, with each proposal judged against the draft as it now is |  | json |
| POST | — | write | Send a message and stream Calliope's reply; calls the LLM provider. A picture her model cannot read is first described by one describer, the one the composer named; 409 with nothing sent when that route is stale or the describer fails |  | sse |

- `POST` body: `content` string, required; `fileIds` (string (uuid))[]; `pictureRoute` object

### `characters`

**Aurora.** Characters: their fields, vaults, prompts, scenarios, photos, plugin data, wardrobe, inventory, disguises and Atlas.

#### `/api/v1/characters`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List characters, newest first, filtered by archive state, NPC flag and controller |  | json |
| POST | — | write | Create a character from the full set of writable fields |  | json |
| POST | `ai-wizard` | read | Generate character fields with the AI wizard; calls the LLM provider and saves nothing |  | json |
| POST | `ai-wizard-stream` | read | Generate character fields with the AI wizard as an event stream; calls the LLM provider and saves nothing |  | sse |
| POST | `import` | write | Import a SillyTavern character from a PNG card, a CharX archive, a JSON file or a JSON body |  | json |
| POST | `quick-create` | write | Create a character with only a name and an optional connection profile | yes | json |
| POST | `reset-builtins` | destructive | Delete the built-in characters and import them again under their old ids |  | json |

- `GET` query: `archived` string; `npc` string; `controlledBy` string
- `GET` response: `CharacterListResponse`
- `POST` response: `CharacterCreatedResponse`
- `POST ?action=ai-wizard` body: `primaryProfileId` string (uuid), required; `visionProfileId` string (uuid); `sourceType` 'existing' | 'upload' | 'gallery' | 'document' | 'skip', required; `imageId` string (uuid); `documentId` string (uuid); `characterName` string, required; `existingData` object; `background` string, required; `fieldsToGenerate` ('name' | 'title' | 'identity' | 'description' | 'manifesto' | 'personality' | 'scenarios' | 'exampleDialogues' | 'firstMessage' | 'systemPrompt' | 'properties' | 'physicalDescription' | 'wardrobeItems')[], required; `characterId` string (uuid)
- `POST ?action=ai-wizard-stream` body: `primaryProfileId` string (uuid), required; `visionProfileId` string (uuid); `sourceType` 'existing' | 'upload' | 'gallery' | 'document' | 'skip', required; `imageId` string (uuid); `documentId` string (uuid); `characterName` string, required; `existingData` object; `background` string, required; `fieldsToGenerate` ('name' | 'title' | 'identity' | 'description' | 'manifesto' | 'personality' | 'scenarios' | 'exampleDialogues' | 'firstMessage' | 'systemPrompt' | 'properties' | 'physicalDescription' | 'wardrobeItems')[], required; `characterId` string (uuid)
- `POST ?action=quick-create` body: `name` string, required; `defaultConnectionProfileId` string (uuid)

#### `/api/v1/characters/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one character with its default image and chat count |  | json |
| GET | `cascade-preview` | read | Count the chats, images and memories that deleting the character would take with it |  | json |
| GET | `chats` | read | List a page of the character's chats, most recently active first, optionally searched |  | json |
| GET | `default-partner` | read | Get the character's default partner id | yes | json |
| GET | `depiction-guidelines` | read | Read the depiction-guidelines file from the character's vault |  | json |
| GET | `export` | read | Download the character as a SillyTavern JSON file or PNG card |  | bytes |
| GET | `get-tags` | read | List the character's tags |  | json |
| GET | `stats` | read | Count the character's memories, chats, wardrobe, inventory, photos, vault files and groups |  | json |
| GET | `vault-health` | read | Report which vault keystone files are present and parse, from the character's row |  | json |
| POST | `add-tag` | write | Add a tag to the character |  | json |
| POST | `archive` | destructive | Pack the character into an encrypted bundle and prune its vault |  | json |
| POST | `avatar` | write | Set or clear the character's avatar image |  | json |
| POST | `favorite` | write | Toggle the favourite mark |  | json |
| POST | `generate-external-prompt` | read | Generate a standalone system prompt for use outside Quilltap; calls the LLM provider |  | json |
| POST | `optimize-stream` | write | Stream suggested refinements from memories and instructions, optionally saved to a vault file; calls the LLM and embedding providers |  | sse |
| POST | `refresh-archive` | write | Queue a re-render and re-embed of every chat the character is in |  | json |
| POST | `rehydrate` | destructive | Restore an archived character from its bundle |  | json |
| POST | `remove-tag` | write | Remove a tag from the character |  | json |
| POST | `rename` | destructive | Find and replace text across the character, its memories and its chats; a dry run by default |  | json |
| POST | `repair-vault` | write | Seed missing vault keystone files; never touches a present one |  | json |
| POST | `set-default-partner` | write | Set or clear the default user-controlled partner |  | json |
| POST | `toggle-carina` | write | Toggle whether the character can answer Carina queries |  | json |
| POST | `toggle-controlled-by` | write | Switch the character between user and LLM control |  | json |
| PUT | — | write | Update the character's fields |  | json |
| PUT | `depiction-guidelines` | write | Write the depiction-guidelines file in the character's vault; empty content clears it |  | json |
| PUT | `patch-metadata` | write | Set and remove keys in the character's fact sheet |  | json |
| DELETE | — | destructive | Delete the character, optionally with the chats and images only it uses |  | json |

- `GET` response: `CharacterResponse`
- `GET ?action=chats` query: `search` string; `limit` string; `offset` string
- `GET ?action=export` query: `format` string
- `POST ?action=add-tag` body: `tagId` string (uuid), required
- `POST ?action=archive` response: `CharacterArchivedResponse`
- `POST ?action=avatar` body: `imageId` string | null, required
- `POST ?action=avatar` response: `CharacterAvatarResponse`
- `POST ?action=generate-external-prompt` body: `connectionProfileId` string (uuid), required; `systemPromptId` string (uuid), required; `scenarioId` string (uuid); `maxTokens` integer, required
- `POST ?action=rehydrate` response: `CharacterRehydratedResponse`
- `POST ?action=remove-tag` body: `tagId` string (uuid), required
- `POST ?action=rename` body: `primaryRename` object; `additionalReplacements` object[]; `dryRun` boolean
- `POST ?action=set-default-partner` body: `partnerId` string (uuid) | null, required
- `PUT` response: `CharacterUpdatedResponse`
- `PUT ?action=patch-metadata` body: `set` Record<string, any>; `unset` string[]
- `DELETE` query: `cascadeChats` string; `cascadeImages` string

#### `/api/v1/characters/[id]/atlas`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's Atlas entries |  | json |
| GET | `card-lorebook` | read | Whether the character's imported SillyTavern card carried a lorebook, its name and entry count |  | json |
| GET | `export-lorebook` | read | The tier's entries (or one folder's) as a SillyTavern World Info file |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| GET | `overlaps` | read | The terms the tier's entries share with other reachable entries or with characters |  | json |
| POST | — | write | Create an Atlas entry in the tier's store |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `import-card-lorebook` | write | File the lorebook the character's imported SillyTavern card carried as Atlas entries in the character's tier |  | json |
| POST | `import-lorebook` | write | File a SillyTavern World Info file or character book as Atlas entries in the tier |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string
- `GET ?action=export-lorebook` query: `folder` string; `includeArchived` string
- `POST ?action=import-card-lorebook` body: `folder` string | null
- `POST ?action=import-lorebook` body: `lorebook` any, required; `name` string | null; `folder` string | null

#### `/api/v1/characters/[id]/atlas/[entryId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one Atlas entry |  | json |
| PUT | — | write | Update an Atlas entry; `archived` archives it, `imageFileId` picks its current picture |  | json |
| DELETE | — | destructive | Delete an Atlas entry |  | json |

#### `/api/v1/characters/[id]/avatar-rolls`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the generated avatar images cached for the character, newest first |  | json |

- `GET` query: `limit` integer; `offset` integer

#### `/api/v1/characters/[id]/avatar-rolls/[fileId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| POST | `save-to-album` | write | Copy an avatar roll into the character's photo album |  | json |
| POST | `set-avatar` | write | Copy an avatar roll into the album if needed and make it the character's avatar |  | json |
| DELETE | — | destructive | Delete an avatar roll through `deleteStoredFile` and unbind the chats showing it; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate`; an album copy stays |  | json |

- `DELETE` query: `dissociate` string

#### `/api/v1/characters/[id]/disguises`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's disguises |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| GET | `reach` | read | List the disguises the character can wear, from every tier it reaches |  | json |
| POST | — | write | Create a disguise in the tier's store |  | json |
| POST | `copy-from-character` | write | Copy a disguise from a character's vault into this tier |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string
- `GET ?action=reach` query: `projectId` string; `chatId` string

#### `/api/v1/characters/[id]/disguises/[disguiseId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one disguise |  | json |
| GET | `held-mail` | read | List the letters held for the disguise, oldest first |  | json |
| POST | `discard-held-mail` | destructive | Discard letters held for the disguise, or all of them |  | json |
| PUT | — | write | Update a disguise; `archived` archives it, `imageFileId` picks its current portrait |  | json |
| DELETE | — | destructive | Delete a disguise with its portraits and held mail |  | json |

- `POST ?action=discard-held-mail` body: `ids` 'all' | string[], required

#### `/api/v1/characters/[id]/inventory`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the character's Inventory objects, resolved; `shared=true` lists every object the character can reach, tagged by tier |  | json |
| GET | `archetypes` | read | List the archetypes reachable from this tier, for the instantiate picker |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| POST | — | write | Create an Inventory object in the tier's store |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `instantiate` | write | Make an instance of an archetype in the tier's store |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string; `shared` string; `projectId` string; `chatId` string
- `GET ?action=archetypes` query: `projectId` string; `chatId` string
- `POST` query: `projectId` string; `chatId` string

#### `/api/v1/characters/[id]/inventory/[itemId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one Inventory object, resolved |  | json |
| GET | `dependents` | read | List the instances made from an archetype |  | json |
| PUT | — | write | Update an Inventory object; `archived` archives it |  | json |
| PUT | `clear-override` | write | Clear an instance's overrides of the named archetype fields |  | json |
| PUT | `detach` | write | Detach an instance from its archetype, baking in the inherited fields |  | json |
| DELETE | — | destructive | Delete an Inventory object; `force=true` also detaches an archetype's instances |  | json |

- `PUT` query: `projectId` string; `chatId` string
- `DELETE` query: `force` string

#### `/api/v1/characters/[id]/photos`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the photos in the character's vault album |  | json |
| POST | — | write | Add a photo to the character's album from an upload, a file id or a link id |  | json |

- `GET` query: `limit` integer; `offset` integer
- `POST` response: `CharacterPhotoSavedResponse`

#### `/api/v1/characters/[id]/photos/[linkId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| DELETE | — | destructive | Remove a photo from the character's album through `deleteStoredFile`; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate`, which also clears the avatar pointers to it |  | json |

- `DELETE` query: `dissociate` string
- `DELETE` response: `CharacterPhotoRemovedResponse`

#### `/api/v1/characters/[id]/plugin-data`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get every plugin's data for the character |  | json |
| POST | — | write | Create or replace one plugin's data for the character |  | json |

- `POST` body: `pluginName` string, required; `data` any, required

#### `/api/v1/characters/[id]/plugin-data/[pluginName]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one plugin's data for the character |  | json |
| PUT | — | write | Replace one plugin's data for the character with the request body |  | json |
| DELETE | — | destructive | Delete one plugin's data for the character |  | json |

#### `/api/v1/characters/[id]/prompts`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the character's system prompts |  | json |
| POST | — | write | Add a system prompt to the character |  | json |

- `POST` body: `name` string, required; `content` string, required; `isDefault` boolean
- `POST` response: `CharacterPromptResponse`

#### `/api/v1/characters/[id]/prompts/[promptId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one system prompt |  | json |
| PUT | — | write | Update a system prompt's name, content or default flag |  | json |
| DELETE | — | destructive | Delete a system prompt |  | json |

- `PUT` body: `name` string; `content` string; `isDefault` boolean
- `PUT` response: `CharacterPromptResponse`

#### `/api/v1/characters/[id]/scenarios`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the character's scenarios; archived ones only when asked |  | json |
| POST | — | write | Add a scenario to the character |  | json |
| PUT | — | write | Update one scenario, named by the scenarioId parameter |  | json |
| DELETE | — | destructive | Remove one scenario, named by the scenarioId parameter |  | json |

- `GET` query: `includeArchived` string
- `POST` body: `title` string, required; `content` string, required; `description` string; `archived` boolean
- `POST` response: `CharacterScenarioResponse`
- `PUT` body: `title` string; `content` string; `description` string; `archived` boolean
- `PUT` query: `scenarioId` string
- `DELETE` query: `scenarioId` string

#### `/api/v1/characters/[id]/subprompts`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the character's subprompts |  | json |
| POST | — | write | Create a subprompt in the character's vault |  | json |

#### `/api/v1/characters/[id]/subprompts/[subpromptId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one subprompt |  | json |
| PUT | — | write | Update a subprompt's title or content; chats using it recompile their prompts |  | json |
| DELETE | — | destructive | Delete a subprompt and remove it from every chat seat that had it |  | json |

#### `/api/v1/characters/[id]/wardrobe`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the character's wardrobe items; `shared=true` lists every item the character can reach, tagged by tier |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| GET | `instructions` | read | Read the tier's dressing instructions |  | json |
| POST | — | write | Create a wardrobe item or outfit in the tier's store |  | json |
| POST | `apply-image-prompts` | write | Write the chosen image-prompt recommendations to the items |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `instructions` | write | Write or clear the tier's dressing instructions |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `optimize-image-prompts` | read | Review the tier's own items' image prompts and recommend changes; calls the LLM provider |  | json |
| POST | `pronoun-guidance` | write | Change the pronoun guidance on several items, and optionally their components |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string; `shared` string; `projectId` string; `chatId` string

#### `/api/v1/characters/[id]/wardrobe-images`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the generated pictures of every wardrobe item the character can reach, newest first |  | json |

#### `/api/v1/characters/[id]/wardrobe/[itemId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one wardrobe item |  | json |
| GET | `wear-history` | read | Who wore the item, how often, and where last |  | json |
| PUT | — | write | Update a wardrobe item; `archived` archives it |  | json |
| DELETE | — | destructive | Delete a wardrobe item |  | json |

### `chat-files`

Stored files seen as chat attachments: tagging one with a character and deleting it.

#### `/api/v1/chat-files/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| POST | — | read | Answers 400: an action is required |  | json |
| POST | `tag` | write | Tag a chat file with a character |  | json |
| DELETE | — | destructive | Delete a chat file by its link id through `deleteStoredFile`; the message it is attached to is a use, so it refuses (`FILE_HAS_ASSOCIATIONS`, with `filedForChats`) unless `dissociate`, which also takes it off the message |  | json |

- `POST ?action=tag` body: `tagType` 'CHARACTER', required; `tagId` string, required
- `DELETE` query: `dissociate` string
- `DELETE` response: `ChatFileDeletedResponse`

### `chats`

**The Salon.** Chats: conversations with their participants, turns, messages, Document Mode and per-chat tools.

#### `/api/v1/chats`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List salon chats (and autonomous rooms when asked), with a title search and tag exclusion |  | json |
| GET | `casting-defaults` | read | Resolve the defaults a prospective cast would get, before the chat is created |  | json |
| GET | `existing` | read | Which of the given chat ids exist, and their titles; the workspace drops saved tabs for chats that do not and names its chat tabs from the rest |  | json |
| POST | — | write | Cast a chat; answers 201 with openingState pending, and the Salon or ?action=open runs the opening |  | json |
| POST | `import` | write | Import a SillyTavern chat, multi-character with mappings or single-character; may queue memory jobs |  | json |

- `GET` query: `excludeTagIds` string; `includeAutonomous` string; `q` string; `limit` string; `offset` string
- `GET` response: `ChatListResponse`
- `GET ?action=casting-defaults` query: `characterIds` string; `userCharacterIds` string; `projectId` string; `continuationFromChatId` string; `chatType` string
- `GET ?action=existing` query: `ids` string, required

#### `/api/v1/chats/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one chat with its enriched participants and projected transcript |  | json |
| GET | `absent-mentions` | read | Absent characters the chat names: first mention, card and portrait |  | json |
| GET | `accessible-stores` | read | Document stores the Open-Document picker offers; every store that may be read with all=true |  | json |
| GET | `atlas-mentions` | read | Atlas entries in the cast's reach that the chat names: first mention and card |  | json |
| GET | `avatar-timeline` | read | Each character's dated avatars in this chat, images resolved |  | json |
| GET | `cost` | read | Get the chat's cost breakdown; per message with detailed=true |  | json |
| GET | `disguise-ledger` | read | The chat's disguise ledger rows, with portrait URLs resolved |  | json |
| GET | `export` | read | Download the chat as SillyTavern JSONL |  | bytes |
| GET | `export-markdown` | read | Download the chat as a Markdown transcript |  | bytes |
| GET | `gallery` | read | List every image in the conversation, whatever made it |  | json |
| GET | `get-avatars` | read | List the chat's per-character avatar overrides with their images resolved | yes | json |
| GET | `get-background` | read | Get the chat's story background image, or nulls when it has none |  | json |
| GET | `get-state` | read | Get the chat's state merged through the chat, project, group and general tiers |  | json |
| GET | `group-stores` | read | Document stores of the groups the operator's played characters belong to |  | json |
| GET | `informs` | read | List the Inform batches still in force for this chat |  | json |
| GET | `inventory` | read | What every cast member carries, resolved, with each reachable kit's state |  | json |
| GET | `mailbox` | read | List a played character's mailbox letters, for Compose Mail's reply picker |  | json |
| GET | `outfit` | read | Get the chat's equipped outfit state for every character |  | json |
| GET | `outfit-summary` | read | Get each character's equipped outfit with item titles resolved |  | json |
| GET | `photo-albums` | read | The photo albums of this chat, to save an image to or to look into; one that takes pictures is marked as the default, and that of a frozen store as `frozen` |  | json |
| GET | `run-tool-choices` | read | The choices Run Tool offers for a built-in tool's parameters |  | json |
| GET | `scenario-source` | read | Where the chat's scene came from, and whether its source file has changed |  | json |
| GET | `scene-closes` | read | The chat's scene closes in order, with where each filed its items |  | json |
| GET | `storyteller-round` | read | Get the chat's open storyteller round, or else its latest closed one |  | json |
| GET | `wardrobe-history` | read | One character's outfit timeline in this chat |  | json |
| POST | `add-participant` | write | Add a character, or bring back a removed one, dressed and announced; narrate: true answers with an SSE stream |  | json |
| POST | `add-tag` | write | Add a tag to the chat |  | json |
| POST | `add-tool-result` | write | Add a tool result message to the chat |  | json |
| POST | `announcement` | write | Post an announcement or an established fact, publicly or whispered |  | json |
| POST | `announcement-preview` | read | Draft a character's in-voice rewrite of an announcement without posting it; calls the LLM provider |  | json |
| POST | `bulk-reattribute` | destructive | Move messages from one participant to another and delete the memories extracted from them |  | json |
| POST | `cancel-inform` | destructive | Withdraw an Inform batch's pending targets, and its record when nothing was delivered |  | json |
| POST | `close-document` | write | Close one open document pane |  | json |
| POST | `delete-document` | destructive | Delete an open document's file and close it; the Librarian announces it |  | json |
| POST | `disguise` | write | Put on, take off, change or refresh a seat's disguise, or set who is in on it |  | json |
| POST | `equip` | write | Put on, take off or replace wardrobe items in a character's outfit |  | json |
| POST | `extract-memories-dry-run` | read | Stream an NDJSON dry run of memory extraction, writing nothing; calls the LLM provider |  | bytes |
| POST | `impersonate` | write | Start impersonating a participant |  | json |
| POST | `impersonation-voice-preview` | read | Restate an impersonated line in the character's voice without posting it; calls the LLM provider |  | json |
| POST | `inform` | write | Hand an out-of-character passage to LLM-controlled seats, once or standing |  | json |
| POST | `inventory-equip` | write | Take up Inventory objects or kits for a character |  | json |
| POST | `inventory-give` | write | Hand one of a character's own objects to another seated character |  | json |
| POST | `inventory-reset-defaults` | write | Return a character's carried Inventory to the equipped-by-default set |  | json |
| POST | `inventory-unequip` | write | Set down Inventory objects or kits for a character |  | json |
| POST | `keep-generated-images` | write | File pictures chosen in the Generate Image dialog for the chat (its subject and tags, the Lantern's notice) and enter them in the transcript as the user's generate_image result |  | json |
| POST | `merge-conversation` | write | Bring another chat's characters and summary into this chat |  | json |
| POST | `open` | write | Run the opening of a chat cast but not yet opened, answering when it is done; calls the LLM provider |  | json |
| POST | `open-document` | write | Open a document beside the chat, creating it when new; the Librarian announces it |  | json |
| POST | `open-documents` | read | List the documents open in the chat's Document Mode |  | json |
| POST | `queue-memories` | write | Queue memory extraction for every turn of the chat; the jobs call the LLM and embedding providers |  | json |
| POST | `raise-hand` | write | Raise or lower the operator's hand on the running stream |  | json |
| POST | `read-document` | read | Read a document's content for the editor |  | json |
| POST | `rebuild-summary` | destructive | Discard the running context summary and queue a rebuild from turn 1; the job calls the LLM provider |  | json |
| POST | `rebuild-system-prompt` | write | Recompile one LLM-controlled participant's cached system prompt |  | json |
| POST | `recall-replay` | read | Replay one turn's memory recall on the old and new paths, for tuning; calls the LLM and embedding providers |  | json |
| POST | `recent-documents` | read | Recent documents for the Open-Document picker, this chat's first |  | json |
| POST | `reclassify-danger` | write | Clear the chat's danger classification and queue it again; the job calls the LLM provider | yes | json |
| POST | `reextract-memories` | destructive | Wipe the chat's extracted memories and queue their rebuild; refuses first when it cannot extract |  | json |
| POST | `regenerate-avatar` | write | Queue a new avatar for a character in the chat; the job calls the image provider |  | json |
| POST | `regenerate-background` | write | Queue a new story background; the job calls the image provider |  | json |
| POST | `regenerate-title` | write | Regenerate the chat's title and apply it, clearing a manual rename; calls the LLM provider |  | json |
| POST | `remove-avatar` | write | Remove a character's avatar override in this chat |  | json |
| POST | `remove-participant` | write | Remove a participant (kept as removed), drop their pending informs and announce it |  | json |
| POST | `remove-tag` | write | Remove a tag from the chat |  | json |
| POST | `rename-document` | write | Rename an open document's file; the Librarian announces it |  | json |
| POST | `render-conversation` | write | Queue a Scriptorium render of the conversation with every chunk re-embedded; calls the embedding provider |  | json |
| POST | `resolve-document` | read | Whether a Document Mode target exists, without its content |  | json |
| POST | `retry-image-uncensored` | write | Redraw a generate_image picture, or queue the story background, on the uncensored desk; calls the image provider |  | json |
| POST | `rng` | write | Roll dice, flip coins or spin the bottle, posting the result unless preview is set |  | json |
| POST | `run-tool` | write | Run a tool at the operator's request and post its result; the tool may call a provider |  | json |
| POST | `save-image` | write | Save an image from the chat's gallery to a photo album |  | json |
| POST | `scenario` | write | Change or clear the chat's scenario, recompile the cast's prompts and announce it |  | json |
| POST | `scene-close` | write | Close the stretch through a message: file its items to witnesses and histories, or record a dismissal; `failed` and `standingFailed` name the histories that took nothing, and why |  | json |
| POST | `scene-close-dismiss-before` | write | Record a dismissal of everything before a message |  | json |
| POST | `scene-close-draft` | write | Draft the items of one slice of the stretch through a message, for a scene close; calls the LLM provider |  | json |
| POST | `scene-close-refile` | write | File a stored close to the histories that did not take their entry; what was filed is not filed again |  | json |
| POST | `scene-close-standing` | write | Propose standing facts for each history a close's world changes reach, and name in `unread` those whose facts could not be read; calls the LLM provider |  | json |
| POST | `send-mail` | write | Post a letter as a character the operator plays |  | json |
| POST | `set-active-speaker` | write | Set the participant the operator types as; a user-controlled seat joins the impersonation |  | json |
| POST | `set-avatar` | write | Set a character's avatar in this chat |  | json |
| POST | `stop-turn` | write | Stop every running stream in the chat, pausing a multi-character room first |  | json |
| POST | `storyteller-ask` | write | Ask one seat to bid on an open storyteller round anyway; calls the LLM provider |  | json |
| POST | `storyteller-lie` | write | Close an open storyteller round with nobody chosen |  | json |
| POST | `storyteller-run` | write | Run a storyteller round's selection, streaming the turns; calls the LLM provider |  | sse |
| POST | `toggle-agent-mode` | write | Set or clear the chat's agent-mode override and answer with the effective setting |  | json |
| POST | `toggle-avatar-generation` | write | Set automatic avatar generation to `enabled`, or turn it over when none is given; turning it on queues avatars, which call the image provider |  | json |
| POST | `turn-dequeue` | write | Remove a participant from the turn queue |  | json |
| POST | `turn-nudge` | write | Nudge a participant to speak next |  | json |
| POST | `turn-query` | write | Report who speaks next; a spent rotation is redrawn and stored |  | json |
| POST | `turn-queue` | write | Add a participant to the turn queue |  | json |
| POST | `turn-skip-user` | write | Skip a user-controlled participant's turn; the Host posts the pass |  | json |
| POST | `update-participant` | write | Update a participant's profiles, prompts, status, control or talkativeness |  | json |
| POST | `update-tool-settings` | write | Set the chat's disabled tools and tool groups |  | json |
| POST | `visit` | write | Opening housekeeping: re-queue lost chunk embeddings, close lost terminal sessions, announce the operator's mail |  | json |
| POST | `wardrobe-rollback` | write | Return a character to a recorded outfit |  | json |
| POST | `write-document` | write | Save a document's content from the editor; the Librarian announces it when a diff is sent. With createOnly, make a new file, refused when anything holds the name |  | json |
| PUT | — | write | Update the chat's settings, participants, Concierge state or turn mode |  | json |
| PUT | `set-state` | write | Replace the chat's own state |  | json |
| PATCH | `turn` | write | Record the last participant to take a turn |  | json |
| DELETE | — | destructive | Delete the chat, its messages and its waiting jobs in one transaction |  | json |
| DELETE | `reset-state` | destructive | Clear the chat's own state; answers with what it held |  | json |
| DELETE | `scene-close` | destructive | Remove the chat's latest scene close and retire the memories it wrote; filed documents stay |  | json |
| DELETE | `stop-impersonate` | write | Stop impersonating a participant, optionally giving the seat a connection profile |  | json |

- `GET ?action=accessible-stores` query: `all` string
- `GET ?action=cost` query: `detailed` string
- `GET ?action=mailbox` query: `characterId` string
- `GET ?action=run-tool-choices` query: `tool` string, required; `characterId` string; `args` string
- `GET ?action=wardrobe-history` query: `characterId` string
- `POST ?action=add-participant` body: `type` 'CHARACTER', required; `characterId` string (uuid), required; `connectionProfileId` string (uuid); `imageProfileId` string (uuid) | null; `displayOrder` number; `hasHistoryAccess` boolean; `joinScenario` string | null; `controlledBy` 'llm' | 'user'; `convertToSalon` boolean; `outfitSelection` object; `disguiseSelection` object; `narrate` boolean
- `POST ?action=add-tag` body: `tagId` string (uuid), required
- `POST ?action=add-tool-result` body: `tool` string, required; `initiatedBy` 'user' | 'character'; `prompt` string; `result` any; `images` object[]
- `POST ?action=announcement` body: `contentMarkdown` string, required; `sender` object, required; `targetParticipantIds` (string (uuid))[] | null
- `POST ?action=announcement-preview` body: `seedMarkdown` string, required; `characterId` string (uuid), required; `connectionProfileId` string (uuid), required; `systemPromptId` string (uuid); `targetParticipantIds` (string (uuid))[] | null
- `POST ?action=bulk-reattribute` body: `sourceParticipantId` string (uuid) | null, required; `targetParticipantId` string (uuid), required; `roleFilter` 'ASSISTANT' | 'USER' | 'both'
- `POST ?action=cancel-inform` body: `batchId` string (uuid), required
- `POST ?action=close-document` body: `chatDocumentId` string
- `POST ?action=delete-document` body: `chatDocumentId` string
- `POST ?action=disguise` body: `participantId` string, required; `op` 'put-on' | 'take-off' | 'change' | 'refresh' | 'set-audience', required; `disguise` object; `announce` 'swap' | 'reveal' | 'none'; `knownTo` 'everyone' | string[]; `dress` boolean; `changeBack` boolean
- `POST ?action=equip` body: `characterId` string, required; `mode` 'wear' | 'replace' | 'equip' | 'add_to_slot' | 'remove_from_slot' | 'clear_slot' | 'set_all', required; `slot` 'top' | 'bottom' | 'footwear' | 'accessories' | 'hair'; `itemId` string | null; `slots` object; `wornBundleIds` string[]
- `POST ?action=extract-memories-dry-run` query: `concurrency` string
- `POST ?action=impersonate` body: `participantId` string (uuid), required; `convertToSalon` boolean
- `POST ?action=impersonation-voice-preview` body: `participantId` string (uuid), required; `seedMarkdown` string, required; `connectionProfileId` string (uuid); `systemPromptId` string (uuid)
- `POST ?action=inform` body: `contentMarkdown` string, required; `targetParticipantIds` (string (uuid))[] | null, required; `permanent` boolean
- `POST ?action=inventory-equip` body: `characterId` string, required; `ids` (string (uuid))[], required
- `POST ?action=inventory-give` body: `characterId` string, required; `itemId` string (uuid), required; `toCharacterId` string, required
- `POST ?action=inventory-reset-defaults` body: `characterId` string, required
- `POST ?action=inventory-unequip` body: `characterId` string, required; `ids` (string (uuid))[], required
- `POST ?action=keep-generated-images` body: `prompt` string; `images` object[], required
- `POST ?action=merge-conversation` body: `sourceChatId` string (uuid), required; `characterIds` (string (uuid))[]; `outfitSelections` object[]; `disguiseSelections` object[]
- `POST ?action=raise-hand` body: `raised` boolean
- `POST ?action=regenerate-avatar` body: `characterId` string, required; `imageProfileId` string; `equippedSlots` object
- `POST ?action=remove-avatar` body: `characterId` string, required
- `POST ?action=remove-participant` body: `participantId` string (uuid), required
- `POST ?action=remove-tag` body: `tagId` string (uuid), required
- `POST ?action=rename-document` body: `newTitle` string, required; `chatDocumentId` string
- `POST ?action=retry-image-uncensored` body: one of: (1) `toolMessageId` string, required · (2) `kind` 'background', required; `refusalMessageId` string
- `POST ?action=rng` body: `type` integer | 'flip_coin' | 'spin_the_bottle', required; `rolls` integer; `preview` boolean
- `POST ?action=run-tool` body: `toolName` string, required; `arguments` Record<string, any>; `characterId` string; `private` boolean
- `POST ?action=scenario` body: `scenario` string | null; `scenarioRef` object | null; `reload` boolean; `scenarioId` string (uuid) | null; `projectScenarioPath` string | null; `groupScenarioPath` string | null; `groupScenarioGroupId` string (uuid) | null; `generalScenarioPath` string | null
- `POST ?action=scene-close` body: `throughMessageId` string, required; `title` string; `dismiss` boolean; `items` object[]; `standing` object[]
- `POST ?action=scene-close-dismiss-before` body: `beforeMessageId` string, required
- `POST ?action=scene-close-draft` body: `throughMessageId` string, required; `afterMessageId` string | null
- `POST ?action=scene-close-refile` body: `sceneCloseId` string (uuid), required
- `POST ?action=scene-close-standing` body: `items` object[], required
- `POST ?action=send-mail` body: `fromCharacterId` string (uuid), required; `toCharacterId` string (uuid); `toDisguiseId` string (uuid); `bodyMarkdown` string, required; `inReplyToPath` string | null
- `POST ?action=set-active-speaker` body: `participantId` string (uuid), required
- `POST ?action=set-avatar` body: `characterId` string, required; `imageId` string, required
- `POST ?action=storyteller-ask` body: `roundId` string, required; `participantId` string, required
- `POST ?action=storyteller-lie` body: `roundId` string, required
- `POST ?action=storyteller-run` body: `roundId` string, required; `participantIds` string[], required; `order` 'sequential' | 'simultaneous'; `keepOrder` boolean
- `POST ?action=toggle-agent-mode` body: `enabled` boolean | null
- `POST ?action=toggle-avatar-generation` body: `enabled` boolean
- `POST ?action=update-tool-settings` body: `disabledTools` string[]; `disabledToolGroups` string[]
- `POST ?action=wardrobe-rollback` body: `characterId` string, required; `index` integer, required
- `PUT` body: `chat` object; `removeParticipantId` string (uuid); `roleplayTemplateId` string | null; `imageProfileId` string (uuid) | null; `conciergeState` 'moderated' | 'unmoderated' | 'locked'; `turnMode` 'rotation' | 'turns' | 'storyteller'
- `PATCH ?action=turn` body: `lastTurnParticipantId` string (uuid) | null, required
- `DELETE ?action=scene-close` query: `sceneCloseId` string
- `DELETE ?action=stop-impersonate` body: `participantId` string (uuid), required; `newConnectionProfileId` string (uuid)

#### `/api/v1/chats/[id]/autonomous-room`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get an autonomous room's run status, schedule and budget |  | json |
| POST | `pause` | write | Pause the room's current run |  | json |
| POST | `resume` | write | Resume a paused or budget-exhausted room's run |  | json |
| POST | `start` | write | Start an autonomous room's run; its turns call the LLM provider |  | json |
| POST | `stop` | write | Stop the room's current run |  | json |
| POST | `update-settings` | write | Edit the room's title, schedule, budget caps, visibility and destructive-tool permission |  | json |

- `POST ?action=update-settings` body: `title` string; `scheduleCron` string | null; `scheduleFreshnessWindowMs` integer | null; `budgetMaxTurns` integer | null; `budgetMaxTokens` integer | null; `budgetMaxWallClockMs` integer | null; `budgetEstimatedSpendCapUSD` number | null; `runVisibility` 'owner_only' | 'household' | 'open' | null; `runDestructiveToolsAllowed` boolean; `budgetExcludeCacheHits` boolean

#### `/api/v1/chats/[id]/custom-tools`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the custom tools the chat's characters can reach, one row per variant |  | json |
| GET | `interventions` | read | List the chat's custom-tool runs held for the operator |  | json |
| GET | `presets` | read | One custom tool's run presets as a character sees them, with the stores that can hold one |  | json |
| POST | `intervention-preview` | read | Recompute a held run under overrides without settling it |  | json |
| POST | `intervention-reask` | write | Ask a held run's oracle again and recompute; calls the LLM provider |  | json |
| POST | `intervention-resolve` | write | Settle a held run: deal it with overrides, deal it as rolled, or veto it |  | json |
| POST | `run` | write | Run a custom tool at the operator's request; Pascal posts the outcome, and an oracle tool calls the LLM provider |  | json |

- `GET ?action=presets` query: `tool` string; `asCharacterId` string
- `POST ?action=run` body: `tool` string, required; `parameters` Record<string, any> | null; `private` boolean; `asCharacterId` string | null

#### `/api/v1/chats/[id]/files`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the chat's files: uploads, attachments and generated images |  | json |
| POST | — | write | Upload a file to the chat (multipart form) |  | json |
| POST | `attach-mount-file` | write | Attach a document-store file to the chat; describing an image calls the LLM provider |  | json |

- `POST ?action=attach-mount-file` body: `mountPointId` string, required; `relativePath` string, required

#### `/api/v1/chats/[id]/messages`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| POST | — | write | Send a message, or continue, and stream the reply; calls the LLM provider |  | sse |

#### `/api/v1/chats/[id]/messages/[messageId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| POST | `cancel-external-turn` | destructive | Unpause the chat and delete a Courier placeholder turn |  | json |
| POST | `override-danger-flag` | write | Mark a message's danger flags as overridden by the operator |  | json |
| POST | `resolve-external-turn` | write | Fill a Courier placeholder turn with a pasted reply, cleaned as the character's own words, and unpause the chat; the answer's cutAt names the other character at whose line the reply was cut |  | json |
| POST | `retry-uncensored` | write | Regenerate an assistant message as a new swipe on the uncensored desk (SSE with stream=1); asks first, as the swipe action does, when the turn has memories; calls the LLM provider |  | json |
| POST | `save-image` | write | Save an image attached to the message to a photo album |  | json |

- `POST ?action=resolve-external-turn` body: `replyContent` string, required
- `POST ?action=retry-uncensored` query: `memoryAction` string; `skipConfirmation` string; `warnedOf` string; `stream` string

#### `/api/v1/chats/[id]/qtap-target`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Serve the bytes of a qtap:// target the chat can reach |  | bytes |

- `GET` query: `filePath` string, required; `scope` 'project' | 'document_store' | 'general'; `mountPoint` string; `download` string

### `connection-profiles`

Connection profiles: an LLM provider, model, key and settings that chats and characters run on.

#### `/api/v1/connection-profiles`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List connection profiles with their keys and tags; in sort order |  | json |
| POST | — | write | Create a connection profile; 409 when the name is taken; 400 when a named key was saved for another provider |  | json |
| POST | `auto-configure` | read | Suggest settings for an unsaved profile from catalogs, web search and the default LLM; calls the LLM provider |  | json |
| POST | `reorder` | write | Set the sort index of several profiles at once |  | json |
| POST | `reset-sort` | write | Reset the sort order: default first, then others, then cheap ones, each alphabetically |  | json |
| POST | `test-connection` | read | Test a provider, key and base URL, stored or unsaved (the provider door's chat probe; the app uses `POST /api/v1/models?action=probe`); calls the LLM provider | yes | json |
| POST | `test-message` | read | Send a short test message with a given provider, model and stored key (the provider door's chat probe with a model); calls the LLM provider | yes | json |

- `GET` response: `ConnectionProfileListResponse`
- `POST` response: `ConnectionProfileCreatedResponse`
- `POST ?action=auto-configure` body: `provider` string, required; `modelName` string, required; `baseUrl` string | null; `apiKeyId` string | null
- `POST ?action=test-connection` body: `provider` string, required; `apiKeyId` string; `apiKey` string; `baseUrl` string
- `POST ?action=test-message` body: `provider` string, required; `apiKeyId` string; `baseUrl` string; `modelName` string, required; `parameters` object

#### `/api/v1/connection-profiles/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one connection profile with its key information and tags |  | json |
| GET | `context-window` | read | The context window the profile's requests are budgeted against, and where it came from; for an Ollama profile that states none, looks at the server (never loads a model) |  | json |
| GET | `get-tags` | read | Get the profile's tags for the editor |  | json |
| POST | `add-tag` | write | Tag the profile |  | json |
| POST | `auto-configure` | write | Fill in the profile's settings from catalogs, web search and the default LLM and save them; calls the LLM provider |  | json |
| POST | `remove-tag` | write | Remove a tag from the profile |  | json |
| PUT | — | write | Update a connection profile; any subset of fields, `null` clears one; 409 when the new name is taken; 400 when a named key was saved for another provider |  | json |
| DELETE | — | destructive | Delete a connection profile |  | json |

- `GET` response: `ConnectionProfileResponse`
- `POST ?action=add-tag` body: `tagId` string (uuid), required
- `POST ?action=remove-tag` body: `tagId` string (uuid), required
- `PUT` response: `ConnectionProfileResponse`
- `DELETE` response: `ConnectionProfileDeletedResponse`

### `custom-tools`

**Pascal the Croupier.** Pascal's Workbench: custom tool definitions kept in document stores, and the bench that tests them.

#### `/api/v1/custom-tools`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List every custom tool definition in every store that may be read, valid or broken, with attachment badges |  | json |
| GET | `destinations` | read | List the stores a definition can be saved to, grouped by what each is attached to |  | json |
| POST | `audit` | read | Run a definition ten thousand times against fixed inputs and report where the outcomes landed |  | json |
| POST | `preview` | read | Dry-run a definition once and return its outcome; writes nothing; may call the LLM provider when asked to consult live |  | json |

### `disguises`

Disguises at Quilltap General: faces a character can wear in a chat, their folders, portraits and held mail.

#### `/api/v1/disguises`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's disguises |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| POST | — | write | Create a disguise in the tier's store |  | json |
| POST | `copy-from-character` | write | Copy a disguise from a character's vault into this tier |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `copy-to-tier` | write | Copy an item to another tier's store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `move-to-tier` | write | Move an item to another tier's store |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string

#### `/api/v1/disguises/[disguiseId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one disguise |  | json |
| GET | `held-mail` | read | List the letters held for the disguise, oldest first |  | json |
| POST | `discard-held-mail` | destructive | Discard letters held for the disguise, or all of them |  | json |
| PUT | — | write | Update a disguise; `archived` archives it, `imageFileId` picks its current portrait |  | json |
| DELETE | — | destructive | Delete a disguise with its portraits and held mail |  | json |

- `POST ?action=discard-held-mail` body: `ids` 'all' | string[], required

#### `/api/v1/disguises/[disguiseId]/images`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the item's pictures, newest first, and which is current |  | json |
| GET | `save-targets` | read | List the stores the viewer's Save may file a copy of a picture in |  | json |
| POST | `delete-image` | destructive | Delete one of the item's pictures |  | json |
| POST | `generate` | write | Generate a picture of the item and make it current; calls the image provider |  | json |
| POST | `save-to-store` | write | File a copy of one of the item's pictures in a store's photos |  | json |
| POST | `set-current` | write | Make one of the item's pictures its current one |  | json |
| POST | `upload` | write | Upload a picture for the item (multipart) and make it current |  | json |

- `GET` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `GET ?action=save-targets` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=delete-image` body: `linkId` string, required; `fileId` refused (400)
- `POST ?action=delete-image` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=generate` body: `imageProfileId` string | null
- `POST ?action=generate` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=save-to-store` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=set-current` body: `linkId` string, required; `fileId` refused (400)
- `POST ?action=set-current` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=upload` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string

### `documents`

Document Mode operations on open documents (here the chat-less editor), not the document stores themselves.

#### `/api/v1/documents`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | `accessible-stores` | read | List every document store that may be read and the General library for the document picker |  | json |
| POST | `delete-document` | destructive | Delete a document's file |  | json |
| POST | `open-document` | write | Open a document, or create a blank one when no path is given, and record it in recent history |  | json |
| POST | `read-diagram-source` | read | Read the source of a diagram file a Markdown image links to: a qtap:// target as the operator, a path relative to the document that holds the link, or an http(s) URL fetched on the server with a byte cap |  | json |
| POST | `read-document` | read | Read a document's content for the editor |  | json |
| POST | `recent-documents` | read | List recently opened documents across all chats |  | json |
| POST | `rename-document` | write | Rename a document's file and update recent history |  | json |
| POST | `resolve-document` | read | Report whether a qtap:// target exists and what kind of thing it is |  | json |
| POST | `write-document` | write | Write a document's content; refused when the file changed since it was read. With createOnly, make a new file, refused when anything holds the name |  | json |

### `embedding-profiles`

Embedding profiles: the provider and model that turn memories, documents and help into vectors.

#### `/api/v1/embedding-profiles`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List embedding profiles with their keys and tags; a Built-in profile adds its vocabulary stats, and each profile its embedding status counts |  | json |
| GET | `fetch-models` | read | Fetch the models a provider has installed, Ollama and the like (the provider door's live embedding list); calls the embedding provider | yes | json |
| GET | `list-models` | write | List the plugins' declared embedding models, for one provider or all, and cache them (the provider door's built-in embedding list) | yes | json |
| GET | `list-providers` | read | List the names of the providers that support embeddings (the provider catalogue, filtered) | yes | json |
| POST | — | write | Create an embedding profile; 409 when the name is taken; 400 when a named key was saved for another provider |  | json |
| POST | `test` | read | Embed one short text with an unsaved profile's settings (the provider door's embedding probe); calls the embedding provider | yes | json |

- `GET` response: `EmbeddingProfileListResponse`
- `GET ?action=fetch-models` query: `provider` string; `baseUrl` string; `apiKeyId` string
- `GET ?action=list-models` query: `provider` string
- `POST` response: `EmbeddingProfileCreatedResponse`

#### `/api/v1/embedding-profiles/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one embedding profile with its key information and tags |  | json |
| POST | `reapply` | destructive | Queue slicing and renormalising stored vectors to the profile's truncated dimension; backs up each database first |  | json |
| POST | `refit` | write | Queue a vocabulary refit and re-embedding for a built-in (TF-IDF) profile |  | json |
| POST | `reindex` | write | Queue re-embedding of everything, or only rows whose stored dimension differs; the jobs call the embedding provider |  | json |
| PUT | — | write | Update an embedding profile; any subset of fields, `null` clears one; 409 when the new name is taken; 400 when a named key was saved for another provider; queues re-embedding when the default's output changes |  | json |
| DELETE | — | destructive | Delete an embedding profile |  | json |

- `GET` response: `EmbeddingProfileResponse`
- `POST ?action=reindex` body: `scope` 'all' | 'mismatched-dim'
- `PUT` response: `EmbeddingProfileUpdatedResponse`
- `DELETE` response: `ProfileDeletedMessageResponse`

### `files`

Stored files by link id: uploads, project files, archive bundles and their bytes by id.

#### `/api/v1/files`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List stored files (every link with meta, in any store) and archive bundles (from their `bundle.json` sidecars), newest first, filtered by category, project (its own store), folder (in its store; `/archives/` for a bundle) or `filter=general` (no project's store); `id` and `fileId` are the link id (an archive bundle answers its id, `characters.archiveFileId`). `category=ARCHIVE` lists only the bundles; `category=BACKUP` is accepted and lists nothing (backups are downloads and `data/backups/`, never stored files) |  | json |
| GET | `find-by-sha256` | read | Where content with this SHA-256 is already stored: every live link to those bytes, in any store, oldest first, with its store, path, size and whether Quilltap filed it (has meta); an empty list when nothing holds it. Hash a file before uploading it to learn whether it is already here. Reads only |  | json |
| POST | `relink-from-backup` | write | Point stored references that name a deleted file row back at a document-store link holding the same content, matched through the row's content hash in an older main-database backup; `dryRun` (default true) plans only |  | json |
| POST | `upload` | write | Upload a file (multipart) to a project or the Uploads store; a same-named file filed in the same place is replaced; answers with the stored file's link id |  | json |

- `GET` query: `projectId` string; `folderPath` string; `filter` string; `category` string
- `GET ?action=find-by-sha256` query: `sha256` string, required
- `GET ?action=find-by-sha256` response: `StoredContentMatchesResponse`
- `POST ?action=relink-from-backup` body: `backup` string, required; `dryRun` boolean
- `POST ?action=relink-from-backup` response: `RelinkFromBackupResponse`
- `POST ?action=upload` response: `FileUploadedResponse`

#### `/api/v1/files/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Serve a stored file's bytes by its link id (or, through its alias, a `files.id` from before 4.17), or an archive bundle's encrypted bytes by its id; `download=1` makes it an attachment |  | bytes |
| GET | `thumbnail` | read | Serve a WebP thumbnail of an image file by its link id (or, through its alias, a `files.id` from before 4.17), generating and caching it under that id when needed |  | bytes |
| DELETE | — | destructive | Delete a stored file by its link id (or, through its alias, a `files.id` from before 4.17) through `deleteStoredFile`: the link goes, its meta and aliases with it, and the bytes when no other link holds them; refuses a file in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate` (or `force`) is set. An archive bundle's id deletes the bundle and its sidecar, refused while an archived character holds it (`ARCHIVE_BUNDLE_HELD`) unless `force` is set |  | json |

- `GET` query: `download` string
- `GET ?action=thumbnail` query: `size` string
- `DELETE` query: `force` string; `dissociate` string
- `DELETE` response: `FileDeletedResponse`

### `groups`

Character groups: members, standing instructions, state, and a document store with Scenarios and Knowledge folders.

#### `/api/v1/groups`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List groups, newest first, with member counts; optionally only those any of the given characters belongs to |  | json |
| GET | `scenarios` | read | List the scenarios of every group any of the given characters belongs to, by group name |  | json |
| POST | — | write | Create a group with its document store and Scenarios and Knowledge folders |  | json |

- `GET` query: `characterIds` string
- `GET ?action=scenarios` query: `characterIds` string; `includeArchived` string
- `POST` body: `name` string, required; `description` string | null; `instructions` string | null; `color` string | null; `icon` string | null; `iconSvg` string | null

#### `/api/v1/groups/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one group with its member count |  | json |
| GET | `get-state` | read | Get the group's own state |  | json |
| GET | `history` | read | Read the group's running history, with the filings that want attention |  | json |
| GET | `members` | read | List the group's member characters, archived ones flagged |  | json |
| POST | `addMember` | write | Add a character to the group; archived characters are refused |  | json |
| POST | `history-filing` | write | Mark a history entry reviewed, delete it, or accept or discard a standing-facts proposal (accepting may call a provider) |  | json |
| POST | `history-sweep` | write | Queue a sweep of the group's history now; the sweep calls a provider |  | json |
| PUT | — | write | Update a group's name, description, instructions, color or icon |  | json |
| PUT | `history` | write | Start the group's running history, or change its sweep and the projects it reads |  | json |
| PUT | `set-state` | write | Replace the group's state |  | json |
| DELETE | — | destructive | Delete a group, its memberships, its store links and its running history; its own store is left orphaned |  | json |
| DELETE | `removeMember` | write | Remove a character from the group |  | json |
| DELETE | `reset-state` | destructive | Clear the group's state, returning the previous state |  | json |

- `POST ?action=addMember` body: `characterId` string (uuid), required
- `POST ?action=history-filing` body: `filingId` string (uuid), required; `op` 'mark-reviewed' | 'delete' | 'clear' | 'accept' | 'discard', required; `text` string
- `PUT` body: `name` string; `description` string | null; `instructions` string | null; `color` string | null; `icon` string | null; `iconSvg` string | null
- `PUT ?action=history` body: `start` boolean; `sweepEnabled` boolean; `sourceProjectIds` (string (uuid))[]; `sweepFrom` string
- `DELETE ?action=removeMember` body: `characterId` string (uuid), required

#### `/api/v1/groups/[id]/atlas`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's Atlas entries |  | json |
| GET | `export-lorebook` | read | The tier's entries (or one folder's) as a SillyTavern World Info file |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| GET | `overlaps` | read | The terms the tier's entries share with other reachable entries or with characters |  | json |
| POST | — | write | Create an Atlas entry in the tier's store |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `import-lorebook` | write | File a SillyTavern World Info file or character book as Atlas entries in the tier |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string
- `GET ?action=export-lorebook` query: `folder` string; `includeArchived` string
- `POST ?action=import-lorebook` body: `lorebook` any, required; `name` string | null; `folder` string | null

#### `/api/v1/groups/[id]/atlas/[entryId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one Atlas entry |  | json |
| PUT | — | write | Update an Atlas entry; `archived` archives it, `imageFileId` picks its current picture |  | json |
| DELETE | — | destructive | Delete an Atlas entry |  | json |

#### `/api/v1/groups/[id]/disguises`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's disguises |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| POST | — | write | Create a disguise in the tier's store |  | json |
| POST | `copy-from-character` | write | Copy a disguise from a character's vault into this tier |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string

#### `/api/v1/groups/[id]/disguises/[disguiseId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one disguise |  | json |
| GET | `held-mail` | read | List the letters held for the disguise, oldest first |  | json |
| POST | `discard-held-mail` | destructive | Discard letters held for the disguise, or all of them |  | json |
| PUT | — | write | Update a disguise; `archived` archives it, `imageFileId` picks its current portrait |  | json |
| DELETE | — | destructive | Delete a disguise with its portraits and held mail |  | json |

- `POST ?action=discard-held-mail` body: `ids` 'all' | string[], required

#### `/api/v1/groups/[id]/inventory`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's Inventory objects, resolved |  | json |
| GET | `archetypes` | read | List the archetypes reachable from this tier, for the instantiate picker |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| POST | — | write | Create an Inventory object in the tier's store |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `instantiate` | write | Make an instance of an archetype in the tier's store |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string
- `GET ?action=archetypes` query: `projectId` string; `chatId` string
- `POST` query: `projectId` string; `chatId` string

#### `/api/v1/groups/[id]/inventory/[itemId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one Inventory object, resolved |  | json |
| GET | `dependents` | read | List the instances made from an archetype |  | json |
| PUT | — | write | Update an Inventory object; `archived` archives it |  | json |
| PUT | `clear-override` | write | Clear an instance's overrides of the named archetype fields |  | json |
| PUT | `detach` | write | Detach an instance from its archetype, baking in the inherited fields |  | json |
| DELETE | — | destructive | Delete an Inventory object; `force=true` also detaches an archetype's instances |  | json |

- `PUT` query: `projectId` string; `chatId` string
- `DELETE` query: `force` string

#### `/api/v1/groups/[id]/mount-points`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the document stores linked to the owner, and its official store |  | json |
| POST | — | write | Link a document store to the owner |  | json |
| DELETE | — | write | Unlink a document store from the owner (`?mountPointId=`); the store itself is kept |  | json |

- `POST` body: `mountPointId` string, required
- `DELETE` query: `mountPointId` string

#### `/api/v1/groups/[id]/scenarios`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the group's scenarios with frontmatter parsed; archived ones only with includeArchived |  | json |
| POST | — | write | Create a scenario file in the group's Scenarios folder, provisioning its store and Knowledge folder first |  | json |

- `GET` query: `includeArchived` string

#### `/api/v1/groups/[id]/scenarios/[scenarioPath]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read one scenario file |  | json |
| POST | `rename` | write | Rename a scenario file |  | json |
| PUT | — | write | Update a scenario's content and frontmatter |  | json |
| DELETE | — | destructive | Delete a scenario file |  | json |

- `POST ?action=rename` query: `includeArchived` string
- `PUT` query: `includeArchived` string
- `DELETE` query: `includeArchived` string

#### `/api/v1/groups/[id]/wardrobe`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's wardrobe items |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| GET | `instructions` | read | Read the tier's dressing instructions |  | json |
| POST | — | write | Create a wardrobe item or outfit in the tier's store |  | json |
| POST | `apply-image-prompts` | write | Write the chosen image-prompt recommendations to the items |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `instructions` | write | Write or clear the tier's dressing instructions |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `optimize-image-prompts` | read | Review the tier's own items' image prompts and recommend changes; calls the LLM provider |  | json |
| POST | `pronoun-guidance` | write | Change the pronoun guidance on several items, and optionally their components |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string

#### `/api/v1/groups/[id]/wardrobe/[itemId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one wardrobe item |  | json |
| GET | `wear-history` | read | Who wore the item, how often, and where last |  | json |
| PUT | — | write | Update a wardrobe item; `archived` archives it |  | json |
| DELETE | — | destructive | Delete a wardrobe item |  | json |

### `health`

The health check for monitoring (outside /api/v1, unwrapped, takes no actions).

#### `/api/health`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Check the database, file storage and table structure; 200 when start-up has finished and all are healthy, 423 while locked, 409 for an instance-lock conflict, a version block or a missing or empty database file, with the reason in errorMessage, 503 otherwise |  | json |

### `help-chats`

Help chats: conversations with help-enabled characters about the page the user is on.

#### `/api/v1/help-chats`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List help chats, most recently updated first |  | json |
| GET | `eligibility` | read | List the help-enabled characters and whether a tool-capable connection profile can serve them |  | json |
| POST | — | write | Create a help chat for a page with the chosen characters |  | json |

- `POST` body: `characterIds` (string (uuid))[], required; `pageUrl` string, required

#### `/api/v1/help-chats/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one help chat with its participants and message count |  | json |
| POST | `stop-turn` | write | Stop the reply being written, keeping what streamed; answers how many runs it stopped |  | json |
| PATCH | — | write | Rename a help chat |  | json |
| PATCH | `update-context` | write | Change the help chat's page and note the navigation in the chat |  | json |
| DELETE | — | destructive | Delete a help chat |  | json |

- `PATCH` body: `title` string, required
- `PATCH ?action=update-context` body: `pageUrl` string, required

#### `/api/v1/help-chats/[id]/messages`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List a help chat's messages |  | json |
| POST | — | write | Send a message to a help chat and stream the reply; calls the LLM provider |  | sse |

- `POST` body: `content` string, required

### `help-docs`

The bundled help documents the Guide shows and searches.

#### `/api/v1/help-docs`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List help documents, metadata only |  | json |
| GET | `chat-count` | read | Count the Salon chats (help chats and other types excluded) |  | json |
| GET | `search` | read | Find help documents whose title or text contains a term, with a snippet; title hits first |  | json |

- `GET ?action=search` query: `q` string

#### `/api/v1/help-docs/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one help document with its content |  | json |

### `image-profiles`

**The Lantern.** Image profiles: the image provider, model, key and defaults that pictures are generated with.

#### `/api/v1/image-profiles`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List image profiles with their keys and tags; `sortByCharacter` puts those matching a character's tags first |  | json |
| GET | `generate-progress` | read | Stream the stages of a generation started with this `progressId` (SSE: `stage` events, then `done` or `error`) |  | sse |
| GET | `list-models` | write | List a provider's image models, live with a key (or none, for a provider that needs none) or its built-in list, and cache a live list (the provider door's image list); calls the image provider | yes | json |
| GET | `list-providers` | read | List the image providers with their declared models and legacy names (the provider catalogue, filtered) | yes | json |
| GET | `options-schema` | read | Get the option fields and LoRA support the profile editor and the Generate Image dialog show for a provider and model |  | json |
| POST | — | write | Create an image profile; 409 when the name is taken; 400 when a named key was saved for another provider |  | json |
| POST | `lora-metadata` | read | Ask HuggingFace what it knows about a LoRA source; renders no verdict |  | json |
| POST | `validate-key` | read | Check a stored key by listing the provider's models (the provider door's image probe); calls the image provider | yes | json |

- `GET` query: `sortByCharacter` string
- `GET` response: `ImageProfileListResponse`
- `GET ?action=generate-progress` query: `id` string
- `GET ?action=list-models` query: `provider` string; `apiKeyId` string
- `GET ?action=options-schema` query: `provider` string; `model` string
- `POST` response: `ImageProfileCreatedResponse`

#### `/api/v1/image-profiles/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one image profile with its key information and tags |  | json |
| POST | `generate` | write | Generate images with this profile and store them; calls the image provider, and the LLM provider to expand placeholders or (`useScene`) to craft the prompt from the chat's scene. `parameters` overrides the profile's options for this call only; `fileForChat: false` leaves the pictures unfiled until kept; `failed` counts the pictures that came back empty or could not be stored; a failure answers `failure` (stage, kind, the provider's message, duration) |  | json |
| PUT | — | write | Update an image profile; any subset of fields, `null` clears one; 409 when the new name is taken; 400 when a named key was saved for another provider |  | json |
| DELETE | — | destructive | Delete an image profile |  | json |

- `GET` response: `ImageProfileResponse`
- `PUT` response: `ImageProfileResponse`
- `DELETE` response: `ProfileDeletedMessageResponse`

### `images`

**The Lantern.** Stored files as images: the image gallery's view, with uploads, URL imports, generation and their tags.

#### `/api/v1/images`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List stored pictures (links whose meta says IMAGE) with their tags and usage counts, optionally by tag; `id` and `fileId` are the link id. The pickers moved to Library views in 4.18 | yes | json |
| POST | — | write | Upload an image (multipart) or import one from a URL (JSON); answers with its link id |  | json |
| POST | `generate` | write | Generate images with an image profile (`profileId`; a connection profile id is a 400) and store them, answering with their link ids and, as `failed`, how many came back empty or could not be stored (a 502 when none could be); calls the image provider, and the LLM provider to screen the prompt when the Concierge asks |  | json |

- `GET` query: `tagId` string
- `POST` response: `ImageCreatedResponse`

#### `/api/v1/images/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one image by its link id (or an old `files.id` through its alias), from its link and meta, with its usages and the character albums that hold a copy; a picture with no meta answers a slim album record |  | json |
| POST | `add-tag` | write | Tag an image with a chat or theme |  | json |
| POST | `remove-tag` | write | Remove a tag from an image |  | json |
| DELETE | — | destructive | Delete a picture by its link id (an album picture included) through `deleteStoredFile`; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate`. A row no link holds is deleted after the pointers at it are cleared |  | json |

- `POST ?action=add-tag` body: `tagType` 'CHAT' | 'THEME', required; `tagId` string, required
- `POST ?action=remove-tag` body: `tagId` string, required
- `DELETE` query: `dissociate` string

### `inventory`

**the Inventory.** The Inventory at Quilltap General: objects and archetypes, their folders and pictures.

#### `/api/v1/inventory`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's Inventory objects, resolved |  | json |
| GET | `archetypes` | read | List the archetypes reachable from this tier, for the instantiate picker |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| POST | — | write | Create an Inventory object in the tier's store |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `copy-to-tier` | write | Copy an item to another tier's store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `instantiate` | write | Make an instance of an archetype in the tier's store |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `move-to-tier` | write | Move an item to another tier's store |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string
- `GET ?action=archetypes` query: `projectId` string; `chatId` string
- `POST` query: `projectId` string; `chatId` string

#### `/api/v1/inventory/[itemId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one Inventory object, resolved |  | json |
| GET | `dependents` | read | List the instances made from an archetype |  | json |
| PUT | — | write | Update an Inventory object; `archived` archives it |  | json |
| PUT | `clear-override` | write | Clear an instance's overrides of the named archetype fields |  | json |
| PUT | `detach` | write | Detach an instance from its archetype, baking in the inherited fields |  | json |
| DELETE | — | destructive | Delete an Inventory object; `force=true` also detaches an archetype's instances |  | json |

- `PUT` query: `projectId` string; `chatId` string
- `DELETE` query: `force` string

#### `/api/v1/inventory/[itemId]/images`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the item's pictures, newest first, and which is current |  | json |
| GET | `save-targets` | read | List the stores the viewer's Save may file a copy of a picture in |  | json |
| POST | `delete-image` | destructive | Delete one of the item's pictures |  | json |
| POST | `generate` | write | Generate a picture of the item and make it current; calls the image provider |  | json |
| POST | `save-to-store` | write | File a copy of one of the item's pictures in a store's photos |  | json |
| POST | `set-current` | write | Make one of the item's pictures its current one |  | json |
| POST | `upload` | write | Upload a picture for the item (multipart) and make it current |  | json |

- `GET` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `GET ?action=save-targets` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=delete-image` body: `linkId` string, required; `fileId` refused (400)
- `POST ?action=delete-image` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=generate` body: `imageProfileId` string | null
- `POST ?action=generate` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=save-to-store` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=set-current` body: `linkId` string, required; `fileId` refused (400)
- `POST ?action=set-current` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=upload` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string

### `llm-logs`

Logs of the requests sent to LLM providers and their responses.

#### `/api/v1/llm-logs`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List LLM logs by message, chat, character, type or standalone, paginated |  | json |

- `GET` query: `messageId` string; `chatId` string; `characterId` string; `type` string; `standalone` string; `includeMessages` string; `limit` string; `offset` string
- `GET` response: `LLMLogListResponse`

#### `/api/v1/llm-logs/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one LLM log |  | json |
| DELETE | — | destructive | Delete one LLM log |  | json |

### `memories`

**The Commonplace Book.** Character memories, their embeddings, and the maintenance, extraction and recall settings that govern them.

#### `/api/v1/memories`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List a character's memories (filtered, sorted, paged), or count a chat's |  | json |
| GET | `backfill-embeddings` | read | Report memories still missing embeddings and embedding jobs in flight |  | json |
| GET | `character-memory-counts` | read | List characters with memory counts by tier, nearest their cap first |  | json |
| GET | `consolidation-config` | read | Read the consolidation settings |  | json |
| GET | `embeddings` | read | Report how many of a character's memories have embeddings |  | json |
| GET | `extraction-limits-config` | read | Read the per-hour memory extraction rate limits |  | json |
| GET | `extraction-mode-config` | read | Read the extraction grain settings |  | json |
| GET | `maintenance-config` | read | Read the memory maintenance settings |  | json |
| GET | `maintenance-status` | read | Read the maintenance ledger: last run and outcome per phase, for one character or all |  | json |
| GET | `recall-config` | read | Read the recall relevance settings |  | json |
| GET | `regenerate-all` | read | Report the regenerate-all jobs still pending or running |  | json |
| POST | — | write | Create a manual memory through the admission gate; answers 200 when it folds into an existing row; calls the embedding provider |  | json |
| POST | `anchor-gate-probe` | read | Measure whether the episodic anchor line suppresses gate reinforcement on a character's recent memories; calls the embedding provider |  | json |
| POST | `backfill-embeddings` | write | Enqueue embedding jobs for a batch of memories missing an embedding |  | json |
| POST | `consolidation-config` | write | Update the consolidation settings |  | json |
| POST | `embeddings` | write | Generate missing embeddings for a character's memories now; calls the embedding provider |  | json |
| POST | `extraction-limits-config` | write | Update the per-hour memory extraction rate limits |  | json |
| POST | `extraction-mode-config` | write | Update the extraction grain settings |  | json |
| POST | `maintain` | write | Run memory maintenance: a dry run reports in-process (may call the LLM provider); otherwise enqueues a job per character |  | json |
| POST | `maintenance-config` | write | Update the memory maintenance settings; per-phase toggles merge into the stored ones |  | json |
| POST | `recall-config` | write | Update the recall relevance settings |  | json |
| POST | `regenerate-all` | destructive | Cancel any regenerate sweep in flight (a scene close's own extraction jobs are left) and enqueue a fresh one that wipes and re-extracts each chat's extracted memories; manual, keystone, cold and scene-close memories and digests with surviving members are kept |  | json |
| POST | `repair` | write | Find links to missing memories and memories without embeddings; a live run scrubs the links and queues embedding jobs |  | json |
| POST | `search` | read | Search a character's memories, cold rows included, without stamping access; calls the embedding provider |  | json |
| PUT | `embeddings` | read | Reload a character's vector index from its memory rows and report the counts |  | json |
| DELETE | — | destructive | Delete a chat's extracted memories; manual, keystone, cold and scene-close memories and digests with surviving members are kept |  | json |

- `GET` query: `characterId` string; `chatId` string; `search` string; `minImportance` string; `source` string; `tier` string; `keystone` string; `sortBy` string; `sortOrder` string; `limit` string; `offset` string
- `GET` response: `MemoryListResponse`
- `GET ?action=embeddings` query: `characterId` string
- `GET ?action=maintenance-status` query: `characterId` string
- `POST ?action=anchor-gate-probe` body: `characterId` string (uuid), required; `limit` integer
- `POST ?action=backfill-embeddings` body: `characterId` string (uuid); `batchSize` integer
- `POST ?action=consolidation-config` body: `enabled` boolean; `connectionProfileId` string | null; `clusterThreshold` number; `tfidfClusterThreshold` number; `minClusterSize` integer; `maxClusterSize` integer; `matureAfterDays` number; `maxClustersPerRun` integer; `watermark` integer; `coldRetentionDays` integer | null
- `POST ?action=embeddings` body: `characterId` string (uuid), required
- `POST ?action=extraction-limits-config` body: `enabled` boolean; `maxPerHour` integer; `softStartFraction` number; `softFloor` number
- `POST ?action=extraction-mode-config` body: `otherPass` 'turn' | 'fold' | 'hybrid'; `perTurnOtherFloor` number; `foldCandidatesPerSubject` integer
- `POST ?action=maintenance-config` body: `enabled` boolean; `phases` object; `perCharacterCap` integer; `perCharacterCapOverrides` Record<string, integer | null>
- `POST ?action=recall-config` body: `scopePolicy` 'down-weight' | 'exclude'; `expandRelated` boolean; `perTurnConversationSummaries` boolean
- `POST ?action=repair` body: `characterId` string (uuid); `dryRun` boolean
- `POST ?action=search` body: `characterId` string (uuid), required; `query` string, required; `limit` number; `minImportance` number; `minScore` number; `source` 'AUTO' | 'MANUAL' | 'CONSOLIDATED'
- `POST ?action=search` response: `MemorySearchResponse`
- `PUT ?action=embeddings` body: `characterId` string (uuid), required; `confirm` true, required
- `DELETE` query: `chatId` string

#### `/api/v1/memories/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one memory with its tag details; does not stamp access |  | json |
| PUT | — | write | Edit a memory through the edit chokepoint; changed text is re-embedded by the embedding provider; 409 when `loaded` is sent and a changed field no longer holds that value |  | json |
| DELETE | — | destructive | Delete a memory, scrubbing every link to it and evicting its vector |  | json |

- `PUT` body: `content` string; `summary` string; `keywords` string[]; `tags` (string (uuid))[]; `importance` number; `aboutCharacterId` string (uuid) | null; `chatId` string (uuid) | null; `relatedMemoryIds` (string (uuid))[]; `keystone` boolean; `loaded` object
- `PUT` response: `MemoryUpdatedResponse`

### `messages`

Salon chat messages: listing, sending, editing, swiping, re-attributing and deleting them.

#### `/api/v1/messages`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List a chat's stored message events, unprojected |  | json |
| GET | `transcript` | read | Read a chat's projected transcript, or only an unchanged flag when knownVersion still matches |  | json |
| POST | — | write | Send or continue a message in a chat and stream the reply; calls the LLM provider |  | sse |

- `GET` query: `chatId` string
- `GET ?action=transcript` query: `chatId` string; `knownVersion` string
- `POST` query: `chatId` string

#### `/api/v1/messages/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one message |  | json |
| GET | `edit-impact` | read | Report what editing the message would disturb: later model calls that read it and memories it formed |  | json |
| POST | `reattribute` | destructive | Re-attribute the message to another participant and retire the memories it formed |  | json |
| POST | `swipe` | write | Generate an alternative reply, streamed with stream=1, or switch to the swipe at swipeIndex; asks first, as DELETE does, when the turn has memories; calls the LLM provider |  | sse |
| PUT | — | write | Edit a message's content, optionally regenerating the memories it formed |  | json |
| DELETE | — | destructive | Delete a message or its swipe group, asking first when memories came from it |  | json |

- `POST ?action=reattribute` body: `newParticipantId` string (uuid), required
- `POST ?action=swipe` body: `swipeIndex` integer
- `POST ?action=swipe` query: `memoryAction` string; `skipConfirmation` string; `warnedOf` string; `stream` string
- `PUT` body: `content` string, required; `regenerateMemories` boolean
- `DELETE` query: `memoryAction` string; `skipConfirmation` string; `warnedOf` string
- `DELETE` response: `MessageDeleteResponse`

### `model-classes`

LLM model classes: the capability tiers a connection profile may name.

#### `/api/v1/model-classes`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the model class definitions |  | json |

### `models`

Provider models: the cached model lists, the one door that lists and probes a provider for chat, image and embedding profiles, and, for providers that manage their own models, the provider's server.

#### `/api/v1/models`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List cached models, optionally for one provider |  | json |
| POST | — | write | List a provider's chat, image or embedding models (`capability`, default chat) and cache them as each kind does; calls the provider |  | json |
| POST | `download` | write | Ask the provider's server to download a model; calls the LLM provider |  | json |
| POST | `load` | write | Load a model into the provider server's memory; calls the LLM provider |  | json |
| POST | `probe` | read | Probe a provider for a chat, image or embedding profile, with a stored or unsaved key; calls the provider |  | json |
| POST | `remove` | destructive | Delete a model from the provider server's cache; calls the LLM provider |  | json |
| POST | `server-state` | read | Get the models a provider's own server holds and what each is doing; calls the LLM provider |  | json |
| POST | `unload` | write | Unload a model, or pause its download; calls the LLM provider |  | json |

- `GET` query: `provider` string
- `POST` body: `provider` string, required; `apiKeyId` string | null; `baseUrl` string | null; `capability` 'chat' | 'image' | 'embedding'; `source` 'auto' | 'provider' | 'builtin'
- `POST ?action=download` body: `provider` string, required; `apiKeyId` string | null; `baseUrl` string | null; `model` string, required
- `POST ?action=load` body: `provider` string, required; `apiKeyId` string | null; `baseUrl` string | null; `model` string, required
- `POST ?action=probe` body: `capability` 'chat' | 'image' | 'embedding'; `provider` string, required; `apiKeyId` string | null; `apiKey` string; `baseUrl` string | null; `modelName` string | null; `parameters` object; `dimensions` integer | null
- `POST ?action=remove` body: `provider` string, required; `apiKeyId` string | null; `baseUrl` string | null; `model` string, required
- `POST ?action=server-state` body: `provider` string, required; `apiKeyId` string | null; `baseUrl` string | null
- `POST ?action=unload` body: `provider` string, required; `apiKeyId` string | null; `baseUrl` string | null; `model` string, required

### `mount-points`

**The Scriptorium.** Document stores: folders on disk or in the database, with their files, folders, blobs and search index.

#### `/api/v1/mount-points`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List every document store with its embedded chunk count, marking the Uploads store, the stores that may be deconverted (`mayDeconvert`), the built-in stores that are in a folder (`strandedInFolder`), the built-in stores (`builtIn`), which cannot be frozen, and the vaults of archived characters (`ownerArchived`), which take nothing new |  | json |
| GET | `search-files` | read | Find documents by file name or path (the composer's # menu) |  | json |
| GET | `stray-files` | read | Count the files lying loose in the files directory, in no store, as copies of stored bytes (duplicates) or bytes held nowhere else (unique); thumbnails, archive bundles, migration archives and the directory of a project that names no store are not counted; all zeros with `waitingForStartupFiling: true` until the start-up filing has finished |  | json |
| POST | — | write | Create a document store |  | json |
| POST | `semantic-search` | read | Search document chunks by meaning; calls the embedding provider |  | json |
| POST | `settle-stray-files` | destructive | Remove the loose files that copy stored bytes, and file the unique ones into the Uploads store under `recovered/` (`mode: file`) or delete them (`mode: discard`); 409 until the start-up filing has finished |  | json |

- `GET ?action=search-files` query: `q` string; `limit` string; `mountPointIds` string
- `POST` body: `name` string, required; `basePath` string; `mountType` 'filesystem' | 'obsidian' | 'database'; `storeType` 'documents' | 'character'; `includePatterns` string[]; `excludePatterns` string[]; `enabled` boolean
- `POST ?action=semantic-search` body: `query` string, required; `mountPointIds` string[]; `projectId` string; `pathPrefix` string; `top` integer; `threshold` number
- `POST ?action=settle-stray-files` body: `mode` 'file' | 'discard', required

#### `/api/v1/mount-points/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one store with its embedded chunk count, its capability flags, `mayDeconvert`, `strandedInFolder`, `builtIn` and `ownerArchived` |  | json |
| GET | `leftovers` | read | List the hidden files that cut-off saves left in a folder-backed store: the unfinished new text (`unfinished-save`) and the text from before the save (`earlier-text`); files of a save that is running are not listed, and a folder that cannot be read is a 409 |  | json |
| POST | `convert` | write | Move a folder-backed store's documents into the database |  | json |
| POST | `copy-file` | write | Copy a file into this or another store; `force` replaces a file already there |  | json |
| POST | `copy-folder` | write | Copy a folder within this store or into another |  | json |
| POST | `deconvert` | write | Move a database store's documents out to a server-local folder |  | json |
| POST | `delete-file` | destructive | Delete a file, through `deleteStoredFile` for an indexed one; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate` |  | json |
| POST | `delete-folder` | destructive | Delete a folder; `recursive` deletes everything inside it too, refused with `FILE_HAS_ASSOCIATIONS` when a file is in use unless `dissociate` |  | json |
| POST | `embed` | write | Queue embedding jobs for the store's files, optionally under one path; the jobs call the embedding provider |  | json |
| POST | `keep-leftover` | write | Turn one file that a cut-off save left into a visible file of the store, under its document's name or beside the document; replaces nothing |  | json |
| POST | `link-file` | write | Hard-link a file into this or another store |  | json |
| POST | `move-file` | write | Move a file to a path in this or another store |  | json |
| POST | `move-folder` | write | Move a folder within this store or into another |  | json |
| POST | `reindex` | write | Re-extract and re-chunk the store's files, optionally under one path; `force` redoes files already current |  | json |
| POST | `remove-leftover` | destructive | Delete for good one file that a cut-off save left, as `?action=leftovers` listed it; refused when it has changed since or belongs to a running save |  | json |
| POST | `scan` | write | Scan the store for new and changed files and queue their embedding |  | json |
| POST | `sync` | destructive | Mirror a database store to a server-local directory; can propagate deletes either way |  | json |
| POST | `unlink-file` | write | Take a file out of its hard-link group; it keeps its content |  | json |
| POST | `write-file` | write | Write a file from a multipart upload; `force` replaces a file already there |  | json |
| PATCH | — | write | Update a store's name, base path, type, patterns or `enabled` flag (off means that the store is frozen) |  | json |
| DELETE | — | destructive | Delete a store and its indexed data |  | json |

- `POST ?action=copy-file` body: `sourcePath` string, required; `destMountPointId` string, required; `destPath` string, required; `force` boolean
- `POST ?action=copy-folder` body: `fromPath` string, required; `toPath` string, required; `destMountPointId` string
- `POST ?action=deconvert` body: `targetPath` string, required
- `POST ?action=delete-file` body: `path` string, required; `dissociate` boolean
- `POST ?action=delete-folder` body: `path` string, required; `recursive` boolean; `dissociate` boolean
- `POST ?action=embed` body: `path` string; `force` boolean
- `POST ?action=keep-leftover` body: `path` string, required; `sizeBytes` integer, required; `mtimeMs` integer, required
- `POST ?action=link-file` body: `sourcePath` string, required; `destMountPointId` string, required; `destPath` string, required
- `POST ?action=move-file` body: `sourcePath` string, required; `destMountPointId` string, required; `destPath` string, required
- `POST ?action=move-folder` body: `fromPath` string, required; `toPath` string, required; `destMountPointId` string
- `POST ?action=reindex` body: `path` string; `force` boolean
- `POST ?action=remove-leftover` body: `path` string, required; `sizeBytes` integer, required; `mtimeMs` integer, required
- `POST ?action=sync` body: `targetPath` string, required; `dryRun` boolean; `direction` 'both' | 'to-disk' | 'to-store'; `prefer` 'newer' | 'store' | 'disk'; `propagateDeletes` boolean; `useManifest` boolean
- `POST ?action=unlink-file` body: `path` string, required
- `PATCH` body: `name` string; `basePath` string; `mountType` 'filesystem' | 'obsidian' | 'database'; `storeType` 'documents' | 'character'; `includePatterns` string[]; `excludePatterns` string[]; `enabled` boolean

#### `/api/v1/mount-points/[id]/blobs`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the store's blob metadata, optionally in one folder |  | json |
| POST | — | write | Upload a file (multipart) through the store's ingest; replaces a file at the same path |  | json |

- `GET` query: `folder` string

#### `/api/v1/mount-points/[id]/blobs/[...path]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Serve the bytes of the blob or text document at a path |  | bytes |
| PATCH | — | write | Set the description of the blob, or the SVG kept as a document, at a path |  | json |
| DELETE | — | destructive | Delete the blob or text document at a path, through `deleteStoredFile` for an indexed file; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate` |  | json |

- `GET` query: `download` string
- `PATCH` body: `description` string, required
- `DELETE` query: `dissociate` string

#### `/api/v1/mount-points/[id]/files`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the store's files and folders for the file browser |  | json |

#### `/api/v1/mount-points/[id]/files/[...path]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read a file as UTF-8 or base64 in a JSON envelope, with an optional line window (`notUtf8` marks text of a file that is not valid UTF-8); `raw=1` answers its bytes |  | json |
| GET | `links` | read | List every place the file's content appears and which are hard-linked to it |  | json |
| GET | `render-html` | read | Render a .docx file as HTML for the read-only viewer |  | json |
| PUT | — | write | Write a file from JSON or multipart; a file already there needs `force` |  | json |
| PATCH | — | write | Rename a file, set its description, or both |  | json |
| DELETE | — | destructive | Delete the file at a path, through `deleteStoredFile` for an indexed file; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate` |  | json |

- `GET` query: `encoding` 'utf-8' | 'base64'; `offset` integer; `limit` integer; `raw` boolean; `download` string
- `PUT` response: `MountFileWrittenResponse`
- `PATCH` body: `description` string; `rename` string
- `DELETE` query: `dissociate` string

#### `/api/v1/mount-points/[id]/folders`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| POST | — | write | Create a folder in a store |  | json |

- `POST` body: `path` string, required
- `POST` response: `MountFolderCreatedResponse`

### `photos`

Stored files as gallery entries: the /photos view, the user's saved pictures and every album it can show.

#### `/api/v1/photos`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the user's gallery, or one store's album with `album`, by query, tags and page |  | json |
| GET | `albums` | read | List every album the gallery can show: characters, projects and stores |  | json |
| POST | — | write | Save a stored file (by link id) to the gallery; refuses one already saved |  | json |

- `GET` query: `album` string; `q` string; `tag` string; `limit` string; `offset` string
- `POST` body: `linkId` string, required; `fileId` refused (400); `caption` string | null; `tags` string[]; `chatId` string | null

#### `/api/v1/photos/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one gallery entry with its link summary |  | json |
| DELETE | — | destructive | Remove a gallery entry through `deleteStoredFile`; refuses one in use (`FILE_HAS_ASSOCIATIONS`) unless `dissociate` |  | json |

- `DELETE` query: `dissociate` string

### `plugins`

**The Foundry.** Plugins: the registered ones, npm search, install, upgrade, enablement and per-plugin configuration.

#### `/api/v1/plugins`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List registered plugins with stats and load errors, optionally only the enabled ones |  | json |
| GET | `check-upgrades` | read | Check installed plugins for newer versions; calls the npm registry |  | json |
| POST | `install` | write | Install or upgrade a plugin from npm (a version exactly, else the newest whose contract stamp this Quilltap accepts, refused when older than the installed one) and reload the plugins |  | json |
| POST | `reload` | write | Rescan the plugin folders and reload every plugin, as a switch or an install does (quilltap plugins link) |  | json |
| POST | `search` | read | Search the npm registry for Quilltap plugins; a 502 when npm cannot be searched |  | json |
| POST | `uninstall` | destructive | Uninstall a plugin and reload the plugins; answers 202 pending when files were removed but the reload did not complete |  | json |

- `GET` query: `filter` string
- `POST ?action=install` body: `packageName` string, required; `version` string
- `POST ?action=search` body: `query` string, required; `type` 'provider' | 'theme' | 'tool' | 'all'
- `POST ?action=uninstall` body: `packageName` string, required

#### `/api/v1/plugins/[name]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one plugin's manifest facts, enabled flag and capabilities |  | json |
| GET | `get-config` | read | Get a plugin's config schema and effective configuration; a stored secret is answered as a placeholder |  | json |
| POST | `set-config` | write | Validate and save a plugin's configuration against its config schema; a secret sent as its placeholder is kept as stored |  | json |
| PUT | — | write | Enable or disable a plugin, save the choice and reload the plugins |  | json |

- `POST ?action=set-config` body: `config` Record<string, any>, required
- `PUT` body: `enabled` boolean, required

### `projects`

**Prospero.** Projects: a character roster, chats and files, instructions, state, and a document store of their own.

#### `/api/v1/projects`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List projects, newest first, with chat, file and character counts |  | json |
| POST | — | write | Create a project with its document store and Scenarios folder |  | json |

- `POST` body: `name` string, required; `description` string | null; `instructions` string | null; `allowAnyCharacter` boolean; `characterRoster` (string (uuid))[]; `color` string | null; `icon` string | null; `iconSvg` string | null

#### `/api/v1/projects/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one project with its roster expanded and chat, file and character counts |  | json |
| GET | `aesthetic` | read | Read the project's Lantern or Aurora aesthetic file |  | json |
| GET | `get-background` | read | Get the project's story background URL according to its display mode |  | json |
| GET | `get-state` | read | Get the project's state |  | json |
| GET | `history` | read | Read the project's running history, with the filings that want attention |  | json |
| GET | `list-characters` | read | List the project's roster characters | yes | json |
| GET | `list-chats` | read | List the project's chats, most recent activity first, paged, with participants and tags |  | json |
| GET | `list-files` | read | List the project's files from its document store, else from the files table |  | json |
| POST | `add-character` | write | Add a character to the roster; archived characters are refused |  | json |
| POST | `add-chat` | write | Move a chat into the project | yes | json |
| POST | `add-file` | write | Move a file from Quilltap Uploads or another project's store into the project's store | yes | json |
| POST | `history-filing` | write | Mark a history entry reviewed, delete it, or accept or discard a standing-facts proposal (accepting may call a provider) |  | json |
| POST | `history-sweep` | write | Queue a sweep of the project's history now; the sweep calls a provider |  | json |
| POST | `update-tool-settings` | write | Set the project's default disabled tools and tool groups |  | json |
| PUT | — | write | Update a project's fields and defaults |  | json |
| PUT | `aesthetic` | write | Write the project's Lantern or Aurora aesthetic file; empty content deletes it |  | json |
| PUT | `history` | write | Start the project's running history, or change its sweep |  | json |
| PUT | `set-state` | write | Replace the project's state |  | json |
| DELETE | — | destructive | Delete a project, its store links and its running history, detaching its chats and files; its own store is left orphaned; answers the stores whose files name it still, each with the reason (frozen, converting or unwritable) |  | json |
| DELETE | `remove-character` | write | Remove a character from the roster |  | json |
| DELETE | `remove-chat` | write | Take a chat out of the project; 409 when it is not in this project, and it stays where it is |  | json |
| DELETE | `remove-file` | write | Move a file out of the project's store into Quilltap Uploads |  | json |
| DELETE | `reset-state` | destructive | Clear the project's state, returning the previous state |  | json |

- `GET ?action=aesthetic` query: `kind` string
- `GET ?action=list-chats` query: `limit` string; `offset` string
- `POST ?action=add-character` body: `characterId` string (uuid), required
- `POST ?action=add-chat` body: `chatId` string (uuid), required
- `POST ?action=add-file` body: `linkId` string, required; `fileId` refused (400)
- `POST ?action=history-filing` body: `filingId` string (uuid), required; `op` 'mark-reviewed' | 'delete' | 'clear' | 'accept' | 'discard', required; `text` string
- `POST ?action=update-tool-settings` body: `defaultDisabledTools` string[], required; `defaultDisabledToolGroups` string[], required
- `PUT` body: `name` string; `description` string | null; `instructions` string | null; `allowAnyCharacter` boolean; `characterRoster` (string (uuid))[]; `color` string | null; `icon` string | null; `iconSvg` string | null; `defaultAgentModeEnabled` boolean | null; `defaultAvatarGenerationEnabled` boolean | null; `defaultImageProfileId` string (uuid) | null; `defaultRoleplayTemplateId` string (uuid) | null; `defaultAlertCharactersOfLanternImages` boolean | null; `answerConfirmationOverride` 'ON' | 'OFF' | null; `brahmaConnectionProfileId` string (uuid) | null; `webSearchProviderName` string | null; `backgroundDisplayMode` 'latest_chat' | 'theme'
- `PUT ?action=aesthetic` query: `kind` string
- `PUT ?action=history` body: `start` boolean; `sweepEnabled` boolean; `sourceProjectIds` (string (uuid))[]; `sweepFrom` string
- `DELETE` response: `DeletedFromFilesResponse`
- `DELETE ?action=remove-character` body: `characterId` string (uuid), required
- `DELETE ?action=remove-chat` body: `chatId` string (uuid), required
- `DELETE ?action=remove-file` body: `linkId` string, required; `fileId` refused (400)

#### `/api/v1/projects/[id]/atlas`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's Atlas entries |  | json |
| GET | `export-lorebook` | read | The tier's entries (or one folder's) as a SillyTavern World Info file |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| GET | `overlaps` | read | The terms the tier's entries share with other reachable entries or with characters |  | json |
| POST | — | write | Create an Atlas entry in the tier's store |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `import-lorebook` | write | File a SillyTavern World Info file or character book as Atlas entries in the tier |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string
- `GET ?action=export-lorebook` query: `folder` string; `includeArchived` string
- `POST ?action=import-lorebook` body: `lorebook` any, required; `name` string | null; `folder` string | null

#### `/api/v1/projects/[id]/atlas/[entryId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one Atlas entry |  | json |
| PUT | — | write | Update an Atlas entry; `archived` archives it, `imageFileId` picks its current picture |  | json |
| DELETE | — | destructive | Delete an Atlas entry |  | json |

#### `/api/v1/projects/[id]/disguises`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's disguises |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| POST | — | write | Create a disguise in the tier's store |  | json |
| POST | `copy-from-character` | write | Copy a disguise from a character's vault into this tier |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string

#### `/api/v1/projects/[id]/disguises/[disguiseId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one disguise |  | json |
| GET | `held-mail` | read | List the letters held for the disguise, oldest first |  | json |
| POST | `discard-held-mail` | destructive | Discard letters held for the disguise, or all of them |  | json |
| PUT | — | write | Update a disguise; `archived` archives it, `imageFileId` picks its current portrait |  | json |
| DELETE | — | destructive | Delete a disguise with its portraits and held mail |  | json |

- `POST ?action=discard-held-mail` body: `ids` 'all' | string[], required

#### `/api/v1/projects/[id]/inventory`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's Inventory objects, resolved |  | json |
| GET | `archetypes` | read | List the archetypes reachable from this tier, for the instantiate picker |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| POST | — | write | Create an Inventory object in the tier's store |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `instantiate` | write | Make an instance of an archetype in the tier's store |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string
- `GET ?action=archetypes` query: `projectId` string; `chatId` string
- `POST` query: `projectId` string; `chatId` string

#### `/api/v1/projects/[id]/inventory/[itemId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one Inventory object, resolved |  | json |
| GET | `dependents` | read | List the instances made from an archetype |  | json |
| PUT | — | write | Update an Inventory object; `archived` archives it |  | json |
| PUT | `clear-override` | write | Clear an instance's overrides of the named archetype fields |  | json |
| PUT | `detach` | write | Detach an instance from its archetype, baking in the inherited fields |  | json |
| DELETE | — | destructive | Delete an Inventory object; `force=true` also detaches an archetype's instances |  | json |

- `PUT` query: `projectId` string; `chatId` string
- `DELETE` query: `force` string

#### `/api/v1/projects/[id]/mount-points`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the document stores linked to the owner, and its official store |  | json |
| POST | — | write | Link a document store to the owner |  | json |
| DELETE | — | write | Unlink a document store from the owner (`?mountPointId=`); the store itself is kept |  | json |

- `POST` body: `mountPointId` string, required
- `DELETE` query: `mountPointId` string

#### `/api/v1/projects/[id]/scenarios`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the project's scenarios with frontmatter parsed; archived ones only with includeArchived |  | json |
| POST | — | write | Create a scenario file in the project's Scenarios folder, provisioning its store first |  | json |

- `GET` query: `includeArchived` string

#### `/api/v1/projects/[id]/scenarios/[scenarioPath]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read one scenario file |  | json |
| POST | `rename` | write | Rename a scenario file |  | json |
| PUT | — | write | Update a scenario's content and frontmatter |  | json |
| DELETE | — | destructive | Delete a scenario file |  | json |

- `POST ?action=rename` query: `includeArchived` string
- `PUT` query: `includeArchived` string
- `DELETE` query: `includeArchived` string

#### `/api/v1/projects/[id]/wardrobe`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's wardrobe items |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| GET | `instructions` | read | Read the tier's dressing instructions |  | json |
| POST | — | write | Create a wardrobe item or outfit in the tier's store |  | json |
| POST | `apply-image-prompts` | write | Write the chosen image-prompt recommendations to the items |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `instructions` | write | Write or clear the tier's dressing instructions |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `optimize-image-prompts` | read | Review the tier's own items' image prompts and recommend changes; calls the LLM provider |  | json |
| POST | `pronoun-guidance` | write | Change the pronoun guidance on several items, and optionally their components |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string

#### `/api/v1/projects/[id]/wardrobe/[itemId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one wardrobe item |  | json |
| GET | `wear-history` | read | Who wore the item, how often, and where last |  | json |
| PUT | — | write | Update a wardrobe item; `archived` archives it |  | json |
| DELETE | — | destructive | Delete a wardrobe item |  | json |

### `prompt-templates`

System prompt templates: the built-in set and the user's own.

#### `/api/v1/prompt-templates`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List prompt templates, built-in and user-made |  | json |
| POST | — | write | Create a user prompt template |  | json |

- `POST` body: `name` string, required; `content` string, required; `description` string; `category` string; `modelHint` string

#### `/api/v1/prompt-templates/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one prompt template |  | json |
| PUT | — | write | Update a user prompt template; built-in templates answer 403 |  | json |
| DELETE | — | destructive | Delete a user prompt template; built-in templates answer 403 |  | json |

- `PUT` body: `name` string; `content` string; `description` string; `category` string; `modelHint` string

### `providers`

The LLM and search providers registered by plugins.

#### `/api/v1/providers`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the provider catalogue: each registered LLM and search provider with its capabilities, config needs, options schema, the kinds it serves, whether it runs locally, its legacy names, attachment support and declared models; `capability` keeps only the providers that serve one kind |  | json |

- `GET` query: `capability` 'chat' | 'image' | 'embedding' | 'search'

### `roleplay-templates`

**Aurora.** Roleplay templates: formatting instructions, delimiters and rendering patterns added to character system prompts.

#### `/api/v1/roleplay-templates`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List roleplay templates, built-in first, then by name |  | json |
| POST | — | write | Create a roleplay template, deriving rendering patterns from its delimiters when none are sent; 409 on a taken name |  | json |

#### `/api/v1/roleplay-templates/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one roleplay template, with rendering patterns derived when it has none |  | json |
| PUT | — | write | Update a user roleplay template; built-in templates answer 403, a taken name 409 |  | json |
| DELETE | — | destructive | Delete a user roleplay template; built-in templates answer 403 |  | json |

### `scenario-builder`

**The Host.** The Scenario Builder: the Host researches and drafts a starting scene; nothing is stored.

#### `/api/v1/scenario-builder`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | `capabilities` | read | Say whether web search and web fetch are configured for the builder |  | json |
| POST | `build` | read | Run the builder as a tool loop and stream its events and the drafted scene; calls the LLM provider |  | sse |

### `scenarios`

Scenario files in the Quilltap General store's Scenarios folder, and the catalogue of every scenario in the instance.

#### `/api/v1/scenarios`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List General's scenarios with frontmatter parsed; archived ones only with includeArchived |  | json |
| GET | `everywhere` | read | List every scenario in the instance grouped by owner, with an excerpt instead of the body |  | json |
| GET | `read` | read | Get one scenario, body included, by its store and path |  | json |
| POST | — | write | Create a scenario file in General's Scenarios folder |  | json |

- `GET` query: `includeArchived` string
- `GET ?action=everywhere` query: `includeArchived` string
- `GET ?action=read` query: `mountPointId` string; `path` string

#### `/api/v1/scenarios/[scenarioPath]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read one scenario file |  | json |
| POST | `rename` | write | Rename a scenario file |  | json |
| PUT | — | write | Update a scenario's content and frontmatter |  | json |
| DELETE | — | destructive | Delete a scenario file |  | json |

- `POST ?action=rename` query: `includeArchived` string
- `PUT` query: `includeArchived` string
- `DELETE` query: `includeArchived` string

### `search-replace`

Search and replace: within one chat or character, or across the whole instance.

#### `/api/v1/search-replace`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Answer 400: an action is required |  | json |
| GET | `global-progress` | read | Stream the progress of a running instance-wide replace |  | sse |
| GET | `global-status` | read | Get the running instance-wide replace, if any, and how the last one ended |  | json |
| POST | — | read | Answer 400: an action is required |  | json |
| POST | `execute` | destructive | Replace text in one chat's or character's messages and memories; 409 while a global replace runs |  | json |
| POST | `global-execute` | destructive | Replace text across the instance in the chosen classes; 409 while one runs |  | json |
| POST | `global-preview` | read | Count, class by class, what an instance-wide replace would change |  | json |
| POST | `global-stop` | write | Ask the running instance-wide replace to stop before its next record; 409 when none runs |  | json |
| POST | `preview` | read | Count what a replace in one chat or character would change |  | json |

- `GET ?action=global-progress` query: `id` string

### `session`

The current session: always the instance's single user.

#### `/api/v1/session`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get the current session's user and expiry |  | json |

### `settings`

**The Foundry.** Settings: chat settings, instance-wide settings, general state and text replacement rules.

#### `/api/v1/settings/brahma-console`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read the instance-wide Brahma Console settings |  | json |
| PUT | — | write | Update the instance-wide Brahma Console settings; the body is merged over the stored value and validated |  | json |

#### `/api/v1/settings/calliope`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read Calliope's instance-wide settings |  | json |
| PUT | — | write | Update Calliope's instance-wide settings; the body is merged over the stored value and validated |  | json |

#### `/api/v1/settings/character-generation`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read the parallel-call cap for character generation |  | json |
| PUT | — | write | Update the parallel-call cap for character generation; the body is merged over the stored value and validated |  | json |

#### `/api/v1/settings/character-log`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read how long the characters' Log keeps its lines |  | json |
| PUT | — | write | Update how long the characters' Log keeps its lines; the body is merged over the stored value and validated |  | json |

#### `/api/v1/settings/chat`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get the chat settings, or the defaults when none are saved (a read never writes) |  | json |
| PUT | — | write | Update chat settings; unknown keys and retired Concierge keys are a 400 |  | json |

#### `/api/v1/settings/chat-parallel-calls`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read the parallel-call cap for chats |  | json |
| PUT | — | write | Update the parallel-call cap for chats; the body is merged over the stored value and validated |  | json |

#### `/api/v1/settings/data-retention`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read the stale-chat retention window |  | json |
| PUT | — | write | Update the stale-chat retention window; the body is merged over the stored value and validated |  | json |

#### `/api/v1/settings/general-state`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read the instance-wide general state (the bottom tier of the state cascade) |  | json |
| PUT | — | write | Replace the instance-wide general state |  | json |
| DELETE | — | destructive | Reset the instance-wide general state to {} |  | json |

#### `/api/v1/settings/history`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read The running history's instance-wide settings |  | json |
| PUT | — | write | Update The running history's instance-wide settings; the body is merged over the stored value and validated |  | json |

#### `/api/v1/settings/taboo`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read the instance-wide forbidden-phrase list |  | json |
| PUT | — | write | Update the instance-wide forbidden-phrase list; the body is merged over the stored value and validated |  | json |

#### `/api/v1/settings/text-replacements`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the text replacement rules in order |  | json |
| POST | — | write | Create a text replacement rule; 409 when a rule for the same text and case mode exists |  | json |
| POST | `bulk-replace` | destructive | Replace the whole list of text replacement rules | yes | json |

- `POST` body: `fromText` string, required; `toText` string, required; `caseSensitive` boolean; `enabled` boolean; `sortOrder` integer

#### `/api/v1/settings/text-replacements/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| PATCH | — | write | Update a text replacement rule |  | json |
| DELETE | — | destructive | Delete a text replacement rule |  | json |

- `PATCH` body: `fromText` string; `toText` string; `caseSensitive` boolean; `enabled` boolean; `sortOrder` integer

#### `/api/v1/settings/web-search`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read the instance-wide web search provider choice |  | json |
| PUT | — | write | Update the instance-wide web search provider choice; the body is merged over the stored value and validated |  | json |

### `system`

The server itself: start-up, unlock, backup and restore, background jobs, plugins, export and import, and system tools.

#### `/api/v1/system/agent-runs`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the stream-less tool loops running in one scope (a chat id or "workbench") |  | json |

- `GET` query: `scope` string

#### `/api/v1/system/api-schema`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Describe the whole API as JSON: every route, verb and action with its metadata and body and query schemas |  | json |

#### `/api/v1/system/autonomous-rooms`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List every autonomous room with its run state, schedule and budgets |  | json |

- `GET` response: `AutonomousRoomListResponse`

#### `/api/v1/system/backup`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| POST | — | write | Build a backup zip on disk and hold it 30 minutes for download |  | json |
| POST | `snapshot` | write | Copy the named database files, still encrypted, into a new folder under data/backups; the server answers nothing else while it copies one |  | json |

- `POST ?action=snapshot` body: `databases` ('main' | 'llm-logs' | 'mount-index')[], required
- `POST ?action=snapshot` response: `DatabaseSnapshotResponse`

#### `/api/v1/system/backup/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Download a prepared backup zip; the held backup is released and its file removed after streaming |  | bytes |

#### `/api/v1/system/conversation-summaries`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | `regenerate` | read | Report whether a conversation-summary regeneration is in flight |  | json |
| POST | `regenerate` | write | Enqueue a background job that re-mirrors every chat summary into its characters' vaults |  | json |

#### `/api/v1/system/data-dir`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Describe the data directory: path, its source, platform, Docker and Electron shell facts |  | json |
| POST | `open` | read | Open the data directory in the host's file browser; refused under Docker |  | json |

#### `/api/v1/system/directories`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the subdirectories of a server-side path (default: home, or the instance root in Docker) |  | json |

- `GET` query: `path` string

#### `/api/v1/system/dynamic-backgrounds`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Whether a page may have a dynamic background collage, and the URL of a fresh one |  | json |
| GET | `image` | read | Draw the collage for a scope and seed as WebP; 404 when off or the pool is too small |  | bytes |

- `GET` query: `scope` 'home' | 'project' | 'character', required; `id` string (uuid); `orientation` 'landscape' | 'portrait'
- `GET ?action=image` query: `scope` 'home' | 'project' | 'character', required; `id` string (uuid); `orientation` 'landscape' | 'portrait'; `seed` string, required

#### `/api/v1/system/home`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get the home dashboard payload: greeting, last chat, recent chats, active projects, characters |  | json |

#### `/api/v1/system/image-aesthetics`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Read the Quilltap General store's default Lantern or Aurora aesthetic file |  | json |
| PUT | — | write | Write the default Lantern or Aurora aesthetic file; empty content deletes it |  | json |

- `GET` query: `kind` string
- `PUT` query: `kind` string

#### `/api/v1/system/jobs`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get background job queue statistics and the running (`activeByKind`) and failed (`failedByKind`) counts per activity kind, optionally with recent jobs and a chat's pending jobs |  | json |
| POST | — | write | Start a background job of a listed type by hand (an operator tool), its payload checked by the type's schema; any other type is a 400 that names the list |  | json |

- `GET` query: `includeJobs` string; `includeByType` string; `chatId` string

#### `/api/v1/system/jobs/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one background job |  | json |
| POST | `pause` | write | Pause a pending or failed background job |  | json |
| POST | `resume` | write | Resume a paused background job and start the processor |  | json |
| DELETE | — | destructive | Delete a background job that is not processing |  | json |

- `GET` response: `BackgroundJobResponse`

#### `/api/v1/system/migration-warnings`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the start-up migration warnings not yet shown to the user |  | json |
| POST | — | write | Mark the start-up migration warnings as shown |  | json |

#### `/api/v1/system/navigation`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the navigation registry as ids, labels and hrefs, for the Electron shell's menu bar |  | json |

#### `/api/v1/system/pepper-vault`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Answer 410 Gone: replaced by /api/v1/system/unlock |  | json |
| POST | — | read | Answer 410 Gone: replaced by /api/v1/system/unlock |  | json |

#### `/api/v1/system/plugins`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | `state` | read | Get the plugin system's initialization state without starting it |  | json |
| GET | `upgrades` | read | Get what the start-up plugin update check found |  | json |
| POST | `initialize` | write | Load the plugins (themes only until the instance is unlocked and migrated); safe to repeat |  | json |
| POST | `mark-upgrades-notified` | write | Mark the plugin update notice as shown |  | json |

#### `/api/v1/system/restore`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| POST | — | destructive | Restore an uploaded backup, replacing this instance's data (409 when a newer Quilltap made the backup) or as a new account; removes the upload once it succeeds |  | json |
| POST | `preview` | read | Preview what an uploaded backup holds |  | json |
| POST | `upload` | write | Upload a backup zip as a raw binary body and hold it an hour for preview and restore |  | json |

- `POST` body: `uploadId` string, required; `mode` 'replace' | 'new-account', required; `keepArchivedCharacterBundles` boolean; `acceptMissingData` boolean
- `POST ?action=preview` body: `uploadId` string, required

#### `/api/v1/system/startup-status`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get the live start-up phase, current label, progress and recent events |  | json |

#### `/api/v1/system/status`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Identify the server: version, uptime, ready and locked, and the instance-lock record it holds |  | json |

- `GET` response: `SystemStatusResponse`

#### `/api/v1/system/tools`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | `capabilities-report-get` | read | Get a saved Almanack as JSON, or its Markdown file when download=true |  | json |
| GET | `capabilities-report-list` | read | List saved Almanacks (system reports) |  | json |
| GET | `capabilities-report-progress` | read | Stream the phase progress of an Almanack being generated |  | sse |
| GET | `delete-data-preview` | read | Count what deleting all data would remove |  | json |
| GET | `export-entities` | read | List the entities of one type available for export |  | json |
| GET | `export-preview` | read | Preview what an export would contain |  | json |
| GET | `job-concurrency` | read | Get the background job concurrency cap |  | json |
| GET | `tasks-queue` | read | Get the background job queue: processor state and jobs in claim order with token estimates |  | json |
| POST | `ai-import-stream` | read | Generate a character export from source material, streamed; calls the LLM provider |  | sse |
| POST | `capabilities-report-delete` | destructive | Delete a saved Almanack |  | json |
| POST | `capabilities-report-generate` | write | Generate an Almanack (system report) and save it to the reports folder |  | json |
| POST | `delete-data` | destructive | Delete all user data; requires the confirmation phrase |  | json |
| POST | `export` | read | Export user data as a Quilltap NDJSON (.qtap) download |  | bytes |
| POST | `import-execute` | write | Import a Quilltap export (JSON or multipart upload) with the given options |  | json |
| POST | `import-preview` | read | Preview a Quilltap export (JSON or multipart upload) before importing |  | json |
| POST | `job-concurrency` | write | Set the background job concurrency cap (1-32) |  | json |
| POST | `tasks-queue-start` | write | Start the background job processor |  | json |
| POST | `tasks-queue-stop` | write | Stop the background job processor after it drains in-flight jobs |  | json |

- `GET ?action=capabilities-report-get` query: `reportId` string; `download` string
- `GET ?action=capabilities-report-progress` query: `id` string
- `GET ?action=export-entities` query: `type` string
- `GET ?action=export-preview` query: `type` string; `scope` string; `selectedIds` string; `includeMemories` string

#### `/api/v1/system/unlock`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get the database key state, whether a passphrase is set, and the auto-lock minutes |  | json |
| POST | `change-passphrase` | write | Change the database key passphrase and re-encrypt archive bundles; throttled |  | json |
| POST | `lock` | write | Lock the application: suspend jobs and close the databases |  | json |
| POST | `setup` | write | First-run setup: create the database key under a passphrase and encrypt existing databases |  | json |
| POST | `store` | write | Store the environment pepper in a .dbkey file under a passphrase |  | json |
| POST | `unlock` | write | Unlock with the passphrase: reopen after a lock, or resume a start-up waiting for it; throttled |  | json |

- `GET` response: `UnlockStateResponse`

### `tags`

Tags on characters, chats, connection, image and embedding profiles, and files.

#### `/api/v1/tags`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List tags with usage counts, optionally filtered by a name search |  | json |
| POST | — | write | Create a tag; answers 200 with the existing tag when the name is taken |  | json |

- `GET` query: `search` string
- `POST` body: `name` string, required

#### `/api/v1/tags/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one tag with usage counts |  | json |
| PUT | — | write | Rename a tag or change its quick-hide flag and visual style |  | json |
| DELETE | — | destructive | Delete a tag and remove it from everything it marks; answers the stores whose files carry it still, each with the reason (frozen, converting or unwritable) |  | json |

- `PUT` body: `name` string; `quickHide` boolean; `visualStyle` object | null
- `DELETE` response: `DeletedFromFilesResponse`

### `terminals`

**Ariel.** Terminal sessions opened in a chat.

#### `/api/v1/terminals`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List a chat's stored terminal sessions, each with `live` (running in this server now) |  | json |
| POST | — | write | Spawn a terminal session for a chat and announce it there |  | json |

- `GET` query: `chatId` string
- `POST` body: `chatId` string (uuid), required; `label` string | null; `shell` string; `cwd` string; `cols` integer; `rows` integer

#### `/api/v1/terminals/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get a terminal session's metadata and, while it runs, its output buffer |  | json |
| POST | — | read | Answers 400: an action is required |  | json |
| POST | `kill` | destructive | End a terminal session: SIGHUP, then SIGKILL if it is still running |  | json |
| POST | `signal` | write | Send SIGINT, SIGTERM or SIGHUP to a terminal session |  | json |
| POST | `write` | write | Write input to a terminal session |  | json |
| DELETE | — | destructive | End a running terminal session and delete its record |  | json |

- `POST ?action=signal` body: `signal` 'SIGINT' | 'SIGTERM' | 'SIGHUP', required
- `POST ?action=write` body: `data` string, required

### `theme-drafts`

**Calliope.** Theme drafts edited in the Atelier: tokens, stylesheet, manifest, fonts, icons and images, kept under Themes/ in Quilltap General.

#### `/api/v1/theme-drafts`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the theme drafts |  | json |
| POST | — | write | Create a draft, blank or as a copy of an installed theme |  | json |
| POST | `import` | write | Open a .qtap-theme archive (multipart) as a new draft; 413 past the bundle limits, 422 when it would not install |  | json |

- `POST` body: `name` string, required; `from` string

#### `/api/v1/theme-drafts/[id]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get a draft: tokens, revisions, compiled parts, files and their users, totals and issues |  | json |
| GET | `export` | read | Download the draft as a .qtap-theme: `form=theme` the installable build, `form=draft` every file as stored |  | bytes |
| POST | `add-font` | write | Add a font (multipart) to the draft with its licence |  | json |
| POST | `add-image` | write | Add an image (multipart) to the draft |  | json |
| POST | `add-licence-file` | write | Add a .txt or .md licence file (multipart) to the draft |  | json |
| POST | `clear-icon` | destructive | Clear an icon override; its file goes too when nothing else uses it |  | json |
| POST | `clear-styles-file` | destructive | Stop using the custom stylesheet; `deleteFile` deletes the file too |  | json |
| POST | `install` | write | Install the draft as a theme; 422 when it has errors, 409 when another install or removal of that theme is under way |  | json |
| POST | `read-font` | read | Read what an uploaded font (multipart) says it is; writes nothing |  | json |
| POST | `remove-file` | destructive | Delete a file from the draft; 409 with `usedBy` while anything uses it |  | json |
| POST | `remove-font` | destructive | Remove a font entry; its file goes too when nothing else uses it |  | json |
| POST | `set-icon` | write | Set an icon override from an uploaded .svg or .webp (multipart) |  | json |
| POST | `set-manifest` | write | Set manifest fields: name, description, author, licence, tags, dark mode, preview image |  | json |
| POST | `set-styles-file` | write | Use styles.css as the custom stylesheet, creating it when absent |  | json |
| POST | `set-subsystem` | write | Set a subsystem override's fields; an empty field clears it |  | json |
| POST | `update-font` | write | Change a font entry's family, weight, style, display or licence |  | json |
| PUT | — | write | Save the draft's tokens or its stylesheet; 409 when the revision is stale |  | json |
| DELETE | — | destructive | Delete the draft folder; an installed copy stays |  | json |

- `GET ?action=export` query: `form` string
- `POST ?action=clear-icon` body: `manifestRevision` string, required; `name` string, required
- `POST ?action=clear-styles-file` body: `manifestRevision` string, required; `deleteFile` boolean
- `POST ?action=remove-file` body: `manifestRevision` string, required; `path` string, required
- `POST ?action=remove-font` body: `manifestRevision` string, required; `index` integer, required
- `POST ?action=set-manifest` body: `manifestRevision` string, required; `fields` object, required
- `POST ?action=set-styles-file` body: `manifestRevision` string, required
- `POST ?action=set-subsystem` body: `manifestRevision` string, required; `subsystem` string, required; `fields` object, required
- `POST ?action=update-font` body: `manifestRevision` string, required; `index` integer, required; `fields` object, required

### `themes`

**Calliope.** Installed themes, .qtap-theme bundles, and the theme registries they can be installed from.

#### `/api/v1/themes`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the installed themes, those refused, and counts |  | json |
| GET | `registry` | read | Search the enabled registries' themes (cached indexes, each marked with `installed` and `installedVersion`) and per-registry reach; an empty `q` lists them all |  | json |
| GET | `registry-sources` | read | List the configured registry sources and any unusable entries |  | json |
| GET | `updates` | read | Check the registries for newer versions of installed themes |  | json |
| POST | `add-source` | write | Add a registry source (409 when the name is already taken) |  | json |
| POST | `install` | write | Install a .qtap-theme bundle from a multipart upload and load it (409 when another process is installing or removing it) |  | json |
| POST | `install-from-url` | write | Download and install a .qtap-theme bundle from a URL and load it (409 when busy) | yes | json |
| POST | `install-registry` | write | Install a theme from a registry and load it (409 when busy) |  | json |
| POST | `refresh` | write | Fetch every enabled registry's index fresh, cache it, sweep old cache files, and return per-registry reach |  | json |
| POST | `remove-source` | write | Remove a registry source by name (404 when unknown; returns the removed source) |  | json |

- `GET ?action=registry` query: `q` string
- `POST ?action=add-source` body: `url` string, required; `name` string; `publicKey` string
- `POST ?action=install-from-url` body: `url` string, required
- `POST ?action=install-registry` body: `themeId` string, required; `registryUrl` string, required
- `POST ?action=remove-source` body: `name` string, required

#### `/api/v1/themes/[themeId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one installed theme's metadata |  | json |
| GET | `export` | read | Download a bundle theme as a .qtap-theme archive |  | bytes |
| GET | `tokens` | read | Get what the client needs to apply a theme: compiled CSS, choices, features, fonts, icons and images |  | json |
| DELETE | — | destructive | Uninstall a bundle theme, forget a refused one, or remove an installed theme folder on disk (409 when busy) |  | json |

### `tools`

The LLM tools a chat can enable: built-in and plugin-provided.

#### `/api/v1/tools`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List built-in and plugin tools, with availability for a chat and parameter schemas on request |  | json |

- `GET` query: `chatId` string; `includeSchemas` string
- `GET` response: `ToolListResponse`

### `ui`

Endpoints that serve the interface itself: global search.

#### `/api/v1/ui/search`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Search chats, characters, documents, tags, messages and memories, grouped by type |  | json |

- `GET` query: `q` string; `types` string; `perType` string; `offset` string

### `user`

The instance's single user: profile, avatar and theme preference.

#### `/api/v1/user/profile`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get the user profile |  | json |
| GET | `theme-preference` | read | Get the theme preference, or the default when none is saved |  | json |
| PUT | — | write | Update the user's name, email or image; null clears name and email |  | json |
| PUT | `theme-preference` | write | Update the active theme, colour mode or custom overrides |  | json |
| PATCH | `set-avatar` | write | Set the profile avatar to an image or avatar file, or clear it |  | json |

- `PUT` body: `name` string | null; `email` string (email) | null; `image` string (uri) | ''
- `PUT ?action=theme-preference` body: `activeThemeId` string | null; `colorMode` 'light' | 'dark' | 'system'; `customOverrides` Record<string, string>
- `PATCH ?action=set-avatar` body: `imageId` string | null, required

### `wardrobe`

The Wardrobe at Quilltap General: garments and outfits, their folders and pictures, and the tools that design them.

#### `/api/v1/wardrobe`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the tier's wardrobe items |  | json |
| GET | `analyze-image` | read | List the vision profiles an image analysis may use, and the default one |  | json |
| GET | `design-defaults` | read | The usual model and web reach for Import from Instructions |  | json |
| GET | `folders` | read | List the folders of the tier's store for this kind of item |  | json |
| GET | `instructions` | read | Read the tier's dressing instructions |  | json |
| POST | — | write | Create a wardrobe item or outfit in the tier's store |  | json |
| POST | `analyze-image` | read | Propose wardrobe items from a picture; calls the LLM provider (vision); saves nothing |  | json |
| POST | `apply-image-prompts` | write | Write the chosen image-prompt recommendations to the items |  | json |
| POST | `copy-items` | write | Copy items into another folder of the same store |  | json |
| POST | `copy-to-tier` | write | Copy an item to another tier's store |  | json |
| POST | `create-folder` | write | Create a folder for this kind of item, provisioning the tier's store if it has none |  | json |
| POST | `delete-folder` | write | Delete a folder, moving its items and subfolders up to its parent |  | json |
| POST | `design-from-instructions` | read | Stream a design of pieces and an outfit from a written brief; calls the LLM provider; saves nothing |  | sse |
| POST | `duplicate` | write | Make a copy of one item beside it |  | json |
| POST | `instructions` | write | Write or clear the tier's dressing instructions |  | json |
| POST | `move-items` | write | Move items into another folder of the same store |  | json |
| POST | `move-to-tier` | write | Move an item to another tier's store |  | json |
| POST | `optimize-image-prompts` | read | Review the tier's own items' image prompts and recommend changes; calls the LLM provider |  | json |
| POST | `preview-avatar` | write | Generate a one-off avatar for an outfit snapshot and save it as an image file; calls the image provider |  | json |
| POST | `pronoun-guidance` | write | Change the pronoun guidance on several items, and optionally their components |  | json |
| POST | `rename-folder` | write | Rename a folder in place; its items follow |  | json |

- `GET` query: `includeArchived` string

#### `/api/v1/wardrobe/[itemId]`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | Get one wardrobe item |  | json |
| GET | `wear-history` | read | Who wore the item, how often, and where last |  | json |
| PUT | — | write | Update a wardrobe item; `archived` archives it |  | json |
| DELETE | — | destructive | Delete a wardrobe item |  | json |

#### `/api/v1/wardrobe/[itemId]/images`

| Verb | Action | Effect | Summary | Agent-only | Returns |
|---|---|---|---|---|---|
| GET | — | read | List the item's pictures, newest first, and which is current |  | json |
| GET | `save-targets` | read | List the stores the viewer's Save may file a copy of a picture in |  | json |
| POST | `delete-image` | destructive | Delete one of the item's pictures |  | json |
| POST | `generate` | write | Generate a picture of the item and make it current; calls the image provider |  | json |
| POST | `link-image` | write | Give the item a picture by linking an existing image file |  | json |
| POST | `save-to-store` | write | File a copy of one of the item's pictures in a store's photos |  | json |
| POST | `set-current` | write | Make one of the item's pictures its current one |  | json |
| POST | `upload` | write | Upload a picture for the item (multipart) and make it current |  | json |

- `GET` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `GET ?action=save-targets` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=delete-image` body: `linkId` string, required; `fileId` refused (400)
- `POST ?action=delete-image` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=generate` body: `imageProfileId` string | null
- `POST ?action=generate` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=link-image` body: `linkId` string, required; `fileId` refused (400)
- `POST ?action=link-image` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=save-to-store` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=set-current` body: `linkId` string, required; `fileId` refused (400)
- `POST ?action=set-current` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string
- `POST ?action=upload` query: `scope` 'character' | 'project' | 'group' | 'general', required; `id` string

<!-- api-reference:end -->
