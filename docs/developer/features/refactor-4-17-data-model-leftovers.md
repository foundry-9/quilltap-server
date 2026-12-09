# Refactor 4.17 — Data-model leftovers

**Status:** In progress (Phases 1–3 landed 2026-12-09). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). It removes the second copy of the chat schema, the unread `context-summary` message rows, four never-read fields and the unused authentication columns on `users`, gives a subprompt an identity that survives a file rename, makes the project roster default agree with itself, corrects three DDL.md statements, and takes `userId` out of the one-user data model in four phases. It fixes no filed issue: the two defect candidates in its slice (a character's default roleplay template, a renamed subprompt) were judged not bugs and are handled here as cleanups.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

Each item below is small and independent. Together they are the places where the data model still carries something nothing uses, or says one thing in two places.

**The chat schema is typed twice.** `lib/schemas/chat.types.ts` (1,810 lines) declares `ChatMetadataSchema` (`:978-1454`) and `ChatMetadataBaseSchema` (`:1459-1780`). Compared field by field on 2026-12-07 (each field's `z.toJSONSchema` output, input side): 113 keys each, no key in one and not the other, no field that differs. Both build `participants` from the same `ChatParticipantBaseSchema` object. The only difference is a `.refine` requiring at least one participant. Every new chat column is therefore written twice, and the longer copy carries the doc comments while the shorter one says "See ChatMetadataSchema". One level down, `ChatParticipantSchema` (`:837-889`) and `ChatParticipantBaseSchema` (`:894-919`) have the same 19 fields and no difference; the full one adds a `.refine(characterId != null)` that cannot fail, since `characterId` is a required UUID. Two legacy schemas have no importer outside `lib/schemas/`: `ChatMetadataLegacySchema` (`chat.types.ts:1792-1810`) and `BinaryIndexEntrySchema` (`lib/schemas/file.types.ts:141-163`); `lib/schemas/types.ts` only re-exports them.

**One summary fold writes a row nobody reads.** `generateContextSummary` (`lib/chat/context-summary.ts`, run by the `CONTEXT_SUMMARY` job handler in the forked child) writes the fold to `chats.contextSummary`, posts the Librarian whisper the user sees, and also adds a `type: 'context-summary'` row to `chat_messages` with the full summary text in its compressed `context` column (`:527-533`). A search of `lib/`, `app/`, `components/`, `hooks/` and `packages/quilltap/` finds no reader of that row: every transcript walk keeps `type === 'message'`, the backup (`lib/backup/backup-service.ts`, "Filter to only include message events") and the `.qtap` writer (`lib/export/ndjson-writer.ts`, `if (event.type !== 'message') continue`) both drop it, and `countVisibleMessages` ignores it. The rows only grow the main database: one per fold per chat, never deleted. V4test holds 1.

**Four fields are stored and never read.**

| Field | Where it lives | Readers | Writers |
|---|---|---|---|
| `characters.defaultRoleplayTemplateId` | column; `CharacterRowSchema` (`character.types.ts:147`); the strict update and create API (`lib/characters/api-schemas.ts:70`) | none. Chat creation resolves the template as request, then project, then instance (`lib/chat/opening/defaults.ts:136-138`). No UI since 2.7.0. | the API; `archive-service.ts` and `ai-import.service.ts` write `null`; `ID_FIELDS` remaps it (`lib/backup/id-fields.ts:147`); `rekey-built-in-roleplay-templates-v1` rewrites it |
| `chats.showSystemEventsOverride` | column; both chat schemas (`chat.types.ts:1125`, `:1576`) | none (grep of `lib/`, `app/`, `components/`, `hooks/`) | none found; 0 of 157 chats on V4test have it set |
| `projects.storyBackgroundsEnabled` | `properties.json`; `ProjectPropertiesSchema` (`project.types.ts:123`), managed-field list (`:217`) | none on the server; `app/prospero/[id]/types.ts:102` declares it, nothing renders it. The Salon's `storyBackgroundsEnabled` prop comes from chat settings, not the project. | none found |
| `users.emailVerified`, `passwordHash`, `totp`, `backupCodes`, `totpAttempts`, `trustedDevices` | columns (all six present on V4test); `UserSchema` declares the first two (`lib/schemas/auth.types.ts:29-30`) | none. There is no login. `remove-auth-tables-v1` (2.8.0) left them in place because SQLite could not drop columns easily then. | `lib/auth/single-user.ts:97` writes `passwordHash: null`; `scripts/migrate-to-single-user.ts` (a 2.8.0 upgrade script) inserts two of them |

**A subprompt's identity is its file name.** `lib/subprompts/subprompts.ts` derives a subprompt's id from its file name (`idFromRelativePath`), and a chat seat stores those ids in `participants[].selectedSubpromptIds`. `resolveSelectedSubprompts` drops an id that matches no file, with a debug log. Renaming `Subprompts/terse.md` to `be-terse.md` in the Scriptorium, or by a character's `doc_move_file`, therefore unticks the subprompt in every chat that used it, with no message. `help/character-subprompts.md` documents the file name as the identity, so this is the designed behaviour; it is still the only per-character Markdown collection whose identity does not survive a rename. System prompts (`Prompts/`) and scenarios (`Scenarios/`) carry a frontmatter `id:` with a path-derived fallback, and `separateDuplicateItemIds` (`lib/characters/vault/parsers.ts`) settles two files claiming one id.

**The project roster default disagrees with itself.** `ProjectPropertiesSchema` defaults `allowAnyCharacter` to `false` (`project.types.ts:64`); the repository's create (`projects.repository.ts:59`, `?? true`) and the create API (`lib/api/contract/schemas/projects.ts`, `createProjectSchema`, `.prefault(true)`) default it to `true`, and `help/project-characters.md` says new projects start open. Every project made through the repository has the key written, so the schema default is reached only by a `properties.json` that lacks the key (hand-edited in the Scriptorium, or written by something outside the repository), which then reads as a closed roster.

**A deprecated loader can only find nothing.** `lib/prompts/sample-prompts-loader.ts` (96 lines, `@deprecated`) is the fallback `PromptTemplatesRepository._doSeedSamplePrompts` uses when the system-prompt plugin registry is empty. It reads `<cwd>/prompts/`, a directory that was deleted in 1c364804d (the commit that added the `SYSTEM_PROMPT` plugin capability); it logs a warning and returns `[]`.

**DDL.md is wrong in three places.** `log_entries` is documented under "Main Database Schema" (`DDL.md:2113`) although it lives in the LLM-logs database (`log-entries.repository.ts`; the overview table at the top of DDL.md is right). `terminal_sessions` (`DDL.md:1066`) says nothing about backups; it is in neither the logical backup nor the `.qtap` export, and its transcripts under `logs/terminals/` are in neither. The `characters` block still lists `"scenario" TEXT` as a deprecated column; `drop-character-scenario-column-v1` (4.6.0) dropped it, and V4test has no such column.

**`userId` in a one-user data model.** Seventeen tables carry a `userId` column: `api_keys`, `background_jobs`, `characters`, `chat_settings`, `chats`, `connection_profiles`, `embedding_profiles`, `embedding_status`, `files`, `folders`, `image_profiles`, `plugin_configs`, `prompt_templates`, `roleplay_templates`, `tags`, `tfidf_vocabularies` (main database) and `llm_logs` (LLM-logs database). All are `NOT NULL` with no default except the two template tables, where `NULL` marks a built-in. Four unique keys include it: `connection_profiles (userId, lower(trim(name)))`, `tags (userId, nameLower)`, `plugin_configs (userId, pluginName)`, `folders (userId, projectId, path)`, plus `chat_settings (userId)`.

Code still decides by it, through two mechanisms that do not agree:

- **The scoped-repository layer**, `lib/repositories/user-scoped.ts` (392 lines). `getUserRepositories(userId)` returns wrappers whose `findAll` is `findByUserId(userId)` and whose `findById` returns `null` when `item.userId !== userId`. Measured on 2026-12-07: 50 call sites in 17 files outside tests (12 in `lib/export`, 8 in `lib/backup`, 7 in `lib/characters/archive-service.ts`, 7 in `lib/tools`, 6 in `app/api`, 5 in `lib/services/auto-configure.service.ts`, 2 in `lib/import`, 2 in `lib/api-keys`, 1 in `lib/system-tools`), 44 in tests, the `UserScopedRepositoryContainer` type imported by ten more files under `lib/import/quilltap-import/`, a re-export from `lib/repositories/factory.ts`, and a mock in `jest.setup.ts`. It also keeps a module-level cache (`userRepoCache`).
- **Explicit `findByUserId(user.id)` and other `userId`-taking repository methods.** 223 `findByUserId(` lines outside tests (81 of them `chatSettings`, which [the settings spec](refactor-4-17-settings-and-inheritance.md) replaces), and 32 repository methods with a `userId: string` parameter across 12 repository files. The API middleware hands routes the unscoped `getRepositories()` (`lib/api/middleware/context.ts`), so a list built with `findByUserId(user.id)` hides a row whose `userId` is some other id while `findById` on the same row finds it.

So a row carrying a retired user id is missing from lists, exports, backups and a replace-mode restore's delete pass, but reachable by id from routes and jobs. `UsersRepository.migrateUserId` re-homes only 8 of the tables when a legacy user is folded into the single user. On V4test every owner column holds the single user's id (`ffffffff-ffff-ffff-ffff-ffffffffffff`) or, for built-in templates, `NULL`; no instance with retired-id rows was available to measure.

## 2. Goal

- One chat schema: `ChatMetadataBaseSchema` declares each field once; `ChatMetadataSchema` is that object refined; `ChatParticipantSchema` is `ChatParticipantBaseSchema`. The two legacy schemas are gone.
- No `context-summary` rows: nothing writes them, the existing ones are deleted, and an old file that carries one is skipped on import and restore.
- The four dead fields and the six `users` authentication columns are gone from the schemas, the API, DDL.md, the export schema and, where they are columns, the database.
- A subprompt is identified by a frontmatter `id`, with the file name as fallback, so a renamed file stays selected.
- `allowAnyCharacter` has one default, `true`, in one place.
- The sample-prompts loader is deleted; DDL.md is right about `log_entries`, `terminal_sessions` and `characters.scenario`.
- No code reads or filters by `userId`. `getUserRepositories` and `lib/repositories/user-scoped.ts` are gone; `findByUserId(userId)` is `findAll()`; `userId` is not a field of any Zod schema; the columns stay physically and are filled with the single user's id at insert. Every row an instance holds is visible through every door.

## 3. Non-goals

- Folding `chat_settings` into `instance_settings`, its two deprecated columns and its `userId`: [the settings spec](refactor-4-17-settings-and-inheritance.md). This spec's Phase 9 waits for that spec's Phase 3 (the fold).
- The `files` and `folders` tables, file identity and the folder table's retirement: [the file-identity spec](refactor-4-17-file-identity-and-library.md). This spec removes only the `userId` field from `FileEntrySchema` and, if the table still exists, `FolderSchema`.
- Profiles and their name rules: [the profile-kernel spec](refactor-4-17-profile-kernel.md).
- `chats show` hiding bookkeeping rows in the CLI: [the CLI spec](refactor-4-17-cli-surface.md). After Phase 4 there are no `context-summary` rows to hide.
- Projects and groups stay two tables (settled). Their **membership storage also stays as it is**: a project's roster in its `properties.json`, a group's members in `group_character_members`. `ProjectsRepository.findByCharacterId` loads every project and filters in memory, which is cheap at the project counts an instance has, and nothing in this set depends on a shared membership table. Unifying it would be a migration over every project store for no user-visible change.
- The `CONTEXT_SUMMARY` and `TITLE_GENERATION` system-event rows (usage bubbles) stay: they are a display choice.
- `prompt_templates` stays a table: it is the user's snippet library and travels in exports.
- People, item families, chat ledgers, message kinds, `chats.state` vs `chats.sceneState`, knowledge stores and placeholder syntaxes were examined and are left as they are; their differences are essential.
- Removing the `userId` columns physically. Dropping a column that a unique key names needs a table rebuild, and `chats` (119 columns, FTS triggers on its messages) is not worth rebuilding for this.

## 4. Known state

**Verified** (read in the code, or run, on 2026-12-07):

- The two chat-metadata schemas and the two participant schemas are identical field for field: run with `npx tsx` comparing `z.toJSONSchema` per field (113/113 and 19/19, no difference). Both `participants` arrays use the same `ChatParticipantBaseSchema` object. In Zod 4 a refined object keeps `.shape`, which `__tests__/unit/lib/backup/id-fields-guard.test.ts` reads from `ChatMetadataSchema`.
- `ChatMetadataLegacySchema` and `BinaryIndexEntrySchema` have no importer outside `lib/schemas/` (grep of the tree).
- `context-summary` rows: one writer (`context-summary.ts`), no reader, and neither backup nor export carries them (read). Their text is in `chat_messages.context`, one of the four compressed columns registered in `lib/database/manager.ts`; the CLI's `db message` decodes `context` among its columns (`packages/quilltap/lib/db-commands.js:570`). V4test: 1 row.
- `defaultRoleplayTemplateId` on characters: no reader (grep). `updateCharacterSchema` and `createCharacterSchema` are `.strict()`. `rekey-built-in-roleplay-templates-v1` checks the column exists before writing it. No index or trigger names it, `showSystemEventsOverride`, or any of the six `users` columns (V4test `sqlite_master`; the only triggers are the three `chat_messages_fts_*`).
- `showSystemEventsOverride` and `projects.storyBackgroundsEnabled`: no reader (grep).
- The `prompts/` directory is absent and was deleted in 1c364804d; `sample-prompts-loader.ts` has one importer, `prompt-templates.repository.ts`, and is on the allowlist of `__tests__/unit/lib/fs-boundary-chokepoint.test.ts`.
- `characters.scenario` is absent on V4test (`pragma_table_info`); DDL.md lists it.
- `terminal_sessions` is not in `backup-service.ts` or `ndjson-writer.ts`; `ID_FIELDS` maps `chats.activeTerminalSessionId` with `onMissing: 'null'`; `useTerminalMode` (`app/salon/[id]/hooks/useTerminalMode.ts`) falls back to normal mode and clears the id when the bound session is not live.
- The `userId` counts in §1 (grep outside `__tests__/`), the column list and nullability (DDL.md), and V4test's owner values (read-only `quilltap db` queries on the main and LLM-logs databases).
- Import strips `userId` from chats before create (`import-entities.ts`); restore strips it from chats and `files` rows, and new-account restore overwrites it with the target id (`lib/backup/restore/uuid-remap.ts`, four sites). The export writer drops it from `files` and `plugin_configs` records and filters user templates by `template.userId === userId`. `public/schemas/qtap-export.schema.json` lists `userId` as required on six definitions (characters, chats, the three profile kinds, tags).
- Migrations may import `@/lib` helpers (49 do); `add-connection-profile-unique-name-index-v1` uses `makeUniqueProfileName` from `lib/llm/connection-profile-names.ts`. `ALTER TABLE … DROP COLUMN` has precedent (`drop-chat-concierge-override-v1`).

**Traced, not reproduced** (each gets a failing test before its fix, and is struck from this spec if the test passes on `HEAD`):

- T-a. A row whose `userId` is not the single user's is absent from `characters.findByUserId(SINGLE_USER_ID)` and from a scoped `findById`, and present in `getRepositories().characters.findById`. (Phase 7.)
- T-b. A `properties.json` without `allowAnyCharacter` hydrates as a closed roster: `projectRosterAdmits` refuses a character not on the roster. Whether the next property write persists the `false` was not checked. (Phase 3.)
- T-c. A chat seat that selects `terse` loses it when `Subprompts/terse.md` is renamed: `resolveSelectedSubprompts` returns nothing for it. (Phase 6; the test is written against the new behaviour and fails on `HEAD`.)

## 5. Design

### 5.1 One chat schema

In `chat.types.ts`, the object body of today's `ChatMetadataSchema` (the copy with the full doc comments) becomes `ChatMetadataBaseSchema = z.object({ … })`, and `ChatMetadataSchema = ChatMetadataBaseSchema.refine((d) => d.participants.length > 0, { error: 'Chat must have at least one participant' })`. Comments in the short copy that say "See ChatMetadataSchema" are dropped; any fact the short copy states that the long one lacks is moved in. Likewise `ChatParticipantBaseSchema` takes the long participant copy's body and comments, and `ChatParticipantSchema = ChatParticipantBaseSchema` (the impossible refine goes; both type names stay, as many files import them). `ChatMetadataLegacySchema`, `ChatMetadataLegacy`, `BinaryIndexEntrySchema` and `BinaryIndexEntry` are deleted with their `types.ts` re-exports. About 380 lines go.

Guard: `__tests__/unit/lib/schemas/chat-metadata-single-shape.test.ts` asserts `ChatMetadataSchema.shape === ChatMetadataBaseSchema.shape` (the same object), that `ChatParticipantSchema === ChatParticipantBaseSchema`, and that `ChatMetadataSchema` refuses an empty `participants`. A second declaration cannot pass the first assertion.

### 5.2 No `context-summary` rows

- `generateContextSummary` stops building and adding `summaryEvent`. Its writer runs in the job child, where writes are buffered; removing one buffered write changes nothing else in the fold.
- `ContextSummaryEventSchema` and the `ContextSummaryEvent` type leave `chat.types.ts`, the `ChatEventSchema` union and `types.ts`. `ChatMessageRowSchema` (`chats-messages.ops.ts`) loses `context`; `lib/database/manager.ts` stops registering `context` as compressed. The physical column stays, empty.
- Migration `delete-context-summary-rows-v1` (main database): `shouldRun` is true when `chat_messages` exists and `SELECT 1 FROM chat_messages WHERE type = 'context-summary' LIMIT 1` finds a row; `run` counts, then deletes them in one statement inside a transaction. The FTS delete trigger keeps the search index in step. One statement, no loop, so no `reportProgress`. Pretty label, for example: "Clearing away summaries nobody ever read". `introducedInVersion: '4.17.0'`.
- Import (`addImportedMessages`, and `remintChatMessageIds` before it) and restore (step 7 of `restore.ts`) skip a message whose `type` is `'context-summary'` through one predicate, `isRetiredChatEventType(type)` in `lib/schemas/chat.types.ts`, with a debug log of the count. Today's backup and export never write such rows, so this only matters for files from versions that did. No export-schema change: `MessageEvent` already allows only `type: 'message'`.
- CLI: `db message` drops `context` from the columns it decodes.

### 5.3 Dead fields and columns

One phase, three migrations, each item independent:

| Field | Schema and code | Database | Import, restore, export |
|---|---|---|---|
| `characters.defaultRoleplayTemplateId` | out of `CharacterRowSchema`, `CharacterWritableSchema`'s extension, `archive-service.ts`, `ai-import.service.ts`, `ID_FIELDS`, test factories | `drop-character-default-roleplay-template-v1`: `ALTER TABLE "characters" DROP COLUMN "defaultRoleplayTemplateId"` when the column exists; `dependsOn: ['rekey-built-in-roleplay-templates-v1']`. Label: "Retiring a character's template preference that nobody consulted" | Old bundles and backups carry it; the schema parse strips it, so import and restore ignore it. The export stops carrying it because rows no longer have it. The export schema never listed it for characters. The API answers 400 naming the key (the schemas are strict). |
| `chats.showSystemEventsOverride` | out of the chat schema | `drop-chat-show-system-events-override-v1`, same shape | ignored on the way in, gone on the way out; not in the export schema |
| `projects.storyBackgroundsEnabled` | out of `ProjectPropertiesSchema`, `PROJECT_STORE_MANAGED_FIELDS`, `app/prospero/[id]/types.ts` | none: a `properties.json` that still has the key parses without it; the key goes at the file's next write | removed from the export schema's project definition (`qtap-export.schema.json:1826`); old bundles' key is stripped |
| `users` authentication columns | `emailVerified`, `passwordHash` out of `UserSchema`; `single-user.ts` stops writing `passwordHash`; `scripts/migrate-to-single-user.ts` deleted (Phase 7's migration supersedes it) | `drop-users-auth-columns-v1`: drops each of the six that exists, `reportProgress` per column. Label: "Clearing the old lock and key from the front hall" | `users` is not in exports or backups |

Each migration is synchronous `ALTER TABLE` on the main database. DDL.md loses the columns and gains a one-line history note per table, as other dropped columns have.

### 5.4 A subprompt's identity

The rule is the vault's item rule, kept to the subprompt's id space (a short name, not a UUID, so existing selections stay valid without a migration):

- **Id.** A subprompt's id is its frontmatter `id` when that is a valid id (`isValidSubpromptId`), else its file name without `.md`. Comparison stays case-insensitive.
- **Written on save.** `composeSubpromptContent(id, title, content)` writes `id:` before `title:`. `createCharacterSubprompt` writes the slug it picked; `updateCharacterSubprompt` writes the id it resolved. The first save after this ships therefore stamps the file's current name, which is exactly the id chats already hold. No backfill migration: a file that is renamed before its next save keeps today's behaviour, and the help page says so.
- **Lookup.** `readCharacterSubprompt`, `updateCharacterSubprompt` and `deleteCharacterSubprompt` find the file by resolved id through the listing, falling back to `Subprompts/<id>.md`; they no longer assume the path. `Subprompt.path` is the file's real path. `fanOutSubpromptChange` is unchanged (it works on ids).
- **Two files, one id** (a copy made in the Scriptorium copies the frontmatter): `separateSubpromptIds(entries)`, beside `separateDuplicateItemIds` and following it. Among the claimants of one id, a file whose own name is that id keeps it; otherwise the first in path order keeps it. Every other claimant takes its file name; if that is also taken, its file name with `-2`, `-3` … (the suffix rule `createCharacterSubprompt` already uses), logged at `warn`. Its next save stamps the id it was given.
- **New-id collisions.** `createCharacterSubprompt` checks the slug against every resolved id, not only file names.

Help: `help/character-subprompts.md` "Where subprompts are stored" says the identity is the `id` in the frontmatter, written when the subprompt is saved, so renaming or moving the file within `Subprompts/` keeps it selected; a file never saved by Quilltap (dropped in by hand) is identified by its file name until it is. The example frontmatter gains `id:`. `docs/developer/API.md` "Character Subprompts" changes "the id is derived from the title" and "the id never changes" to the same rule.

### 5.5 The roster default

`DEFAULT_ALLOW_ANY_CHARACTER = true` in `lib/schemas/project.types.ts`. `ProjectPropertiesSchema` defaults to it, `ProjectsRepository.prepareCreateData` and `createProjectSchema` (`lib/api/contract/schemas/projects.ts`) read it. `true` wins because it is what every create path, the UI and `help/project-characters.md` already give a new project; `false` is reached only through a file that lacks the key, which is the case T-b describes. The behaviour changes only for such a file. No migration, no help change (the help already says "New projects start with it on").

### 5.6 The loader and DDL.md

- Delete `lib/prompts/sample-prompts-loader.ts`. `_doSeedSamplePrompts` keeps only the registry branch; with an empty registry it logs a `warn` that no system-prompt plugin is registered and returns, which is what happens today minus the directory probe. `upsertBuiltInPrompt` loses its `'filesystem'` source. Remove the file from the fs-boundary allowlist and the mock in `prompt-templates-seed-refresh.test.ts`.
- DDL.md: move the `log_entries` section under "LLM Logs Database Schema" unchanged (its retention paragraph belongs to the settings spec's Phase 1, which edits it). Add to `terminal_sessions`: not in logical backups or `.qtap` exports by design, since a session is a live shell; a physical backup of the main database contains the rows; transcripts in `logs/terminals/` are in neither; after a restore, a chat whose `activeTerminalSessionId` names a missing session returns to normal mode the first time the Salon opens it. Remove `"scenario"` from the `characters` block.

### 5.7 `userId` out of the data model

Four phases, ordered so that the only behaviour change comes first and everything after it is provably neutral.

**U1, re-home (Phase 7).** Migration `rehome-retired-user-rows-v1`. For each owner table except `chat_settings` (the settings spec's), `folders` (read by nothing; the file-identity spec retires it) and `users`: set `userId` to `SINGLE_USER_ID` where it is anything else. For the template tables, only rows with `isBuiltIn = 0` (a user template with `NULL` owner is re-homed too: today's `findAllForUser` cannot see it). `llm_logs` is re-homed through `openLlmLogsDbIfPresent` (`migrations/lib/database-utils.ts`). Where a unique key would refuse the update:

- `connection_profiles`: the re-homed row is renamed with `makeUniqueProfileName`, as `add-connection-profile-unique-name-index-v1` does.
- `tags`: the same, writing `name` and `nameLower`.
- `plugin_configs`: when the single user already has a row for that plugin, the retired row is deleted. Every reader looks a config up as `findByUserAndPlugin(SINGLE_USER_ID, name)`, so the deleted row was never read.

The migration reports per-table counts in its result message and one `info` log (table names and counts only), and `reportProgress(i + 1, tables.length, 'tables')` per table. Pretty label: "Bringing stray belongings home to the household". It makes rows visible in lists, exports, backups and a replace-mode restore's delete pass that were previously reachable only by id. That is the one user-visible change of the four phases, and the CHANGELOG says so. `UsersRepository.migrateUserId` gains the missing tables at the same time, so a legacy-user fold leaves nothing behind.

The equivalence test (§7) is committed in the same phase, on the code as it stands before Phase 8.

**U2, no scoped layer (Phase 8).** Delete `lib/repositories/user-scoped.ts`, its re-export and its `jest.setup.ts` mock. The 50 call sites use `getRepositories()`; the ten type importers take `RepositoryContainer`. The wrapper's guarantees move into the base: `UserOwnedBaseRepository` overrides `create` to add `userId: SINGLE_USER_ID` (overwriting any value the data carries, so a backup row cannot bring a retired id back) and `update` to drop `userId` from the patch; `createApiKey` / `updateApiKey` do the same. The wrapper's extra methods map to the base methods they called, still passing `SINGLE_USER_ID` where the base takes it. Scoped `memories.findByCharacterId` returned `[]` for a missing character; every caller has loaded the character first, so the base method is used. Behaviour-neutral after U1.

**U3, no `userId` field (Phase 9, after the settings spec's Phase 3).** `userId` leaves every Zod schema in `lib/schemas/` except `ChatSettingsSchema` (deleted by the settings spec): character, chat, file, folder (if it exists), the three profile kinds, API key, tag, plugin config, background job, embedding-job payloads, embedding status, TF-IDF vocabulary, LLM log, the two templates. `UserOwnedEntity` and `UserOwnedBaseRepository` go; repositories extend `AbstractBaseRepository`. Methods:

| Today | After |
|---|---|
| `findByUserId(userId)`, `findByUserIdOrThrow(userId)` | `findAll()`, `findAllOrThrow()` (characters: `findAll()` hydrates as `findByUserId` did) |
| `findDefault(userId)`, `unsetAllDefaults(userId)`, `findByName(userId, name)` | the same without `userId` |
| `getApiKeysByUserId`, `findApiKeyByIdAndUserId` | `getApiKeys()`, `findApiKeyById(id)` |
| `pluginConfigs.findByUserAndPlugin(userId, name)` | `findByPlugin(name)` |
| LLM-log `findByUserId`, `findStandalone`, `findByType`, `findRecent`, `countByScope`, `countByUserId`, `deleteByUserId`, `cleanupOldLogs`, `getStatsByType` and the other stats | the same without `userId`; `countByUserId` → `count()`, `deleteByUserId` → `deleteAll()` |
| templates `findByUserId`, `findAllForUser`, `findByName(userId, …)` | `findUserCreated()` (`isBuiltIn = false`), `findAll()`, `findUserCreatedByName(name)` |
| `backgroundJobs.countRetryableFailed(userId)`, `files.findByProjectId(userId, projectId)`, `characters.findUserControlled(userId)`, `tags.findByName(userId, name)` | without `userId` |

Because Zod now strips `userId`, the stamp moves down to the insert builders: `SQLiteCollection.insertOne` / `insertMany` and the insert path of `AbstractDedicatedDbRepository` (which writes `llm_logs`) set `userId = SINGLE_USER_ID` on a table registered in `LEGACY_OWNER_COLUMN_TABLES` (`lib/database/legacy-owner-columns.ts`: the 15 `NOT NULL` owner tables, `chat_settings` and `folders` only while they exist) when the table physically has the column (checked once per table with `pragma_table_info`). The template tables are not registered: new user templates get `NULL`, and built-ins are told apart by `isBuiltIn` everywhere. The job child's writes are applied in the parent through the same builders, so they are stamped too. The base `create` / `update` overrides from U2 are deleted.

Export, import, backup, restore:

- Export records stop carrying `userId`. `qtap-export.schema.json` removes it from the six `required` lists and keeps it as an optional property, so older bundles still validate. The writer's template filters become `!isBuiltIn`.
- Import already strips it; the create path stamps.
- Backup rows stop carrying it; a restore of an older backup has it stripped by the parse and stamped at insert. New-account restore's four `userId: targetUserId` overwrites (`uuid-remap.ts`) go.
- DDL.md: each owner table's `userId` line is marked "legacy; filled with the single user's id at insert, never read", and one paragraph under "Notes" states the rule.

**U4, unused parameters (Phase 10).** With the data layer free of it, `userId` parameters that only fed repositories are dead. 699 `userId: string` parameters exist in `lib/` and `app/` today; many feed services that still pass it down. Remove them leaf-first, directory by directory, using `npx tsc --noUnusedParameters` filtered to `userId` to list candidates, until the filtered list is empty. `RestoreOptions.targetUserId`, `deleteUserData(userId)` and the export entry points lose theirs. The request context keeps `user` (the `users` row holds the name and avatar shown as "you"), and job payloads keep `userId` only where a handler still reads it for something other than a repository.

CLI: the in-repo CLI reads no `userId`, `defaultRoleplayTemplateId`, `showSystemEventsOverride` or `context-summary` row (grep of `packages/quilltap/lib` and `bin`). Its changes are the `context` column in `db message` (Phase 4) and the regenerated `migrations.generated.js` after each migration (`npm run build:cli-migrations`).

## 6. Phases

Each phase is one pull request, green and releasable on its own. Phases 1–6 are independent of each other and of the `userId` phases.

1. **One chat schema** (§5.1). Before editing, re-run the field comparison (`z.toJSONSchema` per field over both shapes) on the branch's base and paste the result into the PR; stop if any field differs. Files: `lib/schemas/chat.types.ts`, `file.types.ts`, `types.ts`, the new test. Behaviour-neutral; `npx tsc` and the unit suite are the proof.
2. **The loader and DDL.md** (§5.6). Files: `lib/prompts/sample-prompts-loader.ts` (deleted), `prompt-templates.repository.ts`, `fs-boundary-chokepoint.test.ts`, `prompt-templates-seed-refresh.test.ts`, `docs/developer/DDL.md`. Behaviour-neutral.
3. **The roster default** (§5.5). T-b's test first. Files: `project.types.ts`, `projects.repository.ts`, `lib/api/contract/schemas/projects.ts`. Not behaviour-neutral for a `properties.json` without the key.
4. **No `context-summary` rows** (§5.2). Files: `lib/chat/context-summary.ts`, `chat.types.ts`, `types.ts`, `chats-messages.ops.ts`, `lib/database/manager.ts`, `lib/import/quilltap-import/import-entities.ts`, `message-id-remap.ts`, `lib/backup/restore/restore.ts`, `packages/quilltap/lib/db-commands.js`, the migration, `lib/startup/prettify.ts`, `migrations/scripts/index.ts`, DDL.md (`chat_messages.type` values and the `context` column), test fixtures that build `context-summary` events. **Migration hard stop.** Behaviour-neutral for the user.
5. **Dead fields and columns** (§5.3). Files: `character.types.ts`, `lib/characters/api-schemas.ts`, `archive-service.ts`, `ai-import.service.ts`, `lib/backup/id-fields.ts`, `chat.types.ts`, `project.types.ts`, `app/prospero/[id]/types.ts`, `auth.types.ts`, `lib/auth/single-user.ts`, `qtap-export.schema.json`, three migrations, `prettify.ts`, `index.ts`, DDL.md, `scripts/migrate-to-single-user.ts` (deleted; if the gates spec removed it first, nothing to do), tests that set these fields. **Migration hard stop.** Not behaviour-neutral only for an API caller that sends `defaultRoleplayTemplateId` or `showSystemEventsOverride` (now 400).
6. **Subprompt identity** (§5.4). T-c's test first. Files: `lib/subprompts/subprompts.ts`, the two subprompt routes if they assume the path, `help/character-subprompts.md`, `docs/developer/API.md`. Not behaviour-neutral (the fix).
7. **U1, re-home** (§5.7). T-a's test first. The equivalence test and its snapshot are committed here, generated on the code before this phase's other changes. Files: the migration, `users.repository.ts` (`migrateUserId`), `prettify.ts`, `index.ts`, DDL.md, CHANGELOG. **Migration hard stop.** If the profile-kernel spec adds a unique name index on image or embedding profiles in the same release, its migration `dependsOn` this one. Not behaviour-neutral (re-homed rows become visible).
8. **U2, no scoped layer** (§5.7). Requires Phase 7. Files: `lib/repositories/user-scoped.ts` (deleted), `factory.ts`, `jest.setup.ts`, `base.repository.ts`, `connection-profiles.repository.ts`, the 17 calling files and 10 type importers, their tests; `docs/developer/rules/data-and-jobs.md` gains the rule (§7). Behaviour-neutral: the equivalence snapshot is unchanged.
9. **U3, no `userId` field** (§5.7). Requires Phase 8 and the settings spec's Phase 3. Files: the schemas listed in §5.7, every repository in `lib/database/repositories/` with a `userId` method, `lib/database/backends/sqlite/backend.ts` (`SQLiteCollection`), `dedicated-db.repository.ts`, the new `legacy-owner-columns.ts`, every caller of a renamed method (about 140 `findByUserId` lines plus the other methods), `lib/export/ndjson-writer.ts`, `lib/backup/restore/uuid-remap.ts`, `qtap-export.schema.json`, DDL.md, `data-and-jobs.md` (`findByUserIdOrThrow` becomes `findAllOrThrow` in the strict-enumerator rule). Large but mechanical; split into two PRs (schemas and repositories, then callers) only if review needs it, keeping the tree green between. Behaviour-neutral: the snapshot is unchanged apart from the documented removal of `userId` keys.
10. **U4, unused parameters** (§5.7). Requires Phase 9. Several PRs by directory are fine. Behaviour-neutral.

No phase changes `packages/` contents that publish separately (the CLI publishes at release) or a plugin.

## 7. Tests and gates

- Phase 1: `__tests__/unit/lib/schemas/chat-metadata-single-shape.test.ts` (§5.1).
- Phase 3: `__tests__/unit/lib/projects/roster-default.test.ts`: a `properties.json` without the key hydrates as open; the repository, the API schema and the Zod schema share `DEFAULT_ALLOW_ANY_CHARACTER`.
- Phase 4: `__tests__/unit/migrations/delete-context-summary-rows.test.ts` (rows of other types and the FTS map untouched); a fold test asserting no `context-summary` row is added (`__tests__/unit/lib/chat/context-summary-fold-title.test.ts` already mocks `chats.addMessage`, so the assertion goes there); an import test and a restore test with a bundle carrying a `context-summary` row (skipped, no warning). Grep-test in `__tests__/unit/lib/chat/no-context-summary-rows.test.ts`: no `'context-summary'` literal under `lib/`, `app/`, `components/` outside `isRetiredChatEventType`.
- Phase 5: one migration test per dropped column (column gone; other columns and rows intact; `shouldRun` false on a database without it); an import test with an old character carrying `defaultRoleplayTemplateId` (imported, field absent); an API test that `PUT /api/v1/characters/[id]` with the key answers 400.
- Phase 6: `__tests__/unit/lib/subprompts/subprompt-identity.test.ts`: a renamed file with a frontmatter `id` stays selected (T-c); a file without one falls back to its name; save stamps `id`; two files claiming one id resolve by the rule in §5.4; create avoids a slug that a frontmatter id already holds.
- Phase 7: `__tests__/unit/migrations/rehome-retired-user-rows.test.ts` with a retired id in every covered table, including collisions on `connection_profiles`, `tags` and `plugin_configs`; T-a's test. **The equivalence test**, `__tests__/unit/lib/repositories/single-user-equivalence.integration.test.ts` (real SQLite, built the way the existing `*.integration.test.ts` repository tests build theirs): seed one or more rows per owner table through the repositories for the single user, then record a normalised snapshot (ids and timestamps replaced by ordinals, `userId` keys removed) of every list and lookup the scoped layer and the `userId` methods offer, `findDefault` per profile kind, the template lists, the plugin-config lookup, the LLM-log stats, an everything `.qtap` export stream and a backup's entity counts. A PR in Phases 8–10 that changes this snapshot is not behaviour-neutral and must say why. Run with `npm run test:integration` until the gates spec puts the integration suites into CI.
- Phase 8: grep-test `__tests__/unit/lib/repositories/no-user-scoped-repositories.test.ts`: no `getUserRepositories`, `UserScopedRepositoryContainer` or `user-scoped` import anywhere.
- Phase 9: grep-test `__tests__/unit/lib/schemas/no-owner-field.test.ts`: no `userId` key in any schema under `lib/schemas/` and no `findByUserId` / `ByUserId(` method name under `lib/`; an integration test that inserts one row into each `LEGACY_OWNER_COLUMN_TABLES` table through its repository and reads `userId = SINGLE_USER_ID` back with raw SQL; `id-fields-guard.test.ts` keeps passing.
- `npm run build:cli-migrations` after each migration phase; `npm run lint` fails while it is stale.
- By hand on V4test, after Phases 4, 5 and 7 (start the scratch dev server on V4test, never the owner's): startup shows the new loading-screen labels; `quilltap db --instance V4test "SELECT count(*) FROM chat_messages WHERE type='context-summary'"` answers 0; `pragma_table_info('characters')` and `('users')` lack the dropped columns; the character list, a chat, Settings → Connections and an Everything export look as before. After Phase 6: rename a subprompt file in the Scriptorium after saving it once, and check the chat's picker still ticks it and the next turn's LLM log carries its text.
- CHANGELOG: Phase 4 (rows removed), Phase 5 (fields dropped; API 400), Phase 6 (renamed subprompts stay selected), Phase 7 (rows from a retired user id re-homed and now listed). Help: Phase 6 only.

## 8. Decisions

**Decided by the owner (2026-12-07):**

- Decision 6: chats in the CLI are read now (`chats ls/show/grep/export`, bookkeeping rows hidden). After Phase 4 the `context-summary` rows are not among them.
- Decision 9: profiles stay three tables. The re-home renames a colliding profile within its own table and kind.
- Decision 16: deletes stay permanent. This spec adds no undo; the only rows it deletes are ones nothing reads (`context-summary` rows, a retired duplicate plugin config).

**Settled in this spec:**

1. The subprompt frontmatter `id` is the file's current name, not a new UUID, so every existing selection stays valid with no migration of chats. Before Phase 6.
2. No backfill of subprompt ids: the id is written on create and on the next save. A backfill would rewrite every vault's subprompt files for a rename that is rare. Before Phase 6.
3. `allowAnyCharacter` defaults to `true` everywhere: it is what every create path, the UI and the help already give. Before Phase 3.
4. Project and group membership storage stays as it is (§3): project counts are small and nothing needs a shared table.
5. Dead columns are dropped physically (`DROP COLUMN`), not just unmapped: they are nullable, unindexed and untriggered, and a column left behind invites a later reader. Before Phase 5.
6. An API request that sends a dropped character or chat field answers 400: the schemas are strict, and neither field was documented. Before Phase 5.
7. `chats.showSystemEventsOverride` and `projects.storyBackgroundsEnabled` are dropped here (handed over by the settings spec): neither has a reader. Before Phase 5.
8. The `context` column on `chat_messages` stays physically, unregistered and unwritten: dropping a column on the table that carries the FTS triggers is not worth it. Before Phase 4.
9. Retired-id rows are re-homed, not deleted; on a unique-key collision a profile or tag is renamed and a plugin config is deleted, because the config was never read. Before Phase 7.
10. `chat_settings` and `folders` are left out of the re-home: their owning specs remove them. Before Phase 7.
11. `userId` columns stay physically and are filled at insert from one registry (`LEGACY_OWNER_COLUMN_TABLES`), not by a column default: SQLite cannot add a default to an existing column without rebuilding the table. Before Phase 9.
12. Built-in templates are told apart by `isBuiltIn` alone; new user templates get a `NULL` owner. Before Phase 9.
13. The export schema keeps `userId` as an optional property after removing it from `required`, so files written by earlier versions still validate. Before Phase 9.
14. U3 (Phase 9) waits for the settings spec's fold (its Phase 3), so `ChatSettingsRepository`'s `userId` methods are already gone and the Phase 9 grep-test can be strict; U1 and U2 do not wait. Before Phase 9.
15. Migration ids: `delete-context-summary-rows-v1`, `drop-character-default-roleplay-template-v1`, `drop-chat-show-system-events-override-v1`, `drop-users-auth-columns-v1`, `rehome-retired-user-rows-v1`, all `introducedInVersion: '4.17.0'`, each with a `prettify.ts` label in the house voice. Before the phase that adds each.

## 9. Outcome

**Phase 1, one chat schema (2026-12-09).** Field comparison re-run before editing (`npx tsx`, `z.toJSONSchema` per field, input and output side): chat metadata 113/113 keys, none only in one copy, no field differs; participant 19/19, the same. In `lib/schemas/chat.types.ts`, the long copy's body and comments became `ChatMetadataBaseSchema`; `ChatMetadataSchema = ChatMetadataBaseSchema.refine(participants.length > 0)`; the long participant copy became `ChatParticipantBaseSchema` and `ChatParticipantSchema = ChatParticipantBaseSchema`. The short copies stated nothing the long ones lacked, so no comment moved. `ChatMetadataLegacySchema`, `ChatMetadataLegacy`, `BinaryIndexEntrySchema`, `BinaryIndexEntry` and their `types.ts` re-exports are deleted. About 400 lines went (`chat.types.ts` 1,810 → 1,445). No existing test changed; `npx tsc` clean, `npm run typecheck:tests` at the 1357 baseline.

Departure: §5.1's first guard assertion (`ChatMetadataSchema.shape === ChatMetadataBaseSchema.shape`) cannot hold in Zod 4 (4.6.7): `.refine` clones the schema and the clone carries its own copy of the `.shape` record. The field schemas inside it are the base's own instances. So `chat-metadata-single-shape.test.ts` asserts the same key list and per-field identity (`refined.shape[k] === base.shape[k]` for every key). That still fails on a second declaration: run against `HEAD`'s two copies, 109 of 113 field schemas were separate instances. The other two assertions are as specified, plus a check that the base schema accepts an empty `participants` and the refined one accepts one participant.

**Phase 2, the loader and DDL.md (2026-12-09).** `lib/prompts/sample-prompts-loader.ts` is deleted (and with it `lib/prompts/`). `_doSeedSamplePrompts` keeps only the registry branch: with no registered prompt it logs a `warn` (naming whether the registry was initialized) and returns, and otherwise logs a `debug` count before the upserts and the prune. `upsertBuiltInPrompt` lost its `source` parameter; its two `info` logs still carry `source: 'plugin'`. The loader left the fs-boundary allowlist and the seed-refresh test's mock. DDL.md: `terminal_sessions` gained the backup note, and the `characters` block lost `"scenario"`, with one sentence in the table's intro naming `drop-character-scenario-column-v1` (4.6.0) as other dropped columns have.

Departures. The `log_entries` move had already been made by S3.P7 (6f113e3bd), which put the section under "LLM Logs Database Schema"; nothing was left to move. The `terminal_sessions` note is more exact than §5.6: `ID_FIELDS` clears `activeTerminalSessionId` on import and on a new-account restore, so only a replace-mode restore keeps a dangling id, and `useTerminalMode` clears it only for a chat that was in terminal mode (a chat already in normal mode keeps the harmless id). Two files outside the list in §6 changed because the layering gate requires it: `architecture/layers.json` loses the `prompts` lib entry (the gate fails on an entry that no longer exists) and `architecture/baseline.json` loses the repository's upward import of the loader (the gate fails on a baseline line that no longer occurs). For the same reason the loader's line left the `error-message` baseline in `__tests__/unit/lib/utils/utility-chokepoints.test.ts`, a third test file beyond the two the phase names; it is a ratchet that must match the tree, not a behaviour test.

**Phase 3, the roster default (2026-12-09).** T-b reproduced before the fix: `__tests__/unit/lib/projects/roster-default.test.ts`, run on `HEAD`, failed on a `properties.json` holding only `characterRoster` (`applyProjectStoreOverlayOne` gave `allowAnyCharacter: false`, and `projectRosterAdmits` refused the off-roster character). §4's open question has a yes: on `HEAD` the next write of any project property persisted the `false`. `applyWriteOverlay` (`lib/database/document-store-overlay.ts`) reads the file through `ProjectPropertiesSchema.parse`, which filled the default, and writes the whole parsed bag back; the full-project writer (`writeManagedFields`) parses the same way. The test now covers that write (the next property write stores `true`), confirmed failing with the old default. `DEFAULT_ALLOW_ANY_CHARACTER = true` is in `project.types.ts` (re-exported from `lib/schemas/types.ts`); `ProjectPropertiesSchema`, `ProjectsRepository.prepareCreateData` and `createProjectSchema` read it, and the test checks both the values and that each of the three files states the default only through the constant. The help was already right. No existing test changed: none asserted the closed default for a keyless file (`roster-access.test.ts`'s `mockWorld` defaults its own mocked project to `false`, which is not a properties-file default).

Other places that state a roster default, left as they are: import (`import-entities.ts`) and restore (`restore.ts`) create through the repository, so they take the constant; the UI's create dialogs send no `allowAnyCharacter`, so the API default applies; `cutover-projects-to-store.ts` maps the legacy column with `!!row.allowAnyCharacter`, which turns a missing value into `false`. That is the legacy column's own `DEFAULT 0` (`sqlite-initial-schema.ts`), applied once to pre-cutover rows, and is not this default.
