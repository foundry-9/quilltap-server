# Refactor 4.17 — Shared utilities

**Status:** Complete (Phases 1–11 landed 2026-12-07, Phase 12 in five parts on 2026-12-11). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). Gives each helper the tree keeps re-writing (title sort, keyed lock, single-flight, small cache, error to message, truncation, atomic file write, JSON parsing, slugs and name folds) one home and one signature, moves the copies in bounded batches, and puts a gate behind each so no new copy appears. Fixes #515.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

A helper that exists is often bypassed, and a helper that should exist is written inline again in every file. Each copy is small and works; the copies disagree, and the disagreement is what users and developers meet:

- **Title order.** `compareTitles` (`lib/utils/title-sort.ts`) is "the one rule for alphabetising display titles": case-insensitive, a leading "The" ignored. Five files use it. The outfit pull-down, the garment groups of the wardrobe reference picker, the subprompt list and the custom-tools roster still use plain `localeCompare`, so "The Gala Gown" files under T there and under G in the Wardrobe browser (#515). The subprompt sort also sets the order of the **Additional Instructions** section of the prompt (`resolveSelectedSubprompts` keeps the listing order).
- **Locks.** Nine private "chain on the previous promise" locks sit beside the shared `createKeyedWriteChain`, which is filed under `lib/database/repositories/` although mount-index and doc-edit use it. Four of the nine keep their map in a plain module-level `Map`, not a `processSingleton`, so a module evaluated once per server bundle has one lock per copy.
- **Model output.** Nine sites strip code fences and call `JSON.parse` themselves, skipping the control-character and truncation repairs of `parseLLMJson`; a reply that `parseLLMJson` would have read is dropped. Tool-call JSON uses a second repair library (`jsonrepair`) that nothing else uses.
- **Truncation.** 65 one-line `slice(0, n)` + ellipsis sites and about fifteen named private `clip` / `truncate` helpers. None checks whether the cut lands inside a surrogate pair, so an emoji at the boundary becomes a lone surrogate, which `JSON.stringify` sends to a provider as `\ud83d` (reproduced with `node -e`). They also disagree on whether the ellipsis counts against the cap, and on `…` versus `...`.
- **File writes.** The plugin registry (`lib/plugins/installer.ts`), the installed-theme index (`lib/themes/bundle-loader.ts`), the theme sources and registry cache (`lib/themes/registry-client.ts`) and the optimize state (`lib/startup/daily-db-optimize.ts`) are written in place. The installer reads an unparseable registry as empty, so a write cut short by a crash loses every registered plugin at the next install. Three mount-index modules each hand-roll write-to-temporary-then-rename, with different temporary names and fsync rules.
- **Error text.** 1,120 inline `e instanceof Error ? e.message : String(e)` and 238 more with a literal fallback, beside `getErrorMessage` (153 importers) and seven private re-definitions, one of them also named `getErrorMessage`. A thrown plain object prints `[object Object]`.

Measured on 2026-12-07 over `lib app components hooks instrumentation.ts first-startup`, tests excluded, with:

```bash
q() { ggrep -rnP --include='*.ts' --include='*.tsx' --exclude-dir=__tests__ --exclude-dir=__mocks__ \
  --exclude='*.test.ts' --exclude='*.test.tsx' "$1" lib app components hooks instrumentation.ts first-startup; }
```

| # | Family | Pattern given to `q` | Today | Home today |
|---|---|---|---|---|
| 1 | Name or title sort | `\.(name\|title\|label\|displayName)\??\.localeCompare\(` | 77 lines, 54 files | `compareTitles`, 5 users |
| 2a | Keyed lock | `\.get\([^)]*\)\s*\?\?\s*Promise\.resolve\(\)` and `(\w+) = \w+\.catch\(\(\) => (undefined\|\{\})\)` | 9 copies (7 + 9 lines, home included) | `createKeyedWriteChain`, 8 importers |
| 2b | Keyed single-flight | read by hand: a module-level `Map<…, Promise<…>>` of calls in flight | 6 copies | none (`lazyAsync` is unkeyed) |
| 2c | Bounded or timed cache | `\.keys\(\)\.next\(\)\.value`; files with a `*TTL*` constant and their own expiry check | 5 bounded + 1 clear-when-full; 13 files | none |
| 3 | Error to message | `(\w+) instanceof Error \? \1\.message : String\(\1\)` / `… \1\.message\s*:` | 1,120 in 479 files / 1,358 in 596 | `getErrorMessage`, 153 importers |
| 3b | Error to logger | `(\w+) instanceof Error \? \1 : undefined` | 300 | none |
| 4 | Truncation | ``\.(slice\|substring)\(0,[^)]*\).*(…\|\.\.\.['"`])`` | 65 lines + ~15 named helpers | none |
| 5 | Atomic write | hand-rolled temp + rename; ``writeFile(Sync)?\([^,]+,\s*(`\$\{)?JSON\.stringify`` | 3 variants; 12 direct JSON writes | none |
| 6a | Safe JSON parse | `try { … JSON.parse … } catch { return null\|undefined\|[]\|{}\|<name> }` (multi-line; script below) | 30 in 27 files | `fromJsonSafe`, 6 references |
| 6b | Model JSON | `stripCodeFences\(` outside `lib/llm/llm-json.ts` | 9 + 2 hand-written strippers + `jsonrepair` | `parseLLMJson`, 10 files |
| 7a | Slug | `\.replace\(/\[\^a-z0-9\]\+/g` | 9 | none |
| 7b | Locale-dependent fold | `\.toLocaleLowerCase\(\)` | 20 | `foldItemName` (4.13) |
| 8 | Busy-wait sleep | `while \(Date\.now\(\) <` | 1 | `lib/utils/sleep.ts` |

The multi-line count for 6a is a 12-line Node script over the same file list with the regex `try\s*\{([^{}]{0,240}?)JSON\.parse\(([^{}]{0,240}?)\}\s*catch\s*(\([^)]*\))?\s*\{\s*(\/\/[^\n]*\n\s*)*return\s*(null|undefined|\[\]|\{\}|[A-Za-z_]\w*)?\s*;?\s*\}`; the gate in §7 runs that regex.

## 2. Goal

- One module per helper under `lib/utils/` (or `lib/files/` for disk), client-safe unless it touches the disk, each with a unit test.
- Every display list of things a person named sorts with `compareTitles`.
- Every "one at a time per key", "share the call in flight" and "remember for a while" goes through `createKeyedLock`, `createSingleFlight` and `createCache`, which keep their state in a `processSingleton` by name, so a caller never has to know whether its module is bundled twice.
- Model JSON is parsed only through `parseLLMJson` / `parseLLMJsonObject`; stored JSON with a fallback through `parseJsonOr`.
- Text sent to a model or shown in the UI is cut by `truncateText`, never mid-surrogate.
- Persistent state files are written by `writeFileAtomic`.
- One gate per family: a grep-test with a baseline that may only shrink, or an ESLint rule once a family reaches zero.

## 3. Non-goals

- The process-state rule and the inventory of module-level state: [the layering spec](refactor-4-17-layering.md) (spec 10). This spec supplies the helpers that spec migrates onto.
- API error body shapes, the client's response-to-message helper (`apiErrorMessage`, the `extractErrorMessage` wrappers in components) and renaming `safeJsonParse(Response)` in `lib/fetch-helpers.ts`: [the API contract spec](refactor-4-17-api-contract.md) (spec 9).
- Plugin code, including the three plugin copies of the network-address classifier and the plugin-side `host-rewrite`: [the first-party plugins spec](refactor-4-17-first-party-plugins.md) (spec 2).
- CLI code (`packages/quilltap/lib`), the instance lock (`instance-lock.ts`, its own `sleepSync` and temp-file write) and the key-file writers (`lib/startup/dbkey.ts`, `patchDbKeyFileVersion` in `version-guard.ts`): [the instance-core spec](refactor-4-17-instance-core.md) (spec 3) and [the CLI spec](refactor-4-17-cli-surface.md) (spec 4). They may call `writeFileAtomicSync` and `sleepSync` from here.
- The shared grep-test file walker: [the gates spec](refactor-4-17-gates-and-tooling.md) (spec 14).
- `migrations/scripts/` copies (frozen snapshots by design), and `lib/char-insert/`, `lib/slash-commands/`, `lib/smart-typography/`, `lib/punctuation-lint/`, which may not import `@/lib/*` (`eslint.config.mjs`).
- Examined and left alone: race-against-deadline (5 clones), `escapeRegex` (5 private copies), inline `sha256`, the nine extension-to-MIME tables, `plural`, retry and backoff, duration formatters, markdown strippers. None has a known bug; each is fixed when its file is touched, with no gate.

## 4. Known state

**Verified** (read in the code on 2026-12-07 unless marked "run"):

- #515: `selectComposedOutfits` (`lib/wardrobe/composed-outfits.ts:32`, doc comment "title-sorted for the pull-down"), `wardrobe-reference-picker.tsx:108`, `listSubpromptsInVault` (`lib/subprompts/subprompts.ts:247`) and the custom-tools roster (`app/api/v1/chats/[id]/custom-tools/route.ts:334`) sort with `localeCompare`. `resolveSelectedSubprompts` uses the listing order for the prompt; `help/character-subprompts.md:72` says "in alphabetical order by title".
- All nine lock copies let the next caller run after a failed predecessor (`.then(fn, fn)` and `.catch(() => {}).then(fn)` behave the same here); they differ only in whether the entry is cleared and in `processSingleton`. Plain module maps: `compression-cache.service.ts:81`, `refusal-ledger.ts:92`, `themes/drafts/operations.ts:133`; `document-store-overlay.ts:110` keeps one per factory call. Single-key tails: `themes/drafts/service.ts:634,717`, `embedding/builtin-refit-policy.ts:169`, `components/chat/diagrams/render-queue.ts:15`.
- Keyed single-flight copies: `lib/llm/output-ceiling.ts`, `cheap-model-resolver.ts`, `local-reachability.ts`, `model-catalog.ts`, `lib/chat/opening/run.ts` (also `waitForOpening` peeks), `lib/chat/context-summary.ts` (also `isContextSummaryFoldInFlight`). `VectorStoreManager.getStore` (`lib/embedding/vector-store.ts`) checks load identity against unloads and stays as it is. `ensureHelpDocsSynced` and the Graphviz and Mermaid loaders are the `lazyAsync` shape written by hand.
- Bounded caches: `memory/recall/archive.ts:170` (LRU), `memory/recall/replay.ts:61`, `dynamic-backgrounds/index.ts:89`, `dangerous-content/gatekeeper.service.ts:80` (FIFO with a 5-minute TTL), `components/chat/diagrams/DiagramBlock.tsx:76` (FIFO), `database/backends/sqlite/regexp-function.ts:61` (clear when full).
- `getErrorMessage` (`lib/error-utils.ts`) returns the fallback for `null`, `undefined` and objects that stringify to `[object Object]`. Private copies: `database-protection.ts:112`, `safe-query.ts:26` (`extractErrorMessage`, exported), `process-lifecycle.ts:103`, `tools/handlers/self-inventory/helpers.ts:27` (`getErrorMessage`, no fallback), `files/recursive-watcher.ts:95`, `provider-failover.service.ts:308`, `hooks/usePersistentState.ts:32`. `refusal.ts:128` (`messageOf`) also reads a plain object's `message` and returns `''`; `inventory-handler-shared.ts:155` treats a refusal class specially. The logger's `error(message, context?, error?: Error)` (`lib/logger.ts:92`) is why 300 sites write `e instanceof Error ? e : undefined`.
- `lib/llm/llm-json.ts` already has `parseLLMJsonObject` (a fence anywhere, then first `{` to last `}`); `lib/wardrobe/proposal/parse.ts` (`extractJson`) re-implements it and `components/characters/ai-wizard/types.ts:97` strips fences by hand. The fence strips at `image-scene-tasks.ts:736,965` are plain text, not JSON. `jsonrepair` is imported only by `lib/tools/simple-json-parser.ts`.
- `fromJsonSafe(value, default)` exists in `lib/database/backends/sqlite/json-columns.ts:37`.
- Hand-rolled atomic writes: `mount-index/file-ops.ts:797` (random `.qtwrite` name, `wx`, checksum re-read, no fsync), `sync/apply-disk.ts:77` (`DISK_TEMP_SUFFIX` = `.quilltap-tmp`, fsync; `walk-disk.ts:67` skips names ending in it), `sync/manifest.ts:103` (`.tmp`, fsync). `installer.ts` reads an unparseable registry as `{ plugins: [] }` and writes it back with the new plugin only.
- Slugs: nine sites. `subprompts.ts:110` and `themes/blank-bundle.ts:39` fold accents (NFKD); the rest turn "Éloïse" into `loise`. `slugifyWardrobeTitle` is re-derived from the title on every read (`lib/wardrobe/vault-readers.ts:115`) and is the identity of composed-outfit component references, so its output can never change for an existing title. `themeIdFromName` is compiled into the CLI's generated theme engine.
- The host has one network-address classifier, `lib/net/ip-classifier.ts`; no other host module defines `parseIPv4`, `parseIPv6`, `normalizeHost` or `isNonPublicAddress` (run). The other three copies are in bundled plugins.
- `sleepSync` in `lib/utils/sleep.ts` busy-waits; callers `cold-open-retry.ts:55` and `db-encryption-state.ts:76`. `instance-lock.ts:884` has its own `Atomics.wait` version.
- `validateFolderPath` (`lib/files/folder-utils.ts:181`) refuses any path containing `..` as a substring, so a folder named `Hmm..` is refused. Its only caller is the files upload action; the UI always sends `/`.

**Traced, not reproduced:**

- That any provider rejects a request body carrying a lone surrogate. The truncation work does not depend on it; no failing test is owed.
- That the four plain-map locks are actually evaluated in two bundles. Spec 10 owns that proof; moving them onto `createKeyedLock` is correct either way.

## 5. Design

All new modules are pure and client-safe except §5.5. Every new or touched backend path keeps its debug logging.

### 5.1 Title sort

No new code. **Rule:** a list shown to a person (rendered, or returned by a route the UI renders in order) whose entries are names or titles a person wrote — characters, items, outfits, subprompts, tools, scenarios, projects, groups, stores, tags, profiles, keys, templates, themes, albums — sorts with `compareTitles` (as primary key or as the name part of a compound key). Exempt, by category:

| Category | Files today |
|---|---|
| `model` — text a model reads (order is part of the prompt) | `lib/research/{outline,documents,records}.ts`, `lib/tools/almanack/*`, `lib/tools/handlers/self-inventory/builders.ts`, `lib/memory/recall/inner-circle.ts`, `lib/chat/context/standing-instructions.ts`, `lib/services/{host,aurora,prospero}-notifications/*` |
| `canonical` — order for hashing or stable output | `lib/tools/canonicalize.ts`, `lib/themes/schemas.ts` |
| `path` — file and folder names sort as on disk | `lib/folder-browser/view.ts`, `app/api/v1/system/directories/handler.ts` |
| `vocabulary` — names the code ships | `lib/slash-commands/ranking.ts` |

That leaves 53 display lines in 38 files: the four of #515 and 49 more in 34 files. Two behaviour notes: `lib/photos/photo-album-options.ts` marks the first option default when none is, so a different album can become the default; `lib/services/home-data.service.ts` orders the Home portrait wall's tail.

Gate: `title-sort` block in the utility gate (§7), scanning the four source roots; a hit in a file not on the exemption table fails, and the table carries its category per file.

### 5.2 Keyed lock, single-flight, cache

```ts
// lib/utils/keyed-lock.ts — replaces lib/database/repositories/keyed-write-chain.ts
export function createKeyedLock(name: string): <T>(key: string, fn: () => Promise<T>) => Promise<T>

// lib/utils/single-flight.ts
export interface SingleFlight<T> {
  run(key: string, call: () => Promise<T>): Promise<T>   // joins a call in flight for key
  peek(key: string): Promise<T> | undefined             // for waitForOpening-style readers
}
export function createSingleFlight<T>(name: string): SingleFlight<T>

// lib/utils/cache.ts
export interface Cache<V> {
  get(key: string): V | undefined        // undefined when absent or expired; a hit refreshes LRU order
  set(key: string, value: V): void
  delete(key: string): void
  clear(): void
  readonly size: number
}
export function createCache<V>(name: string, options: {
  maxEntries?: number                           // least recently used is evicted beyond this
  ttlMs?: number | ((value: V) => number)       // per value, for "success 12 h, failure 5 min"
}): Cache<V>
```

Each keeps its state in `processSingleton('<helper>.' + name, …)`. The lock is today's `createKeyedWriteChain` body: the next caller runs after a failed predecessor, the entry is deleted when it is the tail, and `fn` must not re-enter the same key. A single-key queue passes a constant key. The single-flight forgets a call when it settles, success or failure. `lazyAsync` stays for state local to a closure or an instance (its two users today); module-level "once per process" uses `createSingleFlight` with a fixed key.

Moves (sweep): the nine locks (`withPersistLock` and `withAdmissionLock` stay as exported one-line wrappers because tests and other modules import them); the eight importers of `createKeyedWriteChain` (including the `jest.requireActual` in `lib/post-office/__tests__/held-mail-release.test.ts`), after which `keyed-write-chain.ts` is deleted; the six keyed single-flights (their entry maps go onto `createCache` in the same edit); `ensureHelpDocsSynced`; the five bounded caches and `regexp-function.ts`. The Graphviz and Mermaid loaders (client, one bundle) move onto `lazyAsync`.

Fix on touch: the other timed caches (`model-catalog.ts`'s entries, `pricing-fetcher.ts`, `themes/registry-client.ts`, `memory/time/calendar.ts`, `embedding/search-degradation-log.ts`, `share-utils.ts` and the rest of the 13-file list). Each works and keeps its own TTL constant; the gate holds the list.

Behaviour: the three plain-map locks and the overlay's per-factory map become one per process (named `document-store-overlay.<entityLabel>` for the overlay). FIFO and clear-when-full caches become LRU. Nothing else.

### 5.3 Error to message

Keep the door that exists, `getErrorMessage(error, fallback = 'Unknown error')` in `lib/error-utils.ts`, and add its logging companion beside it:

```ts
export function getErrorMessage(error: unknown, fallback?: string): string
// new: a non-Error object with a string `message` returns that message
export function toError(error: unknown): Error
// the Error itself, else new Error(getErrorMessage(error))
```

Before → after: `error: e instanceof Error ? e.message : String(e)` → `error: getErrorMessage(e)`; `e instanceof Error ? e.message : 'Failed to save'` → `getErrorMessage(e, 'Failed to save')`; `logger.error('…', ctx, e instanceof Error ? e : undefined)` → `logger.error('…', ctx, toError(e))`.

The private copies listed in §4 are deleted (`refusal.ts`'s `messageOf` becomes `getErrorMessage(e, '')`; `inventory-handler-shared.ts` keeps its refusal branch and calls `getErrorMessage` for the rest).

Behaviour changes, all in what text is shown or logged: `null` and `undefined` throws read "Unknown error" instead of `null` / `undefined`; a plain object reads its `message` or the fallback instead of `[object Object]`; a thrown string replaces a literal fallback; a non-Error throw now reaches the logger's error field instead of being dropped.

**Codemod.** `scripts/codemods/error-message.ts` (tsx), added in Phase 11 and deleted in Phase 12's last batch. It rewrites the three spellings above, adds `import { getErrorMessage, toError } from '@/lib/error-utils'` (only the names used), and skips a file that defines its own `getErrorMessage`. It runs on one batch of directories at a time:

| Batch | Directories | Sites (strict form) | Files |
|---|---|---|---|
| 12a | `lib/database`, `lib/startup`, `lib/backup`, `lib/import`, `lib/export` | 298 | 82 |
| 12b | `lib/services`, `lib/memory`, `lib/tools`, `lib/background-jobs` | 253 | 131 |
| 12c | the rest of `lib/` | 339 | 169 |
| 12d | `app/`, `instrumentation.ts`, `first-startup/` | 169 | 57 |
| 12e | `components/`, `hooks/`; then the ESLint rule | 61 | 40 |

A batch is generated on the tip of `main` and is never rebased: if it conflicts, it is thrown away and the script is run again.

### 5.4 `truncateText`

```ts
// lib/utils/truncate-text.ts
export function truncateText(
  text: string | null | undefined,
  max: number,                       // UTF-16 units, as `.length` counts today; includes the ellipsis
  options?: { ellipsis?: string; wordBoundary?: boolean; trimEnd?: boolean },  // ellipsis default '…'
): string                            // '' for null or undefined
```

If `text.length <= max` it is returned unchanged. Otherwise the cut is at `max - ellipsis.length`, moved back one unit if it would end on a high surrogate, back to the last whitespace when `wordBoundary` is set, trimmed when `trimEnd` is set, and the ellipsis appended. The result is always well-formed UTF-16 and never longer than `max`. It does not keep grapheme clusters whole: a cut may split a joined emoji sequence into valid shorter emoji.

Before → after: `` text.length > max ? `${text.slice(0, max)}…` : text `` → `truncateText(text, max)`; `content.substring(0, 500) + '...'` → `truncateText(content, 500, { ellipsis: '...' })`; `lore-draft/parse.ts`'s `clip` (no ellipsis) → `truncateText(text, max, { ellipsis: '', trimEnd: true })`.

Each site keeps its own ellipsis string, so the only changes are the one this helper exists for (no lone surrogate) and, at sites that appended the ellipsis after `max` characters, a result one character shorter. Order of the moves: text a model reads (Phase 6), then text the UI shows (Phase 7). A site whose text only reaches a log line (`file-storage/watcher.ts`, `characters/archive-service.ts`, `import/ndjson-reader.ts`, `character-rename.service.ts`, `mount-index/folder-ops.ts`, `mount-index/sync/apply-store.ts`) moves when its file is touched. The token-budget truncators (`truncateToTokenLimit`, `truncateToTokenBudget`) call `truncateText` with `ellipsis: ''` for their final cut in Phase 6.

### 5.5 `writeFileAtomic`

```ts
// lib/files/atomic-write.ts (disk infrastructure; added to the fs-boundary allowlist)
export interface AtomicWriteOptions {
  fsync?: boolean            // default true
  mode?: number
  tempSuffix?: string        // default '.qtwrite'
  expectSha256?: string      // re-read the temporary file and refuse to rename on mismatch
}
export function writeFileAtomic(target: string, data: string | Uint8Array, options?: AtomicWriteOptions): Promise<void>
export function writeFileAtomicSync(target: string, data: string | Uint8Array, options?: AtomicWriteOptions): void
```

The temporary file is `.<basename>.<randomUUID()><tempSuffix>` in the target's directory, created with `wx`, removed on any failure, renamed over the target on success. Moves: `file-ops.ts`'s replace (`fsync: false`, `expectSha256`, keeps its `FileOpError('VERIFY_FAILED')`), `apply-disk.ts` (`tempSuffix: DISK_TEMP_SUFFIX`, so `walk-disk.ts` still skips it), `manifest.ts`, `installer.ts` (both registry writes), `registry-client.ts:159,303`, `bundle-loader.ts:163`, `daily-db-optimize.ts:81` (sync). If [the plugin-contract spec](refactor-4-17-plugin-contract.md) has already rewritten the installer's registry writer, the change goes to its successor.

Behaviour: a crash during one of these writes leaves the old file and a stray temporary file instead of a truncated file; `apply-disk.ts`'s temporary name gains a dot prefix and a random part. The remaining direct JSON writes are on the gate's baseline with a reason: `instance-lock.ts` and `version-guard.ts` (spec 3), `backup-service.ts:576` (a staging directory), `themes/convert-images.ts` (2) and `convert-fonts.ts` (one-shot conversion output).

### 5.6 JSON

**Stored JSON.** `lib/utils/safe-json.ts`:

```ts
export function parseJsonOr<T>(raw: string | null | undefined, fallback: T, guard?: (value: unknown) => value is T): T
```

Empty or unparseable input, or a value the guard rejects, returns `fallback`. `fromJsonSafe` is removed and its callers use `parseJsonOr`. The name avoids `safeJsonParse`, which `lib/fetch-helpers.ts` uses for something else (spec 9 renames that). The 30 private try-parse blocks move when their file is touched; the gate holds the count.

**Model JSON.** `lib/llm/llm-json.ts` stays the door and becomes layered:

```ts
export type LLMJsonStage = 'strict' | 'escaped' | 'closed' | 'repaired'
export function parseLLMJsonDetailed<T>(text: string): { value: T; stage: LLMJsonStage }
export function parseLLMJson<T>(text: string): T            // = parseLLMJsonDetailed(text).value
export function parseLLMJsonObject<T>(text: string): T      // unchanged: fence anywhere, outermost object
```

Stages in order: fences stripped (now case-insensitive, `` ```JSON `` included) then `JSON.parse`; control characters inside strings escaped; the hand-written truncation closer; `jsonrepair` last. Today's successes take the same stage they take now; only input that throws today can reach the new stage. The `jsonrepair` stage is gated, because `jsonrepair` reads prose as a JSON string and line-separated text (JSON plus a closing line included) as a list: it runs only on text that, after the fence strip, starts with `{` or `[` and has nothing but whitespace after its outermost value closes (a value that never closes is truncated and passes), and its result is kept only when it is an object for `{` or an array for `[`. Otherwise the call throws the closer's error, as it does today. A caller may pass `{ context, onRescue }`; `llmJsonDebug(context)` in the server-only `lib/llm/llm-json-log.ts` supplies a debug log, because `llm-json.ts` is client-safe and holds no logger.

Moves (sweep): the nine `stripCodeFences` + `JSON.parse` sites (`memory/recall/query.ts`, `cheap-llm-tasks/outfit-selection.ts`, `inventory-selection.ts`, `image-scene-tasks.ts` ×3, `title-verdict.ts`, `memory/extraction/parse.ts`, `gatekeeper.service.ts`) to `parseLLMJson`; `wardrobe/proposal/parse.ts`'s `extractJson` to `parseLLMJsonObject`; `ai-wizard/types.ts`'s scenario parse to `parseLLMJson`. `simple-json-parser.ts` keeps its three tiers and its tier names, and calls `parseLLMJsonDetailed` instead of `JSON.parse` and `jsonrepair` (stage `strict` → tier `strict`, any other → `repaired`; tier 3 is unchanged apart from the call). It passes `toolCallPayload: true`, which reads the body exactly as the tiers did (`JSON.parse`, then `jsonrepair`, no fence strip, no gate, no escape or closer stage), so every body reads as before (§9, Phase 8). Behaviour: a reply that failed to parse before may now parse.

### 5.7 Slugs and name folds

```ts
// lib/utils/slug.ts
export function slugify(text: string, options?: {
  separator?: '-' | '_'          // default '-'
  maxLength?: number
  fallback?: string              // default ''
  foldAccents?: boolean          // default true (NFKD, combining marks dropped)
  leadingLetter?: string         // prefix when the slug does not start with a letter
}): string

// lib/utils/fold-name.ts — the identity fold, moved from lib/mount-index/item-rules.ts
export function foldName(name: string): string   // name.normalize('NFC').trim().toLowerCase()
```

`item-rules.ts` re-exports `foldName` as `foldItemName` so the 4.13 chokepoint keeps its name. All nine slug sites call `slugify` with options that reproduce their ASCII output exactly (separator, cap, fallback, leading-letter rule). Folding applies where the slug is made once and stored or offered: new subprompt, mail, photo and Brahma-output file names, new custom-tool slugs, new progression ids, theme ids (already folded). Existing identifiers are never rewritten. `slugifyWardrobeTitle` passes `foldAccents: false`, because its output is re-derived from the title on every read and must not change. `themes/blank-bundle.ts` feeds the CLI's generated theme engine: run `node scripts/build-cli-theme-engine.mjs` and commit the regenerated file in the same phase (`packages/quilltap` publishes at release; no publish stop).

Identity folds move to `foldName`: alias de-duplication in `lib/schemas/atlas.types.ts`, `disguise.types.ts`, `lib/disguises/item-mutations.ts`, and the `fold` helpers in `components/atlas/atlas-alias-input.tsx`, `atlas-entry-editor.tsx`, `components/disguises/disguise-name-check.ts`, `disguise-outfit-field.tsx`, `components/chat/ChatConceptsNamed.tsx`. Search-matching folds (`mention-typeahead.ts`, `trigger-phrases.ts`, `custom-tool.types.ts:1757`, `app/api/v1/chats/route.ts`) are not identity and stay. The profile name rule in [the profile-kernel spec](refactor-4-17-profile-kernel.md) uses `foldName`.

### 5.8 Small items

- **`sleepSync`** in `lib/utils/sleep.ts` becomes `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)` (the `instance-lock.ts` form). It blocks as long as before without spinning a core. `instance-lock.ts` drops its private copy in spec 3's lock-core phase.
- **`validateFolderPath`** refuses a path only when one of its segments (split on `/` or `\`) is exactly `..`, so `Notes/Hmm..` and `v1..v2` are accepted. Unreachable from the UI today; a correctness fix with a unit test.
- **Network-address classifier.** Nothing to remove on the host side: `lib/net/ip-classifier.ts` is the only host copy. The gate keeps it so; spec 2 makes the plugin copies callers of a host service and deletes them.

### 5.9 Documentation

A new section, "Shared helpers (`lib/utils/`)", in `docs/developer/rules/platform.md` lists each helper, its rule and its gate, and `docs/developer/rules/README.md` gains the bullet. `title-sort.ts`'s doc comment drops its list of users. CHANGELOG entries per phase; help changes only where noted in §6.

## 6. Phases

Each phase is one PR, green and releasable on its own. No phase changes a schema, an export, a backup or `packages/` beyond the generated theme engine in Phase 9; none needs a plugin rebuild.

1. **#515.** `compareTitles` at the four sites (tie-breakers on `id` and `characterLabel` kept). Tests: a `selectComposedOutfits` case with "Evening Coat", "Gown of Dusk", "The Gala Gown" in `__tests__/unit/lib/wardrobe/composed-outfits.test.ts`; a listing-order case in `lib/subprompts/__tests__/subprompts.test.ts`. Help: `help/character-subprompts.md:72` says the order ignores capitals and a leading "The". User-visible; CHANGELOG cites the issue.
2. **Title sort everywhere it is a display list.** The 49 remaining lines (§5.1). Help pages that call a now-changed list "alphabetical" gain "ignoring capitals and a leading "The"" (`grep -n alphabetical help/*.md`). User-visible ordering change.
3. **Keyed lock.** `lib/utils/keyed-lock.ts` and its test (serial per key, parallel across keys, a failure does not jam the key, the map empties); the nine copies; the eight importers; `keyed-write-chain.ts` deleted. Neutral apart from §5.2's one-per-process note.
4. **Single-flight and cache.** `single-flight.ts`, `cache.ts` and tests (TTL by value, LRU order, `peek`); the six keyed single-flights, `ensureHelpDocsSynced`, the two diagram loaders, the six bounded caches. Medium risk: eviction order changes; the existing tests of each moved module are the proof.
5. **Atomic write.** `lib/files/atomic-write.ts` and its test (temporary file removed on failure, target untouched on a checksum mismatch, nothing beside the target after success); the moves in §5.5; the fs-boundary allowlist entry under "Generic file provider". Neutral except crash behaviour.
6. **`truncateText`, text a model reads.** Helper and test (surrogate at the cut, ellipsis counted, word boundary, null). Moves in `lib/memory/`, `lib/tools/handlers/`, `lib/research/text.ts`, `lib/chat/` (`speaker-names.ts`, `file-attachment-fallback.ts`), `context-builder.service.ts`, `character-wizard.service.ts`, `ai-import.service.ts`, `calliope/system-prompt-builder.ts`, `themes/assist/`, `wardrobe/instruction-design/brief.ts`, `atlas/lore-draft/parse.ts`, `tools/almanack/phase6-wire-records.ts`, the two token-budget truncators. Prompt text changes by at most one character at a cut.
7. **`truncateText`, text the UI shows.** `components/`, `app/`, `lib/agent-runs/`, `lib/chat-utils.ts`, `dangerous-content/{refusal,image-failover}.ts`, `route-trail.ts`, `tools/operator-form/resolve.ts`, `photos/user-gallery-service.ts`, `scenarios/everywhere.ts`.
8. **JSON.** `safe-json.ts` and test; `fromJsonSafe` removed; `llm-json.ts` layered with `parseLLMJsonDetailed` (tests: `` ```JSON `` fence, a preamble, a reply only `jsonrepair` can read, every current fixture keeps its stage); the eleven moves; `simple-json-parser.ts` (its existing tests must pass unchanged).
9. **Slugs and name folds.** `slug.ts`, `fold-name.ts` and tests (each site's ASCII output unchanged, "Éloïse" → `eloise`, an all-CJK title → fallback); the nine slug sites; the identity folds; regenerate the CLI theme engine.
10. **Small items and the error door.** `sleepSync`, `validateFolderPath` (tests: `a/b..c` valid, a `..` segment invalid), `getErrorMessage`'s plain-object case, `toError`, the seven private copies deleted. Tests extend `__tests__/unit/lib/error-utils.test.ts`.
11. **Gates.** Needs spec 14's shared walker. Adds `__tests__/unit/lib/utils/utility-chokepoints.test.ts` (§7) and the codemod script. If the walker landed before an earlier phase started, that phase adds its own block to this file instead and Phase 11 adds the rest.
12. **Error-message codemod**, five PRs (12a–12e, §5.3), each lowering the ratchet's baseline. 12e also deletes the codemod script, removes the ratchet block and adds the ESLint rule. Run after the other 4.17 specs' phases that edit the same directories, since a batch touches most files in them.

## 7. Tests and gates

Unit tests per helper are named in §6. The grep gates live in one file, `__tests__/unit/lib/utils/utility-chokepoints.test.ts`, built on spec 14's walker over `lib app components hooks instrumentation.ts first-startup` with comments stripped. Each block holds a per-file baseline written into the test, in the style of `fs-boundary-chokepoint.test.ts`: a count above baseline fails (use the helper), a count below fails too (lower the baseline), so it can only shrink.

| Block | Fails on | Baseline after its phase |
|---|---|---|
| `title-sort` | §1 row 1 in a file not on the §5.1 exemption table | 0 outside the table |
| `keyed-lock` | row 2a's two patterns; a module-level or `processSingleton` `Map<…, Promise<…>>` | `vector-store.ts`, `components/chat/diagrams/export-png.ts` |
| `cache` | `.keys().next().value`; a new file with a `*TTL*` constant and its own expiry check | 0 / the 13-file list minus those moved |
| `error-message` | row 3's loose form and row 3b | per-file counts, to 0 by 12e; then ESLint |
| `truncate` | row 4; a function named `clip`, `cut`, `truncate*` with a `slice(0,` body | the log-only files of §5.4 |
| `atomic-write` | row 5's direct JSON write; a `.tmp` / `.qtwrite` / `DISK_TEMP_SUFFIX` temp name outside `atomic-write.ts` and `sync/types.ts` | the five reasons in §5.5 |
| `safe-json` | §1 row 6a | 30 in 27 files, shrinking on touch |
| `llm-json` | `stripCodeFences`, `repairTruncatedJson`, `escapeControlCharsInStrings` or `from 'jsonrepair'` outside `llm-json.ts` | 0 |
| `slug` | row 7a outside `slug.ts` | 0 |
| `name-fold` | row 7b | the four search-matching files |
| `sleep` | row 8; `function sleepSync` outside `sleep.ts` | `instance-lock.ts` until spec 3 |
| `ip-classifier` | `function (parseIPv4\|parseIPv6\|normalizeHost\|isNonPublicAddress)` outside `lib/net/ip-classifier.ts` | 0 |
| `singleton-names` | two `createKeyedLock` / `createSingleFlight` / `createCache` / `processSingleton` calls with the same literal name | 0 |

The ESLint rule (Phase 12e) is a second selector in the existing `no-restricted-syntax` array of `eslint.config.mjs` (the bug-65 block — flat config replaces a rule's options per block, so a separate block would drop the bug-65 selector), with `instrumentation.ts` and `first-startup/**` added to that block's `files`:
`ConditionalExpression[test.operator='instanceof'][test.right.name='Error'][consequent.property.name='message']`, message "Use getErrorMessage(e, fallback?) from @/lib/error-utils."

By hand on V4test: after Phase 1, the outfit pull-down and the Wardrobe browser list "The …" items in the same place; after Phase 2, the Home portrait wall, the connection-profile list and the tag list; after Phase 5, install and remove a plugin and confirm `registry.json` is whole.

## 8. Decisions

**Decided by the owner (2026-12-07, and as dated):**

- Grep-tests share one file walker (spec 14); a ratchet baseline may only shrink.
- Module-level mutable state in a module compiled into more than one server bundle goes through `processSingleton` (spec 10 owns the rule; the helpers here obey it).
- `safeFetch`-style network helpers are one host service, not copies in plugins (spec 2).
- Deletes stay permanent; nothing here adds an undo.
- 2026-12-11: S11.P12 may update the five unit tests that pinned a literal fallback for a thrown non-`Error` (`external-prompt-generator`, `fetch-helpers`, `avatar-rolls` route, `recall-replay`, `useRegeneration`) to expect the thrown string, as §5.3 says; each changes in the batch that rewrites its site.
- 2026-12-11: and the two in `avatar-rolls/[fileId]/route.test.ts` (a thrown string, a thrown number), and any other test in Phase 12e that pins a fixed fallback for a thrown non-`Error`, each keeping a case where the fallback still shows.

**Settled in this spec:**

1. The error door keeps its name, `getErrorMessage`, rather than a new `errorMessage`: 153 files import it, and a rename adds churn for no behaviour. Before Phase 10.
2. `getErrorMessage` reads a plain object's string `message`, and `toError` is the logger companion; the logger's signature is spec 10's and does not change. Before Phase 10.
3. The error-message family is a full sweep by codemod, run last, batch by batch on the tip of `main`; the cost (596 files) is mechanical and the gate turns into a lint rule at zero. Before Phase 11.
4. Every concurrency and cache helper takes a required name and always uses `processSingleton`; no per-caller choice. Before Phase 3.
5. `createKeyedWriteChain` moves to `lib/utils/keyed-lock.ts` as `createKeyedLock` with no re-export left behind. Before Phase 3.
6. One cache eviction policy, LRU; the FIFO and clear-when-full caches change to it. Before Phase 4.
7. Timed caches beyond the six bounded ones, the 30 try-parse blocks and the log-only truncations are fixed when their file is touched, with the gate holding the count; they carry no known bug. Before Phase 11.
8. `compareTitles` applies to every display list of person-written names, character names included ("The Doctor" files under D), with four exempt categories. Before Phase 2.
9. The title-sort gate is a grep-test, not ESLint: the scope needs per-file exemptions with reasons, and a second `no-restricted-syntax` block would override bug 65's. Before Phase 11.
10. `truncateText` counts UTF-16 units so every cap keeps its meaning, includes the ellipsis in the cap, keeps each site's ellipsis string, and is surrogate-safe, not grapheme-safe. Before Phase 6.
11. `writeFileAtomic` fsyncs by default; `file-ops.ts` opts out to keep its current speed. Before Phase 5.
12. `parseLLMJson` layers `jsonrepair` after the hand-written closer, and the tool-call parser goes through it while keeping its tiers, so `jsonrepair` has one importer. Before Phase 8. (during the run, 2026-12-07) `jsonrepair` turns prose into strings and lists, so the repaired stage runs only on text that starts with `{` or `[` and keeps only objects and arrays.
13. Slug folding applies to new names only; the wardrobe slug never folds. Before Phase 9.
14. `foldName` lives in `lib/utils/fold-name.ts`, re-exported as `foldItemName`. Before Phase 9.
15. The host-side classifier item is a guard only, because the host has one copy. Before Phase 11.
16. The rules go in a new section of `platform.md`, not a new rules file. Before Phase 1.

## 9. Outcome

### Phase 1 (S11.P1), 2026-12-07

- `compareTitles` now orders the four sites of #515: `selectComposedOutfits` (the outfit pull-down), the garment groups in `wardrobe-reference-picker.tsx`, `listSubpromptsInVault` (and with it the Additional Instructions section, which keeps the listing order), and the custom-tools roster. The `id` and `characterLabel` tie-breakers are kept.
- Tests: the "Evening Coat" / "Gown of Dusk" / "The Gala Gown" case in `composed-outfits.test.ts`, and a listing-order case in `subprompts.test.ts`. Both failed on the previous commit. The subprompt case uses "usage notes" against "The Weather", because plain `localeCompare` already ignores case in the default locale; only the leading "The" tells the two rules apart.
- Help: `help/character-subprompts.md`.
- No departures.

### Phase 2 (S11.P2), 2026-12-07

- Changed **56 lines in 37 files** to `compareTitles`, tie-breakers kept, direction unchanged. Of the spec's 49 lines in 34 files, 48 lines in 33 files changed; 8 lines in 4 files beyond the grep pattern changed too (below). Sites: the `\.(name|title|label|displayName)\.localeCompare(` hits outside the exemption table, the commit's diff is the list.
- Left from the 49: `components/settings/api-keys/ApiKeyModal.tsx:67` sorts provider `displayName`s the code ships, not names a person wrote.
- Departures, all inside the rule but invisible to row 1's pattern (they sort `groupName`, `projectName`, `characterName`, `mountName`, `mountPointName` or a lower-cased name): `app/api/v1/groups/actions/scenarios.ts` (group menu), `app/api/v1/mount-points/[id]/files/[...path]/route.ts` (file locations), `lib/pascal/workbench.ts` (four destination lists), `components/custom-tools/WorkbenchLibrary.tsx:143` (store groups), `components/new-chat/CharacterPickerPanel.tsx` (name sorted as `toLowerCase()`). Phase 11's gate pattern should widen to `\w*(name|title|label)\w*` field names, or these will not be guarded.
- Left, with reason: `lib/scriptorium/annotation-merger.ts` (read by a model through `read-conversation-handler.ts`), `lib/inventory/{prompt-section,image-description}.ts` (inventory labels in a prompt, `model`), `lib/tools/handlers/self-inventory/*` (`model`), `components/settings/cards/provider-groups.ts:112` and `providers-by-provider.tsx` (provider names the code ships), `theme-registry.ts getAllTags` (default `.sort()` on lower-cased theme tags; not a `localeCompare`, so not row 1; left). Phase 11's exemption table needs `lib/inventory/{prompt-section,image-description}.ts` and `lib/scriptorium/annotation-merger.ts` added as `model` if its pattern widens.
- Behavior: `photo-album-options.ts` can pick a different default album when none is marked; the Home wall's tail and the Aurora shelf follow the new order.
- Borderline, changed: plugin titles (`plugins-tab.tsx`) and theme image names (`theme-registry.ts getImages`), which mix author-written and code-shipped text.
- Tests: no existing test pinned an old order. Added cases in `photo-album-options.test.ts`, `home-data.service.test.ts` and `workbench.test.ts`, and new `__tests__/unit/app/api/v1/tags/route.test.ts` and `__tests__/unit/components/settings/connection-profiles/profile-list-order.test.tsx`. The Aurora shelf has no test seam (the sort is inline in `AuroraView`'s `useMemo`); it shares the rule with the Home wall case.
- Help: `characters.md`, `character-organization.md`, `homepage.md`, `tags-customization.md`, `plugins.md`.

### Phase 3 (S11.P3), 2026-12-07

- `lib/utils/keyed-lock.ts` (`createKeyedLock`, the body of `createKeyedWriteChain`; map under `processSingleton('keyed-lock.<name>')`) and `__tests__/unit/lib/utils/keyed-lock.test.ts` (serial per key, parallel across keys, a failure or a synchronous throw does not jam the key, the map empties, two module copies and two locks of one name share a lock, two names do not).
- The eight importers of `createKeyedWriteChain` moved, `held-mail-release.test.ts`'s `jest.requireActual` included; `keyed-write-chain.ts` deleted with no re-export. The processSingleton keys change from `keyed-write-chain.<name>` to `keyed-lock.<name>`; the names passed are unchanged.
- The tree had ten copies, not nine. `lib/plugins/installer.ts` (`serializeInstall`, a single-key `.then(task, task)` tail on `installState.queue`) landed after the audit, in S1.P1 (ab8763cd1); it moved. Nine moved: `document-store-overlay.ts` (`document-store-overlay.<entityLabel>`), `admit.ts` (`withAdmissionLock` kept as the export), `themes/drafts/operations.ts`, `themes/drafts/service.ts` (creates and imports, one constant key), `refusal-ledger.ts`, `compression-cache.service.ts` (`withPersistLock` kept as a one-line wrapper), `builtin-refit-policy.ts`, `installer.ts` and `components/chat/diagrams/render-queue.ts` (both a constant key).
- Moved last, by the coordinator: `lib/storyteller/round.service.ts` (`withRoundLock`). §4 is wrong about it: its `void next.finally(...)` is a derived promise nobody handles, so a rejected round write (`recordBid`, `markClosed`, `markRunning`) was also an unhandled rejection, and `handleUnhandledRejection` closes the databases and exits for anything that is not a network or parse error (reproduced with `node`). The helper handles that promise, so the move fixes the crash; it lies inside this row, so it is fixed here rather than filed. A regression case is in `keyed-lock.test.ts`.
- `resetAdmissionStateForTests` no longer clears the admission locks: the helper's map is private, and it empties itself when nothing is pending. Every test that calls it passes unchanged.
- Not a copy: `lib/logging/transports/file.ts` keeps per-stem write queues on the transport instance, seeded with its init promise and never cleared; `coalesce-by-key.ts` coalesces rather than queues. Phase 11's `keyed-lock` gate should allow the transport.
- Rules: "Shared helpers (`lib/utils/`)" in `platform.md`, keyed-lock part, with the README bullet. Later phases add their helpers there.
- Tests edited: `held-mail-release.test.ts` (retargeted import, a move) and the doc comment of `item-folder-write-chain.test.ts` (names the new helper). No other test changed.

### Phase 4 (S11.P4), 2026-12-07

- `lib/utils/single-flight.ts` (`createSingleFlight`, map under `processSingleton('single-flight.<name>')`) and `lib/utils/cache.ts` (`createCache`, entries under `processSingleton('cache.<name>')`), with `__tests__/unit/lib/utils/single-flight.test.ts` (one promise shared per key; the flight forgotten after success and after failure, a synchronous throw included; `peek`; `clear` never lets a forgotten flight remove its successor; no unhandled rejection for an unawaited flight; one map per name) and `__tests__/unit/lib/utils/cache.test.ts` (LRU on `get` and `set`, `peek` leaves the order alone, TTL fixed and by value, a ttl ≤ 0 stores nothing, `size` and `keys` count live entries only, expired entries go before live ones are evicted, one map per name).
- Beyond §5.2's signatures, each addition written into the module doc: `SingleFlight.clear()` (the four test seams and `clearOutputCeilingCache` / `clearModelCatalogCache` on a plugin reload cleared their in-flight maps); `Cache.peek` (reads without refreshing; the diagram block's effect uses it); `Cache.keys()` (a live snapshot, least recent first; `invalidateFrozenArchive` walks it to drop one character's chats). A ttl of zero or less stores nothing.
- Single-flights, six as counted: `output-ceiling.ts` (`llm.outputCeiling`), `cheap-model-resolver.ts` (`llm.cheapModelResolver`), `local-reachability.ts` (`llm.localReachability`), `model-catalog.ts` (`llm.modelCatalog`), `chat/opening/run.ts` (`chat.openings`; `waitForOpening` and the joiner use `peek`) and `chat/context-summary.ts` (`chat.contextSummary.folds`; `isContextSummaryFoldInFlight` is `peek(…) !== undefined`). Their entry maps were **not** moved onto `createCache`: §5.2 says they move "in the same edit", but the same section lists `model-catalog.ts`'s entries among the timed caches fixed on touch, and settled item 7 leaves the timed caches beyond the six bounded ones. They keep their own TTL constants, and the `cache` gate's list should keep them until they move.
- Not moved: `ensureHelpDocsSynced`. §5.2 says a module-level "once per process" uses `createSingleFlight` with a fixed key, but a single-flight forgets a success, so help search would reconcile again on every call; the copy keeps a success for the life of the process and forgets only a failure (the `lazyAsync` shape). Moving it onto `processSingleton` (a `lazyAsync` in a singleton, or a single-flight plus a cache of "done") also breaks `help-doc-sync.test.ts`'s "retries on the next call after a failure", which takes a fresh module with `jest.isolateModules` and would inherit the earlier test's success through `globalThis`. Awaits a decision: leave it module-level, or move it and give the test a reset seam. Coordinator's decision (2026-12-07): it stays module-level. Its shape is a once-and-keep memo with a retry on failure, not a single-flight; a copy per server bundle costs at most one extra reconcile, and its test isolates modules per case. Struck from Phase 4.
- Diagram loaders: `loadGraphviz` and `loadMermaid` are `lazyAsync`, as §5.2 says (client, one bundle).
- Bounded caches, seven, not six: `memory/recall/archive.ts` (`memory.frozenArchive`, 64, already LRU), `memory/recall/replay.ts` (`memory.recallReplay.embeddings`, 500; it trimmed oldest-written at the start of each replay, and could exceed the bound within one), `dynamic-backgrounds/index.ts` (`dynamic-backgrounds.collages`, 8, already LRU), `dangerous-content/gatekeeper.service.ts` (`dangerous-content.classifications`, 200, 5 minutes; FIFO, and evicted another entry when it re-set an existing key at capacity), `components/chat/diagrams/DiagramBlock.tsx` (`diagrams.renders`, 64; FIFO, a remount's read now refreshes it), `database/backends/sqlite/regexp-function.ts` (`sqlite.regexp`, 64; clear when full) and the seventh, `themes/drafts/service.ts` (`themes.draftFontFacts`, 500; clear when full above 500). The seventh predates the audit (043bda42a) and was missed by its pattern (a literal `500`, no `.keys().next()`); it is the same kind, so it moved. The recall query's `embeddingMemo` parameter is now an `EmbeddingMemo` (`get` / `set`), which a `Map` and a cache both satisfy.
- Behaviour: FIFO and clear-when-full became LRU (gatekeeper, diagram renders, replay memo, `regexp()`, font facts). The gatekeeper, diagram, replay, `regexp()` and font-facts maps were plain module maps and are now one per process (one per page for the diagrams). A flight that `clear()` forgot can no longer delete its successor's entry when it settles (the four `finally(() => delete(key))` copies did).
- Tests: no existing test asserted the old eviction order, and none changed. Every suite of the moved modules passes unchanged.

### Phase 5 (S11.P5), 2026-12-07

- `lib/files/atomic-write.ts` (`writeFileAtomic`, `writeFileAtomicSync`, `AtomicWriteOptions` as in §5.5, and `AtomicWriteChecksumError` with `target`, `expected` and `found`), on the fs-boundary allowlist under "Generic file provider". Debug logs on the write and the failure path. `__tests__/unit/lib/files/atomic-write.test.ts`, both forms: nothing beside the target after a write or a replace, the temporary name (dot prefix, UUID, suffix, same directory), the temporary file removed when the rename fails, the target untouched and nothing left on a checksum mismatch, fsync by default and not with `fsync: false`, `mode`, a missing directory.
- The tree matched §5.5: three hand-rolled variants and the five in-place writers (eight call sites). No copy arrived after the audit; the other temp-then-rename sites are the instance lock (spec 3), the job host's staged-file renames and the encryption converter's database swap, which rename a file already written elsewhere, not bytes in hand.
- Moves, before → after:
  - `mount-index/file-ops.ts` `writeFsFileBytes` replace: `.<name>.<uuid>.qtwrite`, `wx`, re-read checksum, no fsync, temp removed on failure → `writeFileAtomic(abs, bytes, { fsync: false, expectSha256 })`; an `AtomicWriteChecksumError` becomes the same `FileOpError('VERIFY_FAILED')` with the same message; the warn log is kept.
  - `mount-index/sync/apply-disk.ts` `writeDiskFile`: fixed `<name>.quilltap-tmp`, flag `w`, fsync, temp left on failure → `writeFileAtomic(absolute, bytes, { tempSuffix: DISK_TEMP_SUFFIX })`.
  - `mount-index/sync/manifest.ts` `writeManifest`: fixed `.quilltap-sync.json.tmp`, flag `w`, fsync, temp left on failure → `writeFileAtomic(final, body)`. Nothing read the fixed `.tmp` name; the walk ignores every dot-entry but the manifest itself.
  - `plugins/installer.ts` `updateRegistry` and `removeFromRegistry`, `themes/registry-client.ts` `saveSources` and the index cache in the fetch, `themes/bundle-loader.ts` `writeIndex`: `fs.writeFile` in place → `writeFileAtomic`.
  - `startup/daily-db-optimize.ts` `writeOptimizeState`: `fs.writeFileSync` in place → `writeFileAtomicSync` (the caller stays synchronous; its try/warn is kept).
- None of the copies set a mode or wrote outside the target's directory, so no rename crosses a device and no permission bit changes.
- Bugs in the moved copies, fixed by the move: the five in-place writers could leave a truncated file on a crash (the registry case of §1); `apply-disk.ts` and `manifest.ts` left their temporary file behind when the write or rename failed, and two runs against one target shared one fixed temporary name.
- Tests: no existing test changed except `fs-boundary-chokepoint.test.ts` (the allowlist entry). Every suite of the moved modules passes unchanged.

### Phase 6 (S11.P6), 2026-12-07

- `lib/utils/truncate-text.ts` (`truncateText`, `TruncateTextOptions` as in §5.4). Where `max` leaves no room for the ellipsis the result is the ellipsis alone if it fits and `''` if not; a non-number or negative `max` gives `''`; `wordBoundary` keeps a cut that is already on whitespace and keeps the plain cut when the kept text has no whitespace. `__tests__/unit/lib/utils/truncate-text.test.ts`: fits unchanged, null and undefined, ellipsis counted in the cap, custom and empty ellipsis, a surrogate pair at the cut, never longer than the cap, word boundary, trimEnd, no room for the ellipsis.
- Moved (cap and ellipsis string as they were; the one-character shortening applies to every cap-then-append `…` site):
  - Exact (the cap already included the ellipsis): `recap.ts` `truncateGist` (`trimEnd`), `title-verdict.ts` `cleanTitle` (`...`), `image-scene-tasks.ts` `capClothingSummary` (`trimEnd`) and the expanded-prompt cap (`...`), `staleness.ts` (`trimEnd`), `inventory-list-handler.ts`, `calliope/system-prompt-builder.ts` `quotedName`, `themes/assist/change-set.ts` and `render.ts` `clip`, `wardrobe/instruction-design/brief.ts` `clip` (`trimEnd`), `ai-import.service.ts` `summaryFromContent` (`...`, `trimEnd`).
  - One character shorter (cut at the cap, then `…`): `consolidation-tasks.ts` `oneLine`, `extraction/window.ts`, `extraction/prompts/shared.ts` (1500), `extraction/prompts/self.ts` (prior tellings), `doc-edit/photo-handlers.ts` (`trimEnd`), `research/text.ts` `clipLine`, `context-builder.service.ts` elided tool arguments (200).
  - Bare cuts (`ellipsis: ''`), surrogate-safety only: `extraction/parse.ts` fallback summary (60), `atlas/lore-draft/parse.ts` `clip` (`trimEnd`; its old `.trim()` also trimmed the start, which its inputs never carry), `commonplace-file.ts` `truncateToTokenBudget` (final cut), `tokens/token-counter.ts` `truncateToTokenLimit` (its own 80% word-boundary rule stays, so `wordBoundary` is not used), `file-attachment-fallback.ts` (the literal `...` after it stays), `brahma-lookup-handler.ts` `clip` and `capLine` and `run-sql-handler.ts` long cells (the `… [truncated …]` suffix stays a template around the bare cut), `tools/almanack/phase6-wire-records.ts` (an eight-character id prefix and its `…`), the `String(arguments)` fallback in `context-builder.service.ts`.
- Left, with the reason:
  - `character-wizard.service.ts` and `ai-import.service.ts` `getSnippet`: progress text for the UI, so Phase 7's.
  - `brahma-lookup-handler.ts` `snippetAround` (a window with an ellipsis at each end, not a head cut), `run-sql-handler.ts` log previews and the other `slice(0, n)` log fields: log-only or not a cut.
- Moved by the coordinator after the subagent held them (settled item 10: the ellipsis counts in the cap, which §5.4's own `...` example shows): the cut-then-`...` sites `speaker-names.ts` `renderLabelledTranscript`, `search-scriptorium-handler.ts` (three excerpts), `help-search-handler.ts` `truncate` and the `doc-edit/text-handlers.ts` anchor note, caps unchanged, so the kept text is three characters shorter. This departs from §6's "at most one character", which assumed every site was cut-then-`…`.
- Tests: `lib/memory/extraction/__tests__/prompt-tags.test.ts` pinned `'x'.repeat(1500)` + `…`; it now expects 1499. `labelled-transcript.test.ts` (cap 3 → 6 for `abc...`; the title rule's 150 → 147 characters kept) and `search-scriptorium-handler.test.ts` (an excerpt of 503 → 500) follow the three-character change. No other existing test changed.

### Phase 7 (S11.P7), 2026-12-07

- Moved to `truncateText` (settled item 10 as in Phase 6: an ellipsis counts in the cap, so `...` sites keep three fewer characters and `…` cap-then-append sites keep one fewer; surrogate-safe everywhere):
  - Exact (cap already included the ellipsis): `lib/agent-runs/describe.ts` `summarizeSql`, `lib/agent-runs/registry.ts` `cut`, `dangerous-content/refusal.ts`, `dangerous-content/image-failover.ts` and `chat-message/route-trail.ts` detail (200), `tools/operator-form/resolve.ts` `snippet` (`trimEnd`).
  - One character shorter (`…` after the cap): `components/chat/ReplyAnnouncer.tsx`, `components/chat/JsonSchemaForm.tsx` description clamp (`trimEnd`), `components/characters/optimizer/components/ApplyConfirmation.tsx` (`trimEnd`), `app/aurora/[id]/cards/ScenariosCard.tsx` (160), `photos/user-gallery-service.ts` prompt excerpt (`trimEnd`), `scenarios/everywhere.ts` `scenarioExcerpt` (`trimEnd`).
  - Three characters shorter (`...` after the cap): `AIImportWizard.tsx` description (200), `LLMInspectorEntry.tsx` (two, 500), `ToolMessage.tsx` `getPreviewText`, `GenerationStep.tsx` expanded content (200), `SubpromptsSection.tsx` (150), `lib/chat-utils.ts` chat preview (100), `character-wizard.service.ts` and `ai-import.service.ts` `getSnippet`, `app/api/v1/ui/search/route.ts` `createSnippet` fallback and memory name (50), `app/api/v1/connection-profiles/route.ts` test-message preview (100; the separate `suffix` is gone).
  - Bare cuts (`ellipsis: ''`), surrogate safety only: `GenerationStep.tsx` short prompt and `PromptList.tsx` (each keeps its unconditional literal `...`), `SubpromptPicker.tsx` tooltip, `ScenarioBuilderDialog.tsx` default save name, `PendingToolCalls.tsx` argument values, `ui/search/route.ts` `matchedValue` (three) and `connection-profiles/route.ts` `responsePreview`.
- Left, with the reason:
  - `ai-import.service.ts` line 367 (`[source context + instruction - ...]` stub): content sent to a model, so Phase 6's and not moved there; it always appends `...`.
  - `custom-tools/route.ts` `trim().slice(0, maxOutput).trim()`: mirrors a live run's stored output, not display text.
  - `DiagramLightbox.tsx` file-name stem, `BuilderForm.tsx` and `useCharacterProgressions.ts` slugs, `schema-model.ts` 80-character regex probe, `model-selector.tsx` React key, 6- and 8-character id prefixes, `toISOString().slice(0, 10|16)`: not head cuts of display text.
  - `agent-runs/registry.ts` reasoning tail (`slice(-N)`), `help-docs/route.ts` snippet window (ellipsis at each end), `character-wizard.service.ts` raw-content log field, and every `slice(0, n)` that is a list limit or an index split.
- Tests: no existing test changed; the full unit suite passes unchanged.

### Phase 8 (S11.P8), 2026-12-07

- `lib/utils/safe-json.ts` (`parseJsonOr` as in §5.6; a parsed `null` is returned, not replaced by the fallback) and `__tests__/unit/lib/utils/safe-json.test.ts`. `fromJsonSafe` is gone: its two calls in `sqlite/backend.ts` (the compressed-column and JSON-column readers) are `parseJsonOr<unknown>(text, null)`, the same result for every input, and the `sqlite/index.ts` re-export is dropped. No test referred to it.
- `lib/llm/llm-json.ts`: `LLMJsonStage`, `parseLLMJsonDetailed`, `ParseLLMJsonOptions` (`context`, `onRescue`, `toolCallPayload`); `parseLLMJson` and `parseLLMJsonObject` take the options and pass them on. `lib/llm/llm-json-log.ts` (`llmJsonDebug(context)`) is the server-side debug hook: the module is client-safe (the AI wizard imports it), so it cannot import the logger.
- Found during the run: `jsonrepair` 3.15.0 reads text that is not JSON as JSON. Checked with `node -e`:

  | Reply | Before | `jsonrepair` alone |
  |---|---|---|
  | `not json at all`, `I cannot answer that.` | throws | the text as a string |
  | `I am sorry\nI cannot help with that` | throws | `["I am sorry","I cannot help with that"]` |
  | `Keywords: rain, harbour` | throws | `["Keywords: rain","harbour"]` |
  | `{"a":1}\nHope that helps!` | throws | `[{"a":1},"Hope that helps!"]` |
  | `[{"a":1}]\nDone.` | throws | `[[{"a":1}],"Done."]` |
  | `Here is the JSON: {"a":1}` | throws | throws |
  | `{a:1}` | throws | `{"a":1}` |

  Ungated, the recall query (which takes a bare list as its keywords) would have searched on the lines of a refusal, and two `llm-json` tests that pin "prose throws" would have changed. Hence the gate in §5.6 and the note on settled item 12. With it every row above but the last still throws; `{a:1}` is read at `repaired`. The trailing-content check goes one step past the coordinator's wording ("starts with `{` or `[`"): without it `[{"a":1}]\nDone.` passes the bracket and array checks and reads as a nested list.
- The tool-call parser: tiers 1 and 2 are one `parseLLMJsonDetailed(body, { toolCallPayload: true, … })` call, and tier 3 calls it on the brace-walk candidate. The mode exists because the default stages would change bodies the parser reads today: a dangling key (`{"a":1,"b":`) reads as `b: null` through `jsonrepair` and is dropped by the closer, and a fenced body reads at tier `repaired` today but would be `strict` after the fence strip. So §5.6's "tool-call JSON gets the escape and closer stages before `jsonrepair`" did not happen: the parser reads exactly as before. The unused `RawParse` interface is gone.
- Moves, before → after (each site's catch and fallback unchanged; each passes `llmJsonDebug(<its task name>)`):
  - `memory/recall/query.ts`, `cheap-llm-tasks/outfit-selection.ts`, `inventory-selection.ts`, `image-scene-tasks.ts` (scene state, appearance resolution, appearance sanitizing), `title-verdict.ts`, `memory/extraction/parse.ts` (`parseJsonItems`), `dangerous-content/gatekeeper.service.ts` (`parseClassificationResponse`): `JSON.parse(stripCodeFences(x))` → `parseLLMJson(x, llmJsonDebug(…))`. The outfit selection's non-object warning previews the trimmed reply instead of the fence-stripped one.
  - `wardrobe/proposal/parse.ts`: the private `extractJson` (a fence at the start, then first `{` to last `}` unless the text began with `{`) is gone; `parseLLMJsonObject`. Every reply it read reads the same; it now also reads a fence after prose and a `{`-led reply with trailing prose.
  - `components/characters/ai-wizard/types.ts` `normalizeGeneratedScenarios`: a hand-written fence strip and `JSON.parse` → `parseLLMJson` (no log: client code). Prose still becomes one "Generated" scenario.
  - `services/character-optimizer.service.ts`: an unused `stripCodeFences` import removed. `stripCodeFences`, `repairTruncatedJson`, `escapeControlCharsInStrings` and `jsonrepair` now appear outside `llm-json.ts` only in tests; `llm-json.ts` is `jsonrepair`'s one importer (grep).
- Behaviour: a reply these sites dropped may now be read (truncation, raw control characters in strings, unquoted keys, single quotes, trailing commas, a `` ```JSON `` fence). The subagent's first cut read a truncated classifier verdict (`{"isDangerous": true, "sco` → `repaired`, `isDangerous: true`, score 0). The coordinator kept the old moderation outcome instead: `gatekeeper.service.ts` uses `parseLLMJsonDetailed` and treats stage `closed` or `repaired` as unreadable, so a cut-off verdict fails safe as before; a complete reply with raw control characters (`escaped`) is read. `gatekeeper-regression.test.ts` keeps its expectation, with a comment.
- Tests: `llm-json.test.ts` gains every earlier `parseLLMJson` fixture of `ai-import.service.test.ts` with its stage (`strict`, `escaped` or `closed`; the two throwing fixtures still throw; the `parseLLMJsonObject` fixtures stay at `strict`), the `` ```JSON `` fence, a preamble (`parseLLMJson` throws, `parseLLMJsonObject` reads it), `jsonrepair`-only replies, the gate (the rows above), `onRescue`, and the tool-call mode. `simple-json-parser.test.ts` gains three pins (dangling key, fenced body, raw newline: each `repaired` with `jsonrepair`'s value); `query-keywords.test.ts` gains the refusal, comma-list and closing-line cases (empty keywords) and a `` ```JSON `` reply. No other existing test changed.

### Phase 9 (S11.P9), 2026-12-07

- `lib/utils/slug.ts` (`slugify`) and `lib/utils/fold-name.ts` (`foldName`); `item-rules.ts` re-exports `foldName` as `foldItemName` (settled item 14), so `foldItemName === foldName`. Beyond §5.7's signature, `slugify` takes three more options, each needed to keep one site's ASCII output exact: `dropLeadingNonLetters` (the custom-tool slug drops a non-letter start instead of prefixing one), `trimSeparators: false` (the provider card id never trimmed its ends) and `trimAfterCut: false` (the custom-tool slug and the progression id keep a separator the 64-character cut leaves). The order of the steps is fixed and written in the module: fold, lower-case, collapse, trim ends, drop or prefix the start, cut, trim the cut; an empty result gives `fallback` as it is.
- The tree had the nine sites §4 counts, all still matching row 7a. Each, before → after, and whether it creates or looks up:
  - `pascal/tool-draft.ts` `slugFromTitle` (lower, strip `'` and `’`, `_` runs, drop non-letter start, trim trailing `_`, cut 64) → `slugify(title.replace(/['’]/g, ''), { separator: '_', dropLeadingNonLetters: true, maxLength: 64, trimAfterCut: false })`. Create: `BuilderForm` offers it only while a new tool's name is empty (`nameTracksTitle` starts as `draft.name === ''`). Folds.
  - `brahma-console/writing-output.ts` `writingOutputFilename` (cut 80, fallback `console-output`) → `slugify(title ?? '', { maxLength: 80, fallback: 'console-output' })`. Offered: the default name for Download and Save to a document store, which the person may edit; nothing finds a saved piece by it. Folds.
  - `post-office/mailbox.ts` `slugifySenderName` (fallback `someone`) → `slugify(name, { fallback: 'someone' })`. Create: only `pickFreeMailPath` for a new letter; a letter is found by its stored file name, never by re-deriving the sender slug. Folds.
  - `mount-index/character-vault.ts` `slugifyWardrobeTitle` → `slugify(title, { foldAccents: false })`. **Lookup**: re-derived from the title on every read (`wardrobe/vault-readers.ts`) and in the writer's slug map, and the identity of composed-outfit component references. Its output is unchanged for every input, not only ASCII (settled item 13); `(^-|-$)` and `^-+|-+$` agree because runs are already collapsed, and the old `.trim()` before the collapse changed nothing.
  - `subprompts/subprompts.ts` `slugifySubpromptTitle` (already NFKD, cut 60, fallback `subprompt`) → `slugify(title, { maxLength: 60, fallback: 'subprompt' })`. Create (a new subprompt's file name); output unchanged for every input.
  - `photos/keep-image-markdown.ts` private `slugify` (cut 60) and `|| 'kept'` → `slugify(slugSource, { maxLength: SLUG_MAX_LENGTH, fallback: SLUG_FALLBACK })`, the private copy deleted. Create: the three keep and save paths, each through `resolveUniqueRelativePath`. Folds.
  - `themes/blank-bundle.ts` `themeIdFromName` (already NFKD, fallback `theme`, prefix `theme-`, cut 56) → `slugify(name, { maxLength: 56, fallback: 'theme', leadingLetter: 'theme-' })`. Create (`draftIdFromName`, `quilltap themes create`); output unchanged for every input. The CLI's theme engine is regenerated (`npm run build:cli-theme-engine`).
  - `components/settings/cards/providers-by-provider.tsx` `providerCardDomId` (no trim, no fallback) → `` `provider-${slugify(provider, { trimSeparators: false })}` ``. Neither: a DOM id computed at render with one producer (a link lands on the card through `focusProvider`, which compares provider strings, not ids). §5.7 does not list it; it folds by default, which no stored value can notice, and provider names are code-shipped ASCII.
  - `components/characters/progressions/useCharacterProgressions.ts` `idFromName` (cut 64 untrimmed, fallback `progression`, prefix `p-` then cut 64) → `slugify(name, { maxLength: 64, fallback: 'progression', leadingLetter: 'p-', trimAfterCut: false })`. Prefix-then-cut equals the old cut-prefix-cut, because a slug starts with a letter exactly when its cut does. Create: `ProgressionEditorModal` derives it only for a new entry the author has not typed an id for; an edit never moves it. Folds.
- §4 says the non-folding sites turn "Éloïse" into `loise`; the old code gives `lo-se` (each accented letter is its own run), and `lo_se` for the custom-tool slug.
- Identity folds moved to `foldName` (`toLocaleLowerCase` → NFC, trim, `toLowerCase`): `normalizeAtlasAliases`, `normalizeDisguiseAliases`, `disguises/item-mutations.ts` `cleanOutfit` (through `foldItemName`, already imported there), and the `fold` helpers of `atlas-alias-input.tsx`, `atlas-entry-editor.tsx`, `disguise-outfit-field.tsx` and `ChatConceptsNamed.tsx`. `disguise-name-check.ts` defined and exported its own `foldName`; it now imports the helper, and `DisguiseDialog.tsx` (which imported it from there for its search filter) imports it from `lib/utils/fold-name`. Behaviour: these no longer depend on the locale, and two Unicode spellings of one accented letter (NFC and NFD) count as one name. Row 7b now finds only the four search-matching files of §5.7 and `lib/slash-commands/ranking.ts` (outside scope, §3).
- Left: `lib/research/text.ts` has a private `foldName` (NFKD, accents stripped) for name search in the research scope and conversation lookups; it is a search fold, not identity, and keeps its name. Phase 11's `name-fold` gate does not see it (no `toLocaleLowerCase`).
- Tests: `__tests__/unit/lib/utils/slug.test.ts` checks each of the nine sites against a verbatim copy of its old code over hand-picked ASCII edges and 3,000 fixed pseudo-random ASCII strings (cut boundaries, leading digits, separators, apostrophes), "Éloïse" → `eloise` at the eight folding sites and the wardrobe slug's old output on accented and compatibility-form titles, an all-CJK title → each site's fallback (`''` for the custom-tool slug, which has none; `provider--` for the provider card, which never trims), and the helper's options. `__tests__/unit/lib/utils/fold-name.test.ts`: trim and case, NFC, accents kept, no locale, `foldItemName === foldName`, and the alias lists, the alias and outfit fields and the disguise name check on an NFD spelling. No existing test changed: none pinned a non-ASCII input at a site whose output changed (`tool-draft.test.ts`'s em dash and the themes tests' "Café" give the same output as before).
- Help: `post-office.md`, `brahma-console.md`, `character-progressions.md`, `pascals-workbench.md`. Rules: the slug and fold parts of "Shared helpers (`lib/utils/`)" in `platform.md`.

### Phase 10 (S11.P10), 2026-12-07

- `getErrorMessage` (`lib/error-utils.ts`, name kept) reads the string `message` of any non-Error object before falling back to `String(value)`; an empty `message` is returned as it is, like an `Error`'s. `String(value)` is now inside a `try`: an object with no prototype (`Object.create(null)`) used to throw out of the error handler, and gives the fallback. `toError(error)` sits beside it: the `Error` itself, else `new Error(getErrorMessage(error))` (no `cause`, as §5.3 writes it).
- The tree had the seven private copies §4 lists, at the lines it gives (`safe-query.ts` is under `lib/database/repositories/`, `database-protection.ts` under `lib/database/backends/sqlite/`). Each, deleted, and what replaces it:
  - `database-protection.ts` `errorMessage` (five log fields) → `getErrorMessage(error)`.
  - `safe-query.ts` `extractErrorMessage` (exported) → `getErrorMessage(error)` in `safe-query.ts`, `base.repository.ts`, `help-doc-chunks.repository.ts` and `dedicated-db.repository.ts` (four log fields and three `verifyStructure` problem strings).
  - `process-lifecycle.ts` `errorMessage` (four log fields, the unhandled-rejection `reason` among them) → `getErrorMessage`. The inline `reason instanceof Error ? …` beside it at the rejection handler is the codemod's.
  - `tools/handlers/self-inventory/helpers.ts` `getErrorMessage` (no fallback) → the door, imported from `@/lib/error-utils` in `builders.ts`, `holdings.ts` and `self-inventory-handler.ts`.
  - `files/recursive-watcher.ts` `errorMessage` (five log fields) → `getErrorMessage(err)`.
  - `provider-failover.service.ts` `messageOf` (the route trail and the log, six sites) → `getErrorMessage`.
  - `hooks/usePersistentState.ts` `errorMessage` (two `console.warn` fields) → `getErrorMessage`.
  - `dangerous-content/refusal.ts` `messageOf` → `getErrorMessage(error, '')` at its two sites. `inventory-handler-shared.ts` `errorMessageOf` keeps its `InventoryRefusal` branch and returns `getErrorMessage(error, fallback)` for the rest.
- Behaviour, at those sites only: a thrown `null` or `undefined` reads "Unknown error" instead of `null` / `undefined` (the refusal classifier: `''` as before); a plain object reads its `message`, or "Unknown error", instead of `[object Object]`; the inventory tools' tool result and info log now carry a thrown string, a plain object's `message`, or a number's text instead of their literal ("Failed to equip", "unknown", …). One change is not only text: the refusal classifier used to read a thrown number, boolean, array or object with its own `toString` (and no `message`) as `''`, and now reads its `String` text, which step 4 (refusal wording in the error text) matches against. A provider SDK never throws one, so no verdict is known to move; §5.3's list did not name it.
- `sleepSync` is the `Atomics.wait` form; zero, a negative `ms` or `NaN` returns at once (the busy loop did the same). `instance-lock.ts` keeps its copy (spec 3).
- `validateFolderPath` refuses a path only when a segment split on `/` or `\` is exactly `..`. §4 says a folder named `Hmm..` is refused; it never reaches the check: the one caller (`normalizeAndValidateFolderPath`, `app/api/v1/files/shared.ts`) runs `normalizeFolderPath` first, which deletes every `..` substring, so `Notes/Hmm..` is stored as `/Notes/Hmm/` and `a/b..c` as `/a/bc/`. That mangling is outside this row and is unchanged; the fix here is to the validator alone.
- Left: `useSSEStreaming.ts` has a component `extractErrorMessage` (reads an `error` field before `message`, `err.name` for an empty message); it is one of §3's component wrappers, owned by the API contract spec.
- Tests: `__tests__/unit/lib/error-utils.test.ts` gains a plain object with a string `message` (and an empty one, one beside a custom `toString`, a cross-realm Error shape, a non-string `message`), plain objects without one (default, custom and empty fallbacks, a null-prototype object), a caught `null`, `undefined` and string, and `toError` (an Error returned as it is, a string, a plain object with and without `message`, `null`, `undefined`, a number). New `__tests__/unit/lib/utils/sleep.test.ts` (node environment): `sleepSync(50)` takes at least 50 ms, `sleepSync(200)` uses under a quarter of its wall time in CPU (a busy loop uses about all of it), and zero, negative and `NaN` return at once. New `__tests__/unit/lib/files/validate-folder-path.test.ts`: `a/b..c`, `Notes/Hmm..`, `v1..v2`, `...` and `..hidden` pass; a `..` segment fails with `/` or `\` separators. No existing test changed: none pinned the old text for a null, undefined or plain-object throw at a moved site.
- `lib/error-utils.ts` is compiled into the CLI's theme engine, so `packages/quilltap/lib/theme-engine.generated.js` is regenerated (`npm run build:cli-theme-engine`; lint fails while it is stale).
- Rules: the error-door and small-items part of "Shared helpers (`lib/utils/`)" in `platform.md`, and the README bullet.

### Phase 11 (S11.P11), 2026-12-07

- `__tests__/unit/lib/utils/utility-chokepoints.test.ts`, on the shared walker over `lib app components hooks instrumentation.ts first-startup`, tests left out, comments stripped. `lib/char-insert/`, `lib/slash-commands/`, `lib/smart-typography/` and `lib/punctuation-lint/` are not scanned: they may not import `@/lib/*` (§3). A strict block fails on a match outside the door's own file and its `allowed` files, and on an allowed file that no longer matches. A tolerant block's per-file baseline is a literal in the test and must equal the tree (gates spec, settled 9). Each failure names the door and `platform.md`'s "Shared helpers" section. Each block also checks its pattern against lines it must catch and lines it must let through.
- The blocks, with mode and size (allowances and baseline entries carry their reason in the test):

  | Block | Pattern | Mode | Allowed / baseline |
  |---|---|---|---|
  | `title-sort` | `\.\w*(name\|title\|label)\w*` field (any case), optionally `.toLowerCase()` / `.toLocaleLowerCase()` / `.trim()`, then `.localeCompare(` | strict | 18 files: §5.1's table (`model` 12, `canonical` 2, `path` 3, `vocabulary` 1) |
  | `keyed-lock` | row 2a's two patterns | strict | 0 |
  | `single-flight` | a `Map<…, Promise<…>>` at module level, as a class field, or in a `processSingleton` | strict | 3: `vector-store.ts`, `export-png.ts`, `logging/transports/file.ts` |
  | `cache` | `.keys().next().value` | strict | 0 |
  | `cache-ttl` | a module-level `*_TTL_*` constant the file uses other than as `ttlMs:` | tolerant | 17 in 12 files |
  | `atomic-write` | row 5's direct JSON write | tolerant | 6 in 5 files (§5.5's reasons) |
  | `atomic-write-temp` | a `.tmp` / `.qtwrite` string, or `DISK_TEMP_SUFFIX` | strict | 4: `sync/types.ts`, `apply-disk.ts`, `walk-disk.ts`, `instance-lock.ts` |
  | `truncate` | row 4, and a function named `clip`, `cut` or `truncate*` whose body has `slice(0,` / `substring(0,` | tolerant | 12 in 8 files; 2 allowed |
  | `safe-json` | row 6a | tolerant | 29 in 25 files |
  | `llm-json` | `stripCodeFences`, `repairTruncatedJson`, `escapeControlCharsInStrings`, a `'jsonrepair'` specifier | strict | 0 |
  | `slug` | row 7a | strict | 0 |
  | `name-fold` | `.toLocaleLowerCase(`, and a private `foldName` | strict | 5: the four search folds of §5.7 and `lib/research/text.ts` |
  | `sleep` | row 8, and `function sleepSync` | strict | 1: `instance-lock.ts` |
  | `ip-classifier` | a `parseIPv4` / `parseIPv6` / `normalizeHost` / `isNonPublicAddress` definition | strict | 0 |
  | `error-message` | row 3's loose form and row 3b | tolerant | 1,666 in 669 files |
  | `singleton-names` | a literal name given to two of `createKeyedLock` / `createSingleFlight` / `createCache` / `processSingleton`, compared as the key each stores under | strict | 0 |

- Departures from §7, each because the pattern as written would miss sites §9 says exist or catch what is not a copy:
  - `keyed-lock` is two blocks: `keyed-lock` (the tail patterns) and `single-flight` (the map of promises). A `Map<…, Promise<…>>` local to one call is a memo for that call (eleven, in nine files, such as `dynamic-backgrounds/compose.ts`'s `bytes`) and is not caught.
  - `cache` is two blocks: `cache` (strict) and `cache-ttl` (tolerant). The TTL name must have `TTL` as its own `_` segment, because `\w*TTL\w*` matches `SETTLE`. A constant handed to `createCache` as `ttlMs` is not counted, which takes the gatekeeper off §1's 13-file list (moved in Phase 4).
  - `atomic-write` is two blocks: the JSON writes (tolerant, §5.5's five reasons) and the temporary names (strict). `apply-disk.ts` and `walk-disk.ts` name `DISK_TEMP_SUFFIX` too (one passes it as `tempSuffix`, the other skips a stray file), so they are allowed beside `sync/types.ts`.
  - `title-sort` widened as Phase 2 asked. It found one more site, `components/document-browser/DocumentStoreBrowser.tsx` (a store's file names, allowed as `path`, as the folder browser is). `lib/inventory/{prompt-section,image-description}.ts`, which Phase 2 said to add "if its pattern widens", do not match the widened pattern and are not listed.
  - `error-message` takes whitespace and line breaks between tokens, and `this` or a property chain (`result.error`, `res?.error`) as the subject: 1,666 sites, against 1,659 for the single-line identifier form.
  - `name-fold` also catches a private `foldName` (Phase 9's note), and `toLocaleLowerCase` with a locale argument.
  - `truncate`'s named-function pattern found four functions §9 does not list. Allowed: `truncateToTokenLimit` (`tokens/token-counter.ts`, its own word-boundary rule after the `truncateText` cut, Phase 6) and `truncateAtForeignSpeaker` (`llm/message-formatter.ts`, a cut at a matched speaker tag, not at a length). On the baseline, to be decided: `cutAtlasEntryBlock` (`lib/atlas/prompt-section.ts`, a word-boundary `slice(0, n)` inside a token-fit loop) and `truncateForAnnouncement` (`lib/services/librarian-notifications/writer.ts`, a bare `kept.slice(0, ANNOUNCEMENT_MAX_CHARS)` before a `… [truncated …]` note). Both cut text a model reads without surrogate safety, which Phase 6's list missed.
  - Not widened: `slug` keeps row 7a. Four slug-like sanitizers with other character classes (`/[^a-z0-9-]/g`, `/[^a-z0-9_-]/g`, `/[^a-z0-9]/g`) in `ConsoleContextDialog.tsx`, `BuilderForm.tsx`, `title-verdict.ts` and `tool-presets.ts` are not caught; whether they are copies of `slugify` is not settled here.
- `scripts/codemods/error-message.ts` (tsx, TypeScript's parser): rewrites the three spellings of §5.3 for an identifier, `this` or a property chain (a `'Unknown error'` literal becomes the default), adds only the names used to the file's `error-utils` import or adds `import { … } from '@/lib/error-utils'` after the last import, skips a file that defines its own `getErrorMessage` (the door among them), leaves the logger form in a file that defines its own `toError`, skips tests and mocks, and reports every other `instanceof Error` conditional as left for hand. `--dry-run` writes nothing; arguments are directories or files. Tested by `__tests__/unit/scripts/error-message-codemod.test.ts` on source strings and a temporary directory (each rewrite, a split and chained form, the import add and merge, the skip rule, an already-converted file, idempotence, tests and mocks left alone). Not run on the tree. Run on a scratch copy of the five batches' directories, it rewrote 1,653 of the 1,666 sites (1,125 `String`, 228 literal, 300 logger) in 662 files, left 66 other `instanceof Error` conditionals (13 of them `.message` forms the gate counts), and the copy passed `tsc`; a second run changed nothing.
- The batches are runbook row S11.P12 ("The error-message codemod, batches 12a to 12e"). `tsconfig.tests.json` already includes `scripts/**/*.ts`; both new files type-check clean.

### Phase 12 (S11.P12)

- **12a, 2026-12-11.** The codemod on `lib/database`, `lib/startup`, `lib/backup`, `lib/import`, `lib/export`, on the tip of `main` (2a6074c99): 286 rewrites in 79 files (283 `String`, 0 literal, 3 logger), against §5.3's 298 in 82 (earlier rows had already moved some, S10.P11 among them). Every file it touched left the baseline at 0, so the baseline lost 79 entries (1,537 sites in 654 files → 1,251 in 575). Left for hand, none of them counted by the gate or the 12e rule: seven `e instanceof Error ? e.stack : undefined` and one `lastErr instanceof Error ? lastErr : new Error(…)` (`db-encryption-state.ts`).
- **12b, 2026-12-11.** `lib/services`, `lib/memory`, `lib/tools`, `lib/background-jobs`, on ec785d83e: 328 rewrites in 152 files (249 `String`, 47 literal, 32 logger), against §5.3's 253 in 131 (the move of the Concierge readers and other stage 12 rows reshaped these directories). All 152 left the baseline at 0 (923 sites in 423 files left). Left for hand, none counted: four `.stack` reads, four `e instanceof Error ? e : new Error(…)` wraps, an `.name` read in `core-execution.ts`, and a `` `${error.name}: ${error.message}` `` template in `provider-failover.service.ts`. One test changed, by the owner's word (§8, 2026-12-11): `external-prompt-generator.test.ts`'s non-`Error` case now expects the thrown string, and a new case keeps "Generation failed" for a thrown object with no message. A trial run of the codemod over the rest of the tree, put back afterwards, found the other four such tests (12c, 12d) and the 13 hand sites the 12e rule will flag.
- **12c, 2026-12-11.** The rest of `lib/`, on ee0a5f429: 428 rewrites in 197 files by the codemod (335 `String`, 36 literal, 57 logger), against §5.3's 339 in 169, and the three `String(error ?? …)` forms in `lib/llm/fallback/engine.ts` by hand (`getErrorMessage(error, '')` twice, `getErrorMessage(error, 'unknown error')`). The baseline lost 198 files (492 sites in 225 files left); `lib/files/atomic-write-core.ts`'s entry, which carried a comment, went by hand. `fetch-helpers.test.ts` changed by the owner's word (§8): its thrown-string case expects the string, and a new case keeps "Network error" for a thrown `undefined`.
- **12d, 2026-12-11.** `app/`, `instrumentation.ts`, `first-startup/`, on a6658fae6: 331 rewrites in 134 files by the codemod (108 `String`, 47 literal, 176 logger), 133 files in `app/` and `first-startup/index.ts` (six sites; `instrumentation.ts` had none left), against §5.3's 169 in 57 (the counts in §5.3 were the strict form; the logger form adds most of the difference). Two hand sites with a variable fallback became `getErrorMessage(e, fallback)`: `avatar-rolls/[fileId]/route.ts`'s `respondToError` and `AuroraView.tsx`'s field toggle. `CharacterPage.tsx`'s `error instanceof Error ? 'could not be loaded' : 'could not be found'` is a choice between two sentences, not a copy, and stays. The baseline lost 134 files (159 sites in 91 files left). Four tests changed by the owner's word (§8): the two avatar-roll routes (`route.test.ts`, `[fileId]/route.test.ts`, whose set-avatar case throws `42` and now reads "42"), `recall-replay` and `useRegeneration` expect the thrown value, and each gains or keeps a case with a thrown `undefined` that still gets the fixed message.
- **12e, 2026-12-11.** `components/`, `hooks/`, on 86bbaeb5a: 151 rewrites in 85 files by the codemod (67 `String`, 84 literal), and eight hand sites became `getErrorMessage(e, fallback)` or `getErrorMessage(e)`: `useAgentStreamRun.ts`, `useInventoryItemActions.ts`, `item-tier.ts`, `DraftList.tsx`, `WardrobeBrowser.tsx` (two `describeError`s), `import-from-image-modal.tsx` (a `console.warn` argument) and `useAutonomousRoomAction.ts`. Every entry of the baseline reached 0, so the `error-message` block left `utility-chokepoints.test.ts`, and `scripts/codemods/error-message.ts` and `__tests__/unit/scripts/error-message-codemod.test.ts` were deleted. The ESLint selector of §7 went into the bug-65 block with its message; the block's `files` gained `instrumentation.ts` and `first-startup/**/*.ts` as §7 says, and `hooks/**/*.tsx`, which the block had missed (no such file today). A planted copy in `lib/`, `hooks/` and `first-startup/` each failed lint. `platform.md`'s error rule names the ESLint rule and says its selector must stay in that block. Left as they are, by design: the `instanceof Error` conditionals that read `.stack` or `.name`, wrap in `new Error(…)`, or choose between two sentences (`CharacterPage.tsx`); 53 across the five batches. One test changed under the owner's ruling (§8): `item-tier.test.ts`'s `describeItemRefusal` case expects a thrown string as itself and keeps the fallback for a thrown `undefined`.
