# Refactor 4.17 — One instance-settings store; one inheritance rule

**Status:** In progress (Phase 1 landed 2026-12-07, Phases 2 to 6 2026-12-09; Phase 7, the drop of `chat_settings`, is held until after a release). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). Folds the `chat_settings` row into `instance_settings` keys behind one reader and one writer, makes the Instance Settings export carry every setting with profiles matched by name, puts every inherited chat setting on one declared ladder, and gives the characters' Log its own retention. Fixes #514.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

**Two stores hold the same kind of setting.** Instance-wide settings live in two places:

| Store | Shape | Holds | Read through |
|---|---|---|---|
| `chat_settings` | one row per `userId`, 37 setting columns plus `id`, `userId`, timestamps and 2 deprecated columns (`uncensoredImageDescriptionProfileId`, `dangerousContentSettings`) | theme, time zone, the Concierge, cheap LLM, composer switches, auto-lock, agent mode, Core whisper, story backgrounds, wardrobe images, token display, context compression, LLM logging, custom tools, dynamic backgrounds … | `ChatSettingsRepository` (`lib/database/repositories/chat-settings.repository.ts`, 341 lines) |
| `instance_settings` | key/value, one JSON value per key | memory (5 keys), `dataRetention`, `taboo`, `webSearch`, `brahmaConsole`, `calliope`, `characterGeneration`, `chatParallelCalls`, `maxConcurrentJobs`, three store pointers, timing state, one-shot flags | 31 typed get/set functions in `lib/instance-settings/index.ts` (597 lines) |

Which store a new setting lands in is chance: 4.14 `dynamicBackgrounds` and 4.15 `timezone` went to the row; 4.16 `characterGeneration`, `chatParallelCalls` and `webSearch` went to keys. The memory settings were moved from the row to keys in 4.4 and 4.10, one at a time.

The row costs code and correctness. The table's `UNIQUE("userId")` lets it keep rows for retired user ids (closed issues #120 and #207), so the repository reads newest-valid-first, repairs refused fields in memory, and serializes writes by hand. Callers reach it 81 times as `chatSettings.findByUserId(userId)` (65 lines under `lib/`, 11 of them in job handlers; 16 under `app/`), 4 times as `findForInstance()` (the schedulers and the memory calendar), and write it 4 times through `updateForUser` (`lib/auth/single-user.ts`, `app/api/v1/settings/chat/route.ts`, `app/api/v1/user/profile/route.ts` twice). `docs/developer/rules/data-and-jobs.md` names `findForInstance()` as the door; most callers do not use it.

