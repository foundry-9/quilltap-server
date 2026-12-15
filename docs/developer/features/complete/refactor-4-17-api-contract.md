# Refactor 4.17 — The API's contract as data

**Status:** Complete (Phases 1–2 landed 2026-12-07, Phases 3–6 on 2026-12-08, Phases 7 and 8 on 2026-12-11). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). Every route's verbs and `?action=` names become one registry that the dispatcher, the type checker, a grep-test, the generated reference in `API.md` and a new `GET /api/v1/system/api-schema` all read; an unknown action answers 400 on every verb. Adds a status endpoint that proves which instance a server holds, settles the error body and the one client helper that reads it, and gives shared response types to the endpoints that cross a process boundary. Fixes #521, #522 and #523, and tests #524.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

A script, the CLI or an agent that guesses an action name on a route that takes none gets a success instead of an error. `POST /api/v1/tags?action=merge` creates a tag; `POST /api/v1/projects?action=import` creates a project named by the body; `POST /api/v1/system/backup?action=anything` writes a backup (#521). A developer or agent who writes a client from `docs/developer/API.md` meets a rate limiter that does not exist, a chat tag filter the server ignores and a files action that was removed (#522). Both come from one gap: the API's action list exists only inside the handlers, built per request, so nothing can read it without running a request.

Measured on 2026-12-07 (171 `route.ts` files, 167 under `/api/v1/`, 391 exported verb handlers):

| What | Where it lives today | How it is held |
|---|---|---|
| Which actions a verb answers | object literals passed to `dispatchAction` (88 calls outside `lib/api/middleware/`), `withActionDispatch` (65) and `withCollectionActionDispatch` (20), in 76 `route.ts` files, 19 `handlers/<verb>.ts` files and 8 route factories in `lib/`; about 58 of the 173 calls pass an empty table | nothing outside the call; 583 action entries by the inventory script |
| That an unknown action is a 400 | the dispatchers (`lib/api/middleware/actions.ts`), only for verbs that call one | `__tests__/unit/lib/api/delete-action-dispatch.test.ts`, for `DELETE` only |
| Verbs that never consult `?action=` | 139 of the 382 v1 verb handlers by the inventory script's heuristic (GET 86, POST 28, PUT 24, PATCH 1); a second reading confirmed eight POST/PUT handlers | nothing |
| What each route does, for a person | `docs/developer/API.md`, 8,840 lines, written by hand | nothing compares it to the routes |
| What a response looks like, for the client | 250 `apiFetch<T>` call sites where the caller writes `T`; 134 types named `*Response`, `*Payload` or `*Result` in `app/` (outside `app/api/`), `components/` and `hooks/` | nothing; the server exports no response type |
| Which server answered | the CLI reads the port from the instance's lock and trusts whatever answers on it | nothing; no endpoint reports the server's version or its lock |

The rule file already says the right thing (`docs/developer/rules/api-and-security.md`, "Action dispatch": an unknown action "must never fall through to a default that deletes, creates or restores", and a verb with no actions wraps its handler as `withActionDispatch({}, handler)`). Issue #219 fixed three POST routes one at a time; the rest were never found, because finding them means reading every handler.

Two more defects sit in the same routes. `GET /api/v1/characters/[id]?action=chats` reads every message of every chat of the character before it sorts and slices ten rows (#523). `DELETE /api/v1/chat-files/[id]` takes the first id-shaped entry of `linkedTo` as the chat id and answers 401 when it is not one (#524, traced).

## 2. Goal

- One registry, `lib/api/contract/`, declares every route, every verb, every action and its metadata. It is data and types only and sits in the data layer, the lowest layer that may import `lib/schemas`, so the server, the client, the generator and the schema endpoint all import it.
- The dispatch primitives take the registry's entry for their verb, and the type checker fails when a dispatch table and its entry disagree. The request wrappers answer an undeclared `?action=` with the existing 400 before any handler runs, on every verb.
- `API.md`'s endpoint reference is generated from the registry and checked in `npm run lint`; the hand-written parts are named, short, and checked for paths and action names that do not exist.
- `GET /api/v1/system/api-schema` serves the same data as JSON. `GET /api/v1/system/status` reports the version and the lock record this process holds, with no file-system paths.
- One error body shape, one function that turns it into the sentence shown to a person, and shared response types for the endpoints the CLI and the busiest client hooks call.

## 3. Non-goals

- The CLI's server client, its identity check and its command catalogue are [the CLI-surface spec](refactor-4-17-cli-surface.md) (spec 4). This spec provides the status endpoint it calls (§5.7) and the error-body fixture its parser runs against (§5.8).
- The profile route factory is [the profile-kernel spec](refactor-4-17-profile-kernel.md) (spec 5). §5.11 states the registry shape it emits.
- The layer map and its ratchet are [the layering spec](refactor-4-17-layering.md) (spec 10). It places `lib/api/contract/` in the data layer by a path rule, because the registry imports `lib/schemas`; routes, client code and the generators may all import from there.
- The generic thrown-value-to-string helper is [the shared-utilities spec](refactor-4-17-shared-utilities.md) (spec 11). §5.8 covers only reading an HTTP error body.
- The chat-files route is rewritten by [the file-identity spec](refactor-4-17-file-identity-and-library.md) (spec 7). The #524 fix lands first, in place.
- Settled for the 4.17 set, not reopened: no OpenAPI document, no `{data}` wrapper around success bodies, no URL renames (`mount-points` stays; §5.6 documents the name mapping), no `/api/v2`. Success bodies keep their per-route shapes (`{success:true}`, `{message}`, keyed bodies).
- Not designed here, named as later additions to the registry when the CLI needs them: a settings write for `settings set`, a job retry for `jobs retry`, a profile test for `profiles test`, and a non-streaming chat turn (owner decision 6 puts sending later).
- The console-conversation route factory, the memories route split, one tag handler and the pagination clean-up the API pass also proposed are left for a later set.

## 4. Known state

**Verified** (read in the code, or run read-only, on 2026-12-07):

- `createContextHandler` and `createContextParamsHandler` (`lib/api/middleware/context.ts`) never read `?action=`. `dispatchAction` is the one reader (`getActionParam`, `actions.ts`); its rules are: no `action` → fallback, or 400 "Action parameter required"; known → its thunk; anything else, a bare `?action=` included → 400 `{ error: 'Unknown action: <name>', availableActions }`.
- Every v1 route reaches a handler through `createContextHandler` (99 calls) or `createContextParamsHandler` (179 calls), directly, through `./handlers`, or through one of eight factories in `lib/` (wardrobe, inventory, disguises, atlas, scenario items, owner mount links, item images, instance settings). Eight v1 route files export bare `async function` handlers: `themes`, `themes/[themeId]`, `system/unlock`, `system/pepper-vault`, `system/startup-status`, `system/navigation`, `system/migration-warnings`, `system/deployment`. `withContext` has no route caller.
- Unwrapped POST/PUT handlers that run the default on an unknown action, each read: `projects` POST, `tags` POST, `tags/[id]` PUT, `prompt-templates` POST, `memories/[id]` PUT, `photos` POST, `scenarios` POST, `system/backup` POST.
- #522 items, each checked against the route: the "Rate Limiting" section (`API.md:196-224`) describes limits and headers that no code sets; the "Error Handling" example (`:225-240`) shows `message` on every error; `GET /api/v1/chats` (`:2755-2793`) lists a `tagId` filter and a `count` field, and `app/api/v1/chats/route.ts` reads only `excludeTagIds`, `limit`, `includeAutonomous` and `q` and answers `{ chats }`; `POST /api/v1/files?action=write` (`:5502`) is documented and `app/api/v1/files/actions/` holds only `upload.ts`; `POST /api/v1/tags` (`:5436-5446`) shows `color` and `quickHide`, the schema takes `name` only, and an existing name answers 200 with that tag; seven character actions (`cascade-preview`, `default-partner`, `toggle-controlled-by`, `toggle-carina`, `optimize-stream`, `generate-external-prompt`, `refresh-archive`) appear nowhere in the file. One more found while checking: `GET /api/v1/characters` (`API.md:1596`) lists a `tagId` filter, and `app/api/v1/characters/handlers/get.ts` reads only `archived`, `npc` and `controlledBy`. The audit's group `add`/`remove` item was wrong: the file says `addMember`/`removeMember`.
- #523: `handlers/get.ts`, the `chats` action, calls `repos.chats.getMessages(chat.id)` for every chat of the character before `byChatActivityDesc` sorts on chat metadata, before the search and before `slice(offset, offset + limit)`. The page uses messages only for its own rows (a count and the last three).
- The lock record (`LockFileContent`, `lib/database/backends/sqlite/instance-lock.ts`) holds `pid`, `hostname`, `startedAt`, `lastHeartbeat`, `environment`, `processTitle`, `processArgv0`, `port` and `history`. The server remembers what it wrote as `{ pid, hostname, startedAt }` (`getLockOwner()`, not exported). The CLI reads the same file (`readLockRecord`, `packages/quilltap/lib/lock-helpers.js`). No route returns the app version.
- Error bodies: `errorResponse` sends `{ error, details? }`; `validationError` sends `{ error: 'Validation error', message: <summary of the issues>, details: <issues> }`; the plugin route dispatcher sends `{ error: 'Not Found' | 'Method Not Allowed', message, … }`. In every body that carries `message`, `error` is a category label. `apiErrorMessage` (`lib/query/fetcher.ts`, 160 calls) returns `error` first; `readErrorMessage` (`lib/fetch-helpers.ts`, behind `fetchJson` and two direct callers) returns `message` when `error` is `'Validation error'`; `__tests__/unit/lib/query/api-error-message.test.ts` pins "prefers error over message".
- Nine actions have no caller in `components/`, `app/` (outside `app/api/`), `hooks/`, `lib/`, the CLI or `plugins/` (grep for the quoted name and for `action=<name>`): `POST characters?action=quick-create` (only a doc comment in `actions.ts`), `GET chats/[id]?action=get-avatars`, `POST chats/[id]?action=reclassify-danger`, `GET projects/[id]?action=list-characters`, `POST projects/[id]?action=add-chat` and `add-file`, `POST settings/text-replacements?action=bulk-replace`, `POST themes?action=install-from-url`, `GET characters/[id]?action=default-partner`.
- Zod is 4.6.7; `z.toJSONSchema` is already used (`lib/tools/zod-to-openai-schema.ts`, `lib/themes/schemas.ts`). No `basePath` or `trailingSlash` is set in `next.config.js`.

**Traced, not reproduced:**

- #524: `app/api/v1/chat-files/[id]/route.ts`, DELETE and the tag action, pick `linkedTo.find(id => id.startsWith('chat-') || id.length === 36)`; every UUID is 36 characters, and `linkedTo` may hold message ids (`lib/files/get-file-associations.ts`). A miss returns `unauthorized()`. The common writers put the chat id first; no real row with a message id or a deleted chat's id first was produced. The test in Phase 1 fails on `HEAD` by construction (a synthetic row); the fix stands even if no real row exists, because 401 is the wrong status for a missing chat in an app with no login.
- The audit's form-level symptom of the error helper: a form showing "Validation error" instead of the field sentence. The helper's order is verified; no form was found whose client check is looser than the server schema (five checked: taboo, auto-lock, compose mail, plugin config, compression settings). §5.8 fixes the helper as part of the one rule; the failing helper test is in Phase 7. If a form is later shown to display the category, file it then.
- The count of 53 POST/PUT/PATCH verbs without a dispatcher is a heuristic (it cannot see a handler that dispatches inside a helper). §5.3 does not depend on it.

## 5. Design

### 5.1 The registry

`lib/api/contract/` holds data and types only. It may import `zod`, `lib/schemas/**` (type-only where it can) and itself; nothing in it touches the database, the file system or Next.js. Files:

| File | Holds |
|---|---|
| `define.ts` | the types below; `defineResource`; the helpers `read`, `write`, `destructive` |
| `resources/<name>.ts` | one per top-level resource (`chats`, `characters`, `mount-points`, `system`, `settings`, …), each a `defineResource` call |
| `families/<family>.ts` | route-shape helpers for routes a factory builds (`atlasCollectionRoute(extra)`, `ownerMountLinkRoutes()`, `instanceSettingRoute()`, and spec 5's `profileRoutes(kind)`) |
| `schemas/<name>.ts` | request body and query schemas moved out of route files when their entry gains `input` or `query` |
| `responses/<name>.ts` | shared response types (§5.9) |
| `errors.ts` | `ErrorResponse` and `errorSentence` (§5.8) |
| `index.ts` | `API`, the merged map of every route; `matchRoute`; `buildApiSchema` (§5.5) |

```ts
export type Verb = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export type Effect = 'read' | 'write' | 'destructive'

export interface OperationSpec {
  summary: string            // one line, present tense, says if it calls a provider
  effect: Effect
  agentOnly?: true           // kept for scripts and agents; no caller in the UI
  returns?: 'json' | 'sse' | 'bytes'   // default 'json'
  input?: z.ZodType          // the JSON body
  query?: z.ZodType          // query parameters other than `action`
  response?: string          // a type exported from lib/api/contract/responses
}

export interface VerbSpec {
  default?: OperationSpec    // absent: the verb takes only actions
  actions?: Record<string, OperationSpec>
}
```

`read`: changes no stored state (it may call a provider). `write`: creates or changes stored state. `destructive`: deletes, overwrites without history, restores, or cannot be undone by another call. The CLI catalogue (spec 4) uses the same three words.

`defineResource({ name, houseName?, summary, routes })` keeps the route paths and action names as literal types. `API` is the spread of every resource's `routes`; `API['/api/v1/tags/[id]'].PUT` is a typed `VerbSpec`. A path is the route file's directory under `app/`, with its bracket segments as written.

One resource, before (today it exists only in the handlers) and after:

```ts
// lib/api/contract/resources/tags.ts
export const tags = defineResource({
  name: 'tags',
  summary: 'Tags on characters, chats, profiles and files',
  routes: {
    '/api/v1/tags': {
      GET:  { default: read('List tags with usage counts', { query: listTagsQuery }) },
      POST: { default: write('Create a tag; answers 200 with the existing tag when the name is taken', { input: createTagBody }) },
    },
    '/api/v1/tags/[id]': {
      GET:    { default: read('Get one tag with usage counts') },
      PUT:    { default: write('Rename a tag or change its quick-hide flag and style', { input: updateTagBody }) },
      DELETE: { default: destructive('Delete a tag and remove it from everything it marks') },
    },
  },
})
```

The route file, before:

```ts
export const PUT = createContextParamsHandler<{ id: string }>(async (req, { user, repos }, { id }) => { … })
// No actions on DELETE: an unknown `?action=` is a 400, never a deletion.
export const DELETE = createContextParamsHandler<{ id: string }>(withActionDispatch<{ id: string }>({}, async (req, { user, repos }, { id }) => { … }))
```

after (the 400 now comes from the wrapper, §5.3; the empty dispatch goes):

```ts
export const PUT = createContextParamsHandler<{ id: string }>(async (req, { user, repos }, { id }) => { … })
export const DELETE = createContextParamsHandler<{ id: string }>(async (req, { user, repos }, { id }) => { … })
```

A route with actions, in the registry:

```ts
'/api/v1/characters/[id]': {
  GET:  { default: read('Get one character'), actions: { 'cascade-preview': read('What deleting this character would take with it'), 'default-partner': read('The character\'s default partner', { agentOnly: true }), … } },
  POST: { actions: { favorite: write('Toggle the favourite mark'), 'optimize-stream': write('Stream an optimisation of the character', { returns: 'sse' }), 'repair-vault': write('Seed missing vault files; never touches a present one'), … } },
  …
}
```

### 5.2 Dispatch primitives typed by the registry

The three primitives take the verb's spec first:

```ts
dispatchAction(request, API['/api/v1/characters/[id]'].POST, { favorite: () => …, …, 'repair-vault': () => … })
withActionDispatch(API['/api/v1/characters'].POST, { import: handleImport, … }, handleCreate)
withCollectionActionDispatch(spec, actions, defaultHandler?)
```

The table's type is `H & { [K in Exclude<keyof H, ActionsOf<S>>]: never }` with `H extends Record<ActionsOf<S>, Handler>`, so a missing action and an extra one (spread-in included) are both type errors. Overloads make the fallback required when the spec has a `default` and forbidden when it has none. `S` must have at least one action; a dispatch with an empty table does not compile. Behaviour at run time is unchanged (§4's rules). Route factories take their `RouteSpec` from the caller (`createAtlasCollectionHandlers({ …, contract: API['/api/v1/characters/[id]/atlas'] })`), and the registry builds those entries with the family helper, so a family's action names are written once.

### 5.3 The unknown-action 400 at the wrapper

`checkDeclaredAction(request)` in `lib/api/contract/check.ts`:

1. No `action` parameter: pass.
2. `matchRoute(pathname)` finds the registry route (static segment before `[param]` before `[...rest]`, the order Next.js uses), and the request's verb. If the action is declared on that verb, pass.
3. Otherwise answer the existing unknown-action body, `{ error: 'Unknown action: <name>', availableActions }` with 400, listing the verb's declared names (`[]` when it has none). `unknownActionResponse` moves from `actions.ts` to the contract module so there is one body.
4. A pathname that matches no route passes, with a `debug` log. Next.js routes a request only to a file whose pattern matches it, and the completeness test (§7) holds every route file to an entry, so in a running server this branch is reached only by unit tests that build a request with an invented URL.

`createContextHandler` and `createContextParamsHandler` call it first, before the start-up wait. The eight bare v1 routes listed in §4 wrap their verbs in `createContextFreeHandler(handler)`, which runs the check and then the handler, with no request context, so those routes still answer before start-up finishes. `/api/health` is in the registry for the reference and is not wrapped. `/api/plugin-routes/[...path]` and the two theme byte routes stay outside the registry and are documented by hand.

**How a handler declares "no actions":** it does not. Its verb's entry has a `default` and no `actions`, and the wrapper refuses every `?action=`. `withActionDispatch({}, handler)` is removed everywhere, and the rule-file sentence that asks for it is rewritten.

**How the verbs without a dispatcher are found and moved:** they are not moved one by one. Phase 3 writes the first registry with a one-off extraction script (not committed). It walks every `route.ts` with the TypeScript compiler API, takes each exported verb, and follows it to the dispatch calls it reaches by three rules: a call inside that export's own initializer in `route.ts`; a call in `handlers/<verb>.ts` beside it; a call in one of the eight factories, attributed by the verb constant it defines. A verb that reaches none is written as `default` only. A call the script cannot attribute, or a spread it cannot resolve to literal keys, stops the script with its location, and the implementer writes that entry by reading the handler (the audit resolved the same cases by hand: the chat turn actions, the folder actions, the families' extra actions). The same change removes the calls with an empty table, converts every other dispatch call to the typed form of §5.2 and deletes the untyped signatures, so any action the script missed is a `tsc` error, not a silent 400. The PR description lists every POST, PUT and PATCH verb the registry records with no actions; that list is the answer to "which handlers ran the default", produced, not guessed.

### 5.4 Metadata

Phase 3's registry carries names only (`summary` and `effect` optional in its types). Phase 5 makes both required; `tsc` lists every entry without them. Summaries start from each route file's header comment, which most files have (`GET /api/v1/themes?action=registry - Browse registry themes`). `agentOnly` is set on the nine actions in §4 and on any later action added for scripts or agents; nothing derives it, and nothing deletes an agent-only action. `returns` is set for every SSE and byte-serving operation. `input` and `query` are filled for every operation whose schema is already a Zod constant: it moves to `lib/api/contract/schemas/` (or is imported from a module the layer map places as low), and the route imports it from there, so the route and the registry parse with one object. `houseName` is set per resource: `mount-points` = The Scriptorium, `brahma-console` = Brahma, `calliope` = Calliope, `atlas` = The Atlas, `inventory` = the Inventory, and so on through CLAUDE.md's table; `documents` is noted as Document Mode operations on chat-open documents, not stores, and `chat-files`, `files`, `images` and `photos` as four views of stored files.

### 5.5 `GET /api/v1/system/api-schema`

`buildApiSchema()` in `lib/api/contract/index.ts` is a pure function; the route and the generator both call it. The route builds it once per process and answers it with no query parameters and no actions.

```ts
interface ApiSchema {
  schemaVersion: 1
  quilltapVersion: string
  hash: string                          // sha256 of the canonical JSON of `resources`
  conventions: {
    actionParameter: 'action'
    effects: Record<Effect, string>     // the definitions in §5.1
    error: JsonSchema                   // ErrorResponse (§5.8)
  }
  resources: Array<{
    name: string; houseName: string | null; summary: string
    routes: Array<{ path: string; verbs: Partial<Record<Verb, { default: Operation | null; actions: Record<string, Operation> }>> }>
  }>
}
interface Operation {
  summary: string; effect: Effect; agentOnly: boolean; returns: 'json' | 'sse' | 'bytes'
  input: JsonSchema | null; query: JsonSchema | null; response: string | null
}
```

Schemas convert with `z.toJSONSchema(schema, { target: 'draft-7', io: 'input', unrepresentable: 'any' })`, so a transform or refinement never makes the build throw. The route is itself in the registry (`system` resource, `read`).

### 5.6 The generated reference in `API.md`

`API.md` stays one file. The region between `<!-- api-reference:start -->` and `<!-- api-reference:end -->` replaces today's "Endpoints" section (lines 269–8763) and is generated by `scripts/generate-api-reference.ts` from `buildApiSchema()`: first a table of resources with their house names (the URL-to-house-name mapping), then per resource one table per route (verb, action, effect, summary, agent-only, returns) and, under it, each operation's body and query fields as a compact list (name, type, required) and its response type name.

Hand-written, outside the region: how to call the API (base URL, the `?action=` convention, JSON bodies, what happens on an unknown action); the compatibility statement (the bundled web app and CLI are the clients; shapes may change with a CHANGELOG line; no v2); the error body and the status codes in use (§5.8); streaming (SSE frames, `lib/chat/stream-frames.ts`); paging (`readPagination`, the total key per list); the routes outside the registry (`/api/health`, plugin routes, theme assets and fonts, the realtime WebSocket); the status and schema endpoints; and "Notes by resource", which keeps prose from the old per-endpoint sections only where it says something the tables cannot (side effects, ordering, examples of a stream or a multipart upload). The twelve "Freshness note" blocks at the top and "SDK Examples" go; the CHANGELOG holds that history.

`npm run lint` runs `tsx scripts/generate-api-reference.ts --check`, which fails when the region differs from what the script would write, and also fails when hand-written text in `API.md` or `help/*.md` names a `VERB /api/v1/…` path that is not a registry route, or an `?action=` that route's verb does not declare. That second check is what keeps #522-style drift from returning in the prose.

### 5.7 `GET /api/v1/system/status`

A bare route under `createContextFreeHandler`, answering as soon as the HTTP server listens, whatever start-up phase it is in, with `Cache-Control: no-store`:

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

`version` is `package.json`'s, read the way the Almanack reads it. `ready` is `startupState.isReady()`. `locked` is true while the database waits for its passphrase (`getPepperState() === 'needs-passphrase'`). `lock` is the record this process wrote, from a new export `getInstanceLockOwnership(): { pid, startedAt } | null` in `instance-lock.ts` over the existing owner slot; it is `null` until the process holds a lock. Nothing else: no path, no hostname, no port, no job or migration counts.

A client that has read the instance's lock file compares two values: the file's `pid` equals `lock.pid`, and its `startedAt` equals `lock.startedAt` as strings. Both equal: this server holds that lock. Either differs: another process answers on that port. `lock: null`: not yet confirmed; retry until the client's own time limit. A 404: a server older than this endpoint. The values are compared, never sent; they are the same pair the server's heartbeat uses to recognise its own record. What the CLI does with each outcome is spec 4's §5.6. `/api/health` does not change.

### 5.8 Error bodies and the sentence a person sees

`lib/api/contract/errors.ts`:

```ts
export interface ErrorResponse {
  error: string                  // always present, never empty
  message?: string               // present only when `error` is a category label; then it is the sentence
  details?: unknown              // machine data only (Zod issues for a validation failure)
  code?: string                  // a stable machine code where a route has one (EMBEDDING_FAILED, file-op codes, …)
  availableActions?: string[]    // on the unknown-action and action-required 400s
}
export function errorSentence(body: unknown): string | undefined   // message, else error, else undefined
```

The rule for routes: `error` is the sentence a person reads, unless the response is one of the category answers (`validationError`, the plugin dispatcher's 404 and 405), which put the sentence in `message`. Route-specific extra keys stay (`unlockUrl`, `pepperState`, `projectId`). `errorResponse(message, status, opts?)` gains `{ code, details, extra }`; the hand-built `NextResponse.json({ error … })` bodies (33 by the inventory script) in `app/api/v1/` and the `lib/**/routes` factories move onto it (the 423 and 503 bodies in `context.ts` included). `ErrorResponse` moves from `lib/api/responses.ts` to the contract module and is re-exported.

Client: `apiErrorMessage(err, fallback)` returns `errorSentence(err.info) ?? fallback` for an `ApiFetchError`; `readErrorMessage` becomes `errorSentence` and its two direct callers and `fetchJson` use it. A grep-test keeps a second reader of `.error`/`.message` on a response body out of `lib/query/` and `lib/fetch-helpers.ts`. `__tests__/unit/lib/api/error-body-cases.fixture.json` lists bodies and the expected sentence; the web helper's test runs it now and the CLI's parser (spec 4) runs it when it is built, the way `instance-lock-verdicts.fixture.json` pins the lock rule on both sides.

### 5.9 Typed responses

A response type is shared when the CLI calls the operation, or when three or more client call sites read it. On 2026-12-07 the client count (URL literals in `app/`, `components/`, `hooks/`, `lib/`) gives 41 operations with three or more sites, 36 after removing the five that serve bytes (`files/[id]` and its thumbnail, `mount-points/[id]/blobs/[...path]`, theme assets); the CLI adds about a dozen (`memories` actions `search`, `maintain`, `repair`, `maintenance-status`, `anchor-gate-probe`, `memories/[id]` PUT, `mount-points?action=semantic-search`, `system/jobs/[id]`, `chats/[id]`, `characters/[id]`). Rerun both counts at the start of each batch; the rule, not this list, decides. An operation that qualifies but whose body is built from types a module above the data layer owns (the transcript projection, the settings ladder, Pascal, the recall trace) stays untyped, and the batch records it with that reason (owner, 2026-12-11).

Each shared type is exported from `lib/api/contract/responses/<resource>.ts` and named in the operation's `response`. The handler builds its body as `successResponse<ChatListResponse>({ chats })` (or `created<…>`), so the server is checked against it; the client calls `apiFetch<ChatListResponse>(url)` and deletes its own declaration. Entity types are imported from `lib/schemas/` with `import type`. Profile responses are written by spec 5 into `responses/profiles.ts` when it builds the factory; this spec's batches skip them.

### 5.10 #523 and #524

#523, in `app/api/v1/characters/[id]/handlers/get.ts`, the `chats` action: filter and sort the chat rows on metadata (`byChatActivityDesc`), slice the page, and only then call `getMessages` for the page's chats (at most `limit`, capped at 200). With a `search` term: title matches come from the rows; message matches come from one query, `findChatIdsWithMessageText(likeText, { chatIds })`, a new optional scope on the existing method in `chats-search.ops.ts`, so no messages are loaded to search. That query matches the chat's user and assistant lines (staff announcements are assistant rows, so they match too; system notes and tool results do not) and folds ASCII case only, where today's loop matched any message row and folded all case; §8 records the change. `messageCount` and `recentMessages` keep their current computation for the page's rows.

#524, in `app/api/v1/chat-files/[id]/route.ts`, DELETE and the tag action: try each `linkedTo` entry with `repos.chats.findById` and use the first that resolves; when none does, answer `notFound('Chat')`. The two `unauthorized()` calls go.

### 5.11 What the profile route factory emits (spec 5)

`lib/api/contract/families/profiles.ts` exports `profileRoutes(kind, extra)`, returning the two `RouteSpec`s for `/api/v1/<kind>-profiles` and `/api/v1/<kind>-profiles/[id]`: the shared CRUD verbs with their defaults, plus the kind's own actions passed in as `extra` (`test-connection`, `list-models`, …) with full metadata. The three resource files spread its result into their `routes`. The factory takes those two specs as a parameter and passes each verb's spec to the dispatch primitives (§5.2), so its action names are declared once and checked by `tsc`.

## 6. Phases

1. **#523 and #524.** §5.10. Files: `app/api/v1/characters/[id]/handlers/get.ts`, `lib/database/repositories/chats-search.ops.ts` and `chats.repository.ts` (the scope option), `app/api/v1/chat-files/[id]/route.ts`. Tests first: `__tests__/unit/api/characters-chats-action.test.ts` (a character with 50 chats and `limit=10` calls `getMessages` at most 10 times; page order and contents equal today's for a fixture without a search; a search term reaches the scoped query and loads no messages) and `__tests__/unit/api/chat-files-chat-resolution.test.ts` (`linkedTo = [messageId, chatId]`: DELETE removes the file; no entry resolves: 404). `help/character-editing.md` says what the Conversations search matches. CHANGELOG: Fixed, citing both. Not neutral: the search change in §5.10.
2. **#522 by hand.** `docs/developer/API.md` only: delete "Rate Limiting" and its contents entry; rewrite the error example to §5.8's shape; remove `tagId` and `count` from `GET /chats` and `tagId` from `GET /characters`; delete `POST /files?action=write`; give `POST /tags` its real body and the 200-on-existing answer; add the seven character actions and check the rest of `characters/[id]`'s actions against `handlers/get.ts` and `post.ts`. CHANGELOG cites the issue. Docs only.
3. **The registry, typed dispatch and the 400 (#521).** §5.1–§5.3 with names only. New: `lib/api/contract/{define,check,index}.ts`, `resources/*.ts`, `families/*.ts`. Edited: `lib/api/middleware/{actions,context,index}.ts`, the 173 dispatch calls (route files, `handlers/*.ts`, the eight factories), the eight bare routes. `__tests__/unit/lib/api/middleware/actions.test.ts` and `context.test.ts` move to the typed signatures and gain the wrapper cases. Deleted: `delete-action-dispatch.test.ts` (superseded). Rules: the "Action dispatch" paragraph of `api-and-security.md` names the registry, the typed primitives and the wrapper check. Before: Phases 1–2 merged. Verify: `npx tsc`, the full unit suite, the new tests in §7, and on V4test the eight routes of §4 answer 400 to `?action=zzz` while the Salon, Aurora, Prospero and the Scriptorium work as before. Not neutral: an undeclared action is a 400 on every verb. CHANGELOG: Fixed, citing #521.
4. **The status endpoint.** §5.7. Files: `app/api/v1/system/status/route.ts`, `getInstanceLockOwnership` in `instance-lock.ts`, the `system` resource, `API.md`'s hand-written part. Test: `__tests__/unit/api/system-status.test.ts` (fields, `lock: null` before acquisition, no key holds a path-like string, answers while start-up is not ready). Before: Phase 3. Unblocks spec 4's server-client phase. New endpoint only.
5. **Metadata.** §5.4. Types make `summary` and `effect` required; summaries, effects, `agentOnly`, `returns`, `houseName`; `input` and `query` where a schema exists, moved into `schemas/`. Test: the query-drift test (§7). Behaviour-neutral.
6. **The generated reference and the schema endpoint.** §5.5–§5.6. Files: `lib/api/contract/index.ts` (`buildApiSchema`), `app/api/v1/system/api-schema/route.ts`, `scripts/generate-api-reference.ts`, `package.json` (`lint`), `API.md` rewritten into region and hand-written parts, `.claude/commands/update-documentation.md` (say the region is generated). Before: Phase 5. Neutral for the app.
7. **Error bodies.** §5.8. Files: `lib/api/contract/errors.ts`, `lib/api/responses.ts`, the 33 hand-built bodies, `lib/query/fetcher.ts`, `lib/fetch-helpers.ts`, the fixture, `docs/developer/rules/frontend.md` (the `apiErrorMessage` sentence). Test first: a case in `api-error-message.test.ts`, "a validation failure shows what was wrong", which fails on `HEAD`; the "prefers error over message" case is rewritten. CHANGELOG: changed (a form can now show the field sentence). Not neutral for that one case.
8. **Typed responses, by resource, one PR each.** §5.9. Chats and characters first, then memories, the Scriptorium, system, settings, the rest. Each batch: the types, the `response` names, the server `successResponse<T>` calls, the client imports, the deleted client declarations. Behaviour-neutral.

No phase changes `packages/`, a plugin or the schema: no publish, plugin rebuild or migration hard stop applies, and nothing touches export, import, backups or `DDL.md`. Phases 1 and 3 need the full unit suite; Phase 3 also needs a manual pass on V4test.

## 7. Tests and gates

- **Completeness** (`__tests__/unit/lib/api/contract/registry-completeness.test.ts`, Phase 3): every `app/api/v1/**/route.ts` and `app/api/health/route.ts` has a registry route whose path is its directory, with exactly its exported verbs (inline, `export const { … }` from a factory, or `export async function`); every registry route has a file; every v1 verb export is built by `createContextHandler`, `createContextParamsHandler`, `createContextFreeHandler` or a listed factory (the resolution logic of today's DELETE test, generalised); for every route, `matchRoute` maps its canonical URL (each parameter filled with `x`) to itself.
- **The 400** (`__tests__/unit/lib/api/contract/unknown-action.test.ts`, Phase 3): over the whole registry, `checkDeclaredAction` answers 400 with the verb's names for an undeclared action and passes a declared one; end to end through `createContextHandler` with mocked repositories, `POST /api/v1/tags?action=zzz` is a 400 and `repos.tags.create` is not called; the same for `PUT /api/v1/memories/m1?action=zzz` and `POST /api/v1/system/backup?action=zzz`.
- **Client literals** (`__tests__/unit/lib/api/contract/client-action-literals.test.ts`, Phase 3): every literal `/api/v1/…?action=<name>` in `app/` (outside `app/api/`), `components/`, `hooks/`, `lib/`, `plugins/` and `packages/quilltap/lib/` names a declared action of a registry route. Template-literal action names are listed in the test with the file that builds them.
- **Typed dispatch:** `npx tsc` is the gate for action names; there is no separate name test.
- **Query drift** (`__tests__/unit/lib/api/contract/query-params.test.ts`, Phase 5): for a route with `query` declared, the names passed to `searchParams.get('…')` in its `route.ts`, `handlers/` and `actions/` equal the schema's keys (plus `limit`/`offset` where `readPagination` is called). A route that reads query parameters must declare `query`.
- **Reference** (Phase 6): `generate-api-reference.ts --check` in `npm run lint` (region and prose checks, §5.6); `__tests__/unit/api/system-api-schema.test.ts` checks the endpoint returns `buildApiSchema()` and that every operation's `input` converts.
- **Responses** (`__tests__/unit/lib/api/contract/responses.test.ts`, Phase 8): every `response` name is exported from `lib/api/contract/responses/`; no file outside that folder declares a type with that name.
- **Error helper** (Phase 7): the fixture runs in `api-error-message.test.ts`; `__tests__/unit/lib/api/error-body-chokepoint.test.ts` fails on a `NextResponse.json({ error` outside `lib/api/responses.ts` in `app/api/v1/` or `lib/**/routes/`, and on a second body reader in `lib/query/` or `lib/fetch-helpers.ts`.
- New grep-tests use the shared file walker of [the gates spec](refactor-4-17-gates-and-tooling.md) once it exists.
- On V4test after Phase 3: an action from each of the Salon, Aurora, Prospero, the Scriptorium, the Foundry and the Lantern works; `curl` with an invented action on `tags`, `projects` and `chats/[id]` answers 400. After Phase 4: `curl /api/v1/system/status` while locked and after unlock; compare with V4test's lock file.

## 8. Decisions

**Decided by the owner (2026-12-07, and as dated):**

- 4: pull requests into `main` or `bugfix` run the unit and integration suites, so every test above runs before a merge.
- 5: the CLI's store writes go through the running server, which is why the status endpoint's identity check matters.
- 6: sending a chat message from the CLI is later work; no non-streaming turn form is designed here.
- 7: MCP is a thin layer over the CLI's catalogue; the api-schema endpoint is for HTTP clients, not an MCP server.
- 2026-12-11, during Phase 8: an operation whose response is built from types owned above the data layer stays untyped, with the reason recorded in §9; those types do not move into `lib/schemas/` for this phase. Applies to `GET /chats/[id]`, `GET /chats/[id]/custom-tools` and `POST /chats/[id]?action=recall-replay` from part 1, and to the same case in every later batch.

**Settled in this spec:**

- No OpenAPI, no `{data}` wrapper, no URL renames, no v2, and actions with no UI caller are kept and marked `agentOnly`: defaults of the 4.17 set, not reopened.
- The registry lives in `lib/api/contract/`, not beside each route: Next.js refuses non-verb exports from a route file, and the client, the generator and the schema endpoint must import it without loading handlers. Overrule before Phase 3.
- The wrapper finds its route by matching the URL against the registry rather than each route file naming its path: no route file changes for the 400, and the completeness test proves the matcher picks each route's own URL. Overrule before Phase 3.
- Agreement between dispatch tables and the registry is held by `tsc` through typed primitives, not by a parser in a test: the 173 calls change once by script, and spreads are checked too. Overrule before Phase 3.
- The 400 runs before the start-up wait and the 423: an invented action is the caller's error whatever state the server is in. Overrule before Phase 3.
- `withActionDispatch({}, handler)` and the DELETE grep-test are removed, since the wrapper now does what they did: one door. Overrule before Phase 3.
- The status endpoint sends `pid` and `startedAt`, not a new random token in the lock: the lock format stays as the instance-core spec moves it, and that pair already identifies a record. Overrule before Phase 4.
- `API.md` stays one file with a generated region, rather than a separate generated reference: CLAUDE.md and the rules link to one place. Overrule before Phase 6.
- The old per-endpoint request and response listings are deleted once the region lands, keeping only prose the tables cannot carry: two descriptions of one endpoint drift. Overrule before Phase 6.
- An error body's `message`, when present, wins over `error` in the client: every body that sends both uses `error` as a category. Overrule before Phase 7.
- Which responses get shared types is decided by a rule (CLI-called, or three or more client sites), not by a list: the list changes as the client does. Overrule before Phase 8.
- The Conversations-tab search matches user and assistant lines (staff announcements included; corrected during the run, 2026-12-07) with ASCII case folding, the rule of the existing message-text query, instead of loading every message to keep today's looser match. Overrule before Phase 1.

## 9. Outcome

### Phase 1 (S9.P1), 2026-12-07

Landed as §5.10 describes. The `chats` action sorts and slices on the chat rows and reads transcripts only for the page; a search takes title matches from the rows and message matches from `findChatIdsWithMessageText(term, { chatIds })`, scoped to the character's chats (`sqlInList`, so a long list stays under SQLite's variable cap). The chat-files DELETE and `?action=tag` find the chat among `linkedTo` entries and answer 404 when none is a chat, not 401. #523: with 48 of the user's chats and `limit=10`, `HEAD` read 48 transcripts; now the page's only, with page, order, totals and recent lines unchanged (checked against a copy of the old algorithm). #524 (traced) reproduced: all four cases answered 401 on `HEAD`, so it is not struck. Live on V4test: a character's chats page read one transcript; a word from a message found its chat in exact, upper and lower case; a title word matched.

Departures and findings:

- **The search matches staff lines too.** §5.10 and §8 said "user and character lines"; the existing query takes USER and ASSISTANT rows, and staff announcements are ASSISTANT rows with a `systemSender`. The query was kept as §8 settles; the spec's wording, the help page, `API.md` and the CHANGELOG now say what it does.
- **The query is a `LIKE` scan through `qt_text`, not an index.** Scoped to the character's chats it reads far less than loading and parsing every transcript, but it still decompresses each user and assistant row in them.
- The raw term goes to the query (lowercasing first would stop an accented capital matching itself); only the title match lowercases.
- A file with an empty `linkedTo` now answers 404, not 400 ("File is not associated with a chat"), per §5.10.
- Found, not fixed: `handleTag` in `chat-files/[id]/route.ts` has no try/catch, and `updatedFileEntry` is assigned and never used.

### Phase 2 (S9.P2), 2026-12-07

Landed as §6 Phase 2 lists, docs only; every §4 item matched the code. "Rate Limiting" is gone (the one 429, the failed-passphrase throttle on `POST /system/unlock`, is named under the status codes); the error examples show today's shapes from `lib/api/responses.ts` and the action middleware (§5.8's shape arrives with Phase 7, so it is not described yet); `GET /chats` and `GET /characters` lost `tagId` (and the chats `count`); `POST /files?action=write` is deleted; `POST /tags` takes `name` only and answers 200 with an existing tag. Every `characters/[id]` action was checked against its handler: the seven §4 names were added, with `get-tags` and `set-default-partner`, also missing, and `DELETE`, `favorite`, `add-tag` and `remove-tag` gained their responses.

Found, not fixed: the header comment in `characters/[id]/route.ts` omits `toggle-carina`, `vault-health` and `depiction-guidelines`, and `post.ts` still says rehydrate "refuses until WP B4"; `POST /characters?action=quick-create` is documented in one line with no body or response (Phase 6's generated reference covers it).

### Phase 3 (S9.P3), 2026-12-08

Landed as §5.1–§5.3 describe, with names only. `lib/api/contract/` holds `define.ts` (the types, `defineResource`, `ActionsOf`, and `ActionSet`/`actionNames` for the families), `check.ts`, `index.ts` (`API`, `RESOURCES`, `matchRoute`, `verbSpecOf`), 46 `resources/*.ts` files (one per URL segment after `/api/v1/`, plus `health`) and nine `families/*.ts` (Atlas, Disguises, Inventory and Wardrobe collection and item shapes, item images, scenario files, owner mount links, instance settings, and the shared folder actions). The registry was written by a one-off extraction script over the compiler API, by §5.3's three rules: 169 routes, 385 verbs, 580 action entries. It stopped on three spreads it could not read (the character GET and POST `HYDRATED_ACTIONS` tables and the chat turn actions), which were filled in from their constants. All 173 dispatch calls were attributed: 114 now take their verb's entry (98 in route files and `handlers/`, 16 in the factories), and the 59 with an empty table are gone (49 in route files, 10 in factories). Nine bare routes take `createContextFreeHandler`. 75 POST, PUT and PATCH verbs declare no actions, and the wrapper refuses every `?action=` on them; the eight in §4 are among them.

Behaviour differences:

- An undeclared `?action=` is a 400 on every verb, including the 75 above and every GET and DELETE that never dispatched. An action declared on another verb of the same route (`GET ?action=favorite` on a character) is a 400 too.
- The 400 comes before the start-up wait, the 423 and the 503, and before a handler loads anything: an invented action on a locked server is a 400 now, not a 423, and an invented action on a missing entity is a 400, not the 404 a handler that loaded before dispatching gave.
- `HEAD` is checked as `GET`. A bare `?action=` is an unknown action named `''`, as the dispatcher already ruled.
- The bare routes that took no request (`system/pepper-vault`, `system/startup-status`, `system/navigation`, `system/migration-warnings`, `system/deployment`, `system/unlock` GET) now receive one; nothing else about them changes.
- The dispatcher logs each dispatched action at debug level; the unknown-action warning is logged by the wrapper for a request it refuses.

Departures and why:

- **A ninth bare route.** `system/plugins` exports bare `GET`/`POST` (S1.P1 moved it off `createContextHandler` so it answers on the unlock screen); it takes `createContextFreeHandler` like the eight.
- **The contract builds no response.** §5.1 keeps Next.js out of `lib/api/contract/`, and §5.3 moves `unknownActionResponse` there. `check.ts` returns the refusal as data, and `unknownActionBody` (the one body) is there; `refuseUndeclaredAction` in `lib/api/middleware/actions.ts` turns it into the response and logs it, and the dispatcher's own unknown-action branch builds the same body. `check.ts` imports `index.ts`, and `index.ts` does not re-export it, so the two do not form a cycle.
- **No `read`/`write`/`destructive` helpers yet.** Phase 3 carries names only, and nothing would call them; Phase 5 adds them with the metadata. `OperationSpec` has only the optional `summary` and `effect`.
- **Factories without actions take no `contract`.** The Atlas item, owner mount-link and instance-setting factories declare no actions, so they no longer dispatch and have nothing to type. The other six take `contract` from the route file. A collection factory's extra names (`G`, `Po`) are read from its contract, so the General routes drop their explicit type argument and the character Disguises route types `paramsToId`'s parameter; the tier routes keep theirs. The extra handlers are optional in the config, so a route whose contract declares an extra but passes no handler still compiles (the dispatcher answers that action with its own 400). The Disguises collection's `reach: boolean` config is gone: the factory answers `reach` when the contract declares it.
- **`createContextFreeHandler` keeps the handler's parameters after the request**, and gives a handler that took none a request parameter, so a route's context type is unchanged for Next.js.
- **The chat turn table is cast to its key type** (`Record<keyof typeof TURN_ACTION_KINDS, …>`), as the character handlers already cast theirs: an `Object.entries` spread has a string index, which the exact-table type refuses.
- **`withContext` and `withContextParams` are unchanged.** Neither has a route caller; they do not run the check. `ActionHandlerMap` and `ActionThunkMap` are gone (no users).
- **The client-literals test reads only URLs written with their `/api/v1/` path.** A URL built on a base held in a variable (`${base}?action=…`, the item-container URL builders, the CLI's `actionUrl`) is invisible to it; those were checked by hand for this row: every action the web client, `lib/` and the CLI send through them is declared on its route and verb. The plugins send none.

Findings:

- No client sends an undeclared action. 22 files build an action name from a template inside an `/api/v1/` URL; the test lists each with its route and the names its callers pass.
- The rule-file sentence that asked for `withActionDispatch({}, handler)` is rewritten, and the comments that said a route's 400 came "from the dispatcher" now name the wrapper.

Tests: `__tests__/unit/lib/api/contract/registry-completeness.test.ts` (every route file against its entry, verbs exactly; every registry route has a file; every v1 verb built by a wrapper or a listed factory, and each factory's verbs by a wrapper; `matchRoute` on each canonical URL; no repeated path; no empty `actions`), `unknown-action.test.ts` (over the whole registry, an invented action is a 400 with the verb's names and every declared action passes; `HEAD` as `GET`; end to end, `POST /tags?action=zzz`, `PUT /memories/m1?action=zzz` and `POST /system/backup?action=zzz` refuse before the repositories are reached), `client-action-literals.test.ts`. The two middleware tests moved to the typed signatures; `actions.test.ts` gained compile-time cases (`@ts-expect-error` for a missing, extra, spread-in extra, required or refused fallback, and empty table) and the wrapper's refusals, `context.test.ts` the 400 before the context and the start-up wait, and `createContextFreeHandler`. `delete-action-dispatch.test.ts` is deleted. Existing tests edited because the design forced it: the six factory tests pass a `contract`; the Atlas and Disguises route tests drop the item `DELETE ?action=` case (the item verbs no longer dispatch, and their wrapper is mocked away there); fourteen route tests whose middleware mocks took the old signatures take the spec argument; the three settings-card tests and `file-routes-agree.test.ts` keep the real check in their wrapper stand-in; `navigation/route.test.ts`, `unlock-teardown.test.ts` and `images-generate.test.ts` give their request a method or pass one.

- Coordinator's checks: the full gate (lint, `npx tsc`, `typecheck:tests` at its lowered baseline, 28,534 unit and 303 integration tests). V4test: `?action=zzz` answered 400 with the verb's declared names on `POST /tags`, `POST /projects`, `GET`, `POST` and `DELETE /chats/[id]`, `GET /characters`, `POST /memories`, `PUT /api-keys/[id]`, and the context-free `GET /system/startup-status`, `POST /system/unlock` and `GET /system/plugins`. Walking the Salon (a chat), Aurora (a character), Prospero, the Scriptorium and the Foundry, every `?action=` the UI sent answered 200 (the server log held no other 400); a streamed Anthropic Salon turn called the dice tool and answered with the roll; the Lantern's image-profile list and the Scriptorium's mount points answered 200.

### Phase 4 (S9.P4), 2026-12-08

Landed as §5.7 describes. `app/api/v1/system/status/route.ts` is a bare route under `createContextFreeHandler`; its `GET` answers `{ service, version, uptimeSeconds, ready, locked, lock }` with `Cache-Control: no-store` and nothing else. `version` is `package.json`'s, imported as the Almanack imports it; `uptimeSeconds` is `process.uptime()` floored; `ready` is `startupState.isReady()`; `lock` is `getInstanceLockOwnership()`, a new export in `instance-lock.ts` that returns the owner snapshot's `pid` and `startedAt` (the hostname left out) or `null`. The `system` resource declares the route with a `GET` default and no actions, so `?action=` on it is a 400. `/api/health` is unchanged. `API.md`'s hand-written part documents the endpoint, its keys and the comparison table a client reads.

Nothing gated the route: `proxy.ts` checks only request origin, `server.ts` and the standalone bootstrap gate nothing on start-up, and the start-up wait and the 423 live in `createContextHandler`, which this route does not use. It reads only in-process state (the start-up singleton and the lock owner, both `globalThis` slots), never a repository or the database, so it answers in every phase, locked included.

Departures and why:

- **`locked` reads `startupState.getPepperState()`, not `getPepperState()`.** §5.7 named `getPepperState() === 'needs-passphrase'`; the exported `getPepperState` is in `lib/startup/pepper-vault.ts`, the legacy pepper vault, whose state has no `'needs-passphrase'` (its passphrase state is `'needs-unlock'`, and it is only consulted at boot to migrate an old vault). The `.dbkey` state the server runs on, which instrumentation sets and the unlock route's `lock` and `unlock` actions change, is `startupState.getPepperState()`; `'needs-passphrase'` is its locked value. Same meaning as the spec, the state that holds it.
- **The response type stays in the route file, unexported.** §5.9's shared response types arrive with Phase 8; this one moves to `lib/api/contract/responses/` there.

Findings:

- **A server that booted locked answers `lock: null` until it is unlocked.** On a locked boot `instrumentation.ts` stops before start-up claims the instance lock, so the process holds none until the passphrase is given. A client following §5.7 reads that as "not confirmed yet" and retries until its time limit, though no lock will appear without an unlock; `locked: true` beside it is what tells the two apart. Spec 4's §5.6 should treat `locked: true, lock: null` as its own outcome rather than a retry. A server locked later (auto-lock, `?action=lock`) suspends its databases but keeps the instance lock (`suspend-keeps-instance-lock.test.ts`), so it answers `locked: true` with its `lock`. A server stopped by an instance-lock conflict holds no lock and answers `lock: null`.
- After an HMR boundary that adopted a lock without the snapshot (the PID-only branch of `isStillOurLock`), `lock` is `null` while the process does hold the lock. Dev only; the snapshot is a `globalThis` slot, so ordinary HMR keeps it.
- The owner slot stays in `instance-lock.ts` under the instance-core spec's S3.P8 split (§5.6 there keeps every `globalThis` slot server-side), so the new export does not move with the core.

Tests: `__tests__/unit/api/system-status.test.ts`, with the real start-up state (unmocked) and a real lock taken in a temporary directory: the six keys and `no-store`; `version` equals `package.json`'s; `lock: null` before acquisition; after `acquireInstanceLock` the body's `lock` equals the lock file's `pid` and `startedAt` and carries no other key, and is `null` again after release; no string under any key is path-like, the temporary directory and the hostname appear nowhere; a `200` with `ready: false` in the `migrations` phase; a `200` with `locked: true`, `ready: false` and `lock: null` in the locked phase with `needs-passphrase`, with no repository reached; `locked` turns false when the key state resolves; `?action=zzz` is the 400 with `availableActions: []`. No existing test was edited.
- Coordinator's checks: the full gate. V4test: `GET /api/v1/system/status` answered 200 with `Cache-Control: no-store` seven seconds after start, `ready: true`, `locked: false`, and a `lock` whose `pid` and `startedAt` equal V4test's `data/quilltap.lock` byte for byte. The locked case was not driven live (V4test was not locked, to keep it usable); the unit test covers it.

### Phase 5 (S9.P5), 2026-12-08

Landed as §5.4 describes, behaviour-neutral. `OperationSpec` requires `summary` and `effect` and takes `agentOnly`, `returns`, `input` and `query`; `define.ts` has `read`, `write` and `destructive`, and `defineResource` requires a resource `summary` and takes `houseName`. The 46 resources, 170 routes and 916 operations carry them: 353 read, 463 write, 100 destructive; 15 operations `returns: 'sse'` and 14 `'bytes'`; `agentOnly` on exactly the nine actions of §4; 20 resources with a house name. 190 operations declare `input` (162 schemas) and 153 declare `query` (79 schemas). The schemas the routes parse with moved verbatim into 33 files `lib/api/contract/schemas/<resource>.ts` (constants from route files, `schemas.ts` beside routes, `handlers/` and `actions/`, plus the item-images, owner mount-link and disguise factories' constants into `schemas/item-families.ts`), and the routes import them from there; the four `app/api/v1/**/schemas.ts` files emptied by the moves are deleted. Body schemas already in `lib/schemas/` are imported from there. A query read one parameter at a time is declared with a descriptive `z.object` of optional strings that the route does not parse with, so nothing a route accepts changed.

Departures and why:

- **The families describe their extras themselves.** A family keeps its list-of-names signature (`wardrobeCollectionRoute({ get: [...], post: [...] })`), and each family holds the metadata of every extra action a tier may add (`WARDROBE_POST_EXTRAS`, …), so an extra's summary is written once however many tiers add it; the shared folder, filing and tier-transfer operations are in `families/item-folders.ts`. `CollectionExtras` gains `character`, set on the character Wardrobe and Inventory, whose lists also read `shared`, `projectId` and `chatId`. `instanceSettingRoute(what)` takes the setting's name for its two summaries. `actionNames` is gone.
- **The dispatch primitives constrain on names only.** `SpecWithActions` takes `{ actions: { [name]: object } }`, so the middleware tests' fixtures (`{ favorite: {} }`) still compile; the registry's own types still require the metadata.
- **`query-params.test.ts` reads helpers and `lib/` too.** Besides `searchParams.get|getAll|has('…')` (directly or through a local alias), `readPagination` counts as `limit`/`offset`, `readIncludeArchived` as `includeArchived` and `wantsAttachment`/`dispositionFor` as `download`; a route that hands the whole query to a schema must declare a `query` that holds every name it reads. `LIB_READERS` lists 34 routes whose parameters a factory or system tool under `lib/` reads, and fails when a listed file stops reading a listed name. A route's files are its directory and every subdirectory without a route of its own.
- **One `eslint-disable-next-line` for #554.** `lib/chat/patch-chat.ts` (orchestration) imports types from `lib/api/contract/schemas/chats` (data); the ESLint layer rule's `!lib/api/contract/**` exception does not apply under its forbidden `lib/api/**` parent, so the line carries the disable with the issue number. The layering test, the gate, passes it, and the two baseline entries for its old import of `app/api/v1/chats/[id]/schemas.ts` are removed.
- **A new `metadata.test.ts`** checks one-line summaries and effects at run time, and pins the agent-only list, which nothing derives.
- **`returns` is one value.** Six operations answer JSON or a stream or bytes by a parameter: `add-participant` (`narrate`) and `messages/[messageId]?action=retry-uncensored` (`stream=1`) are marked json, `messages/[id]?action=swipe` (`stream=1`) sse, `characters/[id]?action=export` (JSON or PNG attachment) bytes, `mount-points/[id]/files/[...path]` GET (`raw=1`) and `system/tools?action=capabilities-report-get` (`download=true`) json, each saying so in its summary. `extract-memories-dry-run` streams NDJSON and is marked bytes.

Not declared, because the schema depends on a module above the data layer or is not the body: `createChatSchema` and `castingDefaultsQuerySchema` (`lib/chat/opening/schema.ts`), the Document Mode schemas (`lib/documents/operator-doc-http`), `SaveImageRequestSchema` (`lib/photos`), `stateBodySchema` (`lib/api/state-handlers.ts`), the custom-tool preview and audit schemas (`lib/pascal`), `createCharacterSchema`/`updateCharacterSchema` (`lib/characters`), `optimizeStreamSchema`, the subprompt schemas, `createMemorySchema` and `maintainSchema` (`lib/memory`), `scenarioBuildRequestSchema`, the roleplay-template, scenario, connection-, embedding- and image-profile, API-key and system-tools schemas (their `lib/` modules), `generateImageSchema`, `SaveDraftSchema`, `searchFilesQuerySchema` (declared by a descriptive query instead), the two mount-file `PATCH` schemas (`lib/api/mount-file-route`), `CreateJobSchema`, `ChatSettingsPutSchema`, the search-replace schemas, `aestheticContentSchema`; `turnActionSchema` and `updateParticipantSchema` (moved, but they parse a reshaped body); photos' `listQuerySchema` (parses a reshaped object; a descriptive query instead) and theme-drafts' `ExportQuerySchema` (it holds `action`, which a declared query may not). Multipart bodies, bodies read field by field and bodies parsed by mode declare no `input`.

Findings:

- Two GETs write: `embedding-profiles?action=list-models` and `image-profiles?action=list-models` upsert the provider-model cache, and `user/profile?action=theme-preference` creates a chat-settings row when none exists; they are marked `write`.
- Three defaults only answer "Action parameter required" (`POST chat-files/[id]`, `POST terminals/[id]`, `GET` and `POST search-replace`); they are declared `read` with that summary. Dropping them would leave the 400 to the dispatcher's no-default branch, a later change.
- Header comments that drift from their handlers: `chats/[id]/route.ts` (lists `POST ?action=turn`, omits several actions), `characters/[id]/route.ts` and `handlers/post.ts` (rehydrate "refuses until WP B4"), `connection-profiles/route.ts` (omits the collection `auto-configure`), `embedding-profiles/route.ts` (omits `list-providers`), `projects/[id]/route.ts` (omits the `aesthetic` actions), `groups/[id]/handlers/get.ts` (omits `get-state`), `system/tools/route.ts` (a deprecated `tasks-queue` neither declared nor dispatched), `chat-files/[id]/route.ts` (mentions S3).
- `images/[id]` DELETE's catch logs `(req as any).params?.id`, always undefined; `terminals` GET computes `liveSessions` and never uses it; `app/api/v1/ui/search/route.ts` imports `components/search/types`.
- `lib/chat/opening/schema.ts` appears to need only Zod-level pieces; if it moved to the data layer, `POST /chats` and `casting-defaults` could declare their schemas.

Tests: `__tests__/unit/lib/api/contract/query-params.test.ts` (one case per registry route), `metadata.test.ts`. Existing tests edited for import paths only, because the schema they import moved: `__tests__/unit/api/chat-update-schema-strict.test.ts`, `__tests__/unit/app/api/v1/chats/[id]/turn-action-kinds.test.ts`, `__tests__/unit/app/api/v1/chats/[id]/update-chat-schema.test.ts`, `__tests__/unit/lib/services/announcer/established-fact-writer.test.ts`, `__tests__/unit/app/api/v1/projects/create-project-schema.test.ts`.
- Coordinator's checks: the full gate. V4test smoke: walking the Salon, Aurora, Prospero, the Scriptorium and the Foundry, every API call answered 2xx; a project created, updated and deleted through the moved `createProjectSchema` and `updateProjectSchema`, and a chat update through the moved chat schemas, all answered 2xx.

### Phase 6 (S9.P6), 2026-12-08

Landed as §5.5 and §5.6 describe. `buildApiSchema` in `lib/api/contract/index.ts` turns the registry into §5.5's `ApiSchema`: resources in name order, routes in path order, verbs in `VERBS` order, actions in name order; `input` and `query` through `toJsonSchema` (`z.toJSONSchema(…, { target: 'draft-7', io: 'input', unrepresentable: 'any' })`); `response` `null` everywhere until Phase 8; `hash` the sha256 of `canonicalJson(resources)` (keys sorted at every level), so it changes with the API's shape and not with the version. `conventions.error` is the JSON Schema of today's error body (`error` required; `message`, `details`, `code`, `availableActions` optional; other keys allowed), which Phase 7 settles. Building it takes about 12 ms; all 190 inputs and 153 queries convert. `GET /api/v1/system/api-schema` builds it once per process and answers it; the `system` resource declares it as a `read` with no actions.

`scripts/generate-api-reference.ts` writes the region from the same value: the resource table (URL name, house name, summary, route count), then per resource one table per route (verb, action, effect, summary, agent-only, returns) with each operation's body and query fields under it (top-level name, compact type, required; a union of objects as "one of"). The region has no date and no version, only the registry hash, so `--check` changes only when the registry does. `npm run lint` runs `--check`, which takes about 0.35 s. `API.md` went from 8,980 lines (430 KB) to 3,932 (347 KB): about 170 lines of hand-written conventions, about 1,290 lines of "Notes by resource" across 42 resources, and the 2,472-line region. The twelve freshness notes, "SDK Examples", the provider table, "Including Credentials" and every per-endpoint request and response listing are gone.

Departures and why:

- **`buildApiSchema(quilltapVersion)` takes the version.** §5.5 wrote `buildApiSchema()`. The contract reads no file, and the client may later import `index.ts`, so the route and the script pass `package.json`'s version; the value is otherwise as §5.5.
- **The endpoint is context-free.** §5.5 did not say. It reads only the registry, which needs no database, and an HTTP client (the CLI first) wants the API's shape whatever the start-up phase and while the instance is locked, as with `status`; so it uses `createContextFreeHandler` and answers before start-up finishes.
- **The prose check also refuses a verb the route does not export** (`PATCH /api/v1/tags`), besides a path that is no route and an undeclared action. A path parameter may be written any way (`[id]`, `{id}`, a real id); `?action=a|b` checks each name; a placeholder (`<name>`, `turn-*`) and an optional query written `[?…]` are skipped. The two WebSocket paths `server.ts` upgrades (`/api/v1/system/realtime/stream`, `/api/v1/terminals/[id]/stream`) are not route files, so the script lists them as `OUTSIDE_REGISTRY`.
- **The region sits at the end of `API.md`**, after the hand-written part and its "Notes by resource", so the hand-written document reads straight through. Resource headings in the region keep their URL names as anchors (`#theme-drafts`, which `THEME_DEVELOPMENT.md` links to, still resolves); note headings are `Notes: <resource>`.

Prose drift: the check found none in `help/*.md` (its one API reference, `PUT /api/v1/embedding-profiles/{id}`, is a route). On the old `API.md` it found ten references to paths removed in 4.14 (`system/plugins/initialize` and `upgrades`, `wardrobe/transfers`, `inventory/transfers`, `atlas/transfers`) and two optional-query spellings; those went with the listings. Rewriting the notes against the code found more stale prose, corrected or dropped in the notes: `DELETE /api/v1/messages/[id]` read no `deleteMemories` (it takes `memoryAction` or `skipConfirmation`, and answers `requiresConfirmation` when memories exist); `POST /api/v1/memories?action=search` takes `characterId` in the body, not the query; a terminal `?action=kill` sends SIGHUP then SIGKILL, not SIGTERM; `POST /api/v1/characters?action=import` accepts a PNG card or `.json` file as well as JSON; `POST /api/v1/characters/[id]/photos` also takes JSON with a `fileId` or `linkId`; the chat merge action is `merge-conversation`; the stream frame list lacked `greenRoom`; image `add-tag` takes `CHAT` or `THEME`, not `CHARACTER`; the tool picker also hides the research-kit and Calliope tools; and the `turn` POST alias and `tasks-queue` body form, which the registry does not declare, were still described. Example data in the kept notes is invented; examples that might have come from real data were dropped, not reworded.

Tests: `__tests__/unit/api/system-api-schema.test.ts` (the endpoint answers `buildApiSchema(package.json's version)`, refuses `?action=zzz` with `availableActions: []`; the envelope; the hash is the canonical JSON's and ignores the version; deterministic; every resource and route once; every registry operation described with its metadata and `response: null`; every declared `input` and `query` converts to draft-7 JSON Schema), `__tests__/unit/scripts/generate-api-reference.test.ts` (the prose check passes real routes however written and catches a planted removed path, an unexported verb and an undeclared action, one of several included; the region is deterministic across versions, names every route and action, and is current in `API.md`; region splitting; compact types). No existing test was edited.
- Coordinator's checks: the full gate. V4test: `GET /api/v1/system/api-schema` answered 200 with `schemaVersion: 1`, the running version, 46 resources and 917 operations (S9.P5's 916 and the endpoint itself), 304 KB; `?action=zzz` answered 400. The plugin-routes paragraph's 404 and 405 bodies were checked against `app/api/plugin-routes/[...path]/route.ts`. No client module imports `@/lib/api/contract`, so its `node:crypto` import reaches no browser bundle today.

### Phase 7 (S9.P7), 2026-12-11

Landed as §5.8 describes. `lib/api/contract/errors.ts` holds `ErrorResponse` (re-exported by `lib/api/responses.ts`) and `errorSentence` (message, else error, else `undefined`; a string counts only when it is not blank), and imports nothing. `errorResponse(message, status, opts)` takes `{ code, details, extra, headers }`; `categoryErrorResponse(label, message, status, opts)` builds the category answers, and `validationError` is one. Both assemble the body in one private function: `error`, `message`, `code`, `details`, then the route's `extra` keys, so every moved body serializes as before. `apiErrorMessage` is `errorSentence(err.info) ?? fallback`; `readErrorMessage` is gone, and `fetchJson` and `useImportKeys` call `errorSentence`. `buildApiSchema`'s `errorBodySchema` is checked against `ErrorResponse` (`satisfies`); its descriptions changed, and the API.md region does not print it, so the region is unchanged. The fixture, `__tests__/unit/lib/api/error-body-cases.fixture.json` (24 bodies), runs in `api-error-message.test.ts`, `fetch-helpers.test.ts` and, for the CLI, `__tests__/unit/packages/quilltap/error-body.test.js`.

The inventory, on 2026-12-11, of hand-built bodies (`NextResponse.json({ error …`, any whitespace; none spelled `new NextResponse(JSON.stringify({ error …`), 41 in all, every one moved: `lib/api/middleware/context.ts` 9 (the start-up 503, the 423, the setup 503, the two 500s of the context build, the three store-unavailable 503s, the archived-character 409), `lib/api/middleware/actions.ts` 2 (the unknown-action 400, now built from `unknownActionBody`, and the action-required 400), `app/api/plugin-routes/[...path]/route.ts` 8 (category answers), `app/api/themes/assets/…` 6 and `app/api/themes/fonts/…` 8, `lib/api/file-op-failure.ts` 2, `lib/api/store-admin-failure.ts` 1, `lib/photos/save-image-response.ts` 1, `app/api/v1/chats/[id]/actions/disguise.ts` 1, `app/api/v1/mount-points/route.ts` 2, `app/api/v1/plugins/[name]/route.ts` 1; plus the pepper-vault 410, built from a constant (a category answer). None was in `lib/**/routes/`, whose factories already used the helpers. Sixteen `errorResponse` callers that passed a third `details` argument pass `{ details }`, wire unchanged.

Departures and why:

- **`headers` in the options.** The plugin dispatcher's 405 sends `Allow`; the options carry it rather than a second builder.
- **`categoryErrorResponse`, a second exported builder.** §5.8 names the category answers but no function for them; three callers need `error` as a label and `message` as the sentence, and `errorResponse` must not take a `message`, or any route could send two sentences. The chokepoint test allows only `lib/api/responses.ts` to build a body.
- **A blank sentence becomes "Request failed".** `ErrorResponse.error` is never empty; `errorResponse('')` used to send `{ error: '' }`.
- **The gate scans all of `app/api/` and `lib/`**, not only `app/api/v1/` and `lib/**/routes/`, so the theme, plugin-route and `lib/api/` bodies moved too.
- **The CLI reads through its core, not a copy.** `lib/cli-core/index.ts` exports `errorSentence` (its `inputs.json` lists `errors.ts`); `server-client.js` exports `errorSentence` over it, and `httpError`, `plugins upgrade`, the recall replay and the anchor probe use it. `httpError` and the replay add a body's `details` issues only when the sentence came from `error`, since a validation failure's `message` already sums them up.
- **`errors.ts` is core by path rule** (`architecture/layers.json`), so `lib/fetch-helpers.ts` (core) may import it. The ESLint layer rule still cannot re-include a file inside the data layer's `lib/api/contract/**` directory for a core importer, so that one import carries `eslint-disable-next-line` with #554's name; the new path rule changes how the rule treats `@/lib/api` for the data and orchestration layers, so `lib/chat/patch-chat.ts`'s #554 disable was no longer used and is removed.
- **The image generation code.** The brief before this row said the generate action sent a sentence in `error` and another in `message`. In the HTTP body it did not: it sent the sentence in `error` and the image tool's `error` (a phrase for the early refusals: "No API key configured", "Unknown provider", …) as `details.code`; the tool's result, not the body, has both. `ImageGenerationToolOutput` gained `code` (`PROFILE_NOT_FOUND`, `NO_API_KEY`, `INVALID_INPUT`, `UNKNOWN_PROVIDER`, `UNKNOWN_ERROR`, or an `ImageGenerationError`'s code); `POST image-profiles/[id]?action=generate` and `POST chats/[id]?action=retry-image-uncensored` answer it as the top-level `code`. The tool's `error` and `message`, which the model reads, are unchanged, and so is the sentence a person sees. `route-factory.test.ts`'s recorded "image item POST generate, fails" case was re-recorded for it.

Left as they were:

- **Bodies whose `code` is in `details`.** `files/[id]` DELETE (`FILE_HAS_ASSOCIATIONS`, `ARCHIVE_BUNDLE_HELD`), `images/[id]` DELETE (`IMAGE_IN_USE`, beside a second sentence in `details.message` that nothing reads), `POST plugins` (`WOULD_DOWNGRADE`), the item-family refusals (`lib/mount-index/item-folder-routes.ts`, `lib/wardrobe/routes/transfer.ts`) and the Inventory's `INVALID_SVG`. `useFileActions`, `plugins-tab.tsx` and `item-request.ts` read `details.code`, so moving it is a client change; it is a later row. None sends `message`, so the rule holds.
- **Result-shaped failures.** `{ valid: false, error }` and `{ success: false, provider, error }` answered with a 4xx or 5xx through `successResponse` or by hand (`api-keys` `import-preview`, `api-keys/[id]` `test`, the connection profile `test-connection` and `test-message`): each carries the sentence in `error` and no `message`, and the profile ones are held byte for byte by the route-factory recording.
- **The `extractErrorMessage` wrappers.** Four (`ProvingBench`, `WorkbenchEditor`, `ComposeMailDialog`, `CustomToolRunDialog`) already call `apiErrorMessage` with their fallback and follow the rule unchanged. The Salon's (`useSSEStreaming.ts`) read `.error` then `.message` off a non-`Error` object; it now calls `errorSentence`.

Found, not fixed:

- The ESLint layer rule's handling of a lower file inside a higher directory path rule (#554) is still open for the core layer.

Second round, after the coordinator's review:

- **Every client reader of an error body reads it through `errorSentence`.** A sweep of `app/` (outside `app/api/`), `components/`, `hooks/` and `lib/` client code for `.error ||`, `.error ??`, `?.error`, `data.error`, `json.error` and the `.message`/`.error` pairs converted 81 files: each read of `.error` (or `.message || .error`, either order) off a parsed HTTP error body, or an `ApiFetchError`'s `info`, is now `errorSentence(body) ?? <its own fallback>`, the fallback unchanged. That includes the Salon's `refusalMessage` and send refusal, `document-saver.ts`'s `refusalMessage`, `concierge-retry.ts`'s fallback, `api-error-text.ts`'s `writeErrorText`, `useCharacterSubprompts.ts`, `StandaloneDocumentView.tsx`, `HelpChatDialog.tsx`, `BrahmaConsolePanel.tsx`, `ExternalPromptDialog.tsx`, `ChangePassphraseCard.tsx`, `run-tool-request.ts`, `app/setup/page.tsx`, `lib/wardrobe/item-images-client.ts`, the setup wizard's request helpers and the toasts and thrown errors of the settings, tools, images, chat, character and import screens. For a body whose `error` is a sentence nothing a user sees changes; a validation failure now shows its sentence. Left on purpose: `concierge-retry.ts`'s 409 branch, which maps the `error` reason code to its own wording; three `console.error` log lines that record `errorData.error` (`save-generated-scenarios.ts`, `save-generated-physical-description.ts`, `CreateNPCDialog.tsx`); `fetchJson` results' `.error` (already its sentence); SSE events' own `error` fields (the AI import and AI wizard); TanStack query errors; the Electron share bridge's result; and a tool result in `web-search-handler.ts`.
- **The plugin configuration refusal is a category answer:** `categoryErrorResponse('Validation failed', <the sentences joined with '; '>, 400, { details: <the sentences> })`. `PluginConfigModal` reads it with `apiErrorMessage`, so it now shows the field sentences. `__tests__/unit/api/plugin-config-validation.test.ts` holds the body and what the dialog shows.
- **`API.md`'s api-keys notes** now give `import-preview`'s real answers (200 preview; 400 `{ valid: false, error }` for a file that will not open; 500) and the `test` action's (200, 400, 404, 500).

Tests: `__tests__/unit/lib/api/error-body-chokepoint.test.ts` (no hand-built body in `app/api/` or `lib/` outside `responses.ts`, across lines; no second `.error` / `.message` reader in `lib/query/` or `lib/fetch-helpers.ts`, an `Error`'s own `message` excepted; each with a planted case), `__tests__/unit/packages/quilltap/error-body.test.js`; `api-error-message.test.ts` gained "a validation failure shows what was wrong", written first and failing on `HEAD` (`Expected: "name: Name is required"`, `Received: "Validation error"`), and its "prefers error over message" case now prefers `message`. Edited because the design changed them: `responses.test.ts` (the options form; `code`, `extra`, `headers`, the blank guard, `categoryErrorResponse`), `fetch-helpers.test.ts` (`readErrorMessage` gone; the fixture through `fetchJson`), `image-generate-action.test.ts` and `route-factory.test.ts` with its fixture (top-level `code`), `retry-image-uncensored-action.test.ts` (asserts the body).

### Phase 8 (S9.P8), part 1, 2026-12-11

The infrastructure, the profile names, and the characters batch and the chat list of the chats batch. `OperationSpec.response` is typed: it must be a key of `ResponseTypes` in `lib/api/contract/responses/index.ts`, which re-exports every responses file and lists each shared type under its own name, so `tsc` refuses a name with no type behind it. `buildApiSchema` reports the declared name (`op.response ?? null`), the API.md region prints it as "`VERB` response: `Name`" under the route (the generator already did, given a name), and the registry hash changed with it. The profile kinds' list, create, get, update and delete name the types `responses/profiles.ts` already held (15 operations, through a per-kind table in `families/profiles.ts`; `profiles.ts` unchanged). In all 28 operations name 24 types.

The counts, rerun on 2026-12-11 for `/api/v1/chats…` and `/api/v1/characters…`: client sites are URL literals in `app/` (outside `app/api/`), `components/`, `hooks/` and `lib/` (the registry's own path strings and the Almanack's text left out), a literal whose action is a template counted once for each name its callers pass; a base held in a variable is one site for each verb and action it serves; byte and SSE operations are out. The CLI calls three operations here: `POST characters/[id]?action=archive` and `rehydrate` (`db-commands.js`), `POST chats/[id]?action=recall-replay` (`recall-replay-command.js`); its `extract-memories-dry-run` streams NDJSON (bytes). Sixteen operations qualify:

| Operation | CLI | Client sites |
|---|---|---|
| `GET /characters` | | 5 (setup page, `user-profile.ts` ×2, the pepper-vault gate, `useCharactersList`) |
| `POST /characters` | | 3 (New Character, Create NPC, `user-profile.ts`) |
| `GET /characters/[id]` | | 4 (`useCharacter`, `MetadataCard`, the optimizer, the pronoun-guidance filter) |
| `PUT /characters/[id]` | | 3 (the autosave, the generated physical description, `apply-character-field-updates`) |
| `POST /characters/[id]?action=avatar` | | 5 (image actions, Create NPC, the gallery ×2, the character page) |
| `POST /characters/[id]?action=archive` | yes | 1 |
| `POST /characters/[id]?action=rehydrate` | yes | 1 |
| `POST /characters/[id]/photos` | | 3 |
| `DELETE /characters/[id]/photos/[linkId]` | | 3 |
| `POST /characters/[id]/prompts` | | 3 |
| `PUT /characters/[id]/prompts/[promptId]` | | 3 |
| `POST /characters/[id]/scenarios` | | 3 (the Scenarios card, generated scenarios, the Scenario Builder's save) |
| `GET /chats` | | 4 (the Salon list, the Brahma Console's picker, Merge Conversation, the Help entity picker) |
| `GET /chats/[id]` | | 5 (`useChatData`, the avatar watch, Document Mode's state read, the sidebar activators ×2) |
| `GET /chats/[id]/custom-tools` | | 3 (the Salon gutter, the run dialog, the slash-command menu) |
| `POST /chats/[id]?action=recall-replay` | yes | 0 |

Every other operation of the two resources has two sites or fewer: two each for `GET /chats?action=casting-defaults`, `photo-albums`, `get-background`, `render-conversation`, `equip`, custom-tools `run`, `favorite`, `rename`, `set-default-partner`, `patch-metadata`, `PUT …/scenarios`; one for the rest. The family routes under a character (Atlas, Disguises, Inventory, Wardrobe) are each one base URL in their container module.

The first thirteen landed. `responses/characters.ts` holds `CharacterListResponse` (rows `CharacterListRow`, the list's projection, a type alias so a `Record<string, unknown>` reader takes it), `CharacterCreatedResponse`, `CharacterResponse`, `CharacterUpdatedResponse`, `CharacterAvatarResponse`, `CharacterArchivedResponse`, `CharacterRehydratedResponse`, `CharacterPhotoSavedResponse`, `CharacterPhotoRemovedResponse`, `CharacterPromptResponse` (the prompt create and update) and `CharacterScenarioResponse`; `responses/chats.ts` holds `ChatListResponse` (rows `ChatListRow`) and the enriched chat, participant and character shapes, moved from `lib/services/chat-enrichment.service.ts`, which imports and re-exports them. `archive-service.ts`'s two result types and `character-gallery-service.ts`'s save result are aliases of the contract's. Every handler builds its body as `successResponse<T>` / `created<T>`; six of them used `NextResponse.json`, which sends the same bytes. Client sites that read the body read it as the type (`apiFetch<T>`, or the parsed body cast where the site uses `fetch`); sites that read nothing on success are unchanged.

Departures and why:

- **Three operations wait.** `GET /chats/[id]`, `GET /chats/[id]/custom-tools` and `recall-replay` meet the rule, but their bodies are built from types the data layer cannot import: the transcript projection's message shape (inferred in `lib/chat/transcript-projection.ts`, with `PhotoLinkSummary` from `lib/photos`), `InheritedChatSettings` and its value table (`lib/settings/chat-ladder.ts`), the custom-tool definition, vocabulary and roster types (`lib/pascal/`), and `MemorySearchExtraction` and `RecallTrace` (`lib/memory/recall/`). Typing them means moving those types down, into the contract or `lib/schemas/`, with the domain modules importing them back; that is a ruling about who owns memory, Pascal and settings types, not a move of response types, so it is left for one. The chat detail would also retype the Salon's `Chat` state (`app/salon/[id]/types.ts`). The three are left untyped by the owner's ruling (2026-12-11, §8), with the reason above.
- **A client's own type stays where it is an input, not a copy.** `SalonChatShape` (the Salon card transform's parameter, which a test builds), the Aurora page's `Character` model and the New Chat `Character` (both built by tests) are kept; each is now satisfied by the server's type at the fetch site, and its fields were corrected where the server sends something else. `useCharactersList<C>` keeps its row parameter but refuses one that requires a field the list does not send (`C extends ListedAs<C>`). Of its 19 callers, AuroraView now reads `CharacterListRow`, New Chat and Add Character had their rows corrected (below), and the other 16 pass unchanged.
- **The detail cache's optimistic patch is cast.** The Aurora autosave lays a page-shaped patch (a physical description without the id the server mints) over the cached server body until the refetch; the cast is at that one line.
- **Pure response copies are gone:** `CharacterResponse` in `useCharacter.ts` and in `MetadataCard.tsx`, `CharacterPronounsResponse`, AuroraView's `Character`, the Brahma Console's `ChatRow`, Merge Conversation's `MergeChatRow` and `MergeChatParticipant`, and the inline casts at the create, prompt, archive and rehydrate sites.

Client and server differences found (the types now say what the server sends; nothing a client does changed):

- `defaultImageId` and `defaultImage` are `null` when absent, and `defaultImage.url` is always `null`, where the Aurora page, AuroraView, New Chat, Add Character and the Salon card shape said `string | undefined`. `EmbeddedPhotoGallery`, `GalleryGrid`, `AvatarSelector` and `ImageGallery` widen their avatar-id props to take the `null` they were already given.
- A chat list participant's `character` is `null` when the character is gone, and its `avatarUrl` can be `null`; the Salon card shape had them optional and non-null.
- AuroraView declared `description: string`; the list sends `null` or omits it.
- The list's scenarios carry only `id`, `title` and `content`; AuroraView read them as whole `CharacterScenario`s (it never touches the missing fields).
- Optional fields declared but never sent: `avatarUrl` on the Aurora `Character`, New Chat's `Character` and Add Character's option (the character GET and list send none).
- Found, not fixed: the character optimizer reads `characterData.character ?? characterData.data ?? characterData` from `GET /characters/[id]`; the server never sends `data` or a bare character, so the fallbacks are dead. The site is left untyped rather than change it. AuroraView's list updater writes `{ characters }` back to the cache, dropping `count` (nothing reads it). The Scenario Builder's save reads one inline union over four endpoints and is left as it is.

Tests: new `__tests__/unit/lib/api/contract/responses.test.ts` (every named response is a type exported under that name from the folder; `ResponseTypes` keys each type under its own name; no file in `app/`, `components/`, `hooks/`, `lib/`, `packages/`, `plugins/`, `scripts/` or `types/` outside the folder declares a type of a response name; a planted second declaration is caught). `__tests__/unit/api/system-api-schema.test.ts` checks each operation's `response` against its registry entry instead of `null` (the one expected edit). No other test changed; `typecheck:tests` stays at its baseline.

### Phase 8 (S9.P8), part 2, 2026-12-11

The memories batch. Counts rerun on 2026-12-11 for `/api/v1/memories…`, by part 1's method (a URL held in a constant counts once for each verb it is sent with; the settings cards' shared hook reads and writes each config action at one site). The CLI calls six operations: `POST ?action=search`, `maintain`, `repair` and `anchor-gate-probe`, `GET ?action=maintenance-status`, and `PUT /memories/[id]`. Seven qualify:

| Operation | CLI | Client sites |
|---|---|---|
| `GET /memories` | | 3 (the Commonplace Book list by `characterId`; the Salon's chat count by `chatId` in `useChatData` and `useMemoryActions`) |
| `POST /memories?action=search` | yes | 0 |
| `POST /memories?action=maintain` | yes | 1 (the maintenance dialog) |
| `GET /memories?action=maintenance-status` | yes | 1 (the maintenance ledger) |
| `POST /memories?action=repair` | yes | 0 |
| `POST /memories?action=anchor-gate-probe` | yes | 0 |
| `PUT /memories/[id]` | yes | 1 (the memory editor) |

Every other operation has two sites or fewer: two for `GET ?action=backfill-embeddings` and `GET ?action=character-memory-counts`; one each for the rest (`POST /memories`, `GET` and `DELETE /memories/[id]`, `DELETE /memories`, each config action's read and write, `regenerate-all`, the backfill start). None serves bytes or a stream.

Typed (three): `GET /memories` names `MemoryListResponse`, the union of `MemoryCharacterListResponse` (`memories` as `MemoryWithTagDetails`, `count`, `totalCount`), `ChatMemoryCountResponse` and `MessageMemoriesResponse`, one per query parameter, each built by its own branch as its member; `POST ?action=search` names `MemorySearchResponse` (rows `MemorySearchRow`: the memory, `score`, `usedEmbedding`, `tagDetails`); `PUT /memories/[id]` names `MemoryUpdatedResponse` (`{ memory }`). All are `Memory` and `Tag` from `lib/schemas/` plus what the handler adds. The five bodies moved from `NextResponse.json` to `successResponse<T>`, which sends the same bytes. Client sites: the Commonplace Book list reads `apiFetch<MemoryCharacterListResponse>`; `useChatData` and `useMemoryActions` cast the parsed count to `ChatMemoryCountResponse`. The registry now names 31 operations and 27 types.

Left untyped by the owner's ruling (§8), with the reason: `maintain` (its dry run answers `MaintenanceReport`, `lib/memory/maintenance/types.ts`), `maintenance-status` (`LedgerStatus`, `lib/memory/maintenance/ledger.ts`), `repair` (`MemoryGraphRepairReport`, `lib/memory/repair.ts`) and `anchor-gate-probe` (`AnchorGateProbeResult`, `lib/memory/anchor-gate-probe.ts`). Each is a report type `lib/memory/` owns, not a `lib/schemas/` entity; describing it in the contract would be a second declaration of it. Their client sites keep their own types.

Departures and why:

- **One name for a three-way answer.** `GET /memories` answers a different body for each of its three query parameters; `response` names the union, and each client reads the member for the parameter it sends.
- **Component types kept.** The Commonplace Book list's `Memory` is also the card's, the editor's and the digest view's input; it is kept, and the server's row satisfies it at the fetch. The memory editor sends one request to `POST /memories` (untyped, one site) or `PUT /memories/[id]` and reads one inline type over both answers, so it is left as it is.

Client and server differences found: none. Every client reads only fields the server sends. Found, not fixed: the CLI's `memories search` reads a refusal's `error` directly rather than through `errorSentence` (S9.P7's reader); for a body that fails the route's validation it would show the label "Validation error" instead of the field sentence.

Tests: no new test; `responses.test.ts` covers the three new names. No test was edited.

### Phase 8 (S9.P8), part 3, 2026-12-11

The Scriptorium batch (`/api/v1/mount-points…`). Counts rerun on 2026-12-11 by part 1's method, with one clarification: a site is a place that sends the request and reads (or declares) its answer. A wrapper that does both (`useDocumentStoresQuery`, `fetchDocumentStore`, `document-store-requests.ts`, `useLibrarySource`'s `postAction`) is one site for each action its callers pass. A function that only builds the URL (`buildMountFileItemUrl`) counts each caller that sends it. The byte routes are out: `blobs/[...path]` `GET` and `files/[...path]` `GET ?raw=1` (`buildMountFileRawUrl`). The server-side URL builders in `lib/` (stored-file links, galleries, transcript attachments) put a URL in an answer and send nothing, so they count as no site.

The CLI (`docs-commands.js`, `sync-command.js`) calls 15 operations here, and one more operation qualifies on client sites alone. Sixteen qualify:

| Operation | CLI | Client sites | Typed |
|---|---|---|---|
| `POST /mount-points?action=semantic-search` | yes | 0 | no: `DocumentSearchResult` (`lib/mount-index/document-search.ts`) |
| `POST /mount-points/[id]?action=scan` | yes | 1 (the Scriptorium) | no: `scanStore`'s result (`store-admin.ts`) |
| `…?action=write-file` | yes | 0 | no: `writeFile`'s result (`file-ops.ts`) |
| `…?action=delete-file` | yes | 0 | no: `DeleteResult` (`file-ops.ts`) |
| `…?action=move-file`, `copy-file`, `link-file` | yes | 1 each (`useLibrarySource`) | no: the file-op results (`file-ops.ts`) |
| `…?action=delete-folder` | yes | 1 | no: the folder-op result (`folder-ops.ts`) |
| `…?action=move-folder` | yes | 2 (rename and move, `useLibrarySource`) | no: the folder-op result |
| `…?action=sync` | yes | 0 | no: the sync report (`lib/mount-index/sync`) |
| `…?action=reindex`, `embed` | yes | 0 | no: the index passes' results (`reindex.ts`), spread under the handler's `mountPointId` and `mountName` |
| `POST /mount-points/[id]/folders` | yes | 2 (the destination dialog, `useLibrarySource`) | `MountFolderCreatedResponse` |
| `GET /mount-points/[id]/files/[...path]` (JSON) | yes | 7 (the Workbench library and editor ×4, the run dialog's preset load, the document viewer) | no: `ReadMountFileResult` (`read-file.ts`) |
| `PUT /mount-points/[id]/files/[...path]` | yes | 3 (the Workbench editor, the run dialog's preset save, `useLibrarySource`) | `MountFileWrittenResponse` |
| `DELETE /mount-points/[id]/files/[...path]` | | 4 (the Workbench library and editor, `useLibrarySource`, the file preview's delete) | no: `DeleteResult` |

Every other operation has two sites or fewer: two for the file `PATCH` (rename, describe); one each for the store list, create, get, update and delete, `search-files`, `stray-files`, `settle-stray-files`, `convert`, `deconvert`, `copy-folder`, `unlink-file`, the file listing, `links` and `render-html`. The blobs list, upload, `PATCH` and `DELETE` have none.

Typed (two). `MountFolderCreatedResponse` is `{ path }`. `MountFileWrittenResponse` is the eight fields the item route's `PUT` picks out of `storeMountFile`'s result: `fileType` is `DocMountFile['fileType']` from `lib/schemas/`, `kind` is written as its three literals, and the rest are strings and numbers. Both handlers moved to `successResponse<T>`; the folder route has two returns, so both were changed. The one client site that reads a body, the Workbench editor's `putFile` (`mtime`), reads `apiFetch<MountFileWrittenResponse>`. The other sites read nothing on success. The CLI's readers (`mkdir`'s `path`; `write --base64`'s `relativePath`, `sha256`, `sizeBytes`) read fields the server sends. The registry now names 33 operations and 29 types.

Left untyped by the owner's ruling (§8), as the table says: in each case the handler answers a result type `lib/mount-index/` owns, as it is or spread. Declaring it in the contract would be a second declaration of it. The item `PUT` is typed because its handler builds the body field by field from `lib/schemas/` types and primitives. The item `DELETE` answers `DeleteResult` as it is, so it is not typed.

Client and server differences found: none. The Workbench's `{ mtime: number }` was a narrower copy of the `PUT` answer and is replaced. `fetchDocumentStore` and `document-store-requests.ts` declare their own types for store records and action results (`DocumentStore`, `ScanResponse`, …); those operations either fall below the rule or are left untyped, so the declarations stay.

Tests: none new; `responses.test.ts` covers the two names. No test was edited.

### Phase 8 (S9.P8), part 4, 2026-12-11

The system batch (`/api/v1/system/…`). Counts were rerun on 2026-12-11 by part 3's method. Excluded: byte, SSE and WebSocket operations (`backup/[id]`, `dynamic-backgrounds?action=image`, `tools?action=export`, `capabilities-report-progress`, `ai-import-stream`, `capabilities-report-get` with `download=true`, `realtime/stream`). Excluded too: `lib/api/middleware/context.ts`'s mention of `startup-status`, which is a server path, not a request.

The CLI calls four operations: `GET status` (`server-client.js`'s identity probe), `GET jobs/[id]` (`docs-commands.js`'s `pollJob`), `GET plugins?action=upgrades` (`plugin-server-commands.js`) and `POST tools?action=export` (bytes). Five qualify:

| Operation | CLI | Client sites | Typed |
|---|---|---|---|
| `GET /system/status` | yes | 0 | `SystemStatusResponse` |
| `GET /system/jobs/[id]` | yes | 1 (the Tasks Queue's job dialog) | `BackgroundJobResponse` |
| `GET /system/plugins?action=upgrades` | yes | 1 (the plugin update notice) | no: its `check` is the start-up plugin update check, a type the start-up state owns |
| `GET /system/autonomous-rooms` | | 3 (the Salon list, the room badges, the management card) | `AutonomousRoomListResponse` |
| `GET /system/unlock` | | 5 (setup, the unlock page, the start-up gate, the auto-lock provider, its settings card) | `UnlockStateResponse` |

Every other operation has two sites or fewer. Two each: `data-dir` `GET`, `tools?action=tasks-queue` and `tools?action=import-execute`. One each for the rest. `GET /system/api-schema` has none and no CLI caller, so it does not qualify and names no response. Had it qualified, `ApiSchema` (exported from `lib/api/contract/index.ts`) could be named through a re-export in `responses/`, which is not a second declaration. Nothing was added for it.

Typed (four):

- **`SystemStatusResponse`** is the route file's unexported `SystemStatusBody`, moved as Phase 4 said it would be. The route still answers with `NextResponse.json<SystemStatusResponse>(body, { headers })`, because it sends `Cache-Control: no-store` and `successResponse` takes no headers.
- **`UnlockStateResponse`** writes the key state as its four literals. The handler builds the body field by field from `DbKeyState` (`lib/startup/dbkey.ts`), so `tsc` checks the two against each other. A fifth state in `DbKeyState` fails the handler until the contract names it.
- **`BackgroundJobResponse`** is `{ job: BackgroundJob }` from `lib/schemas/`.
- **`AutonomousRoomListResponse`** has rows whose fields are typed from `ChatMetadata`. The handler read every run, schedule and budget field through an `unknown` record cast. It now reads them from the chat row itself, the same object, so it sends the same values. That is the one handler change beyond the response type; `projectId` keeps its own guard.

Client sites:
- **Room readers:** the Salon list's `AutonomousRoomsListResponse`, the badges' and the card's `AutonomousRoom` and `RunState`, and `useAutonomousRoomAction`'s `CachedRoom` are deleted. All four share `queryKeys.system.autonomousRooms`; they now read and patch one type, where they had declared four.
- **Job dialog:** `FullJobDetail` (`components/tools/tasks-queue/types.ts`) described the job dialog's body as the queue listing's row plus three fields. It is deleted; the dialog and `TaskDetails` take `BackgroundJob`.
- **Unlock readers:** the auto-lock provider and its settings card (one query key) read `apiFetch<UnlockStateResponse>`. The unlock page and the start-up gate cast the parsed body. Setup types its `state` read from the contract.

The registry now names 37 operations and 33 types.

Client and server differences found:

- `FullJobDetail` declared `typeName` and `estimatedTokens` (queue-listing fields the single-job read never sends). It also limited `status` to five values, where the row can also be `COMPLETED` or `DEAD`. `TaskDetails` reads none of the missing fields, so nothing showed wrong.
- The management card declared `runSpendUSD` optional; the server always sends it.
- **A live bug, found and not fixed:** the CLI's `pollJob` (`packages/quilltap/lib/docs-commands.js`, behind `quilltap stores reindex` / `embed --wait`) treats `COMPLETED`, `FAILED` and `CANCELLED` as terminal. The server has no `CANCELLED`. A failed attempt is `FAILED` while retries remain and `DEAD` after the last (`background-jobs.repository.ts`). So the poll stops early on a job that is about to retry, and polls forever on a job that has died. It also reads a `body.data.job` fallback that the server never sends.

Tests: none new; `responses.test.ts` covers the four names, and `system-status.test.ts` holds the status body's six keys unchanged. No test was edited.

### Phase 8 (S9.P8), part 5, 2026-12-11

The settings batch: the `settings` resource (The Foundry's chat settings, the instance-setting routes, general state and text replacements), `api-keys` and `user/profile`. The profile kinds were named in part 1. The other routes a Foundry card reads (`themes`, `plugins`, `models`, `providers`, the template and tag routes) belong to their own resources and come with "the rest". Counts were rerun on 2026-12-11 by part 3's method. The instance-setting cards' shared components (`BoundedNumberInstanceSetting` and its kin) count as one site for each verb they send.

- **The CLI calls none of these routes.** `quilltap settings get` reads `instance_settings` straight from the database on a read-only connection (`settings-commands.js`), so it is no call site. `settings set` is not available yet.
- **One operation qualifies:** `GET /api/v1/api-keys`, with three client sites: `useApiKeysQuery` (the one read hook), the setup wizard's `listApiKeys`, and its `loadExistingConfig`.
- **Everything else has two sites or fewer:**
  - Two each: `GET /settings/chat` (`useChatSettingsQuery`, the wizard's config load), the Brahma Console setting's `GET` and `PUT`, `POST /api-keys`, `POST /api-keys?action=import`, and `PUT /user/profile`.
  - One each: every other instance-setting route, general state, the text-replacement routes, the other key actions, and the profile reads and theme preference.

Typed (one): `GET /api/v1/api-keys` names `ApiKeyListResponse`: `{ apiKeys: ApiKeyListRow[], count }`. Each row is `ApiKey`'s id, provider, label, active flag, last use and timestamps from `lib/schemas/`, plus the handler's `keyPreview`; the secret is never in it.
- **Handler:** answers through `NextResponse.json<ApiKeyListResponse>`, which it keeps because it sets its no-cache headers on the response.
- **`useApiKeysQuery<K>`:** reads the envelope as the type, and refuses a row type that requires a field the list does not send, as `useCharactersList` does.
- **The API Keys card's `ApiKeyListItem`** was a copy of the row, used only for this list. It is deleted; the tab, the card and the per-provider view take `ApiKeyListRow`.
- **The setup wizard** reads both of its fetches as the type. It keeps `StoredApiKey` as the narrower input type of `quick-setup-plan.ts`.

The registry now names 38 operations and 34 types.

Client and server differences found: `ApiKeyListItem` declared `lastUsed: string | null`. A key never used has no `lastUsed`, so the field can be absent. The card shows "Last used" only when the field is set, so it already handled a missing value. The other callers' row types (`ApiKeyRow`, the local `ApiKey`s) need nothing the list does not send.

Tests: none new; `responses.test.ts` covers the name. No test was edited.

### Phase 8 (S9.P8), part 6, 2026-12-11

"The rest": every resource not covered by parts 1–5. That is everything in `resources/` except chats, characters, the three profile kinds, memories, mount-points, system, settings, api-keys and user. Counts were rerun on 2026-12-11 by part 3's method. The Atlas, Disguises, Inventory and Wardrobe families count once per container base-URL builder, as in part 1. Excluded: byte and SSE operations (`files/[id]` `GET` and `?action=thumbnail`, `files/proxy`, the message stream `POST /messages`, `messages/[id]?action=swipe`, `terminals/[id]/stream`) and the server-side URL builders in `lib/`.

The CLI calls four operations here, all in `plugin-server-commands.js` and `plugin-commands.js`: `GET /plugins`, `GET ?action=check-upgrades`, `POST ?action=install` and `POST ?action=reload`. With the client counts, thirteen qualify:

| Operation | CLI | Client sites | Typed |
|---|---|---|---|
| `GET /plugins` | yes | 1 | no: the plugin registry's exported state (plugins, stats, errors) |
| `GET /plugins?action=check-upgrades` | yes | 1 | no: the upgrade check's metadata and failures |
| `POST /plugins?action=install` | yes | 1 | no: the installed manifest |
| `POST /plugins?action=reload` | yes | 0 | no: the reload's stats and errors |
| `DELETE /chat-files/[id]` | | 3 (the image modal, a tool message's image, the photo gallery) | `ChatFileDeletedResponse` |
| `POST /files?action=upload` | | 3 (the AI Wizard's document, a project upload, the AI import) | `FileUploadedResponse` |
| `DELETE /files/[id]` | | 3 (the rehydrate dialog's bundle, the file preview ×2) | `FileDeletedResponse` |
| `POST /images` | | 4 (the AI Wizard, Create NPC, the upload dialog ×2) | `ImageCreatedResponse` |
| `GET /llm-logs` | | 3 (the Salon, a character's logs, the Tools card) | `LLMLogListResponse` |
| `DELETE /messages/[id]` | | 4 (`useMessageActions`) | `MessageDeleteResponse` |
| `GET /scenarios` | | 3 (the General scenarios page, the chat's scenario picker, New Chat) | no: the scenario store's parsed entries (`lib/scenarios`) |
| `GET /projects/[id]/scenarios` | | 3 (the project page, the chat's scenario picker, New Chat) | no: the same, through the scenario route factory |
| `GET /tools` | | 4 (the chat and project tool settings, Run Tool, the slash-command menu) | `ToolListResponse` |

Every other operation has two sites or fewer: two each for `GET /groups`, `GET /groups?action=scenarios`, `GET /messages`, `DELETE /images/[id]`, `GET /photos`, the template and provider lists, `GET /tags` and `/tags/[id]`, `ui/search`, `themes/[themeId]?action=tokens`, the terminal list and `kill`, `projects/[id]?action=get-background` and `aesthetic`, and the help-chat routes. One each for the rest.

Typed (seven), each built field by field from `lib/schemas/` entities and primitives:

- **`ChatFileDeletedResponse` and `FileDeletedResponse`** are `{ success: true }`.
- **`FileUploadedResponse`** is `{ data: StoredFileEntry }`. `StoredFileEntry` is `serializeFileEntry`'s shape over `FileEntry`, and `serializeFileEntry` (`app/api/v1/files/shared.ts`) now declares that return type. The file list `GET` uses it too but is not named, having one site.
- **`ImageCreatedResponse`** is `{ data: CreatedImage }`, the object both upload branches build. Each branch's `responseData` is annotated, since an unannotated `source: 'import'` widens to `string`.
- **`LLMLogListResponse`** is `{ logs: LLMLog[], count, total, limit, offset }`.
- **`MessageDeleteResponse`** is the union of the memory-cascade confirmation and the deletion. The deletion member declares `requiresConfirmation?: never`, so a reader can test the flag on either.
- **`ToolListResponse`** is `{ tools: AvailableTool[], count }`. `AvailableTool` moved here from `app/api/v1/tools/route.ts`, which now imports it.

Client sites:
- The three LLM-log readers' `{ logs: LLMLog[] }` became the type.
- The tool readers' inline shapes became the type, and the slash-command menu's `ToolsResponse` is gone. That menu, Run Tool and the tool-settings dialogs now read one type for `queryKeys.tools.byChat` and `.availability`.
- `components/tools/tool-settings/types.ts`'s copy of `AvailableTool` is gone; the file re-exports the contract's, so its importers did not change.
- Run Tool imported `AvailableTool` from the route file, an `app/` import out of `components/`. It now imports from the contract, and the `appLeaf` baseline line for it is deleted. `__tests__/unit/components/chat/RunToolModal.test.tsx` changed its import path to match: the one test edit, an import path only.
- `useMessageActions` reads its two body-reading deletes as the types.
- The AI Wizard, Create NPC, the AI import and the project upload read the upload answers as the types; the project upload's own `UploadResponse` is gone, and it keeps `UploadedProjectFile` as its output type.

The registry names 45 operations and 41 types.

Left untyped by the owner's ruling (§8), as the table says: the four plugin operations answer the plugin registry's and the installer's types (`lib/plugins`), and the two scenario lists answer the scenario store's parsed entries.

Client and server differences found: none that change what a reader shows. The deletion sites that read a body before checking `ok` (`useMessageActions`' confirmation probe) read an error body as the answer type until the `ok` check, as they did before.

#### Phase 8 totals

Across the six parts, the registry names 45 operations with 41 shared types:

- **From spec 5:** 15 profile operations name the 12 types its profile kernel wrote.
- **From this phase:** 30 operations name 29 types it added: 13 in part 1, 3 in part 2, 2 in part 3, 4 in part 4, 1 in part 5 and 7 in part 6.
- **Left untyped by the owner's ruling:** 28 operations that met the rule but whose body is a type owned above the data layer: 3 in part 1, 4 in part 2, 14 in part 3, 1 in part 4 and 6 in part 6. The CLI calls most of them, and its JavaScript gains nothing from a type. A later spec that moves those types into `lib/schemas/` can name them.

Every named type has one declaration, in `lib/api/contract/responses/`. Its handler builds the body as that type, and its clients read it as that type; client copies of the shapes were deleted or corrected to the server's. No route changed what it sends.

