# Quilltap Changelog

## Recent Changes

### 4.16-dev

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


### 4.15.0

#### Release checklist 15: documentation freshness

- `docs/releases/4.15.0.md` brought up to date with the commits since it was drafted: the issue count is now 147 (#237–#395), with the four dogfood issues and the no-wardrobe scene-state fix under Repairs, the New Chat no-character warning, the WCAG pass, and the plugins' SDK versions. `pubDate` and the signature date moved to 2026-12-01 (still to be set at release).
- `docs/developer/API.md`: `POST /api/v1/photos` takes `fileId` or `linkId`; `GET /api/v1/images/[id]` accepts an album link id; `PUT /api/v1/plugins/[name]` saves the choice; `GET /api/v1/ui/search` tag results' `usageCount` and `url`.
- Help: `plugins.md` (the on/off switch survives a restart), `settings.md` (no sidebar width), `chat-settings-ai-services.md` (no uncensored vision second chance in a Locked chat), `scene-state-tracker.md` (a character with no wardrobe is not described as naked).
- `docs/FEATURES.md`: `#` document references, Share, and store renaming with former names.
- `docs/developer/DEVELOPMENT.md`: project tree matches the directories that exist, the other `npm run lint` gates, a broken `plugins/README.md` link, and `http://localhost:3000`.
- `docs/developer/rules/README.md` lists the two new `platform.md` sections; `rules/characters.md` points at `lib/wardrobe/vault-writes.ts`.
- About page: Prism added to the editor credits (`prismjs` is now a direct dependency).
- `update-documentation.md`: fixed the moved `settings-redesign.md` entry and added eight missing docs.

#### Release checklist 14: UI and WCAG 2.2 AA pass

- **Focus ring on muted surfaces** (SC 2.4.7 / 1.4.11). In light mode the ring fell below 3:1 against `--theme-muted`: Art Deco 2.47 (ring `hsl(43 85% 29.5%)` → `hsl(43 85% 25%)`), Great Estate 2.81 (`var(--p-amber-40)` → `hsl(43 70% 37%)`), Rains 2.73 (`hsl(45 6% 54.5%)` → `hsl(45 6% 50%)`).
- **Input borders on popovers and dialogs in dark mode** (SC 1.4.11). The field border fell just under 3:1 on `--theme-popover` (the emoji picker's search box sits there): default 2.91 (`--theme-input` dark 43.5% → 45.5% lightness, in the registry and `_theme-defaults.css`), Art Deco 2.93 (34.5% → 36%), Great Estate 2.93 (38% → 39.5%), Old School 2.84 (43.5% → 46%). Rains' raised dialog surface measured 2.87 (`--qt-input-border` dark 47% → 50%).
- Theme versions bumped to 2.0.2: Art Deco, Great Estate, Old School, Rains. Theme snapshots, schemas, `THEME_TOKENS.md` and the CLI theme engine regenerated.
- **Theme preview dialog lost the "Quilltap" wordmark in dark mode.** The banner paints its own computed colors, but `BrandName` kept `--qt-brand-fg` from the page, so in dark mode it drew near-white on the light banner. `ThemePreviewModal` now sets `--qt-brand-fg` on the description, as `ThemeCard` already did.
- **Unlock and setup errors are announced** (SC 3.3.1 / 4.1.3). The unlock passphrase error and the two setup-page errors now carry `role="alert"`; the unlock field gets `aria-invalid` and `aria-describedby` pointing at the error.
- **The Salon composer and the markdown editor declare `aria-multiline`**, and the composer's visual placeholder is `aria-hidden` (it already had `aria-placeholder`, so screen readers announced it twice).

#### Fixes from the release checklist 3 dogfood issues

- **A tools-only turn handed the turn back to the same character** (#393). When a character's turn hit the tool-iteration cap without writing anything, `closeToolsOnly` saved the tool rows but never recorded the turn in `spokenThisCycleParticipantIds` or struck it from `cycleOrderParticipantIds`. The chain then picked the same character again, re-running its tools (three images billed for one asked). The pass and tools-only outcomes now share `spendTurnInCycle` (`lib/services/chat-message/turn-outcome.service.ts`), which also reports whether the turn closed the cycle, so Turns mode stops correctly. Test: `__tests__/unit/lib/services/chat-message/turn-outcome-tools-only.test.ts`.
- **Every fresh instance showed 16 DEAD embedding jobs** (#394). A full embedding reindex marked the jobs it superseded as DEAD with "Superseded by new reindex", which the Tasks Queue shows as failures. `handleEmbeddingReindexAll` now deletes superseded PENDING / FAILED / PROCESSING `EMBEDDING_GENERATE` jobs with `deleteByTypesAndStatuses`, as the memory sweeps already do; a running job's late completion is a no-op. `BackgroundJobsRepository.cancelByType` had no other caller and is removed. Test: `queue-and-translator-real-sqlite.test.ts`.
- **New character vaults reported 0 files** (#395). Writes straight through `writeDatabaseDocument` (the vault scaffold, prompts, wardrobe, scenarios) never refreshed the store's cached stats. The database-backed store event bridge in `lib/mount-index/watcher.ts` now calls `docMountPoints.refreshStats` once per debounced burst of writes, deletes and moves, alongside the embedding enqueue (skipped in the job child, whose writes are buffered). Test: `lib/mount-index/__tests__/watcher-db-store-stats.test.ts`.
- **`hooksRemovedSince` was duplicated inline** (#392). `removedHooksUsed` (`lib/themes/hooks/lint.ts`) now calls it instead of repeating its filter. The six bundled themes now declare `hooksVersion: 2`, the current catalogue; none of their CSS uses the `data-nav` values version 2 moved.

#### Release checklist 8: theme classes on new controls

- Four inputs added since 4.14.1 colored themselves with raw `accent-[var(--color-primary)]`. They now use the token-driven `qt-checkbox` / `qt-radio` hooks, so themes control their fill, border, size and focus ring: `components/characters/CanDrawDiagramsToggle.tsx`, `components/wardrobe/CanChooseOutfitToggle.tsx`, `components/wardrobe/outfit-selector.tsx` (radio), `components/chat/MergeConversationModal.tsx`.
- The bordered segmented groups in Pascal's Workbench (`WorkbenchEditor.tsx`, `BuilderForm.tsx`, `GateSection.tsx`, `ProvingBench.tsx`) now name `qt-border-default` instead of relying on the global border-color fallback.

#### Tests: backup restore keeps the 4.15 data-model additions

- Release checklist 11 (backup/restore completeness). No gaps found: the backup dumps whole rows and the restore spreads them, so every new column rides along. Added a "4.15 data-model additions" block to `__tests__/unit/lib/backup/restore-field-fidelity.test.ts` pinning the connection-profile usage ledgers (and an older archive's single total mapped into the chat ledger), `chats.totalCacheReadTokens` / `totalCacheWriteTokens` / `runSpendUSD`, and `chat_settings.timezone` / `composerDocReferences`. `doc_mount_points.formerNames` was already covered by `mount-index-coercion.test.ts`.

#### Dead code sweep (release checklist 6)

- Removed exports with no production caller: `navGroupForTabKind` and `navGroupOfItem` (`lib/navigation/registry.ts`), `isDirectlyUnderBrahma` (`lib/brahma-console/attachments.ts`), `WIZARD_REASONING_HEADROOM` (`lib/services/character-wizard.service.ts`; it was an alias of `REASONING_HEADROOM_TOKENS`), `RESEARCH_DOCUMENT_TOOL_NAMES` / `RESEARCH_RECORD_TOOL_NAMES` / `RESEARCH_KIT_TOOL_NAMES` (`lib/tools/handlers/research-kit-handler.ts`), and the unused type aliases `DraftSaver`, `BuiltinCharacterName` and `ItemImages`. Their tests now compute the same values locally, so no assertion was dropped.
- `prismjs` is now a direct dependency. `components/code-editor/` imports it, but it was only installed as a dependency of `@lexical/code-prism`.
- `knip.json`: added the CLI theme-engine entry (`lib/themes/cli/index.ts`, `logger.ts`) and `scripts/theme-probe/run.ts` as entry points; ignored `@quilltap/plugin-utils` (Jest maps it to `packages/plugin-utils/src`) and `playwright-core` (the theme probe loads it from outside the repo). Details in `docs/developer/DEAD-CODE-REPORT.md`.

#### Release checklist 13: CLI docs

- CLI changes since `rel/4.14.1` added no commands or flags; the completion scripts and `--help` text were already current (completion-coverage test passes). `packages/quilltap/README.md` now documents three behavior changes it missed: `instances remove` clears the default when it removes the default instance, `migrations` in an npm-installed CLI reads the list bundled with its release, and `file-verify` reports nothing as evicted off macOS (says so, and adds `detectionSupported` to `--json`).

#### Test: filesystem boundary grep-test

- Added `__tests__/unit/lib/fs-boundary-chokepoint.test.ts`, a ratchet that fails when a module in `lib/`, `app/` or `packages/` (CLI excepted) imports `fs` without being on its allowlist of 83 provider and disk-infrastructure files, or when an allowlisted file stops importing it. Release checklist item 1 audit since `rel/4.14.1` found no violations. Rule recorded in `docs/developer/rules/platform.md`.

#### Plugins rebuilt on plugin-types 2.14.0 and plugin-utils 3.0.1

- Release checklist item 10. All 15 bundled plugins now require `@quilltap/plugin-types` `^2.14.0`; the 14 that use plugin-utils require `@quilltap/plugin-utils` `^3.0.1`. Each got a patch bump (`package.json` and `manifest.json`) and was rebuilt, so the bundles read host services through `readHostServices()`. No behavior change: the globalThis keys are the same.
- Fresh installs also picked up in-range SDK updates: `openai` 7.65.0 → 7.66.0 (openai, grok, z-ai, deepseek, nanogpt, openai-compatible) and `@openrouter/sdk` 1.5.147 → 1.5.151 (openrouter).

#### Release checklist 3: fresh-instance dogfood fixes

A full first-run pass on a new instance (NanoGPT for chat, embeddings and images) found these:

- **A character with no wardrobe was described as naked.** The operator's own character starts with no wardrobe. Every new chat gave it empty outfit slots, and the scene-state tracker described empty slots as "completely naked and unadorned". It passed that to the cheap LLM as the clothing baseline, and the characters reacted to it. `describeEquippedOutfitTitleOnly` (`lib/wardrobe/resolve-equipped.ts`) now returns nothing when nothing is worn and the character has nothing it could wear. The scene-state prompt (`lib/memory/cheap-llm-tasks/image-scene-tasks.ts`) then says the clothing is unspecified and should be taken from the narrative. A character with a wardrobe that has been undressed is still described as naked. Chats that already have the old scene state keep it until the next scene update. Test: `__tests__/unit/lib/wardrobe/describe-equipped-title-only.test.ts`.
- **Tasks Queue undercounted Active Jobs.** It counted the job list, and each status in that list stops at 100 rows, so the first-run embedding backlog read 104 when 177 were waiting. `handleTasksQueue` (`lib/system-tools/tasks-queue.ts`) now adds up the status counts. Test: `tasks-queue-claim-order.test.ts`.
- **Help:** `help/setup-wizard.md` now says that picking an image provider does not turn on story backgrounds, and gives the setting that does.

#### Release checklist 5: API standard

- Every API route is under `/api/v1/` except the three sanctioned ones (`/api/health`, `/api/plugin-routes/[...path]`, `/api/themes/*`). All new and changed routes since 4.14.1 use the context middleware and `?action=` dispatch. The two memory-extraction actions in `app/api/v1/chats/[id]/actions/memories.ts` now answer through `successResponse` instead of a hand-built `NextResponse.json`.

#### Release pass: leftover debug logging pruned

- Removed two per-call browser `console.debug` traces added this cycle: the source-line-to-block result in `app/salon/[id]/components/markdown-source-lines.ts` and the "absorbed re-serialization" note in `app/salon/[id]/hooks/useDocumentMode.ts`. All other logging added since `rel/4.14.1` is deliberate and stays.

#### Tests: regression coverage for fixes since 4.14.1

- Release checklist item 2. Added a regression test for each fix since `rel/4.14.1` that shipped without one. Each fails with its fix reverted: Profile name and email can be cleared (#371), no Export for the Default theme (#377), restore summary says "Connection Profiles" (#373), an out-of-budget autonomous room says "Start" (#356), the chat Export fallback name ends in `.jsonl` (#366), the Default System Prompts plugin reports its package version (#370), the `chat_settings.timezone` migration (#378), and OpenAI usage excludes prompt-cache hits (cd4adb4df).
- New direct tests for modules that had none: `lib/chat/tool-call-fold.ts`, `lib/services/host-notifications/scenario-kinds.ts`, `app/files/StrayFilesNotice.tsx` and `ComposerDocReferencesSettings.tsx`.
- With each fix reverted, the tests that came with the other 33 bugfix commits since 4.14.1 fail. No new tests were needed for those.

#### New Chat warns when you have no character

- The New Chat dialog now shows a warning under **Play As (Optional)** when no cast member is set to Play As, so the user would enter as themselves with no character. It is not shown for an autonomous room. The chat can still be started. (`components/new-chat/NewChatForm.tsx`, with tests in `NewChatForm.test.tsx`; help: `help/chats.md`.)

#### Docs: 4.15.0 release notes draft

- Added `docs/releases/4.15.0.md`, covering everything since `rel/4.14.0` that 4.14.1 did not announce, including the unreleased `### 4.14.2` section below. `pubDate` and the signature date are placeholders (2026-11-30) to be set at release.

#### Every tool loop now shows its work while it runs

A tool loop is a model call that can run tools and keep going until it has an answer, which can take minutes. The Scenario Builder, the Atlas "Draft from lore" wizard and the wardrobe designer already showed a live log: who is working, one line per tool call, and the model's reasoning as it streams. Three loops ran with nothing on screen: a Carina answerer, `@Brahma` asked from a Salon chat, and a custom tool's researched consult. They now show the same log.

- **Where it appears:** in the Salon, above the composer, for any of the three (a character's `ask_carina` or `run_custom`, `@Name:` markup, a trigger phrase, a `/` command); in the custom-tool run dialog and the Run Tool dialog while a run is out; in the hold dialog while a Re-ask is out; and on the Workbench's proving bench for a live consult. It disappears when the run ends. Nothing in it is saved or sent to a model.
- **What a line says:** the shared table `describeAgentRunActivity` (`lib/agent-runs/describe.ts`) covers the research kit (`find_documents`, `list_documents`), the document reads, the record lookups and `run_sql`, which now shows the start of its SQL. `qtap://` addresses are shown decoded. The Atlas wizard uses the same table, so it gains these lines too; the Scenario Builder's own table gained `find_documents` and `list_documents`, which it used to report by tool name.
- **Styling:** new `qt-agent-run-log` class, with `-strip` (the Salon band) and `-header` (above a dialog's content) variants, in `app/styles/qt-components/_chat.css`.
- **How it works:** new `lib/agent-runs/registry.ts`. A loop with no stream of its own calls `openAgentRun` and writes through the run's controller and encoder. The encoder is a new `observedFrameEncoder` (`lib/chat/stream-frames.ts`): `encodeFrame` hands each frame to the run before encoding it, so the loops' existing frames are reused. The registry is in memory, scoped by chat id (or `workbench`), and keeps no tool results. Each change publishes a new `agentRuns` realtime topic; the client reads `GET /api/v1/system/agent-runs?scope=…` (new) through `useAgentRuns` and draws it with `AgentRunLog`.
- **Autonomous rooms:** a run opened in the job child is mirrored to the parent over a new `agent-run` IPC message and dropped if the child exits.
- **`runOneShotToolLoop` now requires a `controller`** and accepts an `encoder`. A caller passes a live stream's controller or an agent run's.
- The tool-call fold (`applyToolCallFrame`) moved to `lib/chat/tool-call-fold.ts` so the server and the browser share it; `components/agent-stream/parse-agent-stream.ts` re-exports it.
- **Tests:** new `__tests__/unit/lib/agent-runs/` (registry, log lines, and a chokepoint test that lists every module running a tool loop as a stream or an agent run and fails on a new one), a route test, an `AgentRunLog` component test, and cases added to the Carina, inline Brahma, researched consult, one-shot loop, stream-frame and realtime topic suites.
- **Docs:** `docs/developer/rules/tools-and-consoles.md` ("No silent tool loop"), `API.md`, `BACKGROUND_JOBS_CHILD.md`; help pages `carina.md`, `brahma-console.md` and `custom-tools.md`.
- **Checked live** on a development instance: a researched custom tool run from the dialog (8 lookups), an `@Brahma:` question (7 lookups) and a Carina question to a character on a reasoning model (reasoning streamed into the log). The job-child mirror is covered by unit tests only.

#### The host-to-plugin contract is defined once, in plugin-types

What the host gives a plugin — a logger that writes into Quilltap's own log, and the application version — reached plugins through two `globalThis` keys. Their names and value types were written out separately in `@quilltap/plugin-utils` (the reader) and in the host's logger bridge (the writer), which kept its own hand-copied logger interface. They now have one definition. No behavior changed: the two keys are the same, so every plugin already built keeps working.

- **plugin-types 2.14.0** (published): `src/common/host-services.ts` holds `QuilltapHostServices` (`createLogger`, `appVersion`), `PluginLoggerFactory`, `PluginLoggerWithChild`, and the functions that write and read the services: `provideHostServices`, `withdrawHostServices`, `readHostServices`. Each service is optional to the reader, so a plugin still works outside Quilltap or under an older host.
- **plugin-utils 3.0.1** (published): `createPluginLogger`, `hasCoreLogger`, `getQuilltapVersion` and `getQuilltapUserAgent` read through `readHostServices()`. `PluginLoggerWithChild` is re-exported from plugin-types. The four `__inject*` / `__clear*` functions still work and are deprecated. Requires plugin-types `^2.14.0`, the first version with those functions. No change to its exports.
- **Host:** new `lib/plugins/host-services.ts` is the only code that provides the services (`provideHostServicesToPlugins`, `withdrawHostServicesFromPlugins`). `lib/plugins/plugin-logger-bridge.ts` now only builds the logger and takes its types from plugin-types. `lib/startup/plugin-initialization.ts` no longer imports plugin-utils.
- **`@quilltap/plugin-utils` is removed from the root dependencies.** The host imports plugin-types only; plugin-utils is a plugin-side library, and each plugin installs and bundles its own copy. The root requires plugin-types `^2.14.0`.
- **No plugin was rebuilt or bumped.** Their `^3.0.0` range already admits plugin-utils 3.0.1; they pick it up at the next dependency update.
- **Tests:** Jest maps `@quilltap/plugin-types` to its source, as it already did for plugin-utils, so the host, plugin-utils and the plugins are tested against one copy. New `host-services-contract.test.ts` pins the two key names and fails if they appear in a second source file, if anything but `lib/plugins/host-services.ts` provides services, or if the host imports plugin-utils. The rule is in `docs/developer/rules/workflow.md`.
- **Checked across versions:** the 15 existing plugin bundles, built with plugin-utils 3.0.0, take their loggers from services written by the new code; the packed plugin-utils 3.0.1 reads keys written by hand, as an older host writes them.

#### Packages are no longer bumped or published for dependency updates

plugin-utils 2.7.2 through 2.7.10 were nine releases in a row with no code change. Each was a manual `npm publish` followed by a bump of every plugin. The cause was the dependency-update routine: `npm update -S` rewrote each package's `package.json`, and any package whose `package.json` changed was bumped. No code changed; this is a change to the routines and rules only.

- **Rule** (`docs/developer/rules/workflow.md`, "`packages/` changes"): a bump and a publish are for a change in what a package publishes — the `dist/` it builds, or the `package.json` fields a consumer acts on. A `devDependencies`, `scripts` or lockfile change is committed with no bump, no changelog entry and no publish. A dependency floor is raised only when the package's source needs the newer version, or for a new major.
- **`/npm-update-deps`** runs plain `npm update`, with no `-S`, in `packages/plugin-types` and `packages/plugin-utils`. That moves their lockfiles and leaves `package.json` alone. It never bumps them. It type-checks and builds each one after updating; only a failure that needs a source fix leads to a bump and a publish.
- `/npm-update-deps` no longer hand-bumps `packages/quilltap`; `scripts/update_version.sh` stamps it at commit, as it already did.
- **Plugins are unchanged:** the root, the CLI and the plugins still use `npm update -S`, and a plugin whose `package.json` changes still gets a patch bump and a rebuild.
- **Release checklist 10** leaves lockfiles out when it detects changed packages, does not count a dev-dependency-only `package.json` change, and no longer raises a caret range in one package because another package was published.
- The `packages/` line in `CLAUDE.md` says the rule applies to what a package publishes.

#### plugin-utils 3.0.0: the OpenAI-compatible base class has its own entry point

Plugins that never call the OpenAI SDK were bundling all of it. `OpenAICompatibleProvider` is the only code in `@quilltap/plugin-utils` that imports a third-party package (`openai`), and it was re-exported from the package root and from `/providers`. A bundler keeps an import whose package is not marked side-effect free, so any plugin importing anything from those two entries (the logger, `getQuilltapUserAgent`, a request-budget helper) carried the whole SDK: 221 modules, about 970 KB, in 14 of the 15 bundled plugins, 8 of which do not use it.

- **Breaking, plugin-utils 3.0.0:** `OpenAICompatibleProvider` and `OpenAICompatibleProviderConfig` are imported from `@quilltap/plugin-utils/openai-compatible`. They are no longer exported from the root or from `/providers`. The class itself is unchanged; its source moved from `src/providers/openai-compatible.ts` to `src/openai-compatible.ts`.
- Every other entry (root, `/tools`, `/logging`, `/providers`, `/system-prompts`, `/host-rewrite`) now imports only `@quilltap/plugin-types` and Node built-ins. The `openai` peer dependency is needed only by `/openai-compatible`; the root loads with `openai` not installed.
- Measured against the packed 3.0.0: a bundle importing `createPluginLogger` and `getQuilltapUserAgent` from the root went from 974 KB to 2.3 KB.
- The three plugins that extend the class (`qtap-plugin-deepseek`, `qtap-plugin-nanogpt`, `qtap-plugin-openai-compatible`) import it from the new entry.
- **One door.** `src/openai-compatible.ts` is the only file in the package that may import a third-party package, and no other file in the package may import it. `plugin-utils-sdk-free-entries.test.ts` enforces both, and the rule is in `docs/developer/rules/workflow.md`.
- Installed plugins are unaffected: each bundles the copy of plugin-utils it was built with.
- **Rebuilt plugins.** The host and the 14 plugins that use plugin-utils now require `^3.0.0`; each of those plugins has a patch bump (`package.json` and `manifest.json`). `plugins/dist` went from 20.29 MB to 12.51 MB. Eight bundles no longer contain the OpenAI SDK and lost about 973 KB each: anthropic, curl, default-system-prompts (979 KB to 5.6 KB), google, mcp, ollama (1.04 MB to 63 KB), openrouter and search-serper (980 KB to 7.2 KB). The six that call the SDK (deepseek, grok, nanogpt, openai, openai-compatible, z-ai) still bundle it; the three built on the base class grew by about 2 KB, because the new entry carries its own copy of the small helpers it uses. Every bundle loads and exports the same provider classes and capabilities as before.
- **Plugin type-checks now ask for Node's types.** `plugins/tsconfig.base.json` sets `"types": ["node"]`. TypeScript 6 does not load `@types` packages on its own, and the plugins had been getting Node's types by accident: the plugin-utils root declarations imported the OpenAI SDK, whose types import `undici-types`, which references `node`. With that import gone from the root, `curl`, `mcp`, `openrouter` and `default-system-prompts` failed to type-check (`Buffer`, `process`, `node:` modules). **Upgrade note for plugins developed outside this repository:** a plugin on TypeScript 6 that uses Node APIs and has no SDK of its own pulling in Node's types needs `@types/node` in its devDependencies and `"types": ["node"]` in its tsconfig when it moves to plugin-utils 3.0.0.

#### Dependencies: npm update across root, packages and plugins; `tar` 8

- Ran `npm update -S` in the root project, every package and every plugin. Notable bumps: `mermaid` 12.4.0, `openai` 7.65, `@openrouter/sdk` 1.5.147 (root and the openrouter plugin), `@anthropic-ai/sdk` 1.15 (anthropic plugin), `dompurify` 3.5.0, `@tanstack/react-query` / `react-query-devtools` / `eslint-plugin-query` 5.108.4, `@tanstack/react-virtual` 3.14.31, `@hpcc-js/wasm-graphviz` 1.32, `sharp` 0.35.6 (root and CLI), `postcss` 8.5.34, `ws` 8.23.1, `eslint` 10.16
- `tar` raised from 7 to 8.0.4 in the root project and the CLI. Version 8 needs Node.js 22 or later (both already require 24) and has no dependencies. `extract()` no longer returns a writable stream, so the plugin installer (`lib/plugins/registry-client.ts`) passes the downloaded tarball as `input` instead of piping into it. The CLI's `extractTarGz` uses `x({ file })`, which is unchanged
- `packages/quilltap/lib/theme-engine.generated.js` regenerated for the new `postcss`
- The plugins now require `@quilltap/plugin-types` ^2.13.1 and `@quilltap/plugin-utils` ^2.7.9
- plugin-utils 2.7.10 published (dependency-only); patch bumps to all 15 plugins (`package.json` and `manifest.json`), rebuilt

#### Share for documents and pictures

A document or a picture can be handed to the operating system's share menu (AirDrop, Mail, Messages and so on) instead of being downloaded first. Share appears only where it can work and is hidden everywhere else. No API route was added: Share uses the URLs Download already uses.

- **Where it works.** In the desktop shell on macOS, through a new bridge method (`window.quilltap.share`, quilltap-shell 4.2.8). In a browser, through the Web Share API: Safari, and Chrome or Edge on Windows and Android, over HTTPS or `localhost` only. Not in the shell on Windows or Linux, not in Chrome on macOS or desktop Firefox, and not over a plain `http://` LAN address.
- **Pictures.** `FullScreenImageViewer` has a Share button of its own, so the chat gallery viewer, Wardrobe / Inventory / Atlas pictures and Brahma Console attachments get it with no change. The Salon lightbox (`ImageModal`), the album viewer (`ImageDetailModal`), the My Photos detail dialog and the project file preview each gained one. The diagram lightbox has **Share PNG** beside **Copy PNG**.
- **Documents.** The store browser's **⋮** menu has **Share…** after **Download** (new `'share'` `BrowserAction`; `documentFileActions` takes a `share` flag). The read-only viewer dialog and both Document Mode headers have a Share control. The Document Mode editor shares the text on screen, saved or not, which also covers `project` and `general` documents that have no store URL.
- **One door.** `lib/share-utils.ts` is the only caller of `navigator.share`, `navigator.canShare` and the bridge's `share`; components use the `useShare` hook. `share-chokepoint.test.ts` enforces it, and the rule is in `docs/developer/rules/frontend.md`.
- **Browser details.** In the shell a same-origin URL is passed through and the shell downloads it, so a large picture does not enter page memory. In a browser the page fetches the bytes into a `File`. If the fetch outlasts the click (Safari), the file is kept for one minute and a toast asks for a second press. A text document the browser will not take as a file is shared as text. A closed share sheet is not an error.
- **Shell detection is by bridge method, not by flag.** The shell advertises `NATIVE_SHARE` in `QUILLTAP_SHELL_CAPABILITIES` on macOS, but a remote-mode server never receives it, so nothing on the server reads it.
- New icon `share` (91 icons). `lib/paths.ts` and `docs/developer/API.md` no longer give the invented `OPENS_FS_PATH,DOWNLOADS_FILE` example flags; the API doc now lists the shell fields `GET /api/v1/system/data-dir` already returned.
- Shell contract: `docs/developer/features/native-share-shell-contract.md`. User help: `help/sharing.md`, with a line on each affected page. The shell side is committed as quilltap-shell 4.2.8 (`1e3abfa`); the contract's implementation checklist is ticked, and its by-hand checks are still to do.
- Checked live on V4test with a stand-in for the bridge: the store browser's **⋮** menu, the read-only viewer dialog, the My Photos detail dialog and the Document Mode editor each show Share and send the right file, name and anchor. Not checked live: the native share menu itself (it needs the 4.2.8 shell), the browser route in Safari, and the picture lightboxes, of which `FullScreenImageViewer`, the album viewer and the diagram lightbox are unit-tested and the Salon lightbox, the project file preview and the Document Mode view pane are type-checked only.
- New: `lib/share-utils.ts`, `hooks/useShare.ts`, `public/images/icons/share.svg`, `help/sharing.md`, `docs/developer/features/native-share-shell-contract.md`.
- Changed: `types/quilltap-bridge.d.ts`, `lib/folder-browser/document-actions.ts`, `components/images/FullScreenImageViewer.tsx`, `components/chat/ImageModal.tsx`, `components/images/image-detail/{ImageActions,ImageDetailModal}.tsx`, `components/images/image-detail/hooks/useImageActions.ts`, `app/photos/PhotosView.tsx`, `components/chat/diagrams/DiagramLightbox.tsx`, `components/files/FilePreview/{FilePreviewActions,FilePreviewModal,types}.ts(x)`, `components/files/FilePreview/hooks/useFileActions.ts`, `components/document-browser/{DocumentStoreBrowser,DocumentViewer,document-item}.tsx`, `app/salon/[id]/components/{DocumentPane,DocumentViewerPane}.tsx`, `components/ui/icons/icon-registry.ts`, `lib/help-guide/categories.ts`.
- Tests: `share-utils.test.ts`, `share-chokepoint.test.ts`, `full-screen-image-viewer-share.test.tsx`, and additions to `document-actions.test.ts`, `document-store-browser.test.tsx`, `use-image-actions.test.ts`, `DiagramLightbox.test.tsx`.

#### Custom tools: researched consults and the `file` effect

A custom tool's oracle can now look things up before it answers, and a tool can file what it produced as a document. Spec: `docs/developer/features/complete/pascal-researched-consult.md`, moved to `complete/` with its open questions settled and an as-built section.

- **Researched consult.** An `llm` block may declare `research: "chat"` or `"instance"`. The consult is then answered by a read-only research loop (`lib/pascal/llm-research.ts`) on Brahma's inline model instead of the cheap utility model. `chat` reads the document stores the seat that ran the tool can read; `instance` reads everything the operator can, with the full research kit and read-only SQL. The researcher is shown the recent conversation as that seat saw it (`research-transcript.ts`: the newest 30 messages within 12,000 characters, whispers filtered by seat, Staff text as a model in that chat reads it) and is told to treat what the stores say as binding and to invent what they leave open. It cannot write. Limits: 12 turns or the instance's agent-turn setting, whichever is lower, and five minutes. A failure posts the tool's `errorMessage`, as a plain consult's does. An Unmoderated chat reroutes it through the Concierge's uncensored provider.
- **`file` effect.** A fifth effect kind files one Markdown document into a store: `{ "file": { "store": "project" | "character" | "general", "folder", "title", "content" } }`. `title` and `content` are templates; `folder` is literal. The engine names the file (`<folder>/<date> <cleaned title> <4 hex>.md`), so no path is built from text a character or a model supplied, and a filing never overwrites. The document carries frontmatter naming the tool, the chat and the character, and no policy keys. A filing with empty content, no destination, or an archived owner is skipped. Applied last, after log lines (`lib/pascal/file-effects.ts`).
- **A consult nothing reads is not run.** In table-first order the consult is posed only when the winning row's message or the chip label quotes `{{llm}}`, or an effect that could still fire tests or quotes the answer (`consultIsRead`). **Behavior change:** such a run records no `pascalMeta.llm`; before, every run of a tool with an `llm` block consulted. A held run that already has an answer keeps it.
- **Record.** `pascalMeta.llm.research = { reach, toolsExecuted }` on a researched answer. A filing records one `pascalMeta.effects` entry, target `file.project` / `file.character` / `file.general`, `next` the document's `qtap://` address. New LLM log type `CUSTOM_TOOL_RESEARCH` (no migration; the column is plain text), shown as "Custom Tool Research" in the log card and "Research" in the inspector.
- **Workbench.** The LLM consult card has a Research choice (none / this chat's stores / the whole instance) with a warning on the instance reach. The Side effects card has a **File a document** kind. The proving bench shows what a filing would write, says when a consult was not posed, and shows a researched answer's reach and tool-call count. A live bench consult on `chat` reach uses the character in the chair and fails with a reason when there is none.
- **Hold dialog.** A held run lists its filings with editable title and content (effect pins gain `title` and `content`), and says when no question was put to the oracle. Re-ask poses a researched consult with the seat and character of the original run; the hold registry now carries the caller seat.
- **Opacity.** On `chat` reach, a character with System Transparency off gets neither the other characters' vaults nor their own vault in the research pool, because a pool cannot apply the own-vault content guard. Peer vaults are included only when the chat has Shared Vaults on.
- The roster entry for a tool whose only effects are filings prints no "Side effects:" line.
- `runOneShotToolLoop` results now carry `turns`, and `salvaged: true` when the answer is the loop's budget-exhaustion salvage. The researched consult treats a salvaged answer as a failure.
- `chatIsOpaqueAnywhere` and `modelFacingBody` moved to `lib/chat/context/opaque-anywhere.ts`; the context builder uses them. `filterWhisperMessages` is generic over the message shape.
- **Whose view.** The researcher reads the conversation as the seat that ran the tool sees it. An operator's Run Tool made as a character uses that character's seat (`consultViewSeat`); a run nobody in particular made reads public messages only.
- A bench run has no chat, so its research loop gets a synthetic chat id for tool scope and the LLM log.
- `lib/pascal/llm-consult.ts` loads the research module with a dynamic `import()`, because the research loop imports the tool index and the tool index imports the consult.
- `packages/quilltap/lib/theme-engine.generated.js` regenerated: the CLI bundle includes the `pascalMeta` schema.
- Checked live on V4test: both reaches, a filed answer found by a later run, whisper views by seat, filings in all three stores, the Unmoderated reroute, a held run with Re-ask and the filing switched off, and an autonomous room (the job child). Not checked live: a provider that takes tools only as text blocks.
- **Staff context is left out of the researcher's conversation.** Of the Staff's posts the researcher is shown only the scene: established facts, the Host's scenario and its revisions, Pascal's posts, Carina's answers, and announcements the operator wrote (`staffPostIsScene` in `research-transcript.ts`, an allow-list). Project and store overviews, recalled memories, advisories, identity and attire posts, document notices and turn mechanics are dropped. On a live chat they had taken 91% of the 12,000-character window and pushed the opening dialogue out.
- The Host's scenario kinds (`scenario`, `scenario-change`) have one definition, `lib/services/host-notifications/scenario-kinds.ts`, used by the Host's writer, the Atlas's mention scan and prompt section, and the researcher's transcript. No behavior change for the Atlas.
- New: `lib/pascal/llm-research.ts`, `lib/pascal/research-prompt.ts`, `lib/pascal/research-transcript.ts`, `lib/pascal/file-effects.ts`, `lib/chat/context/opaque-anywhere.ts`, `lib/services/host-notifications/scenario-kinds.ts`, `components/custom-tools/FileEffectFields.tsx`.
- Changed: `lib/pascal/custom-tool.types.ts`, `lib/pascal/custom-tools.ts`, `lib/pascal/llm-consult.ts`, `lib/pascal/run-service.ts`, `lib/pascal/side-effects.ts`, `lib/pascal/tool-draft.ts`, `lib/pascal/tool-effect.ts`, `lib/pascal/tool-vocabulary.ts`, `lib/pascal/intervention/{overrides,recompute,registry,view}.ts`, `lib/tools/run-custom-tool.ts`, `lib/services/agent-loop/one-shot-loop.ts`, `lib/chat/context/message-attribution.ts`, `lib/services/announcer/in-scene-voiced.ts`, `lib/services/host-notifications/writer.ts`, `lib/atlas/mentions.ts`, `lib/atlas/prompt-section.ts`, `lib/services/chat-message/context-builder.service.ts`, `lib/schemas/chat.types.ts`, `lib/schemas/llm-log.types.ts`, `lib/database/repositories/chats-messages.ops.ts`, `app/api/v1/custom-tools/route.ts`, `app/api/v1/chats/[id]/custom-tools/interventions.ts`, `components/custom-tools/{BuilderForm,ProvingBench,SideEffectsSection}.tsx`, `components/chat/CustomToolInterventionDialog.tsx`, `components/chat/LLMInspectorEntry.tsx`, `components/tools/llm-logs-card.tsx`, `public/schemas/qtap-custom-tool.schema.json`, `public/schemas/qtap-export.schema.json`, `docs/developer/CUSTOM_TOOL_SPEC.json`, `help/custom-tools.md`, `help/pascals-workbench.md`, `docs/developer/API.md`, `docs/developer/DDL.md`, `docs/developer/rules/tools-and-consoles.md`, `docs/developer/features/complete/pascal-custom-tools.md`, `docs/developer/features/ROADMAP.md`, `docs/FEATURES.md`, `.claude/commands/update-documentation.md`, `packages/quilltap/lib/theme-engine.generated.js`.
- Tests: `custom-tools-consult-skip.test.ts`, `file-effects.test.ts`, `llm-research.test.ts`, `research-prompt.test.ts`, `research-transcript.test.ts`, `run-service-research.test.ts`, `tool-draft-research-file.test.ts`, `opaque-anywhere.test.ts`, `workbench-research-file.test.tsx`, and additions to `custom-tool-definition.test.ts`, `custom-tools-execution.test.ts`, `custom-tools-effects.test.ts`, `llm-consult.test.ts`, `intervention-hold.test.ts`, `custom-tools-interventions.test.ts`, `CustomToolInterventionDialog.test.tsx`, `one-shot-loop.test.ts`, `lib/tools/__tests__/effects.test.ts` and `lib/research/__tests__/surfaces.test.ts`.

#### Document stores can be renamed safely

Renaming a store used to orphan whatever named it: open documents, recent-document rows, workspace tabs, `#` document references and every `qtap://` address written under the old name. A store is now identified by its id everywhere it is persisted, and an address written under an old name keeps resolving.

- **Former names.** `doc_mount_points.formerNames` (JSON `string[]`, added by in-repo `ALTER TABLE`) holds the names a store used to carry. `matchStoreRef` (`lib/mount-index/store-ref.ts`) is the one function that decides which store a reference means: current name, then id, then a former name. Three rules (`planFormerNames`, `lib/mount-index/store-names.ts`) keep the fallback from guessing: a name some store holds now is nobody's former name, a former name belongs to the last store to give it up, and two stores claiming one former name match neither
- **One rename door.** `DocMountPointsRepository.renameStores` is the only writer of a store's name after creation (`update` routes a rename to it; `reconcileStoreNames` passes its whole plan). One transaction, two-phase so names can swap, former names re-planned for every store. `create` strips the new name from other stores' former names and keeps only incoming ones no store holds or held. `name` and `formerNames` are patch-only fields, so a scan-status or stats write can no longer rewind a rename
- **One matcher.** The hand-rolled `name === needle || id === ref` matchers now go through `matchStoreRef`: the path resolver (and its "exists but out of scope" refusal), the peer-vault write guard, the blob handlers, `doc_grep` / `doc_list_files` store filters, `doc_focus` / `doc_close_document`, the operator form, research `resolveStoreArg`, the `chat_documents` move sweep, and Librarian announcements. `store-ref-chokepoint.test.ts` fails on a new copy or a raw rename
- **`chat_documents.mountPoint` holds the store id**, not its name (`recordedMountPoint`, `lib/chat-documents/store-ref.ts`). Document responses carry `mountPointName` beside it for display; the Document Mode pane, the picker's Recent list and the operator form use it. `reconcileChatDocumentStores` rewrites rows that still hold a name at boot and after restore and import, merging a chat's duplicate rows for one document
- **Clients keep ids.** The document picker, search results (`mountPointRef` is gone; the deep link carries `mountPointId`), `qtap://` links (`resolve-document` now returns `mountPointId`) and standalone workspace tabs open and persist by store id. A persisted tab adopts the id the next time it opens
- **A project's own store is the one it names.** `pickPrimaryProjectStore` takes `officialMountPointId` first; the project-files bridge and `project_info` picked by the "Project Files: " name prefix and would have switched stores after a rename. Console attachments, theme drafts and the Console's save-output resolve by store id instead of passing the store's name back to the resolver
- **Import, restore, export.** Chat documents are imported after the document stores, with `mountPoint` remapped through `idMaps.mountPoints`; restore remaps it through `ID_FIELDS`. Backups carry `formerNames` (`coerceDocMountPointRow`); `.qtap` exports carry it as an optional field on `doc_mount_point`
- **CLI.** `quilltap docs` and `quilltap sync` fall back to a former name when no store holds the name given, with a note on stderr
- **Route.** `PATCH /api/v1/mount-points/[id]` publishes a `mountPoints` realtime hint on a rename and answers a late name clash with 409. The **Edit Document Store** dialog lists a store's former names
- A live character vault is still named for its character and cannot be renamed directly; it keeps its old name as a former name when the character is renamed
- Help: `mount-points.md` ("Renaming a store"), `chat-settings-composer.md`, `document-editing-tools.md`, `cli-docs.md`, `cli-sync.md`. Docs: `DDL.md`, `API.md`, `rules/document-stores.md`, `qtap-export.schema.json`

#### Lint: document-reference menu ID registered as a marker

- `qt-doc-reference-typeahead-listbox` (the document-reference menu's listbox `id`) added to `MARKERS` in `scripts/check-qt-classes.mjs`, matching the mention menu's entry, so `npm run lint` passes again
- Moved the 4.14.1 and 4.14.0 sections from `docs/CHANGELOG.md` into `docs/CHANGELOG_V4.md`

#### Document references in the composer (`#`)

Type `#` and part of a file name in the Salon composer or the Document Mode rich editor, and a menu lists the matching Scriptorium documents. A pick inserts a chip and a space. Sent in a chat message, the chip tells the answering character which document was meant.

- **The chip.** `DocumentReferenceNode` is the editors' first decorator node: inline, removed whole by Backspace, selected by the arrow keys. It serializes to Markdown as `#[path](qtap://Store/path)` and reads back from it (`doc-reference-transformer.ts`, listed before `LINK`), so it survives the rich/source toggle and a saved draft. The form is written down once, in `lib/chat/parse-doc-references.ts`. A chip asks the existing `qtap://` link service whether its document resolves: one that does opens on a click, one that does not is marked "Missing document".
- **The trigger.** `#` must start a word and be followed directly by a file-name character (`lib/doc-references/trigger.ts`), so `# Heading`, a bare `#`, `##` and `C#` type as before. A space ends the query.
- **The search.** New `GET /api/v1/mount-points?action=search-files&q=&limit=&mountPointIds=`: a case-insensitive substring match on file name and relative path, ordered exact file name, file-name prefix, file-name substring, path substring, with the limit (default 20, maximum 50) applied after the ordering. Enabled stores only; archived characters' vaults are left out. Each result carries its published `qtap://` address.
- **On send.** For each character answering the message, once (the lines since that character last spoke): a character holding `doc_read_file` gets a trailing context section naming each address, and nothing is inlined; a character without the tool gets the document through the file-attachment path, its text placed ahead of the message that pointed at it. A document marked `character_read: false` is not attached. A reference that no longer resolves is logged at `warn` and skipped; the path stays in the message text.
- **The setting.** `composerDocReferences` (default on), on a new **Document References** card in Composer & Display. It gates only the typed trigger. Migration `add-composer-doc-references-field-v1` adds the `chat_settings` column.
- **The menu.** One more consumer of the shared typeahead shell, which gains an optional `menuClassName`. `qt-typeahead-menu-documents` makes this menu wider and truncates the store name before the path. Doc tools are offered only where the chat's project has linked stores, so in a chat with no project a reference is always attached.
- **Open questions settled.** A character is told on its first turn after the referencing message, and every character in the cycle is told. The menu lists every store the operator can see; reach is enforced by `doc_read_file`, not by the menu. A reference resolves by its address, so renaming the store breaks it.
- Document Mode's editor now registers the shared `COMPOSER_NODES` list instead of its own copy.
- New: `components/chat/lexical/nodes/DocumentReferenceNode.tsx`, `components/chat/lexical/plugins/DocReferenceTypeaheadPlugin.tsx`, `components/chat/lexical/transformers/doc-reference-transformer.ts`, `lib/chat/parse-doc-references.ts`, `lib/chat/context/doc-references-section.ts`, `lib/doc-references/trigger.ts`, `lib/mount-index/document-file-search.ts`, `components/settings/chat-settings/ComposerDocReferencesSettings.tsx`, `migrations/scripts/add-composer-doc-references-field.ts`.
- Changed: `components/chat/lexical/nodes.ts`, `components/chat/lexical/plugins/MarkdownBridgePlugin.tsx`, `components/chat/lexical/LexicalComposerWrapper.tsx`, `app/salon/[id]/components/DocumentPane.tsx`, `app/salon/[id]/components/markdown-source-lines.ts`, `app/api/v1/mount-points/route.ts`, `lib/database/repositories/doc-mount-file-links.repository.ts`, `lib/chat/context/turn-trailing.ts`, `lib/chat/context-manager.ts`, `lib/services/chat-message/context-builder.service.ts`, `lib/services/chat-message/orchestrator.service.ts`, `lib/schemas/settings.types.ts`, `lib/settings/registry.ts`, `lib/query/keys.ts`, `components/chat/lexical/typeahead/MenuPortal.tsx`, `components/chat/lexical/typeahead/useTypeaheadShell.tsx`, `app/styles/qt-components/_chat.css`, `app/styles/qt-components/_surfaces.css`, `help/chat-settings-composer.md`, `docs/developer/API.md`, `docs/developer/DDL.md`, `docs/developer/rules/salon-turn.md`.
- Tests: `parse-doc-references.test.ts`, `lib/doc-references/__tests__/trigger.test.ts`, `doc-references-section.test.ts`, `document-file-search.test.ts`, `doc-mount-search-files-ranked.integration.test.ts`, `doc-reference-transformer.test.ts`, `DocReferenceTypeaheadPlugin.test.tsx`, and additions to `markdown-roundtrip-idempotency.test.ts`, `turn-trailing.test.ts` and `context-builder.service.test.ts`.

#### Chat image uploads respect the chat's Concierge state

When an image was uploaded to a chat, the automatic description ran without the chat id, so the Concierge policy was resolved as if the chat were Moderated. With an uncensored vision profile set on the desk, a refused description could be retried on that profile even in a Locked chat, or a help or Console chat the Concierge does not cover, sending the image to a provider the user had excluded for that chat.

`uploadChatFile` now passes the chat id down to `autoDescribeChatImageAttachment`, so a Locked or exempt chat has an empty desk and no uncensored fallback is tried. Moderated and Unmoderated chats behave as before. Fixes #381. Changed: `lib/chat-files-v2.ts`. Test: `chat-files-v2-stored-sha256.test.ts`.

#### Uncensored Desk vision picker says "None", not "Auto-detect"

The Vision profile picker's empty choice was labeled "Auto-detect (first uncensored-compatible vision profile)", but the vision fallback never picks a profile by itself: it runs only when one is named, by design, since it sends the image to another provider. The empty choice now reads "None (a refused description stays refused)" and the help line says a profile must be named. The text and image pickers do auto-detect and are unchanged. No behavior change. Fixes #380. Changed: `components/settings/concierge-settings/UncensoredDeskCard.tsx`, `help/the-concierge.md`, `help/chat-settings-ai-services.md`.

#### Removed the LLM Logging "Verbose Mode" checkbox

The checkbox said that full message content is stored only when it is on. It was never read: logs always hold the full request and response text, which the log viewer and the debugging tools need. The checkbox, `llmLoggingSettings.verboseMode` and the Almanack's "Verbose mode" line are removed. Logging behavior is unchanged. The value is one key in a JSON column, so there is no migration; a stored or backed-up key is ignored. Fixes #379. Changed: `components/settings/chat-settings/LLMLoggingSettings.tsx`, `lib/schemas/settings.types.ts`, `lib/services/llm-logging.service.ts`, `lib/tools/almanack/`, `help/chat-settings-ai-services.md`, `help/system-llm-logs.md`.

#### The instance default time zone can be set

`ChatSettings.timezone` is read for chat timestamps, the memory calendar, the context builder and Markdown transcript exports, but nothing could set it: the settings route refused the key and no screen offered it.

- `PUT /api/v1/settings/chat` now accepts `timezone`: an IANA name the runtime accepts, or `null` to clear. An unknown zone is a 400.
- New migration `add-chat-settings-timezone-v1` adds `chat_settings.timezone`. The field was in the settings schema but the table never had the column, so the first save failed with "no such column: timezone" (found by running the card in a live instance).
- New settings card "Time Zone" (`time-zone`, Composer & Display group): a field with the zone list, Detect (the browser's zone) and Clear. It uses the `handleTimezoneChange` handler that already existed unused.
- Empty stays the default and keeps the old fallback: `QUILLTAP_TIMEZONE`, then the server's zone. The memory calendar caches the zone, so a change reaches it when that cache next refreshes.
- Not changed: autonomous room schedules and the daily budget rollover still follow the server process's zone.
- Fixes #378. Changed: `app/api/v1/settings/chat/route.ts`, `components/settings/chat-settings/TimeZoneSettings.tsx`, `components/settings/cards/composer-display-cards.tsx`, `components/settings/cards.tsx`, `lib/settings/registry.ts`, `help/chat-settings.md`, `docs/developer/API.md`.

#### Theme preview hides Export for the built-in Default theme

The preview window showed an Export button for the Default theme, which has no bundle, so pressing it always returned an error. The button is now passed only for bundle themes, as Uninstall already was. Fixes #377. Changed: `components/settings/appearance/ThemeSelector.tsx`, `help/themes.md`.

#### Global search tag results open a real page and show a real count

A tag result linked to `/gallery?tag=<name>`, a page that does not exist, and always read "Used 0 times". It now links to the Tags card (`/settings?section=tags`), and the count is the number of characters and listed chats that carry the tag. Fixes #376. Changed: `app/api/v1/ui/search/route.ts`, `help/search.md`. Test: `__tests__/unit/app/api/v1/ui/search/route.test.ts`.

#### On-screen text corrected in ten places

Text that described behavior Quilltap no longer has. Only the Delete Document Store dialog changes behavior (it now knows the store type); the rest is wording.

- Aurora Abilities, System Transparency off: the character keeps the non-core part of their own vault (Scenarios, Knowledge, Tools, their own folders). Only other characters' vaults and their own root files and managed folders are closed. The text said no vault could be reached.
- Add Character dialog, "How did they join?": the note is posted only for a character added without history access.
- Connection Profiles empty state and the embedding profile form: keys are added on the Providers card in the Connections group, not an "API Keys" tab.
- Project Model Behavior card: the Brahma Console card is under Settings, Games & Tools, not "Chat".
- Image Description settings: the profile describes every image attached to a chat, whatever the chat's model supports, and the description is kept with the file.
- Project Characters card, Allow Any Character: the roster also gates the project's Inventory shelf.
- Story Backgrounds settings: the order is the chat's image profile, this setting, the project default, then the user default. A character's image profile is never consulted.
- Delete Document Store dialog: for a database-backed store it now says the deletion destroys the only copy. Filesystem and Obsidian stores keep the old line about files on disk.
- Delete All Data card: it deletes saved backup files. The physical database backups in `data/backups/` are kept, and the card says so. The summary row is labeled "Backup Files".
- Help welcome card: "Getting Started with Quilltap" opens the `startup-wizard` page, which has that title, not `homepage`.
- Fixes #375.

#### Autonomous room spend cap is enforced

A room's "Spend cap (USD)" was saved and shown but the run loop never checked it, so a room with only a spend cap ran without limit.

- After each turn, a room that has a spend cap prices its run: the run's logged model calls (`llm_logs` rows tagged with the run id, the same calls the token budget counts), grouped by model, with cache reads and writes at their own rates (`getUsageByModelForRun`, `estimateRunSpendUSD`). The total is stored in the new `chats.runSpendUSD`.
- `checkBudget` ends the run as `budgetExhausted` with reason `spend` once `runSpendUSD` reaches the cap. `computeBudgetProgress` counts the cap as a binding limit, so the Host's halfway and near-end nudges and the grace turn apply to it. Its new sixth argument is optional, so existing five-argument callers are unchanged.
- `runSpendUSD` is reset to 0 at each run start with the turn and token counters, and survives pause and resume.
- Limits: the figure is an estimate from price data and trails by about a turn. A model with no price data (a local model) counts as $0, so the cap cannot bind on it; a warning is logged. Background helpers outside the run scope are not counted.
- The management list shows estimated spend against the cap. The toolbar badge readout is unchanged and shows nothing for a room whose only limit is a spend cap.
- New migration `add-autonomous-run-spend-v1` (`chats.runSpendUSD REAL`). The field is in `DDL.md` and `qtap-export.schema.json`, and both autonomous-room API responses return it.
- Fixes #374. Changed: `lib/background-jobs/handlers/autonomous-room-turn.ts`, `lib/database/repositories/llm-logs.repository.ts`, `lib/services/cost-estimation.service.ts`, `lib/schemas/chat.types.ts`, `components/tools/autonomous-rooms-card.tsx`, `help/autonomous-rooms.md`.

#### Backup restore summary says "Connection Profiles"

The restore summary had a card labeled "API Keys" that showed the number of connection profiles restored. API keys are not in backups. The card is now labeled "Connection Profiles". Fixes #373. Changed: `components/tools/restore/RestoreProgress.tsx`, `help/system-backup-restore.md`.

#### `start-quilltap.ps1` no longer passes `HOST_REDIRECT_PORTS`

Nothing in the container reads `HOST_REDIRECT_PORTS`; host services are reached by the app's automatic localhost rewriting. The PowerShell start script still had the `-RedirectPorts` parameter, the `HOST_REDIRECT_PORTS` environment override, an Ollama port probe (and `-NoAutoDetect` to skip it), the `-e HOST_REDIRECT_PORTS=...` argument and a "Forwarding:" line. All are removed. On Linux the script now always adds `--add-host=host.docker.internal:host-gateway`, as `start-quilltap.sh` does; before, it was added only when a port was listed or detected. The README no longer says the scripts find Ollama and forward its port. Fixes #372. Changed: `scripts/start-quilltap.ps1`, `README.md`, `docs/developer/docker-test-plan.md`.

#### The Profile page can clear the name and email

Emptying the Display Name or Email Address field and saving failed with a validation error, because the page sent `null` and `PUT /api/v1/user/profile` accepted neither `null` nor an empty string. The route now accepts `null` for `name` and `email` and stores it (the user schema already allowed both to be null). The "email already in use" check is skipped for `null`. The email hint no longer says the address may be used for account recovery; Quilltap has no login and sends no mail. Fixes #371. Changed: `app/api/v1/user/profile/route.ts`, `components/profile/ProfileEditSection.tsx`, `help/profile-settings.md`.

#### Default System Prompts plugin reports its real version

The plugin's runtime metadata hardcoded version 1.1.25 while `package.json` and `manifest.json` said 1.1.39. The metadata version is now read from the plugin's `package.json` at load, so it cannot drift. Plugin version 1.1.40. Fixes #370. Changed: `plugins/dist/qtap-plugin-default-system-prompts/`.

#### The plugin on/off switch is saved

The switch in Settings > Plugins only changed the in-memory plugin registry. After a restart every plugin went back to its manifest default.

- The toggle route now saves the choice in `plugin_configs.enabled`, and plugin load overlays saved choices onto the manifest defaults. Both go through `lib/plugins/enablement.ts` (`persistPluginEnablement`, `applyStoredPluginEnablement`).
- No schema change: the column already existed and was already carried by backup, restore and `.qtap` export and import, but nothing wrote or read it.
- If the saved choices cannot be read at load, plugins use their manifest defaults and a warning is logged.
- Not changed: the background-job child keeps the state it loaded at its own start, so a toggle reaches it when the child next starts.
- Fixes #369. Changed: `app/api/v1/plugins/[name]/route.ts`, `lib/startup/plugin-initialization.ts`, `help/plugins.md`, `docs/developer/DDL.md`. Test: `__tests__/unit/lib/plugins/enablement.test.ts`.

#### A chat set to "No Template" keeps no template

Every reply path treated a chat with no roleplay template as "not set yet", applied the project default or the global default, and saved it onto the chat. Choosing "No Template" in the sidebar or on the New Chat form was undone by the next reply.

- `getRoleplayTemplate` now reads only the chat's own `roleplayTemplateId`. Null means no template. It no longer writes to the chat.
- Defaults are applied once, at creation (`lib/chat/opening/defaults.ts`, unchanged). SillyTavern chat import now stamps the global default at import, since the reply path no longer does it.
- Existing chats whose template is null stay without one until a template is picked in the sidebar. There is no migration.
- Fixes #368. Changed: `lib/services/chat-message/participant-resolver.service.ts`, its three callers, `lib/import/sillytavern-import-service.ts`, `help/roleplay-templates.md`.

#### Help chats no longer accept an unused `fileIds`

`POST /api/v1/help-chats/[id]/messages` accepted `fileIds`, and the Help streaming hook could send them, but the help-chat service never read them and the Help dialog has no way to attach a file. The field is removed from the route schema, `HelpChatSendOptions` and `useHelpChatStreaming`. The Help dialog stays text-only, as `help/help-chat.md` says. The Brahma Console and Calliope composers keep their attachments. Fixes #367. Changed: `app/api/v1/help-chats/[id]/messages/route.ts`, `lib/services/help-chat/types.ts`, `components/help-chat/hooks/useHelpChatStreaming.ts`, `components/help-chat/HelpChatDialog.tsx`, `docs/developer/API.md`.

#### Chat Export fallback file name is `chat_export.jsonl`

The chat Export action passed `chat_export.qtap` as the fallback download name, used when the server's `Content-Disposition` name is not (the Electron shell, the anchor fallback). The file is a SillyTavern JSONL transcript, so the fallback is now `chat_export.jsonl`. The server-supplied name is unchanged. Fixes #366. Changed: `components/chat/ChatSidebar.tsx`.

#### Removed the Cheap LLM "Embedding Provider" radio

The Cheap LLM settings card had an "Embedding Provider" choice (Same Provider, OpenAI, Local) that saved but was never read. Embeddings always come from the default embedding profile. The radio is removed, along with `cheapLLMSettings.embeddingProvider` and `EmbeddingProviderEnum` in the settings schema. The value is one key in a JSON column, so there is no migration; a stored or backed-up key is ignored. Fixes #365. Changed: `components/settings/chat-settings/CheapLLMSettings.tsx`, `lib/schemas/settings.types.ts`, `help/chat-settings-ai-services.md`, `docs/developer/API.md`, `docs/developer/DDL.md`.

#### Removed two settings nothing used

- `sidebarWidth` (chat settings): no screen set it and nothing read it to size a sidebar. Removed from the settings schema, the Help assistant's appearance report and the API docs. New migration `drop-chat-settings-sidebar-width-v1` drops the `chat_settings.sidebarWidth` column. An older backup that still carries the key restores normally; the key is ignored.
- `sortByCharacter` on `GET /api/v1/connection-profiles`: no screen sent it. Removed from the route and the API docs. The same parameter on `GET /api/v1/image-profiles` is used by the image profile picker and stays.
- Fixes #364. Changed: `lib/schemas/settings.types.ts`, `lib/tools/handlers/help-settings-handler.ts`, `app/api/v1/connection-profiles/route.ts`, `migrations/scripts/`, `lib/startup/prettify.ts`, `docs/developer/API.md`, `docs/developer/DDL.md`.

#### Autonomous room daily token budget counts autonomous rooms only

The daily budget summed every logged model call since local midnight, so ordinary chats, the Console and memory extraction could use it up and pause the rooms. The sum now covers only `llm_logs` rows tagged with an `autonomousRunId`. Calls a room causes outside its turn scope (queued background jobs) are not tagged and do not count. The repository method is renamed `getAutonomousTokenUsageSince`. Fixes #363. Changed: `lib/database/repositories/llm-logs.repository.ts`, `lib/background-jobs/handlers/autonomous-room-turn.ts`, `help/autonomous-rooms.md`.

#### `quilltap migrations` works in an npm-installed CLI

The command read the migration list from the repository's `migrations/scripts/` folder, which the npm package does not ship. An installed CLI reported 0 migrations in source, listed every applied migration as retired, and said nothing was pending.

- The CLI now ships a generated list, `packages/quilltap/lib/migrations.generated.js`, and reads it when there is no source folder. A source checkout still reads the scripts live.
- `npm run build:cli-migrations` (`scripts/build-cli-migrations.mjs`) writes the file. `npm run lint` runs it with `--check` and fails while the file is stale, so adding a migration means re-running it.
- The parser moved from `migrations-commands.js` to `packages/quilltap/lib/migrations-source.js`.
- Fixes #362. Docs: `docs/developer/CLI.md`, `rules/data-and-jobs.md`, the `commit` command, `help/cli-migrations.md`. Test: `migrations-source-ids.test.js`.

#### `quilltap logs --tail 0` prints the whole file

The flag was parsed with `|| 100`, so the documented `0` (whole file) became 100 lines. `0` is now kept. A value that is not a non-negative integer still falls back to 100. Fixes #361. Changed: `packages/quilltap/lib/logs-commands.js`, `help/cli-logs.md`. Test: `logs-tail-flag.test.js`.

#### `quilltap instances remove` clears the default when it removes the default instance

Removing the default instance left `defaultInstance` pointing at the removed name. `instances default` kept printing it, and flagless commands fell through to the platform default without a warning. `removeInstance` now clears the default, and the command prints a line saying so. Fixes #360. Changed: `packages/quilltap/lib/instances.js`, `packages/quilltap/lib/instances-commands.js`, `help/cli-instances.md`. Test: `instances-default-json.test.js`.

#### `quilltap file-verify` detects evicted files on macOS only

The command applied the macOS allocated-blocks test on every platform. On Linux a sparse or compressed file could be reported as evicted and read to "download" it. Detection now returns false off macOS, as the server's startup check does, and the command prints a note saying so. `--all` still reads every top-level file. The JSON summary gains `detectionSupported`. Fixes #359. Changed: `packages/quilltap/lib/file-verify-commands.js`, `help/cli-file-verify.md`. Test: `file-verify-platform.test.js`.

#### CLI docs state the real data-dir precedence

With no `--instance` or `--data-dir`, the CLI uses `QUILLTAP_DATA_DIR` before the registered default instance. That order is intended (an Ariel terminal sets the variable). The code comment in `db-helpers.js`, the `quilltap instances` help text and the CLI README said the default came first; they now give the real order: `--data-dir` > `--instance` > `QUILLTAP_DATA_DIR` > registered default > platform default. No behavior change. Fixes #358. Changed: `packages/quilltap/lib/db-helpers.js`, `packages/quilltap/lib/instances-commands.js`, `packages/quilltap/README.md`, `help/cli-instances.md`.

#### Avatar mode "Group Chats Only" works

"Group Chats Only" hid avatars in every chat, the same as "Never Show Avatars". The Salon now shows avatars under that mode when the chat has two or more AI-controlled characters present, and hides them otherwise. New helper `isGroupChat` in `lib/chat/turn-manager/utils.ts`. Fixes #357. Changed: `app/salon/[id]/SalonView.tsx`, `app/salon/[id]/hooks/useParticipants.ts`, `components/settings/chat-settings/types.ts`, `help/chat-settings.md`, `help/appearance-settings.md`.

#### Autonomous room list: a room that is out of budget shows "Start", not "Resume"

In the Scheduled Autonomous Rooms card, a `budgetExhausted` room's first button was labeled "Resume" but sent `start`, which begins a new run with counters reset. The label now reads "Start". "Resume" is shown only for a paused room. The list filter is unchanged: rooms with no schedule still drop off the list once stopped, errored or out of budget. Fixes #356. Changed: `components/tools/autonomous-rooms-card.tsx`, `help/autonomous-rooms.md`.

#### Image prompts are written most-important-first, in positive and concrete terms

The two models that write image prompts (for `generate_image` pictures and for story backgrounds) follow a new shared set of rules.

- Order: a `generate_image` prompt leads with the people and what they are doing, then the medium, then light and setting, then secondary details. Before, the setting was written as a frame around the people and usually came first. A story background still leads with the place. A style trigger phrase still comes first.
- No negatives in the prompt text ("no blur", "no clutter"). The prompt states what is there instead. The separate `negativePrompt` parameter is unchanged.
- Each figure or important object gets its own sentence, frame position and colors.
- Empty quality words ("photorealistic", "hyperdetailed", "masterpiece", "8k") are banned. Light is given a source, direction and hardness, and important surfaces a finish.
- Rendering language follows the medium in the aesthetic or the original prompt: brushwork, line and palette for painted or drawn media; lens, depth of field and grain for photographic ones. With no medium given, none is added.
- The rules are one constant, `IMAGE_PROMPT_CRAFT_RULES`, used by both `craftImagePrompt` and `craftStoryBackgroundPrompt`. The worked examples in both system prompts were rewritten to follow them.
- Not changed: the template-built prompts for avatars and for wardrobe, Inventory and Atlas pictures. The avatar prompt is also the avatar cache key, so rewording it would discard every cached avatar.
- Not adopted: JSON-structured prompts. They help only on specific models and are not sent by default.
- Changed: `lib/memory/cheap-llm-tasks/image-scene-tasks.ts`. Tests: `image-scene-aesthetics.test.ts`. Docs: `IMAGE_GENERATION.md`, `help/image-aesthetics.md`.

#### The built-in help is rewritten in plain English

Every page in `help/` (144 pages: the Help dialog's Guide, and what the help characters search) was rewritten. The pages no longer use the house voice.

- Plain modern American English. Feature names are kept as the screen shows them and explained in plain words on first use.
- Written for someone new to AI chat: technical terms are explained where they first appear, steps are numbered, settings give their default and when to change them, and pages have a troubleshooting or common-questions section where problems can be anticipated.
- Each page was checked against the code. Statements that were no longer true were removed or corrected.
- Links between help pages no longer carry `#section` anchors, and pages no longer link to their own headings. The Guide reader could not follow either and opened them as external links.
- File names are unchanged. Ten pages whose `url` frontmatter pointed at the wrong screen now point at the right one, with their "Open this page" link and `help_navigate` call to match: `scriptorium` (`/scriptorium`), `document-editing-tools`, `tools`, `tools-settings`, `lantern`, `scene-state-tracker` and `keep-image-tools` (`/salon/:id`), `data-directory` (`/profile`), `quick-hide` (`*`), `tags-customization` (`/settings?section=tags`). `character-creation`'s "Open this page" link now goes to `/aurora/new`.
- Defects found while checking the pages against the code are filed as issues #356 to #381.
- The house voice still applies to the UI, prompts and loading-screen labels. Help pages now join `docs/CHANGELOG.md` as the plain-English exceptions. New rules file: `docs/developer/rules/help-docs.md` (voice, writing for newcomers, accuracy, page format). `CLAUDE.md`, `rules/workflow.md`, `rules/README.md` and the `update-documentation` command point to it.

#### A refused story background is re-crafted candidly for the uncensored image profile

When a Moderated chat's story background is refused and the Concierge reroutes it to an uncensored image profile, the prompt is now crafted again without the concealment guidance. Before, the understudy was sent the same concealed prompt (draped sheets, occlusion, cleaned appearances) that was written to get past the first provider.

- The re-craft uses the candid prompt guidance (`uncensoredImageTarget: true`), the character appearances as they were before the Concierge's sanitizer ran, and the understudy's provider. It is written by the desk's image-prompt crafter, or by the cheap LLM when none is set.
- It runs only when the first prompt was concealed. An Unmoderated chat, a chat whose own image profile is uncensored, and "Try uncensored" already craft candidly and are resent unchanged.
- If that crafter returns nothing or fails, the re-craft is tried once more on the uncensored text understudy (`resolveUncensoredTextUnderstudy`: the desk's text profile, else any uncensored-compatible connection profile). Only an empty or failed response counts; a refusal written out as prose is not detected and would be sent as the prompt.
- If no crafter produces a prompt, the concealed prompt is sent to the understudy as before.
- The file's stored prompt and the Lantern's announcement record the prompt the answering provider was sent.
- The chat's Concierge state does not change. Locked chats and an off-duty Concierge still do not reroute.
- This reverses the rule from bug 133 and the phase 1 failover spec that a reroute never re-crafts the prompt.
- Changed: `lib/background-jobs/handlers/story-background.ts`. Tests: `story-background-uncensored-target.test.ts`. Docs: `rules/concierge-and-images.md`, `help/the-concierge.md`, `help/story-backgrounds.md`.
- Not checked in a running instance.

#### Characters get field guidance on their own core files; others' core files are read-only

A character who reads or changes one of her own managed files through the doc tools is now told what belongs in that file. Before, a character with system transparency could rewrite `manifesto.md` in third person, or put inner motive in `identity.md`, and every later turn read it back that way.

- The note is appended to the tool result of `doc_read_file`, `doc_read_heading`, `doc_read_frontmatter`, `doc_write_file`, `doc_str_replace`, `doc_insert_text`, `doc_update_frontmatter` and `doc_update_heading`. It covers the character's own root-level core files, `Prompts/*.md` and `Scenarios/*.md`. It is never written into the file, it does not block the write, and the operator does not see it.
- The text is the same one-line summaries `self_inventory` lists under `vault.coreFiles` (`CORE_VAULT_FILE_SUMMARIES`), `PROMPT_SEMANTICS` for a prompt, and a new `SCENARIO_FILE_SUMMARY` for a scenario. `managedFieldGuidance` in `character-field-semantics.ts` is the one lookup.
- A character can no longer write another character's core files. Create, edit, move, delete, folder operations and blob writes are refused on another character's root-level files, core folders (`Prompts`, `Wardrobe`, `Outfits`, `Inventory`, `Atlas`, `Mail`, `images`) and `Scenarios/`. Reads are unchanged. With Shared Vaults on, a peer's vault was already read-only; this also covers a vault that is linked to the project or to a group.
- A character can no longer write a project's or group's `instructions.md`, `description.md`, `properties.json` or `state.json` (the files in its official store that the record is read from). Before, any character on the project's roster could rewrite the standing instructions that go into every character's prompt. Reads are unchanged. The operator's own editors and Document Mode are not affected.
- A character may still rewrite, move or delete her own scenarios and, with system transparency, her own core files. Moves and deletes were already announced in the chat by the Librarian.
- New: `classifyVaultManagedFile`, `isPeerVaultClosedToWrites` (`lib/characters/vault/core-guard.ts`); `managedFieldNoteFor`, `assertPeerVaultCoreClosedToWrites`, `assertNotOwnerOverlayFile` (`lib/tools/handlers/doc-edit/shared.ts`). The two gates run inside `assertCharacterMayWrite`.
- New tests: `doc-edit-managed-field-gates.test.ts`.
- Docs: `rules/characters.md` (new "Managed files and the doc tools"), `help/files-with-ai.md`, `help/chat-participants.md`, the spec's status and §7, `ROADMAP.md`. The spec moved to `features/complete/`.
- Not checked in a running instance. The spec's live check on V4test is still open.

#### Background jobs run in priority lanes

Background jobs now run in four priority lanes. Titles, scene state, summaries, danger checks and images run before memory work; rebuilds and maintenance run last. Before, a chat's title and story background waited behind every queued memory job.

- The lanes, in claim order: `foreground` (titles, scene state, context summaries, danger checks, story backgrounds, avatars, wardrobe pictures and announcements, the autonomous-room schedule tick), `indexing` (conversation rendering, chunk / mount / help-doc embeddings, refit, reapply-profile), `conversation` (autonomous-room turns, live memory extraction, Carina and established-fact memories), `backfill` (memory regenerates and maintenance, backfill and fold-catch-up extraction, memory embeddings, the reindex fan-out, summary regeneration, head-and-shoulders backfill, log cleanup). Within a lane, the oldest job runs first.
- One table ranks every job type: `lib/background-jobs/job-lanes.ts`. A new job type without a lane is a type error. `newJobRow` in `queue-service.ts` is the only code that writes `background_jobs.priority`.
- `EnqueueJobOptions.priority` is replaced by `lane`. A caller passes it only to demote work queued by a scan, start-up task or rebuild, or to give follow-on work the lane of the job that queued it. The scheduled danger scan, the start-up render reconcile, the re-render after a character rename, a character's "refresh archive", cold-chunk re-embedding and imported memory embeddings queue in `backfill`. A danger classification chained from a summary takes the summary job's lane; a render job's chunk embeddings take the render job's lane.
- There is no reserved slot and no ageing. A running job is never pre-empted, so a title can still wait for a slot to free. A lower lane runs only when no higher lane has claimable work, so backfill can wait indefinitely on an instance that is always busy.
- The autonomous-room schedule tick moved from near the bottom of the queue to `foreground`, so a memory backlog cannot make a scheduled room miss its slot.
- When the job dispatcher starts, queued jobs left by an older build are re-ranked into their type's lane before anything is claimed. No migration.
- The Tasks Queue card shows each task's lane by name (Front of House, The Card Catalogue, The Parlour, The Cellar) in place of the `P<n>` badge, and lists tasks in the order they will run. The detail view shows the lane in place of the priority number.
- `GET /api/v1/system/tools?action=tasks-queue` returns `lane` on each job and sorts jobs in claim order. `POST /api/v1/system/jobs` takes `lane` in place of `priority`.
- The `Background job enqueued` and `Claimed job` log lines include the lane.
- New tests: the lane table, per-helper priority stamping, claim order and start-up re-ranking against real SQLite, and a guard that fails on a numeric job priority outside the two files above.
- Docs: `BACKGROUND_JOBS_CHILD.md` (Concurrency), `rules/data-and-jobs.md`, `DDL.md`, `API.md`, `help/system-tasks-queue.md` (new "The Order of Service"). The spec moved to `features/complete/`.
- The Tasks Queue card's caption under the Simultaneous Labours slider no longer says one task type can monopolise the queue.
- Checked in a running instance (V4test); results are in the spec's status note.

#### Refactor 4.12 and 4.13 closed: the last four specs

The four refactor specs still open are done and moved to `docs/developer/features/complete/`: the 4.13 mount-index delete path, the 4.13 index, the 4.12 Salon stream frames (Phase 3) and the 4.12 browser family (Phases 4–5). `ROADMAP.md`, the 4.12 index and the documentation command's list are updated.

**Files page and attachment picker (browser family, Phase 5)**

- `/files` is now the Scriptorium's folder browser on the Quilltap Uploads store (`UploadsStoreBrowser`). It shows the store's real folders (`chat/`, `images/`, `photos/`, `diagnostics/`, `restored/`, `imported/`, …) with the same list and Pictures views, search, viewer, upload, and Move / Copy / Hard link menus as every other store.
- The attachment picker's General source browses the same store and attaches with `attach-mount-file`, so a general attachment now gets a Librarian announcement like any store file. The Uploads store is listed once, as General.
- "Move to project" is replaced by the browser's Move to… / Copy to… into the project's store.
- The Sync button and thumbnail pre-generation are gone. The `files/` watcher has had a polling fallback since 4.12, and store images render from the byte route.
- Orphan cleanup is replaced by stray files. A file found loose in the instance's `files/` directory shows a notice on the Files page with two choices: file the strays into the Uploads store under `recovered/`, or discard them. Copies of tracked files are removed either way; a file a character's avatar or a message still uses is never removed. Rules: `lib/files/stray-files.ts`. New `GET /api/v1/mount-points?action=stray-files` and `POST /api/v1/mount-points?action=settle-stray-files`.
- `GET /api/v1/mount-points` marks the Uploads store with `isUploadsStore`.
- Legacy hand-made folders with no project are no longer shown. The old browser had no way to put a file in one, so they held nothing; the `folders` table is unchanged.
- Removed: `FileBrowser`, `FileBrowserGrid`, `FileBrowserList`, `MoveToProjectModal`, `OrphanCleanupModal`, `CreateFolderModal`, `FolderPicker`; `/api/v1/files/folders`; `POST /api/v1/files?action=cleanup-orphans`, `?action=sync`, `?action=generate-thumbnails`; `POST /api/v1/files/[id]?action=move` and `?action=promote`; `POST /api/v1/chats/[id]/files?action=link`; four `FoldersRepository` methods and three folder-path helpers that only those routes used.
- Help rewritten for the store view: `files.md`, `file-organization.md`, `file-uploads.md`, `file-search-preview.md`; `files-with-ai.md` and `project-files.md` corrected.

**Wardrobe character view merged on the server (browser family, Phase 4)**

- A character's wardrobe view is one request, `GET /api/v1/characters/[id]/wardrobe?shared=true` (with `projectId` or `chatId`, and `includeArchived`), answered by `loadWearablePool`. The browser shows exactly what the character can wear.
- A project with several linked stores now shows garments from every store in the character view, official store first. Before, only the official store was shown.
- The client-side tier merge is removed, with `lib/wardrobe/wearable-pool.ts` and the hook's chat-to-project lookup.
- Removed `GET /api/v1/characters/[id]/wardrobe?scope=group`; use `?shared=true`.
- Aurora's Appearance card counts garments from the merged pool, so a shadowed garment is counted once.

**Stream frames everywhere (Salon stream frames, Phase 3)**

- The help chat, the Brahma console, Calliope's assistant, the Scenario Builder, Atlas lore and the wardrobe designer now stream tagged `StreamFrame`s. `legacyFrameEncoder` and `toLegacyBag` are removed.
- New `agentResult` frame ends a one-shot agent run (`result` holds the surface's payload, plus `provider`, `modelName`, `usage`, `toolsExecuted`). It replaces the hand-built `{ done: true, … }` objects.
- `streamAgentRun`'s last-resort failure is an `error` frame.
- Agent clients read through `readFrameStream` and `applyToolCallFrame` (replacing `readAgentSse` / `applyAgentStreamEvent`).
- Fixed: the help chat did not record which character was streaming at the start of a multi-character turn.
- The stream-frame grep-test covers the agent services and forbids the legacy encoder.

**One delete path in the mount-index repositories (4.13 spec 3; #189, #191)**

- Every way a file leaves a document store goes through `removeLinkTx` / `removeLinksTx` / `removeMountLinksTx` (`doc-mount-file-links.repository.ts`): the link's chunks are deleted explicitly, a hard-link group left with one member is dissolved, and the content row is collected only when no link is left.
- `doc_delete_blob` and `DELETE /api/v1/mount-points/[id]/blobs/<path>` delete through the document core's `deleteDocument`. A deleted blob no longer leaves chunks that semantic search can find, the mount's chunk cache is invalidated, and the path match ignores case.
- `doc_delete_blob` refuses a path that holds a document and names the document tools. From a background job it no longer reports "Blob not found" for a delete that then commits.
- A `.qtap` overwrite import and database-to-filesystem conversion empty a store through `emptyStore` (`lib/mount-index/delete-store-cascade.ts`).
- `sweepOrphanedFiles` now deletes an orphaned file row's document and blob payload with it.
- The joined link + file row is one projection (`LINK_FILE_COLUMNS`, `mapLinkFileRow`); every path comparison uses `pathEquals` (`COLLATE NOCASE`), which the unique path index can serve.
- Removed `docMountBlobs.deleteByMountPointAndPath`, `delete` and `deleteByFileId`, the four `deleteByMountPointId` methods, and `clearMountLinks`.
- `quilltap maintenance run`: the orphaned mount-index file sweep now deletes each orphan's document and blob rows with it, in one transaction. Before, it deleted only the `doc_mount_files` row, which left the content behind on databases without foreign keys. (The CLI version is bumped by the next commit on `main`.)
- New grep-test: `DELETE FROM doc_mount_*` is allowed only in the links repository, the store cascade and the orphan reaper.
- `DDL.md` describes the mount-index tables as fresh installs create them (no foreign key on `doc_mount_chunks`) and notes that no request path reads the legacy `folders` table.

#### Docs: spec for background-job priority lanes

- Added `docs/developer/features/jobs-4-15-priority-lanes.md`, a spec for ranking every background job type into four lanes (foreground, indexing, conversation, backfill) from one table, so titles, scene state and images run before memory work and rebuilds run last. Not implemented. Added to `ROADMAP.md`.

#### OpenRouter plugin 1.0.80: dead SDK build patch removed

- Removed `applyOpenRouterSdkPatch` from the plugin's `esbuild.config.mjs`. It rewrote the SDK's streaming tool-call schema (`ChatStreamingMessageToolCall`) to accept a null `id`, but no request has gone through the SDK's streaming code since plugin 1.0.71. The schema is no longer in the bundle, so every build only logged "pattern not found". No behavior change.

#### Docs: finished specs moved to `features/complete/`

- Moved to `docs/developer/features/complete/` and marked complete: `wardrobe-import-from-instructions.md`, `research-kit.md`, `roleplay-character-latitude.md`, `deus-ex-machina.md`, `prompt-trust-the-probation.md` and `openrouter-plugin-chat-completions-streaming.md`. The Refactor 4.12 index, the storybook-CSS spec and the `refactor-4-12/` folder were moved as retired. Two of the set stay at the top level as open work: `refactor-4-12-browser-family.md` (Phases 4–5: the server-side Wardrobe merge and retiring `FileBrowser`) and `refactor-4-12-salon-stream-frames.md` (Phase 3: moving the six non-Salon streaming surfaces off `legacyFrameEncoder` and deleting `toLegacyBag`).
- `roleplay-character-latitude.md` §5.9 records the Brahma accuracy rules as the research kit reworded them on 2026-11-19.
- Links, `ROADMAP.md` entries, the documentation command's list, the rules files and code comments now point at the new paths.
- `vault-managed-field-write-guidance.md` rewritten against the current code and renamed `vault-4-15-managed-field-write-guidance.md`. The own-vault core guard and the Librarian write announcements already cover part of it. What remains: unguided writes by transparent characters to their own core files, `Scenarios/` open to every character, and project and group `instructions.md` writable through the doc tools with no guard found (not yet confirmed live). Added to `ROADMAP.md`.
- `composer-document-references.md` renamed `composer-4-11-document-references.md`, for the 4.11-dev cycle that wrote it (2026-10-27).
- Refactor 4.13's client server-state, modal shell and Salon stream lifecycle specs, and the Refactor 4.14 front-end record, moved to `complete/` after browser checks. The 4.13 index stays open for the mount-index delete path. Its bugs (#189, #191) are fixed, but `deleteByMountPointAndPath` still skips chunks, link-group dissolve and cache invalidation; a note in the spec records this.
- `ROADMAP.md`: deleted every item checked off before 4.13, dated by `git blame`, keeping a checked parent that still has an open child: 55 items, plus the two subsections left empty (Pascal the Croupier — the Inventory; The Lantern).

#### Docs: CLAUDE.md cut to the basics; rules moved to `docs/developer/rules/`

- `CLAUDE.md` went from about 99 KB to about 12 KB. It keeps what applies to every task: spelling, writing voice, commits and branches, the pre-commit list, hard stops, a table of which rules file to read before touching an area, short conventions, a short names table, and instances and the CLI.
- The chokepoint list and the subsystem sections moved, text unchanged, into `docs/developer/rules/`, one file per area with a heading per rule: `memory.md`, `salon-turn.md`, `tools-and-consoles.md`, `characters.md`, `concierge-and-images.md`, `document-stores.md`, `item-families.md`, `api-and-security.md`, `data-and-jobs.md`, `frontend.md`, `themes.md`, `platform.md`, `workflow.md`. `README.md` there is the index.
- The full feature-names table and the staff-sender avatar rules moved to `docs/developer/GLOSSARY.md`.
- A new rule or chokepoint now goes in its area's file under `docs/developer/rules/`, not in `CLAUDE.md`. The documentation command, `DEVELOPMENT.md` and release checklists 4, 5, 8 and 15 point at the new files.
- The 16 tool files under `lib/tools/` whose header comment cited "the CLAUDE.md tool chokepoint rule" now cite `docs/developer/rules/tools-and-consoles.md`. Three more comments that cited CLAUDE.md for a moved rule (`consolidation-writes.ts`, `character-field-semantics.ts`, `labelled-transcript.test.ts`) cite `memory.md`, `characters.md` and `salon-turn.md`. Comments only.

#### Run Tool: pick from lists instead of typing; Give to… in the Inventory dialog

- The Run Tool dialog now offers a list wherever a built-in tool's parameter has a known set of values, resolved for the character the tool runs as: the other characters in the chat, the character's own objects (per tool: givable, equippable, carried, archetypes), reachable wardrobe items and worn items, outfit history, mailbox letters, recent memories, reachable document stores and files, open documents, chat and album images, state paths, custom tools, conversations, terminal sessions, and `help_navigate` pages. `inventory_give` is now two dropdowns.
- Which fields are listed is one table, `TOOL_FORM_FIELDS` (`lib/tools/operator-form/fields.ts`); `resolveToolFormChoices` (`resolve.ts`) builds the lists from the same readers the tools use (`loadInventoryContext` + `resolveInventoryRef`, `loadWearablePool`, the `doc_list_files` handler). A test holds every field path to the tool's input schema. Served by the new `GET /api/v1/chats/[id]?action=run-tool-choices`. A list that cannot be read is dropped and the field stays a text box.
- An inventory object is sent by its title or name when that resolves to exactly that object, otherwise by id, so the tool-run row in the transcript reads `inventory_give(ref: pocket watch, to: Sam Halvorsen)`.
- Choosing a memory for `edit_memory` fills the rest of the form with the memory's current values.
- `JsonSchemaForm` rewritten over a pure model (`components/chat/run-tool/schema-model.ts`): optional fields no longer need a checkbox ticked (empty is not sent; an optional boolean is Yes / No / not set); arrays of strings are chips; arrays of objects (`wardrobe_wear` operations) are rows with their own fields; objects with declared properties are nested groups; `anyOf` is read as well as `oneOf` (the `rng` `type` field was a plain text box); a required nullable field sends `null` and a required list with no minimum sends `[]`. JSON textareas remain only for objects and arrays with no declared shape. Long parameter descriptions are clamped with a "more" toggle; terse parameter names get plain labels with the real name beside them.
- Changing "Run as character" refetches the lists and clears values picked from the previous character's lists.
- The Inventory dialog opened from a chat adds **Give to…** to the `⋮` menu of a character's own objects, with a submenu of the other seated characters. New `POST /api/v1/chats/[id]?action=inventory-give`. The give itself moved out of the `inventory_give` tool handler into `giveInventoryItem` (`lib/inventory/give.ts`), which both callers use; new refusal code `NOT_GIVABLE`.
- `ItemActionMenu` entries may carry `children`: a submenu drilled into in place (Back, or the left arrow, returns; the right arrow opens).
- Documented in `help/run-tool.md` and `help/inventory.md`; API reference updated.

#### Composer typeaheads: glued backslash, keyboard navigation, sticky Escape

- The `\` symbol trigger now opens when glued to the preceding character (`0\degc`, `x\to`), within a run and across a run boundary. New `TriggerConfig.openerContext: 'anything-but-opener'` (Unicode profile only; a doubled `\\` still never opens), checked by `openerContextAllows` in `lib/char-insert/trigger.ts` and by `$isGluedToPreviousRun` when given the profile's config. Emoji `:`, `@` and `/` keep the word-start rule (times, URLs, email addresses). Corpus vectors updated.
- The math-span bail now reads the text through the opener, so `$\ph` still counts as math now that a `\` glued to `$` can match.
- `GuardedTypeaheadMenuPlugin` adds keys shared by all four menus (emoji, Unicode, `@`, `/`): Ctrl+N / Ctrl+P move the highlight; Space picks the highlighted row once the user has moved it with the arrows or Ctrl+N/P; Escape dismisses the trigger for good (`useTypeaheadDismissal`), so further typing does not reopen it and the emoji closing-`:` and Unicode trailing-space commits stand down for that trigger. Moving off the trigger clears the dismissal.
- The highlighted row is now drawn in `--color-primary` / `--color-primary-foreground` instead of the same `bg-muted` wash as hover, and the menu scrolls to keep it in view.
- Documented in `help/chat-settings-composer.md`.

#### Tooling: remove-old-dev-tags handles bugfix prereleases

- `/remove-old-dev-tags` takes a label, `dev` (default) or `bugfix`, and cleans `X.Y.Z-<label>.N` tags, releases and Docker images for that label; `all` still removes every one.

#### Fix: remove-old-dev-tags handles bugfix tags and Docker Hub's per-arch indexes

- The command now takes a label, `dev` (default) or `bugfix`, combinable with `all`, and sweeps that label's tags across every base. The default keeps the newest tag only if its version hasn't been released; a tag whose base already has a bare `X.Y.Z` tag goes too.
- Step 7 assumed `X-amd64` / `X-arm64` were the image manifests. They are separate indexes (image + attestation), so Docker Hub refused the leaf deletes with `403 … referenced by other images`. It now deletes all three indexes first, then the four leaves, through one script with a keep set of the kept version, `latest` and `dev` (which bugfix builds also move).

#### Fix: Source-view edits, doc_focus lines and help chat page context

- In a Markdown document's Source view, the first change after a reload (a character's edit landing, a conflict re-read) was adopted as the saved baseline: the pane showed Saved, no autosave was scheduled, and the change was never written. The absorb flag exists for the rich editor's re-serialization, which the Source textarea never emits. `DocumentSaver.change` takes an origin; a `'source'` change (the Source textarea, its toolbar, the plain-text textarea) drops the flag and is saved normally. Documented in `help/scriptorium.md`. Fixes #307.
- `doc_focus` `line` meant a 0-based top-level block in Markdown and a 1-based line in JSON/CSS, and the code editor used `line` ahead of the anchor/highlight text. `line` is now a 1-based line of the file (frontmatter included) in both: the Markdown pane maps it to the block it imports into (`markdownBlockIndexForLine`, `app/salon/[id]/components/markdown-source-lines.ts`), and the code editor tries the highlight (from the anchor down), then the anchor, then `line` (`focusLineInText`). Tool description updated. Documented in `help/tabbed-workspace.md`. Fixes #309.
- The help chat reported the router pathname as the current page, which inside the workspace is always `/workspace`, so help chats started from any tab got the root help page and tab switches sent no context update. `HelpChatWorkspaceBridge` (mounted in `WorkspaceProviders`) reports the focused pane's active tab as an href (`hrefForTabIntent`, the inverse of `parseHrefToIntent`); `currentPageUrl` and the `update-context` PATCH follow it, and the Guide tab's category highlight with it. Documented in `help/help-chat.md`. Fixes #247.

#### Fix: characters answered whispers out loud

- A whisper reached its recipient looking like any other line, and nothing said the reply would post publicly, so characters answered private asides in their ordinary reply in front of everyone present. The `whisper` tool was offered but rarely used.
- A seat's whisper to the responding character is now marked private in that character's context (`WHISPER_MARK`, read time only), in history and on the new user message.
- New trailing section, the whisper-reply note (`buildWhisperReplyNote`, `lib/chat/context/whisper-privacy.ts`): when a whisper reached the seat since it last spoke, it names the whisperer and the present seats who did not hear it, says the reply is public, points at the `whisper` tool when the seat holds it this turn (`whisperToolOffered`, from the turn's tool offer), and forbids narrating the private exchange. Empty-is-absent; swipes cut history at the re-rolled row.
- Documented in `help/chat-multi-character.md`. Test: `__tests__/unit/lib/chat/context/whisper-privacy.test.ts`.

#### Fix: startup failed after a General-scope document was created

- On a database that never ran `migrate-remaining-general-to-uploads-v1` (created after 4.4, or one that never had `_general/` files), creating a General-scope document wrote a file under `files/_general/`, which made the migration's `shouldRun` answer true. Its `run()` inserts into `doc_mount_blobs` as that table was before the content/link split, so it failed with "no column named mountPointId" and startup exited, on every boot.
- `shouldRun` now answers false when the mount index has the split schema (`mountIndexHasLinkSplit`): `_general/` is where General-scope documents live, not a leftover to sweep.
- `migrate-remaining-general-to-uploads-v1` and `provision-user-uploads-mount-v1` were labelled `introducedInVersion: '4.14.0'`; they shipped in 4.4.0. With the right label a skipped copy is baselined on any database born later.
- Test: `__tests__/unit/migrations/migrate-remaining-general-to-uploads.test.ts`.

#### Fix: list order, font licence retry, import memories, template hint and qtap links

- "Re-extract memories" in the Salon list and a character's Conversations tab deleted the chat's memories before asking the server to queue extraction, ignoring a failed delete; a refused queue (no extraction profile, no turns) left the chat with no memories. The Salon sidebar's button only queued extraction over the existing rows. All three now call `?action=reextract-memories` through `confirmAndReextractChatMemories` (`lib/chat-utils.ts`), which refuses before anything is touched and otherwise enqueues `MEMORY_REGENERATE_CHAT` (wipe, cursor reset, rebuild). Same confirmation everywhere. Documented in `help/chat-participants.md` and `docs/developer/API.md`. Fixes #242.
- Inventory and Wardrobe title lists sorted with plain `localeCompare`, so "The …" titles filed under T. Both use `compareTitles` (`lib/utils/title-sort.ts`), like the Atlas and scenarios. Documented in `help/inventory.md` and `help/wardrobe.md`. Fixes #312.
- Retrying Add fonts after a font failed added the rest without the licence file. The uploaded licence path is kept in state and reused while the same file is chosen. Fixes #318.
- The imported-chat memory dialog named the first character with a connection profile, counted message pairs, and was disabled when that character had no profile. The action covers every character and resolves its own profile; the dialog says so, counts turns as the server does, and reports the server's `jobCount`. Documented in `help/chats.md`. Fixes #330.
- "Draft formatting instructions" appended the hint to form state only; the rich prompt editor reads its value on mount, so nothing showed and the next keystroke dropped it. The editor is remounted after the append. Fixes #249.
- A qtap:// link outside a chat resolved against, and opened into, the first Salon open in any pane, posting a Librarian note there. A link now belongs to the workspace tab it is rendered in (`chatIdForLink`); outside a chat it is checked by the new standalone `POST /api/v1/documents?action=resolve-document` and opens in a `document-standalone` tab. Documented in `help/document-editing-tools.md`. Fixes #248.

#### Fix: Salon dialogs, typed edits, workspace panels and themes

- Add Character reset the chosen "Controlled By" profile whenever the character list refreshed. The default is applied only when the selected character changes. Fixes #274.
- Rename Chat reopened with text the user had cancelled, and an automatic retitle could overwrite typing. The dialog re-seeds from the chat only when it opens. Fixes #275.
- Run Tool treated an untouched required yes/no field as missing, and showed "(valid)" for unparseable JSON in object and array fields. Required booleans start as `false`; a field with a JSON parse error fails validation. Fixes #289.
- Run Tool cleared the chosen tool and form when the chat's first active character changed. The reset runs only on open; the speaker is refilled only when unset or no longer active. Fixes #291.
- Mention chip cards could not be pinned open from the keyboard. Both chip variants use `activateOnKey`. Fixes #292.
- Enter or Space on a button or link inside a chat card opened the chat. The card uses `activateOnKey`, which ignores keys aimed at inner controls. Fixes #245.
- A private custom-tool roll's announcement bar said "to unknown". `WhisperTag` resolves names through `resolveWhisperTargetLabel` with the current user id. Fixes #308.
- The terminal kill button's accessible name ignored its confirm state, the Save Image picker exposed no selection, and the Speaking As portrait had no image role. The kill button's `aria-label` follows `confirmKill`; the picker is a labelled group of `aria-pressed` buttons; the portrait is `role="img"`. Fixes #310.
- A refused Document Mode or standalone-document save only reached the console. `DocumentSaver` takes an `onRefused` callback (also called when the write throws); both callers show the server's message in an error toast. Documented in `help/scriptorium.md`. Fixes #352.
- The State editor threw away JSON being typed when the chat's state changed in the background. The text is held in `useDraft`. Fixes #279.
- Edit Enclave threw away typed edits when the room's status was re-read. The form is held in `useDraft`. Fixes #302.
- The Profile page kept the old name, email and avatar after a save. The returned profile is written into `queryKeys.userProfile.detail` and the key is invalidated. Fixes #299.
- Rename/Replace executed whatever was typed at the moment, not what the preview showed. The preview is stored with the request body it was computed from and is shown, and executable, only while the inputs still produce that body. Fixes #240.
- Search and Replace could show counts for an earlier search. Each preview request has an `AbortController`, out-of-date responses are dropped, and the preview clears when the inputs change. Fixes #324.
- A failed autonomous-room start, pause or resume rolled back without a message. The hook shows the server's error in a toast. Fixes #282.
- The autonomous-room badge nested a button inside a link and named it Pause / Resume when the room would start; the delete confirmation popover had no dialog role, focus handling or Escape. The badge is a link beside a button named Start / Resume / Pause; the popover is a labelled `role="dialog"` that focuses Cancel, closes on Escape and restores focus; the settings card's Delete toggle reports `aria-expanded`. Fixes #277.
- The LLM Inspector slide-over stayed open, and answered Escape, over other workspace tabs. `SlideOverPanel` stands down while its tab is hidden, as `BaseModal` does. Fixes #278.
- The help chat swallowed a failed new conversation, and New Chat left the previous reply streaming. A failed create shows an error on the ask view and puts the question back in the composer; New Chat and opening a past chat stop the stream. Fixes #303.
- Switching themes quickly could leave an earlier theme's styles applied, and a failed preference save was silent. A stale token load is ignored, preference saves run in order, and a failed save shows an error toast. Fixes #276.
- Uninstalling a theme from its preview left the preview open as "Default". The preview closes on a successful uninstall and whenever its theme leaves the list. Fixes #285.

#### Fix: settings cards, tools cards and Aurora dialogs

- Concierge refusal threshold, detection threshold and custom classification prompt saved on every keystroke or step and were disabled mid-save, losing characters and focus. They hold a `useDraft` copy and save on blur / Enter (slider on release). Fixes #250.
- Tag style editor saved the emoji per keystroke, a pending debounced colour save could undo Bold / Italic / Strikethrough ticked meanwhile, and a failed list load showed nothing. Emoji saves on blur; the colour timer merges into the tag's latest style and immediate saves carry any pending colour; a load failure shows an error with Retry. Fixes #251.
- Roleplay and prompt template save errors rendered on the page behind the open modal. They now render inside the modal; the prompt banner's no-op Retry is gone. Fixes #252.
- Making an embedding profile the default queued the full re-embed twice (server on save, then the client's "Re-embed Everything?" prompt). The prompt and the client `?action=reindex` call are removed; the modal announces the server's re-embed and notifies the queue. Fixes #258.
- The Context Compression and Simultaneous Labours sliders ignored keyboard changes (they committed only on mouseup / touchend). New `useCommittedRange` hook (`hooks/`) shows every change and commits on pointer up, key up or blur. Fixes #259.
- Tool and subgroup checkboxes under a disabled plugin group (or subgroup) accepted clicks that changed nothing. They are disabled with a hint, and the toggle handlers refuse blocked rows. Fixes #323.
- Collapsing the Almanack card mid-run lost the progress and the finished report, and allowed a second run. The run lives in a module-level store read through `useSyncExternalStore`; a remounted card resumes the bar, and a report finished while collapsed opens on the next mount. Fixes #325.
- Memory recall settings kept showing a value whose save failed. Each control reverts to the value in force when the save returns false. Fixes #326.
- Tasks Queue View / Pause / Resume / Delete failures only reached the console, and Delete ran without asking. Failures show in the card's error line and a toast; Delete asks through `showConfirmation`. Fixes #327.
- Toggling a plugin invalidated the whole plugins namespace, re-running the npm upgrade check and blanking the Upgrades list. A toggle now invalidates only `queryKeys.plugins.list()`; the Upgrades spinner shows only on first load. Fixes #283.
- The Settings page could jump to another group by itself as attention chips loaded or changed. The default group is latched on the first render where chips are ready. Fixes #286.
- An attention chip did not switch the Providers card to By provider or open the provider's card once the user had chosen a view or the card was already open. The view override resets when the focus target changes, and the focused provider card opens. Fixes #287.
- The Character Optimizer reported success and closed when applying failed (it read a stale `error`). `applyChanges` returns a boolean that `handleApply` branches on. Fixes #238.
- Undefined CSS variables in TSX (`--muted`, `--primary`, `--qt-success`) left colour swatches blank and checkboxes unthemed at ten sites. Replaced with `--color-muted` / `--color-primary` / `--color-success`; `scripts/check-css-vars.mjs` now also scans `var()` in TS/TSX under `app/`, `components/` and `lib/`. Fixes #270.
- The character delete dialog could send the delete twice. `onConfirm` may return a promise; the dialog locks its buttons and the modal (`busy`) while it runs. Fixes #271.
- Deleting a group from the Aurora grid ran with no confirmation. It now asks, naming the group (`app/aurora/shared/confirm-delete-group.ts`). Fixes #272.
- AI Wizard scenarios that failed to save were dropped silently. `saveGeneratedScenarios` returns a `failed` count and logs non-OK responses; both character pages show an error toast. Fixes #273.
- Saving or deleting a progression in Aurora erased the entries the engine could not parse. The hook keeps the raw `progressions` object and writes every other entry back unchanged; a non-object `progressions` value refuses the write instead of overwriting it. Fixes #239.
- Character memory search sent a request on every keystroke. The search term follows the input after 300 ms. Fixes #269.
- Dressing instructions could show another wardrobe's text after switching quickly. Already fixed by the query-keyed hook in the 4.14 front-end pass; regression tests added. Fixes #280.

#### Fix: setup, startup, restore, delete-all-data and AI import

- `/setup` spun forever when the unlock-state check failed, and a non-OK response without a `state` left an empty card. `checkState` now checks `res.ok` and `data.state`; on failure the page shows the error and a Retry button that runs the check again. Fixes #328.
- The version-guard page's CLI remedy could not work as written: it omitted `--write`, and `--write` refuses while the running server holds the instance lock. The page now says to stop Quilltap first, shows `npx quilltap db --write "UPDATE ..."`, and mentions `--instance` / `--data-dir`. Documented in `help/database-protection.md`. Fixes #329.
- The startup progress card flashed white with dark-mode text before the theme loaded. It now wears `qt-pretheme-card`, which pins a dark surface and its text colours (the bootstrap backdrop is dark in every mode) and turns off the card transition, so background and text never disagree. Fixes #354.
- Unticking a provider in the setup wizard left `chatConfig`, `cheapConfig`, `embeddingConfig` and `imageConfig` pointing at it, so Save still created its profiles. `TOGGLE_PROVIDER` now clears every config that names a removed provider. Fixes #331.
- Editing a key or base URL after validating it in the setup wizard kept Next enabled and saved the earlier key and URL. The inputs now dispatch the new `INVALIDATE_API_KEY` (wizard state goes unvalidated, the stored key id is kept) and the base URL field writes through `SET_BASE_URL`, which drops an emptied URL. Fixes #332.
- Closing a finished restore with the X, Escape or an outside click skipped the page reload. `RestoreDialog`'s `handleClose` runs the restore-complete path whenever a `restoreSummary` is set. Fixes #333.
- The restore drop zone invited a drop but had no drop handler, so the browser opened or downloaded the file. `RestoreItemSelector` now handles drag and drop (with an active-drop highlight) through the hook's new `selectFile`, which refuses anything but a `.zip`; the file input's `accept` is `.zip` only. Fixes #334.
- After Delete All Data, the rest of the app kept showing deleted rows from its client caches. Closing the dialog after a completed delete (Done, X, Escape or outside click) reloads the page, as a finished restore does; the dialog cannot be closed mid-delete. Projects were already counted. Fixes #349.
- A failed AI import generation left step 3 with no way out but closing the dialog, closing it did not stop the server's stream, and a stream that ended without a `done` event spun forever. Step 3 now offers Back and Retry after a failure; `useAIImport` aborts the run's `AbortController` on unmount, reset and a new run, and settles the run with an error when the stream ends without `done`. Fixes #253.
- The AI import success message never showed "(N entities imported)": the server sends `imported` as a counts object. `totalImportedCount` sums it. Fixes #284.
- Tests: `wizard-reducer-provider-edits.test.ts`, `restore-dialog-close-and-drop.test.tsx`, `setup-page-check-failure.test.tsx`, `ai-import-wizard-failed-generation.test.tsx`, `total-imported-count.test.ts`.

#### Fix: image viewer, photo albums, My Photos and item pictures

- "Save to my gallery" from a character's photo album failed with "Image not found", and the viewer's "In Photo Albums" panel came up empty: album pictures are photo-album links with no `files` row, and both lookups wanted a file id. `POST /api/v1/photos` and `saveToUserGallery` now take exactly one of `fileId` or `linkId` (a link is read from its blob), the viewer sends `linkId` when it has one, and `GET /api/v1/images/[id]` answers a link id with that picture's album links. Fixes #260.
- The image viewer's album toasts said "character's photo album" when the character list was not cached on open. `useImageActions` reads the live list instead of a copy taken on first render. Fixes #297.
- After paging onto a missing image, every later image in the viewer showed the deleted-image placeholder, and a slow album lookup for an earlier image could overwrite the current one's links. The placeholder resets when the image changes, and stale lookups are ignored. Fixes #300.
- The photo gallery modal's and the Generate Image page's thumbnail actions stayed transparent when reached by keyboard. They show on `group-focus-within`, and the Generate Image buttons have `aria-label`s. Fixes #298.
- A failed delete in a character's embedded photo gallery still removed the tile. `handleDeleteImage` returns whether the delete succeeded, and the tile is removed only then. Fixes #301.
- A failing "load more" on My Photos was retried as fast as it failed while the end of the grid was in view. A failed next page now stops automatic loading (`isFetchNextPageError`) and shows a Try again button. Fixes #350.
- The library file picker's photo gallery ignored the Salon's quick-hide. Its thumbnails use `HiddenImageTile` while images are hidden. Fixes #290.
- Delete under an Inventory or Atlas picture removed it permanently on one click. `ItemPicturesSection` now asks first, with the Wardrobe's wording. Fixes #311.
- The Inventory and Atlas picture Upload control was a label around a `display: none` input, so the keyboard could not reach it, the same file could not be uploaded twice, and it stayed live while another picture action ran. It is a button that opens the hidden input, clears the input after each pick, and is disabled while busy. Fixes #265.
- Create NPC dropped the chosen avatar and left the uploaded image attached to nothing: it read the image id at the top level of a response that nests it under `data`. It reads `data.id`, and a failed avatar step now shows an error toast instead of the success toast. Fixes #243.
- Tests: link saves in `user-gallery-service.test.ts`, avatar cases in `CreateNPCDialog.test.tsx`, plus component tests for the viewer, gallery hooks, My Photos paging, the library picker and the item pictures section.

#### Feature: Auto-Configure reads observed tool reliability from the LLM logs

- Auto-Configure now has a source stronger than any catalog for native tool support: what the route's own logs show. `lookupModelFacts` (`lib/llm/model-catalog.ts`) takes `routeProfileIds` (the user's profiles with the target's provider, model and base URL, from `sameRouteProfileIds`) and, before any catalog, asks `observeToolReliability` (new `lib/llm/tool-reliability.ts`). A decisive verdict sets `supportsTools` with the new source kind `'observed'`, labelled "observed in your last N native tool calls on this route (F failed)"; an inconclusive one leaves the catalogs to answer. A verdict of unreliable makes `autoConfigureProfile` recommend Simple JSON; `profileUpdateFromAutoConfigure` still moves only from `auto` or `native`.
- The sample is the newest 50 requests that sent native tools (`request.toolCount > 0`, so text-protocol rows never count), read by `LLMLogsRepository.findRecentNativeToolSamples` from the newest 300 rows of those profiles. `classifyNativeToolOutcome` counts a parsed native call (or, on older rows, a `tool_calls` / `tool_use` finish) as ok; a `MALFORMED_FUNCTION_CALL` / `UNEXPECTED_TOOL_CALL` finish, a tool-call finish with nothing parsed, a tool-unsupported error, or a tool call written into the prose as failed; anything else as no evidence. Unreliable needs at least 5 decisive samples, 3 failures and a failure share of 1/3; reliable needs a share of 10% or less.
- The Salon's streaming log row (`streamMessage`, `streaming.service.ts`) now records `response.toolCalls` — what the provider plugin's `parseToolCalls` found — whenever native tools were sent, an empty list included; `logLLMCall` keeps an empty list instead of dropping it. Before this no streamed row recorded its calls, so a Gemini call that finishes `STOP` with a function call looked like plain prose.
- The profile form's Auto-Configure note says when Simple JSON was chosen because native calls were observed failing.
- Tests: `__tests__/unit/lib/llm/tool-reliability.test.ts`, `__tests__/unit/lib/database/repositories/llm-logs-native-tool-samples.test.ts` (real SQLite, compressed columns), additions to `model-catalog.test.ts`, `auto-configure.test.ts` and `streaming-message-logging.test.ts`.