**The Instance Settings export leaves most settings behind** (#514). The export type `'instance-settings'` is built from `listPortableInstanceSettings()`, which reads only the key/value table. No export or import code reads or writes `chat_settings`. The help sells the type as "your overall setup, for moving to another instance" (`help/system-import-export.md`). After importing it, a second instance has the memory, taboo and web-search settings but not the time zone, theme, Concierge settings or any other row column. The export also has two smaller faults: portability is "every key not on a deny list", so three one-shot startup flags travel today (`headshoulders_backfill_enqueued_v1`, `shared_wardrobe_moved_to_general_v1`, `wardrobe_folder_migrated_v1`, all present on V4test), and the two profile ids already inside exported keys (`brahmaConsole.inlineConnectionProfileId`, `calliope.connectionProfileId`) are written to the receiving instance unchanged, where they name nothing.

**Inherited chat settings have one ladder each.** A per-chat setting that inherits is resolved by code written for that setting alone. Read and checked:

| Setting | Resolver | Order today |
|---|---|---|
| Agent mode | `resolveAgentModeSetting` (`lib/services/chat-message/agent-mode-resolver.service.ts`) | chat → project → character → instance |
| Answer confirmation | `isAnswerConfirmationActive` + its caller (`answer-confirmation.service.ts`) | chat → project → instance |
| Core whisper | `resolveCoreWhisperConfig` (`lib/services/aurora-notifications/core-whisper.ts`) | chat → character → instance |
| Web search provider | `resolveSearchProvider` (`lib/tools/handlers/web-search-handler.ts`) | chat → project → instance → automatic |
| Lantern image announcements | `isLanternImageAlertEnabled` (`lib/services/lantern-notifications/resolver.ts`) | chat → project → off |
| Story background image profile | `resolveImageProfileForChat` (`lib/image-gen/profile-resolution.ts`) | chat → **instance → project** → instance default |
| Freshness window | `autonomous-room.service.ts` and `autonomous-room-schedule-tick.ts`, two copies | chat → instance → 12 h |
| Thinking shown | inline in `SalonView.tsx` | chat → instance → on |
| New-chat defaults | `resolveCastingDefaults` (`lib/chat/opening/defaults.ts`) | per field, see §5.7 |

The story background profile is the one ladder where an instance setting beats the project. Two resolvers duplicate one ladder. The chat sidebar's "Inherit" options do not show the value they inherit, and most do not say where it comes from. Two project-page options (Avatar Generation and Lantern announcements) say "Inherit from global" where no global setting exists.

**The characters' Log shares the LLM logs' retention.** `log_entries` is story content that characters write with `log_create_entry` and read back, but `LLM_LOG_CLEANUP` prunes it on `llmLoggingSettings.retentionDays` (default 30). `help/the-log.md` says lines are removed even when LLM logging is off. The scheduler (`runScheduledCleanup`, `lib/background-jobs/scheduled-cleanup.ts`) enqueues the job only when LLM logging is on, so with logging off nothing is pruned and the help is wrong in the other direction.

## 2. Goal

- `instance_settings` is the only store of instance-wide settings. Each key has a Zod schema, a default and a class in one registry. One reader, `getInstanceSettings()`, and one writer, `updateInstanceSettings(patch)`, replace `ChatSettingsRepository`. `chat_settings` is dropped one release after the fold.
- The Instance Settings export carries every portable setting, and only declared settings. Ids inside settings are matched by name on import. A missing target leaves that field at its default with a warning.
- Every per-chat setting that inherits is a row in one table in `lib/settings/chat-ladder.ts`, resolved by `resolveChatSetting(name, ctx)`, which returns the value and its source. The rule is chat, then project, then character, then instance, resolved at use. Values shown and edited on the chat are copied at creation. The chat sidebar shows where an inherited value comes from. A grep-test keeps a second ladder from appearing.
- The Log has its own retention setting, `characterLog.retentionDays`, unlimited by default, and stays in the logs database.

## 3. Non-goals

- Removing `userId` from schemas and repositories, the doubled chat schema, the never-read `characters.defaultRoleplayTemplateId`, the unread `chats.showSystemEventsOverride` and the unread `projects.storyBackgroundsEnabled` (declared "null = inherit from global", read by nothing): [the data-model leftovers spec](refactor-4-17-data-model-leftovers.md). The ladder does not wire up either unread field.
- Profiles themselves, their name rule and the import of profiles: [the profile-kernel spec](refactor-4-17-profile-kernel.md).
- File identity and the general stores: [the file-identity spec](refactor-4-17-file-identity-and-library.md).
- The CLI's `settings get` verb: [the CLI-surface spec](refactor-4-17-cli-surface.md), which reads the registry defined here.
- `DDL.md` documenting `log_entries` under the main database: a schema lead for the data-model leftovers spec.
- The Concierge's per-chat state (`conciergeMode`). It is copied at creation and changed only through the Concierge's own door (`getConciergeState` and its writers, [concierge-and-images.md](../rules/concierge-and-images.md)). It does not join the ladder.

## 4. Known state

**Verified** (read in the code on 2026-12-07 unless marked "run"):

- The call-site counts in §1, by grep of `lib/`, `app/`, `components/` and `hooks/` outside `__tests__/`. No client code reads `id`, `userId`, `createdAt` or `updatedAt` from the settings object; the one server reader is `delete-service.ts`.
- #514: the export path never reads `chat_settings`; `importInstanceSettings` writes each archived key with `writeInstanceSetting`, unvalidated.
- `listPortableInstanceSettings` filters only `NON_PORTABLE_INSTANCE_SETTING_KEYS` (three store pointers, `lastMaintenanceSweepAt`, `highest_app_version`). Run: V4test holds the three one-shot flags named in §1 and one `chat_settings` row, for the single user's id.
- Backups write the row to `data/chat-settings.json` (`backup-service.ts`) and every key to the instance-settings dump. Restore translates legacy Concierge, impersonation-voice and memory-maintenance values from archived rows (`withConciergeSettingsFromLegacy`, `withImpersonationVoiceModeFromLegacy`, `withMemoryMaintenanceFromLegacy`), creates the row, and upserts every key last. Replace mode deletes the row first (`delete-service.ts`) and leaves `instance_settings` alone.
- Restore in new-account mode remaps the profile ids on the row through `ID_FIELDS` (11 `chatSettings` entries in `lib/backup/id-fields.ts`) and the two in keys through a separate map, `PROFILE_BEARING_JSON_SETTINGS` (`lib/backup/restore/uuid-remap.ts`).
- Instance-setting getters already run inside job handlers: they read through `rawQuery`, which uses the child's read-only connection. No job handler writes a setting.
- Every resolver in §1 and every row of the table in §5.7, read at the named function. `getRoleplayTemplate` (`participant-resolver.service.ts`) reads only the chat's own template; #368 removed the turn-time fallback. `help/project-settings.md` still says a chat with no template "takes the project's default the next time a character speaks", which is false.
- `context-builder.service.ts` falls back from `chat.timestampConfig` to the instance `defaultTimestampConfig` at turn time.
- The New Chat dialog sends `avatarGenerationEnabled` only when the operator changed it; the sidebar toggle flips `null`/`false` to `true` and has no Inherit choice.
- `runScheduledCleanup` enqueues `LLM_LOG_CLEANUP` only when `llmLoggingSettings.enabled` and `retentionDays > 0`; `triggerUserCleanup` has no caller.

**Traced, not reproduced** (each gets a failing test before its fix; strike it if the test passes on `HEAD`):

- T-a. With LLM logging off, no Log line is ever pruned (§1).
- T-b. An Instance Settings export carries the one-shot flags, and importing one makes the receiving instance skip the work the flag records.
- T-c. A new-account restore into an instance that has its own settings row fails the row's create on `UNIQUE("userId")`, reports it as a failed row, and leaves the instance's own values.
- T-d. A new-account restore leaves `tagStyles` keyed by the backup's tag ids and `memoryMaintenance.perCharacterCapOverrides` keyed by the backup's character ids, so tag colours and per-character caps stop applying. Neither path appears in `ID_FIELDS` or `uuid-remap.ts`.

## 5. Design

### 5.1 The key registry

`lib/instance-settings/keys.ts` declares every key as a total record: `INSTANCE_SETTING_KEYS: Record<InstanceSettingKey, { schema, default, class, idFields? }>`. The Zod schemas stay in `lib/schemas/settings.types.ts`. `class` is one of:

| Class | Keys | Travels in export | Restore, replace mode | Restore, new-account mode |
|---|---|---|---|---|
| `preference` | the 25 keys folded from the row | yes | cleared, then written from the archive | written only where the key is absent |
| `setting` | today's portable keys: `memoryExtractionLimits`, `memoryRecall`, `memoryConsolidation`, `memoryExtractionMode`, `memoryMaintenance`, `dataRetention`, `brahmaConsole`, `calliope`, `taboo`, `characterGeneration`, `chatParallelCalls`, `webSearch`, `maxConcurrentJobs`, `characterLog` (§5.8) | yes | upserted | upserted |
| `state` | the three store pointers, `lastMaintenanceSweepAt`, `highest_app_version`, `builtInRoleplayTemplateRekeys`, every one-shot flag | no | upserted (pointers remapped, as today) | upserted (pointers remapped, as today) |

The two restore columns reproduce today: the row's values are replaced by a replace restore and kept by a new-account restore; keys are upserted in both. A key that is not in the registry is treated as `state`.

The fold maps the 37 row columns onto 25 keys. A JSON column becomes a key of the same name, value unchanged. A scalar with a meaning of its own becomes a key of the same name holding a JSON scalar. Switch families become three group keys whose fields keep their column names:

| Key | Columns it absorbs |
|---|---|
| 19 keys, one per JSON column, same name | `tagStyles`, `cheapLLMSettings`, `themePreference`, `dynamicBackgrounds`, `defaultTimestampConfig`, `memoryCascadePreferences`, `autonomousRoomSettings`, `tokenDisplaySettings`, `contextCompressionSettings`, `llmLoggingSettings`, `agentModeSettings`, `coreWhisper`, `thinkingDisplay`, `answerConfirmationSettings`, `smartTypographySettings`, `storyBackgroundsSettings`, `wardrobeImageSettings`, `conciergeSettings`, `autoLockSettings` |
| `timezone` | `timezone` (string or null) |
| `defaultRoleplayTemplateId` | `defaultRoleplayTemplateId` (UUID or null) |
| `imageDescriptionProfileId` | `imageDescriptionProfileId` (UUID or null) |
| `display` | `avatarDisplayMode`, `avatarDisplayStyle`, `autoScrollOnResponseComplete` |
| `composer` | `compositionModeDefault`, `composerSpellcheck`, `composerEmoji`, `composerUnicode`, `composerSlashCommands`, `composerDocReferences`, `textReplacementsEnabled`, `impersonationVoiceMode` |
| `pascal` | `autoDetectRng`, `customTools`, `customToolTriggers`, `customToolIntervention` |

None of the 25 names is in use as a key today. The two deprecated columns and `id`, `userId`, `createdAt`, `updatedAt` are not carried. The three new group schemas (`DisplaySettingsSchema`, `ComposerSettingsSchema`, `PascalSettingsSchema`) take each field's current default. `InstanceSettingsSchema`, the flat object the reader returns, is composed from the registry and has exactly the 37 fields and defaults of today's `ChatSettingsSchema` without its four identity fields; it replaces `ChatSettingsSchema` and the `ChatSettings` type.

`idFields` lists, per key, every field that names another row: `cheapLLMSettings.{userDefinedProfileId, defaultCheapProfileId, outfitSelectionProfileId}`, `imageDescriptionProfileId`, `conciergeSettings.{uncensoredTextProfileId, uncensoredVisionProfileId, imagePromptProfileId}` and `brahmaConsole.inlineConnectionProfileId`, `calliope.connectionProfileId` (connection profiles); `storyBackgroundsSettings.defaultImageProfileId`, `wardrobeImageSettings.imageProfileId`, `conciergeSettings.uncensoredImageProfileId` (image profiles); `defaultRoleplayTemplateId` (roleplay template); the keys of `tagStyles` (tags); the keys of `memoryMaintenance.perCharacterCapOverrides` (characters). These become `ID_FIELDS` entries for a new entity kind `instanceSetting` with path `<key>.<field>`, replacing the 11 `chatSettings` entries and `PROFILE_BEARING_JSON_SETTINGS`, so new-account restore remaps all of them through `remapEntity` (fixes T-d). `id-fields-guard.test.ts` walks the registry's schemas for UUID fields as it walks the exported entities.

### 5.2 The reader and the writer

In `lib/instance-settings/index.ts`:

```ts
getInstanceSettings(): Promise<InstanceSettings>             // every key, defaults filled; never null
updateInstanceSettings(patch: InstanceSettingsPatch): Promise<InstanceSettings>
```

The reader runs one `SELECT "key", "value" FROM "instance_settings" WHERE "key" IN (…)` over the preference keys and assembles the object; a stored value that fails its schema reads as that key's default with a warning, as `readJsonSetting` does today. It takes no `userId` and returns defaults rather than null before anything is saved, so the callers' null branches go (on a fresh instance the row exists anyway: `getOrCreateSingleUser` writes it). It reads fresh on every call, with no cache: the job child must see the parent's writes.

The writer splits the patch by key. A JSON key is replaced whole (the `PUT /api/v1/settings/chat` contract today); a group key is merged field by field. It validates each new value with its schema, writes every touched key in one transaction through `runAtomicallyOnMainDb`, one write at a time per instance (`createKeyedLock`, as `updateForUser` does now), and returns the new view. The 31 typed getters and setters stay as thin bindings over the same internal `readKey` / `writeKey`, so their callers do not change.

**In the job child**, the reader works unchanged over the child's read-only connection. The writer is parent-only: it throws `InstanceSettingsWriteInChildError` before touching the database when called in the child. It detects the child the way the code does today and moves to the runtime-role module when [the layering spec](refactor-4-17-layering.md) lands. No handler writes settings today; the test in §7 keeps it so.

Call sites: the 81 `findByUserId` lines and 4 `findForInstance` calls become `getInstanceSettings()`; the 4 `updateForUser` calls become `updateInstanceSettings(patch)`; `lib/auth/single-user.ts` stops writing settings (defaults come from the schemas). `scheduled-cleanup.ts` enqueues with `SINGLE_USER_ID` instead of the row's `userId`. `GET /api/v1/settings/chat` answers the 37 fields without the four identity fields; the PUT schema is unchanged in content (`patchSchemaOf(InstanceSettingsSchema …).strict()`). `useChatSettingsQuery` and `useChatSettingsMutation` keep their names and routes.

### 5.3 The fold migration

`fold-chat-settings-into-instance-settings-v1` (4.17.0), depending on `create-instance-settings-table-v1` and every migration that adds a `chat_settings` column.

- **Which row.** Only rows whose `userId` is `SINGLE_USER_ID`, newest `updatedAt` first; the first row that passes the row schema wins; if none passes, the newest is repaired field by field to defaults, as `hydrateTolerantly` does today. This is exactly what `findForInstance()` reads now, so the move is behaviour-neutral. Rows for any other `userId` are never read, and there is never an unordered `LIMIT 1`. With no `SINGLE_USER_ID` row, nothing is written and every reader gets the defaults it gets today. The row-picking and repair code moves out of the repository into `lib/instance-settings/legacy-row.ts` (`pickInstanceRow(rows)`, `legacyRowToKeys(row)`), shared by the migration and restore.
- **Writes.** The 25 keys with `ON CONFLICT("key") DO NOTHING`, inside one synchronous `db.transaction`. An existing key is never overwritten, so a rerun does nothing.
- **Progress.** No `reportProgress`: the only loop is over at most 25 keys inside one synchronous transaction, where progress cannot reach the screen (the exception in `commit.md` step 3b). Say so in the migration's header comment.
- **Label** in `lib/startup/prettify.ts`: `'Gathering the household’s standing orders into one ledger…'`.
- `shouldRun`: the table exists and holds a `SINGLE_USER_ID` row and the `display` key is absent.

The table stays for one release, frozen: nothing reads or writes it after the fold except the drop migration. `drop-chat-settings-table-v1` (4.18.0, Phase 7) drops it and its two indexes; label `'Clearing out the old orders-book now the ledger holds everything'`. `users.repository.ts` stops listing `chat_settings` in `migrateUserId` in the same phase.

### 5.4 Backup and restore

- **Backup** writes the preference keys in the instance-settings dump and stops writing `data/chat-settings.json`. `backupFormat` becomes 5 (documented in `lib/backup/types.ts` as "settings folded into `instance_settings`"). An older Quilltap restoring a format-5 archive skips the unknown keys and keeps its own preferences, as older restorers skip any newer file.
- **Restore of an archive with `chat-settings.json`** (formats 1–4): apply the three existing legacy translations, choose the row with `pickInstanceRow` (prefer `SINGLE_USER_ID` rows; an archive holds one user's settings, so otherwise all its rows), turn it into keys with `legacyRowToKeys`, and apply them under the `preference` rules of §5.1. `withMemoryMaintenanceFromLegacy` keeps reading the archived rows.
- **An archive with both shapes** (written by no released build, but possible by hand): a key in the instance-settings dump wins over the same field from the row.
- **Replace mode:** `delete-service.ts` deletes the preference keys where it deleted the row. **New-account mode:** preference keys are written only where absent, which keeps today's outcome and drops T-c's spurious failed-row warning (fixes T-c).
- The restore writes keys through a module function, `restoreInstanceSettingRows(rows, { mode, remapper })`, not raw SQL in `restore.ts`.

### 5.5 The complete Instance Settings export

Fixes #514.

- **What travels:** every key of class `preference` or `setting` that has a stored value. Keys of class `state`, and keys not in the registry, never travel. This replaces `NON_PORTABLE_INSTANCE_SETTING_KEYS` and fixes T-b. The entity picker and `streamInstanceSettings` both list from one function, `listPortableInstanceSettings()`, which now reads the registry.
- **Ids travel with names.** Each exported record gains `refs?: Array<{ path: string; kind: 'connectionProfile' | 'imageProfile' | 'roleplayTemplate' | 'tag' | 'character'; name: string }>`: for every `idFields` entry with a value, the name of the row it pointed at when exported. `ExportedInstanceSetting`, `QtapInstanceSettingRecord` and `public/schemas/qtap-export.schema.json` gain the field.
- **Import** (`importInstanceSettings`): skip a key not of class `preference`/`setting` (counted as skipped, debug log). Parse the value with the key's schema; a value that fails is skipped with a warning. For each `idFields` path with a value:
  - a built-in roleplay template id (`builtInRoleplayTemplateId`) is kept;
  - otherwise the receiving instance's row of that kind whose name matches the `refs` name, compared trimmed and case-insensitively (`normalizeProfileName` today; the profile-kernel spec's name rule once it lands), supplies the id;
  - with no match, the field is set to null (its default) and the import warns: `Instance setting "conciergeSettings": the connection profile "Night Desk" is not on this instance, so that choice was left at its default. Import your profiles first, then import the settings again.`;
  - `tagStyles` entries are re-keyed by tag name and dropped when the tag is missing; `perCharacterCapOverrides` entries are kept only for character ids that exist on the receiving instance; each drop is counted in one warning per key.
  - An old archive (no `refs`) keeps an id that exists on the receiving instance and nulls one that does not, with the same warning. Old archives never carried the row's settings, so nothing else changes for them.
  Then the value is written through `writeKey`. Values still overwrite the receiving instance's; the conflict strategy still does not apply.
- **Help:** `help/system-import-export.md` lists what the type carries (every setting on the Settings page, with profile, template and tag choices matched by name), what it leaves out (pointers to this instance's stores, version and timing records, one-time upgrade markers, API keys), and the order for a second instance: profiles and templates first, then Instance Settings.

### 5.6 DDL.md, the CLI, the rules files

- `DDL.md`: the `instance_settings` known-keys list gains the 25 keys (with the columns each absorbed and its class), `characterLog`, and the class column replaces the portability paragraph. The `chat_settings` section says "folded into `instance_settings` by `fold-chat-settings-into-instance-settings-v1` (4.17); frozen; dropped by `drop-chat-settings-table-v1` (4.18)", then is deleted in Phase 7. The `text_replacement_rules` note that names `chat_settings` follows.
- CLI: `packages/quilltap/lib/db-commands.js` lists `chat_settings` in its "Chats & messages" table group; remove it in Phase 7. Nothing else in `packages/quilltap` reads the table. The CLI publishes at release, so no hard stop.
- `docs/developer/rules/data-and-jobs.md`: the "Instance-wide settings are `chatSettings.findForInstance()`" bullet becomes the reader/writer rule and the registry. `docs/developer/rules/salon-turn.md` gains the ladder rule (§5.7). `docs/developer/API.md`: the settings-chat response and the new `character-log` route.

### 5.7 The chat-setting ladder

The rule (owner decision 11): **chat, then project, then character, then instance, resolved at use.** Values shown and edited on the chat itself are copied at creation and are then the chat's own. The rule fixes order and timing; it adds no rung a setting lacks. "Character" is the responding character for per-turn settings and the primary (first LLM-controlled) character elsewhere, as each caller passes today.

| # | Setting | Today: rungs in order (absent rungs) | Timing today | After | Outcome changes |
|---|---|---|---|---|---|
| 1 | Agent mode on/off | chat `agentModeEnabled` → project `defaultAgentModeEnabled` → character `defaultAgentModeEnabled` → instance `agentModeSettings.defaultEnabled` | live | same | no |
| 2 | Answer confirmation | chat `answerConfirmationOverride` → project `answerConfirmationOverride` → instance `answerConfirmationSettings.enabled` (no character) | live | same | no |
| 3 | Core whisper offered | chat `coreWhisperEnabled` → character `coreWhisperEnabled` → instance `coreWhisper.enabled` (no project) | live | same | no |
| 4 | Core whisper cadence | chat `coreWhisperInterval` → instance `coreWhisper.interval` (no project, no character) | live | same | no |
| 5 | Web search provider | chat → project `webSearchProviderName` → instance `webSearch.providerName` → automatic (no character); falls through past a provider that cannot run | live | same | no |
| 6 | Lantern image announcements | chat `alertCharactersOfLanternImages` → project `defaultAlertCharactersOfLanternImages` → off (no character, no instance setting) | live | same | no |
| 7 | Thinking shown | chat `showThinking` → instance `thinkingDisplay.defaultVisible` → on | live, in the client | same | no |
| 8 | Turn skipping | chat `turnSkippingEnabled` (NULL = on) → on | live | same | no |
| 9 | Autonomous room freshness window | chat `scheduleFreshnessWindowMs` → instance `autonomousRoomSettings.defaultFreshnessWindowMs` → 12 h | live, two copies | same, one copy | no |
| 10 | Story background image profile | chat `imageProfileId` → instance `storyBackgroundsSettings.defaultImageProfileId` → project `defaultImageProfileId` → instance default image profile; each must have a key, else the next | live | chat → project → instance story-background profile → instance default | **yes** |
| 11 | Inline `@Brahma` profile | project `brahmaConnectionProfileId` → instance `brahmaConsole.inlineConnectionProfileId` → default connection profile (no chat, no character) | live | same | no |
| 12 | Timestamp format | request → character `defaultTimestampConfig` → instance `defaultTimestampConfig` (no project); at use, a chat with none falls back to the instance | copied at creation | same | no |
| 13 | Image profile | request → project → character `defaultImageProfileId` → instance default image profile | copied at creation | same | no |
| 14 | Roleplay template | request → project → instance `defaultRoleplayTemplateId` (character field never read) | copied at creation | same | no |
| 15 | Avatar generation | request → project `defaultAvatarGenerationEnabled` → off; autonomous rooms always off | copied at creation | same | no |
| 16 | Disabled tools and tool groups | project `defaultDisabledTools` / `defaultDisabledToolGroups` → none | copied at creation | same | no |
| 17 | Composition mode | instance `composer.compositionModeDefault` | copied at creation | same | no |

A first count on 2026-12-07 found ten of these; rows 4, 7–11 and 17 were added on checking the code, and row 6 turned out to have a chat rung and no instance rung. Left out as not ladders: `runVisibility` (NULL reads as owner-only; the instance `visibilityDefault` only filters the chat list), the destructive-tools policy (an instance ceiling over a per-room flag), `timelineMode` (chat only), and the Concierge state (§3).

**The one change, in words a user would recognise (row 10):** a chat in a project that has a default image profile, but whose own image profile is empty, now paints story backgrounds with the project's profile rather than the one picked on the Story Backgrounds card. No migration preserves the old choice (owner: a changed default reaches existing chats).

**The module.** `lib/settings/chat-ladder.ts`, pure and client-safe:

```ts
type Rung = 'chat' | 'project' | 'character' | 'instance' | 'default'
interface ChatSettingContext { chat?: ChatLike | null; project?: ProjectLike | null; character?: CharacterLike | null;
  instance: InstanceSettings; instanceDefaultImageProfileId?: string | null; request?: Partial<CreateChatInput> }
resolveChatSetting<N extends ChatSettingName>(name: N, ctx: ChatSettingContext, opts?: { skip?: Rung[] })
  : { value: ChatSettingValue<N>; source: Rung }
chatSettingCandidates<N>(name: N, ctx): Array<{ value: ChatSettingValue<N>; source: Rung }>   // every set rung, in order
```

`CHAT_SETTING_LADDER` is a total record over the 17 names; each entry lists its rungs in rule order (only the rungs the table shows), a fallback, and `timing: 'live' | 'creation'`. At creation the request takes the chat rung. Rows 5, 10, 11 and 13 need a usable candidate (installed, keyed), so their callers walk `chatSettingCandidates`. `lib/settings/chat-ladder-context.ts` (server-only) loads the context for a chat: its project, the named character, `getInstanceSettings()`, and the instance default image profile on request. `resolveAgentModeSetting`, `isAnswerConfirmationActive`, `resolveCoreWhisperConfig`, `isLanternImageAlertEnabled`, the order inside `resolveSearchProvider` and `resolveImageProfileForChat`, the freshness-window pair, the Brahma inline-profile order, the thinking fallback in `SalonView.tsx`, and the per-field chains in `resolveCastingDefaults` all become calls into it. The flavour logic of agent mode and the non-ladder knobs of Core whisper (`silenceThreshold`, `packetTokenBudget`) stay where they are.

**Codecs.** The rung readers go through codecs over the existing columns; no column changes: `answerConfirmationOverride` `'ON' | 'OFF' | NULL` ↔ `true | false | unset`; the nullable booleans (`agentModeEnabled`, `coreWhisperEnabled`, `showThinking`, `alertCharactersOfLanternImages`, and the project and character fields) map NULL to unset; `turnSkippingEnabled` NULL is unset with fallback on. A new tri-state column is a nullable boolean.

**Where the source shows.** The chat GET (`app/api/v1/chats/[id]/handlers/get.ts`) returns `inheritedSettings: Record<LiveChatSettingName, { value; source; sourceName? }>`, computed with `skip: ['chat']` (what Inherit would give), replacing `resolvedAgentModeEnabled` and `agentModeSource`. The chat sidebar's Inherit options read it: "Inherit (on, from project Harbour Lights)", "Inherit (off, from Settings)", "Inherit (off, default)". Copied values show no source. The two project-page options that name a global setting that does not exist (Avatar Generation, Lantern announcements) say "Not set (off)".

### 5.8 The Log's retention

- Key `characterLog`, class `setting`, schema `CharacterLogSettingsSchema = { retentionDays: integer 0–3650, default 0 }`, 0 = keep every line. Accessors `getCharacterLogSettings` / `setCharacterLogSettings`; route `GET/PUT /api/v1/settings/character-log` through `createInstanceSettingHandlers`.
- Card `character-log` in `lib/settings/registry.ts`: group `context-memory`, after `data-retention`; title "The Log"; description "How long the characters' Log keeps its lines"; keywords `['log', 'ledger', 'log entries', 'retention', 'keep']`; `help: 'the-log'`; persona `commonplace-book`; body in `components/settings/cards/context-memory-cards.tsx`.
- The sweep: `runScheduledCleanup` enqueues `LLM_LOG_CLEANUP` when either LLM logging is on with `retentionDays > 0`, or `characterLog.retentionDays > 0`, with payload `{ userId, llmRetentionDays?, logRetentionDays? }`. The handler prunes `log_entries` on `logRetentionDays` whether or not LLM logging is on (fixes T-a), and prunes `llm_logs` on `llmRetentionDays` only when logging is on. The Log stays in the LLM-logs database.
- The LLM Logging card's retention field is relabelled "Keep LLM logs for", and its help text stops mentioning the Log.
- No migration: an instance with no `characterLog` key keeps every line, which is the new default. Lines already pruned are gone.

### 5.9 CHANGELOG and help, by phase

| Phase | CHANGELOG line (plain voice) | Help pages |
|---|---|---|
| 1 | The characters' Log has its own retention setting and keeps every line by default; it was pruned with the LLM logs. | `the-log.md`, `system-llm-logs.md`, `data-retention.md`; `project-settings.md` (drop the false roleplay-template sentence); `system-import-export.md` (say which settings travel today) |
| 3 | Instance-wide settings are stored in one table. No visible change. | none |
| 4 | Instance Settings exports carry every setting, with profile, template and tag choices matched by name on import; upgrade markers no longer travel. Fixes #514. | `system-import-export.md` |
| 6 | Story backgrounds in a project chat with no image profile of its own use the project's default image profile before the Story Backgrounds card's. The chat sidebar's Inherit options show what they inherit and from where. | `story-backgrounds.md`, `image-generation-profiles.md`, `project-settings.md`, and each page that describes a chat-sidebar Inherit option (`agent-mode.md`, `answer-confirmation.md`, `core-whisper.md`, `lantern.md`, `web-search-provider.md`, `thinking-display.md`) |

## 6. Phases

The fold (2–3, 7) and the ladder (5–6) are independent; the fold goes first so the ladder's instance rung is written once, against the new reader. The tree is green and releasable after each phase.

1. **The Log's retention and three help corrections.** §5.8; T-a's failing test first. Files: `lib/instance-settings/index.ts`, `lib/schemas/settings.types.ts`, `lib/background-jobs/scheduled-cleanup.ts`, `handlers/llm-log-cleanup.ts`, the new route, `lib/settings/registry.ts`, `components/settings/cards.tsx`, `context-memory-cards.tsx`, `LLMLoggingSettings.tsx`, `DDL.md`, the help pages of §5.9. Not behaviour-neutral (Log lines kept).
2. **Registry, reader and writer, backed by the row.** `keys.ts`, `legacy-row.ts`, `getInstanceSettings` / `updateInstanceSettings` implemented over `findForInstance()` and `updateForUser(SINGLE_USER_ID, …)`; all 89 read and write call sites moved; the store chokepoint test (§7) with `chat-settings.repository.ts` and `lib/instance-settings/` as its only allowed users. Behaviour-neutral.
3. **The fold.** Migration (§5.3); reader and writer switched to keys; backup, restore and `delete-service.ts` (§5.4); T-c's and T-d's tests first; `single-user.ts`; `InstanceSettingsSchema` replaces `ChatSettingsSchema`; `ID_FIELDS` entity `instanceSetting`; `DDL.md`; `data-and-jobs.md`. **Migration hard stop:** pretty label, the progress note, `npm run build:cli-migrations`. Behaviour-neutral for reads; restore loses only T-c's warning and gains T-d's remaps.
4. **The complete export** (§5.5), T-b's test first. Files: `lib/instance-settings`, `lib/export/ndjson-writer.ts`, `quilltap-export-service.ts`, `lib/export/types.ts`, `lib/import/quilltap-import/import-configuration.ts`, `preview.ts`, `qtap-export.schema.json`, `system-import-export.md`. Fixes #514.
5. **The ladder, today's orders.** `chat-ladder.ts`, `chat-ladder-context.ts`, the codecs; every resolver in §5.7 moved onto it with row 10 still in today's order; the ladder grep-test. Behaviour-neutral: the existing resolver tests pass unchanged.
6. **The rule and the source.** Row 10 in rule order; `inheritedSettings` on the chat GET; the sidebar and project-page labels; help and CHANGELOG per §5.9. Not behaviour-neutral.
7. **Drop `chat_settings`** (4.18, the first release after Phase 3 ships). `drop-chat-settings-table-v1`; delete `chat-settings.repository.ts` and its `getRepositories()` entry; `users.repository.ts`; the CLI table group; `DDL.md`. The store chokepoint test loses its row allowance. **Migration hard stop.**

## 7. Tests and gates

- Phase 1: `__tests__/unit/lib/background-jobs/llm-log-cleanup.test.ts` (logging off with Log retention 7 prunes Log lines and no LLM logs; default keeps every line; the scheduler enqueues for Log retention alone); `__tests__/unit/lib/instance-settings/character-log.test.ts`; `registry.test.ts` covers the new card.
- Phase 2: `__tests__/unit/lib/instance-settings/key-registry.test.ts` (the record is total; every `InstanceSettingsSchema` field maps to exactly one key; defaults equal today's `defaultChatSettings()`); `__tests__/unit/lib/instance-settings/settings-store-chokepoint.test.ts` (no `chatSettings.` repository call and no `ChatSettingsRepository` outside the allowed files; SQL naming `instance_settings` only in `lib/instance-settings/**`, `migrations/**` and `lib/startup/version-guard.ts`, which runs before the backend exists; the startup flag writers, `phase1-premises.ts` and the backup dump move onto the module); a test that `updateInstanceSettings` throws in the child.
- Phase 3: `__tests__/unit/migrations/fold-chat-settings-into-instance-settings.test.ts` on real SQLite: a retired user's row newer than the single user's is ignored; an invalid newest single-user row loses to an older valid one; all invalid repairs the newest; no single-user row writes nothing; an existing key is kept; a rerun does nothing. `__tests__/unit/lib/backup/restore-folded-settings.test.ts`: format-4 archive to keys in both modes, both shapes, new-account keeps existing preferences with no failed row (T-c), tag styles and cap overrides remapped (T-d). `id-fields-guard.test.ts` extended.
- Phase 4: `__tests__/unit/lib/import/instance-settings-portability.test.ts`: a state key and an unregistered key are not exported (T-b); a profile matched by name across instances; a missing profile gives null and the warning; a built-in template id kept; an old archive without `refs`; an invalid value skipped. `portable-settings.test.ts` updated.
- Phase 5: `__tests__/unit/lib/settings/chat-ladder.test.ts`, table-driven from §5.7: for each row, each rung set alone and every pair, expecting the rule's winner. `__tests__/unit/lib/settings/chat-ladder-chokepoint.test.ts`: the rung fields the module exports (`LADDER_RUNG_FIELDS`: the project, character and instance fields of §5.7) are read only in `lib/settings/chat-ladder*.ts`, the editors that write them (settings cards, the project and character pages, the chat sidebar), `lib/schemas/`, and export, import and backup.
- Phase 6: row 10's expectation flips in `chat-ladder.test.ts`; a component test for the sidebar's Inherit label.
- Integration suites do not yet run in CI (#526); run the Phase 3 migration test and `npx jest __tests__/unit/migrations` by hand until [the gates spec](refactor-4-17-gates-and-tooling.md) lands.
- By hand on V4test, after Phase 3: start, check the loading-screen label, then `node packages/quilltap/bin/quilltap.js db --instance V4test 'SELECT "key" FROM "instance_settings"'` lists the 25 keys and the Settings page shows the same values as before. After Phase 4: set a time zone and a Concierge profile, export Instance Settings, unzip, and find `timezone` and the profile's name. After Phase 6: a project chat with no image profile and a Story Backgrounds card profile draws with the project's.

## 8. Decisions

**Decided by the owner (2026-12-07):**

- Decision 11: one rule for every inherited chat setting: chat, then project, then character, then instance, resolved at use, so a changed default reaches existing chats. Only values shown and edited on the chat itself (roleplay template, image profile, timestamps) are copied at creation. The chat shows "inherited from …".
- Decision 12: the characters' Log gets its own retention setting, unlimited by default, and stays in the logs database.

**Settled in this spec:**

1. The `chat_settings` row folds into `instance_settings` keys and the Instance Settings export becomes complete, with profile ids remapped by name (a default of the 4.17 set). Before Phase 2.
2. Key layout of §5.1: column names kept as key and field names, three group keys for switch families. Reason: readers, exports and `DDL.md` stay greppable by the names they use today. Before Phase 3.
3. `getInstanceSettings()` and `updateInstanceSettings(patch)`, no `userId`, never null. Reason: one instance, one settings object; the null branches guarded an empty table that start-up already fills. Before Phase 2.
4. Fold and ladder are independent; the fold goes first. Reason: the ladder's instance rung is then written once. Before Phase 2.
5. The fold reads only `SINGLE_USER_ID` rows, newest valid first, else the newest repaired. Reason: that is what every instance reader sees today, so nothing a user set changes. Before Phase 3.
6. `chat_settings` stays one release, frozen, and is dropped in 4.18. Reason: a release of the old data beside the new for inspection, at no read cost. Before Phase 7.
7. No progress reporting in the fold migration; label as in §5.3. Reason: one synchronous transaction over 25 keys. Before Phase 3.
8. Restore classes (§5.1): preference keys are replaced by a replace restore and kept by a new-account restore; setting keys are upserted in both. Reason: reproduces today's two behaviours exactly. Before Phase 3.
9. Backups stop writing `chat-settings.json`; `backupFormat` 5; an archive with both shapes prefers the key. Before Phase 3.
10. Portability by declaration: only `preference` and `setting` keys travel; import validates each value and skips the rest. Reason: three one-shot flags travel today. Before Phase 4.
11. On import, a missing profile, template or tag leaves the field at its default with a warning that says to import profiles first; built-in template ids are kept; character-keyed cap overrides are kept only for characters present. Before Phase 4.
12. Avatar generation (row 15) stays copied at creation. Reason: it is shown and edited on the chat (New Chat checkbox and sidebar toggle) and has no Inherit choice; making it live would start paid avatar generation in existing chats when a project default changes. Before Phase 5.
13. Disabled tools and composition mode stay copied; the Concierge state stays out of the ladder. Reason: each is shown and changed on the chat; the Concierge state has its own door. Before Phase 5.
14. Tri-state columns keep their encodings behind codecs; new ones are nullable booleans; no rung is added that a setting lacks (defaults of the 4.17 set). Before Phase 5.
15. No migration preserves row 10's old outcome. Reason: owner decision 11; the order is computed live, so there is no stored value to preserve. Before Phase 6.
16. The inherited source is shown on the chat sidebar only, not on the project or character pages. Reason: decision 11 names the chat. Before Phase 6.
17. Log retention: key `characterLog.retentionDays`, 0–3650, default 0; card `character-log` under Context & Memory; pruning independent of LLM logging. Reason: the Log is story content like memories, and both today's 30-day default and its tie to LLM logging surprise users. Before Phase 1.
18. The reader caches nothing; the writer refuses in the job child. Reason: the child must see the parent's writes, and the parent is the only writer. Before Phase 2.

## 9. Outcome

### Phase 1 (S6.P1), 2026-12-07

Landed as §5.8 specifies. `CharacterLogSettingsSchema` (`retentionDays`, integer 0–3650, default 0) in `settings.types.ts`; `getCharacterLogSettings` / `setCharacterLogSettings` in `lib/instance-settings/index.ts` (the module has no key classes yet, so `characterLog` is a plain key until Phase 2's registry gives it class `setting`); `GET/PUT /api/v1/settings/character-log` through `createInstanceSettingHandlers`; card `character-log` after `data-retention` with the spec's title, description, keywords, help and persona, its body (`CharacterLogCard`, a `BoundedNumberInstanceSetting`) in `context-memory-cards.tsx` and `queryKeys.settings.characterLog`. `runScheduledCleanup` reads `characterLog` beside `llmLoggingSettings` and enqueues one `LLM_LOG_CLEANUP` with `{ userId, llmRetentionDays?, logRetentionDays? }` when either is set; the handler prunes `log_entries` on `logRetentionDays` alone and `llm_logs` on `llmRetentionDays` only while logging is on. The LLM Logging card's field reads "Keep LLM logs for". T-a reproduced on `HEAD`: all three cases of `__tests__/unit/lib/background-jobs/llm-log-cleanup.test.ts` failed (the scheduler enqueued nothing for Log retention alone; the handler pruned the Log on the LLM logs' 30 days) and pass after.

Export, import and backups need no list change: the export carries every key not in `NON_PORTABLE_INSTANCE_SETTING_KEYS` and backups dump and upsert every key, so `characterLog` travels with the others (a test in `character-log.test.ts` holds the export side).

Departures and additions:

- **The old payload.** `LLMLogCleanupPayload` keeps a deprecated `retentionDays`: a job queued before the upgrade applies it to the LLM logs only, so the Log keeps its lines as the new default says. A payload that names no retention at all (what `triggerUserCleanup` sends without an override) has the job read both retentions from settings, as the old handler read the LLM one. `triggerUserCleanup` with an override sets both fields. The handler and `queue-service.ts` now share one payload type.
- **With no settings row**, the scheduler enqueues for Log retention alone under `SINGLE_USER_ID`.
- **More help pages.** Besides §5.9's five, `chat-settings-ai-services.md` (the relabelled field), `settings.md` and `chat-settings.md` (the new card in their Context & Memory lists) changed, since each named the old label or listed the group's cards. `docs/developer/API.md` gained the route, ahead of §5.6.
- **Generated files.** The new card id regenerates `docs/developer/THEME_HOOKS.md` and `packages/quilltap/lib/theme-engine.generated.js` (the `data-card` hook list); `npm run lint` fails until both are rebuilt.
- **Existing tests updated** for the new semantics: `__tests__/unit/background-jobs/llm-log-cleanup.test.ts` (the Log is no longer pruned on the LLM logs' days; the old `retentionDays` is read as the LLM logs'), `schedulers-instance-settings.test.ts` (payload field `llmRetentionDays`) and `llm-logging-retention.test.tsx` (the field's accessible name).

### Phase 2 (S6.P2), 2026-12-09

Landed as §5.1–§5.2 specify, over the row. `lib/instance-settings/keys.ts` declares `INSTANCE_SETTING_KEYS`, total over `InstanceSettingKey`: the 25 preference keys, the 14 setting keys of §5.1 and nine state keys (the three store pointers, `lastMaintenanceSweepAt`, `highest_app_version`, `builtInRoleplayTemplateRekeys` and the three one-shot flags); `classOfInstanceSettingKey` answers `state` for any other. Each entry has `schema`, `default`, `class`, the `idFields` of §5.1 as data (path, kind, and `mapKeys` for `tagStyles` and `perCharacterCapOverrides`), and an `encoding` (`json`, or `text` for the pointers, timestamp, version and flags, which have always been stored as raw strings). Each one-column preference key's schema is the row column's own schema, and the group schemas (`DisplaySettingsSchema`, `ComposerSettingsSchema`, `PascalSettingsSchema`, in `settings.types.ts`) are picked from `ChatSettingsSchema`, so `InstanceSettingsSchema` cannot drift from the row while both exist; Phase 3 inverts that when `ChatSettingsSchema` goes. The registry's defaults are the one copy: the setting keys' typed getters and the repository's `defaultChatSettings` read them. `DEFAULT_CONCIERGE_SETTINGS` moved to `settings.types.ts` (the registry is in the data layer, the resolver in orchestration), which also dropped the repository's upward import from the layer baseline.

`getInstanceSettings()` reads `chatSettings.findForInstance()` and answers the row without its four identity fields, or `defaultInstanceSettings()` when there is no row; `updateInstanceSettings(patch)` validates the patch with `patchSchemaOf(InstanceSettingsSchema)`, writes it with `updateForUser(SINGLE_USER_ID, …)` (whose keyed lock serializes writes) and answers the new settings. In the job child it throws `InstanceSettingsWriteInChildError` before touching anything, detecting the child by `QUILLTAP_JOB_CHILD === '1'` as the other parent-only writers do (runbook §8: S10.P3 moves it). `lib/instance-settings/legacy-row.ts` holds `pickInstanceRow`, `repairLegacyRow` (the repository's tolerant read, moved) and `legacyRowToKeys`. `GET /api/v1/settings/chat` answers `getInstanceSettings()`; the PUT schema is `patchSchemaOf(InstanceSettingsSchema.omit({ defaultTimestampConfig }))` with the same refinements, unchanged in content.

Call sites: 80 `findByUserId`, 4 `findForInstance` and 4 `updateForUser` lines (a grep on 2026-12-09; the audit's 81st read had gone). Moved besides: backup's read of the whole row, restore's create of it and replace-mode's delete, through `lib/instance-settings/row-store.ts` (`readSettingsRowForBackup`, `createSettingsRowFromBackup`, `deleteSettingsRow`), because the archive still carries the row with its id and timestamps until Phase 3; and the SQL against `instance_settings` that §7 names, onto `lib/instance-settings/raw-sync.ts` (the three start-up markers, the template re-key map, the backup dump), `getHighestAppVersion()` (the Almanack) and `writeInstanceSetting` (restore's key upsert). `settings-store-chokepoint.test.ts` allows the row's repository in `chat-settings.repository.ts`, `lib/database/repositories/index.ts` (the container that builds it) and `lib/instance-settings/`, and `instance_settings` SQL in `lib/instance-settings/`, `lib/startup/version-guard.ts` and `components/startup/version-guard-gate.tsx` (a command shown to the operator).

Departures and additions:

- **A dynamic import, after a synchronous require failed in the server.** The repository factory reaches back into `@/lib/instance-settings` through the stores it builds, so `index.ts` loads `row-store.ts` on first use (listed in `architecture/layers.json` `lazyByDesign` until Phase 3 removes it). The first version used a synchronous `require`. It passed the unit and integration suites, whose CommonJS transform returns the module's exports, and failed in the bundled Next dev server, where it returned none: every settings read and write answered 500 (`readInstanceRow is not a function`) on the live pass. The fix is `await import('./row-store')`, with the promise kept so the module loads once. No suite can see the difference; the proof is the live pass. The dynamic import adds turns of the event loop before a fire-and-forget caller's work runs, so `lib/services/brahma-console/__tests__/orchestrator.service.test.ts` now lets the after-turn tasks settle before it looks; production does not depend on that timing.
- **The null branches went**, as §5.2 says, with what hung on them: the three schedulers enqueue for `SINGLE_USER_ID` (the autonomous-room scheduler no longer reads settings at all), the recall-replay route's "Chat settings not found" 400 and the two job handlers' "not found" throws are gone, `GET ?action=theme-preference` no longer creates the row (its contract entry is now a read), and the LLM-log cleanup reads the LLM logs' retention from the defaults when there is no row. On an instance with no single-user row, readers now get the defaults; start-up writes the row, so a working instance never reaches it.
- **Signatures.** `resolveDynamicBackgroundSettings()`, `resolveWardrobeImageProfile` and `VisionRepos` no longer take the row's repository; functions that took a `ChatSettings` now take `InstanceSettings`.
- **A writer that finds no row** (deleted between its read and its update) answers a fresh read instead of null.
- **A dead read** in `generateInSceneVoicedLine` was removed rather than moved.
- **Optional chaining** on the reader's result (`settings?.x`) was left where it was; it is harmless and goes with the code it sits in.
- **Rules.** `docs/developer/rules/data-and-jobs.md` gets the reader-and-writer bullet now rather than in Phase 3: the old bullet named `findForInstance()` as the door, which the chokepoint test now refuses.
- **Generated files.** `settings.types.ts` is in the CLI theme engine's bundle, so `packages/quilltap/lib/theme-engine.generated.js` was rebuilt; the contract change regenerated `API.md`'s reference.
- **Existing tests.** Mocks were moved onto the reader and writer in 59 files (the row mock answers `findForInstance`, or the writer's `updateForUser` through `getRepositories()`; `getRepositories()` answers the test's repositories where the code used to take them as an argument; module mocks of `@/lib/instance-settings` gained `getInstanceSettings`). Eighteen assertions changed, all to what §5.2 settles. **No row reads as the defaults** (five): `llm-log-cleanup.test.ts` (the handler prunes the LLM logs on the default 30 days and keeps the Log), `schedulers-instance-settings.test.ts` (with only a retired user's row the cleanup is enqueued on the default 30 days, not that row's, and the autonomous-room tick runs for `SINGLE_USER_ID`), `export-markdown.test.ts` (the default timestamp config, not null), `recall-replay.test.ts` (the replay runs; the "Chat settings not found" 400 is gone). **The single user, not the row's user id** (six, `scheduled-danger-scan.test.ts`: the fixture's `'user-1'` became `SINGLE_USER_ID`). **The new door** (seven): `help-settings-handler.test.ts`, `file-attachment-fallback.test.ts`, `profile-resolution.test.ts` and `chat-danger-trigger.test.ts` (two) assert on `findForInstance` instead of `findByUserId`, and `dynamic-backgrounds/settings.test.ts` (two) calls `resolveDynamicBackgroundSettings()` without arguments. An instance with no single-user row reads the defaults; a freshly created row holds the same defaults (LLM logging on, 30 days; the Log kept), so the phase is behaviour-neutral except in the no-row state, which start-up never leaves.

### Phase 3 (S6.P3), 2026-12-09

Landed as §5.2–§5.4 specify. T-c and T-d both reproduced on `HEAD` (3688a608a) before the fix: in `__tests__/unit/lib/backup/restore-folded-settings.test.ts` the new-account restore into an instance with its own settings reported `Failed to restore chat settings "…": UNIQUE constraint failed`, and the tag-style and cap-override keys came back under the backup's ids (each in its own test). Neither is struck; all pass after.

`fold-chat-settings-into-instance-settings-v1` (4.17.0) picks the single user's rows newest-valid-first (`pickInstanceRow`, after decoding the stored columns the way the repository did, `decodeStoredLegacyRow`), writes the 25 keys of `legacyRowToKeys` with `ON CONFLICT("key") DO NOTHING` in one synchronous transaction, and leaves the table as it was. It depends on `create-instance-settings-table-v1` and on every migration that adds, drops or rewrites a `chat_settings` column (35 of them; the test reads `migrations/scripts/` to hold the list). Label as §5.3; no progress reporting, the header says why. The reader is one `SELECT … WHERE "key" IN (…)` through `rawQuery` (`sqlInList`), assembled by `lib/instance-settings/preference-rows.ts`; a value its schema refuses reads as its default (a group field by field), and a failed read answers the defaults. The writer validates the patch, then in `runAtomicallyOnMainDb` under the keyed lock reads the stored groups, merges, upserts every touched key and answers the new view. `row-store.ts` is gone; backup, restore and the delete service no longer touch the row. Backups are format 5 with no `chat-settings.json`. Restore turns an archive's settings into key rows in `lib/backup/restore/archived-settings.ts` (the three legacy translations, the single user's rows first, then `legacyRowToKeys`; the dump wins where both shapes speak) and writes them with `restoreInstanceSettingRows(rows, { mode, remapper })`; the delete service deletes the preference keys with `deleteInstancePreferences()`. `ID_FIELDS` has entity `instanceSetting`, generated from the registry's `idFields` (new encoding `map-keys` for `tagStyles` and `perCharacterCapOverrides`), replacing the 11 `chatSettings` entries and `PROFILE_BEARING_JSON_SETTINGS`; `instanceSettingValueRemapper` applies it, with the mount-point pointers, as restore writes each key. `single-user.ts` writes no settings. `InstanceSettingsSchema` (in `settings.types.ts`) replaces `ChatSettingsSchema` and the `ChatSettings` type; the frozen table's schema is `LegacyChatSettingsRowSchema` in `legacy-row.ts`. `quilltap settings get` reads keys only.

After the phase nothing calls the `chat_settings` repository (the grep-test allows only the repository file and its container) and no SQL outside `migrations/` names the table. What remains: the repository itself and its `getRepositories()` entry (unused), `users.repository.ts`'s `migrateUserId` list, the CLI's `db` table group, and the old migrations; Phase 7 removes them with the table.

Departures and additions:

- **`shouldRun` asks for any absent preference key**, not only `display`. An instance whose user still had a pre-fixed id meets the fold before start-up moves the user to `SINGLE_USER_ID`; if the operator saved a display setting in that boot, the `display`-only test would never fold the rest. With any absent key, the next boot fills every key not yet written. After a successful run the ledger records it, so it is not asked again.
- **The whole patch is one transaction, and the writer loads the SQLite client lazily** (`await import()` of `main-db`, kept once): `@/lib/instance-settings` is imported by nearly every module, the job child included, and only the writer needs the client, whose module graph runs the backend's set-up at load. A static import broke 37 suites whose logger mocks lack `child`.
- **`legacyRowToKeys` answers all 25 keys**: an optional column the row left empty becomes the key's default (`null`, or the wardrobe default), which is what a reader of the row got.
- **Restore judges an archived row on its settings alone** (`pickArchivedSettings`): the row's id, owner and creation time mean nothing once it becomes keys, so an archive whose row lacks or garbles them still restores its settings. `updatedAt` still orders the rows. Before, a mocked create hid that the repository validated these fields.
- **The Instance Settings export withholds the preference keys** until Phase 4. With them in `instance_settings`, the export's deny list would have let them travel unmatched and unvalidated; the owner asked that export and import stay as they are.
- **A new-account restore into a fresh instance now brings the backup's preferences.** The rule of §5.1 writes a preference key where it is absent, and since `single-user.ts` no longer writes settings a fresh instance has none; before, the row created at first start blocked the archive's row. An instance that has its own settings (any upgraded instance, whose fold wrote all 25 keys) keeps them, as before. `help/system-backup-restore.md` says so.
- **Group keys from both shapes merge field by field** ("a key in the dump wins over the same field from the row").
- **`RestoreSummary.chatSettings`** is no longer set by a restore (a preview still counts the archive's rows); written preference keys count in `instanceSettings`. The delete log reports `instancePreferences` instead of `chatSettings`.
- **An older Quilltap restoring a format-5 archive** upserts every key it finds, preference keys included, and keeps its own row, which it reads; the keys sit unread until that instance upgrades, when the fold keeps them over the row's values. §5.4 said older restorers skip unknown keys; they write them, which is harmless.
- **Tests.** New: `__tests__/unit/migrations/fold-chat-settings-into-instance-settings.test.ts`, `__tests__/unit/lib/backup/restore-folded-settings.test.ts`. Extended: `id-fields-guard.test.ts` (the registry's id fields, map keys included), `settings-store-chokepoint.test.ts`, `reader-writer.test.ts` (now over real SQLite), `key-registry.test.ts`, `portable-settings.test.ts`, `delete-service.test.ts`. Mocks moved from the row's repository onto `getInstanceSettings` / `updateInstanceSettings` in about 60 files with no change of expected values; the assertions that changed are the CLI's `settings get` (keys only, runbook §8), `restore-field-fidelity.test.ts` (the settings are read back from the keys written; two fixtures held values the schema refuses, an unknown `model` field and a non-UUID profile id, and now hold valid ones), `backup-4-13-remap.test.ts` (the remap is observed through `instanceSettingValueRemapper`) and `schedulers-instance-settings.test.ts` (the rows are folded as the migration does before the schedulers read).

Phase 3 on V4test (2026-12-09, main database backed up first): 14 `instance_settings` keys before the fold, 39 after; the `chat_settings` row byte-identical before and after; all 37 fields of `GET /api/v1/settings/chat` equal the row's values; a PUT of one composer switch changed only that field; `quilltap settings get` shows `instance_settings` as every key's source. A backup archive was not made by hand.

### Phase 4 (S6.P4), 2026-12-09

Landed as §5.5 specifies. T-b reproduced on `HEAD` (166ff4139) before the fix: in `__tests__/unit/lib/import/instance-settings-portability.test.ts` every case failed, the first because `listPortableInstanceSettings()` returned `builtInRoleplayTemplateRekeys`, `headshoulders_backfill_enqueued_v1`, `wardrobe_folder_migrated_v1` and an unregistered key while withholding the preference keys. Not struck; all pass after.

`listPortableInstanceSettings()` keeps a stored key when `isPortableInstanceSettingKey` (`lib/instance-settings/portable.ts`: class `preference` or `setting`) says so; `NON_PORTABLE_INSTANCE_SETTING_KEYS` is gone. The export writer, its entity picker and the System Tools picker list from it. `streamInstanceSettings` adds `refs` to each record from `instanceSettingRefs` (`lib/export/instance-setting-names.ts`), which walks the registry's `idFields` (`instanceSettingIdOccurrences`) and names each id through `createInstanceSettingNameIndex(userId)`: connection profiles, image profiles and tags through the user's repositories, roleplay templates through the global one, each kind read once and only when a setting names one; characters one id at a time by `findById` (a full read hydrates every vault). A `refs` path is the field's path, or for a map-keyed field the entry's (`<path>.<id>`, `<id>` for `tagStyles`). An id that names nothing on the exporting instance gets no ref. `ExportedInstanceSetting.refs`, `InstanceSettingRef` and the schema's `ExportedInstanceSetting` gained the field. `importInstanceSettings(userId, settings, warnings)` decides each record with `planInstanceSettingImport` (`lib/import/quilltap-import/instance-setting-plan.ts`) and writes with `writeImportedInstanceSetting(key, value)`, which refuses a non-portable key, parses with the key's schema, stores JSON and takes the preference writer's lock; the unvalidated `writeInstanceSetting` is gone. The import preview runs the same plan: a skipped key is not listed, and a refused value or a cleared choice gets a `detail` line in the house voice.

Departures and additions:

- **One warning per kind of missing item.** §5.5 gives the connection-profile wording. A roleplay template's warning says "Import your roleplay templates first", a dropped tag style "Import your tags first", a dropped cap override "Import those characters first"; image profiles share the profiles' wording. An id with no `refs` entry is named by its id in the warning.
- **Characters are matched by id only**, as §5.5 says, though the export writes their names in `refs` (the spec's `kind` union includes `character`). The name is there for a reader of the archive and for a later rule; nothing reads it now.
- **Values are written as the schema parses them**, so fields the schema does not declare are dropped and absent fields take their defaults. A group key (`display`, `composer`, `pascal`) is replaced whole, like every other key: §5.5 says values overwrite.
- **The preview leaves skipped keys off the list**, so its count is what the import will write; the import still counts them as skipped when no selection is sent.
- **`id-fields.ts`'s `bespoke` note** for the `instanceSetting` entries now names `planInstanceSettingImport`. `data-and-jobs.md` gained one sentence on the import door, and `DDL.md`'s class table and import paragraph were brought up to date (they described the export before this phase).
- **An export from this version read by an older Quilltap** (4.16 or before): the older importer ignores `refs` and writes every record unvalidated, preference keys included. It reads its settings from its `chat_settings` row, so the imported preference keys sit unread, carrying the exporting instance's profile ids, until that instance upgrades to 4.17, when the fold keeps them over the row (`ON CONFLICT DO NOTHING`) and the stale profile ids read as missing profiles. The help page says to upgrade before importing. The JSON schema's `additionalProperties: false` on the record is not checked by the importer (only the AI character import validates against the schema).
- **Found, not fixed:** `memoryConsolidation.connectionProfileId` names a connection profile but is not among the registry's `idFields` (§5.1 omits it, and its schema is `z.string()`, so `id-fields-guard.test.ts` cannot see it). It travels as a raw id and is not remapped by a new-account restore; on another instance it names nothing and consolidation falls back to the cheap LLM with a warning in the log. Adding it is one `idFields` entry plus the guard test's pinned list, and changes restore as well as import.
- **Tests.** New: `instance-settings-portability.test.ts` (the §7 cases, tag-style re-keying and cap overrides, and the preview). Edited: `portable-settings.test.ts` as §7 says (the preference keys now travel; the one-shot markers and an unregistered key do not; the exclusion-list case became a declaration case over the registry's key lists), and `character-generation.test.ts` and `chat-parallel-calls.test.ts`, whose "is portable" case read the removed constant and now asks `isPortableInstanceSettingKey`.

### Phase 5 (S6.P5), 2026-12-09

Landed as §5.7 specifies, in today's orders. `lib/settings/chat-ladder.ts` (domain layer, pure, client-safe, no logging) holds `CHAT_SETTING_LADDER`, a total record over 17 names (`agentMode`, `answerConfirmation`, `coreWhisperEnabled`, `coreWhisperInterval`, `webSearchProvider`, `lanternImageAlerts`, `showThinking`, `turnSkipping`, `freshnessWindowMs`, `storyBackgroundImageProfile`, `brahmaInlineProfile`, `timestampConfig`, `imageProfile`, `roleplayTemplate`, `avatarGeneration`, `disabledTools`, `compositionMode`), each with only the rungs §5.7 shows, its fallback and its timing; `resolveChatSetting`, `chatSettingCandidates` (with `skip`) and the codecs (`decodeOnOffOverride`, NULL unset, empty id unset). A `creation` row's chat rung reads the request when there is one, else the chat's stored value, which is how the turn's timestamp fallback (chat, then instance) uses row 12. `lib/settings/chat-ladder-context.ts` (server-only) has `loadChatLadderContext` (project, the named character, `getInstanceSettings()`, the keyed default image profile on request; each failed read is absent with a warning; reads only, so it runs in the job child) and `loadInstanceDefaultImageProfileId`. Row 10 keeps the instance's Story Backgrounds profile ahead of the project's.

The orders, read on `HEAD` (e3e5273ef) before each move, and the ladder's:

| # | Resolver (file) | Order on `HEAD` | Ladder |
|---|---|---|---|
| 1 | `resolveAgentModeSetting` (`agent-mode-resolver.service.ts`) | instance `agentModeSettings.defaultEnabled` (default off), overwritten in turn by character, project, chat when not null: chat → project → character → instance → off | same; `maxTurns` and the flavour stay in the resolver; source `instance`/`default` reported as `global` |
| 2 | `isAnswerConfirmationActive` and `maybeConfirmAnswer` (`answer-confirmation.service.ts`), `message-finalizer.service.ts` | chat `'ON'`/`'OFF'` → project `'ON'`/`'OFF'` (read only when the chat's override is empty) → instance `enabled === true`, which the finalizer sets false for a stopped turn | same; the project is still read only then; the finalizer asks the instance rung alone |
| 3 | `resolveCoreWhisperConfig` (`core-whisper.ts`), on/off | chat `??` character `??` instance `??` on | same |
| 4 | the same, cadence | chat `??` instance `??` 12 | same |
| 5 | `resolveSearchProvider` (`web-search-handler.ts`) | chat → project → instance → every other installed provider in registration order; an empty name, an uninstalled provider or one with no key is passed over | the three levels from `chatSettingCandidates`; the pass-over and the automatic tail stay in the handler |
| 6 | `isLanternImageAlertEnabled` (`lantern-notifications/resolver.ts`) | chat `!= null` → project `!= null` → off | same |
| 7 | `SalonView.tsx`, thinking | chat `??` instance `thinkingDisplay.defaultVisible` `??` on | same |
| 8 | `SalonView.tsx`, `turn-preparation.service.ts`, `actions/turn.ts`, turn skipping | `chat.turnSkippingEnabled !== false` | chat → on |
| 9 | `autonomous-room.service.ts` and `autonomous-room-schedule-tick.ts`, two copies | chat `??` instance `??` 12 h | same, one copy (`DEFAULT_FRESHNESS_WINDOW_MS` in the ladder) |
| 10 | `resolveImageProfileForChat` (`profile-resolution.ts`) | chat → instance Story Backgrounds → project (read only when reached) → the user's default (key checked, owner not); each other candidate must exist, be the user's and have a key | same, by `walkChatSetting`, which loads the project and the default only when it reaches them |
| 11 | `resolveBrahmaConnectionProfileForProject` (`inline-profile.ts`) | project → `brahmaConsole.inlineConnectionProfileId` → default tool-enabled profile; a stale or tool-less id falls through | same, by `walkChatSetting`; the instance setting is read only when the project gives nothing |
| 12 | `resolveCastingDefaults` (`opening/defaults.ts`), timestamp; `context-builder.service.ts` at use | request `??` primary character `??` instance `??` null; at use chat `\|\|` instance `\|\|` null | same |
| 13 | the same, image profile | request (an explicit null kept) : project `??` primary character `??` keyed default (read only when reached) | same, by `walkChatSetting` |
| 14 | the same, roleplay template | request (an explicit null kept) : project `\|\|` instance `\|\|` null | same |
| 15 | the same, avatar generation | autonomous → off; else request `??` project `??` null | same; the autonomous rule stays in the caster |
| 16 | the same, disabled tools | project `\|\|` [] for each list | same |
| 17 | the same, composition mode | instance `??` off | same |

No row of §5.7's "today" column contradicted the code.

Departures and additions:

- **The context's types.** `ChatSettingContext.instance` is an optional `InstanceLike` (the fields the rungs read), not a required `InstanceSettings`: the resolvers accept null settings and partial objects today, and two rungs read setting keys outside `InstanceSettings` (`webSearch`, `brahmaConsole`). `chat`, `project`, `character` and `request` are structural too (`ChatLike` …), so the client's chat type and a create request fit; `lib/settings` (domain) cannot import `CreateChatInput` from `lib/chat`.
- **`walkChatSetting`**, beside `chatSettingCandidates`: rows 10, 11 and 13 read their project, instance setting or default image profile only when the walk reaches them, and the existing tests pin that (`profile-resolution.test.ts` asserts the project is not read when the chat's profile draws). The default image profile is the `default` rung of rows 10 and 13 (`ctx.instanceDefaultImageProfileId`).
- **Where `loadChatLadderContext` is used:** the agent-mode toggle (`actions/agent-mode.ts`), which loaded the same three by hand; casting uses its `loadInstanceDefaultImageProfileId` (the helper moved from `defaults.ts`; its warning now reads `[ChatLadder]`). The chat GET handler is unchanged until Phase 6.
- **The grep-test** derives a pattern per `LADDER_RUNG_FIELDS` entry (`group.field` for an instance key's field; a name the chat row shares — `answerConfirmationOverride`, `webSearchProviderName`, `coreWhisperEnabled` — only on a receiver named for a project or character). It cannot see a read through a getter's result (`(await getWebSearchSettings()).providerName`) or of a sub-object passed in (`globalSettings.enabled`). Besides §7's allowances it lets through the Almanack (`lib/tools/almanack/`) and the help chat's settings tool, which report the instance settings themselves; the key registry; the start-up template re-key; the API routes for projects, characters and settings; the Markdown export (`lib/export/` and its route, whose transcript falls back chat → instance → the built-in format); and `orchestrator.service.ts`, which hands the instance timestamp format to `buildMessageContext`.
- **Row 15's fallback** is null ("not set", which a chat reads as off), as the code has it; §5.7 writes "off".
- **Malformed instance values:** an `agentModeSettings` without `defaultEnabled` now resolves to false where it resolved to `undefined`; both read as off.
- **Existing tests:** none edited.

### Phase 6 (S6.P6), 2026-12-09

Landed as §5.7 specifies. Row 10 (`storyBackgroundImageProfile`) reads chat → project → instance Story Backgrounds profile → the instance default image profile; no other row's order changed (every other row was already in rule order, as the Phase 5 table shows). `LADDER_RUNG_FIELDS` lists row 10's two fields in the new order. `resolveImageProfileForChat` needed no change beyond its comment: it walks the row. No migration (§8 item 15); a project chat with no image profile of its own draws with the project's profile from the next background on.

`lib/settings/chat-ladder.ts` gained `LiveChatSettingName` and `LIVE_CHAT_SETTING_NAMES` (the eleven `live` rows), `InheritedChatSetting` / `InheritedChatSettings`, `resolveInheritedChatSettings(ctx, names)` (every live row with `skip: ['chat']`, `sourceName` the project's or character's name) and `resolveChatSettingWithInherited(name, chat, inherited)` (the chat's own value through its rung's codec, else the inherited one: how the client gets the value in force without a `??` chain). `loadChatLadderContext` takes `settingKeys: true` to read `webSearch` and `brahmaConsole` beside `getInstanceSettings()`, each failed read absent with a warning. The chat GET loads the context once (project, first character seat, instance settings, the keyed default image profile, the two keys), takes `projectName` from it, and answers `inheritedSettings` with a debug log of the sources; `resolvedAgentModeEnabled` and `agentModeSource` are gone and `agentModeEnabled` is the stored value (null when the chat inherits; it was `?? false`). The contract declares no response shape for the GET, so it is unchanged; `API.md` has a hand-written note.

The sidebar (`components/chat/ChatSidebar.tsx`), worded by `components/chat/inherited-setting-label.ts`: Answer Confirmation, Core Whisper Offering and Cadence, Thinking, Web Search (through a function `inheritLabel` on `WebSearchProviderSelect`, which knows the providers' display names) and Announce Generated Images read "Inherit (on, from project Harbour Lights)", "Inherit (off, from Settings)", "Inherit (off, default)", "Inherit (never, from character …)", "Inherit (12 turns, from Settings)", "Inherit (Brave, from project …)", "Inherit (automatic, default)"; plain "Inherit" without `inheritedSettings`. No new class. The project page's Avatar Generation and Announce Lantern Images options read "Not set (off)".

Departures and additions:

- **The agent-mode badge.** It has no Inherit option (a click sets the chat's own value), so while the chat has none a note under it reads "Inherited (on, from project Harbour Lights)" and the badge is `aria-describedby` it. The Salon seeds the badge from `resolveChatSettingWithInherited('agentMode', chat, chat.inheritedSettings.agentMode)`. The `toggle-agent-mode` action still answers `resolvedAgentModeEnabled` / `agentModeSource` (§5.7 names only the GET); the client no longer copies them onto the chat.
- **Where the label is absent:** Turn Skipping (a switch with no Inherit; chat → on), the freshness window (set in the enclave editor, not the sidebar), the inline `@Brahma` profile (no chat rung) and the Image Provider (row 13, copied at creation; its empty choice is "None"). `inheritedSettings` still carries every live row, these included.
- **"Default" is rare for the instance-backed rows.** `getInstanceSettings()` fills every default, so agent mode, answer confirmation, Core whisper, cadence and thinking reach the instance rung and say "from Settings" when nothing nearer is set; "default" shows for Lantern announcements and web search (automatic), which have no instance value. The help examples follow what the screen shows.
- **The character rung** in `inheritedSettings` is the first character seat, as the agent-mode toggle and the old GET read it. Per-turn rows (agent mode, Core whisper on/off) use the responding character at use, so in a multi-character chat the label can name a character whose setting another speaker does not share; `help/core-whisper.md` says so.
- **What Inherit "gives"** is the first set rung. Web search and the two profiles pass over a candidate that cannot run at use; the label does not check that (the web search help says the next is tried).
- **Two more UI texts** changed for row 10: the project page's Default Image Profile description ("…and paints the story backgrounds of any chat here that has no profile of its own, ahead of the Story Backgrounds card's choice") and the Story Backgrounds card's profile help ("A chat's own image profile is used first, then its project's default image profile. If neither is set, this one is used, then your default profile.").
- **Help:** the pages of §5.9. `story-backgrounds.md` also lost a note about a card help text that mentions "the character's image profile" (no such text exists).
- **Tests.** `chat-ladder.test.ts`: row 10's table entry flipped (§7), and two cases that listed row 10's candidates in the old order (`chatSettingCandidates` "lists every set rung in order", `walkChatSetting` "passes over a candidate…") changed for that order only; new cases for `LIVE_CHAT_SETTING_NAMES`, `resolveInheritedChatSettings` and `resolveChatSettingWithInherited`. `profile-resolution.test.ts` pinned nothing of the old order (its "falls back to story background settings" case has no project); two cases added (the project ahead of the card; the card when the project's profile has no key). `get.test.ts` gained two cases (`inheritedSettings`, the null `agentModeEnabled`). New: `__tests__/unit/components/chat/chat-sidebar-inherit-labels.test.tsx`. The ladder grep-test needed no allowance: the GET and the sidebar read no rung field.
