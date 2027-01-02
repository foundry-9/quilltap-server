# Refactor 5.1 — The API layer: thin routes over shared operations

**Status:** In progress. The phases that have landed are logged in §9 and are not listed here. Proposed 2026-12-28, written against HEAD abc30168f (5.1.0-dev.0). Spec S5 of the 5.1 backend refactor ([index](refactor-5-1.md), [runbook](refactor-5-1-runbook.md)). The request wrapper parses the body from the contract, one place turns errors into answers, a save says what it was made from, a create can be repeated safely, and a route handler holds parse, call and answer and nothing else.

Line numbers drift. Every site below is named by file and symbol. `R/` stands for `server/routes/v1/`.

## 1. The problem

### 1.1 The contract describes a body and nothing parses with it

The API registry (`lib/api/contract/`) declares every route, verb and `?action=`. The wrappers use it to refuse an unknown action. They do not use its `input`. Each handler reads and parses its own body, so the same four questions (which schema, is an empty body allowed, are unknown keys refused, what does a parse failure answer) are decided again at each site.

| Measure | Count | How counted |
|---|---|---|
| Routes / verbs / operations | 170 / 388 / 954 | a script that loads `API` and walks it |
| Operations on a verb other than GET | 638 | same script |
| of them with `input` declared | 208 | same script; many of the other 430 take no body |
| Declared inputs that are strict / drop unknown keys / are a union | 37 / 170 / 1 | same script, from each object schema's `catchall` |
| Direct `.json()` reads of a request | 279 in 133 files | TypeScript syntax tree over `server/routes` and `lib`, client code (`lib/ui`) left out |
| Direct `.formData()` reads | 16 | same |
| Reads that swallow a parse failure (`.json().catch(…)`) | 30 in 23 files | `rg`, client code left out by hand |
| Schema files under `lib/api/contract/schemas/` with no strict object at all | 25 of 35 | `rg` per file |

`docs/developer/rules/api-and-security.md` already says that a body is strict and that a present but invalid body is a 400. No gate holds either. The same fault was fixed at its own site for #166, #168, #176, #220, #221 and #920.

### 1.2 One error type means three things

`handleRouteError` (`lib/api/middleware/context.ts`) answers 400 "Validation error" for any `ZodError`. The base repository's `validate` throws the same type for a stored row that no longer fits its schema, and so does code that builds a bad value itself. So a damaged row is reported to the person as their own invalid input.

### 1.3 Handlers catch, and hide the shared answers

The middleware knows how to answer an archived character (409), an unreadable vault or store (503), a held path (409) and a malformed body (400). It only sees what escapes the handler. In the route layer there are 426 catch clauses; 229 answer a 500, and 213 of those neither rethrow nor name `ZodError` (syntax tree over 292 files: `server/routes`, `lib/api` without the contract, `lib/system-tools`, and the `routes` folders and route factories under `lib`; a catch counts when its text holds `serverError(`, `serverFailure(`, `respondToError(` or a 500 status). To get past its own catch a route has to remember a line such as `if (error instanceof FixedPathOccupiedError) throw error`. There are 17 such lines (`rg`: 11 for `ZodError`, 4 and 2 for the other two).

Another 31 lines in `server/routes` choose a status by searching an error's message with `includes` or `startsWith` (`rg`). Rewording a sentence in a service turns a 400 into a 500 and no type fails.

162 error classes are declared under `lib` and `server` (`rg "class \w+ extends \w*Error"`, tests left out). Some carry a status and code (`ItemRefusal`), some a code (`FileOpError`, `StoreAdminError`), some a status (`SceneCloseError`), most neither.

### 1.4 Rules live in handlers

157 repository write calls are made directly in 62 files under `server/routes` (syntax tree; a call `repos.<table>.<verb>` whose verb writes). 27 functions make two or more such writes, or one in a loop (same tree, a slightly narrower verb list; 91 functions make exactly one). None of them is a transaction. A tool, a job, an import or the CLI that does the same act gets only the part its author remembered. `layers.json` cannot see this, because the api layer may import everything.

### 1.5 A save does not say what it was made from

83 operations use PUT or PATCH. Three take what the caller had read: the store file PUT (`mtime`), the memory PUT (`loaded`) and the theme draft PUT (`revision`). Everywhere else the last writer wins, with whole texts. #872, #1064 and #1095 are this class.

### 1.6 The server cannot tell a repeat from a second request

Creates are safe only while one window's button is disabled. #877, #887 and #1048 were each fixed in the component. A lost answer followed by a retry still doubles.

### 1.7 Three hand-kept copies of one conversation route family

Help, Brahma and Calliope each have an item, a collection and a messages route: 11 files, 1,939 lines (`wc -l`). They have drifted. Help and Calliope read "is a reply being written" before the transcript, with a comment that says why; Brahma reads it after, in another route. Calliope trims a title and caps it at 200 characters; the other two accept a title of spaces. `verifyHelpChat` exists twice.

### 1.8 Freshness is each route's own string

`serveStoredBytes` (`lib/api/serve-stored-bytes.ts`) decides the type and disposition of stored bytes. How long a browser may keep them is an option the caller types. Three route files send `private, max-age=3600` at four sites for bytes that can change under their address. This is the class of #902.

## 2. Goal

- An operation's body is declared once, with `defineBody`, strict all the way down. The wrapper parses it and hands the handler a typed value. A handler cannot read the request's body.
- Three kinds of failure, mapped in one function: a request that does not validate is a 400; a stored row that does not validate is a logged 500 with a code; a domain refusal answers its own status and code. Handlers do not catch to answer a 500.
- A handler makes no more than one repository write, and only when that write is the whole act. Everything else is a function below the route.
- A save of free text or of a whole JSON value carries the value it was made from. A changed value is a 409 `CHANGED_ELSEWHERE` with the current value, and the Angular editor shows it. Keyed records send changed keys.
- A create can carry an `Idempotency-Key`, and a repeat gets the first answer.
- One route factory for help, Brahma and Calliope.
- `serveStoredBytes` owns `Cache-Control`, `ETag` and the 304.
- A destructive or instance-wide request with an optional target names its target or says `all: true`.
- Each rule is held by a gate that can only tighten.

## 3. Non-goals

- What a repository read does when it fails, and the error classes for a failed read and a damaged row: S1 (S1.P9). This spec maps them.
- The conditional update itself (`updateIf`), changed-key writes, the settings patch door, the state tiers, and record files keeping frontmatter they do not own: S2. This spec gives them an HTTP form.
- Transactions that ordinary repository writes can join: S3.
- Realtime hints. The 18 `publishRealtime` calls in `server/routes` go with S6, not here.
- Seats, stored lines, the chat row, stopping a run before a delete: S7. The delete of a conversation's rows is S11's (S11.P18).
- Store paths, uploads that replace a file, and preconditions on store writes: S8. Folder and document verbs: S10.
- Deleting a project, group, tag or character, and resetting the built-in characters: S11.
- Stream frames, how a reply ended, and making a profile ready to call, the refusal of a key that is switched off included: S12 (S12.P12). Clearing a profile's key when the key is deleted: S11 (S11.P13, S11.P16).
- Two items made at once under one title: S2 (S2.P23), as a create-only write in the item kernel. Its refusal is an `ItemRefusal`, which §5.3 maps.
- Lists that read whole tables, counts made by reading a transcript: S13. The conversation factory uses the count doors that exist today.
- Theme install and the plugin loader: S15. The CLI's own offline work: S16.
- Parsing the query string from the contract. `query` stays a description, held by `query-params.test.ts`. The faults found were in bodies.
- Declaring a typed `response` for more operations. The rule for when to do so does not change.
- Plugin routes (`/api/plugin-routes/**`) and the theme file routes outside the registry, except for cache headers.
- Remembering an idempotency key across a restart, or for a stream.
- Private findings: see `.claude/plans/`.

## 4. Known state

Every item below was traced by reading, end to end, by two readers. Nothing was run. Each gets a failing test before its fix. If the test passes on HEAD, the item is struck and this spec says so.

What is already right and is kept: `readJsonBody` tells an empty body from a malformed one; `guardRequestBodyParsers` tags a parse failure; `errorResponse` is the one builder of an error body; the registry, its families and its completeness tests; the memory edit's `loaded` guard (`lib/memory/admission/update-memory.ts`); the theme drafts' revisions; `ItemRefusal`; `createSingleFlight` and `createCache`.

A fact that limits several items: SQLite calls are synchronous here. Two requests can only interleave at a real wait, such as reading a body, a file, the network or a model.

**One measured risk.** Handing a handler a typed body needs the registry to keep each operation's literal schema type, which `read`, `write` and `destructive` in `define.ts` widen away today. A copy of the contract with those three made generic was type-checked outside the tree on 2026-12-28: 461,018 type instantiations against 451,745, and the same check time (0.79 s against 0.76 s). One cast in `families/item-images.ts` has to change. The approach is affordable.

### Items

