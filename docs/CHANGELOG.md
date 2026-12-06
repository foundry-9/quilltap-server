# Quilltap Changelog

## Recent Changes

### 4.16-dev

#### Fixes: tool calls beside the final answer, garbled streams, Home avatars, the avatar menu (#453, #456, #468, #464)

- **Tool calls sent beside `submit_final_response` now run** (#453). `runToolLoopCore` (`lib/services/agent-loop/tool-loop-core.ts`, under the Brahma Console, Calliope and the one-shot loops) dropped every other call in a response that also submitted the final answer. It now runs them through `processToolCalls` before finishing and records the results through `afterToolResults` (the console saves them as tool rows). There is no follow-up model turn, so the results are not fed back to the model. `beforeToolStep` is skipped for these calls because the turn's prose is the final answer.
- **A garbled provider stream is retried once on the same profile** (#456). New `isTransientStreamDecodeError` (`lib/llm/fallback/engine.ts`) matches mid-stream decode failures such as NanoGPT's "Upstream emitted malformed tool call data that could not be repaired." `attemptHardErrorFailover` (`lib/services/chat-message/provider-failover.service.ts`) retries the same profile once for these errors before walking the fallback chain, so a turn with no understudy configured no longer fails on a one-off glitch. The retry shows a "retrying" status and is recorded on the route trail. Other provider errors are unchanged.
- **Home chat cards show avatars picked from Avatar Rolls** (#468). `enrichChatsForList` (`lib/services/chat-enrichment.service.ts`) looked up character avatars only as vault links. A roll's avatar is a `files` row, so "Where You Left Off" and Recent Conversations showed a lettered placeholder. The batch now also asks the `files` table for avatar ids, the same two paths `resolveCharacterAvatar` uses.
- **The character page's avatar menu opens beside the avatar, clear of the navigation rail** (#464). `fixedMenuPlacement` / `useFixedMenu` (`hooks/useFixedMenu.ts`) and `ItemActionMenu` take a new `align` (`'end'`, the default, or `'start'`). The avatar menu in `CharacterHeader` uses `'start'`, so it opens rightward from the avatar's left edge instead of right-aligning into the rail with its labels cut off.

#### Fixes from the 4.16.0 fresh-instance startup test

- **Profiles made before 4.16 no longer keep the `[Name]` prefill from the old default** (#455). New migration `reset-default-multi-character-prefill-v1` sets every stored `multiCharacterPrefill = 1` to NULL ("never chosen", now off). The old rule wrote its default into the column at create time, and the profile editor re-seeded the box on every provider or model change, so a stored 1 could not be told from a choice. Rows at 0 or NULL are untouched. A user who wants the prefill back ticks the box once.
- **A Wardrobe Preview goes into the character's photo album** (#465). The builder said the Preview kept the portrait in the character's photos, but `preview-avatar` (`lib/wardrobe/routes/preview-avatar.ts`) saved it only under `images/history/` (Avatar Rolls), so the photo count and Photo Gallery stayed empty. After writing the roll, the route hard-links the same bytes into `photos/` through `saveFileToCharacterGallery`, as "Keep in the photo album" does for a roll, and returns `albumLinkId`. A failed album copy is logged and the preview is still returned. `AvatarGenerationPane` refreshes the character's photos and avatar-rolls queries after a preview.
- **A restore keeps each row's `createdAt` and `updatedAt`** (#454). `lib/backup/restore/restore.ts` dropped the archived timestamps and called `create(data, { id })`, so every restored memory, chat, character, project, group, template, folder, profile, doc-store row and Wardrobe item was dated to the restore. Recency weighting, episodic recall and every "N days ago" then treated a restored history as new. New `archivedTimestamps(row)` passes the archive's values through `CreateOptions` at every restore create. A chat's `updatedAt`, which `addMessage` stamps while the transcript is replayed, is written back with the re-derived `lastMessageAt`. The field-fidelity tests now check the timestamps.
- **The restore help page says the profile name stays with the instance** (#463). The Home greeting reads the instance's own profile, which a backup does not carry; `help/system-backup-restore.md` now says so and points to Profile Settings.
- **A help-doc section that hits a transient embedding error is retried** (#457). `embedHelpDocSections` (`lib/background-jobs/handlers/embedding-generate.ts`) counts transient section failures (anything `isPermanentEmbeddingError` does not match). While the job has attempts left, the handler throws so the queue retries the whole doc with backoff. On the last attempt the sections that embedded are kept, as before. A section that fails permanently is still skipped without a retry.
- **A full re-index no longer warns about the embedding jobs it removed** (#459). When `markCompleted` / `markFailed` (`lib/database/repositories/background-jobs.repository.ts`) find no claimed row, new `logIgnoredOutcome` logs at `debug` if the row is gone (`EMBEDDING_REINDEX_ALL` deletes running jobs on purpose) and keeps the `warn`, now with the row's status and attempt, for a stale claim.
- **Search during a re-embed no longer advises re-applying the embedding profile** (#460). New `logEmbeddingSearchDegraded` and `isEmbeddingReindexInProgress` (`lib/embedding/search-degradation-log.ts`) log a dimension mismatch at `debug` while an `EMBEDDING_REINDEX_ALL`, `EMBEDDING_REFIT` or `EMBEDDING_GENERATE` job is pending, running or awaiting a retry; genuine drift still warns. Used by the knowledge and lore tiers, the vault conversation-summary search, `search_scriptorium` and memory recall's mismatch check (`lib/memory/recall/gather.ts`, which no longer marks the mismatch as warned while a re-embed runs).
- **Usage-counter writes no longer trigger the job child's read-your-writes warning** (#461). `SIDE_EFFECT_COUNTER_WRITES` (`lib/background-jobs/child/child-repositories-proxy.ts`) leaves `connections.incrementUsage`, `chats.addCallUsage`, `chats.addEstimatedCost` and `llmLogs.create` out of the same-table match. Any other buffered write on the table still warns. The `conversationChunks.upsert` then `findByInterchangeIndex` case is unchanged.
- **A second `/settings?section=…` link while The Foundry is open moves it to the section** (#467). `WorkspaceIntent` latched after its first `?open=` intent and dropped every later one while `/workspace` stayed mounted. It now remembers the last intent's query string and clears it when the URL is back to bare `/workspace`.
- **The Brahma Console shows the first question of a new conversation at once** (#469). Opening the conversation loaded its transcript, which raced the question's POST and replaced the optimistic bubble with an empty list until the answer arrived. That first load (`loadMessages(chatId, { keepOptimistic: true })`, `components/brahma-console/BrahmaConsolePanel.tsx`) keeps any optimistic message the server has not recorded yet.
- **The `[Name]` multi-character prefill is off by default.** New `DEFAULT_MULTI_CHARACTER_PREFILL` (`false`, `lib/llm/multi-character-prefill.ts`) replaces `defaultMultiCharacterPrefill`, which turned it on for every model but Claude and thinking turns. New profiles (the setup wizard's included) start unticked, and a profile that never chose (`null`, older rows and old imports) resolves to off. A stored choice is unchanged, and the checkbox is still there for a model that needs the firmer anchor. A fresh instance's NanoGPT `deepseek-ai/DeepSeek-V3.1` profile answered the opening greeting with `<｜begin▁of▁sentence｜>` and scraped-web text because of the trailing `[Lorian]` assistant message. The profile editor no longer re-seeds the box from the provider and model; the Claude and thinking warnings stay. `profileUsesNamePrefill` takes only the profile.
- **The first turn of a chat no longer repeats Prospero's opening briefing.** `reinjectProsperoContext` (`lib/services/chat-message/turn-preparation.service.ts`) counted every message and refreshed on each multiple of `projectContextReinjectInterval`. The opening's staff rows (the general briefing, a vault whisper per character seat, the Host's user-character intro, attire whispers) came to exactly 5 on a fresh instance, so the greeting turn posted the Quilltap General briefing and the vault whisper a second time. The refresh now counts conversational messages (staff rows left out) since the last Prospero context briefing; a chat that has never had one keeps the plain cadence.
- **A plugin turned off stays off after a restart on a passphrase-protected instance.** The unlock page's theme requests start the plugin system while the database is still locked. The saved on/off choices could not be read then (the repository reports the failed read as no rows, and logged "file is not a database"), so every plugin took its manifest default, and the instrumentation's load after the unlock was a no-op because the plugin system was already up. The job child read the choices correctly, so the server and the child disagreed. `applyStoredPluginEnablement` (`lib/plugins/enablement.ts`) no longer reads while `startupState.isLockedMode()`; it records the choices as owed, and new `settleDeferredPluginEnablement` applies them to the live registry on the next `initializePlugins()` after the unlock. The bug shipped in 4.15.0 with the saved switch (#369).

#### Hardening

- **A custom tool's `"instance"` research reach is limited to runs the operator starts.** `resolveConsultReach` (`lib/pascal/llm-research.ts`) grants it only when `invokedBy` is `user` (Run Tool, the chat's tool popup, the bench); a run started by a model or a trigger phrase gets `{ ok: false }` and the tool's `errorMessage`. `"chat"` reach is unchanged.
- **`run_sql` withholds the `api_keys`, `users` and `plugin_configs` tables for every caller.** The handler reads the prepared statement's program (`EXPLAIN`) and refuses one that opens any of them in the main database; the schema-error hint no longer lists them.
- **Hardened the environment of child processes.** New `childProcessEnv` (`lib/process/child-env.ts`) builds the environment for every process the server starts: terminal shells, `zip` / `unzip`, `ps` and the file browser. It leaves out `ENCRYPTION_MASTER_PEPPER` and `QUILLTAP_DB_PASSPHRASE`; the background-job child is the one exception. The in-terminal `quilltap` command opens the database as before (the `.dbkey` file, `--passphrase`, or a prompt). A grep-test holds the callers.
- **The unencrypted `<db>.pre-sqlcipher.bak` copy left by encryption is removed at the next start.** New `sweepPreEncryptionBackup` (`lib/startup/db-encryption-converter.ts`) runs for all three databases at the start of Phase -0.5b, before any conversion, and deletes the copy only when the database is encrypted and opens with the key. A copy made by the running process is kept until the next start.
- **Tightened the request-origin check.** A browser `Origin` that differs from the request's `Host` is accepted when it equals `BASE_URL`'s whole origin (scheme, host and port), or when its host name matches a `QUILLTAP_ALLOWED_HOSTS` entry. New `allowedOriginsFromEnv` (`lib/api/request-origin.ts`).
- **The terminal stream's WebSocket upgrade authenticates first.** `handleTerminalUpgrade` (`lib/terminal/ws.ts`) runs `authenticateUpgrade` before it reads the session id or looks the session up, as the realtime stream does.
- **The curl plugin connects only to the addresses it checked** (`qtap-plugin-curl` 1.0.47). `validateUrlResolved` returns the addresses it resolved and approved, and new `pinnedFetch` (`plugins/dist/qtap-plugin-curl/pinned-fetch.ts`) sends each request and each redirect hop over Node's `http` / `https` with a `lookup` that answers from those addresses, as `lib/net/safe-fetch.ts` does. Response bodies are still decoded (gzip, deflate, br) and capped as before.

#### Fixes from the 4.16.0 bug hunt: whispers, private tool results and disguises

- **Private tool results always name the calling seat.** `computeToolMessageTargets` (`lib/services/chat-message/tool-execution.service.ts`) whispered `search`, `read_conversation` and shared-off vault reads to the operator's seat only; with no operator seat (an all-character autonomous room) the target list was empty, which every reader treats as public, so the result reached every character. The list is now the caller's seat plus the operator's seat when there is one.
- **A disguised wearer's vault read stays private when shared vaults are off.** The disguise narrowing (`disguisedVaultTargets`) now applies only when the read would otherwise be public (shared vaults on); with shared vaults off the read goes to the caller and the operator, as any vault read does.
- **Whispers no longer reach the memories of characters who did not hear them.** Turn extraction (`ctx.transcriptFor`, via new `transcriptVisibleTo` in `lib/services/chat-message/turn-transcript.ts`) and the fold OTHER pass (new `stretchHeardBy`, `lib/memory/extraction/window.ts`) leave out every whisper the holder's seat neither sent nor received. The episode pass, one call shared by every present character, leaves out all whispers (`stretchHeardByRoom`). Turn slices now carry each message's audience (`parts`).
- **A memory about a disguised character keeps its subject.** The name-presence check (`applyNamePresenceCheck`, `lib/memory/admission/prepare.ts`) counts the names and aliases of the subject's disguises the holder was in on (new `disguiseNamesKnownTo`, `lib/disguises/memory-names.ts`), so "Pell slipped the key…" written about Wren in disguise is no longer re-filed as the holder's own memory.
- **`generate_image` resolves appearances from what the room heard.** `resolveAppearances` (`lib/tools/handlers/image-generation-handler.ts`) reads `extractRoomConversation(...).slice(-20)`, as the story background does, instead of every USER/ASSISTANT row, so whispers and inform records no longer reach the appearance model.
- **A failed disguise ledger write no longer leaves a half-made change.** An arriving seat whose ledger row was not written arrives as itself (`lib/disguises/arrival.ts` now checks `record()`'s null). Putting on, changing and taking off a disguise delete the Host announcement when the ledger write fails (`recordAnnounced`, `lib/disguises/wear.ts`).

#### Fixes from the 4.16.0 bug hunt: avatars, backdrops and the Atlas

- **Two avatar jobs for one chat no longer drop each other's binding.** The avatar job wrote the chat's whole `characterAvatars` map from the snapshot it read at start, so when a held refresh released several jobs at once the later commit lost the other character's entry. New `chats.setCharacterAvatar(chatId, characterId, entry)` merges one key against the live row; in the job child it is a buffered write the parent replays in order.
- **A cached avatar painted by an uncensored profile is not reused in a chat that may not use one.** `lookupCachedAvatar` (`lib/image-gen/avatar-cache.ts`) takes `allowUncensored` and skips rows whose `generationModeration` is uncensored when it is false. The avatar job allows it when the chat's Concierge policy allows failover (Moderated or Unmoderated, on duty) or the chat's own image profile is uncensored; a Locked chat, or one with the Concierge off duty, paints its own.
- **"Try uncensored" on a refused backdrop no longer goes back to the painter that refused.** The Salon sends the refusal bubble's id (`refusalMessageId`); `retry-image-uncensored` excludes every image profile on that bubble's trail, and the job (`excludeImageProfileIds` on the payload) excludes them again at run time. Before, only the chat's own image profile was excluded, so an Unmoderated chat whose desk refused was handed back to the same desk.
- **A disguise's name is a person, not an Atlas thing, in pictures.** `generate_image` treated a `{{Name}}` placeholder as a person only if a workspace character answered to it, so a seat's disguise that shared a term with an Atlas entry was rewritten to the entry; it now counts every seat's outward names (`personTerms` with the room cast, re-exported from `lib/atlas/image-reference.ts`). The story background now passes the whole room's cast to `resolveAtlasImageReferences`, so a disguised seat that is in the room but not in the picture is not offered to the crafter as a thing.

#### Fixes from the 4.16.0 bug hunt: document stores and item transfers

- **Converting a folder store to a database store no longer deletes files the database already held.** `convertMountPointToDatabase` (`lib/mount-index/conversion.ts`) read every link from disk and deleted the link (and its only copy) when the read failed, including blobs a folder store keeps in the database (Console attachments, `assetStorage: 'database'` writes). It now keeps those links as they are, drops a link only when the disk reports the file gone (`ENOENT`), refuses an unreachable store folder before reading anything, and throws `ConvertIncompleteError` when any file could not be read or the index list comes back short of a strict count. `convertStoreToDatabase` answers that as `INCOMPLETE` and leaves the store folder-backed.
- **A forced write replaces the file in place.** `writeFile` with `force` (`POST /api/v1/mount-points/[id]?action=write`, `quilltap docs write --force`) and `storeMountFile`'s `force` deleted the existing file before writing, so a failed write (full disk, unreachable folder, Inventory title lint) lost the original, and a successful one in a database store replaced the link, losing its chunks, embeddings, caption and policy flags. A database store now upserts the link at the path (keeping its id); a folder store writes a temporary file, checks it and renames it over the original (`writeFsFileBytes`'s `replace`). A file's other names under a disk hard link no longer follow a forced overwrite (they did not before either, since the file was deleted first).
- **The boot scan no longer walks a store converted while it ran.** `scanAllMountPoints` (`lib/mount-index/scan-runner.ts`) now re-reads each store just before scanning it, skips one that was deleted, disabled, changed kind or is being converted, and claims it with `beginScan` (skipping a store another operation holds). `scanMountPoint` takes `{ claimed: true }` and leaves the claim's mark alone.
- **Deleting a store re-checks for a conversion or scan inside the delete.** `deleteStoreCascade` takes `refuseWhileBusy` and checks the store's status in the same transaction that deletes it (`StoreBusyError`); `deleteStore` uses it, so a claim taken while the watcher was being stopped is answered `CONFLICT` and the store and its watcher stay.
- **Two moves of one item to different tiers no longer both succeed.** When the item transfer kernel (`lib/mount-index/item-transfer.ts`) finds its source delete removed fewer items than it moved, it puts back at the source whatever it did remove, takes back what it landed, drops its carried picture links and answers 409 (`ItemMovedElsewhereError`, code `MOVED_ELSEWHERE`). Before, the loser answered 500 and the item was in two tiers.
- **An unfinished move drops the picture links it carried.** A move refused at the destination, beaten to the source, or stopped part-way through the picture carry now removes the links it wrote at the destination (new `discardMovedImages`, `lib/wardrobe/item-images.ts`, bound as each family's `discardMoved`); the carry loop is inside the take-back. Links are kept when the destination holds the item's id after the take-back (another transfer landed it there).
- **Archiving an Inventory object from its editor puts it down for everyone carrying it.** The Inventory item `PUT` with `archived: true` now calls new `dropCarriedByEveryone` (`lib/inventory/equip.ts`, over new `chats.findInventoryCarriers`), so a restore no longer re-equips it. An object on a shared shelf is dropped from every character's carried set; moving an object between tiers still keeps it carried.
- **A forced copy replaces the destination in place.** `copyFile` with `force` (`lib/mount-index/file-ops.ts`) deleted the destination before copying, so a copy that then failed lost the file there, and one that succeeded minted a new link (losing its id, chunks, caption and policy). An existing destination is now written through `writeDestBytes` with `overwrite` in every store pairing, as a forced write is; a folder destination is re-indexed in place. A forced copy between two database stores now reports `byte-copy` (it lands on the shared content row as before).

#### Fixes from the 4.16.0 bug hunt: characters, Rename / Replace and archiving

- **A character's Rename / Replace goes through the Search & Replace doors.** `runCharacterRename` (`lib/services/character-rename.service.ts`) wrote memories with a bare `memories.update`, so a renamed memory kept a vector for its old text, the frozen archive and the Commonplace Book mirror were not refreshed, and nothing was announced; it now uses `rewriteMemories` (each row through `updateMemory`), one pass per replacement pair in order. Message bodies go through `replaceInChatMessages` (spoken USER / ASSISTANT rows only, every rewrite validated before any is written); before, TOOL and SYSTEM rows were rewritten too, and a replacement holding `"` or `\` broke a tool row's JSON. The executed run holds the shared run lock (#441) and answers 409 while the Library's Search & Replace runs. A memory matched only in its keywords now counts in the preview and the totals. The response gains `errors` (memories whose new text could not be embedded, chats that failed), shown in the toast.
- **Prompt names and scenario descriptions survive their own frontmatter.** `buildSystemPromptFile` / `buildScenarioFile` (`lib/characters/vault/layout.ts`) wrote a value plain unless it held `:`, `#`, a quote or a newline, so a prompt named `[NSFW] Romance`, `*Default*`, `1984`, `true` or `null` vanished or changed on read, and a scenario description like `[OOC] a quiet scene` broke the whole block (the id fell back to the path hash; `archived` and the description were lost). A value is now written plain only when the YAML reader gives it back unchanged, and double-quoted otherwise.
- **Two prompt or scenario files claiming one id no longer send edits to the wrong file.** A Scriptorium copy, a folder copy or a hand edit could leave two files in `Prompts/` or `Scenarios/` with the same frontmatter `id:`; both were read with that id, and `updateSystemPrompt` / `updateScenario` edited whichever came first by path. New `separateDuplicateItemIds` (`lib/characters/vault/parsers.ts`), run by every folder read (`parsePromptFilesByPath`, `parseScenarioFilesByPath`, `listFolderItems`): in path order the first file keeps the id and each later one takes its path-derived id, which the next write stamps into the file.
- **Archiving and rehydrating a character keeps each chat seat's status.** The archive parked every seat at absent (clearing a removed seat's `removedAt`) and the rehydrate set every absent seat active, so removed, silent and stepped-away seats came back active. The archive now leaves removed seats alone and records each parked seat's status in new participant field `archivedFromStatus`; the rehydrate restores it (a seat from an older archive, with no record, comes back active as before). Seats are parked after the tombstone commit, so a failed commit changes no chat. `setParticipantStatus` takes `{ archivedFromStatus }` and keeps a removed seat's `removedAt` when it is set to removed again.
- **The archive prune keeps the pictures chats still draw.** `pruneVault` (`lib/characters/archive-service.ts`) now keeps every image in the character's per-chat avatar timeline (new `avatarTimeline.findImageIdsForCharacter`) and every disguise portrait in the ledger's snapshots for rows the character wore or whose disguise came from the vault (new `disguiseTimeline.findPortraitImageIdsFor`), including images under `Disguises/`.
- **A character's edit of her own core file or system prompt reaches her running chats.** The doc tools' managed-file note said such an edit was live from her next turn, but the turn reads the chat's compiled identity stack, which nothing rebuilt. `managedFieldNoteFor` (`lib/tools/handlers/doc-edit/shared.ts`) now rebuilds her seats' stacks (`recompileCharacterSeats`) after a write. In the job child (an autonomous room's turn), where it cannot, the note says running chats may keep the earlier version. A scenario's note no longer claims it is live from the next turn.
- **The default-prompt column write no longer rewinds the character row.** `syncDefaultPromptColumn` (`lib/database/repositories/characters.repository.ts`) wrote back the whole row it read before the prompt files were written, which could undo a change made in between (a rename, `archivedAt`). It now writes `defaultSystemPromptId` and `updatedAt` only.
- **The character optimizer refuses an archived character.** `runCharacterOptimizer` throws `CharacterArchivedError` after loading the character, so `?action=optimize-stream` in suggestions-file mode no longer writes into a tombstone's vault.
- **The scenario picker agrees with the character when two scenario files claim one id.** The character tier of the scenario location (`characterLocation`, `lib/scenarios/location.ts`) parsed each file alone, so `list` showed two scenarios with one id and `read(path)` of the later file disagreed with the hydrated character. Both now apply `parseScenarioFilesByPath`'s separation (the first file in path order keeps the id; each later one takes its path-derived id).

#### Fixes from the 4.16.0 bug hunt: workspace tabs, file caching, auto-lock, Search & Replace and the CLI

- **A deep link into a drilled-in workspace tab opens the new entry fresh.** The Prospero, Aurora (group and character) and Scriptorium tabs rendered their in-place detail view without a `key`, so a deep link that swapped the tab's payload reused the instance: a project's unsaved draft (`useDraft`) carried over and Save wrote it to the other project, and dialog state seeded from the first entry stayed. The detail views are now keyed by their id.
- **Files served by id are revalidated instead of cached for a year.** `GET /api/v1/files/[id]`, its thumbnail action and `/api/v1/files/proxy/[...key]` sent `Cache-Control: public, max-age=31536000, immutable`, but an overwrite upload keeps the fileId and an edit on disk keeps the storage key, so the browser kept the old bytes. They now send `private, no-cache` with an `ETag` of the row's sha256 and size (plus the edge for a thumbnail) and answer a matching `If-None-Match` with 304 without reading or generating anything. New `REVALIDATE_CACHE_CONTROL`, `storedBytesETag`, `ifNoneMatchHits` and `notModifiedResponse` in `lib/api/serve-stored-bytes.ts`. (A thumbnail cached on the server is still dropped only by an overwrite upload, not by an edit on disk.)
- **An idle background tab no longer locks Quilltap while you work in another tab.** `AutoLockProvider` kept a per-tab idle clock. Tabs now share their latest activity through `localStorage` and a `BroadcastChannel` (`quilltap-autolock`), and the idle check reads the shared clock before it warns or locks.
- **A replace refused because another is running says so and follows it.** A 409 from `global-execute` showed the partial-run warning ("Some records may already have been rewritten"), though nothing had been written. The Library's Search & Replace now says another replacement was already under way and re-runs the mount-time attach (`attachToRunning` in `useGlobalSearchReplace`), so the page shows the running replace and can stop it.
- **Search & Replace no longer reports "0 changed" for a class it could not read.** The chat list (`chats.findByUserIdOrThrow`), the memory reads (`memories.findAllOrThrow`; `findMemoriesWithText` now uses `findByFilterOrThrow`, as its docstring said), the archived-character list (`characters.findAllRawOrThrow`) and the project and group lists (`readOwnedProjects` / `readOwnedGroups` with `{ strict: true }`) are strict, so a failed read lands in the engine's "could not be searched / rewritten" note. A project or group whose store cannot be read is left unchanged and reported (a preview note, a per-record failure) instead of silently skipped. New `findByUserIdOrThrow` (user-owned repositories), `findAllRawOrThrow` (store-backed repositories) and `_findAllOrThrow` (base).
- **The General-store migration no longer copies an image twice on a retry.** `move-general-doc-files-to-store-v1`'s `placeInStore` checked only the original extension and compared the original's sha256 with the stored WebP's, so after a failed archive move the retry stored `pic.png` again as `pic (2).webp`. It now checks every path the store may have written (`possibleStoredBlobPaths`) and compares with both the original's hash and the store's transcode of it (`transcodeBlobForStore`).
- **`quilltap db optimize` holds the instance lock while it runs.** It only checked the lock, so a server could start between the check and the VACUUM. It now takes it with `acquireWriteLock` and releases it in `finally`, as `maintenance run` does.
- **Ctrl-C on `quilltap start` shuts the server down gracefully.** The launcher forwarded SIGINT to the forked server, which had already received it from the terminal (same process group), so the server took it as a second signal and skipped its drains. The launcher (new `packages/quilltap/lib/signal-forwarding.js`) no longer forwards SIGINT when it is on a terminal; SIGTERM is still forwarded. As a defence, `shutDownGracefully` (`lib/process-lifecycle.ts`) ignores a repeat of the signal that began the shutdown within `SIGNAL_REPEAT_WINDOW_MS` (100 ms).
- **`quilltap docs write` without `--base64` no longer reports a false checksum mismatch for a converted image.** The multipart path compared the stored WebP's sha256 with the source and exited 1. It now judges the result as `--base64` does (new `judgeStoredWrite`, reading the stored path from `destPath`), notes the conversion, and adds `transcoded` to `--json` output.
- **`quilltap db --lock-clean` and `--lock-override` remove the lock under the claim mutex.** They rewrote and unlinked the lock without it, so a server claiming the lock at that moment could lose its fresh lock. They now go through new `removeLockUnderClaimMutex` (`lib/lock-helpers.js`), re-reading the lock inside the mutex: `--lock-clean` removes it only if the holder, start time and heartbeat are unchanged and it is still stale, `--lock-override` only if the holder and start time are unchanged. A busy mutex or a changed lock leaves it alone and exits 1. Removing a corrupt lock file goes through the same mutex.
- **A non-string `submit_final_response` no longer breaks the turn.** The tool loop took `(response as string) || prose`, so an object, array or number became the response and threw at the next `text.trim()`. New `submitFinalResponseText` (`lib/services/agent-loop/tool-loop-core.ts`) takes a non-empty string, writes an object or array out as JSON, and otherwise uses the prose.

#### Docs: 4.16.0 release walk, documentation step

- **API.md.** `POST /api/v1/system/restore` is documented as it works: `?action=upload` with a raw `application/octet-stream` body, then `?action=preview` and the restore itself with JSON naming the `uploadId` (it had described a multipart upload). `GET /api/v1/files/[id]`, its thumbnail and `/api/v1/files/proxy/[...key]` document `private, no-cache`, the `ETag` and the `304`. The web search provider name is a `400` unless an installed plugin has it, on the settings, chat and project writes. New `?action=rename` section for a character's Rename / Replace, with `errors` and the `409`. Archive, rehydrate, Inventory archive, store convert and delete, forced `copy-file` and the Search & Replace `409` brought in line with the bug-hunt fixes.
- **Help.** `help/chat-settings-ai-services.md` says how Project Context Re-injection counts. `help/cli-docs.md` covers a converted picture's checksum and `copy --force` in place. `help/database-protection.md` says `db optimize` holds the instance lock.
- **README and About page.** Disguises, Search & Replace, the web search plugins and llama.cpp; the README's schema table gains `qtap-disguise.schema.json`, and its repository note no longer mentions a native application.
- **Rules.** `platform.md` covers plugin enablement while locked, `data-and-jobs.md` lock removal under the claim mutex, and `tools-and-consoles.md` who sees a tool result. The `[Name]` prefill's default is corrected in `DDL.md`, the export schema and `profile.types.ts`.

#### Docs: 4.16.0 release notes brought up to date again

- `docs/releases/4.16.0.md` now covers the work since its last update: the web search provider choice (global, project, chat), parallel calls in chats and in character generation, the name roster, Search & Replace stop and re-attach, and the fixes from the 4.16 review (#435 to #445). The bug count is now forty-eight, the migration count nine, and **Upgrading** gains the parallel-call defaults for local models and the new and changed API routes. `pubDate` and the signature are December 5, 2026.

#### Fixes from testing the web search, wardrobe and Search & Replace changes

- **A web search provider choice must name an installed search plugin.** `PUT /api/v1/settings/web-search`, a project's `webSearchProviderName` and a chat's answer 400 for a name no installed plugin has; before, any string was stored. An installed provider without a key is still accepted, and `null` always is. One check for all three: `isInstalledSearchProvider` (`lib/tools/web-search-provider-name.ts`), run in the chat and project `PUT` handlers and, as `InstalledSearchProviderNameSchema`, in the settings route. Restores and imports are not checked.
- When two moves of one wardrobe item race, the loser's refusal now reads "That item is already at the destination" instead of "Source and destination are the same".
- A store-stats refresh queued by a store's last writes no longer logs "Entity not found for update" when it runs after the store was deleted; `docMountPoints.refreshStats` skips a store that no longer exists.

#### The Wardrobe's transfer runs on the item transfer kernel

- `transferWardrobeItem` (`lib/wardrobe/transfers.ts`) is now a binding of `createItemTransfer`, like the Atlas, Disguises and Inventory transfers. It keeps its own source probing and route. The kernel gains `companions` (items that travel with the one transferred, landing first, each moved or copied) and `remapReferences`, which carry an outfit's components; `plannedOverrides` may be a function of the destination.
- The wardrobe's destination id check now runs inside the destination folder's write chain (`createInMount` takes a `guard`), so two concurrent moves of one item cannot both land. A refusal part-way through an outfit's transfer removes the pieces that had already landed and drops the pictures the copies had carried; before, they were left at the destination.
- A copy of an archived wardrobe item lands unarchived, as an Atlas, Disguise or Inventory copy does. A move keeps archived status.
- `WardrobeLocation.delete` and `deleteInMount` take a list of ids and return the ids removed, as the other families' locations do; a moved outfit and its components leave the source in one write.

#### Choose the web search provider: globally, per project and per chat

- **The `search_web` provider can be chosen at three levels** (Fixes #433). New **Web Search Provider** card under Settings → Games & Tools (`instance_settings['webSearch']`, `GET`/`PUT /api/v1/settings/web-search`), a **Web Search Provider** dropdown on a project's Model Behavior card (`webSearchProviderName` in `properties.json`) and a **Web Search** dropdown in the chat sidebar's Visibility section (`chats.webSearchProviderName`, migration `add-chat-web-search-provider-v1`). The narrower choice wins; nothing chosen keeps the old rule (the first registered provider that can run). Each picker offers only providers with an active key or none needed.
- **A chosen provider that cannot run, or whose search fails, falls through.** `resolveSearchProvider` now returns an ordered list: the chat's choice, the project's, the global one, then every other provider that can run, in registration order. `executeWebSearchTool` tries them in turn and moves on after a thrown error, a timeout or `success: false`; when all fail, the error names each provider tried. `WebSearchToolContext` carries `chatId` and `projectId`, which the Salon's tool executor passes; surfaces without a chat use the global choice. `isWebSearchConfigured` still answers whether any provider can run.
- **Results are formatted by the provider that ran the search.** `executeWebSearchTool` returns `providerName`, and `formatWebSearchResults(results, providerName)` uses that provider's `formatResults` (else the built-in formatter) instead of `getDefaultProvider()`.
- The project and chat fields travel in `.qtap` exports and backups; the global setting travels in the instance-settings export.

#### Duplicated logic from the 4.16 refactor review consolidated (#446)

- **Concurrency limiters.** `mapLimited` (`lib/utils/map-limited.ts`) is built on `createCallGate`, and once one item rejects it starts no item that has not begun. The storyteller round's `runWithCap`, the wardrobe prompt optimizer's worker pool and the memory dry run's pool are replaced by it; the dry run still stops taking turns when the client goes away.
- **AI Wizard entry points.** `runCharacterWizard` now runs `runCharacterWizardStreaming` and returns its `done` event, so the two no longer carry the same generation code. New `sendLoggedLLMMessage` (`lib/llm/logged-send.ts`) is the one "`provider.sendMessage` + `logLLMCall`" for the wizard's field and image-description calls, AI import's `callLLM` and the character optimizer. The optimizer now logs a call as soon as it returns, so an empty or unparsable answer is logged and counted too; optimizer records gain `finishReason`, wizard and AI import records gain `rawProviderUsage`.
- **Tool loops.** New `runToolLoopCore` (`lib/services/agent-loop/tool-loop-core.ts`) is the one per-turn tool loop for the console engine (`lib/services/console-engine/engine.ts`) and the one-shot loop (`one-shot-loop.ts`): force-final and nudge, call detection, `submit_final_response` extraction, the stuck guard (`StuckLoopTracker`), threading and the finish reason. Each caller keeps its own salvage, logging and persistence through hooks. The no-silent-loop and tool-permit grep-tests recognise the core.
- **Item transfers.** New kernels `createItemTransfer` (`lib/mount-index/item-transfer.ts`), `createItemTransferRoute` (`item-transfer-route.ts`) and the shared refusal classes (`item-refusals.ts`, mapped by `itemRefusalErrors`) replace the Atlas/Disguises clones and carry the Inventory's transfer, with its copy and kit checks as a `preflight`. The destination's id and name-clash check now runs inside the destination folder's write chain, so two concurrent transfers of the same name cannot both land. A copy refused at that step now removes the pictures it copied. Responses and status codes are unchanged.
- **Arrival follow-up.** New `followUpDisguisedArrivals` (`lib/disguises/arrival.ts`) is the one loop after `applyDisguiseSelections` for casting (`lib/chat/opening/cast.ts`) and joins and merges (`arriveInDisguise`): the wearer's private note, then held mail. A seat that arrives with "the company knows who it is" now also admits a reveal memory for each other character seat present (`admitRevealMemories`), as a reveal does.
- **Ledger repositories.** New `lib/database/repositories/ledger-rows.ts` (`ledgerLog`, `keepValidRows`, `readEveryLedgerRow`) replaces the logger wrapper and normalize-and-skip code repeated in the disguise-timeline and held-mail repositories; the avatar-timeline and wardrobe-history repositories use the same `ledgerLog`.
- **Plugin transport helpers.** `@quilltap/plugin-utils` 3.1.0 adds `openWithFirstByteTimeout`, `resolveProfileTimeoutMs` and `assertFiniteEmbedding` (`src/providers/transport.ts`), and the llama.cpp (1.2.3), Ollama (1.0.68) and OpenRouter (1.0.86) plugins use them in place of their own copies.

#### A large Search & Replace no longer runs the server out of memory

- **Rewriting many documents in one database store no longer crashes the server with a heap out-of-memory.** Every document write ends in `docMountPoints.refreshStats` and the store's embedding pass. Both are coalesced per store, but coalescing bounds how many run at once, not how many run: a steady stream of writes starts about one pass per write. Each stats pass hydrated every link row and every chunk row of the store, vectors decoded into `Float32Array`s, only to count them, and each embedding pass decoded every vector to find the chunks that had none. On a 1,500-document replace the stats pass ran 1,058 times, and the parent went from 0.9 GB to its 4 GB heap limit within seconds. `refreshStats` and `updateMountPointTotals` now count in SQL (`docMountFiles.countByMountPointId`, `docMountChunks.countByMountPointId`) and leave the stats alone when the store cannot be counted instead of writing zeros; the embedding pass reads only the ids of unembedded chunks (`docMountChunks.findUnembeddedByMountPointId`). The same 1,500-document replace now finishes with the heap back at its starting size.
- **Stop and the progress bar work while Search & Replace rewrites documents in a database store.** A database store's reads and writes are synchronous SQLite calls, so the document sweep ran entirely in microtasks and no request, timer or I/O callback ran until it finished: a Stop could not arrive, progress did not update, and log lines and job messages piled up in memory. The sweep now yields to the event loop before each document (`yieldToEventLoop`, `lib/utils/sleep.ts`).
- `doc-mount-store-stats.test.ts` loads the real SQLite driver by absolute path. Its fallback `require('better-sqlite3-multiple-ciphers')` resolved to the in-memory fake in `__mocks__/`, so all five tests failed wherever the CLI package's dependencies were not installed.

#### Search & Replace stop and re-attach; output ceilings expire; store deletes

- **The Library's Search & Replace can be stopped, and a reloaded page re-attaches to a running replace** (Fixes #441). New `lib/search-replace/run-lock.ts` is the one record of which replace is running: `beginGlobalReplace` / `endGlobalReplace` for the engine, `withScopedReplace` for the per-chat / per-character wizard (`executeSearchReplace`), which is now refused with a 409 while a global replace runs and the other way round. New `?action=global-status` (GET: the running replace with its terms and `progressId`, and how the last one ended) and `?action=global-stop` (POST). Every handler's `apply` and `rewriteMemories` check `run.stopRequested()` before each record; a class not reached gets a "Not started" note and `GlobalReplaceResult.stopped` is true. The page reads the status on load, shows a running replace with its terms, follows its progress by `progressId` and polls for its result; the progress panel has a **Stop** button.
- **A store's file count and size are refreshed after deletes again.** The database-store event emitter (`lib/mount-index/db-store-events.ts`) was a plain module-level object, so each Next bundle had its own copy: a delete, move or write made through an API route emitted into the route bundle's copy, which the watcher's stats-and-embedding follow-up (subscribed from the startup bundle) never heard. Deleting files left the card's count and size stale until the next write or scan. The emitter is now a `processSingleton`, and the watcher subscribes once per process.
- **Deleting a document in a filesystem store removes its index row.** `deleteDocument` (`lib/documents/core/delete.ts`) only unlinked the file and left the row to the folder watcher, so a store with no watcher running (its folder missing at start-up, for one) kept listing a file that was gone, and a Search & Replace then failed on it. It now deletes through the store's own `deleteFile`, which drops the row; `deleteAtDest` also refreshes the store's stats after a filesystem delete.
- **A learned output ceiling expires** (Fixes #444). `lib/llm/output-ceiling.ts` keeps a looked-up `{ceiling, contextWindow}` for 2 minutes on Ollama and llama.cpp and for an hour elsewhere, and reads the live catalog no older than that (`readProviderModelCatalog` gains `maxAgeMs`). The catalog read is bounded at 5 s. `initializeProviderRegistry` clears the learned ceilings and the catalog cache, so a plugin reload starts fresh. A local server restarted with a larger `-c` is used within two minutes, without restarting Quilltap.

#### The release checklist is one command with a coordinator

- `/release-checklist` replaces the fifteen numbered `/release-checklist-N-*` commands. It is a coordinator: it hands each step to a subagent, runs the steps that need the human itself, and reports. `/release-checklist <step>` runs one step by name; `status` prints the ledger; `--whole-tree` widens the audits from "since the last release" to the whole tree.
- The step instructions moved from `.claude/commands/` to `.claude/release-checklist/<step>.md` (now tracked through a `.gitignore` exception). The order is set only in the coordinator, so the files carry no numbers.
- The eight code audits (file provider, API standard, dead code, debug logging, `qt-*` classes, plugins, backup/restore, CLI) run in parallel as read-only subagents. Their fixes are applied one step at a time, since subagents share one checkout.
- New first step, **bugs**: lists the open bug issues, sorts them by whether they can be fixed now, and asks what to do with each before fixing anything.
- New optional step before it, **bug-hunt** (`--hunt`): one read-only hunter per area of the codebase, a second agent that tries to refute each finding, and a verified list handed to the bugs step. It fixes and files nothing.
- New step after bugs, **deps**: runs `/npm-update-deps`, then `npx tsc` and the full unit suite, so the rest of the checklist tests the dependency versions that will ship. It reports new major versions and does not take them.
- The refactor step is gone, and so is the standalone `/refactor` command. Its hunt for stubs and `TODO` code moved into the dead-code step.
- The fresh-instance startup test (was "dogfood", step 3) now runs after the verification gate and just before the docs step.
- Release notes are their own step after the docs step, split out of it.
- One verification gate: the steps run `npx tsc` and the tests they touch; lint, the type-check and the full unit suite run together in the **verify** step (was "CI") after all code changes (the deps and tests steps also run the suite), and again at the end if code changed after it. The tests step moved after the audits so it covers their fixes.
- The coordinator keeps a ledger at `.claude/release-checklist/ledgers/<version>.md` with each step's status and commit, so a walk can resume in another session. `/tag-for-release` now reads it and reports any step that is not finished before asking to go on.
- `docs/developer/DEVELOPMENT.md` lists the steps in the new order.

#### Shutdown, lock, Search & Replace and parallel-call fixes from the 4.16 review

- **A background job cut off by a shutdown is retried instead of marked dead** (Fixes #436). `drainJobChildForShutdown` (`lib/background-jobs/host/processor-host.ts`) now calls `abandonInFlightJobs` after the child closes, as Stop Queue and a crashed child already did. A child killed for outliving the drain gets 400 ms to close so a result it sent just before is still applied. The start-up orphan reset no longer finds these rows `PROCESSING` and marks them `DEAD`.
- **Locking the instance pauses the parent's interval schedulers** (Fixes #437). New `suspendIntervalSchedulers` / `resumeIntervalSchedulers` in `lib/background-jobs/interval-scheduler.ts` stop every scheduler made by `createIntervalScheduler` and wait (up to 15 s) for a run in progress; the lock route calls the first before the databases close and the unlock route calls the second after they reopen. A start that arrives while held is honoured at the resume; a start-up run that already fired is not repeated. The retention sweep, danger scan, memory maintenance and autonomous-room tick no longer run against closed databases, and the room tick no longer logs an error every minute while locked. The memory-maintenance scheduler (`lib/memory/maintenance/scheduler.ts`) is rebuilt on `createIntervalScheduler`, so it gains the overlap guard and shutdown drain.
- **A document write's `expectedMtime` check is atomic with the write** (Fixes #443). `linkDocumentContent` takes `expectedMtime` and compares it with the link's `lastModified` inside its transaction, answering `{ mtimeConflict: true, currentMtime }` with nothing written; `writeDatabaseDocument` maps that to its `CONFLICT` error. A write buffered in the job child is checked again when the parent applies it. On disk, `writeFileWithMtimeCheck` runs the check and the write as one step per file through a keyed write chain, with the check moved to just before the write. Two writers holding the same mtime (Search & Replace and a Document Mode save) can no longer both land.
- **More than one call at a time to a local background model is warned about, not clamped** (Fixes #435). New `lib/llm/local-parallel-calls.ts`: `warnIfParallelCallsOnLocal` logs a warning, once per process per profile and limit, when memory extraction (`buildExtractionContext`) or the work after a summary fold builds a gate of more than one lane and the cheap-LLM route is local (Ollama, llama.cpp). `GET`/`PUT /api/v1/settings/chat-parallel-calls` now also answer `backgroundRoute` (`resolveDefaultBackgroundRoute`: the background model for a chat on the default profile), and the Parallel Calls card shows a warning under the field when that model is local and the value is above 1. `createInstanceSettingHandlers` gains an optional read-only `extras` hook for this; `BoundedNumberInstanceSetting` gains an optional `warning`.
- **Search & Replace no longer starts a full-store embedding pass per rewritten document** (Fixes #442). `enqueueEmbeddingJobsForMountPoint` and `docMountPoints.refreshStats` are coalesced per store through new `createKeyedCoalescer` (`lib/utils/coalesce-by-key.ts`): one pass running and one queued behind it, so a burst of writes to one store costs two passes. The global replace drops the listing's preloaded document text once it has picked the documents to visit. Its "queued for embedding" figure no longer counts one chat render under both message classes, or a document whose policy forbids embedding.

#### Refactor pass over the 4.16 cycle, with the bugs found fixed

Search & Replace:

- **A replace no longer breaks Wardrobe and Inventory files.** In YAML front matter, the values of `id`, `types`, `kind` and `componentItems` are left alone (`STRUCTURAL_FRONT_MATTER_KEYS` in `lib/search-replace/structured-text.ts`). Replacing `top` used to rewrite a garment's `types: [top]`, after which the item no longer loaded; replacing `red` rewrote a `componentItems` slug such as `red-dress` without renaming the file it names.
- A legacy vault's root `wardrobe.json` is no longer rewritten as a plain document.
- A JSON file keeps a `__proto__` key through a replace, and a one-line JSON file that ends in a newline stays on one line.
- **The Search & Replace page no longer sticks on "Searching…"** when an input is changed during a search and changed back.
- **A failed replace drops its preview and refreshes the caches.** There is no transaction across classes, so some records may already be rewritten; the error now says so. The Home tab, file previews, the document picker and UI search results are refreshed after a replace as well.
- The progress reader is closed when the page is closed mid-run. The progress live region announces only the step, not every count.
- A chat's messages are all validated before any is rewritten, so a row that fails validation no longer leaves the chat half rewritten with no archive render.
- A failed memory scan is an error instead of "nothing found" (`findMemoriesWithText` rethrows).
- A case-insensitive term with no cased letters (CJK, digits) is its own prefilter, so it no longer reads every memory and every chat.
- The per-chat and per-character tool caps its search and replacement text at 1000 characters, as its counts already did.
- The two memory-rewrite loops are one: new `lib/search-replace/memory-rewrite.ts` (`rewriteMemories`). The per-chat and per-character tool now also stops after five embedding failures in a row.
- Store path segments are folded with `foldStorePath` in the Search & Replace classifier and in the same-path checks of document rename and file copy.

Document stores:

- **Deleting a store is refused while it is being converted or scanned, and for a live character vault.** `DELETE /api/v1/mount-points/[id]` goes through new `deleteStore` in `store-admin.ts` and answers 409 with `{ error, code: 'CONFLICT' }`. It used to delete the store under a running conversion, and deleting a vault left its character unreadable.
- **A case-only rename no longer replaces another file on a case-sensitive disk.** On Linux or Docker, renaming `notes.md` to `Notes.md` in a folder-backed store replaced an existing `Notes.md`. The disk now decides whether the two names are one file (`isAnotherFileOnDisk`, by inode).
- `PATCH /api/v1/mount-points/[id]` answers 400 to an unknown `?action=`.

Disguises:

- A chat made with Continue Elsewhere no longer offers "Change back" to an outfit from the source chat's history.
- On a change of disguise, the reveal memory names the new disguise, which is the one the newly told characters were let in on. It used to name the old one.
- A disguise's own outfit that names project wardrobe items is now worn at New Chat, Add Character and Merge, as it already was on a mid-chat put-on.
- A ledger row whose `knownTo` cannot be read is treated as nobody knowing, not everybody.
- Held letters already delivered are removed even when a later letter fails, so they are not delivered twice.
- The disguise `reach`, `held-mail` and single-item GET handlers answer a refusal with its code.
- **An arriving seat answers to the same room checks as a mid-chat put-on** (Fixes #438). `applyDisguiseSelections` now runs `checkRoomFor` against the rows recorded so far, so two seats can no longer arrive in one disguise, and a seat can no longer arrive under a name another seat answers to. A refused seat arrives as itself; the result carries `refused`, and a narrated Add Character or Merge says why in the Green Room. The Arrives as selector warns about clashes between arriving rows (`arrivalClashes`). `checkRoomFor` takes a `RoomCheck` (chat, seat, ledger in hand) and counts every seat that is not removed, so a seat that stepped away is no longer collided with on its return. `knownTo` participant ids are kept to the chat's own seats (`knownToInChat`).
- **Chat avatars drawn under a disguise are no longer the disguise's portraits** (Fixes #439). The item-image list skips avatar rolls (`isItemPicture`: a row with a `generationKey`), so they no longer show in the disguise's gallery, cannot be chosen as its portrait, and are not deleted, moved or copied with it.
- **Taking off a disguise after a change or a renamed refresh restores the wearer's own face** (Fixes #440). `faceBefore` passes over avatar rows drawn inside any of the seat's wearings, not only rows bound by a disguise; the chat baseline still counts. `clearChatAvatar` loses its uncalled `disguise-removed` branch.
- **A backup names the disguise ledger rows and held letters it could not carry** (Fixes #445). Both repositories' `findAll` take an `onSkipped` callback, and the backup manifest gets a warning per table, shown at restore as "The backup noted: …". A stored snapshot is read with `StoredDisguiseSnapshotSchema` (unknown keys dropped), so one extra key no longer reads the seat as undisguised; writing stays strict.

API and startup:

- **A stored API key is sent only to the provider it was saved for.** `POST /api/v1/models` (and its model-management actions) and `GET /api/v1/embedding-profiles?action=fetch-models` answer 400 when the named key belongs to another provider.
- **Lock and unlock no longer overlap.** An unlock waits for a lock still stopping the background worker. An unlock whose database reopen fails leaves the instance locked so it can be tried again.
- Instance-setting `PUT` routes answer 400 to a body that is not JSON (was 500) and to an unknown `?action=`.
- A web search that gets no answer from its provider fails after 30 seconds.
- The projects list reads the files table once, not once per project.
- `API.md`: the disguise and disguise-ledger chat actions answer `{ data: … }`.

Background jobs and reports:

- A result from a stale job attempt is discarded; its writes are no longer applied alongside the live attempt's.
- **The Almanack's job counts are corrected.** "Attempts exhausted" counts only failed or dead jobs, the failed-jobs table includes dead jobs, and "most recent error" is the newest error, not the alphabetically last.
- **Story backgrounds read names through the name roster.** A character whose name is part of a longer name in the prompt is no longer added to the image, and a name ending in a non-ASCII letter (Renée) is now found.

Interface:

- The llama.cpp model manager ignores Enter while a request is running, and no longer shows a previous error when reopened.
- Removed the unused `pronounPresetLabel` re-export.

#### Chats make independent calls in parallel

- **New setting: Settings → Connections → Parallel Calls in Chats.** `chatParallelCalls.maxParallelCalls` (instance setting, integer 1–16, default 4) caps how many calls a chat makes at once where the calls do not read each other's answers. 1 makes every call one after another, as before. It is separate from `characterGeneration.maxParallelCalls`. New route `GET`/`PUT /api/v1/settings/chat-parallel-calls`. Characters still take turns; no two replies are generated together.
- **Read-only tool calls in one model response run together.** `processToolCalls` used to run a response's tool calls one at a time. It now splits them into steps in the model's order: a run of calls that only look something up is run together, and a call that changes anything runs alone. Applies to every tool loop: the Salon, autonomous rooms, the Brahma Console, Calliope, the one-shot loops (Atlas lore, Scenario Builder, wardrobe designer, the researched consult), Carina and the help chat. Results are returned and saved in call order. `toolResult` frames are sent as each call finishes and carry the call's position.
- **Which tools may run together is one list.** `lib/tools/parallel-calls.ts` (`PARALLEL_SAFE_BUILT_IN_TOOLS`, `planToolCallSteps`). A declared effect of `read` or `none` is not enough: `whisper`, `ask_carina`, `rng`, `doc_focus`, `doc_open_document`, `help_navigate`, `read_mail`, `read_memory`, `request_full_context`, `terminal_read`, `describe_image` and `theme_propose` still run alone. A plugin or MCP tool runs alongside others when it declares `read` or `none` for the call.
- **Memory extraction makes a turn's model calls together.** The SELF and OTHER passes' calls (one per character or observer) go out through one gate. Admission, the hourly rate limit and the floors still run one call at a time in the original order, so the memories formed are the same. One difference when the hourly limit is on and the setting is above 1: a call whose characters reach the limit while it is in flight is made and its answer is not used, where before it was not made.
- **The work after a context-summary fold runs together.** The episode pass, the fold-grain OTHER pass and the title call start together and share one gate. The OTHER pass admits nothing until the episode pass has finished. An autonomous room waits for this work before its next turn. The summary's cost event is now written before these steps, not between them.
- Rebuilds of history (regenerate, backfill, the regenerate dry run) keep making their calls one at a time; the job queue already runs several of those turns at once.
- This cap multiplies with the background job cap (`maxConcurrentJobs`): four jobs with four calls each is up to sixteen calls in flight. Local models that answer one request at a time should use 1.
- New `lib/utils/call-gate.ts` (`createCallGate`): a bounded gate shared across passes, beside `mapLimited`. `ExtractionContext` gains `modelCalls`; `runPass` is now `planPass` → `sendPass` → `admitPass`, and `RunPassOptions` / `RunFoldInput` gain `admitAfter`.
- Help: new `chat-parallel-calls.md`; `settings.md` and `character-generation.md` updated. Rules: `tools-and-consoles.md` and `memory.md`.

#### Characters who share part of a name are no longer mistaken for each other

- **A name in a chat now belongs to one character.** Names were matched one character at a time, so with a "Marie" and a "Marie Red Cloud" in the workspace, every "Marie Red Cloud" or "Grandma Marie" also counted as a mention of Marie. New `lib/chat/name-roster.ts` pools everyone's names and aliases into one matcher and gives each stretch of text to one person. The longest name wins. When two characters hold the same word, a character's name outranks another's alias, then a character in the room outranks one who is not, then a live character outranks an archived one. A word two characters are still tied for is treated as ambiguous, not guessed. No character needs renaming and there is no new field.
- **"Who is being spoken of" (the referent ledger) uses the roster.** A longer name no longer lists the shorter-named character as well. A tied name is listed as "either A or B". When a listed name is close to the name of the responder, someone in the room or someone else listed, a line under the list says which of them the name means (for example, "“Marie” on its own means Marie, never Marie Red Cloud"). With no near-namesake in reach the section is unchanged.
- **Name chips and Concepts Named use the roster.** An absent character no longer gets a chip on part of a longer name that belongs to someone else, in the room or not, and a disguised seat's name counts as in the room. `?action=absent-mentions` returns `longer` on a mention (the longer names its text sits inside) so the client places the chip on the right occurrence.
- **The "directly addressed" caution uses the roster.** In a multi-character chat, a name used as address counts for a character only when the name is theirs among the seats in the room: not when it is part of another seat's longer name, and not when it is another seat's name and only their alias. `SeatNameTerms` gains `others`; `computeSkipEligibility` takes `otherSeats`.
- **Memory attribution uses the roster.** The check that an extracted memory's subject is actually named in its text no longer counts a name that is part of the holder's or another chat participant's longer name. A memory that says only "Marie Red Cloud" is no longer kept as a memory about Marie. The check now also reads the source chat's other characters.
- `firstNameMatch` and `lastNameMatch` are removed (no callers). A grep-test limits `buildNameMatcher` to the roster, the Atlas matcher and the chip markers. The Atlas grep-test for case-folding matchers now uses a pattern that also works with BSD regex, where it previously matched nothing.
- Help: `salon-host-introductions.md`, `turn-skipping.md` and `character-editing.md` updated.

#### The AI Wizard makes its model calls in parallel

- **The AI Wizard runs its field calls side by side.** The name (when requested) and the image or document reading still run first. The remaining fields only read the shared context, so they no longer wait for each other. The physical description's six variants are six separate calls in the same pool. Applies to both `ai-wizard` and `ai-wizard-stream`.
- **Same setting as Refine and Summon From Lore.** `characterGeneration.maxParallelCalls` (Settings → Characters & Prompts → Character Generation, 1–16, default 4) caps the calls in flight; 1 restores one-at-a-time. Token use is unchanged.
- A failed field still costs only itself. When one physical description variant fails, the field fails and its variants not yet started are skipped. `generated` / `fullContent` list fields in the order requested.
- The Wizard's progress line names every field in progress, and more than one row shows a spinner. The stream can now send several `field_start` events before the first `field_complete`.
- The two Wizard entry points share one field runner (`generateWizardFields`) in place of two copies of the loop. `generateWardrobeItems` and `generateProperties` take a `WizardFieldCall`; `generatePhysicalDescriptions` is gone.
- Help: `character-creation.md`, `character-generation.md` and `settings.md` updated. The settings card names the AI Wizard.

#### Refine and Summon From Lore make their model calls in parallel

- **Refine from Memories and Instructions runs its suggestion passes side by side.** After the analysis, the passes (general fields, each scenario, each system prompt, physical description, wardrobe, aliases, new system prompts) only read the analysis, so they no longer wait for each other. Suggestions are still returned in the fixed pass order. The progress line now shows how many passes have finished and which are in flight, in place of "pass N of M".
- **Summon From Lore runs its content steps side by side.** After the source analysis and Character Basics, the remaining steps (first message, system prompts, physical descriptions, wardrobe, pronouns and aliases, memories, example chat) run together. Assembly, validation and repair still run last.
- **New setting: Settings → Characters & Prompts → Character Generation.** `characterGeneration.maxParallelCalls` (instance setting, integer 1–16, default 4) caps how many of those calls are in flight at once; 1 restores the old one-at-a-time behavior. The card warns that raising it does not help most local models, which answer one request at a time. New route `GET`/`PUT /api/v1/settings/character-generation`. Token use is unchanged.
- `mapLimited` moved from the collage composer to `lib/utils/map-limited.ts` so both generators and the composer share one bounded-concurrency helper.
- Help: new `character-generation.md`; `character-optimizer.md`, `ai-character-import.md` and `settings.md` updated.

#### Avatars are repainted less often

**Behavior change on upgrade (includes a migration).** After this change, and once `rekey-avatar-rolls-prompt-only-v1` has run at the next start:

- Carried Inventory objects no longer appear in avatars unless **Show in avatar** is turned on for them. It is off on every existing object, so anything that should stay in a portrait (spectacles, for example) must be marked by hand.
- Changing a chat's image profile no longer repaints an outfit that already has an avatar. Where several models painted the same prompt, the newest picture is used.
- Characters carrying unmarked objects get one new avatar per outfit, the first time that outfit comes up without the objects.

Details:

- **An avatar is now reused whichever image profile the chat uses.** The avatar cache keyed a portrait on its prompt and on the image profile, model and provider settings, so a chat on another image profile repainted a character who already had a portrait in that outfit. The key is now the prompt alone (`deriveAvatarCacheKey(prompt)`, format `v: 2`, in `lib/image-gen/avatar-cache.ts`). When several portraits share a prompt, the newest is used. To get a portrait from a different provider, use the regenerate button on the character's portrait in the Salon sidebar.
- **Carried objects appear in an avatar only when marked.** Inventory objects have a new **Show in avatar** setting (`showInAvatar`, off by default, inherited from an archetype like the other fields). The avatar's carrying phrase is drawn only from objects with it on (`renderCarryingPhrase(items, { avatarOnly: true })`); story backgrounds and the image tool still show everything carried that has a drawing description. Picking up or putting down an unmarked object no longer causes a new avatar. **After upgrading, turn the setting on for anything that should stay in a portrait, such as spectacles.**
- The `inventory_create` and `inventory_update` tools take `show_in_avatar`, and `inventory_read` reports it.
- New migration `rekey-avatar-rolls-prompt-only-v1`: gives every existing cached avatar the new key, derived from its stored prompt, so existing portraits stay reusable. Nothing is deleted and no chat changes what it shows.
- Release notes: `docs/releases/4.16.0.md` covers both changes ("Portraits That Stay Painted") and lists the behavior change and the migration under **Upgrading**; the migration count there is now eight.
- Docs: `DDL.md` (`files.generationKey`), `API.md`, `docs/developer/rules/item-families.md`. Help: `inventory.md`, `chat-participants.md`, `wardrobe.md`.

#### Docs: 4.16.0 release notes updated

- `docs/releases/4.16.0.md` now covers the work since the draft: Search & Replace across the instance, the Brave Search plugin, the character tool changes, `state` delete and curl `DELETE` counting as destructive, the Almanack review, the create-only blank document, the single embedding per document-store chunk, and the dependency versions. `pubDate` and the signature date are still placeholders.

#### A new blank document never replaces a file

- **Fixed a blank document being written over a file that reached the same path a moment earlier.** `ensureDocument` checked that the path was free and then wrote the blank as an ordinary write, so a document saved between the two was replaced by an empty one. It is the writer behind `doc_open_document` (with `create: true`, and with no path) and the operator's new-document action.
- The blank is now written create-only. On disk it is an exclusive create (`wx`). In a database-backed store `linkDocumentContent` takes `createOnly` and checks the path inside the write's own transaction; a held path (a document or an uploaded blob, whatever the ASCII letter case) is answered `{ pathTaken: true }` with nothing written. `writeFileWithMtimeCheck` and `writeDatabaseDocument` pass the option down and throw with the code `PATH_TAKEN`; `ensureDocument` answers `created: false`, and the caller opens the file that is there.
- A create buffered in the job child is checked when the parent applies it, and a held path is left alone without failing the batch. The child has already answered `created: true` by then.
- Ordinary writes are unchanged.

#### Document-store chunks are embedded once

- **Fixed a chunk being sent to the embedding provider twice when two documents in one store were written a few milliseconds apart.** Every write to a store queues an embedding job for each chunk in it that has no vector yet. A job is claimed about a millisecond after it is queued, and only a job still waiting counted as a duplicate, so the second write's pass queued a second job for each of the first write's chunks. The stored vector was correct; the provider was called, and with a paid profile charged, twice.
- A job that is already running now stands for a second request to embed the same document-store chunk (`EMBEDDING_GENERATE_ABSORBS` in `lib/background-jobs/queue-service.ts`, used by `enqueueEmbeddingGenerate` and `enqueueEmbeddingGenerateMany`). A chunk's text never changes under its id, so the running job is embedding the same text. Memories, conversation chunks and help docs are rewritten in place and keep the old rule: only a waiting job absorbs a request.
- A chunk whose job fails for good is queued again by the next pass over its store, as before.
- New grep-test `mount-chunk-text-chokepoint.test.ts`: nothing updates a chunk row except `updateEmbedding`, and no SQL sets `content` on `doc_mount_chunks`.
- Rules: `docs/developer/rules/document-stores.md` (Indexing a file), `docs/developer/rules/data-and-jobs.md` (Background jobs).

#### Search & Replace across the whole instance

- **New tool: Library → Search & Replace** (`/search-replace`, a workspace tab). It replaces a word or phrase in every class of record at once. A search first shows, per class, how many records and occurrences would change, with sample lines. Each class can be switched off, and the replace runs only on the classes left on.
- **Classes:** messages, staff announcements, conversation titles, running summaries, memories, characters, groups, projects, documents in every enabled store, scenarios, letters, and Atlas, Wardrobe, Inventory and Disguises files. Archived characters, disabled stores, tool-call records, file and store names, custom tool definitions, theme drafts and LLM logs are not touched.
- **Re-embedding is automatic and each class says how.** A memory is embedded again before it is saved (through `updateMemory`), and is left unchanged if the embedding fails; after five failures in a row the memories class stops and reports how many it did not attempt. A document's write re-chunks it and queues its embedding. A chat whose messages changed gets a conversation render queued in the backfill lane, which re-embeds only the chunks whose text changed.
- **Options:** **Match case** and **Whole words only**, both on by default. The search text is literal, and so is the replacement.
- **Structured files are rewritten by value.** In Markdown front matter and in JSON and JSON-lines files, string values change and keys do not, the result always parses, and a value that is a UUID is left alone. A JSON file that holds the term but does not parse is skipped and reported.
- **API:** `POST /api/v1/search-replace?action=global-preview`, `POST …?action=global-execute` (one run at a time; a second is a 409) and `GET …?action=global-progress&id=` (SSE). A replace runs in the request and cannot be undone.
- **The per-chat and per-character Search & Replace wizard now shares the same code.** After it changes messages it queues the conversation render, which it did not do before, so the searchable archive no longer keeps the old wording until the chat's next turn. It rewrites a staff message's persona-free copy along with the message, and it no longer rewrites tool-call records, whose content is JSON.
- **A character's Rename / Replace** plans and writes the character's own fields through the same shared code. Its replacement text is now literal: `$&` and `$1` in a new name are written as typed.
- New: `lib/search-replace/` (`text-matcher.ts`, `structured-text.ts`, `targets.ts`, `message-plan.ts`, `memory-plan.ts`, `character-plan.ts`, `replace-chat-messages.ts`, `global/`), `rewriteContextSummary` (`lib/chat/context-summary.ts`), `ChatsRepository.findChatIdsWithMessageText`, `resolveOperatorDocPathInStore`. `ChatsRepository.replaceInMessages` now takes match options and returns counts per class.
- Rules: `docs/developer/rules/data-and-jobs.md` (Search and replace). Help: `search-and-replace.md` (new), `navigation.md`, `chat-message-actions.md`, `character-editing.md`.

#### Character tools: three removed, one renamed, one merged

- **Removed `delete_annotation`, `discard_mail` and `doc_close_document`.** A character can still revise its annotation with `upsert_annotation`. Deleting a letter and closing a document pane are left to the operator. Suparṇā's mail notices and `list_mail` no longer offer a discard call.
- **`attach_image` is now `show_image`.** The behavior is unchanged: it shows a picture from the character's own album to the chat. A chat or project that had `attach_image` switched off keeps `show_image` switched off; stored lists are read through one table, `lib/tools/former-names.ts`, in `buildTools` and in the tool-settings dialog. The simple-JSON and text-block parsers still accept the old name.
- **`inventory_pick_up` is folded into `inventory_equip`.** Equipping a ref that names only an archetype makes an instance in the character's vault and carries it, with the carrying limit checked first. When objects named beside it were carried and the archetype is refused, the call keeps them and reports the archetype as skipped. Run Tool lists archetypes under `inventory_equip`. The tool no longer takes a `title` for the new instance or an `equip: false` option; Pascal custom-tool `pick_up` effects are unchanged. A chat that had only `inventory_pick_up` switched off does not block this.
- **`doc_open_document` takes `create: true`** to start a new, empty document at a named path. It is resolved and guarded as a `doc_write_file` write is, counts as a write for effect ceilings, and opens the existing file when one is already there. Without `create`, a missing file is still an error, and the error now says how to start one.
- **Rewrote the descriptions of `show_image`, `inventory_equip`, `inventory_create`, `inventory_list`, `doc_open_document` and `doc_update_heading`** to say when to use the tool and how it differs from the nearest one.
- **`state` with `operation: "delete"` and curl with `DELETE` now count as destructive.** Both were writes, so an autonomous room without destructive permission could delete saved state (at any tier, the instance-wide one included) and send a DELETE to another service. Both tools stay listed under a write ceiling with a line saying what is allowed, and `fetch` / `set` and the other HTTP methods are unchanged. The curl plugin is 1.0.46.
- **Storyteller bids:** a tool that deletes only on some inputs counts as a write on the bid menu (`StorytellerBidOffer.destroyByInput`), so naming `state` or curl does not make a Destroy bid. The deleting call is refused by the turn's ceiling unless the bid claimed Destroy, and the Destroy tier is offered whenever such a tool is on the menu.
- **Autonomous rooms:** with `delete_annotation` and `discard_mail` gone, the built-in tools that are always destructive are `doc_delete_file`, `doc_delete_folder` and `doc_delete_blob`. MCP tools still take one effect per server (default write), and overwriting or emptying a document is still a write.
- Older chats still show their `inventory_pick_up` calls. `conversationAnnotations.deleteAnnotation` and `discardLetter` are left in place with no tool calling them.
- Rules: `docs/developer/rules/tools-and-consoles.md` (renaming or retiring a tool). Help: `tools.md`, `keep-image-tools.md`, `inventory.md`, `document-editing-tools.md`, `post-office.md`, `scriptorium.md`, `run-tool.md`, `autonomous-rooms.md`, `storyteller-mode.md`, `chat-state.md`, `plugins.md`, `wardrobe-images.md`.

#### The Almanack: formatting fix and a content review

- **Fixed "The Shape of the Chats" and "Background Jobs" printing each bullet on a line of its own.** Two bullet lists separated only by a blank line are one "loose" list in Markdown, which wraps every item in a paragraph. The renderer now puts a lead-in line between adjacent lists, a test fails if two lists ever touch again, and the report viewer draws loose lists correctly in reports compiled before this fix.
- **Wardrobe item counts no longer include item pictures.** The count took every file under `Wardrobe/`, so each picture in `Wardrobe/images/` counted as an item.
- **Stored vector widths are read correctly.** About one legacy float32 vector in 256 begins with the quantized format's magic byte by chance and was reported as a width of its own. The check now matches the magic, version and dtype bytes (`EMBEDDING_WIDTH_SQL`).
- **Chats:** counts by Concierge mode (Moderated, Unmoderated, Locked) and by turn order (rotation, turns, Storyteller); chats in a project, started from a scenario, switched by the Concierge, with a seat being impersonated, with tools switched off, allowing cross-character vault reads, and with Inventory in hand; cache-read and cache-write token totals. "Dangerous Chats" is now "Chats the classifier has flagged", and connection profiles are counted as "uncensored" (the name the settings use), cheap, with a fallback, and Courier.
- **New "Salon Records" section:** Storyteller rounds, Informs, annotations, outfit history, the wardrobe wear ledger, avatar and disguise timelines, letters held for a disguise, and memory-extraction cursors.
- **Memory:** cold-tier memories, digests, keystones, memories about another character, and linked memories. Instance settings now list memory consolidation, the extraction pass, the maintenance phases, per-turn past-conversation search, the Brahma Console and Calliope assistant limits, and the number of taboo phrases (a count; the phrases are never printed).
- **Characters:** archived characters and characters with a default partner.
- **Feature settings added:** background-work model selection (strategy, Fallback to Local, stand-in on failure, the opening-outfit model), autonomous room defaults (collected before but never printed), composer options, smart typography, token display, timestamp options, and the remaining context-compression and wardrobe-image settings.
- **New "Web Search" section** listing each installed search plugin, whether it is ready, and the one a search would run on (`describeWebSearchBackends`, beside `resolveSearchProvider`).
- **Models by Provider lists providers that need no API key** (Ollama, llama.cpp) when a connection profile uses them, from the cached model list. The accepted key types include the search plugins' keys, and a search plugin's stored key no longer logs a "Provider not found in registry" warning on every run.
- **Scriptorium:** Inventory, Atlas and Disguises entries by tier; system prompts, subprompts, conversation summaries, Commonplace digest files, group Knowledge files and theme drafts; document-chunk vector widths with a mismatch warning.
- **Embedding pipeline:** help doc sections and TF-IDF vocabularies. The wire records count the lines in the Log (`LogEntriesRepository.countEntries`).
- Help: `the-almanack.md`.

#### Dependency updates

- `npm update` across the app, the CLI, the hand-published packages and every bundled plugin. Notable: `openai` 7.69.0, `@anthropic-ai/sdk` 1.17.0, `@openrouter/sdk` 1.5.175, `tar` 8.1.2, `@tanstack/react-virtual` 3.14.32; plugins now require `@quilltap/plugin-types` ^2.16.0 and `@quilltap/plugin-utils` ^3.0.2.
- `plugin-types` and `plugin-utils` still typecheck and build; only their lockfiles changed, so neither needs publishing.
- Patch bump and rebuild of all 17 bundled plugins.

#### Brave Search plugin

- **New bundled search plugin, `qtap-plugin-search-brave`**, which runs the `search_web` tool on the Brave Search API. Add a **Brave Web Search** key in Settings, **API Keys**. Brave requires a payment card and gives a monthly credit; see Brave's pricing page.
- **Web search uses the first search plugin that has an active API key**, instead of the first one registered. With two search plugins bundled, the old rule would have picked a provider with no key and failed every search. The choice is made in one place, `resolveSearchProvider`. When no search plugin has a key, the error names each of them.
- Help: `api-keys-settings.md`, `plugins.md`.

#### Docs: 4.16.0 release notes drafted

- New `docs/releases/4.16.0.md`, a draft covering the cycle since 4.15.0: Disguises, the llama.cpp provider, native web search outside the Salon, the NanoGPT plugin work, and the document-store, instance-lock and shutdown fixes (#396 to #432). `pubDate` and the signature date are placeholders until the release date is set.

#### Fallback to Local works

- **Fallback to Local now sends background work to a local Ollama or llama.cpp profile whose server is answering**, ahead of the provider's cheapest model. The setting had no effect: the picker waited for a flag no caller ever set. Quilltap now checks each local profile's server in the background with the plugin's connection check and caches the answer (two minutes for a server that answered, one for a server that did not). A profile never checked counts as not answering, so the first background task after start-up may still use the hosted model. The setting is on by default, so anyone with a running local profile and the **Provider's cheapest** strategy will see background work, and the model the Almanack reports, move to it. Fixes #421
- **Local First** is unchanged: it takes the first local profile without checking its server.
- Removed the unused `ollamaAvailable` and `onNoCheapLLM` parameters of `getCheapLLMProvider`.
- Help: `chat-settings-ai-services.md`.

#### Document stores: write guards, one project store, one indexer

- **Document stores refuse writes while they are being converted or are disabled.** The Scriptorium greyed out its write controls, but the server accepted the same writes from the API, the `quilltap docs` commands, the document tools and Document Mode, and a file written during a conversion could be missing from the converted store. File and folder operations, uploads, document saves, renames, deletes, captions and hard-link changes now check first (`assertStoreWritable`) and are refused with a message naming the store and the reason. The store API answers 409; a document tool reports a plain error; Document Mode and the Console's save answer 423 so the editor keeps unsaved text. Quilltap's own records (a character's vault files, generated images, restored uploads) are still written to a disabled store and are refused only during a conversion. Creating a folder in a disabled store now answers 409 where it answered 400. Fixes #424
- **The project's document store is decided in one place** (`resolveProjectStore`). When a project's official store is disabled or missing, the document tools with `scope: project` and uploads are refused with a message naming the store, instead of writing to the old `files/<projectId>/` folder that nothing indexes. When the official store is folder-backed, uploads (chat attachments in the project included) are refused instead of going to another linked database store, so an upload and a `doc_write_file` can no longer land in different stores. The project Files card and `project_info` show the official store whatever backs it. Fixes #425
- **A forced reindex applies each file's access settings, file type, checksum and size.** Reindex now goes through the same indexers as a scan or a write (`processMountFile`, `reindexDatabaseStoreFile`) instead of its own. Excluded files, cloud placeholders and theme drafts count as skipped. Fixes #426
- **`doc_write_blob` stores files through the same pipeline as a Scriptorium upload.** A PDF, DOCX or text file saved with it has its text extracted, chunked and queued for embedding, and the store's events, realtime refresh and stats update fire. Overwriting a file without a description keeps its caption. From the background worker the write runs in the main process over host-RPC (`writeDocToolBlob`). Fixes #427
- **Convert, Deconvert and Scan claim the store in a single database statement** (`beginConversion`, `beginScan`), so two requests that arrive together can no longer both run: the second is refused with a conflict. A scan is also refused while another scan of the same store is running. Fixes #428
- **A Markdown file moved out of a `Disguises/` folder in a folder-backed store is open to characters and embedding again**, instead of staying closed until its contents changed. The indexer's next pass over the file, run at once after a move, closes whatever the file's own frontmatter closes. Fixes #429
- Start-up clears interrupted conversion and scan marks before seeding, so a stale mark cannot turn away start-up writes.
- Help: `mount-points.md`, `document-editing-tools.md`, `project-files.md`.

#### The embedding re-apply job runs in the main process

- **Re-applying an embedding profile (Truncate to dimensions) now does its rewrite, backups and vacuum in the main process.** The job ran in the background worker, where it failed with "attempt to write a readonly database" or wrote the mount index through a connection of its own. The worker now asks the main process over host-RPC (`reapplyEmbeddingProfile`). Fixes #430
- The rewrite walks each table 500 rows at a time and waits for any open transaction on the connection before each write, backup and vacuum. Two passes never overlap.
- When the mount index is not open, `doc_mount_chunks` is skipped with a warning.

#### The instance lock: kept through a lock, claimed exclusively

- **Locking an instance no longer gives up the instance lock.** A locked Quilltap keeps `data/quilltap.lock` and its heartbeat, so a second copy cannot claim the data directory while the first waits for its passphrase. Only shutting down releases the lock. Fixes #422
- **Unlocking after an auto-lock does not run start-up again.** It reopens the databases and restarts background jobs. Start-up still runs after a start that stopped at the passphrase prompt.
- **Claiming a stale or damaged instance lock is exclusive.** The server and the CLI take a short-lived claim file (`quilltap.lock.claim`), re-check the lock under it, and only then replace it, so two processes starting at once can no longer both take the same leftover lock. A claim file left by a crash is removed once it is old enough. Fixes #423
- Help: `database-protection.md`.

#### Change back returns to the wearer's own clothes

- **Changing from one disguise with an outfit to another, then taking it off with Change back ticked, returns the character to their own clothes** instead of the first disguise's outfit. A change now carries the recorded outfit entry forward from the disguise being replaced; the current entry is recorded only when none is held and the new disguise dresses the wearer. Fixes #431

#### Ollama and NanoGPT metadata requests time out

- **Ollama's connection check, model list and context-length lookup, and NanoGPT's model catalog fetch, give up after 15 seconds** instead of hanging when the server accepts the connection and then stops answering. Failures answer as before (false, an empty list, the default context length, or a rejected catalog fetch). Fixes #432
- NanoGPT's model catalog fetch honors a profile's Base URL.
- Plugins: `qtap-plugin-ollama` 1.0.66, `qtap-plugin-nanogpt` 1.2.29.

#### Locking stops the background worker; store path checks

- **Locking an instance stops the background worker until it is unlocked.** The worker was left running through a lock. Running tasks now get up to four seconds to finish; one that does not is returned to the queue and retried after the unlock. The lock request answers once the worker has exited, and nothing starts the worker again before the unlock (`suspendProcessor` / `resumeProcessor` in `processor-host.ts`).
- **A stop that has finished means the worker has gone.** Stop Queue and the lock kill a worker that is still running one second after the stop signal.
- **Reindex and Convert to Database resolve a file's path the way the scanner and the file operations do** (`resolveFsAbsolute`; the conversion's `containedPath`). A grep-test holds the rule for every path resolved in `lib/mount-index/` and `lib/doc-edit/`.
- Help: `database-protection.md`.

#### Refactor: disguises, providers, background jobs, document stores

A refactor pass over everything changed since 4.15.0, with the bugs found on the way fixed. Deferred findings are filed as issues #421 to #432.

**Disguises**

- **Refresh from the File now finds the disguise by its id.** It looked the file up by the path it had when the disguise went on, so a rename, a move into a folder, a folder rename or a move to another shelf made Refresh answer "No disguise at that address." It now looks in the wearer's reach by id (the original shelf first) and falls back to the old path only when the id is out of reach. A different disguise later saved at the old path is no longer taken.
- **A refresh that becomes a rename keeps everyone who was in on the disguise in on it.** It used to open a new wearing nobody knew about. Nobody gets a second note or a second memory.
- **Change keeps who was in on it.** In **A Change of Face**, the characters already in on the old disguise showed as ticked but were not sent, so the new disguise was a stranger to them. They now stay ticked and are sent, and can be unticked.
- **A line keeps the name it was spoken under in every transcript handed to a background model.** Chat titles, scene state, story backgrounds, image appearance, recall keywords and the referent ledger labeled every line by the seat's name now. `ChatMessage` and `RecentSpokenLine` now carry `createdAt`.
- **Memory extraction names a turn's speakers by the face each seat wore when the turn was spoken.** A turn extracted after a disguise came off (or regenerated later) was stored under the wearer's real name for a character who had only met the disguise. The outward cast takes `{ at }`; `ExtractionContext.castFor` and `transcriptFor` use it.
- **After a disguise comes off, the scene state shows the real character on the next turn.** The stored entry kept the disguise's name and appearance until the tracker ran again.
- **A new chat is titled by the disguise's name** when a seat arrives in one or carries one over from a continuation, unless a title was supplied.
- **A disguised character alone in a chat is now told of its disguise.** The section was built only for chats with more than one seat.
- **The Host's arrival card fills `{{user}}`** when another seat changes face. The name was resolved from a cast holding only the wearer.
- **`{{user}}` binds the persona seat that is present.** A persona seat that had left the chat, earlier in seat order, used to win.
- A disguised seat's chip in the chat header no longer shows the wearer's title.
- **API:** `GET /api/v1/characters/[id]/disguises?reach=true` is now `?action=reach`.
- Deleting a disguise deletes its held mail directly; the one-hook registry that a route module filled at load is gone.
- `lib/disguises/wear.ts` is split along its seams (`wear-room.ts`, `wear-wardrobe.ts`, `wear-effects.ts`) and has tests for the first time. `resolveDisguiseInReach` and `disguiseLedgerRow` replace the copies in `wear.ts` and `arrival.ts`.
- **One door, fewer copies.** `loadOutwardCast` takes `charactersOnly`, and the fourteen hand-built `buildOutwardCast(…, { ledger })` calls use it; a grep-test now fails on a cast built outside the door. `seatIdForCharacter` and `nameOfSeatNow` (`lib/chat/speaker-names.ts`) replace nine hand-rolled "this character's seat and its name" lookups that used five different rules. `loadUserBinding` is the one `{{user}}` resolver. Compose Mail addresses a disguise through `lib/post-office/address.ts`. A seat's title is part of its outward face.
- Help: `disguises.md`.

**Front end**

- **Custom pronouns can be chosen while a preset is selected.** The select snapped back to the preset. The fields open filled in from the preset.
- The participant card's talkativeness slider follows a change made elsewhere.
- **Arrives as** options are native radio buttons, so arrow keys work.
- New `qt-*` classes replace Tailwind strings: `qt-choice-label`, `qt-item-row`, `qt-toolbar-button`, `qt-participant-card-prompt-row`, `qt-disguise-name`, `qt-disguise-dialog-status`, `qt-disguise-outfit-control`. The Disguises tab has its own theme hook, `qt-disguises-tab`.
- Shared pieces: `NamedItemRow` and one item thumbnail (Atlas and Disguises rows), `DisguisePortrait` for the "no portrait yet" placeholders, `useWearDisguise`, `useConnectionProfiles({ toolsOnly })`, `profileCanSearchWeb`, `canManageInTier`, `describeItemRefusal`.

**Providers and consoles**

- **llama.cpp and Ollama: Stop now stops the server generating.** Leaving a stream early released the reader but left the connection open, so the server kept generating and held its slot. Plugins 1.2.1 and 1.0.65.
- **OpenAI and NanoGPT moderation, and their key checks, give up after 15 seconds.** They had no timeout, and image generation waits on moderation. Plugins 1.0.83 and 1.2.28.
- llama.cpp: one request helper (`llamaCppRequest`) replaces five copies. A dropped connection during the connection check now names the server address.
- **Ollama prices and capabilities come from the plugin's catalog.** The hard-coded Ollama branch in `pricing-fetcher.ts` had no timeout and guessed vision from the model name. Catalog reads go through one cached reader with a timeout (`readProviderModelCatalog`), and one provider's failed catalog no longer shortens every other provider's cache.
- **`POST /api/v1/models`** rejects unknown body fields, accepts a lower-case provider name, and its missing-key message no longer reads "API key not found not found". `GET /api/v1/embedding-profiles?action=fetch-models` answers 400 when the provider requires an API key and none is named. One resolver, `resolveProviderTarget`, serves both.
- The tool-use rule has one statement, `profileAllowsTools` (`lib/llm/profile-tools.ts`), used by the consoles, `buildTools`, the fallback tier picker, the wardrobe design route and the help chat list. `resolveConsolePinnedProfile` replaces four copies in the Brahma and Calliope routes. The Atlas lore wizard's refusal uses the Console's sentence.
- Native web search is decided by `nativeWebSearchSupported`; web reach by `resolveProfileWebReach`. `local-providers.ts` no longer restates the default addresses the manifests declare.

**Background jobs**

- **A crashed background worker no longer stalls the queue.** The jobs it was running stayed marked in flight, were excluded from the stuck sweep, and kept their claim slots; with four in flight nothing was claimed again until a restart. They are now failed through the ordinary retry path.
- **Stop Queue lets running tasks finish.** It killed the worker at once, and the worker restarted five seconds later as a crash; five stops in a minute left the queue unable to start. A stop now drains for up to four seconds, retries what did not finish, and lasts until the queue is started again.
- **Start Queue works after a stop.** It answered 500 ("ensureProcessorRunning is not a function"): `startProcessor` loaded the host module with a call-time `require`, which hands back a promise in the server bundle. It is a static import now. Found in the live test on V4test.
- **A transient network or stream error inside a task no longer restarts the worker.** The worker uses the server's own rule for which errors to survive.
- **Turning on the Concierge's summary classification starts the sweep without a restart.** The ten-minute sweep was started only if the setting was on at boot.
- The four schedulers share `createIntervalScheduler` (process-singleton state, no overlapping runs, stopped at shutdown). Post-commit hooks are part of the shutdown drain.
- Removed: the worker's two-second status message, which nothing read.
- Help: `system-tasks-queue.md`.

**Start-up, shutdown and the instance lock**

- **Stopping Quilltap during start-up releases the instance lock.** A stop signal during a long migration exited with the lock file in place.
- **CLI: a lock whose PID equals the CLI's own PID is no longer read as held.** `db --write`, `--lock-status` and `--lock-clean` refused a stale lock left by a container server that ran as PID 1 when the CLI was also PID 1. The server already decided this case by the heartbeat.
- `tearDownAndExit` is the one exit without a drain; the watchers stop as a shutdown drain instead of their own signal listeners; `acquireInstanceLockOrReport` replaces two copies.

**Database**

- **The main database handle is closed when set-up fails after opening it** (a wrong key, a busy file). Each retry leaked a handle.
- The main and job-child connections open through `prepareConnection`, like the other databases.
- New migration `add-chat-disguise-timeline-character-index-v1`: an index for the disguise ledger's reads and deletes by character.
- Repositories: delegating `create` / `update` / `delete` overrides removed, `sqlInList` in place of hand-built `IN` lists and batch loops, one `upsertLedgerRows` for the four ledgers, and fifteen redundant entries dropped from `METHOD_OVERRIDES` (a guard test now fails on one).

**Document stores**

- **Moving a folder into `Disguises/` closes its files to characters and to embedding, and moving one out re-opens them.** Folder moves rewrote the links without re-deriving the access settings.
- **Brahma's `search_scriptorium` no longer returns documents from archived characters' vaults.**
- **`doc_move_file` and a Document Mode rename keep the file's caption, hard links and embeddings in a folder-backed store.** The file was indexed again as new, and search showed both paths for a while.
- **`doc_move_folder`, `doc_delete_folder` and `doc_create_folder` keep the index in step in a folder-backed store.** They went to the disk directly.
- **A write, move or folder create into a folder-backed store whose folder is missing is refused** by the document tools and Document Mode, as the store browser already did. It used to create the folders on the boot disk.
- **`PATCH …/files/<path>` with a rename and a caption no longer renames and then answers 400.**
- **`DELETE …/blobs/<path>`** removes a folder-store file's index entry at once and refreshes open browsers. `/blobs/<path>` and `?action=unlink-file` accept paths such as `/notes/a.md`.
- Reindex and embed with a folder `path` match without regard to ASCII case.
- Extracted image text is chunked under the per-path lock in one step.

#### Calliope requires a tool-enabled profile

- **Calliope no longer runs on a connection profile with Allow tool use off.** She reads the draft and proposes only through her `theme_*` tools. Her persona sets `requiresTools`, so `POST /api/v1/calliope` and `?action=set-model` answer 400 for such a profile and a turn on one ends with an error naming the cause.
- Her engine setting is passed over when it names a no-tools profile, and the fallback is the default profile only if it allows tools, otherwise the first profile that does. That fallback is now shared with Brahma as `findToolEnabledProfile` (`lib/services/console-engine/tool-profile.ts`).
- Her panel's model picker lists only tool-enabled profiles.
- Help: `theme-editor.md` and `connection-profiles.md` say so.

#### Brahma Console requires a tool-enabled profile

- **The Console no longer runs on a connection profile with Allow tool use off.** It used to run as a plain chat under a system prompt that still described its tools, and a small model would write out tool calls as text. Creating a conversation (`POST /api/v1/brahma-console`) and switching its model (`?action=set-model`) now answer 400 for such a profile, and a turn on a conversation whose profile has since had tool use switched off ends with an error naming the cause.
- With no profile requested, a new conversation opens on the default profile if it allows tools, otherwise on the first profile that does (`resolveBrahmaDefaultConnectionProfile`).
- The Console's model picker lists only tool-enabled profiles. The Console is unavailable (note in the panel, greyed menu row) when no profile allows tools.
- **`@Brahma` in the Salon, a researched custom-tool consult and the Atlas lore wizard never use a no-tools profile either.** `resolveBrahmaConnectionProfileForProject` passes over a project or global engine that has tool use off (with a warning, like a deleted one), and its last step is the default profile only if it allows tools, otherwise the first profile that does (`findToolEnabledProfile`); with none, it returns null and Brahma does not answer. `?action=draft-from-lore` now answers 400 for a no-tools profile whether or not it searches the stores. The engine pickers (Settings, the project's Model Behavior card, the lore wizard) list only tool-enabled profiles.
- **One door:** `consoleProfileRefusal` (`lib/services/console-engine/engine.ts`) decides it, from a new `requiresTools` flag on `ConsolePersona`. Brahma sets it.
- Help: `brahma-console.md`, `connection-profiles.md`, `atlas.md`, `project-settings.md` and `custom-tools.md` say so.

#### llama.cpp model manager (plugin 1.2.0)

- **Manage Models on a llama.cpp connection profile.** For a `llama-server` in router mode (started with no `-m`), a new window lists the server's models with their status and can download a model by Hugging Face name, pause and resume a download, load, unload and delete. Downloads run on the server and show a progress bar. **Use in Profile** sets the profile's model. A server started with one model says it has nothing to manage.
- **API:** `POST /api/v1/models?action=server-state|load|unload|download|remove`, addressed by provider, base URL and an optional stored key id. `GET /api/v1/providers` gains `managesModels`.
- **Open to third-party providers:** `@quilltap/plugin-types` 2.16.0 adds `modelManagement?: ProviderModelManager` to `TextProviderPlugin`, with `ModelServerState`, `ManagedModel` and `ManagedModelStatus`. Any provider plugin that sets it gets the same window. Documented in `PROVIDER_PLUGIN_DEVELOPMENT.md` ("Model Management (Optional)") and `LLM-PROVIDER-GUIDE.md`.
- **One door:** new `lib/llm/model-management.ts` is the only host code that reads a plugin's `modelManagement`.
- Plugin: `model-management.ts` uses the router's `/models`, `/models/load`, `/models/unload` and `/models/sse` routes; download progress is sampled from the event stream.
- Help: `connection-profiles.md` gains "Download and manage models on a llama.cpp server".
- **Fix: Use in Profile left the Model field blank.** When the editor already held a fetched model list, a model chosen in the manager was set but not shown, because the picker did not list it. The model is now added to the list before it is selected.

#### llama.cpp embeddings (plugin 1.1.0)

- **llama.cpp is an embedding provider.** An embedding profile can point at a `llama-server` started with `--embeddings` (`/v1/embeddings`). `LLAMA_CPP` joins the embedding provider list in the schema, the export schema and the profile editor; the API key is optional and Base URL defaults to `http://localhost:9931`. **Fetch Installed Models** reads the server's model, and `?action=fetch-models` takes an optional `apiKeyId` so it works on a server that asks for a key.
- **Over-long inputs are shortened and retried.** An embedding server refuses any input longer than `--ubatch-size` tokens (512 by default). The plugin shortens the text by the token counts in the server's error and retries, so a long passage is embedded by its opening. Help recommends a larger `--ubatch-size`.
- **Fix: an embedding profile's optional API key is now sent.** The key was looked up only for providers that require one. A provider that accepts a key without requiring it now sends the key the profile names, and fails if that key no longer exists.
- The embedding profile editor shows **API Key (optional)** for such a provider, and the Base URL placeholder is the provider's own default.
- Help: `embedding-profiles.md` gains "Set up llama.cpp for embeddings" and two troubleshooting entries.

#### llama.cpp provider

- **New bundled provider: llama.cpp** (`qtap-plugin-llamacpp` 1.0.0, provider `LLAMA_CPP`). Connects to a `llama-server` directly, single-model or router. Base URL defaults to `http://localhost:9931` and is accepted with or without `/v1`; the API key is optional. Chat only for now; embeddings are not included.
- **Thinking.** `reasoning_content` streams to the thinking display. **Enable Thinking** is off by default and is switched on the wire in every place the server reads it (`chat_template_kwargs.enable_thinking`, `thinking_budget_tokens`, `reasoning_effort`). **Reasoning Effort** and **Thinking Budget (tokens)** apply when it is on. A thinking profile gets the non-prefill turn anchor in multi-character chats.
- **Real context size.** The model catalog reads `/props`, so Auto-Configure fills Max Context with the context the server was started with, not the model's training maximum. A prompt over that size fails with a message that names the fix.
- **Images.** Image attachments are sent as `image_url` parts. Auto-Configure ticks image support when the server reports a vision projector.
- **Long prompts.** Requests ask for `prompt_progress`, so a slow prompt read on a large model is not taken for a stalled stream. **Request Timeout (seconds)** covers only the wait for the server to accept the request.
- **Samplers.** Top K, Min P, repeat/presence/frequency penalties and seed, plus DRY, XTC, Typical P, Top N Sigma and Mirostat. Blank fields are not sent.
- **Usage.** Prompt-cache hits are excluded from prompt and total tokens and reported as cache reads. Local models are priced at zero.
- **Local providers have one definition.** New `lib/llm/local-providers.ts` (`isLocalProvider`) replaces the `provider === 'OLLAMA'` checks in cheap-LLM selection and pricing, so llama.cpp is preferred for Local First, uses its own model for background work, and gets the local task deadline.
- **Fix: a local profile's API key is no longer dropped for background work.** Cheap-LLM calls, Auto-Configure and vision requests decided "no key" by provider name. They now send the key a profile holds and ask the provider whether one is required, which also lets Auto-Configure use an OpenAI-Compatible profile that has no key.
- **Fix: the Concierge's image-prompt profile list no longer flags keyless profiles.** The Uncensored Desk card marked every profile without a key "No API Key", including Ollama and llama.cpp ones. It now uses the shared `ProfileOption`.
- Help: `connection-profiles.md` gains a llama.cpp section and now points `llama-server` users at this provider instead of OpenAI Compatible.

#### Disguises

- **A character can wear a disguise in a chat.** A disguise is a Markdown file in a `Disguises/` folder in a character's vault, a group's or project's store, or Quilltap General: a name, aliases, pronouns, age, identity, description, physical description (with the five image prompts and a "has a body" flag), a portrait, optional notes for the wearer and an optional outfit. While one is worn, everyone else in the chat (the other characters, the Host, summaries, titles, scene state, story backgrounds, `generate_image`, avatars, memory extraction, tools and the post) meets the disguise. The wearer keeps their own prompt and knows who they are. The operator chooses who else is in on it.
- **Putting one on.** The Salon's participant card has a mask button that opens **A Change of Face**: put a disguise on, change it, take it off, refresh it from its file, or let more seats in on it. The room can hear of it as a departure and an arrival (identical to a real removal and join), as a public unmasking, or not at all. The wearer and anyone let in get a private note from the Host. A change waits for a running turn chain and is refused while an autonomous room is running. New actions: `POST /api/v1/chats/[id]?action=disguise`, `GET ?action=disguise-ledger`.
- **Arriving in one.** New Chat, Add Character and Merge From have an **Arrives as** row under Starting Outfit (`disguiseSelections` / `disguiseSelection`; `casting-defaults` gains `disguiseModes` and `previousDisguises`). A continuation carries each travelling seat's disguises and who knew. A seat arriving disguised composes its opener instead of using its scripted first message.
- **The ledger.** New table `chat_disguise_timeline` (migration `add-chat-disguise-timeline-table-v1`): append-only, one writer. A message keeps the name its seat had when it was written, in every transcript and in the Salon.
- **Faces and clothes.** Putting a disguise on binds its portrait (or a mask placeholder) at once and queues an avatar redraw, which draws the disguise; taking it off restores the earlier face. "Dress the part" puts the disguise's outfit on as one fitting; "Change back" rolls the outfit back when it comes off. The avatar timeline gains `disguise` and `disguise-removed` rows. The chat's `set_all` equip body moved to `lib/wardrobe/fitting.ts`; the avatar actions' bodies moved to `lib/chat/chat-avatar.ts`; `notifyWardrobeChanged` and `rollbackWardrobe` take `announce: 'change' | 'none'`.
- **The post.** A disguise can send and receive letters. A letter is signed by the disguise its sender wears in the sending chat (and a reply to a letter addressed to a disguise is signed by it). A letter to a disguise nobody is wearing waits in the new `held_mail` table (migration `add-held-mail-table-v1`) and is delivered when someone puts it on or at the wearer's next mail check. A letter delivered for a disguise is closed to the doc tools (`character_read: false`). Compose Mail takes `toDisguiseId`.
- **Memory.** Someone in on a disguise remembers "P (W in disguise)"; someone who is not remembers P by name, never linked to the wearer. An unmasking, or being let in privately, writes one memory for each seat that learns it.
- **Characters cannot read `Disguises/`.** The doc tools answer "not found" for any path in that folder, listings omit it, and every file in it is closed to character reads, writes and embedding. A store that already has a `Disguises` folder has those files closed to characters from their next write or scan. With shared vaults on, a disguised wearer's vault is hidden from seats not in on it, and tool results and Librarian notes that would name it go only to those who know.
- **The library.** Disguises cards on the character and project pages and a **Disguises** button on the Aurora index open the library: create, edit, archive, duplicate, file, move between shelves, portraits, **Copy from a Character…**, and the letters waiting for each disguise. Routes `/api/v1/disguises` and `/api/v1/{characters,projects,groups}/[id]/disguises`, with `?reach=true` on the character collection. Published schema `public/schemas/qtap-disguise.schema.json`.
- **One door for outward facts.** New `lib/characters/outward/`: what any party is shown or told about a character (name, aliases, pronouns, age, identity, description, physical description, portrait) now goes through `OutwardCharacter`, a branded type only the door makes. Speaker names, the Host's cards, the `{{user}}` binding, the turn anchor and name handling, Staff lines, scene state, the referent ledger, recall, extraction, self_inventory, Carina, Atlas person terms, tool name resolvers and the image pipelines read through it. `resolveSpeakerNames` is now `loadSpeakerNames`, time-aware.
- **Fixes from a live run in V4test.** A seat's scene-state action told before a disguise came in is no longer shown under the disguise's name. The per-turn memory passes now label each speaker the way the observer knows them (the disguise's name and pronouns to a stranger, "P (W in disguise)" to someone in on it).
- **Fix: whispers no longer reach readers they were not meant for.** Recall's keyword distillation and recent-window query read only lines the responding seat could hear, so a whisper to another character (or a Staff note to one character) no longer steers their memory search. Title generation, scene-state tracking and story backgrounds read the room's conversation only, without whispers (`extractRoomConversation`).
- **Fix: the Host's opening introduction of your own character no longer gives a disguise away.** It used the disguise's name but your character's own description, so the other characters (and the scene-state tracker reading the transcript) recognized who was underneath. It now takes both from the outward door (`loadOutwardCast(chat, ROOM_VIEWER).userBinding()`) in `lib/chat/opening/staff.ts`. Chats opened before the fix keep the old introduction in their transcript.
- **Fix: lines from removed or stepped-away seats now carry their speaker's name in a character's history.** History attribution looked names up only among present seats, so such lines reached the model unnamed.
- **Avatar rolls.** An avatar drawn while a character wears a disguise is linked to the disguise and left out of the character's own avatar rolls.
- **Salon display.** Message bubbles, the streaming bubble, the sidebar strip and the speaker selector show the name and portrait in force at the time; the operator sees "P (W)". `GET /api/v1/chats/[id]` now returns `runState`. New `mask` icon.
- Export, import and backup carry the ledger and held mail. The NDJSON export schema now lists `avatar_timeline`, `wardrobe_history`, `wardrobe_wear`, `disguise_timeline` and `held_mail` records; the avatar timeline's `source` enum gains `disguise` and `disguise-removed`.

#### Salon: participant card layout

- **The participant card is rearranged.** The four tool buttons (regenerate avatar, wardrobe, inventory, disguise) were squeezed into a strip the width of the avatar, so the fourth one spilled into the next column. They are now a wrapping row of 28px buttons (24px wide in a sidebar at its narrowest) under the name, beside the portrait. The connection profile, system prompt, subprompts and talkativeness moved out of the narrow column beside the avatar into a block as wide as the card, with talkativeness on one line. Nudge / Queue / Skip take their own line; the status dropdown shares the next with whisper, speak-as and remove, in that order.
- The disabled "N/A" talkativeness slider on your own seat is gone. The remove and speak-as buttons now have accessible names.
- CSS: `qt-participant-avatar-tools` / `qt-participant-avatar-tool-button` are replaced by `qt-participant-card-tools` / `qt-participant-card-tool-button`; new `qt-participant-card-settings`, `qt-participant-card-talk`, `qt-participant-card-talk-value`, `qt-participant-card-turn` and `qt-participant-card-icon-button`.

#### Max Tokens and the context window

- **Fix: a Max Tokens close to the model's whole context window no longer fails every request.** NanoGPT's catalog lists some models with an output limit a few tokens short of the window (262,134 of 262,144 for `abliteration-ai/abliterated-model`). Auto-Configure wrote that figure to the profile, and NanoGPT then answered 400 ("Your prompt exceeds the model's context length") to any prompt over ten tokens, the Test Message included.
- `lib/llm/output-ceiling.ts` now also learns the model's context window from the provider's live catalog and caps `maxTokens` to the room left after the estimated input (messages, tool schemas, a flat allowance per attachment) and a margin of 1,024 tokens or 10% of the input, whichever is larger. The cap never goes below 1,024. New exports `estimateInputTokens` and `roomForOutput`. A route whose catalog states no window is unchanged.
- Auto-Configure no longer writes such a limit as Max Tokens. An output limit above 90% of the context window is lowered to half the window (`practicalMaxTokens` in `lib/services/auto-configure.service.ts`), and the result names the stated limit beside the figure. The model class still follows the stated limits.

#### Native web search outside the Salon

**Use provider native web search** on a connection profile only took effect in Salon chats. It now also applies in the Brahma Console (conversations and one-shot questions), the Scenario Builder for a real place, and the wardrobe's Import from Instructions when the web is asked for.

- The console engine and `runOneShotToolLoop` passed `useNativeWebSearch: false` to every call. They now pass the answer `buildTools` returns.
- `buildTools` takes a `nativeWebSearch` option so a surface can shut native search. Unset, it follows `webSearch`, so the surfaces that pass `webSearch: false` (Calliope's assistant, Pascal's research consult, Atlas lore) stay off the web.
- New `lib/llm/native-web-search.ts` (`profileUsesNativeWebSearch`) for surfaces that must know before building tools.
- Scenario Builder: a real-place run on a profile with native search counts as having the web even with no search plugin, and the prompt no longer tells the model to call `search_web` when that tool is absent. In-world runs never search.
- Import from Instructions: the same, when **Consult the wider web** is ticked. The reach gains `nativeWebSearch`.
- The Scenario Builder and Import from Instructions dialogs no longer warn that the web is out of reach for a profile that searches natively.
- Not changed: connection-profile Auto-Configure still searches only through a search plugin.

#### Cost estimates from provider catalogs; NanoGPT moderation (plugin 1.2.27)

- **NanoGPT calls now have a cost estimate.** The pricing fetcher (`lib/llm/pricing-fetcher.ts`) reads prices from a provider plugin's live model catalog when the catalog states them, which NanoGPT's does. Before, a NanoGPT model had no price and its chats showed no estimated cost. The catalog is read once a day with a five-second limit; if it cannot be read, the fetch is retried after five minutes. Cache reads and writes are priced at the input rate, because the plugin's catalog entry has no field for cache rates.
- **NanoGPT is a moderation provider.** The plugin registers `MODERATION_PROVIDER` and calls `POST /api/v1/moderations` with NanoGPT's default moderation model. NanoGPT bills these calls.
- **The Concierge's pre-screen picks a moderation provider that has a key.** It used the first registered moderation provider and fell back to the cheap LLM when that one had no key. It now takes the first provider with a key on a connection profile, trying free endpoints before billed ones. A moderation plugin says its endpoint is free with the new `isFree` flag in its `config` (`@quilltap/plugin-types` 2.15.0); the OpenAI plugin (1.0.82) sets it, and a plugin that does not is treated as billed. With an OpenAI profile nothing changes; with a NanoGPT profile and no OpenAI profile, pre-screening uses NanoGPT's moderation endpoint instead of the cheap LLM.
- Fix: the moderation key lookup read only the first connection profile for the provider and gave up if that profile had no key, even when a later one did.
- `@quilltap/plugin-types` 2.15.0: `isFree?: boolean` on the moderation and scoring provider config types.
- `@quilltap/plugin-utils` 3.0.2: `OpenAICompatibleProvider.supportsWebSearch` is typed `boolean`, so a subclass can turn it on without a cast.

#### NanoGPT plugin 1.2.26: web search, sampling controls, pricing, key validation

Changes from a review of the plugin against NanoGPT's API documentation.

- **Native web search.** The plugin now declares web search, so NanoGPT connection profiles show **Use provider native web search**. When it is ticked, requests carry NanoGPT's `web_search` object. Two new profile options, **Search Engine** (NanoGPT default, Native, Linkup, Tavily, Brave, Exa, Kagi, Perplexity) and **Search Depth** (Standard, Deep), shape it. NanoGPT bills each search on top of the tokens.
- **Sampling options.** A new **Sampling** group on NanoGPT profiles: Repetition Penalty, Frequency Penalty, Presence Penalty, Top K, Min P and Seed. `repetition_penalty`, `top_k`, `min_p` and `seed` are newly forwarded; the two OpenAI penalties were forwarded before but had no field in the editor.
- **Reasoning Effort gains Max**, the tier above XHigh.
- **Fix: any NanoGPT API key passed validation.** NanoGPT's model listing answers 200 whatever key it is sent, so the list-the-models check accepted a mistyped key. The key is now checked against `GET /api/v1/usage`, which rejects a key NanoGPT does not recognise. A rate limit or outage does not fail a key.
- **Direct API host.** Requests go to `https://api.nano-gpt.com/api/v1` instead of `https://nano-gpt.com/api/v1`. The website host limits request bodies to about 4.5 MB; the direct host takes 32 MiB.
- **Model catalog pricing.** `getModelCatalog` entries now carry NanoGPT's input and output price per million tokens.
- **Image quality.** A model whose catalog entry lists quality tiers (the GPT Image 2.5 and 2.6 families, among others) gets a **Quality** option on its image profile, and the tier is sent with the request. Other models are sent no `quality`.
- **Embedding fallback list.** Removed `jina-embeddings-v3`, which NanoGPT no longer lists; added `Qwen/Qwen3-Embedding-4B`, `BAAI/bge-large-en-v1.5` and `text-embedding-ada-002`. The live list from **Fetch Models** is unaffected.

#### Dependencies: npm update across root, packages and plugins; Lexical 0.54

- Ran `npm update -S` in the root project, the CLI and every plugin, and plain `npm update` in `packages/plugin-types` and `packages/plugin-utils` (lockfiles only; neither is bumped or republished). Notable bumps: `next` and `eslint-config-next` 16.5.0, `openai` 7.68, `@openrouter/sdk` 1.5.167 (root and the openrouter plugin), `@anthropic-ai/sdk` 1.16 (anthropic plugin), `mermaid` 12.4.1, `dompurify` 3.5.1, `remark-smartypants` 3.1.0, `tar` 8.1.0 (root and the CLI), `@testing-library/user-event` 14.6.14.
- `lexical` and the nine `@lexical/*` packages raised from 0.53.0 to 0.54.0. No source changes were needed. Markdown import now uses Lexical's new default punctuation rules (emphasis beside CJK punctuation is read as emphasis), and Markdown export no longer over-escapes literal `[`, `<` and `&`.
- `dompurify` 3.5.1 types `sanitize()` with `RETURN_DOM_FRAGMENT` as possibly `null`; `sanitizeSvgElement` (`components/chat/diagrams/sanitize-svg.ts`) returns `null` for it.
- `packages/plugin-utils/package.json` gains an `allowScripts` block for `esbuild` and `fsevents`.
- Patch bumps to the eight plugins whose SDK moved (anthropic, deepseek, grok, nanogpt, openai, openai-compatible, openrouter, z-ai), `package.json` and `manifest.json`; all plugins rebuilt.

#### Docs: 4.15 changelog moved to docs/changes

- The 4.15.0 section moved from `docs/CHANGELOG.md` to `docs/changes/CHANGELOG_V4.15.md`. The text is unchanged.

#### Wardrobe: pronoun guidance from the row menu

- **A wardrobe item's `⋮` menu has a Pronoun guidance submenu.** It lists **Everyone** and the four standard pronoun sets, each with a check mark for what the item has now. Choosing a set adds or removes it; **Everyone** clears the guidance. It is offered on every row you can manage, pieces under an expanded outfit included, and not on a borrowed row.
- **Changing an outfit asks about its pieces.** When at least one piece would change, a dialog offers **The outfit and its pieces**, **Only the outfit** or **Cancel**. The same add or remove is applied to each piece, which keeps its other sets. Pieces are every component in the outfit's own wardrobe, nested and archived ones included; components in another wardrobe are left alone and counted in the dialog.
- New collection action `POST …/wardrobe?action=pronoun-guidance` on all four tiers (`{ itemIds, change, components? }` → `{ items, componentsChanged }`), backed by `changePronounGuidance` in `lib/wardrobe/item-mutations.ts`: one read, one projection, and an id outside the tier is a 400 before anything is written.
- `ItemActionMenu` entries take an optional `checked`: such an entry is a `menuitemcheckbox` with `aria-checked` and a check mark. Other menus are unchanged.
- Spec moved to `docs/developer/features/complete/wardrobe-pronoun-guidance-menu.md`.

#### Docs: two new specs

- New spec `docs/developer/features/disguises.md`: a "virtual character" the operator puts on a seated character for one chat. Designed, not started, with its questions settled as decisions of record; listed on the roadmap under the Salon.
- New spec `docs/developer/features/wardrobe-pronoun-guidance-menu.md`: a **Pronoun guidance** submenu on a wardrobe item's `⋮` menu, with a prompt on an outfit to make the same change to its pieces. Proposed, not started; listed on the roadmap under Aurora.

#### Fixes: journal mode at startup (#419)

- **Startup no longer puts the databases into WAL mode.** The migration layer's connections (the migrations themselves, the version guard, the daily optimize and the legacy pepper vault) asked for WAL on every open, while the server defaults to `truncate`. WAL is stored in the file, so every boot switched all three databases to WAL, with `-wal` and `-shm` files in the data directory, until the server's own connections switched them back. Every connection that writes now sets its journal mode through `applyJournalMode` (`lib/database/backends/sqlite/journal-mode.ts`): `truncate` unless `SQLITE_WAL_MODE=true`. It warns when SQLite keeps a different mode from the one asked for. A grep test fails on any other `journal_mode` pragma. `scripts/fix-api-keys.ts` and `scripts/migrate-to-single-user.ts` no longer force WAL.

#### Fixes: document tools (#402, #403, #417)

- **The `general` scope goes through the Quilltap General store** (#402). `doc_*` tools with `scope: 'general'`, and a blank `doc_open_document` from a character off the project roster, wrote to `files/_general/` on disk, out of the Scriptorium and search. Every reader and writer of that space now resolves through the store and refuses when it is missing. Migration `move-general-doc-files-to-store-v1` copies loose files from `files/_general/` into Quilltap General at the same paths (skipping `*_archive` folders and old capabilities reports, and leaving files a `files` row still uses), never overwriting, then moves the originals to `files/_general/_general_store_archive/`.
- **`doc_open_document` defaults to `scope: 'document_store'`, like the other doc tools** (#403). A `mount_point` with no scope opens from that store. A chat document row and the Librarian's announcement name a store only for `document_store` scope, so `self` is never recorded.
- **In an autonomous room, `doc_focus` and `doc_close_document` see a document opened earlier in the same turn** (#417). The job child's repository proxy keeps a read-your-writes overlay for `chat_documents`; two opens of one path show one document, and an open followed by a close in one turn leaves nothing open and returns the chat to normal mode.

#### Fixes: document stores (#396–#401)

- **`PUT` to a store file no longer overwrites without `force`** (#396). An existing destination, checked at the stored path after any WebP transcode, is `409 DEST_EXISTS`. `quilltap docs write --base64` exits 2 there like the default write, and no longer reports a checksum mismatch when the store transcoded an image. The Workbench, the custom-tool run dialog and the file browser's upload send `force` where they mean to replace.
- **The store file routes agree** (#397). `PATCH /blobs/<path>` requires a string `description` (10,000 characters at most) and answers 400 on bad input instead of erasing the caption; `DELETE /blobs/<path>` loads the store and uses its real type; a malformed percent-encoded path is 400 on `/blobs` as on `/files`; `POST ?action=delete-file` on a missing path is 404 like the item DELETE; and `PUT`/`PATCH` on `/files/<path>`, `PATCH`/`POST` on `/blobs` and `POST /folders` go through action dispatch, so a mistyped `?action=` is 400. Shared helpers in `lib/api/mount-file-route.ts`.
- **A content row no longer carries per-location facts** (#398). Content rows are found by bytes, where they live and kind (text or binary); a link's `source` and `fileType` are worked out in the link projection (a database store's link is `database`; a text link's type comes from its own extension). Restore no longer drops a second link to the same bytes, renaming one copy no longer changes the type of another, and a database copy of a PDF also kept in a folder store offers a caption. The CLI's direct reads derive `source` the same way.
- **Store-browser file operations apply the document tools' checks** (#399). Database-store moves, copies, links and deletes go through `database-store.ts` (`moveDatabaseFile`, `copyDatabaseFile`, `deleteDatabaseDocument`): the Inventory/Tools title lint runs, a rename to an extension that does not suit the content is refused, a caption travels into a database store (a move of a captioned file into a folder store is refused), and a document open in Document Mode follows a move into another store.
- **Folder-backed stores keep headings in search chunks, match patterns without regard to case, and agree with tool writes about JSON** (#400). Files are chunked from the same text the database path uses; `Report.PDF` matches `*.pdf`; one file-type gate decides for the scan, the watcher and a tool's write, so a `.json` is indexed only where the store's patterns take it. A link's chunks are replaced in one transaction, and indexing is serialized per path. Existing files get headings back when they change, or with `quilltap docs reindex <store> --force`.
- **Deleting an upload removes exactly its own entry** (#401). `files.mountLinkId` (migration `add-files-mount-link-id-v1`) records the link a row owns, and every upload path fills it, the Almanack included. A copy elsewhere in the store, or a second upload of the same bytes, stays. Rows written before 4.16 fall back to the nearest unclaimed link of the same name, and delete nothing when that is ambiguous.
- A scan of a folder-backed store no longer removes a file the store keeps in the database (a Console attachment in Quilltap General after a Deconvert, for example). It was never on disk, and removing its link deleted the only copy.

#### Fixes: repositories and background jobs (#412–#416, #418)

- **The stuck-job sweep no longer re-dispatches a job that is still running** (#412). It skips the dispatcher's in-flight jobs, and `markCompleted` / `markFailed` compare-and-set on `PROCESSING` and the claimed `attempts`, so a superseded attempt's result cannot change the row. The job child echoes `attempts` on every result.
- **Reads documented as strict now throw** (#413). Memory-extraction cursor reads and image-profile lookups go through `findByFilterOrThrow` / `findOneByFilterOrThrow` instead of wrapping a lenient finder. Text-replacement `bulkReplace` validates first, then counts, deletes and inserts in one transaction, and keeps the order given.
- **Find-then-create upserts have a unique index and a race-safe write behind them** (#414). New `upsertByKey` on the base repository (strict read, then update or create, serialized per key in-process, re-reading the winner on a unique-constraint loss) backs provider models, chat documents, plugin config, character plugin data, conversation annotations, TF-IDF vocabulary and group members. Provider models keep `baseUrl` in their key, so a model without one no longer wipes a stored base URL. Migrations `collapse-duplicate-provider-models-v1` and `collapse-duplicate-chat-documents-v1` merge existing duplicates and add unique indexes that compare a NULL `baseUrl` / `mountPoint` through `COALESCE`. Renaming a chat document onto a path the chat already has replaces the older row.
- **Prompt templates no longer re-run the built-in seed on every read** (#415). The seed runs once at startup, after the system-prompt registry, and again after a plugin install or uninstall.
- **`delete_annotation` in an autonomous room reports the delete it makes** (#416). It checks for the annotation first instead of reading a buffered write's return value. A buffered `create*` whose second argument is not an options object keeps it. A new grep test fails when job-reachable handler code branches on a write's return.
- **`GET /api/v1/memories` without `limit` honors all seven sort keys** (#418). The legacy unpaginated path is gone; both cases sort in SQL.

#### Fixes: instance lock, database startup and shutdown (#404–#411)

**Instance lock**

- **A lock left by a crash whose PID now belongs to another program no longer blocks startup forever** (#407). The server probes the process (`ps`, `/proc` or `tasklist`, no shell); a live PID that is not Node or Quilltap holds the lock only until its heartbeat is five minutes stale. The CLI calls that state SUSPECT, then STALE.
- **The server no longer refuses its own lock when the hostname changes during startup** (#408). A lock is ours when it carries this process's PID and `startedAt`, whatever the hostname. Re-entry refreshes `lastHeartbeat`, hostname and `port`.
- **A live server's lock is no longer claimed after its heartbeat goes stale under another hostname** (#409). A live Node/Quilltap PID holds the lock under any hostname, however old the heartbeat; the server and the CLI now agree on every row of the shared verdict table. A failed heartbeat write logs a warning at once and an error from the third failure in a row.
- **Lock reports tell the truth** (#410). `quilltap db --lock-override` words its output from the lock's verdict and warns on an active or suspect lock instead of calling every foreign-host lock dead; it no longer refuses a reused PID. An unreadable or half-written lock file now shows its own message on the "Database In Use" screen instead of "PID 0". Refusal messages name the remedies that work on that lock and no longer suggest `--lock-clean` or killing a process.
- The "Database In Use" screen now appears on a cold start. Startup claims the lock before encryption conversion and migrations, and records a refusal instead of retrying for ten seconds and exiting. A half-written lock file is waited on for up to six seconds.
- `--lock-override`'s help text says it removes the lock; it said it claimed it.

**Database startup and shutdown**

- **The job child no longer writes the mount index or LLM logs, or does the parent's startup work** (#404). It opens both read-only, and skips integrity checks, checkpoint timers, physical backups, retention, and table DDL hooks.
- **`SQLITE_PATH`, `SQLITE_MOUNT_INDEX_PATH` and `SQLITE_LLM_LOGS_PATH` are retired** (#405). Only the server connection honored them; migrations, encryption, profile re-apply, the Almanack and the CLI used the default files. Startup now refuses, with the reason on the startup screen, when one points anywhere but its database's file in `data/`; one naming exactly that file logs a deprecation warning. Use `QUILLTAP_DATA_DIR`, `--data-dir` or `--instance`. The hand copies in the migration helpers and five LLM-logs migrations are gone.
- **`SQLITE_FOREIGN_KEYS=false` now turns foreign-key enforcement off on the main database** (#406), with a startup warning. The driver is built with enforcement on, so sending no pragma left it on. `docs/DEPLOYMENT.md` now gives the real defaults for `SQLITE_WAL_MODE` (off), `SQLITE_SYNCHRONOUS` (`full`) and `SQLITE_CACHE_SIZE` (`-64000`), and its backup script uses `quilltap db backup` and copies the `.dbkey`.
- **Shutdown drains before it closes** (#411). New `lib/process-lifecycle.ts` owns SIGTERM, SIGINT and the fatal handlers: in-flight HTTP requests and the job child's jobs (and the parent's application of their writes) get up to five seconds, then one teardown closes LLM logs, mount index and main, and releases the lock. Each step is caught, so a failed close never skips the lock release, and a closed backend no longer reopens itself. Uncaught exceptions and failed startups run the same teardown. Checkpoints outside WAL mode log as skipped.
- Every fatal startup error now appears on the startup screen.
- First-run setup leaves encryption to the next restart when a database fails to close; converting under a still-open handle could lose its writes.
- `instrumentation.ts` keeps its start-up exit helper's imports behind the `NEXT_RUNTIME === 'nodejs'` guard. Outside it they pulled better-sqlite3 into Next's Edge build of the file, and every page answered 500 in development. A new test fails on any dynamic import outside the guard.

#### Docs: developer doc file names normalized

- Renamed three files in `docs/developer/` to the upper-case, underscore style the others there use: `docker-test-plan.md` to `DOCKER_TEST_PLAN.md`, `FILE-SYSTEM-IMPLEMENTATION.md` to `FILE_SYSTEM_IMPLEMENTATION.md` and `DEAD-CODE-REPORT.md` to `DEAD_CODE_REPORT.md`. Contents unchanged. Updated the references: the update-documentation index, release checklist 6 and `DEVELOPMENT.md`'s release list.

#### Docs: completed specs from before 4.14.0 removed

- Deleted 198 finished specs from `docs/developer/features/complete/`: everything closed by the 4.14.0 tag, plus the Refactor 4.12 and 4.13 sets and `composer-4-11-document-references.md`, which were closed later. Ten specs remain. All of the removed specs are in the `4.15.0` tag; `docs/developer/features/ROADMAP.md` says how to read one.
- `calliope-live-audit-matrix.csv` moved to `docs/developer/` instead, since `__tests__/unit/lib/themes/registry.test.ts` and `scripts/theme-fit-report.ts` read it.
- Removed links to the deleted specs from the rules files, `API.md`, `DDL.md`, `PROMPT_ARCHITECTURE.md`, the other developer docs, READMEs and the update-documentation index. Kept specs and `DEAD_CODE_REPORT.md` name them in plain text where they record history. Code comments, older changelogs and release notes still cite the old paths.
- The roadmap's open "Diagrams, iteration 2" item now carries its own plan instead of pointing at the deleted diagrams spec.
- Dropped the spelling-check allowlist entries for six deleted specs.

#### Docs: older changelogs moved to docs/changes

- `docs/CHANGELOG_V0.md` through `docs/CHANGELOG_V3.md` now live in `docs/changes/`. `docs/CHANGELOG.md` stays where it is, and the package changelogs stay in their packages (they ship in the npm tarballs).
- `docs/CHANGELOG_V4.md` is split into one file per minor version, `docs/changes/CHANGELOG_V4.0.md` through `CHANGELOG_V4.14.md`, each with that minor's releases newest first. The text is unchanged; only the file title differs.
- Updated the paths that pointed at them: the spelling-check allowlist, release checklist 3 and the roadmap. Relative links inside the moved files now point one level up.
- `tag-for-release` now moves the previous line's sections into `docs/changes/CHANGELOG_VX.Y.md` at each minor release, so `docs/CHANGELOG.md` keeps only the current line. An untagged bugfix-line section moves with its minor version and gets a note saying which release shipped it. The `git add` lines in both flows now stage `docs/CHANGELOG.md`, which they had left out.
- The untagged 4.14.2 section (bugfix-line fixes that shipped in 4.15.0) moved to `docs/changes/CHANGELOG_V4.14.md` with that note.

#### Refactor: database and document stores

A refactor of the document-store and database layers, with the bugs found on the way fixed. Deferred findings are filed as issues #396 to #418.

**Document stores: data safety**

- **Scanning a store whose folder cannot be reached no longer empties its index.** A scan removes what it did not find on disk, and an unplugged drive, an unmounted share or an unshared Docker path looked like an empty folder. The scan is now refused (`409`, `scanStatus: 'error'`) and nothing is removed. A directory inside the store that cannot be read keeps its indexed files, and the scan reports it.
- **A file renamed on disk only by letter case is no longer dropped from the index.** The scan keeps its entry, chunks and embeddings and takes the new spelling.
- **A file that has lost all its text no longer keeps its old chunks in search.** The scan and the single-file reindex both retire them.
- **Deconvert (database to folder) no longer loses files.** It writes every file, reads each back against its SHA-256, and only then switches the store. If any file cannot be written or checked, nothing in the database changes and the store shows a conversion error. It also keeps the store's chunks and embeddings by re-pointing its links at the files on disk (the index used to be emptied and never rebuilt), then scans.
- **The edit dialog and `PATCH /api/v1/mount-points/[id]` can no longer flip a store between database and folder storage.** The flip left a database store's documents to be deleted from the index by the next scan. Use Convert or Deconvert. Filesystem and Obsidian can still be swapped.
- **A conversion or scan interrupted by a shutdown no longer leaves the store stuck.** At startup a store left `converting` or `deconverting` is marked with a conversion error and a message; a stale `scanning` mark is cleared.
- **Convert (folder to database) keeps a text file that is not valid UTF-8 byte for byte**, as a stored file, where it used to be decoded and changed. Converted files now read from the database when reindexed.
- **Deleting a file no longer removes the same bytes held elsewhere.** A `files` row's delete removed every link to its content, in every store. It now leaves links in other stores, pictures kept in a `photos/` album, and content another `files` row still uses.
- **An upload no longer overwrites a text document of the same name.** The "find a free name" rule looked only at stored files; it now sees documents too.
- **A caption is no longer cleared when a file is overwritten** (a regression of bug 155).
- **A folder in a database-backed store can no longer be moved inside itself**, which made the folder its own parent and hid everything in it. Folder moves and folder listings now match contents without regard to ASCII letter case, as path lookups do, so a file stored as `lore/notes.md` moves with the folder `Lore`.
- **Saving a document twice in quick succession no longer reports "modified by another process".** The save returned its own clock reading, not the time it stored.
- **Folder rows whose directory was removed outside Quilltap no longer linger in the browser.** A scan removes them, and deleting one in the browser now works.
- **A file copied into `files/` while the server runs no longer takes over the record of an upload with the same bytes.** The watcher treated any record with a matching SHA-256 as moved, including one whose bytes are kept in a document store, and re-pointed it at the loose file. It now matches only a record whose own file is gone from `files/`, as startup reconciliation does.
- **The watcher no longer deletes the record of a vanished file that is still in use**: a character's avatar or archive bundle, or a file linked to a message. Startup reconciliation already kept those; both now ask one rule (`lib/file-storage/record-references.ts`). When the characters cannot be read, neither deletes anything; reconciliation used to delete every such record in that case.
- Stray files filed into the Uploads store record the SHA-256 of the bytes as stored.

**Document stores: copy, move and write (store browser and CLI)**

- **A copy between two folder-backed stores is now a real copy.** It was a hard link when both were on one disk, so editing the copy changed the original. Where the disk supports it the copy shares blocks until one side changes.
- **A move between a folder and the database writes and checks the destination before it removes the source.** It used to delete the source first and compare checksums afterwards.
- **A write, copy or move into a store whose folder is missing is refused** (`409`). It used to create the missing directory tree and report success.
- **A copy or hard link between database-backed stores carries the original's caption, extracted text and access settings**, and is chunked at once. It used to be created with default settings and no chunks, so it was missing from search until the next restart.
- **A move between two folder-backed stores keeps the file's index entry**, with its chunks, embeddings and caption. It used to be deleted and indexed again.
- **Renaming or moving a file in the store browser now updates documents open in a chat**, as the document tools already did.
- **Bytes written into a database-backed store by the store browser or `quilltap docs write` go through the same pipeline as an upload.** Text extraction, chunking and embedding now happen at once. A bitmap image is stored as WebP, and the response reports the stored path and SHA-256 (`destPath`, `destSha256`); it used to report the requested ones, and a second write of the same image name could overwrite the first without `force`.
- Files written into a folder-backed store by the browser are queued for embedding at once.
- `copy-file` with `force` between database stores no longer rewrites bytes; `force` only allows overwriting the destination.

**Document stores: sync**

- **`quilltap sync` no longer converts images.** The store's writer had started converting bitmaps to WebP, so a pushed `.png` landed as `.webp` and was pushed again on every run. Sync now stores bytes exactly, as documented.
- A text file that is not valid UTF-8 is stored byte for byte instead of being decoded.
- A PDF or Word file pushed by sync has its text extracted right away. It used to wait for the next restart.
- A store whose last conversion failed can be synced.

**Document tools**

- Document tools now check a document's access settings against the same path the store reads.
- `doc_list_files` only lists folders inside the store or area it was asked about.
- `doc_write_blob` honors a document's write setting and will not replace a document with a binary file. `doc_delete_blob` checks access before it says what is at a path.
- `list_images` follows the same shared-vault rule as the document tools: the reading character needs System transparency.
- Copying, moving or creating a document no longer overwrites an uploaded file at the same path. New Document picks a name no file of any kind holds.
- `doc_close_document` reports an error when its path matches no open document, and no longer leaves Document Mode while other documents are open. It also leaves Document Mode correctly when it runs in a background job.
- An open document follows a move when the path was typed with different capitalization or separators.
- Saving a document in a database-backed store builds its search chunks once, not twice.
- **A document a character writes in an autonomous room is searchable as soon as the turn's writes land.** A document saved from a background job had index data from its previous revision written back over the new one, and a new document had no search chunks until the store was next scanned (a restart or a manual scan). The server now builds the chunks itself once the job's writes are committed, then queues their embeddings.
- Semantic search of document stores no longer includes the vaults of archived characters when no store is named, and a threshold of 0 is honored.

**Document store data layer**

- Moving a file between two database-backed stores moves its search chunks with it (`docMountFileLinks.moveLink`, one transaction). Emptying or deleting a store no longer removes chunks that belong to a file in another store. The maintenance sweep re-files any chunk filed under the wrong store.
- Mount-chunk cache: an invalidation made in the parent process now reaches the job child through one door, `invalidateMountPoint`. A notification raised inside a write transaction is sent after it commits. The cache is a process singleton.
- Overwriting an uploaded PDF, DOCX or text file with different bytes clears the text extracted from the old bytes, its conversion state and its chunks. Captions are kept; images keep their stored text.
- Startup case repair folds ASCII only, like the unique index, and no longer renames files that differ only in non-ASCII case. It is skipped in the job child.
- The orphan reaper removes a vanished store's links through `removeMountLinksTx`. Only the links repository may delete link rows.
- `docMountBlobs.listByMountPoint` escapes `_` and `%` in its folder filter.
- A `.qtap` import puts every folder, document and file path in the bundle through the same normalisation as a write (`normaliseRelativePath`). A record with no usable path is skipped with a warning; a folder or document name that is missing is taken from its path.
- `normaliseRelativePath` turns backslashes into separators before it collapses the path, so its result no longer changes when normalised a second time (`.\x.md` came out as `./x.md`).
- The tiered mount pool reads character rows without loading their vaults, so a character with an unreadable vault file keeps access to that vault.
- `project_doc_mount_links` and `group_doc_mount_links` get their unique `(owner, mountPointId)` index on first access, not only from migrations. Exact duplicate links are removed first, oldest kept.

**Instance lock**

- **`quilltap db --write`, `db optimize`, `instances restore-key` and `maintenance run` no longer take a running server's lock** when the lock records a hostname other than the one the machine reports now (macOS changes its reported hostname). The CLI took the lock, opened the databases beside the server, and removed the lock on exit, which shut the server down. The CLI and the server now share one tested rule.
- A CLI write session recognizes its own lock by PID and start time, so a hostname change mid-session no longer stops its heartbeat or strands its lock.
- An empty or corrupt `quilltap.lock`, left by a crash while the lock was being created, no longer blocks every start. The server claims it after it has sat untouched for five seconds. `quilltap db --lock-clean` now removes such a file on its own (it used to need `--lock-status` as well).
- A lock file that exists but cannot be read stops startup with a lock-conflict error that says why. It is never claimed or removed.
- A heartbeat that cannot read the lock file, or finds it corrupt, warns and retries at the next tick instead of shutting the server down.
- The lock file is created atomically (temp file plus hard link, with an exclusive-create fallback).

**SQLite layer**

- `run_sql` queries using `REGEXP` against the LLM logs database no longer fail with "no such function: REGEXP". The read-only connection registers the same SQL functions as the database's own connection (`prepareConnection`).
- The mount index and LLM logs connection, guard and protection modules are instances of one implementation (`sibling-database.ts`, `sibling-client.ts`, `database-protection.ts`); the main database's protection uses the same code. Physical backups share one filename builder, parser and create routine. One loader sits behind the three config loaders. Exported names, log lines and backup file names are unchanged.

**Repositories and background jobs**

- Document tools and `search_scriptorium` no longer fail inside an autonomous room that belongs to a project, and `doc_open_document` / `doc_close_document` no longer fail in any autonomous room. The job child could not classify several repository methods. A guard test now requires every public repository method to classify as a read or a write for the child, or be listed as parent-only.
- A leftover `chat_settings` row for a retired user id no longer decides how long LLM logs are kept. The log cleanup, autonomous-room and danger-scan schedulers and the memory calendar's time zone read this instance's settings (`chatSettings.findForInstance()`).
- Memory extraction's check for an account a character already told never matched, so a retold account could be recorded twice (`findRecentWithKeyword`).
- Backfill progress, Regenerate All status, conversation-summary status and the Tasks Queue undercounted or hid jobs once more than 100 were queued. The Tasks Queue lists the jobs that run next.
- The search-and-replace preview no longer counts memories that match only in a different letter case, which the replacement would not change.
- Recalling a memory, or the consolidator reviewing it, no longer changes its Updated Date.
- A failed read of the job queue during enqueue is logged instead of being treated as an empty queue.
- Wardrobe and Inventory folder writes share one lock per folder across the server process, not one per Next.js bundle.
- The chat list and home page count each chat's messages with one SQL query. LLM log listings for a chat or a character, the Commonplace Book list (with no search term), embedding profile statistics, project pages and conversation search read only the rows they need.
- `AbstractBaseRepository` provides `create`, `update` and `delete`; fifty overrides that only delegated are gone. Added `requireMainDb` / `runAtomicallyOnMainDb`, `findByFilterOrThrow` / `findOneByFilterOrThrow`.

**Structure**

- Store administration (create, update, scan, convert, deconvert) has one module, `lib/mount-index/store-admin.ts`; the routes are thin handlers and `mount-points/[id]/route.ts` is half its size. Refusals are `{ error, code }` with one status mapping.
- The storage bridges write through `writeStoreBlob` (`lib/file-storage/store-blob.ts`), which also owns read, exists and delete by `mount-blob:` key.
- One rule for which stores a whole-library search covers (`lib/mount-index/searchable-stores.ts`).
- Removed dead code: the pluggable file-storage backend interface and unused manager and backend methods; the legacy non-SQLite chat-message backend; unused user-scoped repository wrappers; unused methods across the chats, characters, memories, LLM logs, embedding-status, background-jobs, projects, files, tags and template repositories; unused document-editing helpers; the server's unused lock override.
- `docs/developer/FILE-SYSTEM-IMPLEMENTATION.md` rewritten to describe the current file storage.
- The two `restructure-file-storage` migrations take their filename rule from `migrations/lib/safe-filename.ts` instead of importing the file-storage manager, and now report progress from their loops.
- The Atlas write-fence test ran `git grep` through a shell that rejected one of its patterns, so that check searched nothing and passed. It now calls `git grep` directly and fails on any error other than "no match".