| Id | Severity | Title | Site | Basis | Phase |
|---|---|---|---|---|---|
| L083 (#1327) | medium | A misspelled or unreadable memory maintenance or repair request runs for every character, for real | `R/memories/route.ts` `handleMaintain`, `handleRepair`, `maintainSchema`; `repairSchema` | traced | S5.P1 |
| L084 (#1318) | medium | The Library and qtap links can show and download a file's old version for up to an hour | `R/mount-points/[id]/files/[...path]/route.ts`, `R/mount-points/[id]/blobs/[...path]/route.ts`, `R/chats/[id]/qtap-target/route.ts` (GET); `serveStoredBytes` | traced | S5.P6 |
| L085 (#1220) | medium | Regenerate all memories clears the extraction queue before it can refuse | `R/memories/route.ts` `handleRegenerateAll` | traced | S5.P2 |
| L086 (#1350) | medium | API key import stores duplicates when existing keys cannot be read, and matches providers by exact text | `R/api-keys/route.ts` `handleImport`, `handleImportPreview` | traced | S5.P4 |
| L087 (#1328) | low | A malformed request is a server error in the import, text replacement and scenario routes | `R/characters/handlers/post.ts` `handleImport`; `R/chats/route.ts`; `R/settings/text-replacements/route.ts` and `[id]/route.ts`; `scenarioErrorResponse` in `lib/mount-index/scenario-item-route-factory.ts` | traced | S5.P1 |
| L088 (#1329) | low | An unreadable delete request deletes the chat's earliest-opened document, not the one named | `R/chats/[id]/actions/documents.ts` `handleDeleteDocument`, `resolveTargetDocument` | traced | S5.P1 |
| L089 (#1221) | low | A refused update has already saved part of itself | `R/characters/[id]/handlers/put.ts` `handleUpdateCharacter`; `R/chats/[id]/helpers.ts` `processChatUpdates` | traced | S5.P2 |
| L090 (#1376) | low | A damaged stored row is reported as the person's invalid input | `lib/api/middleware/context.ts` `handleRouteError` | traced | S5.P8 |
| L091 (#1340) | low | A provider failure in document semantic search is a general server error, not an embedding failure | `lib/embedding/embedding-service.ts` `generateEmbedding` | traced | S5.P3 |
| L092 (#1341) | low | Favorite, control and Carina switches on an archived character give a server error | `R/characters/[id]/handlers/post.ts` `favorite`, `toggle-controlled-by`, `toggle-carina` | traced | S5.P3 |
| L093 (#1314) | low | The Console can open without the reply that finished while its page loaded | `R/brahma-console/[id]/route.ts` `handleGet`; `R/brahma-console/[id]/messages/route.ts` `handleGetMessages` | traced; only while the realtime socket cannot connect | S5.P7 |
| L094 (#1308) | low | One empty picture in a batch reports the whole paid batch as failed | `R/images/route.ts` `handleGenerateImage`; `lib/tools/handlers/image-generation-handler.ts` | traced | S5.P5 |
| L095 (#1222) | low | Running an import skips the format check that its preview makes | `lib/system-tools/import.ts` `handleImportExecute` | traced | S5.P2 |

### Further candidates, unverified

Seen by the first reader only. The phase that touches the code writes the test first, and files and fixes the ones that fail.

| Candidate | Site | Basis | Where |
|---|---|---|---|
| An unreadable body to an embedding profile's `?action=reindex` re-embeds everything | `lib/profiles/routes/descriptors.ts` `handleReindex` | failed its test; fixed in S5.P1 | S5.P1 |
| `POST /brahma-console` with malformed JSON opens a chat with the defaults | `R/brahma-console/route.ts` | failed its test; fixed in S5.P1 | S5.P1 |
| An unknown key on most PUTs is dropped and answered 200 | §1.1 | unverified as a user fault; the 170 is counted | S5.P10 to S5.P20 |
| Three character switches and the avatar switch flip the stored value, so a second window does the opposite of what was clicked | `R/characters/[id]/handlers/post.ts`; `R/chats/[id]/actions/toggle-avatar-generation.ts` | unverified | S5.P14, S5.P17 |
| `update-tool-settings` with one list clears the other | `updateToolSettingsSchema` | unverified | S5.P17 |
| Two imported keys with one provider and label both become "(imported)" | `R/api-keys/route.ts` `handleImport` | failed its test; fixed in S5.P4 | S5.P4 |
| `defaultPartnerId` in a character PUT or create skips the checks its own action makes | `lib/characters/api-schemas.ts` | unverified | S5.P14 |
| A PUT of a group or tag deleted meanwhile answers 200 with `null` | `R/groups/[id]/actions/group-crud.ts`; `R/tags/[id]/route.ts` | unverified | S5.P15 |
| `order: [null]` in a profile reorder is a 500, and a failure midway leaves a mixed order | `lib/profiles/routes/descriptors.ts` `handleReorder` | unverified | S5.P11 |
| `?raw=0` and `?raw=false` serve raw bytes | `readQuerySchema` in `lib/api/contract/schemas/mount-points.ts` | unverified | S5.P13 |
| A PATCH with `rename` and `description` can answer 500 after the rename landed | `R/mount-points/[id]/files/[...path]/route.ts` | unverified | S5.P13 |
| Multipart `tags` that are not a list are a 500 | `R/files/actions/upload.ts`; `R/images/route.ts` | unverified | S5.P13 |
| `POST …/blobs` may answer 201 with `blob: null` | `R/mount-points/[id]/blobs/route.ts` | unverified | S5.P13 |
| `return handler(…)` without `await` inside a `try`, so the catch never runs | `R/memories/route.ts`; `R/files/[id]/actions/delete.ts` | unverified | gone with the catches |
| `DELETE /terminals/[id]` answers 404 for a session of an earlier server run | `R/terminals/[id]/route.ts` | unverified | S5.P19 |
| "Chat not found" is 400, 404 or 500 depending on the action | `R/chats/[id]/actions/` | unverified | S5.P17 |
| Standing facts typed in the scene-close dialog are not kept when `standing.md` changed meanwhile: the close is filed and only names the history | `lib/scene-close/service.ts`, the standing step; `web/src/app/surfaces/salon-keeping/scene-close-draft.ts` | unverified, seen while bringing this spec into line | S5.P32 |
| Edited standing facts are dropped when the file changed since the proposal, and Accept without an edit writes a proposal that a sweep changed after the card was drawn | `acceptStandingProposal` in `lib/history/standing.ts`; `handleHistoryFiling` | unverified; the first half is from S2 §4.2 | S5.P32 |
| Theme files of an installed plugin are sent as `immutable` with no version in their address | `resolveThemeAssetUrl` in `lib/themes/theme-registry.ts`; `server/routes/themes/assets/[...path]/route.ts` | fixed in S5.P6 | S5.P6 |

## 5. Design

### 5.1 The body in the contract

**File:** `lib/api/contract/body.ts` (data layer, under the existing `lib/api/contract/**` path rule).

```ts
export interface BodySpec<T> { readonly kind: 'json' | 'form'; readonly schema: ZodType<T>; readonly mayBeEmpty: boolean; readonly expects?: readonly string[] }

export function defineBody<S extends z.ZodRawShape>(shape: S): BodySpec<z.output<z.ZodObject<S, $strict>>>;
export function defineBody<Z extends z.ZodType>(schema: Z): BodySpec<z.output<Z>>;   // a refinement or a union of strict objects
export function patchBody<S extends z.ZodRawShape>(entity: z.ZodObject<S>): BodySpec<…>; // patchSchemaOf, made strict
export function emptyOr<T>(body: BodySpec<T>, whenEmpty: z.input<…>): BodySpec<T>;     // the only way an absent body is allowed
export function formBody<S extends z.ZodRawShape>(fields: S, files: Record<string, 'one' | 'many' | 'optional'>): BodySpec<…>;
export function openValue(reason: string): z.ZodType<Record<string, unknown>>;         // a nested object whose keys are the user's
```

- `defineBody` makes the object strict. It also walks the schema (objects, arrays, unions, records, wrappers) and throws at module load if a nested object drops unknown keys. `openValue(reason)` marks the places where the keys belong to someone else: a chat's state, a plugin's data, an uploaded character card, an export document.
- `emptyOr` is written where an empty body has a documented meaning. An empty body anywhere else is a 400. A malformed body is always a 400.
- `formBody` parses text fields through the shape (with the JSON-in-a-field cases, such as `tags`, as a `jsonField(schema)` helper) and checks that each named file is there and is a file.

`OperationSpec` (`define.ts`) gains four fields and loses `input` at the end of the sweeps:

```ts
readonly body?: BodySpec<unknown>;   // absent: the operation takes no body
readonly failure?: string;           // the sentence for an unexpected error: 'Failed to fetch project'
readonly repeat?: 'once' | 'safe';   // §5.6
readonly wholeInstance?: true;       // §5.7: this act is always over everything
```

`read`, `write` and `destructive` become generic (`<const O extends OperationOptions>(summary, options: O) => OperationSpec & O`), so `API[path].POST.actions.repair` keeps its body's type. `buildApiSchema` and `scripts/generate-api-reference.ts` read `body` in place of `input`.

A schema that today sits in a route file or a factory because it uses a constant from a higher layer moves to `lib/api/contract/schemas/`, and the constant moves down to `lib/schemas/`. 24 files hold such schemas (`rg -c "z\.(object|strictObject)\("` over the route layer). Examples: `MAINTENANCE_PHASES` for `maintainSchema`, and `lib/characters/api-schemas.ts`, which imports only `lib/schemas` already.

### 5.2 One wrapper

**File:** `lib/api/middleware/serve.ts` (api layer).

```ts
export const POST = serve(API['/api/v1/memories'].POST, {
  default: async ({ body }, ctx) => created(await rememberByHand(body, ctx)),
  actions: {
    repair: async ({ body }, ctx) => successResponse(await repairMemoryGraph(body)),
  },
});

export const PUT = serve(API['/api/v1/projects/[id]'].PUT, {
  load: async ({ params }, { repos }) => (await repos.projects.findById(params.id)) ?? missing('Project'),
  default: async ({ body, loaded }) => …,
});
```

- A handler takes `(input, context)`. `input` is `{ body, params, query, request, loaded }`. `body` is typed from the operation, and is `undefined` when the operation declares none. `request` is an `ApiRequest`: `Request` without `json`, `text`, `formData`, `arrayBuffer`, `blob` and `body`. A handler that needs a body has to declare it.
- The order is: undeclared action (as now) → readiness gate and run (as now) → **parse the body** → `load` → repeat check (§5.6) → handler → error mapping (§5.3). Parsing before loading ends the read-then-wait gap in `R/chats/[id]/handlers/post.ts`, which reads the chat first and hands that object to its actions after the body has arrived.
- The table must name exactly the declared actions, and `default` is required or refused as the entry says. This is the existing `ActionTable` rule.
- `serveFree(entry, handlers)` is the same without a request context, for the 16 uses of `createContextFreeHandler` (10 files). It parses, and it maps errors, which `createContextFreeHandler` does not do today. `whenServerReady` stays.
- The exported function keeps today's signature, `(request, { params: Promise })`, so the router and the route tests that call `POST(request, …)` do not change.

`createContextHandler`, `createContextParamsHandler`, `createContextFreeHandler`, `withActionDispatch`, `withCollectionActionDispatch` and `dispatchAction` stay until the last sweep, then go (S5.P29).

### 5.3 Three kinds of failure

**`lib/domain-error.ts`** (new top-level entry, core layer in `architecture/layers.json`, imports nothing):

```ts
export type RefusalStatus = 400 | 403 | 404 | 409 | 413 | 422 | 423 | 500 | 502 | 503;
export class DomainError extends Error {
  constructor(sentence: string, readonly refusal: { status: RefusalStatus; code: string; details?: unknown; extra?: Record<string, unknown> });
}
export class NotFoundError extends DomainError {}         // missing('Project') throws one: 404, code NOT_FOUND
export class ChangedElsewhereError extends DomainError {} // §5.5
```

Three statuses need a rule, so that the other specs use them alike:

- **423** is a store that is there and shut: disabled, being converted, or with its folder away (S10's `store-closed` and `unreachable`). An archived character's vault is not one of these. It answers 409 everywhere, as `CharacterArchivedError` does.
- **503 `READ_FAILED`** is a read that failed, in a database or in a store. S10's `unreadable` answers it when the bytes could not be read.
- **500** in a refusal is only for stored content that was read and is damaged, or a step that broke after its effect. It always carries a code and is logged as an error.

The message is the sentence a person reads. It still passes through `errorResponse`, which removes paths on disk.

**`lib/api/middleware/map-error.ts`**, `mapRouteError(error, operation, request)`, is the one mapping:

| Thrown | Answer | Logged |
|---|---|---|
| `RunStoppedError` | 423, as now | debug |
| `RequestValidationError` (thrown only by the wrapper's parse; holds the `ZodError`) | 400 `validationError`, as now | debug |
| `RequestBodyParseError` | 400, as now | debug |
| `DomainError` | its status, sentence, code, details and extra keys | error for 500 and up, warn for 409 to 423, debug below |
| S1's `InvalidRowError` (and `InvalidSettingError`): a stored row that does not validate | 500, code `INVALID_ROW`, S1's sentence, `details` with the table and id and no values | error |
| S1's `RepositoryReadError` and the others it lists: a read that failed | 503, code `READ_FAILED`, S1's sentence | error |
| the three "store unavailable" errors, which S1 puts under its `UnreadableError` | 503 with their id as an extra key, as now | error |
| anything else, a bare `ZodError` included (from S5.P29) | 500 through `serverFailure(operation.failure, error)` | error |

Until S5.P29 a bare `ZodError` stays a 400, because unconverted handlers still parse by hand.

These classes extend `DomainError` and keep the answers their own mapper gives today, byte for byte. One that escaped unmapped, and was a 500, now gets that answer everywhere: `CharacterArchivedError`, `FixedPathOccupiedError`, `GlyphSvgError` (its `details.code` stays), `ItemRefusal`, `FileOpError`, `StoreAdminError`, `DatabaseStoreError`, `SceneCloseError`, `HistoryActionError`, `StorytellerRoundError`, `RelinkFromBackupError`, `WearRefusal`, `EmbeddingError` (400 `EMBEDDING_FAILED`, as the store search answers), `TextReplacementRuleConflictError` and the scenario errors. The code-to-status tables in `lib/api/file-op-failure.ts` and `lib/api/store-admin-failure.ts` move beside their classes, and those two files, `scenarioErrorResponse` and the item families' mappers go when their callers stop catching. S8 and S10 may later replace the store classes. They then extend the same base.

The services under `lib/photos/` and the others whose messages are searched today throw `DomainError`s, and the message tests go with their sweep.

A catch is still right in a handler when it does something other than answer a 500: it continues with a partial result, or cleans up and rethrows.

### 5.4 The gate over the route layer

**File:** `__tests__/unit/architecture/thin-routes.test.ts`, with its baseline in `architecture/thin-routes.json`. It reads the syntax tree of the route layer: every file that `layers.json` puts in `api`. It holds four counts by file, and one list. Each may only fall. A file missing from the baseline has zero, and a baseline entry higher than the tree fails too, so a fix has to lower it.

| Key | Fails on |
|---|---|
| `handParsed` | a `.json()`, `.text()` or `.formData()` call on a request outside `lib/api/` (279 + 16 at the start) |
| `caught500` | a catch clause that answers a 5xx and does not rethrow (229) |
| `repoWrites` | a direct repository write (157 in 62 files) |
| `messageTests` | a test of an error's message with `includes` or `startsWith` in the route layer (31 in `server/routes`, 3 in the `lib` part) |
| `manyWrites` | a named function with two or more repository writes, or one inside a loop (27) |

At the end the first two, the fourth and the fifth are empty. `repoWrites` ends as the functions whose single write is the whole act.

A verb counts as a write by the classification the job child already uses (`lib/repositories/method-classification.ts`, held by `method-classification-guard.test.ts`), not by a second list of prefixes. The 157 is a hand-list count, so the baseline is generated from the classification when the gate lands.

Two contract tests change: `metadata.test.ts` refuses an operation whose `body` is not a `BodySpec`, and `registry-completeness.test.ts` accepts `serve` and `serveFree` as wrappers. Every gate here uses the shared `stripComments` and the syntax tree, and has a planted case for each count.

### 5.5 Preconditions on a save

**Which saves (D7).** Free text and whole JSON values carry what they were made from. A name, a color, a switch or a number does not: the last click is what the person means.

**The request.** The body gains `expected`, a map from field to the value the editor was opened with, exactly as it was read, with `null` for "nothing there":

```json
{ "instructions": "…new text…", "expected": { "instructions": "…text as loaded…" } }
```

`defineBody(shape, { expect: ['instructions', 'description'] })` adds `expected` to the schema and to the type. If a body holds one of those fields and not its expected value, the answer is 400, code `EXPECTED_VALUE_MISSING`, with a sentence that tells a script author what to send.

**The check.** The operation passes `expected` to the door that owns the text. Each door compares and writes in one step and answers `written`, `changed` with the live value, or `gone`. The route turns `changed` into the 409 and `gone` into a 404.

| Kept in | Door | Phase |
|---|---|---|
| a row | S2's `updateIf(id, expected, patch)` (S2.P5) | S5.P22 |
| a character's, project's or group's row and store files | the same call on the store-backed base (S2.P13) | S5.P22, S5.P23 |
| a prompt, scenario or subprompt file | S2's record rewrite (S2.P17), on S8's required `Expect` (S8.P22) | S5.P23 |
| a chat line | S7's `editLine`, which takes `expected` (S7.P14) | S5.P25 |
| a chat's scene | S7's `changeScenario`, which S5.P33 gives an `expected` argument over `updateIf` | S5.P33 |
| a Wardrobe, Inventory, Atlas or Disguises item | the item kernel's `updateMany`, whose patch takes `expected` (S2.P15) | S5.P30, S5.P31 |
| dressing instructions, an aesthetic, a caption | `editDatabaseDocument` (S2.P2), or the caption's one setter (S9.P16) | S5.P24, S5.P30, S5.P34 |
| standing facts | the proposal's own condition (S2.P6) and the file's mtime | S5.P32 |

An item file holds many fields, and its mtime moves when a switch or a folder changes. So the item kernel compares the named fields with the record it has just scanned, inside the shelf's write chain, and not the file's mtime. When the write itself meets a newer file, the operation runs once more from a fresh scan (S2.P15), and the comparison is made again. The value compared is the one the GET answers, made by the same projection, so trimming on the way in cannot cause a false refusal. If the stored value already equals the new one, the save succeeds: that is a repeat, or two people agreeing. Values are compared with `jsonEqual` (`lib/query/draft.ts`, data layer, pure).

**The refusal.** `ChangedElsewhereError(fields, current)`: 409, code `CHANGED_ELSEWHERE`, `details: { current: { field: value } }`. Nothing of the request is written. The type `ChangedElsewhereDetails` is declared in `lib/api/contract/errors.ts`, so the server, the app and the CLI read one shape. The memory edit's `edited-elsewhere` answers the same code and details; its `loaded` stays as a synonym for one release and is then `expected`.

**Keyed records send changed keys.** Characters' fact sheets already do (`patch-metadata`). State for a chat, project, group and the instance takes `{ set, unset }`, which the route turns into the change list of S2's `patchTier`. Replacing the whole of it remains for the one case that needs it, mending a file that does not parse: `{ replace, expected }`, where `expected` is the raw text on show. The two lists saved whole (`taboo` phrases and `text-replacements?action=bulk-replace`) carry the list they were made from.

**The gate.** `__tests__/unit/lib/api/contract/preconditions.test.ts` walks the body of every PUT and PATCH operation. A string with no maximum or a maximum over 1,000, or an open value, must be under `expect` or in the test's allowlist with a reason. It walks every POST `?action=` the same way, because four saves are actions: dressing instructions, a chat's scene, a history filing, and the scene close. An action that creates, sends or runs something is on the allowlist as "not a save". A new long text field cannot be added without the question being answered.

**Every editor of free text (D7).** This is the whole list. An editor not here has a standing reason on the allowlist.

| Editor | Phase, or the reason |
|---|---|
| project and group text, prompt and roleplay templates | S5.P22 |
| characters, prompts, subprompts, scenarios of a character, project, group and General | S5.P23 |
| state, aesthetics, whole lists and option maps | S5.P24 |
| messages, memories | S5.P25 |
| Wardrobe and Inventory items, dressing instructions | S5.P30 |
| Atlas entries, disguises | S5.P31 |
| standing facts, from the History card and from the scene-close dialog | S5.P32 |
| a chat's scene | S5.P33 |
| a file's caption in the Library | S5.P34 |
| history entries, `standing.md` and the rubric opened as files; any other document | they open in Document Mode, which sends the mtime and shows a conflict in its pane; S10.P17 supplies the current text |
| custom tools | the Workbench sends `expected_mtime` and asks before it replaces; S8.P28 makes a file that is gone a 409 too |
| theme drafts | they send their revision |

**In the Angular app.**

- `lib/query/changed-elsewhere.ts` (data): `changedElsewhere(error): { current } | null`.
- `draftOf` (`web/src/app/data/draft.ts`) exposes `base`, the value it was last adopted from. That is what a form sends as `expected`. It gains `rebase(current)`, which moves the base and keeps the draft.
- `web/src/app/ui/changed-elsewhere.ts`: `<qt-changed-elsewhere [mine] [current] (keepMine) (takeTheirs)>`, a notice above the field that shows the newer text. "Keep mine" calls `rebase` and saves again; "take the newer" calls `reset`. The text typed is never dropped. It shows the newer text as plain text, with no diff view, and is announced to a screen reader.
- After a save, the form's base is what the server answered, not what was sent. `character-autosave.ts` folds its own patch into the cache today. It must adopt the answer, or the server's trimming would make the next save look stale.
- The autosave engine already sends one request at a time, so a save never competes with its own predecessor.
- `expected` doubles the size of a body. A `keepalive` request over the browser's limit already goes as an ordinary one (`keepaliveFits`). The character page gets the same check.

### 5.6 A repeat is recognized

**The header.** `Idempotency-Key`, a UUID made by the client for one act of the user.

**The server.** `lib/api/middleware/repeat.ts`. For an operation declared `repeat: 'once'` and a request that carries the header:

- the same key while the first is running joins it (`createSingleFlight('api.repeat')`);
- the same key after an answer below 500 gets that answer again, from `createCache` (ten minutes, 200 entries, bodies up to 1 MB);
- an answer of 500 or more is not kept, so a retry runs again;
- the same key with a different path, action or body is a 400, code `IDEMPOTENCY_KEY_REUSED`. The body is compared by hash;
- no header: as today;
- a lock clears the cache (`performLock`).

The registry's type refuses `repeat: 'once'` on an operation that returns a stream or bytes.

**The client.** `lib/query/action-key.ts`: `createActionKey()` returns `headersFor(body)`. It hands out the same key while the body is the same and no answer has come, and a new one after any answer or a changed body. So the second, different name typed during a save is a new request, and the retry of a lost answer is not. `web/src/app/data/action-key.ts` is the injectable form. `apiFetch` does not add a key on its own: only the caller knows what one act is.

**Which.** The default POST of each collection route that creates a row, plus `?action=import` (characters, chats, API keys), `import-execute`, `images?action=generate`, and `quick-create`. `metadata.test.ts` requires every default POST on a collection path to declare `repeat`, as `'once'` or `'safe'`.

### 5.7 Saying "everything"

An operation whose target is optional must not widen when the target is missing. `scoped(shape, 'characterId')` in `body.ts` builds a body that has exactly one of the target and `all: true`. Neither is a 400 that names both.

It applies to `memories?action=maintain`, `repair` and `backfill-embeddings`, to `discard-held-mail` (`ids` or `all`) in the disguise family, and to `embedding-profiles/[id]?action=reindex`, whose `scope` becomes required (`'all'` or `'mismatched-dim'`). `delete-document` and `close-document` on a chat name their document: the form with no id goes, and `resolveTargetDocument` loses its fallback.

An act that is always over everything (`regenerate-all`, `delete-data`, `restore`, `bulk-replace`, `reset-builtins`) says so in its name and carries `wholeInstance: true`. The gate, in `metadata.test.ts`: a write or destructive operation with an optional body field that names a target (`characterId`, `chatId`, `ids`, `scope`, `chatDocumentId`) fails unless the body is `scoped` or on an allowlist with a reason.

### 5.8 One conversation route family

**Files:** `lib/console-engine/routes/conversation-route-factory.ts` and `descriptors.ts` (api layer by the existing `lib/**/routes/**` rule), and `lib/api/contract/families/conversations.ts` for the shared shape. The model is `lib/profiles/routes/`.

`createConversationRoutes(kind)` returns `collection`, `item` and `messages` route sets for `'help' | 'brahma' | 'calliope'`. The factory owns: finding the chat and checking its type; the list, from the `listConversations` that S13.P5 makes, which counts in SQL; create; rename (trimmed, 1 to 200 characters); `set-model`; upload and `discard-upload`; stop; delete; reading messages, with `runOpen` read **before** the transcript; attachment views; send (`refuseSecondRun` just before the stream; `sseStreamResponse` for the headers). The descriptor holds what differs: the 404 name, the create body, the extra actions (`update-context`, `set-context`, `save-output`, `keep`, `try`, `discard`, `picture-route`), the picture gate, the extra fields on an item. The factory never asks which kind it serves.

The addresses, action names and answers do not change, apart from `runOpen` on Brahma's messages and the title rule. The nine route files that remain are one call each; the two `_shared.ts` go.

Delete goes through S7's one door that stops the run first (S7.P27, which also owns `lib/calliope/delete-theme-draft.ts`). When S11.P18 lands, the factory's one call becomes `deleteEntity('chat', …)`, which calls S7's stop itself. The second attachment sweep in the Brahma and Calliope deletes goes, since `chats.delete` already does it, and the counts they answer come from that door.

The gate: `__tests__/unit/lib/console-engine/conversation-routes-chokepoint.test.ts` fails on a file under `R/help-chats`, `R/brahma-console` or `R/calliope` that is more than a factory call, and on a comparison with a kind's name inside the factory.

### 5.9 `serveStoredBytes` owns freshness

```ts
serveStoredBytes(request, body, { mimeType, filename, requested, validator?, forever?: { versionParam: 'v' }, extra? })
```

- `cacheControl` goes. The door sends `private, no-cache` and an `ETag`, and answers a matching `If-None-Match` with a 304.
- With no `validator` the door hashes the bytes it is about to send, which it already holds. This is always right, also for a folder store whose file changed since the last scan. `validator` is for the callers that can answer without reading the bytes (`R/files/[id]` download and thumbnail). They keep `storedBytesETag` with `ifNoneMatchHits` and `notModifiedResponse`.
- `forever` is for an address that names its version. It sends `immutable` only when the request carries that parameter, and revalidates otherwise. The theme asset and font routes use it.
- The collage of `system/dynamic-backgrounds` revalidates too. The draw is cached on the server, and a 304 is cheap.
- `thumbnail.ts` stops writing its headers by hand.

The gate: `serve-stored-bytes.test.ts` gains a tree search that fails on `max-age` or a hand-written `Cache-Control` in the route layer. `server/http/static.ts` serves built files and is outside it.

### 5.10 The operations that leave the routes

One function for each act that has a rule. It takes typed input, returns a result, and throws a `DomainError` to refuse.

| Operation | Leaves | Lives in | Owner |
|---|---|---|---|
| seat, return, remove, set status, hand over | `R/chats/[id]/actions/participants.ts`, `helpers.ts` | `lib/chat/seats/` | S7 |
| edit, delete, re-attribute lines; file and cancel a Courier reply | `R/messages/[id]/route.ts`, `R/chats/[id]/messages/[messageId]/route.ts`, `actions/bulk.ts` | `lib/chat/lines/` | S7 |
| named changes of the chat row; scenario change; informs; delete a conversation | `helpers.ts` `processChatUpdates`, `scenario.ts`, `inform.ts`, `handlers/delete.ts` | S7's modules | S7; the delete's rows S11 |
| rename, delete, open and close a document; create a folder; move files in and out of a project | `R/documents/route.ts`, `actions/documents.ts`, `R/mount-points/[id]/folders/route.ts`, `R/projects/[id]/actions/files.ts` | S10's modules | S10 |
| delete a project, group, tag, character; reset the built-ins; discard an archive bundle | `project-crud.ts`, `group-crud.ts`, `R/tags/[id]/route.ts`, `R/characters/handlers/post.ts`, `R/files/[id]/actions/delete.ts` | S11's modules | S11 |
| replace an uploaded file | `R/files/shared.ts` | S8's store door | S8 |
| `startRegenerateAll()` | `R/memories/route.ts` | `lib/background-jobs/regenerate-all-sweep.ts` | S5.P2; S4.P5 and S7.P10 change this function, not the route |
| `importApiKeys(keys, policy)`, `planKeyImport` | `R/api-keys/route.ts` | `lib/api-keys/import-keys.ts` | S5.P4 |
| `storeEachPicture(images, store)` | `R/images/route.ts`, the image tool | `lib/image-gen/store-each.ts` | S5.P5; S12.P34 maps its result to `done-but` |
| `assertExportManifest(data)` | `lib/system-tools/import.ts` | `lib/import/quilltap-import/manifest.ts` | S5.P2 |
| `rememberByHand(input)` | `R/memories/route.ts` POST | `lib/memory/admission/` | S5.P27 |
| `saveProfile(kind, input, id?)`: checks, write and default flag in one transaction | `lib/profiles/routes/profile-route-factory.ts` | `lib/services/save-profile.ts` | S5.P27 |
| `savePluginConfig(name, config)` | `R/plugins/[name]/route.ts` | `lib/plugins/save-config.ts` | S5.P27 |
| lock, unlock and set up the instance's key | `R/system/unlock/route.ts` | `lib/startup/instance-lock-actions.ts` | S5.P27 |
| `createTemplate` / `updateTemplate` with pattern derivation | both roleplay template routes | `lib/roleplay-templates/save.ts` | S5.P28 |
| `joinProjectRoster`, `addGroupMember`: the archived rule, over S2's `addToRoster` and the member table | `roster.ts`, `group-crud.ts` | `lib/projects/roster-access.ts` (exists), `lib/groups/members.ts` | S5.P28 |
| `importCharacterCard(buffer or data)` | `R/characters/handlers/post.ts` | `lib/sillytavern/import-card.ts` | S5.P28 |
| `generatePictures(request)` for the dialog and the tool | `R/images/route.ts`, `lib/tools/handlers/image-generation-handler.ts` | `lib/services/generate-pictures.ts` | S5.P28 |
| `attachStoreFileToChat`, `keepGeneratedPictures` | `R/chats/[id]/files/route.ts`, `actions/tools.ts` | `lib/chat/` | S5.P28 |

Rebuilding vectors after an embedding profile changes is a derived copy and S6's (`queueFullReembed`, S6.P2). `saveProfile` calls it.

## 6. Phases

Every phase leaves the tree green: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, the unit and integration suites. "Baseline" means `architecture/thin-routes.json`. Every phase with a B records its fix in `docs/CHANGELOG.md`. Flags: B a fix a user could notice, C a change under `packages/quilltap`, W a change under `web/`, n neutral, ! high risk. No phase needs a migration, a new table or a plugin change, and none edits `lib/backup/restore/restore.ts`. Every pass by hand on the scratch instance (§7) may be deferred.

### Fixes that need nothing built

**S5.P1. An unreadable body is a 400.** Flags: B. Closes L083, L087, L088.
- What: the 30 `.json().catch(…)` sites in 23 files stop. Where an empty body has a meaning they use `readJsonBody`; elsewhere plain `req.json()`. The site in `handleReindex` with its own `try` too. `maintainSchema`, `repairSchema` and `closeDocumentSchema` become strict. The parse in the four routes of L087 moves out of the `try`, and `scenarioErrorResponse` leaves `RequestBodyParseError` to the middleware. An empty body keeps today's meaning until S5.P21.
- Needs: nothing.
- Tests first: `__tests__/unit/api/memories-consolidation-actions.test.ts`: `maintain` with the body `{"characterId": ` is a 400 and queues nothing, and `{"dryrun": true}` is a 400 (L083; the same for `repair`). A new table test, `__tests__/unit/server/routes/v1/malformed-body.test.ts`: `{"a":` to the character import, the chat import, a text replacement create, bulk and PATCH, and a scenario PUT and POST is a 400 (L087), and to `delete-document` is a 400 with no file deleted (L088).
- Gate: the table test also searches the route layer for `.json().catch(` and `.formData().catch(` on a request and fails on any.
- Docs: `api-and-security.md`, Inputs.
- Size medium, risk low.

**S5.P2. Check first, then act.** Flags: B. Closes L085, L089, L095.
- What: `startRegenerateAll()` finds the profiles with a strict read and refuses before it deletes a job. Clearing and enqueueing become one transaction in S5.P12. This phase owns the function and its place. S4.P5 (which jobs are cleared) and S7.P10 (which profile is used) change the function, not the route, and both run after this phase. Should S7.P10 land first all the same, its choice of the default profile is kept as the code moves. `handleUpdateCharacter` checks that the prompt is one of the character's before it saves the other fields. `processChatUpdates` makes every check, then one `chats.update`. `assertExportManifest` is called by `executeImport` and `previewImport` themselves, so every caller gets it: the start-up seed, the archive service and the built-in reset as well as the two actions. All of them write `quilltap-export` 1.0 today.
- Needs: nothing.
- Tests first: `__tests__/unit/api/memories-regenerate-all.test.ts`: with no connection profile the answer is a 400 and `deleteByTypesAndStatuses` was not called (L085). `put.route.test.ts`: a PUT with a title and an unknown `defaultSystemPromptId` is a 400 and `characters.update` was not called; a chat PUT with a valid template and an unknown image profile is a 404 and wrote nothing (L089). `__tests__/unit/lib/system-tools/import-manifest.test.ts`: executing a document with no manifest, or with version 2.0, is a 400 and imports nothing (L095).
- Docs: `help/system-import-export.md` if its wording about a refused file changes.
- Size medium, risk low.

**S5.P3. A failure says what failed.** Flags: B. Closes L091, L092.
- What: `generateEmbedding` awaits both calls inside its `try`. The three character switches lose their catch.
- Needs: nothing.
- Tests first: `embedding-service.test.ts`: a plugin that rejects with a plain `Error` gives an `EmbeddingError` (L091). `__tests__/unit/server/routes/v1/characters/[id]/handlers/post.archived-switches.test.ts`: each switch on an archived character is a 409 with the archived sentence (L092).
- Size small, risk low.

**S5.P4. Key import goes through the key store.** Flags: B. Closes L086.
- What: `importApiKeys` and `planKeyImport` in `lib/api-keys/import-keys.ts` run under the store's lock, read with `getApiKeysOrThrow` and compare providers with `isSameProvider`. Preview and import share the plan, so they agree. Each stored key joins the list the next one is compared with. The lock is not re-entrant, so the import uses the store's inner write and not `storeApiKey`. The route still associates the keys with profiles and releases held embedding jobs after it.
- Needs: nothing.
- Test first: `__tests__/unit/server/routes/v1/api-keys/import.test.ts`: when the existing keys cannot be read, nothing is stored and the answer is a failure; a key saved under a provider's old name is recognized as a duplicate, in the import and in the preview.
- Gate: a tree search fails on `createApiKey(` outside `lib/api-keys/`, the restore and the `.qtap` import.
- Size small, risk low.

**S5.P5. One empty picture does not lose the batch.** Flags: B W. Closes L094.
- What: `storeEachPicture` in `lib/image-gen/store-each.ts` stores what it can and answers `{ stored, failed }`. It is the one place where a batch of pictures can succeed in part: S12.P34 maps `failed > 0` with something stored to the tool contract's `done-but`, and builds nothing of its own. The route answers 201 with the stored pictures and `failed: n`, or a 502 when none could be stored. The `generate_image` tool uses it and tells the character how many failed. The dialog shows how many were lost.
- Needs: nothing.
- Test first: `images/generate-image-profile.test.ts`: of three images with an empty second, two are stored and answered and `failed` is 1. The same for the tool handler.
- Docs: `help/generate-image.md`; `concierge-and-images.md`.
- Size small, risk low.

**S5.P6. Stored bytes are always checked for freshness.** Flags: B. Closes L084.
- What: §5.9.
- Needs: nothing.
- Test first: a route test for each of the three routes: the answer says `private, no-cache` and has an `ETag`; the same request with `If-None-Match` is a 304; after the bytes change it is a 200 with the new bytes. The theme file routes: `immutable` only with `?v=`.
- Gate: §5.9's search.
- Docs: `api-and-security.md`, Untrusted paths, bytes and URLs.
- Size small, risk low.

**S5.P7. The Console asks about the run before it reads the messages.** Flags: B W. Closes L093.
- What: Brahma's messages route answers `runOpen`, read before the transcript, as the other two do. `injectConsoleMessages` and `ConsoleSeat.found` (`web/src/app/surfaces/brahma/`) use that value, and reading it as false after true reads the messages again.
- Needs: nothing.
- Test first: `brahma-console/routes.test.ts`: `isRunOpen` is asked before `getMessages`, and the answer carries it. `console.spec.ts`: with the socket never connected, a run that ends between the two reads still shows its reply.
- Size small, risk low.

**S5.P35. A loopback-bound server answers only to the addresses it was told about.** Flags: B.
- What: D13, in `lib/api/request-origin.ts`. `RequestOriginOptions` gains `loopbackBind?: boolean`. When it is absent, `checkRequestOrigin` takes it from `resolveBindAddress({ quilltapHost: process.env.QUILLTAP_HOST, hostname: process.env.HOSTNAME }).loopback` (`lib/net/bind-address.ts`), the answer `server/main.ts` binds by, and hands it to `isAllowedHost`. With a loopback bind, an IP address in `Host` is accepted when `isLoopbackAddress` (`lib/net/ip-classifier.ts`) says it is loopback, or when `BASE_URL` or `QUILLTAP_ALLOWED_HOSTS` names it. Any other IP address is refused with the gate's 403 and the sentence it has now for a name: `host not allowed (192.168.1.20); add it to QUILLTAP_ALLOWED_HOSTS`. Unaffected: a host name, which follows the rule it has; a proxy reached by name; a proxy that rewrites `Host` to loopback; and a bind that is not loopback, the Docker image's included, which goes on accepting any IP address. An IPv6 address is listed in brackets, as `Host` spells it. No caller changes: `server/app.ts`, `lib/realtime/upgrade-auth.ts` and the upgrade in `server/http/dev-proxy.ts` pass no option and get the default. The module's comment states the new rule. A refusal is logged as it is now, and the setting that decided the bind goes into a debug line.
- Needs: nothing.
- Runs after: nothing. It is numbered last because it was added last.
- Tests first: `__tests__/unit/lib/api/request-origin.test.ts`. Under a loopback bind, `192.168.1.20:3000` is refused and the reason names `QUILLTAP_ALLOWED_HOSTS`; the same address is accepted when that setting or `BASE_URL` names it, a bracketed IPv6 address included; `localhost`, `app.localhost`, `127.0.0.1`, `[::1]` and a listed name are answered as before, and an unlisted name is refused as before. With a bind that is not loopback, `192.168.1.20:3000` is accepted unlisted. With no option given, the bind is read from `QUILLTAP_HOST` and `HOSTNAME`. The case "answers to loopback names and IP literals" holds `10.0.0.7` today; it is split by bind, and the commit says so. `upgrade-auth`'s suite gains one case for a WebSocket.
- Docs: `api-and-security.md`, The network boundary; `help/network-access.md`, in "Use a name instead of an IP address" (the list of addresses always accepted), the reverse proxy advice and the "Forbidden" question: a proxy on the same computer that is reached by a bare IP address and passes it on needs that address in `QUILLTAP_ALLOWED_HOSTS`; the same rule in `docs/DEPLOYMENT.md` (the variable's row, Host names) and `docs/developer/IMAGE_GENERATION.md` (Access). CHANGELOG says what the server now answers to and which setting adds an address.
- Size small, risk low.

### The foundation

**S5.P8. Domain errors and one mapping.** Flags: B. Closes L090.
- What: §5.3: `lib/domain-error.ts`, `map-error.ts`, the listed classes on the new base. `handleRouteError` calls `mapRouteError`. The 17 rethrow lines stay until their sweeps. S1 adds two arms to `handleRouteError` for its own errors; this phase folds them into the one mapping.
- Needs: S1.P9 (the error classes `InvalidRowError` and `RepositoryReadError`, and a stored row that no longer throws a `ZodError`), S1.P11 (the same for the read inside an update).
- Test first: `middleware/context.test.ts`: a handler that reaches a stored row which fails its schema answers 500 with `INVALID_ROW`, logs the table and id, and puts no value of the row in the answer (L090). The arms of S1.P9 already change this answer, so the test is shown to fail on the commit before S1.P9. L090 closes here and nowhere else, because only the one mapping covers it for every route. A table test holds every existing refusal to its recorded status, body and code.
- Gate: a class under `lib` whose constructor sets a numeric `status` must extend `DomainError`. Client code (`lib/query/fetcher.ts`, `lib/wardrobe/item-images-client.ts`, `lib/mount-index/item-request.ts`) is outside it.
- Docs: `api-and-security.md`, Responses; `architecture/layers.json`.
- Size medium, risk medium.

**S5.P9. The contract parses, on three small families.** Flags: B.
- What: §5.1, §5.2, §5.4: `body.ts`, the generic `read`/`write`/`destructive`, `serve.ts`, `serveFree`, the gate and its baseline. The pilots are `R/models`, `R/terminals` and `R/prompt-templates` (9 hand-read bodies). API.md's generator and `system/api-schema` read `body`.
- Needs: S5.P8.
- Tests: `body.test.ts` (strict, nested strict, `emptyOr`, form fields and files, `openValue`), `serve.test.ts` (order of steps, types with `@ts-expect-error` cases for an undeclared body), `thin-routes.test.ts` with a planted case for each count. The pilots' existing route tests pass. A misspelled key in a pilot's body is now a 400, which is why the phase is not neutral.
- Docs: `api-and-security.md` API architecture; `DEVELOPMENT.md` where it shows a route; API.md through its generator.
- Size large, risk medium.

### The sweeps

Each sweep does one group of files, and does the same six things. (1) Bodies move into the contract as `BodySpec`s, strict. (2) Handlers move to `serve`. (3) Catches that only answer a 500 go, and their sentence becomes the operation's `failure`. (4) Message tests become typed errors. (5) Every client that calls those operations is checked for keys the schema does not know: `web/src/app`, `lib/ui`, `packages/quilltap`, `lib/cli-core`. (6) The baseline falls to zero for the group on `handParsed`, `caught500` and `messageTests`. A sweep moves no operation. It is flagged B because a misspelled or retired key that was dropped is now a 400. Its test is the existing suite, plus one unknown key and one malformed body per operation, driven from the registry by a shared table test (`__tests__/unit/server/routes/v1/bodies-are-strict.test.ts`) that each sweep adds its routes to.

| Phase | Files | Also |
|---|---|---|
| **S5.P10** Settings and system | `R/settings`, `R/system`, `R/user`, `R/session`, `R/llm-logs`, `R/help-docs`, `lib/api/instance-setting-handlers.ts`, `lib/system-tools` | The factory's PUT takes `patchBody(schema)` and hands it to the setting's own `patch(body)`, which S2.P1 has made. |
| **S5.P11** Profiles, keys, plugins | `lib/profiles/routes`, the profile routes, `R/api-keys`, `R/plugins`, `R/providers`, `R/model-classes` | The four hand-read bodies in `descriptors.ts`. |
| **S5.P12** Memories | `R/memories` | `createMemorySchema` and `maintainSchema` move to the contract. `maintenanceConfigSchema` stops dropping retired keys. The three `?action=embeddings` operations go: nothing in the app or the CLI calls them. `memories?messageId=` has gone by then with S13.P11, which owns it and closes L262. `startRegenerateAll` clears and enqueues in one unit of work. |
| **S5.P13** Library | `R/mount-points`, `R/documents`, `R/files`, `R/images`, `R/photos`, `lib/api/mount-file-route.ts`, `lib/mount-index/owner-mount-links-routes.ts` | `formBody` for uploads. `images/[id]?action=add-tag` and `remove-tag`, and GET and POST of `mount-points/[id]/blobs`, go: no caller. |
| **S5.P14** Characters | `R/characters` outside the item families | W: the three switches take the wanted value (`{ isFavorite: true }`), and the character page and the character list send it. `defaultPartnerId` gets its action's checks. The five photo and avatar files lose their message tests. |
| **S5.P15** Projects, groups, tags, templates, scenarios | `R/projects`, `R/groups`, `R/tags`, `R/roleplay-templates`, `R/prompt-templates` leftovers, `R/scenarios`, `lib/mount-index/scenario-item-route-factory.ts`, `lib/history/routes` | A PUT of a row deleted meanwhile is a 404. |
| **S5.P16** Item families | `lib/{wardrobe,inventory,atlas,disguises}/routes`, `lib/wardrobe/wardrobe-instructions-handlers.ts`, `lib/mount-index/item-*-route*.ts` and their route files | The `.strip()` in `inventory.types.ts` and `atlas.types.ts` becomes strict for request bodies only, never for reading a stored file. |
| **S5.P17** Chat actions | `R/chats/[id]/actions`, `lib/scene-close/routes` | The avatar switch takes the wanted value (W). `updateToolSettingsSchema` loses its two `[]` defaults. A chat that is not there is a 404 everywhere. |
| **S5.P18** The rest of chats | `R/chats/route.ts`, `R/chats/[id]` handlers, `helpers.ts`, `files`, `custom-tools`, `autonomous-room`, `messages`; `R/messages`, `R/chat-files` | One send handler for the two Salon send routes. |
| **S5.P19** Themes and tools | `R/theme-drafts`, `R/themes`, `R/custom-tools`, `R/tools`, `R/search-replace`, `R/ui`, `R/scenario-builder`, `R/terminals` leftovers, `R/system/unlock` through `serveFree` | The theme list and unlock stay answerable before start-up. |

Needs, beside S5.P9 for all ten:

| Phase | Needs | Why |
|---|---|---|
| S5.P10 | S2.P1 | the settings patch door |
| S5.P11 | nothing more | |
| S5.P12 | S5.P2, S3.P21, S13.P11 | the function; job writes that can join a unit of work; the retired parameter |
| S5.P13 | S8.P31, S10.P19, S10.P25 | the store and document code under these routes has settled |
| S5.P14, S5.P15, S5.P16 | nothing more | |
| S5.P17 | S7.P14, S7.P18, S7.P20, S7.P26 | S7 has taken what it takes from these files, or merge conflicts cost more than the sweep |
| S5.P18 | S7.P14, S7.P18, S7.P20, S7.P27 | the same |
| S5.P19 | S15.P12 | the unlock contract gains a state |

A phase of another spec that adds an operation after S5.P9 (S16.P12 and S16.P16 do) writes it with `serve` and `defineBody`; the gate refuses anything else in a new file. Closes: none of the ledger. Docs: API.md through its generator; the help pages of any action that changed its body. Flags: B, with W for S5.P14 and S5.P17. Size medium (S5.P11, S5.P15, S5.P19) or large (the others). Risk low, except S5.P13, S5.P17 and S5.P18: medium.

**S5.P20. One conversation route family.** Flags: B W.
- What: §5.8. Help and Brahma titles are trimmed and capped as Calliope's are.
- Needs: S5.P7, S5.P9, S7.P27 (the delete that stops the run first), S13.P5 (the shared list).
- Tests: the existing three route suites pass, plus one shared suite run over the three kinds: a title of spaces is a 400; `runOpen` is read before the transcript; a chat of another type is a 404; a list makes one count query.
- Gate: §5.8's.
- Docs: `tools-and-consoles.md`; `help/help-chat.md`, `help/brahma-console.md` for the title rule.
- Size medium, risk medium.

### What a request must say

**S5.P21. A request over everything says so.** Flags: B C W.
- What: §5.7. The app's maintenance dialog and backfill card, the Built-in reindex button and the CLI's `memories maintain --character all` and `validate --repair` send `all: true` or `scope`. The two existing cases in `memories-consolidation-actions.test.ts` that pin `{}` as "everything" change to a 400, and the commit says so.
- Needs: S5.P11, S5.P12, S5.P16, S5.P17.
- Test first: `{}` to each scoped operation is a 400 that names `all`, and does nothing. The CLI's server-client tests.
- Gate: §5.7's.
- Docs: `packages/quilltap/README.md`, `CLI.md`, `help/cli-memories.md`, API.md through its generator. The CLI and the server are released together. An older CLI against a newer server gets the 400 and its sentence.
- Size medium, risk low.

**S5.P22. Expected values, on projects, groups and templates.** Flags: B W.
- What: §5.5's server half (`expect`, `ChangedElsewhereError`), the four pieces of the app, and their first users: project and group `description` and `instructions`, prompt templates, roleplay templates.
- Needs: S5.P8, S5.P9, S5.P15; S2.P5 (`updateIf` with a typed result), S2.P13 (the same for the fields a project or group keeps in its store).
- Tests first: for each entity, against a real in-memory database: a save whose `expected` is stale is a 409 with the current value and writes nothing; a missing `expected` is a 400; a repeat of a save that landed is a 200; a text the server trims can be saved twice in a row. In the app: the notice shows, "keep mine" saves, "take the newer" replaces, and the typed text survives both a refusal and a failure.
- Gate: `preconditions.test.ts`, with the operations of S5.P23 to S5.P25 and S5.P30 to S5.P34 on its allowlist, each with the phase as its reason.
- Others build on the answer made here: S10.P17 for a document, S16.P19 for the CLI.
- Docs: `api-and-security.md`, `frontend.md`; `help/project-settings.md`.
- Size large, risk medium.

**S5.P23. Expected values, on characters.** Flags: B W !.
- What: the character PUT's prose fields through `character-autosave.ts`, the depiction guidelines, system prompts, subprompts, character scenarios, and the store-tier scenarios. "Set as default" and "Archive" already send only the flag (S2.P3), so they carry nothing. `save-generated.ts`, `apply-field-updates.ts` and `optimizer-apply.ts` in `lib/ui/character/` send what they were made from.
- Needs: S5.P14, S5.P15, S5.P22; S2.P13 (conditional saves of store fields), S2.P17 (prompts, scenarios and subprompts written under a condition, keeping keys they do not own), S8.P22 (the precondition is required, and its answer is typed).
- Tests first: as S5.P22, for each kind of item; and for autosave: ten quick edits to one field make no refusal; an edit made in another window between two of them makes exactly one, and no text is lost; the unload save works with a body over the `keepalive` limit.
- Docs: `characters.md`, `frontend.md`; `help/character-editing.md`, `help/character-system-prompts.md`, `help/project-scenarios.md`, `help/general-scenarios.md`.
- Size large, risk high: a false refusal here interrupts writing on the most used editor.

**S5.P24. State, aesthetics, whole lists and option maps.** Flags: B W.
- What: `set-state` (chat, project, group) and `settings/general-state` take `{ set, unset }` or `{ replace, expected }`, over S2's `patchTier` and `replaceTier`. The State dialog sends the keys that changed and stops reading the state again before it saves. The two aesthetics and a character's plugin data carry `expected`. So do the taboo list and `bulk-replace`, and the maps that are saved whole: a profile's `parameters`, a plugin's `config` and the theme overrides.
- Needs: S5.P10, S5.P11, S5.P14, S5.P15, S5.P18, S5.P22; S2.P1 (the settings patch door), S2.P8 (the keyed state tiers), S2.P19 (the aesthetic file written under a condition).
- Tests first: two saves that change different keys both land; a changed key inside the wait is kept; an unreadable state file is replaced only against the raw text that was shown; a profile's `parameters` changed by Auto-Configure while its form was open is a 409.
- Docs: `help/chat-state.md`, `help/image-aesthetics.md`, `help/connection-profiles.md`.
- Size medium, risk medium.

**S5.P25. Message edits and memories.** Flags: B W.
- What: `PUT /messages/[id]` takes `expected.content`. The Salon's editor shows the newer text and the server's own sentence (`saveMessageEdit` throws a fixed one today). The memory edit answers `CHANGED_ELSEWHERE` with the current values, and its editor uses the shared notice.
- Needs: S5.P12, S5.P18, S5.P22; S7.P14 (the one door for an edited line, which takes the expected text).
- Tests first: an edit of a line that a regenerate or another window changed is a 409, and the line and its memories are untouched.
- Gate: the two operations leave the allowlist of `preconditions.test.ts`.
- Docs: `salon-turn.md`, `memory.md`.
- Size medium, risk medium.

**S5.P26. A create can be repeated.** Flags: B W.
- What: §5.6. The app's create dialogs, the wizard's saves, the imports and the picture dialog use `createActionKey`.
- Needs: S5.P9, and the sweeps of the routes that create: S5.P10, S5.P11, S5.P12, S5.P13, S5.P14, S5.P15, S5.P16, S5.P17, S5.P18, S5.P19, S5.P20.
- Tests first: two requests with one key make one row and give one answer, together and one after the other; a second key makes a second row; a key with another body is a 400; a 500 is not kept; a lock empties the cache. In the app: after a lost answer the same form sends the same key, and an edited form a new one.
- Gate: §5.6's rule in `metadata.test.ts`.
- Docs: `api-and-security.md`, `frontend.md`; API.md's hand-written part on headers.
- Size medium, risk medium.

### Below the route, and the end

**S5.P27. Operations: settings, profiles, plugins, memory, the lock.** Flags: n.
- What: the S5.P27 rows of §5.10. The unlock route's sequences move whole, with their keyed lock and their order unchanged.
- Needs: S5.P10, S5.P11, S5.P12, S5.P19; S3.P21 (one unit of work for a profile and its default flag), S6.P2 (the one way to queue a full re-embed), S15.P12 (the unlock contract with its new state).
- Tests: the route tests stay. Each function gets direct tests, the failure cases among them.
- Gate: `manyWrites` and `repoWrites` fall for these files.
- Size large, risk medium.

**S5.P28. Operations: pictures, templates, rosters, imports, chat files.** Flags: B.
- What: the S5.P28 rows of §5.10. `generatePictures` replaces the route's and the tool's separate chains. A `.qtap` import of a group gets the archived rule that only the route applies today, and an import of a roleplay template gets the route's pattern derivation. Both are called from S14's arrival descriptors.
- Needs: S5.P5, S5.P13, S5.P14, S5.P15, S5.P18; S2.P13 (`addToRoster`), S14.P20 (the arrival of templates, groups and their links).
- Tests: the two picture suites run against one function. An import of a group with an archived member follows the rule of the route.
- Docs: `concierge-and-images.md`, `characters.md`.
- Size large, risk medium.
- Private findings: see .claude/plans/.

**S5.P29. The old way goes.** Flags: B.
- What: the six old wrappers and dispatchers, `input` on `OperationSpec`, `guardRequestBodyParsers`, `withErrorHandling` (no caller today), `file-op-failure.ts`, `store-admin-failure.ts` and `scenarioErrorResponse` are deleted. A bare `ZodError` becomes a logged 500. `handParsed`, `caught500`, `messageTests` and `manyWrites` leave the baseline, and the test then allows none.
- Needs: S5.P10, S5.P11, S5.P12, S5.P13, S5.P14, S5.P15, S5.P16, S5.P17, S5.P18, S5.P19, S5.P20, S5.P27, S5.P28; and, for the writes they take from the routes, S7.P14, S7.P18, S7.P20, S7.P27, S8.P28, S10.P18, S10.P19, S10.P25, S11.P20.
- Test first: a handler that throws a `ZodError` from its own code answers 500 and is logged.
- Docs: `api-and-security.md` read through once against the code.
- Size medium, risk medium.

### Expected values, the other editors

These follow S5.P22 and use its mechanism, its notice and its tests: a stale `expected` is a 409 with the current value and writes nothing, a missing one is a 400, a repeat of a save that landed is a 200, a trimmed text can be saved twice in a row, and the typed text survives a refusal and a failure. Each takes its operations off the allowlist of `preconditions.test.ts`.

**S5.P30. Expected values, on Wardrobe and Inventory items.** Flags: B W.
- What: the item routes and their editors pass `expected` to the item kernel. S2.P15 adds the field to `ItemPatch` and compares it with the scanned record inside the chain; where `updateManyInMount` (`lib/wardrobe/vault-writes.ts`) does not take it yet, this phase adds it. A mismatch answers with the live record and writes no file of that call. Covered: a garment's description, image prompt and appropriateness; an object's description, image description and metadata, compared with the resolved object that the GET answers, so that a value inherited from an archetype compares as shown. The dressing instructions of the four tiers (`POST ?action=instructions`) carry `expected.instructions`, over `editDatabaseDocument`. `apply-image-prompts` carries the prompt each proposal was made from; an item that changed is left alone and named in the answer, and the rest are written.
- Needs: S5.P16, S5.P22; S2.P2 (`editDatabaseDocument`), S2.P15 (`expected` on an item patch), S2.P16 (item files keep what Quilltap does not own).
- Runs after: S5.P22.
- Tests first: §5.5's cases for both families and for the instructions, on a real store. Two windows edit one garment: a change of folder or picture in the other window makes no refusal, a change of the same text makes one. A character's tool that edits the item while the editor is open makes one. Instructions cleared twice succeed. One changed item of three in `apply-image-prompts` leaves the other two written.
- Docs: `item-families.md`; `help/wardrobe.md`, `help/inventory.md`; API.md through its generator.
- Size medium, risk medium.

**S5.P31. Expected values, on Atlas entries and disguises.** Flags: B W.
- What: the same `expected` for an entry's description, graphic prompt, knowledge and metadata, and for a disguise's identity, description, physical description, wearer's notes, picture prompts and metadata. The answers that a wizard or a copy fills into an open editor are part of the draft, so they need nothing of their own. A title already taken is the refusal of S2.P23 and is only shown here.
- Needs: S5.P16, S5.P30.
- Runs after: S5.P30.
- Tests first: §5.5's cases for both families, and for all four scopes through the shared factories.
- Docs: `item-families.md`; `help/atlas.md`, `help/disguises.md`; API.md through its generator.
- Size medium, risk low.

**S5.P32. Accepting standing facts over a changed file.** Flags: B W.
- What: `acceptStandingProposal` (`lib/history/standing.ts`), the two `history-filing` routes through `lib/history/routes/owner-history-actions.ts`, and the scene close.
  - `op: 'accept'` carries `expected.proposedText`, the proposal the card showed. If a sweep has changed the proposal since, the answer is a 409 with the live proposal, and nothing is written.
  - If `standing.md` changed since the proposal was made, the proposal is made again, as now. Without edited text the answer stays `reproposed`, because nothing typed is lost. With edited text it is a 409 `CHANGED_ELSEWHERE` whose `current` holds the file's text and the new proposal. The History card keeps what the person typed, shows the newer text beside it, and "keep mine" accepts again against what was just shown. When no model can make the new proposal, S2.P6's plain form is used, so the person is never left with a proposal that cannot be accepted.
  - A scene close checks the file of every standing text **before** it files anything. A changed one is a 409 that names the history and carries its current text, and the dialog stays open with everything in it. A file that changes in the moment between the check and the write leaves the person's text as a pending proposal on that history, through S2.P6's repository methods. It is not dropped.
- Needs: S5.P15, S5.P17, S5.P22; S2.P6 (`settle` and `updateProposal`, and the proposal made without a model).
- Runs after: S5.P22.
- Tests first: `__tests__/unit/lib/history/accept-standing-expected.test.ts`: an edited text over a changed file is a 409 with the file's text, and the row is still pending; a proposal that a sweep changed is not written unseen; a redraft that fails still leaves a proposal that can be accepted. `__tests__/unit/lib/scene-close/scene-close-standing-conflict.test.ts`: a changed file refuses the close before any entry, filing or memory job exists; a change after the check leaves a pending proposal. A Vitest spec for the card and one for the dialog: the typed text is still there.
- Docs: `help/histories.md`; API.md through its generator.
- Size medium, risk medium.

**S5.P33. Expected values, on a chat's scene.** Flags: B W.
- What: `POST /chats/[id]?action=scenario` carries `expected.scenarioText` with every form of the body, "Reload from source" included, because each replaces the whole scene. This phase adds the argument to S7's `changeScenario`, which writes through `updateIf` on `scenarioText`. The Scene section of the Salon's sidebar uses the shared notice.
- Needs: S5.P17, S5.P22; S2.P5 (`updateIf`), S7.P26 (`changeScenario` and its policy).
- Runs after: S5.P22.
- Tests first: §5.5's cases; a refused change posts no Host note and rebuilds no identity stack; a scene that is already the wanted one is the same quiet success as today.
- Docs: `salon-turn.md`; `help/chats.md`; API.md through its generator.
- Size small, risk low.

**S5.P34. Captions, and the end of the allowlist.** Flags: B W.
- What: the PATCH of `mount-points/[id]/files/[...path]` and of `mount-points/[id]/blobs/[...path]` carries `expected.description`. An automatic description that lands while the caption is being written is the usual conflict. The check comes before the rename of the same request, so that a refused caption renames nothing.
- Needs: S5.P13, S5.P22, S5.P23, S5.P24, S5.P25, S5.P30, S5.P31, S5.P32, S5.P33; S9.P16 (a caption has one home).
- Runs after: S5.P33.
- Tests first: §5.5's cases for a picture in a database store and in a folder store; a refused caption with a rename changes no name.
- Gate: the allowlist of `preconditions.test.ts` holds only standing reasons, and the test refuses a reason that names a phase.
- Docs: `document-stores.md`; `api-and-security.md`; API.md through its generator.
- Size small, risk low.

## 7. Tests and gates

| Gate | Phase | Fails on |
|---|---|---|
| `malformed-body.test.ts` | P1 | a swallowed parse failure in the route layer |
| `serve-stored-bytes.test.ts` (tree search) | P6 | a hand-written cache rule in the route layer |
| `request-origin.test.ts` (extended) | P35 | under a loopback bind, an IP address that is neither loopback nor listed is answered |
| `domain-error.test.ts` | P8 | an error class with a `status` that is not a `DomainError`; a refusal whose answer changed |
| `architecture/thin-routes.test.ts` | P9, tightened by each sweep | a rise in any of §5.4's counts, or a baseline that is out of date |
| `contract/metadata.test.ts` | P9, P21, P26 | a body that is not a `BodySpec`; an optional target without `all`; a collection create that does not say how it repeats |
| `bodies-are-strict.test.ts` | P10 to P20 | an operation that accepts an unknown key |
| `conversation-routes-chokepoint.test.ts` | P20 | a hand-written conversation route |
| `contract/preconditions.test.ts` | P22, tightened to P34 | a long text or open value saved without `expected` |

The rules of `api-and-security.md` that these gates now hold are marked there with the gate's name. Rules that stay sentences are marked as guidance: which status a new refusal takes, what a `failure` sentence says, and when to declare a `response`.

The tests above follow the five questions. What changes meanwhile: the expected values and the repeat checks. What if a step fails: refuse before acting, partial batches, 5xx answers not kept. Who else: each operation has one function, and every client of a changed body is searched. Where else: `serveFree` before start-up, a lock during a request, an older CLI. How many: an empty body, a list of none, a body over the `keepalive` limit.

A failure in a mocked repository must fail the way the real one does after S1: it throws. S17's typed fakes are used where they exist.

By hand on the scratch instance: S5.P6 (replace a picture in the Library and look at the tile, the viewer and the download), S5.P19 (lock, unlock, first-run set-up), S5.P23 (two windows on one character), S5.P26 (a create with the connection cut after sending), S5.P30 (two windows on one garment), S5.P32 (accept standing facts after editing `standing.md` in the Library). None is a hard gate: when the scratch instance cannot start, the pass goes under "Waiting on the owner" in the runbook and the queue carries on.

## 8. Decisions

**The owner's, 2026-12-28:** D1 (commits; S5.P23 is high risk and stops for the owner), D2 (API behavior with its `web/` callers and the CLI are in scope), D3 (an issue for each bug, closed with `Fixes #N`; security stays private), D4 (change the defaults: strict bodies, no catch, no silent scope), D6 (a failed read throws and a damaged row is its own error; this spec maps both), D7 (expected values and changed keys, for every editor: §5.5 has the list), D12 (order and stops), D13 (which addresses a loopback-bound server answers to: S5.P35).

**Settled in this spec:**

1. **Unknown keys are refused at once, family by family, with no log-only period** (overrule before S5.P9). Every client is in this repository, and each sweep checks them. A period of logging would need a second mode in the parser.
2. **Nested objects are strict too; a value whose keys belong to the user is marked `openValue` with a reason** (before S5.P9). #176 was a strict outer object around a loose inner one.
3. **No declaration means no body, and the handler's request has no body methods** (before S5.P9). The alternative, writing "no body" on about 300 operations, adds nothing the type does not say.
4. **A body sent to an operation that takes none is ignored, with a debug line** (before S5.P9). Some clients send `{}`, and refusing it protects nothing.
5. **A new `serve` beside the old wrappers, deleted at the end; not a change in place** (before S5.P9). The old and new handlers have different arguments, and the sweeps take many phases.
6. **A damaged row is a 500 `INVALID_ROW`; a failed read is a 503 `READ_FAILED`; both codes are S1's** (before S5.P8). A 404 tells the person that their work is gone.
7. **A domain error carries an HTTP status number** (before S5.P8). `ItemRefusal` and `SceneCloseError` already do, and a second vocabulary would need its own table.
8. **An existing refusal keeps its present body, `details.code` for a glyph included** (before S5.P8). The app reads them.
9. **`expected` holds the value itself, not a hash or a revision** (before S5.P22). It is what the memory editor does, it needs no new column, and the browser has no hash function on a plain-HTTP address. The cost is a larger body.
10. **`expected` is required for free text and whole values, a 400 without it, and is not offered for short fields** (before S5.P22). This follows D7. An optional check would be forgotten by the next editor.
11. **A stored value equal to the new one is a success** (before S5.P22). It makes a repeated save harmless.
12. **State keeps a whole-value form only for mending an unreadable file** (before S5.P24). The dialog already merges by key; the server should do it in one step.
13. **Theme drafts, documents and store files keep their revision or mtime as the thing they send** (before S5.P22). They have a working version already. A document's refusal takes the code `CHANGED_ELSEWHERE` and the current text when S10.P17 supplies it.
14. **The idempotency key is made by the caller, kept in memory for ten minutes, and never derived from the body** (before S5.P26). Two equal creates can both be meant. A restart in those minutes loses the memory; that is accepted.
15. **A request over everything says `all: true`; an act that is always over everything does not** (before S5.P21). This changes what `{}` means for `maintain`, `repair` and `backfill-embeddings`.
16. **Deleting or closing a chat's document names the document** (before S5.P21). The app always does. "The earliest-opened" is a guess, and one of the two acts deletes a file.
17. **Operations nothing calls are retired: `memories?action=embeddings` (GET, POST, PUT), `images/[id]?action=add-tag` and `remove-tag`, and GET and POST of `mount-points/[id]/blobs`** (before S5.P12 and S5.P13). S13.P11 retires `memories?messageId=` on the same ground. Searched for in `web/src/app`, `lib/ui` and the CLI. Each still has to be checked against a script the owner may keep.
18. **Switches take the wanted value** (before S5.P14). A flip sent twice undoes itself.
19. **One write in a handler is allowed when it is the whole act** (before S5.P9). A function that only wraps `repos.promptTemplates.create` hides nothing. Two writes always go below the route.
20. **The three conversation surfaces keep their addresses and action names** (before S5.P20). The gain is one implementation, not one address.
21. **Titles in help and the Console are trimmed and at most 200 characters** (before S5.P20). Calliope's rule, applied to all.
22. **The Brahma messages fix lands before the family** (before S5.P7). It is small and should not wait for S7.
23. **The collage revalidates too** (before S5.P6). One rule with no exceptions is easier to hold than an hour saved.
24. **Of the other rulings the audit asked for, those that belong elsewhere are not settled here:** a setting that cannot be read (S1) or is invalid (S2); `removeParticipantId` on the chat PUT and room changes during a reply (S7); a character edit and the chats under way (S6); replacing an upload under its id (S8.P28); writes to an archived vault (S10); what a character's delete leaves (S11); an API key that is switched off (S12.P12); the CLI's theme files (S15, S16).
25. **423 is a store that is shut, 409 an archived vault, 503 a read that failed** (before S5.P8). S10 uses the same three.
26. **A text in an item file is compared field by field, not by the file's date** (before S5.P30). A picture or folder changed elsewhere must not refuse a description.
27. **A scene close is refused whole when the standing facts it would write have changed** (before S5.P32). The person is still in the dialog and can answer. Filing the rest and naming the lost part afterwards leaves nothing to correct.

## 9. Outcome

### S5.P1 — 2026-12-28

L083, L087 and L088 were reproduced and are fixed, and so are the two unverified candidates of §4 (an embedding profile's `reindex`, `POST /brahma-console`). Nothing was struck.

Landed as planned: every site that swallowed a failed read of its body reads it with `readJsonBody` where an empty body has a meaning, or with plain `req.json()` / `req.formData()`. `maintainSchema`, `repairSchema` and `closeDocumentSchema` are strict. The four routes of L087 read the body outside their `try`, and `scenarioErrorResponse` throws a `RequestBodyParseError` on.

Departures:

- `maintainSchema` is strict in `settings` and `settings.consolidation` too, since a misspelled setting ran live with the default.
- The same rule at the siblings: `backfillStartSchema` and `renameDocumentSchema` are strict, and `reindex` parses with a new strict `reindexBodySchema`, declared as its `input`. A bad `scope` now answers the shared validation error.
- About 40 more reads sit in a `try` whose catch answers a 500 (seen in an export, delete all data, `equip`, a profile reorder). The middleware covers them: `guardRequestBodyParsers` and `readJsonBody` remember a failed read (`unreadableBodyOf`), and `handleRouteError` answers the 400 in place of a 5xx. Such a route still logs an error of its own until its sweep takes the catch away. S5.P9's `serve` parses before the handler and needs none of this.
- `fileOpFailure` answers a `RequestBodyParseError` with the 400 itself, for the store file routes.
- The character import and the chat import answer 400 for JSON `null`, and the character import for a `file` that is text; each was a 500.

Gate: `malformed-body.test.ts` searches the syntax tree of `server/` and `lib/` (client code in `lib/ui` left out) for a `.catch(…)` or two-handed `.then(…)` on a read of `req` or `request`, and for a `try` round one whose catch neither returns nor throws. It does not follow a request handed on under another name.

Left: an empty body still means "everything" for `maintain`, `repair`, `backfill-embeddings` and `reindex`, and the earliest-opened document for the three document actions (S5.P21). Unknown keys elsewhere are still dropped (S5.P10 to S5.P20).

### S5.P2 — 2026-12-28

L085, L089 and L095 were reproduced and are fixed. Nothing was struck.

Landed as planned: `startRegenerateAll` (`lib/background-jobs/regenerate-all-sweep.ts`) chooses its profiles with strict reads before it deletes a job; `handleUpdateCharacter` asks `characters.hasSystemPrompt` before it writes; `processChatUpdates` makes every check in `refuseChatUpdate` and then one `chats.update`; `previewImport` and `executeImport` call `assertExportManifest`.

Departures:

- `DomainError` does not exist until S5.P8. The two refusals are plain classes, `NoProfileToRegenerateWithError` and `ExportManifestError`, with no `status` field, and their routes answer the 400. S5.P8 or the sweeps put them under `DomainError` and remove those two catches.
- `startRegenerateAll` reads the settings strictly as well as the profiles. A failed read of the settings chose a profile the person had not picked. Until S5.P8 a failed read here is the general 500. The choice of profile itself is unchanged (S7.P10).

Beyond the plan, in the same class:

- `chat.imageProfileId` was the one reference on the chat PUT that nothing checked. It is checked as its shortcut is.
- The removal of a participant is checked with the rest. The rule is `seatRemovalRefusal` (`lib/schemas/participant-seats.ts`), which `removeParticipant` now uses too.
- A default prompt deleted between the check and the write is a 409 that says the other fields were saved. The recompile and the realtime hint still run; before, the refusal skipped both.
- A chat PUT that sends no field of the row no longer writes the row.

Left: the removal on the chat PUT is still a second write after the fields, so a seat that leaves in between can refuse it after they are saved. The repository checks again. S7 moves the removal to its own operation.

### S5.P3 — 2026-12-28

L091 and L092 were reproduced and are fixed. Nothing was struck.

Landed as planned: `generateEmbedding` awaits both calls inside its `try`, so whatever a provider's plugin throws is an `EmbeddingError`. `favorite`, `toggle-controlled-by` and `toggle-carina` have no catch, and the middleware answers the 409.

Departures:

- `generateEmbedding` lets a failed read of the database through as it is. With the `await` alone, a key or a vocabulary that could not be read would have become a 400 `EMBEDDING_FAILED` in place of the 503 `READ_FAILED`. S5.P8 must keep the two apart.
- A failure of one of the three switches that nobody maps is now the middleware's general 500, not "Failed to toggle favorite". S5.P14 gives each operation its `failure` sentence.

The same rules at the siblings:

- `GET /photos?q=` hid the embedding failure behind its own catch ("Failed to list gallery"). It and the store search answer through `embeddingFailureResponse` (`lib/api/embedding-failure.ts`), which S5.P8's mapping replaces.
- `rename`, and `set-avatar` on an avatar roll, hid the refusal of an archived character. Both let it through.

Left:

- A failed read of the default profile or of its key still answers null outside a strict scope, so the search says that no profile or no key is set up. It becomes a 503 when S1 turns those repositories to throwing.
- `set-avatar` copies the roll into the album before the refusal, so an archived character's album keeps the copy (S10.P8).
- The My Photos page never draws the error of its list, so a failed search looks like an empty album.

### S5.P4 — 2026-12-28

L086 was reproduced, in the import and in the preview, and is fixed, and so is the candidate of §4 (two imported keys that both become "(imported)"). Nothing was struck.

Landed as planned: `planKeyImport` and `importApiKeys` (`lib/api-keys/import-keys.ts`), with the lock taken round the read and every write (`withKeyStoreLock`) and the write that `storeApiKey` makes itself (`writeNewKey`). The preview asks the same plan. The route opens the file, and links the keys and releases the held jobs afterwards.

Departures:

- "Each stored key joins the list the next one is compared with", taken literally, would have dropped a key: with "skip" the second of two different keys that share a provider and a label would be left out, and with "replace" it would overwrite the first, as it did before. So a key that this import has just written counts as a duplicate only of the same value. A different one takes another stored key of that name, or a label of its own. With "skip", both are still skipped when a key of that name was stored before the import.
- "Replace" can now meet several stored keys that count as one name, so the plan gives them out by fit over the whole file: the provider name as it is written with the same value, that name with another value, another name of the provider with the same value, then any. The written name comes before the value because profiles point at a key by id: a value found under `GOOGLE_IMAGEN` must not leave the `GOOGLE` key on its old one, nor send the file's `GOOGLE_IMAGEN` key to the `GOOGLE` row.
- A key that the file repeats is skipped only once the key it repeats is written. If that write failed, the repeat is tried in its place, and the failure stays in `errors`.
- The preview plans with "skip", the policy the dialog sends when it asks no question. A key that the file holds twice is shown as a duplicate the second time, without an `existingId`.
- Both routes lost the catch round their work, so a failed read is the middleware's 503 `READ_FAILED` and any other failure its general 500. The preview's own 500 body, `{ valid: false, error }`, is gone; its 400 for a file that will not open stays.
- The gate has no exception for the restore or the `.qtap` import: neither creates a key.

The same rules at the siblings: an export whose read fails answers a 500, not "No API keys to export", and a stored key that is gone when the import comes to replace it is an error and not a "replaced".

Gate: `store-key-chokepoint.test.ts` fails on `createApiKey` or `writeNewKey` in `lib/`, `server/` or `migrations/` outside the two files of the key store.

Left:

- A stored key whose row does not validate is left out by the strict reader too, with a warning in the log, so an import can still store a second copy of it, and an export leaves it out (S1, damaged rows).
- Linking keys to profiles after an import reads leniently: when that read fails, nothing is linked and nothing says so. The sweep on the Settings page links them later (S1.P24 to S1.P28 make the read throw, and `noteRunFailure` then reports it).

### S5.P5 — 2026-12-28

L094 was reproduced, in the route and in the tool, and is fixed. Nothing was struck.

Landed as planned: `storeEachPicture` (`lib/image-gen/store-each.ts`) answers `stored` and `failed`; the images route answers a 201 with `failed`, or a 502 when nothing could be stored; the `generate_image` tool tells the character how many were lost; the dialog shows it.

Departures:

- `storeEachPicture` also answers `reason`, what to say when nothing was stored.
- When nothing was stored because the store refuses (Lantern Backgrounds is in a folder), the route keeps its 409 with the store's reason. Every other failure to store is the 502; it was a plain 500.
- An answer with no pictures at all is a failure too (`NoPicturesError`; code `NO_PICTURES` from the tool). It was a 201 with an empty list, and a character was told "Generated 1 image(s)".

The same rule at the other ways in: `POST /api/v1/image-profiles/[id]?action=generate` answers `failed` and the **Attempts** list shows it; `retry-image-uncensored` answers it and says it on the new row; Run Tool saves `{ images, note }` for a batch that was stored in part. The count travels as `ToolResult.metadata.failedPictures`, which S12.P34 replaces with `done-but`.

Gate: `store-each.test.ts` fails on a `Promise.all` over an answer's pictures under `lib/` or `server/`, and on a file that writes to the Lantern's `tool` folder without the door.

Left: the provider plugins, whose answer reaches `storeEachPicture` only after they have read it. This row carries no plugin change.

- An empty entry fails the whole answer: NanoGPT and Z.AI throw when an entry has neither data nor a link; OpenRouter (`extractImageFromUrl`) takes an empty data URI for a link, and `downloadImage` refuses it.
- One failed download fails the whole answer: Grok, NanoGPT, OpenAI, OpenRouter and Z.AI.
- An entry is dropped without a count, so `failed` is too low: OpenRouter (`parseImageResponse`) skips an entry with no URL or with empty inline data, and Google's Imagen path filters out predictions with no bytes (Google has shut those models down).

The follow-up: a plugin that drops an entry, or throws for one, hands over an entry with empty data instead, so that `storeEachPicture` counts it. When every entry is empty, a plugin that reads that as a refusal (OpenRouter, Imagen) must still throw it.

### S5.P6 — 2026-12-28

L084 was reproduced and is fixed, and so is the theme-file candidate of §4. Nothing was struck.

Landed as planned: `serveStoredBytes(request, body, options)` owns `Cache-Control`, `ETag` and the 304, and no caller passes a cache rule. The files, blobs and `qtap-target` routes, the collage, the theme routes, theme drafts, `R/files/[id]` and its thumbnail all go through it. The gate is in `serve-stored-bytes.test.ts`.

Departures:

- `forever` also takes the version the bytes belong to, and the answer is `immutable` only when the request names that version. "The parameter is there" was not enough: the theme routes answer a request for another version with the installed files when no draft has it, and those would have been kept for good under the wrong version.
- `size`, `status` and `cacheControl` are gone from the options, and `storedBytesHeaders` is private. The files route sent the size in the blob's row; `Content-Length` now always counts the bytes sent.
- A 304 repeats the page rules (`nosniff`, framing, content policy) of the answer it stands for, so `notModifiedResponse` takes the type and the disposition. A browser lays a 304's headers over the copy it kept, and the server's page defaults would otherwise have gone onto it.
- The gate searches `lib/` as well as `server/routes/`, because some answers are built there. It lists the 15 answers that may write the header (event streams, exports, JSON of the moment), each with its reason. A `max-age` is never allowed.

Limits:

- An `<img>` that is already on the page does not load again while its address stays the same. The Library's tile, row and viewer use the file's bare address, so a page that shows the old picture may keep it until it is reloaded. The server cannot change that; the client would have to put the file's version in the address.
- A theme installed again under the same version number keeps its addresses, so the browser keeps its old files. A draft's install raises the version; a bundle file does not have to.

### S5.P7 — 2026-12-28

L093 was reproduced and is fixed. Nothing was struck.

Landed as planned: `handleGetMessages` of the Brahma messages route answers `runOpen`, asked before the transcript is read. `injectConsoleMessages` keeps the messages and `runOpen` of one reading together, and polls while a run is open and the socket is down. `ConsoleSeat.found` reads that value. When it goes from true to false, the messages are read again.

Departures:

- The item route (`handleGet`) still answers `chat.runOpen`, as API behavior, but asks it before its own read of the transcript, by the same rule. The app no longer reads it, and `injectConsoleChat` no longer polls.
- Because of that, the end of a found run also reads the conversation again, so that its title is current without a socket.
- Two cases in `console.spec.ts` gave `runOpen` on the conversation. They now give it on the messages.

The other readers of `isRunOpen` (the chat GET, the transcript read, Calliope, Help) already ask first and take the value from the answer that holds the messages.

### S5.P8 — 2026-12-29

L090 is closed. Its test fails on `lib/` as it was before S1.P9 (a 400 "Validation error" that names the row's field) and passes since: S1.P9's arms had already changed the answer. This phase moves them into the one mapping. Nothing was struck.

Landed as planned: `lib/domain-error.ts` (`DomainError`, `NotFoundError`, `missing`), `lib/api/middleware/map-error.ts` (`mapRouteError`), which `handleRouteError` calls, and the listed classes on the new base. The code-to-status tables stand beside `FileOpError`, `DatabaseStoreError` and `StoreAdminError`. `lib/mount-index/file-op-status.ts` and `lib/api/embedding-failure.ts` are gone. `domain-error.test.ts` holds each refusal to its recorded status and body.

Departures:

- `refusal.code` may be `null`. Thirteen of the classes answer without a top-level code today, and their bodies stay as they are (decision 8). It must be written, so a new refusal has to decide.
- `DomainError` keeps the `sentence` apart from the message. `CharacterArchivedError` and `ScenarioNotFoundError` put an id or a path in the message, for the log, and answer another sentence.
- `isDomainError` looks at the shape and not at the class, as `isUnreadableError` does.
- `mapRouteError` takes the error and the request. The operation, for its `failure` sentence, and `RequestValidationError` come with `serve` in S5.P9: `OperationSpec` has no `failure` yet. An unexpected error is still "Internal server error".
- `ChangedElsewhereError` is left to S5.P22, whose entry builds it with its body.
- `FrontmatterUnreadableError` is one of the scenario errors, since `scenarioErrorResponse` answers it (409).
- `NoProfileToRegenerateWithError` and `ExportManifestError` (S5.P2) are on the base. The regenerate route catches only a damaged memory setting, for the 409 of S1.P14. The two import handlers let a `DomainError` through and keep their general 500 until S5.P10.
- `lib/wardrobe/routes/transfer.ts` lets a `DomainError` through its catch now, and does not wait for S5.P16.
- The CLI's core bundle takes in `lib/domain-error.ts`, because `FileOpError` extends it. It is listed in `lib/cli-core/inputs.json`, and `packages/quilltap/lib/cli-core.generated.js` is rebuilt. The file stays without imports for that reason too.

The fence asks that a class which keeps a numeric status of its own extends `DomainError` itself. It does not follow a chain of classes: a class further down hands its status up and keeps none.

Left: a refusal inside a route whose own catch answers a 500 is still hidden, which the sweeps end (S5.P10 to S5.P19). `createContextFreeHandler` maps nothing until `serveFree` (S5.P9). A refused delete of the last item of a shelf never reaches the mapping: with no item left to write, `projectArrayIntoVaultFolder` only logs the refusal, and the four families' deletes, and a move's delete at the source, answer success while the file stays. `refactor-5-1-ownership-and-deletes.md` has the change that makes them throw.

The window for saving a picture (`save-image-dialog.ts`) read every 409 as "already in this album". A store whose folder is away now answers 409 `CONFLICT` through the mapping, so the window goes by the code `ALREADY_SAVED` and shows the sentence of any other refusal. Its test in `own-dialogs.spec.ts` failed before.

### S5.P35 — 2027-01-01

D13 is built. The case "answers to loopback names and IP literals" held the old rule for `10.0.0.7`; it is split by bind. Nothing was struck.

Landed as planned: with a loopback bind, `isAllowedHost` accepts an IP address in `Host` only when it is loopback or listed. `checkRequestOrigin` reads the bind with `resolveBindAddress` when the caller gives no `loopbackBind`, and no caller changed. A refused `Host` also writes a debug line with the setting that decided the bind.

Departures:

- `isAllowedHost` takes `loopbackBind` as a required argument, so no caller can forget it.
- `0.0.0.0` and `[::]` are IP addresses that are not loopback, and are refused under a loopback bind too. Some systems let a browser open `http://0.0.0.0:3000` on a loopback listener; that now gets the 403.
- Cases were added to `app.test.ts` (a page and an API call) and `dev-proxy.test.ts` (the reload socket), besides `upgrade-auth.test.ts`.
- `API.md` and the checklist of `DEPLOYMENT.md` say the rule too. `api-and-security.md` said that only `server/main.ts` calls `resolveBindAddress`; the instance lock and the Almanack already did.

Limits: `QUILLTAP_HOST` set to a name other than `localhost` counts as not loopback, as `resolveBindAddress` has it, even if the name resolves to loopback, so such a server goes on answering to any IP address. An IPv6 address must be listed as a browser writes it (shortened, in brackets); the 403 names it in that form.
- Left: #1678.
