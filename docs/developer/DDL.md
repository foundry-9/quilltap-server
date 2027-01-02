# Quilltap Database Schema Reference (DDL)

This document describes the three SQLite databases used by Quilltap, how to access them, and the complete schema of every table.

## Database Overview

**This document describes the schema; two things define it.** An existing instance reaches it through the migrations in `migrations/scripts/`. A new instance is created at it directly, from `migrations/bootstrap/current-schema.generated.json`, a generated snapshot of the three databases a full migration chain leaves. A schema change therefore updates three things together: its migration, the snapshot (`npm run build:schema-bootstrap`, never by hand) and this document. `__tests__/integration/migrations/bootstrap-matches-chain.integration.test.ts` fails when the snapshot and the migrations disagree. See [migrations/README.md](../../migrations/README.md#new-instances-the-bootstrap).

**The `createdAt` indexes of the main database.** 35 tables have `idx_<table>_createdAt` (`"createdAt" DESC`). Before 5.1 no migration made 27 of them: a repository did when it first opened its table, so an upgraded instance lacked the index of a table it had not used. `add-created-at-indexes-v1` (5.1) creates the ones that are missing, from a fixed list, and changes no row. A table added later gets its index from the migration that creates it.

**The dates of chats imported before 5.1.** `date-imported-chat-seats-v1` (5.1) changes rows and no table. In `chats.participants` it moves the `createdAt` of the earliest seats of a SillyTavern import to the oldest line, and in any chat it moves a `lastMessageAt` that is more than an hour later than the last character-authored line back to that line. `createdAt` and `updatedAt` of the chat stay. The rule is `migrations/lib/chat-dates.ts`; a restore and a `.qtap` import run it over the rows of their file (`lib/backup/row-repairs.ts`).

| Database | Filename | Purpose |
|----------|----------|---------|
| **Main** | `quilltap.db` | All application data: users, characters, chats, messages, projects, files, memories, settings, etc. |
| **LLM Logs** | `quilltap-llm-logs.db` | LLM request/response debug data (`llm_logs`) and the characters' log (`log_entries`). Isolated so high-churn logging can't corrupt main data. |
| **Mount Index** | `quilltap-mount-index.db` | Document mount point tracking: file inventory, checksums, text chunks, and embeddings for external document directories. |

All three databases live in `<data-dir>/data/`. Alongside them:

```
<data-dir>/data/
├── quilltap.db
├── quilltap.dbkey            # Encryption key file — one per instance, all three DBs
├── quilltap-llm-logs.db
├── quilltap-mount-index.db
├── quilltap.lock             # Instance lock (prevents dual-instance corruption); JSON incl. pid, heartbeat and the server's HTTP `port` and bind address (`host`)
└── backups/                  # Physical backups
```

### Default data directory by platform

| Platform | Path |
|----------|------|
| macOS | `~/Library/Application Support/Quilltap/` |
| Linux | `~/.quilltap/` |
| Windows | `%APPDATA%\Quilltap\` |
| Docker | `/app/quilltap/` |

Override with the `QUILLTAP_DATA_DIR` env var or the `--data-dir` / `--instance` CLI flags; that is the only way to move the databases. The per-file variables `SQLITE_PATH` / `SQLITE_LLM_LOGS_PATH` / `SQLITE_MOUNT_INDEX_PATH` are retired (#405): only the server's connections ever honoured them, so migrations, encryption, backups, the instance lock and the CLI used the files in `data/` regardless. Startup now refuses one that points anywhere but its file in `data/` (`assertNoRetiredDatabasePathOverrides` in `lib/database/config.ts`) and warns about one that names exactly that file.

## Encryption

All three databases are encrypted with **ChaCha20-Poly1305**, the default cipher of SQLite3 Multiple Ciphers (the `better-sqlite3-multiple-ciphers` driver). They are not SQLCipher-format files: neither the standard `sqlite3` CLI nor `sqlcipher` can open them.

### How the key works

1. A 32-byte random **pepper** (base64-encoded) is the actual database key
2. The pepper is wrapped with AES-256-GCM + PBKDF2 (600,000 iterations, SHA-256) and stored in the instance's single `data/quilltap.dbkey` file
3. An optional user passphrase protects the `.dbkey` wrapper; without one, a sentinel value is used
4. At runtime, the pepper lands in `process.env.ENCRYPTION_MASTER_PEPPER`
5. Every connection receives it as a raw hex key, `PRAGMA key = "x'<hex>'"`, through `applySqlcipherKey()`; a raw key skips the driver's own PBKDF2

### Runtime PRAGMAs

After the key is set, the following PRAGMAs are applied:

```sql
PRAGMA foreign_keys = ON;
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;      -- (default config value)
PRAGMA busy_timeout = 5000;       -- (default config value)
PRAGMA cache_size = -8000;        -- (default config value, ~8MB)
PRAGMA mmap_size = 268435456;     -- 256MB memory-mapped I/O
PRAGMA temp_store = MEMORY;
```

Periodic `PRAGMA wal_checkpoint(PASSIVE)` runs every 5 minutes. `PRAGMA optimize` runs at shutdown.

## How to Query

**Always use the Quilltap CLI** — never raw `sqlite3`.

### High-level subcommands (preferred)

These auto-pick the right database, resolve characters/chats/projects by name, and skip the JOIN/PRAGMA hunting that bare SQL forces.

```bash
# Schema (instead of PRAGMA table_info)
npx quilltap db schema                          # Tables in each database
npx quilltap db schema chat_messages            # Columns, FKs, indexes, DDL link
npx quilltap db schema --grep memory            # Search tables/columns by substring

# Resolve by name → UUID (fuzzy; checks character aliases too)
npx quilltap db find character Friday
npx quilltap db find chat "physical prompts"
npx quilltap db find project "Quilltap"

# Drill-down — pass a name OR a UUID; the CLI does the right thing
npx quilltap chats ls --character Friday                    # Containing a character
npx quilltap chats ls --project "Quilltap"                  # In a project
npx quilltap db messages --chat <id|title> --last 50 --full
npx quilltap db logs --chat <id|title>                      # LLM logs for a chat
npx quilltap db logs --message <id>                         # LLM logs for one message
npx quilltap db logs --character <id|name>                  # LLM logs for a character
npx quilltap db logs --tail 20                              # Most recent LLM logs
npx quilltap db memories --character Friday [--about Amy] [--source AUTO|MANUAL]

# Single records, full body
npx quilltap db message <id>                                # Full chat-message content
npx quilltap db log <id> [--field request|response|both]    # Full LLM request/response

# Add --json to any of the above for machine-readable output.
```

### Low-level (still supported)

```bash
# Reads open the database READ-ONLY. A `db sql` statement that changes anything is
# destructive: without --write it runs in a rolled-back transaction and reports what it
# would change (exit 2, or 0 with --dry-run); --write applies it. Both claim the instance
# lock for the duration and refuse if a server/another instance holds it (no override).
# `db repl` is read-only unless given --write. --read-only refuses every write.
npx quilltap db tables                           # List tables in active DB
npx quilltap db sql "SELECT COUNT(*) FROM characters;" # Run arbitrary SQL (read-only)
npx quilltap db repl                             # Interactive REPL, read-only (.cols, .find shortcuts)
npx quilltap db sql "UPDATE characters SET title = 'rival' WHERE id = '...';" --write  # Lock-gated write
npx quilltap db repl --write                     # Interactive REPL, read-write
npx quilltap db count chat_messages              # Row count

# LLM logs database
npx quilltap db tables --database logs
npx quilltap db sql "SELECT * FROM llm_logs ORDER BY createdAt DESC LIMIT 5;" --database logs

# Mount-index database
npx quilltap db tables --database mounts

# With passphrase (if set)
npx quilltap db tables --passphrase <pass>
QUILLTAP_DB_PASSPHRASE=secret npx quilltap db tables

# Custom data directory (pass instance root, not its data/ subdir)
npx quilltap db tables --data-dir /path/to/instance

# Instance lock management
npx quilltap lock status
npx quilltap lock clean
npx quilltap lock override --write
```

### Querying via the Brahma `run_sql` tool

The **Brahma Console** can also query these databases from inside a running instance, via the read-only `run_sql` tool. It picks one of the three databases per call (`main` / `llm-logs` / `mount-index`), runs a single read-only statement against the server's already-open, decrypted handle, and returns rows as JSON. It is read-only (writes and schema changes are rejected at the tool layer), so it never needs `--write` and never claims the instance lock. The same schema in this document is the contract it queries against; no schema change is involved.

---

## Main Database Schema (`quilltap.db`)

### Embedding BLOB format (all `embedding` columns)

Every `embedding BLOB` column in every database (`memories`,
`conversation_chunks`, `help_docs`, `help_doc_chunks` in the main DB;
`doc_mount_chunks` in the
mount index) holds a **self-describing quantized vector** since
`quantize-embeddings-v1` (v4.8.0). The single-source-of-truth codec is
`lib/embedding/float32-conversion.ts`; consumers always see a hydrated
`Float32Array` — the on-disk layout is:

```
Byte layout (little-endian):
  [0]      magic   = 0xEB
  [1]      version = 0x01
  [2]      dtype   : 0x01 = int8-symmetric, 0x02 = float16
  [3..6]   dim     : uint32
  dtype==int8: [7..10] scale : float32   (dequant: f = int8 * scale)
               [11..11+dim)   int8 body            → total = 11 + dim bytes
  dtype==f16 : [7..7+2*dim)   float16 body (no scale) → total = 7 + 2*dim bytes
```

New writes use int8-symmetric (`scale = max|v|/127`, ~4× smaller than
Float32; embeddings are unit-normalized so mean cosine similarity to the
original is ≥ 0.999). Blobs **without** the magic+version prefix (or whose
declared dim is inconsistent with their byte length) are legacy raw Float32
bytes (`dim = byteLength / 4`) and remain readable forever — the read path
dispatches on the header. Raw SQL that infers dimensions from
`length(embedding)` must branch on the prefix (see `EMBEDDING_DIM_SQL` in
`lib/embedding/reapply-profile.ts`).

### Compressed text BLOB format (large text columns)

Some large text columns hold a **brotli-compressed BLOB** rather than TEXT,
since v4.10.0. The single-source-of-truth codec is
`lib/database/text-compression.ts`; repositories hydrate them back to strings
(or, for JSON columns, to parsed objects) so application code never sees the
bytes. The columns, which each table's definition in `lib/database/tables/`
names under `compressed`:

| Database | Table | Columns |
|---|---|---|
| llm-logs | `llm_logs` | `request`, `response` (also JSON columns — object → JSON → brotli) |
| main | `conversation_chunks` | `content` |
| main | `chat_messages` | `content`, `opaqueContent`, `description` (`context` until 4.17; see [chat_messages](#chat_messages)) |

```
Byte layout:
  [0]      magic   = 0x51   ('Q'; distinct from 0xEB, the embedding magic)
  [1]      version = 0x01
  [2]      codec   = 0x01   (brotli)
  [3..]    payload
```

**The column type stays `TEXT`.** SQLite is dynamically typed, so a BLOB lives
in a TEXT column without any DDL change — declaring a column needs no
migration, and the backfill migrations (`compress-llm-log-payloads-v1`,
`compress-conversation-chunk-content-v1`, `compress-chat-message-text-v1`)
only reclaim bytes.

`chat_messages.content` was the last of these to be compressed because it is
the one large text column that is SEARCHED in SQL. It only became safe once
`create-chat-message-fts-v1` replaced the `LIKE` scan with an FTS5 index whose
triggers tokenize through `qt_text()` — see
[chat_messages search index](#chat_messages-search-index-fts5) below.

Values below 512 bytes stay plain TEXT (compression is a net loss there), and
any value **without** the magic prefix is read as plaintext, so a column
holds a mix of both indefinitely.

**Raw SQL that reads INSIDE one of these columns must wrap it in the
`qt_text()` SQL function** — registered on every connection by
`lib/database/backends/sqlite/text-codec-function.ts`:

```sql
SELECT json_extract(qt_text("response"), '$.error') FROM llm_logs;
SELECT LENGTH(qt_text("content")) FROM conversation_chunks;  -- characters, not blob bytes
SELECT qt_text("content") FROM chat_messages WHERE id = ?;   -- prose, not brotli
```

A statement that forgets it fails loudly (`malformed JSON`, or a length in
compressed bytes), which is the intended failure mode. `qt_text` accepts
compressed blobs, plain strings and NULL, so it is safe on a partially
migrated column.

### users

The six authentication columns that `remove-auth-tables-v1` (2.8.0) left in
place (`emailVerified`, `passwordHash`, `totp`, `backupCodes`, `totpAttempts`,
`trustedDevices`) were dropped in 4.17.0 by `drop-users-auth-columns-v1`;
there is no login. `users` is in neither exports nor backups.

```sql
CREATE TABLE "users" (
  "id" TEXT PRIMARY KEY,
  "username" TEXT NOT NULL,
  "email" TEXT UNIQUE,
  "name" TEXT,
  "image" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_users_createdAt" ON "users" ("createdAt" DESC);
CREATE INDEX "idx_users_email" ON "users" ("email");
CREATE INDEX "idx_users_username" ON "users" ("username");
```

### api_keys

```sql
CREATE TABLE "api_keys" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,  -- legacy: filled with the single user's id at insert, never read
  "label" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "key_value" TEXT NOT NULL,
  "isActive" INTEGER DEFAULT 1,
  "lastUsed" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_api_keys_createdAt" ON "api_keys" ("createdAt" DESC);
CREATE INDEX "idx_api_keys_provider" ON "api_keys" ("provider");
CREATE INDEX "idx_api_keys_userId" ON "api_keys" ("userId");
```

### characters

The `characters` table holds only identity, reference fields, behavior
flags, and the vault pointer. Every content field — identity, description,
manifesto, personality, exampleDialogues, firstMessage, scenarios,
systemPrompts, physicalDescription (singular, previously a
`physicalDescriptions` array), title, talkativeness, aliases, pronouns —
lives only in the per-character document vault (linked via
`characterDocumentMountPointId`). The 4.6 `cutover-characters-to-vault-v1`
migration dropped those columns, along with the now-defunct `avatarUrl`,
`clothingRecords` (folded into wardrobe_items in 4.5), and
`readPropertiesFromDocumentStore` opt-in flag (vault-sourcing is now
unconditional). The singular legacy `scenario` column, which the cutover left
in place, was dropped in 4.6.0 by `drop-character-scenario-column-v1`.
`defaultRoleplayTemplateId`, a per-character template preference nothing read,
was dropped in 4.17.0 by `drop-character-default-roleplay-template-v1`; the API
refuses it with a 400, and import and restore ignore it in older files.

`systemTransparency` is **intentionally still a DB column** — it is
access-control application state, not character content, and is therefore
not vault-mirrored.

Because the vault is the sole source of truth post-cutover, the read overlay
fails loudly rather than returning a hollow character (there is no DB column
left to fall back to), mirroring the project/group stores: a vault-linked
character whose `properties.json` keystone is missing/unreadable causes
`findById` to throw `CharacterVaultUnavailableError` (mapped to a 503 by the
route handler) and list reads (`findAll`/`findByIds`) to drop the offending
row. A keystone that is present but will not parse also makes `findById`
throw (4.13); list reads take its settings at their defaults, so the character
stays in the roster. Existence-only callers (delete, ownership pre-checks, cascade delete) read
`findByIdRaw`, which never applies the overlay, so a broken vault stays
deletable/repairable.

**Row and entity are two types (4.13).** `CharacterRowSchema` is this table;
`CharacterManagedFieldsSchema` is the vault-managed fields; `CharacterSchema`
is the row extended with them (`lib/schemas/character.types.ts`).
`CHARACTER_MANAGED_FIELDS` and `characterManagedDefaults()` are derived from the
schemas. `findByIdRaw`, `findAllRaw`, `findByStorePointerRaw` and
`createBoundToStore` return `CharacterRow`; every other read returns the
hydrated `Character`. The repository validates rows with the row schema, so a
managed field can never reach an `UPDATE`.

**The heal never writes over content (4.13, #148).** At boot,
`backfillCharacterVaults` seeds an *absent* `properties.json` (defaults) and an
absent `metadata.json` (`{}`), and nothing else. A present `properties.json`
that fails to parse is logged at `error`, listed in the Almanack, and left
alone. `GET /api/v1/characters/[id]?action=vault-health` reports which layout
files are present and which parse; `POST …?action=repair-vault` seeds only
what is absent.

```sql
CREATE TABLE "characters" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,  -- legacy: filled with the single user's id at insert, never read
  "name" TEXT NOT NULL,
  "defaultImageId" TEXT,                  -- Link id (doc_mount_file_links.id) of the character's portrait. Older files.id values were rewritten by retarget-file-references-to-links-v1 (4.17); one whose bytes are gone stays and names nothing.
  "defaultConnectionProfileId" TEXT,
  "defaultPartnerId" TEXT,
  "sillyTavernData" TEXT,
  "isFavorite" INTEGER DEFAULT 0,
  "npc" INTEGER DEFAULT 0,
  "controlledBy" TEXT DEFAULT 'llm',
  "partnerLinks" TEXT DEFAULT '[]',
  "tags" TEXT DEFAULT '[]',
  "avatarOverrides" TEXT DEFAULT '[]',    -- JSON array of { chatId, imageId } where imageId is a link id (older files.id values rewritten in 4.17 as above).
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "defaultImageProfileId" TEXT,
  "defaultAgentModeEnabled" INTEGER DEFAULT NULL,
  "defaultHelpToolsEnabled" INTEGER DEFAULT NULL,
  "defaultTimestampConfig" TEXT DEFAULT NULL,
  "defaultScenarioId" TEXT DEFAULT NULL,
  "defaultSystemPromptId" TEXT DEFAULT NULL,
  "canDressThemselves" INTEGER DEFAULT NULL,
  "canCreateOutfits" INTEGER DEFAULT NULL,
  "canManageInventory" INTEGER DEFAULT NULL,  -- Offered the inventory_* tools; NULL reads as on.
  "canEditMemories" INTEGER DEFAULT NULL,     -- Offered read_memory / edit_memory on their own memories; NULL reads as off. Independent of systemTransparency.
  "characterDocumentMountPointId" TEXT DEFAULT NULL,
  "archivedAt" TEXT DEFAULT NULL,            -- ISO timestamp when the character was archived into a tombstone.
  "archiveFileId" TEXT DEFAULT NULL,         -- File row holding the archived character bundle export.
  "archivedAvatarFileId" TEXT DEFAULT NULL,  -- Retired: nothing has written it since the archive revision; retarget-file-references-to-links-v1 (4.17) nulled every value (its thumbnail's disk file became a stray). Stays physically; Step B drops it with files.
  "systemTransparency" INTEGER DEFAULT NULL,  -- when 1 (true), this character may inspect "the Staff" — the chat-level toggles for self_inventory, Staff messages (Lantern/Aurora/Librarian/Prospero/Host), and character vaults still apply. When NULL or 0 (false), the character cannot see Staff messages, the self_inventory tool is withheld, and all character vaults (own + peers) are hidden from doc_* tools — a hard override on top of chat/project settings. Default NULL (opaque).
  "coreWhisperEnabled" INTEGER DEFAULT NULL,  -- per-character override of the global coreWhisper.enabled setting (Aurora's Core whisper). NULL = inherit from global. Resolution: chat → character → global.
  "canBeCarina" INTEGER DEFAULT NULL          -- Carina (inline LLM queries): when 1 (true), this character can answer @Name queries / ask_carina calls as an isolated reference answer (identity only, no history, no memory). NULL/0 = not an answerer. Added by add-carina-flag-v1.
);

CREATE INDEX "idx_characters_createdAt" ON "characters" ("createdAt" DESC);
CREATE INDEX "idx_characters_userId" ON "characters" ("userId");
```

#### Vault-managed content fields

These fields no longer live in the DB row. They are stored under
`<dataDir>/data/quilltap-mount-index.db` in `doc_mount_documents` rows
keyed by `(mountPointId, relativePath)` where `mountPointId` matches
`characters.characterDocumentMountPointId`:

| Field | Vault path |
|---|---|
| identity | `identity.md` |
| description | `description.md` |
| manifesto | `manifesto.md` |
| personality | `personality.md` |
| exampleDialogues | `example-dialogues.md` |
| pronouns, birthday, aliases, title, firstMessage, talkativeness, canChooseOutfit, canDrawDiagrams, diagramStyle, kind | `properties.json` — `birthday` (4.13) is a `YYYY-MM-DD` calendar date or `null`; absent or not a real date hydrates as `null`, and the age is derived from it (`lib/characters/birthday.ts`), never stored; `canChooseOutfit` and `canDrawDiagrams` are optional-with-default (absent hydrates as `false`); `diagramStyle` is `'handDrawn'` or `'clean'`, and absent or unrecognized hydrates as `'handDrawn'`; `kind` (4.13) is `'roleplay'` or `'assistant'`, and absent or unrecognized hydrates as `'roleplay'` (read only through `lib/characters/kind.ts`). Old vaults need no backfill and no migration exists. |
| metadata | `metadata.json` — optional; a flat object of user-authored keys with any JSON value. Absent file or unparseable content hydrates as `{}` (**not** a keystone — only `properties.json` may declare a vault broken), so old vaults need no backfill and no migration exists. A patch REPLACES the whole object rather than merging keys — in the repository and in every job-child writer (Pascal's effects). **One exception (4.13):** the HTTP route's `PUT /api/v1/characters/[id]?action=patch-metadata` takes `{ set, unset }` and merges keys server-side under the character's write chain (`CharactersRepository.patchMetadata`), so two editors cannot race a read-merge-replace; a present sheet that is not a JSON object is refused (409), never merged over. One **reserved key**, `progressions`, holds the character's timed spans (each with a `public` flag, default `true`, deciding whether it joins the character's public identity; `endTime` optional since 4.19 — absent means open-ended, counting up and never completing) and IS validated — by `lib/progressions/schema.ts` (the runtime source of truth), mirrored for editors at `public/schemas/qtap-progression.schema.json`. Validation happens at the point of use, not at hydration: the parser stays shape-agnostic, and a malformed entry is dropped alone with a `warn` while its siblings survive. Every other key stays freeform and unchecked. No migration: the key appears on first write. |
| physicalDescription.fullDescription | `physical-description.md` |
| physicalDescription.{headAndShoulders,short,medium,long,complete}Prompt, physicalDescription.humanoid | `physical-prompts.json` — `humanoid` is optional (absent hydrates as `true`), so old vaults need no backfill and no migration exists. A write that omits it keeps the vault's current value. A `null` physical description (the card's Clear) empties both files and keeps `humanoid` (4.13, #149). |
| systemPrompts[] | `Prompts/<sanitized-name>.md` (one file per record) |
| scenarios[] | `Scenarios/<sanitized-title>.md` (one file per record). Frontmatter carries `description` and, since 4.9, `archived: true` — omitted entirely while the scenario is active. The same `archived` key marks a scenario archived in the other three scopes (general, project, group `Scenarios/` folders). |

The table above is `CHARACTER_VAULT_LAYOUT` in
`lib/characters/vault/layout.ts`, the one declarative description of the
layout: each entry's file(s), codec, defaults, scaffold seed and keystone
status. Hydration (`hydrate.ts`), patch routing and the full projection
(`write.ts`), the scaffold (`scaffold.ts`), the adoption / sync keystones, the
archive keep-set and the "character files" health figure all derive from it.
The repository's `*Raw` helpers bypass the vault.

**Prompt and scenario ids (4.13).** `Prompts/*.md` and `Scenarios/*.md`
frontmatter carries `id:` (a UUID). A file without one takes the old
path-derived id (`stableUuidFromString('prompt:<mount>:<path>')`, `scenario:` for
scenarios — `resolveFileItemId` in `lib/utils/stable-uuid.ts`), so nothing
already referencing it breaks; the next write stamps that id in, and from then
on the id survives a rename. The project, group and General `Scenarios/`
folders follow the same rule. Prompts and scenarios are written one file at a
time (`lib/characters/vault/items.ts`), never as a whole array through
`update()`, and nothing sweeps a file that does not parse as an item. The
physical description's id is derived from the vault
(`physicalDescriptionIdFor`), never stored.

### wardrobe_items — DROPPED in 4.7 (`drop-wardrobe-items-table-v1`)

The wardrobe became **vault-first** in 4.6; in 4.7 the legacy DB mirror and its
sync-back machinery were removed and the table itself was dropped by
`drop-wardrobe-items-table-v1`. The migration snapshots all rows to
`<instance>/backup/pre-drop-wardrobe-items.json` before the drop (plain JSON,
outside the encrypted database). `remove-wardrobe-items-snapshot-v1` (4.20,
#752) runs after it in the same start and removes that file, unless a row in
it belongs to a character that has no vault, or whose vault is not proven to
hold its rows: then the file may be the only copy of that wardrobe, and it is
kept and the user is told once. The drop's
`shouldRun` is gated behind **both** population flags in `instance_settings`
(`wardrobe_folder_migrated_v1` and `shared_wardrobe_moved_to_general_v1`) so the
table can never be dropped before the one-time vault-population startup tasks
have completed (a two-startup sequence: migrations run before startup tasks, so
the flags are set on one startup and the table is dropped on the next).

The flags alone do not say every row was projected: the projection
(`lib/startup/refresh-vault-wardrobe.ts`) skips a character that has no vault
and sets its flag anyway. The drop therefore also waits while a row belongs to
a living character that has no vault (#742) or whose vault is not proven to
hold its rows (#761). The proof, shared by the drop and the snapshot removal
(`migrations/lib/wardrobe-projection-evidence.ts`), is either the character's
id in `instance_settings['wardrobe_folder_projected_characters_v1']` or a
garment file under the vault's `Wardrobe/` folder whose frontmatter `id` is one
of the character's rows. A vault's existence or age proves nothing: a
character skipped by the projection can be given a vault afterwards. The
projection's catch-up pass runs at each start while the table still holds
rows, adds such a character's rows to its vault (keeping what the vault
already holds) and records the character, so the drop follows one start later.

Releases 4.7 through 4.9 kept a vestigial wardrobe-items repository whose lazy
table ensure re-created the table, empty, after the drop had run (with the
generated `idx_wardrobe_items_createdAt` index). The drop was already in the
ledger, so it never ran again. `drop-resurrected-wardrobe-items-table-v1`
(4.20, #766) waits for the drop to be recorded, then drops the table if it is
empty and leaves it alone if it holds rows. `remove-wardrobe-items-snapshot-v1`
runs after it.

Wardrobe items now live exclusively as `Wardrobe/*.md` frontmatter files in the
document store:

- **Character-owned items** live in each character's document vault under
  `Wardrobe/*.md` (the vault linked via
  `characters.characterDocumentMountPointId`).
- **Shared archetypes** (formerly `wardrobe_items` rows with
  `characterId = NULL`) live in the singleton **"Quilltap General"** mount under
  a `Wardrobe/` folder. A one-time startup task
  (`lib/startup/move-shared-wardrobe-to-general.ts`) relocated the existing
  shared archetypes there before the table was dropped.
- **Project stores** may shadow shared archetypes under their own `Wardrobe/`
  folders (project tier wins over Quilltap General on id collision).

A `Wardrobe/` folder in any tier may also hold one **non-garment** file,
`instructions.md` (4.9+): optional second-person dressing guidance read when a
character dresses themselves at chat start or on joining a chat. Resolution is
nearest-tier-first — character vault, group store, project store, Quilltap
General — and the first non-blank file wins (`lib/wardrobe/wardrobe-instructions.ts`).
It is never parsed as an item: the shared wardrobe reader skips it by name
(`vault-readers.ts`), the projection sweep preserves it (`vault-projection.ts`),
and a garment titled "Instructions" projects to `instructions-1.md` rather than
overwriting it. It is an ordinary document-store document, so it rides in
`doc_mount_documents` for backup and `.qtap` export like any other vault file.

Reads flow through the vault overlay (`getOverlaidWardrobeItems` /
`WardrobeRepository`); writes go through the vault-first writers
(`createInMount` / `updateInMount` / `updateManyInMount` / `deleteInMount` in
`lib/wardrobe/vault-writes.ts`). File shape is produced by
`buildWardrobeItemFile` (`lib/mount-index/character-vault.ts`) and parsed by
`parseWardrobeItemFile` (`lib/wardrobe/vault-parsers.ts`).

The historical table shape (for reference; no longer present):

```sql
-- DROPPED in 4.7 by drop-wardrobe-items-table-v1
CREATE TABLE "wardrobe_items" (
  "id" TEXT PRIMARY KEY,
  "characterId" TEXT,
  "title" TEXT NOT NULL,
  "description" TEXT,
  "types" TEXT NOT NULL DEFAULT '[]',
  "componentItemIds" TEXT DEFAULT NULL,
  "appropriateness" TEXT,
  "isDefault" INTEGER DEFAULT 0,
  "migratedFromClothingRecordId" TEXT,
  "archivedAt" TEXT DEFAULT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  FOREIGN KEY ("characterId") REFERENCES "characters"("id") ON DELETE CASCADE
);

CREATE INDEX "idx_wardrobe_items_character" ON "wardrobe_items"("characterId");
```

`componentItemIds` is a JSON array of other wardrobe item ids. An empty array (or NULL, treated identically) means a leaf item; a populated array means a composite — equipping the item stores its own id but at read time `expandComposites` resolves the components transitively (cycle-tolerant, depth-capped). Cycles are rejected at save time by the vault writers (`lib/wardrobe/vault-writes.ts`).

#### Wardrobe/images/<itemId>/ (picture blobs)

Each wardrobe item's pictures live beside its markdown in the same mount (character vault, project/group official store, or Quilltap General) as blob links at `Wardrobe/images/<itemId>/<yyyymmdd-hhmmss>-<generated|uploaded|imported>.webp` (a second picture in the same second is bumped to `… (2).webp`), written by `writeWardrobeItemImage` (`lib/file-storage/wardrobe-image-bridge.ts`) through `storeMountFile` with `collisionStrategy: 'unique-suffix'` (which reserves the path it picks) and so `linkBlobContent` (WebP-normalized, sha256-deduplicated — an Import-from-image photograph shared by several pieces is one blob behind several links). Each picture also has a `files` row whose `storageKey` is `mount-blob:{mountPointId}:{blobId}` and whose `originalFilename` is the link's leaf name. The `Wardrobe/` projection (`vault-projection.ts`) lists and sweeps `.md` documents only, so these blobs are never mistaken for garments and are never renamed or swept with the item: they are keyed by item id, and the item delete routes (`cleanupItemImages`) and the transfer route (`carryItemImages`) handle them explicitly.

#### Wardrobe/*.md frontmatter

The vault-first wardrobe files carry their fields in YAML frontmatter, with
the markdown body holding the item's description. Optional fields are
emitted only when set; vault path lookups are case-insensitive.

| Field | Type | Description |
|---|---|---|
| id | string (UUID) | Stable item id. Falls back to a deterministic UUID derived from the mount + path if absent. |
| title | string | Display name. Falls back to a leading `# Heading` or the filename if absent. |
| types | list | Coverage slots this item designates: any of `top`, `bottom`, `footwear`, `accessories`, `hair`. For composites this **may be a superset** of the components' slot union (so a composite can designate slots beyond the garments it actually contains, in order to clear them). |
| componentItems | list (composites only) | Component refs as slugs or UUIDs; resolved to canonical UUIDs in a second pass. Omitted for leaf items. |
| appropriateness | string | Context tags ("casual", "formal", "intimate", etc.). |
| imagePrompt | string | Optional plain-text cue fed to image-generation pipelines (avatar + Lantern scene) **in place of** the title; falls back to the title when absent/blank. Authored for a diffusion model (e.g. a literal description of a rank glyph), unlike the human-prose `description` body, which is stripped from image prompts. Emitted only when set. |
| default | bool | `true` when the item is part of the character's default outfit. Legacy `isDefault: true` is also honored on read. |
| replace | bool | **Composites only**, emitted only when `true`. When `true`, equipping the composite first clears every slot it designates (`types`) and then places only its own components; when `false`/absent, equipping is **additive** — components layer onto whatever already occupies those slots without clearing. Leaf items always replace their own slots and ignore the flag. |
| archived / archivedAt | bool / string (ISO 8601) | `archived: true` marks the item archived; `archivedAt` records when (falls back to the document's `updatedAt`). |
| migratedFromClothingRecordId | string (UUID) | Provenance from the legacy clothingRecords migration. |
| imageFileId | string (UUID) | The item's current picture: the link id of one of the item's pictures (since refactor 4.17 Phase 4; a retired `files.id` is still matched through its alias). Emitted only when set. The history is every IMAGE link filed for the item (a `doc_mount_link_subjects` row naming the item, with IMAGE meta; Phase 8), never a frontmatter list. Written only by `lib/wardrobe/item-images.ts` (the `/api/v1/wardrobe/[itemId]/images` route) or by an item `PUT` that chooses among the item's own pictures. |
| createdAt | string (ISO 8601) | Creation timestamp (falls back to the document's `createdAt`). |
| updatedAt | string (ISO 8601) | Last-update timestamp (falls back to the document's `updatedAt`). |

### wardrobe_wear_stats

```sql
CREATE TABLE "wardrobe_wear_stats" (
  "id" TEXT PRIMARY KEY,
  "itemId" TEXT NOT NULL,                 -- wardrobe item id (a vault file's frontmatter id); no FK, items are not rows
  "wearerCharacterId" TEXT,               -- NULL = unattributed (wearer deleted, or import could not resolve them)
  "wearCount" INTEGER NOT NULL DEFAULT 0,
  "firstWornAt" TEXT NOT NULL,
  "lastWornAt" TEXT NOT NULL,
  "lastWornChatId" TEXT,                  -- no FK; a deleted chat leaves a dangling id the reader treats as "a chat since deleted"
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE UNIQUE INDEX "idx_wardrobe_wear_stats_item_wearer"
  ON "wardrobe_wear_stats" ("itemId", COALESCE("wearerCharacterId", ''));
CREATE INDEX "idx_wardrobe_wear_stats_wearer" ON "wardrobe_wear_stats" ("wearerCharacterId");
CREATE INDEX "idx_wardrobe_wear_stats_createdAt" ON "wardrobe_wear_stats" ("createdAt" DESC);
```

The wardrobe **wear ledger** (added 4.10 by `add-wardrobe-wear-stats-table-v1`,
seeded once by `seed-wardrobe-wear-stats-v1` from every chat's current
`equippedOutfit`, one wear per chat dated by the chat's `updatedAt`). One row per
(item x wearer): how many times that character has put the item on, the first and
last time, and the chat it was last worn in. An item's totals are sums over its
rows. There is no per-event log. `add-wardrobe-wear-stats-created-at-index-v1`
(5.0.1) adds the `createdAt` index to a table created before that index joined
the DDL module (`lib/database/backends/sqlite/wardrobe-wear-stats-ddl.ts`).

**Why not frontmatter.** Wardrobe items are markdown files in a `Wardrobe/` folder,
not rows (see `wardrobe_items` above). Every item write re-projects the *whole*
folder and bumps `updatedAt`, so a counter in frontmatter would rewrite every
garment file to count one wear, turn "last edited" into "last worn", and be a
read-modify-write the forked job child cannot perform (its reads are a stale
snapshot; its writes are buffered). Here a wear is one atomic upsert, and a
shared General coat worn by five characters is one file and five rows.

- The only writer on the equip path is `WardrobeWearRepository.commitEquippedOutfit`
  (`lib/database/repositories/wardrobe-wear.repository.ts`), which writes the slots
  through `chats.setEquippedOutfit` and credits a wear to every leaf that went from
  not-worn to worn, plus every bundle the caller says it dissolved when one of that
  bundle's leaves transitioned. From the job child it is buffered whole and
  replayed in the parent, so the diff is always against the true prior state.
  `'merge'` writes slots and credits nothing.
- The unique index is on `COALESCE("wearerCharacterId", '')` because SQLite treats
  NULLs as distinct in a plain unique index; folding NULL to `''` makes the
  unattributed row unique per item and lets the upsert target it.
- No FK on `wearerCharacterId`: `ON DELETE SET NULL` would collide with the unique
  index when two wearers of one item are deleted. Character deletion instead calls
  `foldWearerIntoUnattributed`, which sums their counts into the item's NULL row
  (earliest first wear, latest last wear) and deletes theirs.
- Item deletion drops the item's rows (`deleteByItemIds`, beside
  `cleanupEquippedRefs`). A copy transfer mints a new id and starts empty; a move
  keeps the id and its ledger. A character-owned item shadowing a General item of
  the same id shares one ledger key.
- Ids that no longer resolve to an item (seeded from old outfits) are harmless
  orphans no list ever joins.
- Exported in `.qtap` bundles as `wardrobe_wear` records and included in backups.
- DDL single source: `lib/database/backends/sqlite/wardrobe-wear-stats-ddl.ts`.

### chat_wardrobe_history

```sql
CREATE TABLE "chat_wardrobe_history" (
  "id" TEXT PRIMARY KEY,
  "chatId" TEXT NOT NULL REFERENCES "chats"("id") ON DELETE CASCADE,
  "characterId" TEXT NOT NULL,             -- no FK: characters may be archived tombstones
  "entryIndex" INTEGER NOT NULL,           -- 0-based, contiguous per (chatId, characterId); never renumbered
  "slots" TEXT NOT NULL,                   -- JSON EquippedSlots, dissolved leaves (plain TEXT, not compressed)
  "slotsHash" TEXT NOT NULL,               -- hashEquippedSlots(slots)
  "source" TEXT NOT NULL,                  -- chat-start | participant-added | merge | operator | character | pascal | seeded
  "actorCharacterId" TEXT,                 -- character: the caller; pascal: the roller; operator: the user's Speaking As character
  "isCurrent" INTEGER NOT NULL DEFAULT 0,  -- the cursor
  "createdAt" TEXT NOT NULL,
  "actorToolName" TEXT                     -- pascal only: the custom tool's name (added by add-chat-wardrobe-history-tool-name-v1)
);

CREATE UNIQUE INDEX "idx_chat_wardrobe_history_entry"
  ON "chat_wardrobe_history" ("chatId", "characterId", "entryIndex");
CREATE UNIQUE INDEX "idx_chat_wardrobe_history_current"
  ON "chat_wardrobe_history" ("chatId", "characterId") WHERE "isCurrent" = 1;
```

The wardrobe **outfit history** (added 4.11 by `add-chat-wardrobe-history-table-v1`,
seeded once by `seed-chat-wardrobe-history-v1` with one current entry `0` per
(chat, character) in every chat's `equippedOutfit`, dated by the chat's
`updatedAt`). Per character per chat, a numbered timeline of outfits from `0`
(what they arrived in), one entry per Aurora announcement, and a cursor
(`isCurrent`) on the entry they are wearing now. A rollback moves the cursor; the
next real change appends at `max + 1`. Unbounded; nothing prunes or renumbers.

- The only runtime writer is `ChatWardrobeHistoryRepository.settle`
  (`lib/database/repositories/chat-wardrobe-history.repository.ts`), reached from
  `notifyWardrobeChanged` / `flushPendingWardrobeAnnouncements` and from
  `applyOutfitSelections`. It reads the live slots itself; an append whose hash
  equals the current entry's is a no-op. From the job child it is buffered whole
  and replayed in the parent after the turn's `commitEquippedOutfit`.
  `upsertRows` is for restore and import only.
- Invariants: indices contiguous from `0`; exactly one current row per pair
  whenever any row exists (the partial unique index); `slotsHash` matches `slots`.
- The cursor lives on the row, not on `chats`, so no chat `update` reaches it.
- Chat deletion cascades. Character deletion calls `deleteByCharacter`. Item
  deletion and archiving leave history alone: a stale id is skipped at rollback
  and rendered "(archived)" / "(no longer exists)".
- Exported in `.qtap` bundles as `wardrobe_history` records and included in backups.
- DDL single source: `lib/database/backends/sqlite/chat-wardrobe-history-ddl.ts`.

### chat_avatar_timeline

```sql
CREATE TABLE "chat_avatar_timeline" (
  "id" TEXT PRIMARY KEY,
  "chatId" TEXT NOT NULL REFERENCES "chats"("id") ON DELETE CASCADE,
  "characterId" TEXT NOT NULL,   -- no FK: characters may be archived tombstones
  "imageId" TEXT,                -- link id; NULL = the character's own avatar from here on. Older files.id values were rewritten to link ids in 4.17 (retarget-file-references-to-links-v1); one whose bytes are gone stays and names nothing
  "effectiveAt" TEXT NOT NULL,   -- ISO time the avatar took effect (the bind); baselines use 1970-01-01T00:00:00.000Z
  "source" TEXT NOT NULL,        -- baseline | generated | cache | operator | operator-removed | disguise | disguise-removed
  "createdAt" TEXT NOT NULL
);

CREATE INDEX "idx_chat_avatar_timeline_chat"
  ON "chat_avatar_timeline" ("chatId", "characterId", "effectiveAt");
```

The Salon avatar timeline (added 4.13 by `add-chat-avatar-timeline-table-v1`, no
seeding). Per character per chat, the avatars the chat has bound, dated, so each
Salon bubble is drawn with the avatar in force when it was written
(`avatarAt`, `lib/chat/salon-avatar.ts`). Append-only.

- The only runtime writer is `ChatAvatarTimelineRepository.record`
  (`lib/database/repositories/chat-avatar-timeline.repository.ts`), called from the
  avatar job's `bindAvatarToChat` (`generated` / `cache`) and the chat route's
  `set-avatar` / `remove-avatar` (`operator` / `operator-removed`). From the job
  child it is buffered whole and replayed in the parent. `upsertRows` is for
  restore and import only.
- The first `record` for a pair also writes a `baseline` row holding what the chat
  showed before (its prior `avatarOverrides` entry, or NULL), so an older chat's
  earlier bubbles keep their look.
- Rows are never rewritten when an image is deleted; the resolver falls back to the
  latest surviving image for that character in the chat, then the current avatar.
- Chat deletion cascades. Character deletion calls `deleteByCharacter`.
- Exported in `.qtap` bundles as `avatar_timeline` records and included in backups
  (`data/avatar-timeline.json`).
- DDL single source: `lib/database/backends/sqlite/chat-avatar-timeline-ddl.ts`.

### chat_disguise_timeline

```sql
CREATE TABLE "chat_disguise_timeline" (
  "id" TEXT PRIMARY KEY,
  "chatId" TEXT NOT NULL REFERENCES "chats"("id") ON DELETE CASCADE,
  "participantId" TEXT NOT NULL,   -- the seat (a chat participant id)
  "characterId" TEXT NOT NULL,     -- the wearer; no FK: characters may be archived tombstones
  "entryIndex" INTEGER NOT NULL,   -- 0-based, contiguous per (chatId, participantId)
  "effectiveAt" TEXT NOT NULL,     -- ISO time the row takes effect; chat-start rows use 1970-01-01T00:00:00.000Z
  "kind" TEXT NOT NULL,            -- on | off | refresh | audience
  "disguiseId" TEXT,               -- the disguise's frontmatter id; NULL on an off row
  "disguiseName" TEXT,             -- its name at that moment
  "snapshot" TEXT,                 -- JSON DisguiseSnapshot; NULL on an off row. Its portraitImageId is a link id (older files.id values rewritten in 4.17)
  "announcement" TEXT NOT NULL,    -- arrival | swap | reveal | none
  "knownTo" TEXT NOT NULL,         -- JSON: "everyone" or an array of participant ids
  "outfitEntryBefore" INTEGER,     -- the outfit-history entry current before the disguise's outfit went on
  "sourceMountPointId" TEXT,       -- the store the snapshot was taken from
  "sourcePath" TEXT,               -- the file the snapshot was taken from
  "hostMessageId" TEXT,            -- the public Host row this change posted, if any
  "source" TEXT NOT NULL,          -- operator | chat-start | participant-added | merge | continuation
  "createdAt" TEXT NOT NULL
);

CREATE UNIQUE INDEX "idx_chat_disguise_timeline_entry"
  ON "chat_disguise_timeline" ("chatId", "participantId", "entryIndex");
CREATE INDEX "idx_chat_disguise_timeline_at"
  ON "chat_disguise_timeline" ("chatId", "participantId", "effectiveAt");
CREATE INDEX "idx_chat_disguise_timeline_disguise"
  ON "chat_disguise_timeline" ("disguiseId");
CREATE INDEX "idx_chat_disguise_timeline_character"
  ON "chat_disguise_timeline" ("characterId");
```

The disguise ledger (added 4.16 by `add-chat-disguise-timeline-table-v1`, no
seeding; `add-chat-disguise-timeline-character-index-v1` adds the `characterId`
index, which serves `deleteByCharacter` and `findDisguiseIdsWornBy`, to a table
made before it joined the DDL). Per seat per chat, the dated rows that put a disguise on, take it off,
refresh its snapshot or let more seats in on it. The only place a chat's
disguise state exists: a seat's current state is its latest row, the past the
rows before it. Append-only.

- For a seat in the room the writer is `ChatDisguiseTimelineRepository.record`
  (`lib/database/repositories/chat-disguise-timeline.repository.ts`), called from
  `lib/disguises/wear.ts`. From the job child it is buffered whole and replayed
  in the parent. A seat that arrives in a disguise is saved with its row, and a
  new chat with the rows of its seats, in one transaction (`ChatsRepository`).
  A row appended to a seat's ledger gets its `entryIndex` in that transaction;
  the rows of a new chat are numbered by the caller. An appended row of a seat
  the operator plays clears `chats.compiledIdentityStacks` with it.
  `upsertRows` is for restore and import.
- Keyed by seat, not character: the same character in two seats wears two
  ledgers.
- Chat deletion cascades. Character deletion calls `deleteByCharacter`.
- Exported in `.qtap` bundles as `disguise_timeline` records (with their chat,
  after its messages) and included in backups (`data/disguise-timeline.json`).
  Import keeps `participantId` (seats keep their ids with the chat) but drops a
  row whose seat the imported chat lacks, and filters `knownTo` to the chat's
  seats; `"everyone"` is kept.
- DDL single source: `lib/database/backends/sqlite/chat-disguise-timeline-ddl.ts`.

### held_mail

```sql
CREATE TABLE "held_mail" (
  "id" TEXT PRIMARY KEY,
  "disguiseId" TEXT NOT NULL,      -- the disguise the letter is addressed to (no FK: disguises are vault files)
  "disguiseName" TEXT NOT NULL,    -- the name the letter addressed
  "fromName" TEXT NOT NULL,
  "fromPostalId" TEXT NOT NULL,    -- a character id or a disguise id, stamped fromCharacterId on delivery
  "sentAt" TEXT NOT NULL,
  "body" TEXT NOT NULL,            -- the letter as it will be delivered, reply preface included
  "inReplyTo" TEXT,                -- mail path of the letter answered, if any
  "createdAt" TEXT NOT NULL
);

CREATE INDEX "idx_held_mail_disguise"
  ON "held_mail" ("disguiseId", "sentAt");
```

Held mail (added 4.16 by `add-held-mail-table-v1`). Letters addressed to a
disguise nobody is wearing, waiting for someone to put it on. Instance-wide (no
chat, no owner).

- Read and written only by `lib/post-office/` (`HeldMailRepository`,
  `lib/database/repositories/held-mail.repository.ts`), plus `findAll` /
  `upsertRows` for backup, restore, export and import. A release is serialised
  per disguise in the parent.
- Deleting a disguise deletes its held mail (`deleteByDisguise`).
- Exported in `.qtap` bundles as `held_mail` records by characters and
  document-stores exports, for the disguises whose files the export carries;
  the importer remaps `fromPostalId` when it names an imported character. Included
  in backups (`data/held-mail.json`).
- DDL single source: `lib/database/backends/sqlite/held-mail-ddl.ts`.

### outfit_presets — REMOVED in 4.5

The `outfit_presets` table was eliminated; named outfit bundles are now expressed as composite `wardrobe_items` rows whose `componentItemIds` references the constituent items. Migrations `migrate-outfit-presets-to-composites-v1` and `drop-outfit-presets-table-v1` perform the fold-and-drop. The drop writes no snapshot (#752): until 4.20 it wrote the rows to `<instance>/backup/pre-drop-outfit-presets.json`, plain JSON outside the encrypted database, and `remove-outfit-presets-snapshot-v1` removes a file an earlier release left.

| Column | Type | Description |
|--------|------|-------------|
| id | TEXT (UUID) | Primary key |
| characterId | TEXT (UUID, nullable) | Owner character. NULL = archetype (shared across characters) |
| title | TEXT | Display name of the item |
| description | TEXT | Detailed description for prompts and image generation |
| types | TEXT (JSON array) | Coverage slots: `["top"]`, `["bottom"]`, `["top","bottom"]` for dresses, etc. |
| componentItemIds | TEXT (JSON array, nullable) | Other wardrobe item ids this composite bundles. Empty/NULL = leaf item. Cycles rejected on save. |
| appropriateness | TEXT | Context tags: "casual", "formal", "intimate", etc. |
| isDefault | INTEGER | 1 = part of character's default outfit |
| migratedFromClothingRecordId | TEXT (UUID) | Tracks provenance from legacy clothingRecords migration |
| createdAt | TEXT (ISO 8601) | Creation timestamp |
| updatedAt | TEXT (ISO 8601) | Last update timestamp |

### character_plugin_data

Stores arbitrary per-character, per-plugin JSON metadata. Each plugin can store any valid JSON value associated with a character. Quilltap enforces only that the data field is parseable JSON.

```sql
CREATE TABLE "character_plugin_data" (
  "id" TEXT PRIMARY KEY,
  "characterId" TEXT NOT NULL,
  "pluginName" TEXT NOT NULL,
  "data" TEXT NOT NULL DEFAULT '{}',
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  UNIQUE("characterId", "pluginName"),
  FOREIGN KEY ("characterId") REFERENCES "characters"("id") ON DELETE CASCADE
);

CREATE INDEX "idx_cpd_character" ON "character_plugin_data"("characterId");
CREATE INDEX "idx_cpd_plugin" ON "character_plugin_data"("pluginName");
```

| Column | Type | Description |
|--------|------|-------------|
| id | TEXT (UUID) | Primary key |
| characterId | TEXT (UUID) | Character this data belongs to |
| pluginName | TEXT | Plugin name (e.g., "qtap-plugin-curl"), max 200 chars |
| data | TEXT (JSON) | Arbitrary JSON value — any valid JSON (object, array, string, number, boolean, null) |
| createdAt | TEXT (ISO 8601) | Creation timestamp |
| updatedAt | TEXT (ISO 8601) | Last update timestamp |

> **`data`** is JSON text written and decoded by the repository itself
> (`character-plugin-data-codec.ts`): the string `high tide` is stored as `"high tide"`, and
> null as the text `null`. In a row from before 5.1 an object or a list is the same JSON text,
> but a string was stored without its quotes, so text that is not JSON reads as that string.

### chats

`showSystemEventsOverride`, a per-chat override nothing read or wrote, was
dropped in 4.17.0 by `drop-chat-show-system-events-override-v1`; import and
restore ignore it in older files.

**The running-summary columns** are `contextSummary`, `compactionGeneration`,
`lastSummaryTurn`, `summaryAnchorMessageIds` and `lastFullRebuildTurn`. They are
left alone by an update that does not name them, as every column is, so one that
read the row before a summary was withdrawn cannot put it back (#1102). Apart from import and
restore, only `lib/chat/context-summary.ts` writes them once a chat exists,
under a per-chat lock in the parent process.

```sql
CREATE TABLE "chats" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,  -- legacy: filled with the single user's id at insert, never read
  "participants" TEXT DEFAULT '[]',  -- JSON array of ChatParticipantBase (lib/schemas/chat.types.ts); per-seat prompt choice in selectedSystemPromptId, subprompts in play in selectedSubpromptIds (each file's frontmatter id, else its file name sans .md; the frontmatter id since 4.17) since 4.10; archivedFromStatus (the seat's status before its character was archived, restored on rehydrate) since 4.16
  "title" TEXT NOT NULL,
  "contextSummary" TEXT,             -- the folded summary of what was SAID; a running-summary column (see above the table). Not the scenario: creation seeded this with scenarioText until 4.10 (bug 158), cleared by clear-scenario-seeded-chat-summaries-v1 and stripped on import/restore
  "sillyTavernMetadata" TEXT,
  "tags" TEXT DEFAULT '[]',
  "roleplayTemplateId" TEXT,
  "timestampConfig" TEXT,
  "lastTurnParticipantId" TEXT,
  "messageCount" INTEGER DEFAULT 0,
  "transcriptVersion" INTEGER DEFAULT 0,      -- Monotonic transcript counter. Bumped by ChatMessagesOps.announceTranscriptChange (lib/database/repositories/chats-messages.ops.ts) on every add, add-batch, edit, delete, clear and search-and-replace, beside the publishRealtime('chats', id) hint an open Salon tab listens for. One bump per write, not per row. A transcript replayed by a restore or a `.qtap` import counts as one write (ChatTranscriptOps.insertTranscript, chats-transcript.ops.ts), and a chat made again under the id it had goes on from its old value, and never from below the clock: MAX(own, old, now in milliseconds) + 1. The clock is there for a chat that was deleted before it came back, whose old value is not known, so a restored or imported chat starts at a large number. It is what makes the hinted transcript re-read conditional: the tab hands its last-seen value to GET /api/v1/messages?chatId=&action=transcript&knownVersion=N and the server answers {unchanged:true} without serializing the conversation. Exact under appends, edits AND deletions, which a since=<timestamp> cursor is not. **Deliberately absent from ChatMetadataSchema.** It is this instance's own counter: a schema field would travel in .qtap exports and backups, and any update() could name it. Zod strips what it does not declare, so none can. Its only writers are announceTranscriptChange (own + 1) and insertTranscript (MAX(own, old, now) + 1), and both only raise it; read it with ChatsRepository.getTranscriptVersion. Added by add-transcript-version-column-v1.
  "lastMessageAt" TEXT,                       -- When a CHARACTER last posted content: type='message', role IN ('USER','ASSISTANT'), systemSender IS NULL, customAnnouncer IS NULL. Whispers count; Staff announcements (Lantern/Host/Prospero/…), announcement bubbles, and raw TOOL rows do NOT — they are message rows but not conversational activity. THE definition lives in `isCharacterAuthoredMessage` (lib/chat/chat-activity.ts); this column is its mirror. NULL when no character has ever posted, where readers fall back to `createdAt` via `chatActivityAt` — NOT to `updatedAt`. Every chat list, sort, and card dates a chat by this, not by `updatedAt`. Recomputed for existing rows by recompute-chat-last-message-at-v1.
  "lastRenameCheckInterchange" INTEGER DEFAULT 0,
  "compactionGeneration" INTEGER DEFAULT 0,  -- running-summary column
  "lastSummaryTurn" INTEGER DEFAULT 0,       -- running-summary column
  "lastSummaryTokens" INTEGER DEFAULT 0,
  "lastFullRebuildTurn" INTEGER DEFAULT 0,   -- running-summary column
  "summaryAnchorMessageIds" TEXT DEFAULT '[]', -- running-summary column
  "isPaused" INTEGER DEFAULT 0,
  "turnMode" TEXT DEFAULT NULL,               -- Turn mode: 'rotation' (NULL), 'turns' (one full cycle, then stop) or 'storyteller'. Written only by ChatsRepository.setTurnMode. Independent of isPaused. Added by add-storyteller-mode-v1.
  "storytellerInviteFilter" INTEGER DEFAULT 0, -- Storyteller mode: 1 = invite each seat to bid with probability 0.25 + 0.75 × talkativeness; 0 = invite everyone. Added by add-storyteller-mode-v1.
  "isManuallyRenamed" INTEGER DEFAULT 0,
  "impersonatingParticipantIds" TEXT DEFAULT '[]',
  "activeTypingParticipantId" TEXT,
  "allLLMPauseTurnCount" INTEGER DEFAULT 0,
  "documentEditingMode" INTEGER DEFAULT 0,
  "projectId" TEXT,
  "totalPromptTokens" INTEGER DEFAULT 0,
  "totalCompletionTokens" INTEGER DEFAULT 0,
  "estimatedCostUSD" REAL,
  "priceSource" TEXT,
  "requestFullContextOnNextMessage" INTEGER DEFAULT 0,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,                  -- "Anything about this row changed" — a background image landing, a summary folded, a cost tally. Deliberately NOT what the reader is shown; use `lastMessageAt` for that.
  "disabledTools" TEXT DEFAULT '[]',
  "disabledToolGroups" TEXT DEFAULT '[]',
  "forceToolsOnNextMessage" INTEGER DEFAULT 0,
  "state" TEXT DEFAULT '{}',
  "compressionCache" TEXT DEFAULT NULL,
  "agentModeEnabled" INTEGER DEFAULT NULL,
  "agentTurnCount" INTEGER DEFAULT 0,
  "storyBackgroundImageId" TEXT DEFAULT NULL,  -- store link id (doc_mount_file_links.id). Older files.id values were rewritten in 4.17 (the migration for mount-blob rows, settleLegacyFileReferences for disk-keyed ones)
  "lastBackgroundGeneratedAt" TEXT DEFAULT NULL,
  "imageProfileId" TEXT DEFAULT NULL,
  "isDangerousChat" INTEGER DEFAULT NULL,
  "dangerScore" REAL DEFAULT NULL,
  "dangerCategories" TEXT DEFAULT '[]',
  "dangerClassifiedAt" TEXT DEFAULT NULL,
  "dangerClassifiedAtMessageCount" INTEGER DEFAULT NULL,
  "conciergeMode" TEXT DEFAULT 'moderated',  -- The chat's Concierge state, the only stored field any routing or display decision reads: 'moderated' (ordinary providers first, uncensored on refusal; the Concierge may switch it) | 'unmoderated' (uncensored desk only) | 'locked' (ordinary only; a refusal stands). NULL reads as 'moderated' (a fresh database's schema-generated column has no default). Read via getConciergeState; written only by applyConciergeFlip (lib/services/dangerous-content/manual-flip.ts). Added and backfilled from the legacy pair by add-chat-concierge-mode-v1.
  "conciergeModeSetBy" TEXT DEFAULT NULL,  -- 'operator' | 'concierge'; who put the chat in its conciergeMode. NULL when Moderated. Added by add-chat-concierge-mode-v1.
  "conciergeModeReason" TEXT DEFAULT NULL,  -- 'manual' | 'refusals' | 'classifier' | 'migration'; why the chat is in its conciergeMode. NULL when Moderated. Added by add-chat-concierge-mode-v1.
  "moderationRefusalCount" INTEGER NOT NULL DEFAULT 0,  -- The Concierge's refusal ledger: stated moderation refusals (typed-error, provider-code, finish-reason, message-pattern; never 'inferred') since the chat was last set to Moderated. Incremented atomically (SET v = v + 1) only by ChatsRepository.incrementModerationRefusalCount, called only by recordModerationRefusal (lib/services/dangerous-content/refusal-ledger.ts); reset to 0 only by applyConciergeFlip's 'moderated' case. At autoSwitchAfterRefusals on a Moderated AUTO_ROUTE chat the Concierge switches it to Unmoderated. **Deliberately absent from ChatMetadataSchema**, like transcriptVersion, so that it does not travel and no update() can name it; read it with ChatsRepository.getModerationRefusalLedger. Not exported in .qtap bundles. Added by add-chat-refusal-ledger-v1.
  "lastModerationRefusalAt" TEXT DEFAULT NULL,  -- ISO timestamp of the most recent ledger entry; written and reset beside moderationRefusalCount, same rules. Added by add-chat-refusal-ledger-v1.
  "openingState" TEXT NOT NULL DEFAULT 'done',  -- 'pending' | 'running' | 'done': how far the chat's opening (lib/chat/opening/run.ts — Green Room dressing and packing, staff posts, the greeting) has got. Casting writes 'pending'; the Salon opens a chat that is not 'done'; a startup reconciler returns 'running' rows older than ten minutes to 'pending'. **Deliberately absent from ChatMetadataSchema**, written only by ChatsRepository.setOpeningState from lib/chat/opening/ (a grep-test holds it). Not exported in .qtap bundles nor backed up — a restored or imported chat reads as 'done' by the default. Added by add-chat-opening-state-v1.
  "openingPhase" TEXT DEFAULT NULL,  -- The last opening phase completed (an OPENING_PHASES key); a resumed opening starts at the next one. Same rules as openingState. Added by add-chat-opening-state-v1.
  "openingPlan" TEXT DEFAULT NULL,  -- JSON { outfitSelections?, sourceChatId? }: what casting asked of the opening (the operator's outfit choices, a continuation's source chat), kept until the opening finishes and then cleared. Same rules as openingState. Added by add-chat-opening-state-v1.
  "answerConfirmationOverride" TEXT DEFAULT NULL,  -- per-chat answer-confirmation override: NULL = inherit (project override, then global); 'ON'/'OFF' = force the Salon consistency check on/off. Added by add-answer-confirmation-columns-v2.
  "webSearchProviderName" TEXT DEFAULT NULL,  -- per-chat search provider for the search_web tool (a search plugin's providerName, e.g. 'SERPER'): NULL = inherit (project's properties.json webSearchProviderName, then instance_settings['webSearch'], then automatic). A provider that cannot run, or whose search fails, falls through. Resolved only by resolveSearchProvider. Added by add-chat-web-search-provider-v1.
  "turnQueue" TEXT DEFAULT '[]',
  "spokenThisCycleParticipantIds" TEXT DEFAULT '[]',  -- JSON array of participantIds that have spoken in the current rotation cycle (includes user-controlled characters)
  "cycleOrderParticipantIds" TEXT DEFAULT '[]',  -- JSON array of participantIds still to speak this cycle, in order. Drawn once per cycle (talkativeness-weighted, sampled without replacement) by resolveCycleOrder; struck from as each seat speaks. Empty = cycle spent, next selection draws afresh. Added by add-cycle-order-column-v1.
  "sceneState" TEXT DEFAULT NULL,
  "equippedOutfit" TEXT DEFAULT NULL,  -- JSON map { [characterId]: { top: [], bottom: [], footwear: [], accessories: [], hair: [] } }, each slot an array of wardrobe item ids (layering order significant). Unconstrained JSON: rows written before a slot existed simply lack the key and parse with an empty array.
  "equippedInventory" TEXT DEFAULT NULL,  -- JSON map { [characterId]: string[] } of Inventory object ids each character carries in this chat (sorted, deduplicated). Written solely by ChatsRepository.setEquippedInventory. Added by add-chat-equipped-inventory-v1.
  "pendingOutfitNotifications" TEXT DEFAULT NULL,
  "characterAvatars" TEXT DEFAULT NULL,  -- JSON map { [characterId]: { imageId, generatedAt, afterMessageCount } } where imageId is a link id. The avatar job bound a files.id until 4.17 (refactor Phase 3); retarget-file-references-to-links-v1 rewrote those.
  "avatarGenerationEnabled" INTEGER DEFAULT NULL,
  "alertCharactersOfLanternImages" INTEGER DEFAULT NULL,
  "chatType" TEXT DEFAULT 'salon',                  -- 'salon' | 'help' | 'autonomous' | 'brahma' | 'calliope'
  "helpPageUrl" TEXT DEFAULT NULL,
  "consoleConnectionProfileId" TEXT DEFAULT NULL,   -- console chats (chatType='brahma' | 'calliope') active model; NULL on other chats
  "consoleMode" TEXT DEFAULT NULL,                  -- Brahma Console: 'writing' = Writing Assistant conversation (set at creation, never changed); NULL = ordinary Console
  "consoleContext" TEXT DEFAULT NULL,               -- Brahma Console Writing Assistant: JSON array of ConsoleContextRef ({kind:'chat'|'project'|'store', id} | {kind:'general'}); NULL/[] = none
  "themeDraftId" TEXT DEFAULT NULL,                 -- Calliope (chatType='calliope'): the theme draft id (folder Themes/<id>/ in Quilltap General) the conversation is about; NULL on other chats. Deleted with the draft. Added by add-calliope-theme-draft-field-v1
  "scenarioText" TEXT DEFAULT NULL,
  "scenarioSource" TEXT DEFAULT NULL,                -- JSON { mountPointId, path, bodySha256 }: the scenario file the preset under scenarioText was read from, and its body hash at pick time. NULL = custom scene or pre-source chat. Written only beside scenarioText by resolveScenarioSelection's two callers. Added by add-chat-scenario-source-v1
  "scenarioNotes" TEXT DEFAULT NULL,                 -- free-text notes layered beneath the preset in scenarioText. Added by add-chat-scenario-source-v1
  "documentMode" TEXT DEFAULT 'normal',
  "dividerPosition" INTEGER DEFAULT 45,
  "terminalMode" TEXT DEFAULT 'normal',
  "activeTerminalSessionId" TEXT DEFAULT NULL,
  "rightPaneVerticalSplit" INTEGER DEFAULT 50,
  "allowCrossCharacterVaultReads" INTEGER DEFAULT 0,
  "compiledIdentityStacks" TEXT DEFAULT NULL,  -- JSON envelope { version, stacks: { participantId → compiled stack } } since 4.9; version = IDENTITY_STACK_BUILDER_VERSION, mismatched/legacy bare-map rows read as stale. No turn reads it since 5.1: each builds its own (`seatIdentityStack`)
  "courierCheckpoints" TEXT DEFAULT NULL,  -- The Courier: JSON { [characterId]: { lastResolvedMessageId, renderedAt, stillParked: string[] } }; what the outside app has been shown. renderedAt is the createdAt of the placeholder whose reply was pasted last, stillParked the ids of other seats' rows that waited for a paste then. A row written before 5.1 holds { lastResolvedMessageId, resolvedAt } and is read as every row after resolvedAt. Read and made only by lib/llm/courier/checkpoint.ts
  "commonplaceSceneCache" TEXT DEFAULT NULL,
  "commonplaceRecallHistory" TEXT DEFAULT NULL,
  "timelineMode" TEXT DEFAULT NULL,  -- added in 4.9 (add-episodic-memory-fields-v1): 'realtime' (NULL reads as realtime) | 'narrative' — which clock the chat's story runs on (episodic recall)
  -- 4.6 Private Character Rooms: budget caps, schedule, run lifecycle, and visibility
  -- (populated only when chatType = 'autonomous'; NULL on other chats)
  "budgetMaxTurns" INTEGER DEFAULT NULL,
  "budgetMaxTokens" INTEGER DEFAULT NULL,   -- per-run token cap; counts cache-miss + output by default (see budgetExcludeCacheHits)
  "budgetMaxWallClockMs" INTEGER DEFAULT NULL,
  "budgetEstimatedSpendCapUSD" REAL DEFAULT NULL,
  "scheduleCron" TEXT DEFAULT NULL,
  "scheduleFreshnessWindowMs" INTEGER DEFAULT NULL,
  "scheduleNextRunAt" TEXT DEFAULT NULL,
  "scheduleLastRunAt" TEXT DEFAULT NULL,
  "runState" TEXT DEFAULT NULL,            -- 'idle' | 'running' | 'paused' | 'stopped' | 'budgetExhausted' | 'error'
  "currentRunId" TEXT DEFAULT NULL,        -- UUID of authoritative run; stale-run guard target
  "runStateMessage" TEXT DEFAULT NULL,
  "runStartedAt" TEXT DEFAULT NULL,
  "runEndedAt" TEXT DEFAULT NULL,
  "runPausedAt" TEXT DEFAULT NULL,         -- ISO time the current paused interval began; cleared on resume
  "runPausedAccumMs" INTEGER DEFAULT 0,    -- cumulative ms spent paused; wall-clock budget = (now - runStartedAt) - runPausedAccumMs (keeps runStartedAt as the token-window anchor)
  "runTurnsConsumed" INTEGER DEFAULT NULL,
  "runTokensConsumed" INTEGER DEFAULT NULL,
  "runSpendUSD" REAL DEFAULT NULL,         -- added in 4.15 (add-autonomous-run-spend-v1): estimated USD spent in the current/most-recent run, priced from the run's llm_logs after each turn; compared to budgetEstimatedSpendCapUSD; reset to 0 at run start; maintained only while a spend cap is set
  "runMilestonesAnnounced" INTEGER DEFAULT 0, -- added in 4.6.1 (add-autonomous-run-milestones-v1): per-run bitmask of pacing nudges the Host has posted (bit 0 = halfway, bit 1 = near-end/10% remaining, bit 2 = one last turn granted, bit 3 = that turn was taken); reset to 0 at each run start
  "runDestructiveToolsAllowed" INTEGER DEFAULT 0,
  "budgetExcludeCacheHits" INTEGER DEFAULT 1, -- 1 = budget counts only billable cache-miss + output tokens; 0 = count every token incl. prompt-cache hits (added back from cacheUsage)
  "runVisibility" TEXT DEFAULT NULL,       -- 'owner_only' | 'household' | 'open'; NULL = inherit user default
  -- Aurora Core whisper per-chat overrides (NULL = inherit from character → global)
  "coreWhisperEnabled" INTEGER DEFAULT NULL,
  "coreWhisperInterval" INTEGER DEFAULT NULL,
  "turnSkippingEnabled" INTEGER DEFAULT NULL, -- added in 4.8 (add-turn-skipping-field-v1): "nothing to add" turn-skipping toggle. NULL = enabled (default); 0 = disabled.
  "showThinking" INTEGER DEFAULT NULL,         -- added in 4.6 (add-thinking-display-fields-v1): per-chat thinking-visibility override (tri-state). NULL = inherit the instance setting thinkingDisplay.defaultVisible; 0 = hide; 1 = show. DISPLAY ONLY.
  -- Added in 4.14.2 (split-profile-usage-counters-v1). With totalPromptTokens /
  -- totalCompletionTokens / estimatedCostUSD / priceSource, the chat's usage
  -- totals: every provider call made for the chat (turns, tool round-trips,
  -- failover attempts, memory, titles, summaries, the classifier), counted by
  -- accountLLMCall (lib/services/usage-accounting.service.ts) with
  -- $inc. totalPromptTokens is uncached input; the cost
  -- prices cache reads and writes at their own rates.
  "totalCacheReadTokens" INTEGER DEFAULT 0,
  "totalCacheWriteTokens" INTEGER DEFAULT 0
);

CREATE INDEX "idx_chats_chatType" ON "chats"("chatType");
CREATE INDEX "idx_chats_createdAt" ON "chats" ("createdAt" DESC);
CREATE INDEX "idx_chats_projectId" ON "chats" ("projectId");
CREATE INDEX "idx_chats_userId" ON "chats" ("userId");

-- 4.6 Private Character Rooms — partial indexes driving the scheduler tick and management list
CREATE INDEX "idx_chats_autonomous_nextRunAt" ON "chats"("scheduleNextRunAt") WHERE "chatType" = 'autonomous';
CREATE INDEX "idx_chats_autonomous_runState"  ON "chats"("runState")          WHERE "chatType" = 'autonomous';
```

### chat_documents

```sql
CREATE TABLE "chat_documents" (
  "id" TEXT PRIMARY KEY,
  "chatId" TEXT NOT NULL,
  "filePath" TEXT NOT NULL,
  "scope" TEXT NOT NULL DEFAULT 'project',
  "mountPoint" TEXT,
  "displayTitle" TEXT,
  "isActive" INTEGER DEFAULT 1,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_chat_documents_chatId" ON "chat_documents" ("chatId");
CREATE UNIQUE INDEX "idx_chat_documents_identity" ON "chat_documents" ("chatId", "filePath", "scope", COALESCE("mountPoint", '')); -- 4.16 (collapse-duplicate-chat-documents-v1), replacing idx_chat_documents_unique
```

**No foreign key on `chatId`.** `ChatsRepository.delete` removes a chat's rows in the transaction that deletes the chat.

**One row per document per chat.** The unique index compares the store through `COALESCE`: `mountPoint` is NULL for the project and general scopes, and the index it replaced (`idx_chat_documents_unique`, on the bare column) let SQLite treat those NULLs as distinct, so two opens at once could each insert a row (#414). `collapse-duplicate-chat-documents-v1` kept one row per document (the open one, else the most recently touched; a missing display title taken from a duplicate) before building the index. Every open goes through `ChatDocumentsRepository.openDocument` (`upsertByKey`: a strict read, opens of one document serialized, a lost race resolved to the winning row), and an `update` that moves a row onto a path its chat already has a row for removes that older row first, so a rename or move cannot trip the index.

Tracks which documents are open in each chat's Document Mode. `isActive = 1`
means the document is currently open; **several rows per chat may be active at
once** — each open document surfaces as its own tab in the tabbed workspace
(`chats.documentMode` is the coarse "any document open" flag). Inactive rows are
retained as quick-reopen history. (Before 4.8 only one row per chat could be
active.)

`mountPoint` is set only for `scope = 'document_store'`, and holds **the store's id** (`recordedMountPoint`, `lib/chat-documents/store-ref.ts`) — never its name, which the operator may change. The name a person sees is looked up when the row is served (`mountPointName`, `storeNameLookup`). Rows written before ids were recorded, or carried in by a restore or an import of an older archive, hold the store's name instead; `reconcileChatDocumentStores` rewrites them to the id at boot and after restore and import (merging a chat's two rows for one document, since the unique index includes `mountPoint`), and reading stays tolerant in the meantime, because a row is resolved through `matchStoreRef`. Restore remaps the id with the stores (`ID_FIELDS`); import remaps it through `idMaps.mountPoints`, which is why chat documents are imported after the document stores.

### memory_extraction_cursors

```sql
CREATE TABLE "memory_extraction_cursors" (
  "id" TEXT PRIMARY KEY,          -- "<chatId>:<pass>"
  "chatId" TEXT NOT NULL,
  "pass" TEXT NOT NULL,           -- 'other-fold' | 'episode-fold' | 'turn'
  "messageId" TEXT NOT NULL,      -- the last message the pass has read
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  UNIQUE ("chatId", "pass"),
  FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE
);
```

Added in 4.10 (`add-memory-extraction-cursors-v1`, memory refactor Phase D):
where each fold-grain extraction pass has read a chat to. Replaces the dropped
`chats.otherExtractionWatermarkMessageId` (→ `other-fold`) and
`chats.episodeExtractionWatermarkMessageId` (→ `episode-fold`), which the
migration copied in. A pass advances its cursor only past a slice of at most 60
eligible messages it actually read (bugs 206, 207); no row means the pass has
read nothing that is still in the chat, and starts from its first line. Written
only through `memory-extraction-cursors.repository.ts` (`setCursor` is an upsert;
`updateForSwipeGroup`, `clearCursor`, `clearForChat`,
`moveCursorsOffDoomedMessages`), read and advanced by the passes through
`lib/memory/extraction/cursors.ts`. Regenerating the chat's memories clears its
rows. Exports and backups carry them on the chat object under the two
legacy field names; import and restore remap the message ids and write them
back (`lib/memory/extraction/cursor-bundle.ts`). No `userId` column: replace-mode
restore truncates the table.

`messageId` has no foreign key, so the writers keep it on a message the passes
can see (#1122). When the named message is deleted, `deleteMessagesByIds` moves
it, in the same transaction, to the nearest earlier message that stays, which
may be a staff row or a turn's opener, or deletes the row when there is none.
When a reply is regenerated, it moves to the new version. A cursor that names a
missing message all the same counts as none.

The `turn` row (4.10, bug 245; no migration — `pass` is free text) is the
per-turn grain's: the last assistant message a committed turn extraction
covered. An advance only moves it forward, and is placed when the job's writes
are applied: if that message was deleted meanwhile, on the furthest message of
the turn the job read that is still in the chat, and if none is left the row is
not touched (#1127). A live turn job reads past it, so a turn
reopened by a skip, nudge or continue — or an autonomous room's next speaker —
is not extracted again from its first line; regenerating the chat's memories
clears it with the rest and does not read it. The row speaks only for the turn it
stands in, as an earlier turn may still be unread, so when a deletion would step
it back into the turn before, the row is deleted instead (#1122). It is also
deleted when its turn's opener is deleted while the turn before, which its turn
then joins, still has an unfinished extraction job (#1125). When the cursor
stands in another turn, or the chat has none, a live job reads past what its
turn's finished extraction jobs noted in their own `background_jobs.payload`
(#956): the furthest message of `readThroughMessageIds` still in the chat
(#1127; jobs finished before 5.0.3 noted one `readThroughMessageId`). It reads
the turn whole when there is no such note. From there, or from a cursor inside
the turn, it goes on over the lines that follow without a gap and that a
finished job of any turn noted (#1130). Two more notes are written into the
payload of `MEMORY_EXTRACTION` rows: `joinedTurn` (`{ turnOpenerMessageId,
lineIds }`), by the deletion of a turn's opener, on every job of that turn, says
which turn the lines that stayed are in now; `putOff`, by an anchored job on its
own row, says that it left its turn to a follow-up and read nothing (#1130).
The cursor travels in bundles as `turnExtractionWatermarkMessageId`.

### storyteller_rounds

```sql
CREATE TABLE "storyteller_rounds" (
  "id" TEXT PRIMARY KEY,
  "chatId" TEXT NOT NULL,
  "triggerMessageId" TEXT,          -- the operator post that opened the round; NULL when the post had no text (only a file or staged tool results), since no USER row is written
  "status" TEXT NOT NULL,           -- 'open' | 'running' | 'closed'
  "bids" TEXT DEFAULT '[]',         -- JSON: one card per invited seat (participantId, characterId, characterName, status, statedTier, tier, tierRaised, tools, plan, reason, talkativeness, silent, askedAt, answeredAt). Cleared when the round closes.
  "selection" TEXT DEFAULT NULL,    -- JSON: { participantIds, order: 'sequential'|'simultaneous'|null, chosenAt, names }
  "closedReason" TEXT DEFAULT NULL, -- 'ran' | 'let-lie' | 'superseded' | 'abandoned'
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "closedAt" TEXT DEFAULT NULL,
  FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE
);

CREATE INDEX "idx_storyteller_rounds_chat" ON "storyteller_rounds" ("chatId", "status");
```

Storyteller mode's rounds. An operator post in a storyteller chat opens one;
every invited LLM seat's bid lands on `bids` while it is `open`. When the round
closes its `bids` are cleared — the full bid calls stay in the LLM log
(`llm_logs.type = 'STORYTELLER_BID'`, grouped by `storytellerRoundId`) — and
only the ids, timings and selection are kept. An unclosed round with a later
round after it was left behind and is not the active one (`findActiveForChat`);
the next post, or leaving storyteller mode, closes every unclosed round
(`findUnclosedForChat`, #1071). **Not exported or backed up**:
bids are not part of the record; a replace-mode restore truncates the table.
Repository: `StorytellerRoundsRepository`. Added by `add-storyteller-mode-v1`.

### chat_informs

```sql
CREATE TABLE "chat_informs" (
  "id" TEXT PRIMARY KEY,
  "chatId" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "participantId" TEXT NOT NULL,
  "contentMarkdown" TEXT NOT NULL,
  "recordMessageId" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "consumedAt" TEXT,
  "consumedByMessageId" TEXT,
  "permanent" INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE
);

CREATE INDEX "idx_chat_informs_pending" ON "chat_informs" ("chatId", "participantId", "consumedAt");
CREATE INDEX "idx_chat_informs_batch" ON "chat_informs" ("batchId");
CREATE INDEX "idx_chat_informs_consumedBy" ON "chat_informs" ("consumedByMessageId");
```

Backs the Salon's **Inform** action: an out-of-character passage the operator
hands to one or more LLM-controlled seats, delivered verbatim as its own system
block on that seat's next generation.

One row per (batch x target) — every row a single post produced shares a
`batchId`, and the body is **duplicated per target on purpose**: consumption is
then a single-row write, with no read-modify-write of a shared array that a
buffered job-child write could clobber.

- A batch is named by `chatId` and `batchId` together. An import that gives a
  chat new message ids gives its batches new ids too, but copies imported before
  5.1 hold the same batch ids as their originals.
- `participantId` is a **chat participant id**, never a character id — the same
  rule `chat_messages.targetParticipantIds` follows.
- `recordMessageId` links every row of a batch to the Host record message that
  documents the post. Nullable, so a record-write failure cannot orphan the
  batch.
- `consumedAt` null means pending. `consumedByMessageId` is the assistant
  message whose generation delivered the row; it is what makes a
  regenerate/swipe of that message re-apply the same inform.
- `permanent` (boolean, added by `add-chat-informs-permanent-v1`) marks a
  **standing** inform: it is delivered on every generation its seat makes in
  this chat until the operator withdraws it, and is never retired by
  consumption — on such a row `consumedAt` / `consumedByMessageId` record only
  the first delivery. Withdrawing deletes every row of a standing batch.
  `isInformInForce` (`lib/schemas/chat-inform.types.ts`) is the one definition
  of "still in force".
- Consumed rows are **kept**. They are tiny, they are what makes a swipe honest,
  and the chat's cascade removes them. There is no sweep.

### histories

```sql
CREATE TABLE "histories" (
  "id" TEXT PRIMARY KEY,
  "ownerKind" TEXT NOT NULL,          -- 'project' | 'group' | 'general'
  "ownerId" TEXT,                     -- the project's or group's id; NULL for Quilltap General
  "sweepEnabled" INTEGER NOT NULL DEFAULT 0,
  "sourceProjectIds" TEXT NOT NULL DEFAULT '[]',  -- JSON: a group's narrowing; empty = every chat
  "sweepFrom" TEXT NOT NULL,          -- nothing spoken before this is ever swept
  "lastSweptAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE UNIQUE INDEX "idx_histories_owner" ON "histories" ("ownerKind", COALESCE("ownerId", ''));
```

Added in 4.19 (`add-history-and-scene-close-tables-v1`): a project's, a
group's or Quilltap General's **running history**, one per owner. The
documents live in `Knowledge/History/` in the owner's store
(`instructions.md` the rubric, `standing.md` the standing facts, dated
entries); this row holds the daily sweep's settings, so editing the rubric
cannot change what is read. General is never swept. Written only by
`lib/history/` (`upsertForOwner` behind the unique owner index); deleting a
project or a group deletes its row, cursors and filings
in the transaction that deletes the owner (`deleteStoreOwner`,
`lib/projects/delete-owner.ts`). Design of record:
[scene-closing-and-history.md](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/scene-closing-and-history.md).

### history_sweep_cursors

```sql
CREATE TABLE "history_sweep_cursors" (
  "id" TEXT PRIMARY KEY,              -- "<historyId>:<chatId>"
  "historyId" TEXT NOT NULL,
  "chatId" TEXT NOT NULL,
  "lastMessageId" TEXT NOT NULL,      -- the last message the sweep read
  "lastMessageAt" TEXT NOT NULL,      -- its time: the fallback when the message is deleted
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  UNIQUE ("historyId", "chatId"),
  FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE
);

CREATE INDEX "idx_history_sweep_cursors_chat" ON "history_sweep_cursors" ("chatId");
```

Where each history's sweep has read each chat to. Moves only past messages
that were read; a scene close (filed or dismissed) moves every history's cursor
for its chat forward to the close's last message when it is behind, and
nothing moves one back. `setCursor` is a one-statement upsert. Backed up (a
restored instance must not sweep the same messages again); not exported.

### history_filings

```sql
CREATE TABLE "history_filings" (
  "id" TEXT PRIMARY KEY,
  "historyId" TEXT NOT NULL,
  "kind" TEXT NOT NULL,               -- 'entry' | 'standing-proposal'
  "origin" TEXT NOT NULL,             -- 'sweep' | 'close'
  "sceneCloseId" TEXT,                -- the close, when origin = 'close'
  "mountPointId" TEXT,                -- the document written (an entry)
  "path" TEXT,
  "runId" TEXT,                       -- one sweep run's (or one close's) filings share it
  "leads" TEXT NOT NULL DEFAULT '[]', -- JSON: the items' bold leads, read by Recent History
  "sources" TEXT NOT NULL DEFAULT '[]', -- JSON: per chat, the first and last message read; never text
  "itemCount" INTEGER NOT NULL DEFAULT 0,
  "facts" TEXT NOT NULL DEFAULT '[]', -- JSON: a proposal's world-change facts
  "proposedText" TEXT,                -- a proposal's whole standing-facts file
  "baseMtime" REAL,                   -- the file's mtime the proposal was built against (NULL: no file)
  "status" TEXT NOT NULL,             -- entry: 'unreviewed' | 'reviewed' | 'discarded' (deleted or cleared; left out of Recent History); proposal: 'pending' | 'accepted' | 'discarded'
  "filedAt" TEXT NOT NULL,
  "settledAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_history_filings_history" ON "history_filings" ("historyId", "filedAt");
CREATE INDEX "idx_history_filings_close" ON "history_filings" ("sceneCloseId");
```

What each history filed and whether the operator has reviewed it. Entries are
filed first and reviewed after; a standing-facts proposal is reviewed first
and accepted with `writeDocument` under `baseMtime` (a conflict proposes
again). A later sweep that finds a pending proposal updates it in place with
every fact not yet accepted. An entry a close wrote is `reviewed` from the
start. The files may be edited or deleted freely; nothing infers state from
them.

### chat_scene_closes

```sql
CREATE TABLE "chat_scene_closes" (
  "id" TEXT PRIMARY KEY,
  "chatId" TEXT NOT NULL,
  "seq" INTEGER NOT NULL,             -- 1-based position among the chat's closes
  "kind" TEXT NOT NULL,               -- 'filed' | 'dismissed'
  "throughMessageId" TEXT NOT NULL,   -- the stretch's last message
  "throughAt" TEXT NOT NULL,          -- its time: the fallback address when it is deleted
  "title" TEXT NOT NULL DEFAULT '',
  "record" TEXT NOT NULL DEFAULT '[]', -- JSON: the confirmed items, whispers and all
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  UNIQUE ("chatId", "seq"),
  FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE
);
```

The ledger of scene closes. A stretch's start is not stored: it is the message
after the previous close's `throughMessageId`, or the chat's first message.
`record` is the all-seeing account (each item's text, message range,
witnesses, scopes and world-change fact); it is in no document store, so no
character's document tools reach it. Written only by `lib/scene-close/`
(file, dismiss, remove the latest); where each item went is in
`history_filings` by `sceneCloseId`, and its witnesses' memories carry
`memories.sceneCloseId`. Backed up and carried by a chat's `.qtap` export.

### terminal_sessions

```sql
CREATE TABLE "terminal_sessions" (
  "id" TEXT PRIMARY KEY,
  "chatId" TEXT NOT NULL,
  "label" TEXT,
  "shell" TEXT NOT NULL,
  "cwd" TEXT NOT NULL,
  "startedAt" TEXT NOT NULL,
  "exitedAt" TEXT,
  "exitCode" INTEGER,
  "transcriptPath" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "cols" INTEGER DEFAULT NULL,
  "rows" INTEGER DEFAULT NULL,
  FOREIGN KEY ("chatId") REFERENCES "chats" ("id") ON DELETE CASCADE
);

CREATE INDEX "idx_terminal_sessions_chatId" ON "terminal_sessions" ("chatId");
CREATE INDEX "idx_terminal_sessions_startedAt" ON "terminal_sessions" ("startedAt" DESC);
```

Some instances born on 2.x have the table from the generated DDL: `"id" TEXT PRIMARY KEY NOT NULL`, `"exitCode" REAL`, no foreign key. `normalize-upgraded-schema-v1` (4.20) rebuilds the table to the statement a new instance has when its columns differ, in one transaction, copying every row and stored byte (embeddings and compressed columns are never decoded).

| Column | Type | Description |
|--------|------|-------------|
| id | TEXT (UUID) | Primary key |
| chatId | TEXT (UUID) | Chat this session belongs to; cascade deletes when chat is deleted |
| label | TEXT (nullable) | Optional user-provided label for the session |
| shell | TEXT | Shell executable name (e.g., `bash`, `zsh`) |
| cwd | TEXT | Working directory when session was started |
| startedAt | TEXT (ISO 8601) | Session creation timestamp |
| exitedAt | TEXT (ISO 8601, nullable) | Session exit timestamp; `null` if session is still active |
| exitCode | INTEGER (nullable) | Process exit code; `null` if session is still active |
| transcriptPath | TEXT (nullable) | Relative path to transcript file if recorded; `null` if not recorded |
| createdAt | TEXT (ISO 8601) | Row creation timestamp |
| updatedAt | TEXT (ISO 8601) | Last update timestamp |
| cols | INTEGER (nullable) | Terminal width at spawn, updated to its final value on exit; `terminal_read` replays an exited session's transcript at this size. `null` for sessions before 4.11 (read back at 80) |
| rows | INTEGER (nullable) | Terminal height, as `cols` (`null` reads back at 24) |

Not in logical backups or `.qtap` exports, by design: a session is a live shell. A physical backup of the main database contains the rows. The transcripts under `logs/terminals/` are in neither. `chats.activeTerminalSessionId` is listed in `ID_FIELDS` with `onMissing: 'null'`, so import and a new-account restore clear it. A replace-mode restore keeps the id; when it names a session that is missing or no longer live, the Salon's terminal mode (`web/src/app/surfaces/terminal/terminal-mode.ts`) puts a chat that was in terminal mode back in normal mode and clears the id the first time the Salon opens it.

### conversation_annotations

```sql
CREATE TABLE "conversation_annotations" (
  "id" TEXT PRIMARY KEY,
  "chatId" TEXT NOT NULL,
  "messageIndex" INTEGER NOT NULL,
  "sourceMessageId" TEXT,
  "participantId" TEXT,
  "characterName" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE
);

CREATE INDEX "idx_conversation_annotations_chatId" ON "conversation_annotations"("chatId");
CREATE INDEX "idx_conversation_annotations_createdAt" ON "conversation_annotations" ("createdAt" DESC);
CREATE UNIQUE INDEX "idx_conversation_annotations_seat" ON "conversation_annotations" ("chatId", "messageIndex", "participantId") WHERE "participantId" IS NOT NULL;
CREATE UNIQUE INDEX "idx_conversation_annotations_unseated_name" ON "conversation_annotations" ("chatId", "messageIndex", "characterName") WHERE "participantId" IS NULL;
```

| Column | Type | Description |
|--------|------|-------------|
| id | TEXT (UUID) | Primary key |
| chatId | TEXT (UUID) | Chat this annotation belongs to |
| messageIndex | INTEGER | 0-based message number in rendered output |
| sourceMessageId | TEXT (UUID, nullable) | Original message UUID for resilience |
| participantId | TEXT (UUID, nullable) | The seat that wrote it (`chats.participants[].id`), since 5.0.3. A seat has one note on a message. No foreign key, and a note stays when its seat leaves the chat. `null` for a call with no seat and for an older note whose writer is not certain; such notes are one per name |
| characterName | TEXT | The name the annotation is signed with. A label only: two seats can share it |
| content | TEXT | Annotation text |
| createdAt | TEXT (ISO 8601) | Creation timestamp |
| updatedAt | TEXT (ISO 8601) | Last update timestamp |

`add-annotation-participant-id-v1` (5.0.3, #1017) added `participantId`, replaced `UNIQUE("chatId", "messageIndex", "characterName")` with the two unique indexes, and filled in the seat only where a single character had been seated in the chat when the note was written (`soleWriterSeats`, `migrations/lib/annotation-seats.ts`; a restore and a `.qtap` import do the same for the rows of their file, `lib/backup/row-repairs.ts`).

### conversation_chunks

```sql
CREATE TABLE "conversation_chunks" (
  "id" TEXT PRIMARY KEY,
  "chatId" TEXT NOT NULL,
  "interchangeIndex" INTEGER NOT NULL,
  "content" TEXT NOT NULL,
  "participantNames" TEXT DEFAULT '[]',
  "messageIds" TEXT DEFAULT '[]',
  "embedding" BLOB,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  UNIQUE("chatId", "interchangeIndex"),
  FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE
);

CREATE INDEX "idx_conversation_chunks_chatId" ON "conversation_chunks"("chatId");
```

Instances born on 2.x declared `"embedding" BLOB DEFAULT NULL` and had no foreign key on `chatId`. `normalize-upgraded-schema-v1` (4.20) rebuilds the table to the statement a new instance has when its columns differ, in one transaction, copying every row and stored byte (embeddings and compressed columns are never decoded). A chunk whose chat was deleted before the table had the foreign key is kept, and counted in the migration's log.

The chunks are the only stored form of the Scriptorium transcript: the full Markdown is rendered on demand from `chat_messages` (`lib/scriptorium/render-chat.ts`), and the chat card's Scriptorium status is derived from these rows alone (`lib/scriptorium/status.ts`). `chats.renderedMarkdown` was dropped by `drop-chat-rendered-markdown-v1`, and again by `drop-resurrected-columns-v1` (4.20, #767) on an instance where an add-column migration had put it back.

| Column | Type | Description |
|--------|------|-------------|
| id | TEXT (UUID) | Primary key |
| chatId | TEXT (UUID) | Chat this chunk belongs to |
| interchangeIndex | INTEGER | 0-based interchange number |
| content | TEXT | Rendered Markdown for this interchange |
| participantNames | TEXT (JSON array) | Names of participants in this interchange |
| messageIds | TEXT (JSON array) | Message UUIDs included in this interchange |
| content | TEXT | The rendered interchange markdown. Stored **brotli-compressed** since 4.10 (see "Compressed text BLOB format" above) — raw SQL must read it through `qt_text()`, and `LENGTH(qt_text(content))` counts characters where a bare `LENGTH()` would count blob bytes. Wholly derived: a CONVERSATION_RENDER job rebuilds it from the chat's messages |
| embedding | BLOB (nullable) | Quantized vector embedding (see "Embedding BLOB format" above; same codec as memories.embedding). Embedded from the room's view of the chunk, not from `content`: only messages with no whisper targets (`lib/scriptorium/chunk-embedding-text.ts`, #698), so a vector never encodes a whisper; a chunk with no whisper embeds `content` as it stands. NULL while an embed is pending or has failed (e.g. embedder outage), and for a chunk whose messages are all whispers (nothing for the room; its status is FAILED, "Empty input"); the startup render reconcile and the Salon open path re-enqueue the pending ones. `reembed-whisper-conversation-chunks-v1` (4.19) cleared the vectors of chunks that held a whisper so they re-embed this way. Never cleared by the stale-chat sweep (4.10+). |
| createdAt | TEXT (ISO 8601) | Creation timestamp |
| updatedAt | TEXT (ISO 8601) | Last update timestamp |

### chat_messages

```sql
CREATE TABLE "chat_messages" (
  "id" TEXT PRIMARY KEY,
  "chatId" TEXT NOT NULL,
  "type" TEXT DEFAULT 'message',             -- 'message' (a turn, a Staff line, a tool result) or 'system' (a cheap-LLM bookkeeping event: usage bubbles). 'context-summary' was a third value until 4.17; see the note below the indexes.
  "role" TEXT,
  "content" TEXT,
  "rawResponse" TEXT,
  "tokenCount" INTEGER,
  "promptTokens" INTEGER,
  "completionTokens" INTEGER,
  "swipeGroupId" TEXT,
  "swipeIndex" INTEGER,
  "attachments" TEXT DEFAULT '[]',          -- JSON array of stored-file ids: link ids (doc_mount_file_links.id). retarget-file-references-to-links-v1 (4.17) rewrote older files.id values through their aliases and content ids (doc_mount_files.id) to the content's oldest link; a disk-keyed row's id is rewritten by settleLegacyFileReferences once it is filed. An id whose bytes are gone stays and names nothing
  "debugMemoryLogs" TEXT,
  "thoughtSignature" TEXT,
  "participantId" TEXT,
  "recoveryType" TEXT,
  "context" TEXT,                            -- Legacy, always NULL: held the text of the retired 'context-summary' rows. Stays physically; not declared as compressed, not in ChatMessageRowSchema, never written or read.
  "systemEventType" TEXT,
  "description" TEXT,
  "totalTokens" INTEGER,
  "provider" TEXT,
  "modelName" TEXT,
  "estimatedCostUSD" REAL,
  "createdAt" TEXT NOT NULL,
  "renderedHtml" TEXT DEFAULT NULL,
  "dangerFlags" TEXT DEFAULT NULL,
  "targetParticipantIds" TEXT DEFAULT NULL,
  "isSilentMessage" INTEGER DEFAULT NULL,
  "isEstablishedFact" INTEGER DEFAULT NULL,   -- Deus Ex Machina: 1 on an operator USER row posted as established fact (true, known to everyone, needing no verification). Set only by recordOperatorPost; NULL everywhere else. The stored body is what was typed — the frame a model reads is applied at read time by lib/chat/established-fact.ts. The machine-delivered kind is a Host row (systemSender='host', systemKind='established-fact', participantId NULL, content = opaqueContent) and does not use this column. Added by add-established-fact-field-v1.
  "drewOnClosedFile" INTEGER DEFAULT NULL,    -- 1 on a line written in a turn after text of a file closed to embedding was given to a character, and on the Librarian's note of a Document Mode save of such a file. Set by ChatsRepository.addMessage and the job child's buffer (withClosedFileMark, lib/process/closed-file-text.ts), as part of the row's first write; NULL everywhere else, and on every row written before 5.1, which is not backfilled. Left out of embedded chat text, memories and the running summary (isLeftOutOfRoomText, lib/schemas/chat.types.ts). Carried by backups, .qtap exports and a continued chat. Added by add-drew-on-closed-file-field-v1.
  "systemSender" TEXT DEFAULT NULL,
  "hostEvent" TEXT DEFAULT NULL,
  "systemKind" TEXT DEFAULT NULL,
  "summaryAnchor" TEXT DEFAULT NULL,
  "customAnnouncer" TEXT DEFAULT NULL,
  "pendingExternalPrompt" TEXT DEFAULT NULL,
  "pendingExternalAttachments" TEXT DEFAULT NULL,  -- The Courier: JSON [{ fileId, filename, mimeType, sizeBytes, downloadUrl }]; fileId is a link id and downloadUrl `/api/v1/files/<fileId>` (both rewritten from a files.id in 4.17)
  "pendingExternalPromptFull" TEXT DEFAULT NULL,
  "pendingExternalDelivery" TEXT DEFAULT NULL,  -- The Courier: JSON { informRowIds: string[], mailAlertsOwed: { vaultId, paths: string[] } | null, stillParked?: string[] }; what a parked bundle carried and has yet to be marked delivered, and the ids of other seats' rows that were waiting for a paste when it was made (copied to chats.courierCheckpoints by the paste). Spent and cleared by resolve-external-turn; deleted with the row by cancel-external-turn. NULL when there is nothing to record. Added by add-courier-pending-delivery-field-v1 (5.0.1).
  "opaqueContent" TEXT DEFAULT NULL,
  "reasoningContent" TEXT DEFAULT NULL,
  "reasoningSegments" TEXT DEFAULT NULL,
  "carinaMeta" TEXT DEFAULT NULL,             -- Carina (inline LLM queries): JSON { answererId, question } on systemSender='carina' messages. Drives answerer-avatar resolution + "prior Carina exchanges" continuity. NULL on every non-Carina message. Added by add-carina-message-meta-v1.
  "confirmed" INTEGER DEFAULT NULL,           -- Answer confirmation: 1 = consistent/revised, 0 = affirmed a flagged answer, NULL = could-not-verify / not applicable, absent = feature off. Added by add-answer-confirmation-columns-v2.
  "confirmationChecked" INTEGER DEFAULT NULL, -- Answer confirmation: 1 when a check actually ran; distinguishes a persisted "unverified" (confirmed NULL but checked) from "never checked".
  "confirmationRevised" INTEGER DEFAULT NULL, -- Answer confirmation: shown content is a re-affirmation rewrite of the original.
  "confirmationNotes" TEXT DEFAULT NULL,      -- Answer confirmation: cheap-LLM discrepancy explanation (badge hover text).
  "confirmationOriginalContent" TEXT DEFAULT NULL, -- Answer confirmation: pre-revision text retained for the logs when confirmationRevised.
  "storytellerBid" TEXT DEFAULT NULL,         -- Storyteller mode: JSON { roundId, tier: 'simple'|'lookup'|'act'|'destroy', plan, toolsNamed } — the bid this speaking turn carried out. A swipe copies it and re-rolls under the same plan. Part of the record (export, backup); never sent to a model. NULL on every other message. Added by add-storyteller-mode-v1.
  "pascalMeta" TEXT DEFAULT NULL,             -- Pascal the Croupier (custom pseudo-tools): JSON { tool, toolTitle?, chipLabel?, definitionTier, definitionMountId, params, rollForm, notation?, raw, diceRolls?, value, state, outcomeIndex, metadataTested?, llm?, effects?, invokedBy, triggerPhrase?, callerParticipantId? } on systemSender='pascal' messages. `toolTitle` is the display title at roll time; absent on rows written before it existed, where readers fall back to `tool`. `chipLabel` is the definition's chipLabel template rendered at roll time — the per-run label the Salon chip and the bubble heading share; absent on older rows and unlabelled tools, where readers fall back to `toolTitle`, then `tool`. `metadataTested` records the keys the winning row consulted at their roll-time values. `llm` records an LLM consult when one ran: { ok, output, prompt, reason?, provider?, model?, research? } — output is the model's trimmed answer, or the author's errorMessage when the consult failed (`reason` holds the technical cause); `research` = { reach: 'chat' | 'instance', toolsExecuted } marks an answer that was researched (the definition's `llm.research`), and `prompt` stays the author's rendered prompt (the full request, with the conversation it read, is in the LLM log, type `CUSTOM_TOOL_RESEARCH`). `llm` is absent on a tool with no `llm` block and on a run that posed no consult because nothing in it would have read the answer. `effects` records the side effects the run applied, in order: [{ target, previous?, next, tier? }] — the raw target as written ('state.encounter.count' / 'metadata.lockpick'), the prior value when there was one, what was written, and (state targets only) which tier the write landed in; absent when the run declared or applied none. A wardrobe effect records one entry per change that landed, with target 'wardrobe.wear' / 'wardrobe.take_off' / 'wardrobe.clear_slot', `previous` the character's EquippedSlots before the change, and `next` = { item?: { id, title }, slot?, slotsAffected, effect: 'layered' | 'replaced' | 'removed' | 'cleared', slots } (the slots after it; `item` absent on clear_slot). An Inventory effect records one entry per object that landed, with target 'inventory.equip' / 'inventory.unequip' / 'inventory.pick_up', `previous` the character's equipped object ids before the gesture, and `next` = { item: { id, title }, created?, equipped } (the ids after it; `created` marks an instance the gesture made). A log line records one entry with target 'log' and `next` = { id, message }. A filing (a `file` effect) records one entry per document written, with target 'file.project' / 'file.character' / 'file.general' and `next` the document's published `qtap://` address (it names the store, never `self`); a filing that was skipped or failed records nothing. `invokedBy` is 'llm' (a model's `run_custom`), 'user' (the operator's popup) or 'trigger' (a trigger phrase said in the chat, with the phrase as written in `triggerPhrase`). The Salon body shows none of it — the bubble stays the author's message; this column carries the audit. The server-side roll record — authoritative, so a model cannot fudge a failure into a success (nor its recorded consequences). NULL on every non-Pascal message. `intervention` (operator intervention, 4.11) records a run the operator changed while it was held: { resolvedAt, decision: 'deal', changed: [field keys], dealt: { params, raw, diceRolls?, value, outcomeIndex, state, message, chipLabel?, toolTitle?, visibility, announcer, llm?, effects? }, reasks?, staleAnswer? } — the top-level fields stay the run as announced; absent on runs never held or let stand as rolled; operator-facing only, never read by a model-facing path. Added by add-pascal-message-meta-v1; chipLabel/effects/triggerPhrase/intervention/llm.research ride the JSON column with no migration.
  "routeTrail" TEXT DEFAULT NULL              -- Message route trail: JSON [{ profileId, profileName, provider, modelName, via, outcome, trigger?, evidence?, profileKind?, detail? }] — every profile tried for this turn, in the order tried. `via` says how the profile came to be asked ('primary' | 'retry' | 'concierge' | 'understudy' | 'tier-pick'); `outcome` is 'answered' | 'failed' (fell over on its own) | 'refused' (declined on content grounds); `trigger` is the fallback engine's failure class ('auth' | 'rate-limit' | 'network' | 'model-missing' | 'provider-error' | 'empty-response' | 'moderation-refusal'), absent on the entry that answered; `evidence` says how a refusal was established ('typed-error' — the plugin threw a moderation rejection — 'provider-code', 'finish-reason' and 'message-pattern' — the provider said so, by code, stop reason or wording — or 'inferred' from an empty body on a Concierge-flagged turn); `profileKind` is 'image' when the entry names an image profile (absent = a connection profile); `detail` is a short reason capped at 200 chars, never the full error body. The last entry always agrees with this row's provider/modelName, which stay authoritative for who answered. NULL on every message whose turn had no failure (nearly all of them — a one-entry trail would say nothing provider/modelName do not). Besides assistant turns, image-bearing rows carry an image trail when a picture was refused on the way: the TOOL row of a generate_image call and the Lantern / Aurora announcement (written by generateImageWithConciergeFailover). JSON only — no schema migration. Added by add-route-trail-message-column-v1.
);

CREATE INDEX "idx_chat_messages_chatId" ON "chat_messages" ("chatId");
CREATE INDEX "idx_chat_messages_createdAt" ON "chat_messages" ("createdAt" DESC);
CREATE INDEX "idx_chat_messages_swipeGroupId" ON "chat_messages" ("swipeGroupId");
```

`content`, `opaqueContent` and `description` are
[compressed text BLOB columns](#compressed-text-blob-format-large-text-columns).
Raw SQL that reads inside any of them must wrap it in `qt_text()`.

**History: `context-summary` rows (removed in 4.17).** Until 4.17 every
context-summary fold also wrote a `type = 'context-summary'` row holding the
summary text in `context` (then a compressed column), beside
`chats.contextSummary`, which is the copy the chat reads. Nothing read the
rows, and neither backups nor `.qtap` exports carried them.
`delete-context-summary-rows-v1` (4.17.0) deleted them; the fold no longer
writes them, and import and restore skip one found in an old file
(`isRetiredChatEventType`, `lib/schemas/chat.types.ts`). The `context` column
was left in place, empty, rather than rebuild the table that carries the FTS
triggers.

### chat_messages search index (FTS5)

Global message search (`GET /api/v1/ui/search?types=messages`) is an FTS5 index
probe, not a table scan. Created by `create-chat-message-fts-v1`; the DDL is
single-sourced in
[`lib/database/backends/sqlite/chat-message-fts.ts`](../../lib/database/backends/sqlite/chat-message-fts.ts)
and **nothing else may spell it**.

```sql
-- Stable integer identity for the index. `chat_messages` is "id" TEXT PRIMARY
-- KEY, so its rowid is IMPLICIT — VACUUM may renumber it and a table rebuild
-- certainly does, either of which would silently corrupt an index keyed on it.
-- An explicit INTEGER PRIMARY KEY is never renumbered.
CREATE TABLE "chat_messages_fts_map" (
  "ftsId"     INTEGER PRIMARY KEY,
  "messageId" TEXT NOT NULL UNIQUE
);

-- Contentless: the index stores the inverted index only and never reads the
-- base table, so it is correct no matter how `content` is encoded. An
-- external-content table would tokenize the brotli bytes.
CREATE VIRTUAL TABLE "chat_messages_fts" USING fts5(
  content,
  content='',
  contentless_delete=1,
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER "chat_messages_fts_ai" AFTER INSERT ON "chat_messages" ...;
CREATE TRIGGER "chat_messages_fts_ad" AFTER DELETE ON "chat_messages" ...;
CREATE TRIGGER "chat_messages_fts_au" AFTER UPDATE OF "content" ON "chat_messages" ...;
```

Facts that constrain anything touching this:

- **Only eligible rows are indexed** — `type='message'`,
  `role IN ('USER','ASSISTANT')`, non-null `content`, `systemSender IS NULL`,
  `customAnnouncer IS NULL` (the same judgement as `isCharacterAuthoredMessage`).
  Staff rows carry role `ASSISTANT`, so before #121 they were indexed too;
  `reindex-chat-message-fts-character-only-v1` dropped them. The search query
  re-applies the filter to the joined row. Eligibility is decided at INSERT
  time only.
- **A changed trigger definition is replaced, not skipped.**
  `ensureChatMessageFtsSchema` compares each trigger's `sqlite_master.sql` with
  the module's DDL (`staleChatMessageFtsTriggers`) and drops any that differ
  before replaying `IF NOT EXISTS`.
- **The triggers call `qt_text()`.** A connection that opens without the
  function fails any write to `chat_messages` with "no such function" — a loud
  failure instead of silent index drift.
- **The update trigger compares DECODED TEXT**, so `compress-chat-message-text-v1`
  re-encodes 140k rows without retokenizing one index entry. No migration needs
  to drop these triggers.
- **A table rebuild of `chat_messages` drops the triggers silently.**
  `reconcileChatMessageFts()` (`lib/startup/reconcile-chat-message-fts.ts`)
  replays the `IF NOT EXISTS` DDL every boot and rebuilds when the map count
  disagrees with the eligible-row count.
- **`'rebuild'` is refused on a contentless table**, so a rebuild is a
  `DELETE FROM` on both tables followed by a batched re-insert
  (`rebuildChatMessageFtsIndex`).
- Contentless also means `snippet()` / `highlight()` are unavailable; the
  search route builds snippets in JavaScript.

### chat_settings — REMOVED in 4.18

The instance-wide preferences were one row per user in this table (`id`, `userId`, timestamps, `UNIQUE("userId")`, the 37 setting columns and two deprecated ones, `uncensoredImageDescriptionProfileId` and `dangerousContentSettings`; indexes `idx_chat_settings_createdAt` and `idx_chat_settings_userId`). `fold-chat-settings-into-instance-settings-v1` (4.17) copied the single user's row (newest valid, else the newest repaired field by field; rows for retired user ids never read) into the 25 preference keys listed under `instance_settings` below, with `ON CONFLICT DO NOTHING`, and the table stayed one release, frozen. `drop-chat-settings-table-v1` (4.18.0) dropped it and its two indexes. Before the drop, in the same transaction, it runs the fold's writes when the ledger does not record the fold, so an instance that skips 4.17 folds and drops at one start-up and a row is never dropped unfolded; rows under other user ids are dropped unread. `ChatSettingsRepository` and `migrateUserId`'s move of the table went with it. `sqlite-initial-schema-v1` still creates the table on a new instance, and the drop removes it at the same start-up. Backups stopped writing the table in 4.17 (`backupFormat` 5); restore still reads `data/chat-settings.json` from format 1–4 archives and folds it into keys, through `LegacyChatSettingsRowSchema` and `pickInstanceRow` (`lib/instance-settings/legacy-row.ts`), which keep the row's shape. Every memory column had already moved to `instance_settings` in 4.4 and 4.10 (`move-memory-maintenance-settings-v1` dropped the last three).

### text_replacement_rules

Global list (no `userId` — single-user model) of literal `from → to` text replacements applied on word boundaries by the Lexical `TextReplacementPlugin`. The master switch is the `textReplacementsEnabled` field of the `composer` instance setting (a `chat_settings` column until the 4.17 fold); this table holds the rules themselves.

```sql
CREATE TABLE "text_replacement_rules" (
  "id" TEXT PRIMARY KEY,
  "fromText" TEXT NOT NULL,                       -- literal trigger; whole-word match only (no leading/trailing whitespace enforced by the API)
  "toText" TEXT NOT NULL,                         -- replacement output (verbatim)
  "caseSensitive" INTEGER NOT NULL DEFAULT 0,     -- 0 = case-insensitive lookup; 1 = exact-case lookup
  "enabled" INTEGER NOT NULL DEFAULT 1,           -- 0 = rule skipped at compile time
  "sortOrder" INTEGER NOT NULL DEFAULT 0,         -- UI presentation order; does NOT affect match priority
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_text_replacement_rules_enabled" ON "text_replacement_rules" ("enabled");
CREATE INDEX "idx_text_replacement_rules_sortOrder" ON "text_replacement_rules" ("sortOrder");
```

Match priority is *not* keyed off `sortOrder`. The renderer compiles enabled rows into two maps — `caseSensitive` and `caseInsensitive` (keyed on `fromText.toLowerCase()`) — and looks them up in that order. A `(fromText, caseSensitive)` collision is rejected at the API with 409.

Participates in **backup/restore** (since 4.6) as `data/text-replacement-rules.json` — an optional array, so it did not bump `backupFormat`. Replace-mode restore clears the table by the wipe plan (`lib/backup/restore/wipe-plan.ts`); new-account restore inserts each row and skips `(fromText, caseSensitive)` collisions. Excluded from `.qtap` export/import on purpose: it is global config with no `userId`, the same class as `instance_settings`.

### connection_profiles

```sql
CREATE TABLE "connection_profiles" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,  -- legacy: filled with the single user's id at insert, never read
  "name" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "apiKeyId" TEXT,
  "baseUrl" TEXT,
  "modelName" TEXT NOT NULL,
  "parameters" TEXT DEFAULT '{}',
  -- At most one row per userId has isDefault = 1, in each of the three
  -- profile tables (connection, image, embedding). No index enforces it: a
  -- default is made only by the repository's makeDefault, one UPDATE that sets
  -- the chosen row and clears the others, imports and Import as New Data
  -- restores always write 0 (an overwrite import leaves the flag alone), and
  -- repair-duplicate-default-profiles-v1 cleared older doubles (#512).
  "isDefault" INTEGER DEFAULT 0,
  "isCheap" INTEGER DEFAULT 0,
  "allowWebSearch" INTEGER DEFAULT 0,
  "useNativeWebSearch" INTEGER DEFAULT 0,
  "tags" TEXT DEFAULT '[]',
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "isDangerousCompatible" INTEGER DEFAULT 0,
  "allowToolUse" INTEGER DEFAULT 1,
  "sortIndex" INTEGER DEFAULT 0,
  -- The model's SIZE class (context window and output limit), by name. Not a
  -- measure of how capable the model is: that is "capability", below.
  "modelClass" TEXT DEFAULT NULL,
  "maxContext" INTEGER DEFAULT NULL,
  "maxTokens" INTEGER DEFAULT NULL,
  "supportsImageUpload" INTEGER DEFAULT 0,
  "transport" TEXT NOT NULL DEFAULT 'api',
  "courierDeltaMode" INTEGER DEFAULT 1,
  "pseudoToolMode" TEXT DEFAULT 'auto',
  -- Multi-character turn anchor. 1 = prefill an assistant "[Name]" message;
  -- 0 = append a prose instruction to the system prompt instead. NULL means
  -- never chosen (rows older than the migration, or imported from a pre-4.9
  -- bundle) and resolves to DEFAULT_MULTI_CHARACTER_PREFILL — off — since
  -- 4.16 (before, on for every model but Claude and thinking turns). The
  -- create route writes false when the client sends nothing. Read it only through
  -- profileUsesNamePrefill() (lib/llm/multi-character-prefill.ts).
  "multiCharacterPrefill" INTEGER DEFAULT 1,
  -- The understudy: another connection_profiles.id to try when a call through
  -- this profile fails outright (auth, rate limit, network, missing model,
  -- 5xx, empty response, moderation refusal). NULL = none named. Deliberately
  -- NOT a foreign key: the reference is nulled by the repository delete path,
  -- and buildFallbackChain() drops a target that has since vanished or turned
  -- Courier anyway. Chains never recurse — the understudy's own understudy is
  -- not followed, which is what makes an A->B, B->A cycle harmless.
  "fallbackProfileId" TEXT,
  -- Whether, once both this profile and its named understudy have failed,
  -- Quilltap may draft ONE further candidate at least as capable (by
  -- "capability"; by modelClass when either side states none), never one
  -- marked isCheap for a profile that is not. Off by default (an auto-pick
  -- spends money at a provider the user did not choose for this call). See
  -- lib/llm/fallback/tier-picker.ts and lib/llm/model-capability.ts.
  "allowTierFallback" INTEGER DEFAULT 0,
  -- The most images sent to this profile in one request (vision input). Some
  -- models refuse a request carrying more than four. A Salon turn keeps the
  -- newest and describes the rest in text. Read it only through
  -- resolveMaxImagesPerRequest() (lib/llm/connection-profile-utils.ts).
  "maxImagesPerRequest" INTEGER DEFAULT 4,
  -- How many turns (assistant messages after it) a tool result is sent to
  -- this profile in full before its body becomes a one-line stub in the
  -- history. 0 = never elide. Eliding rewrites the history part-way up, which
  -- re-writes a provider prompt cache from that point. Read it only through
  -- resolveToolResultVerbatimTurns() (lib/llm/connection-profile-utils.ts).
  "toolResultVerbatimTurns" INTEGER DEFAULT 3,
  -- Usage ledgers (4.14.2, split-profile-usage-counters-v1), replacing the
  -- old totalTokens / totalPromptTokens / totalCompletionTokens /
  -- messageCount. One call = one provider request, failed ones included.
  -- "chat" is a conversation's own answers (llm_logs types CHAT_MESSAGE and
  -- TOOL_CONTINUATION); "automatic" is everything else. Prompt tokens are the
  -- uncached input; cache reads and writes are counted apart, so the four
  -- token figures never overlap. Written only by accountLLMCall
  -- (lib/services/usage-accounting.service.ts) via $inc. Field list: PROFILE_USAGE_COUNTER_FIELDS
  -- (lib/llm/profile-usage.ts).
  "chatCallCount" INTEGER DEFAULT 0,
  "chatPromptTokens" INTEGER DEFAULT 0,
  "chatCompletionTokens" INTEGER DEFAULT 0,
  "chatCacheReadTokens" INTEGER DEFAULT 0,
  "chatCacheWriteTokens" INTEGER DEFAULT 0,
  "automaticCallCount" INTEGER DEFAULT 0,
  "automaticPromptTokens" INTEGER DEFAULT 0,
  "automaticCompletionTokens" INTEGER DEFAULT 0,
  "automaticCacheReadTokens" INTEGER DEFAULT 0,
  "automaticCacheWriteTokens" INTEGER DEFAULT 0,
  -- How capable the model is: 'light', 'workhorse' or 'flagship'. NULL = not
  -- stated. Set by the operator or suggested by Auto-Configure; nothing
  -- derives it. Fallback's stand-in pick compares it (#776). Compared only
  -- through lib/llm/model-capability.ts.
  "capability" TEXT DEFAULT NULL,
  -- Where modelClass came from: 'derived' from the model's limits
  -- (Auto-Configure, or add-profile-capability-fields-v1 for a class that
  -- matched its own limits) or 'chosen' by the operator. NULL = unknown, or
  -- no class. Only a derived class may be re-derived when the class table
  -- changes. Written through settleModelClassSource()
  -- (lib/llm/model-classes.ts).
  "modelClassSource" TEXT DEFAULT NULL
);

CREATE INDEX "idx_connection_profiles_createdAt" ON "connection_profiles" ("createdAt" DESC);
CREATE INDEX "idx_connection_profiles_provider" ON "connection_profiles" ("provider");
CREATE INDEX "idx_connection_profiles_userId" ON "connection_profiles" ("userId");

-- Profile names are unique per user, case-insensitive and whitespace-trimmed.
-- The expression mirrors normalizeProfileName() in lib/profiles/names.ts.
-- Added by add-connection-profile-unique-name-index-v1 (which de-dups first).
CREATE UNIQUE INDEX "idx_connection_profiles_userId_name" ON "connection_profiles" ("userId", lower(trim("name")));
```

### projects

As of the project-store cutover (`cutover-projects-to-store-v1`), the `projects`
row is slim: only `id`, `name`, `officialMountPointId`, and the timestamps are
columns. Everything else lives in the project's **official document store**
(the mount point `officialMountPointId` points at) as top-level files:

| Former column(s) | Store file | Format |
| --- | --- | --- |
| `description` | `description.md` | Markdown body |
| `instructions` | `instructions.md` | Markdown body |
| `state` | `state.json` | the JSON object |
| `allowAnyCharacter`, `characterRoster`, `color`, `icon`, `iconSvg` (4.19, the icon's SVG glyph: sanitised on write by `sanitizeGlyphSvg`, at most 16 KB, read as absent when over), `defaultDisabledTools`, `defaultDisabledToolGroups`, `defaultAgentModeEnabled`, `defaultAvatarGenerationEnabled`, `defaultImageProfileId`, `defaultRoleplayTemplateId`, `defaultAlertCharactersOfLanternImages`, `answerConfirmationOverride`, `brahmaConnectionProfileId` (4.12, inline `@Brahma` profile override), `webSearchProviderName` (4.16, the `search_web` provider for the project's chats), `staticBackgroundImageId`, `storyBackgroundImageId`, `backgroundDisplayMode` | `properties.json` | one flat JSON object |

The repository (`projects.repository.ts`) overlays these files on read
(`applyProjectStoreOverlay`) and routes them back to the store on write, so the
hydrated `Project` object is unchanged for callers. `userId` was dropped
entirely — projects are global to the instance (single-user-per-instance).
`storyBackgroundsEnabled`, which nothing read, left `properties.json` in 4.17:
a file that still has the key parses without it, and the key goes at the
file's next write. No migration.

```sql
CREATE TABLE "projects" (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL,
  "officialMountPointId" TEXT DEFAULT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_projects_createdAt" ON "projects" ("createdAt" DESC);
```

### groups

A **Group** is a cross-section of *characters* (parallel to how a Project is a
cross-section of files/chats). Like `projects`, the `groups` row is slim: only
`id`, `name`, `officialMountPointId`, and the timestamps are columns. Everything
else lives in the group's **official document store** (the mount point
`officialMountPointId` points at) as top-level files:

| Hydrated field(s) | Store file | Format |
| --- | --- | --- |
| `description` | `description.md` | Markdown body |
| `instructions` | `instructions.md` | Markdown body |
| `state` | `state.json` | the JSON object |
| `color`, `icon`, `iconSvg` (4.19, the icon's SVG glyph, as for projects) | `properties.json` | one flat JSON object |

The repository (`groups.repository.ts`) overlays these files on read
(`applyGroupStoreOverlay`) and routes them back to the store on write, so the
hydrated `Group` object is unchanged for callers. The official store also holds a
`Scenarios/` folder and a `Knowledge/` folder. Group membership and *additional
linked* stores live in the mount-index database (`group_character_members` and
`group_doc_mount_links`).

```sql
CREATE TABLE "groups" (
  "id" TEXT PRIMARY KEY,
  "name" TEXT NOT NULL,
  "officialMountPointId" TEXT DEFAULT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_groups_name" ON "groups" ("name");
```

### files (retired in 4.19)

Dropped by `drop-files-table-v1` (4.19, refactor 4.17 file identity, Phase 11). Until 4.17 every stored file had a row here (`id`, `sha256`, `originalFilename`, `mimeType`, `size`, `width` / `height`, `isPlainText`, `linkedTo`, `source`, `category`, the generation record, `generationKey`, `generationModeration`, `description`, `tags`, `projectId`, `folderPath`, `storageKey` — `mount-blob:<mountPointId>:<blobId>` for a file in a store, else a key under `files/` — `fileStatus`, `mountLinkId`). From 4.18 a stored file is its document-store link (`doc_mount_file_links`), the link's `doc_mount_link_meta` row and its `doc_mount_link_subjects`; a retired `files.id` quoted in text reaches its link through `doc_mount_link_aliases`; an archived character's bundle is described by its `bundle.json` sidecar (below). No code outside `migrations/` names the table (`__tests__/unit/lib/files/files-table-retired.test.ts`); the row's shape is kept only as `LegacyFileRowSchema` (`lib/files/legacy-file-row.ts`), for restoring a backup made before 4.19 and for the start-up filing on an instance not yet past the drop (`migrations/lib/legacy-file-rows.ts` reads the table until then).

**How the rows left.** `move-file-row-facts-onto-links-v1` (4.19) moved the three facts a row still held onto its link (`planFileRowFacts`, `lib/files/file-row-facts.ts`): `description` → the link's caption where it had none; `projectId` → a subject of the link (the project's id; `findProjectFileStats` and the project chat upload's dedupe read it); for a link Quilltap re-filed under Uploads `recovered/`, `restored/` or `imported/`, the row's `folderPath` → the meta's `refiledFromFolder` (`filedFolderPaths` reads it). Rows are read leniently (each column as held, so a row the strict schema refuses still moves), and each row whose facts moved is marked with a column the migration adds, `files.factsMovedAt`, so no later pass moves them again (the start-up filing marks the rows it files; a caption or project a user takes off afterwards stays off). It also wrote each `ARCHIVE` row's bundle sidecar, and carried each row of an archived character's vault that no live link holds (the archive prune took its link) into that bundle's sidecar as `legacyFileRows`, so the rehydrate can still match it after the drop. The rest of a row already had a home (§5.5 of the spec; the descriptive fields were copied beside the link by `copy-file-metadata-beside-links-v1`, 4.18). `drop-files-table-v1` then drops the table once every row is accounted for: a linked row always (its facts move once; the drop's own last pass moves any not yet marked); an `ARCHIVE` row once its bundle has a sidecar or its bytes are gone; an archived vault's unlinked row once it is carried in its bundle's sidecar or the bundle's bytes are gone; a disk-keyed row with no link once its bytes are gone or the boot step `settleLegacyFileReferences` has finished (`fileReferenceRetarget: "done"`, so nothing references it and its bytes are left for the Files page's stray-file tool), except that one whose bytes a 4.4 sweep archived (#721) waits until that step has also recorded its archive pass (`fileReferenceSweepArchive: "done"`); `BACKUP` rows, other `mount-blob:` rows with no live link and rows with no key always; but no `mount-blob:` row while the mount-index database is missing. Until then it answers "not yet" (`skipMeansNotYet`) and the start-up log names the count and the reasons. Its run repeats the facts pass, writes an alias for each row whose recorded `mountLinkId` is not live (a link a rehydrate brings back at its preserved id), counts again, and drops. The rows are not snapshotted. A replace-mode restore and Delete All Data on an instance whose drop is still waiting clear the table's rows but its `ARCHIVE` rows (`clearLegacyFileRows`, `migrations/lib/legacy-file-rows.ts`).

**Archive bundles.** `files/<archiveFileId>/character-archive.qtap`, the encrypted bundle, with `files/<archiveFileId>/bundle.json` beside it: `{ id, sha256 (of the plaintext bundle), size (encrypted bytes), originalFilename, mimeType, createdAt, updatedAt }` (`ArchiveBundleSidecarSchema`, `lib/characters/archive-bundles.ts`, the one module that names those paths). An archived character's bundle may also carry `legacyFileRows` (above), which the rehydrate's re-address (`readdressRehydratedVault`) reads to plan those rows' aliases, meta and facts. Written by the archive service, rewritten by the passphrase re-encryption (`archive-reencrypt.ts`, new `size` and `updatedAt`) and the rehydrate's digest repair, listed by `GET /api/v1/files?category=ARCHIVE`, read by the CLI (`characters archives`, the offline export) and carried by backups as two files under `files/<id>/`. `characters.archiveFileId` is the bundle's id.

**Stored-file references re-addressed to link ids (4.17, refactor Phase 4).** Before 4.17 several columns held a `files.id` where they now hold a link id (`characters.defaultImageId`, `characters.avatarOverrides[].imageId`, `chats.characterAvatars{}.imageId`, `chats.storyBackgroundImageId`, `chat_avatar_timeline.imageId`, `chat_messages.attachments[]`, `chat_messages.pendingExternalAttachments[].fileId`, the disguise ledger's `snapshot.portraitImageId`, a project's `storyBackgroundImageId` / `staticBackgroundImageId` in its `properties.json`, and `imageFileId` on Wardrobe, Inventory, Atlas and Disguises items). `retarget-file-references-to-links-v1` gives every `mount-blob:` row an alias in `doc_mount_link_aliases` (its recorded `mountLinkId`, else a one-to-one match by store, content, name and time) and rewrites the main database's columns through those aliases, in JS, one table per transaction; it also turns a content id in `attachments` into the content's oldest link, nulls `characters.archivedAvatarFileId`, and deletes each of those ids' thumbnail `files` row unless another holder names it (the bytes on disk become a stray). The migration is `resumable`. The boot step `settleLegacyFileReferences` (`lib/startup/settle-legacy-file-references.ts`) waits until the migration is in `migrations_state`, then files each disk-keyed row (not `ARCHIVE`, not `BACKUP`; a stray — `isLoose`, in the same module — only when a stored reference names it) into its project's store when that store takes uploads and the row's folder is a valid store path, else Quilltap Uploads `recovered/`. When the target store already holds the same bytes (by SHA-256, as read or as the store would transcode them; never by name) it aliases that link instead of writing. It records the alias (in 4.17 and 4.18 it also pointed the row at the store's copy; from 4.19 it reads the rows through `migrations/lib/legacy-file-rows.ts`, never writes one, and gives the link the row's meta and its caption, project subject and re-filed folder); the loose original stays on disk, where the Files page's stray-file tool finds it as a copy of stored bytes. It then rewrites the main database again and the store-held references through `repos.projects.update` and each item family's `vault-writes.ts`, and records `instance_settings['fileReferenceRetarget'] = "done"` after a pass with no failure a retry could cure (a row whose bytes are gone does not hold it open). Not rewritten: `files.linkedTo` (subject ids, Step B), `characters.archiveFileId` (an archive bundle), ids in message prose and old tool results (they resolve through the aliases), a reference whose bytes are gone (it already named nothing), and item pictures in an archived character's vault (a tombstone). The migration changes no `files` row.

**Only link ids from Phase 5 (4.17).** Every column above holds a link id and nothing else: the resolver no longer reads a `files.id` from a stored reference (an id that is one names nothing, and is left out of what is shown and sent), every reference write refuses an id that names no link (`assertLinkId`), and `ID_FIELDS` targets these columns at `docMountFileLink`. A restore of a backup made before the rewrite, or an import of an older `.qtap` bundle, re-addresses the `files.id`s it brings (restore's file fold, `foldLegacyFileRows`, applied by `applyRestoredFileFold`; `idMaps.storedFiles`), so no path writes one back.

### folders — REMOVED in 4.17

The legacy file-tree table (`id`, `userId`, `path`, `name`, `parentFolderId`, `projectId`, timestamps) was dropped in 4.17.0 by `drop-legacy-folders-table-v1`, with its indexes, among them the `(userId, COALESCE(projectId, ''), path)` unique index that `collapse-duplicate-folders-v1` added in 4.9.0 (bug 114). By then nothing read it: the `/api/v1/files/folders` routes went with the legacy file browser in 4.12, and the Files page browses the Quilltap Uploads store, whose folders are `doc_mount_folders` rows. Its last two writers (the `files/` watcher on a directory arriving and the story-background job) and `FoldersRepository` went with it. A file's folder is its own `files.folderPath`. Exports no longer write `folder` records and backups no longer write `data/folders.json`; import and restore accept both in older files and ignore them. `sqlite-initial-schema-v1` still creates the table on a new instance, and the drop migration removes it at the same start-up.

### help_docs

Stores help documentation synced from the `help/` directory on disk. Unlike the old pre-built MessagePack bundle, help docs are now stored in the database and embedded at runtime using the user's chosen embedding profile, allowing the embedding model to be swapped system-wide. Introduced in v2.15.0 (migration: `create-help-docs-table-v1`).

```sql
CREATE TABLE "help_docs" (
  "id" TEXT PRIMARY KEY,
  "title" TEXT NOT NULL,
  "path" TEXT NOT NULL UNIQUE,
  "url" TEXT NOT NULL DEFAULT '',
  "content" TEXT NOT NULL,
  "contentHash" TEXT NOT NULL,
  "embedding" BLOB,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_help_docs_path" ON "help_docs" ("path");
CREATE INDEX "idx_help_docs_url" ON "help_docs" ("url");
```

| Column | Type | Description |
|--------|------|-------------|
| id | TEXT (UUID) | Primary key |
| title | TEXT | Document title (from first H1 or filename) |
| path | TEXT | Relative path to Markdown file (e.g., `help/aurora.md`). Unique constraint. |
| url | TEXT | URL route this doc is associated with (e.g., `/aurora`, `/settings?tab=chat`) |
| content | TEXT | Full document content with frontmatter stripped |
| contentHash | TEXT | SHA-256 hash of raw file content, used for change detection during sync |
| embedding | BLOB (nullable) | Quantized embedding vector (see "Embedding BLOB format"), generated at runtime using user's embedding profile. Whole-document granularity — the coarse signal; see `help_doc_chunks` for section granularity. Never an embedding of the whole text: it is the normalised mean of the document's section vectors (`averageEmbeddings`), so a page longer than the provider's input ceiling still gets one (bug 168) |
| createdAt | TEXT (ISO 8601) | Creation timestamp |
| updatedAt | TEXT (ISO 8601) | Last update timestamp |

### help_doc_chunks

Section-level slices of each help document, one row per chunk, so semantic search can match a *section* rather than only a whole page. A whole-document vector for a long, topically broad page (a settings page can cover a dozen subsystems) is a smear that matches any specific question only weakly. Sections are also the only help text ever sent to an embedding provider — the parent's vector is their average — and `__tests__/unit/lib/help/help-doc-size.test.ts` holds each one's embedding text to `HELP_SECTION_EMBEDDING_MAX_TOKENS`. Rows are rebuilt from disk by the help-doc sync whenever a document's content hash changes, and their embeddings are filled by the same `HELP_DOC` background job that embeds the parent document — so a chunk can never carry a dimension its parent doesn't. Introduced in v4.9.0 (migration: `create-help-doc-chunks-table-v1`).

```sql
CREATE TABLE "help_doc_chunks" (
  "id" TEXT PRIMARY KEY,
  "docId" TEXT NOT NULL,
  "chunkIndex" INTEGER NOT NULL,
  "heading" TEXT,
  "content" TEXT NOT NULL,
  "embedding" BLOB,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  UNIQUE("docId", "chunkIndex"),
  FOREIGN KEY ("docId") REFERENCES "help_docs"("id") ON DELETE CASCADE
);

CREATE INDEX "idx_help_doc_chunks_docId" ON "help_doc_chunks" ("docId");
```

| Column | Type | Description |
|--------|------|-------------|
| id | TEXT (UUID) | Primary key |
| docId | TEXT (UUID) | Owning `help_docs` row; cascade-deleted with it |
| chunkIndex | INTEGER | 0-based position within the document |
| heading | TEXT (nullable) | Nearest Markdown heading above the chunk, used as context when embedding and shown with a search hit |
| content | TEXT | The chunk text; consecutive chunks overlap by design |
| embedding | BLOB (nullable) | Quantized embedding vector (see "Embedding BLOB format"). NULL between a content change and the next `HELP_DOC` embedding job |
| createdAt | TEXT (ISO 8601) | Creation timestamp |
| updatedAt | TEXT (ISO 8601) | Last update timestamp |

### memories

```sql
CREATE TABLE "memories" (
  "id" TEXT PRIMARY KEY,
  "characterId" TEXT NOT NULL,
  "aboutCharacterId" TEXT,
  "chatId" TEXT,
  "projectId" TEXT,
  "content" TEXT NOT NULL,
  "summary" TEXT NOT NULL,
  "keywords" TEXT DEFAULT '[]',
  "tags" TEXT DEFAULT '[]',
  "importance" REAL DEFAULT 0.5,
  "embedding" BLOB,
  "source" TEXT DEFAULT 'MANUAL',
  "sourceMessageId" TEXT,
  "sceneCloseId" TEXT,              -- the scene close that wrote it (4.19)
  "lastAccessedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "reinforcementCount" INTEGER DEFAULT 1,
  "lastReinforcedAt" TEXT DEFAULT NULL,
  "relatedMemoryIds" TEXT DEFAULT '[]',  -- JSON ids; two-way between a holder's own rows (both sides written). One-way links left by pre-4.13 consolidation were given their other side by symmetrize-memory-links-v1 (4.13).
  "reinforcedImportance" REAL DEFAULT 0.5,
  "witnessedContext" TEXT DEFAULT NULL,  -- added in 4.6 (add-autonomous-rooms-fields-v1): 'user_present' | 'autonomous_room' | 'manual'. NULL on legacy rows.
  "occurredAt" TEXT DEFAULT NULL,        -- added in 4.9 (add-episodic-memory-fields-v1): ISO wall-clock EVENT time (vs createdAt, the write clock). Backfilled from the source message's createdAt, else the memory's own createdAt; where that backfill wrongly fell back to createdAt for a memory whose source message exists (#739), repair-memory-occurred-at-from-source-v1 (4.20) re-derives it from the message. Resolved dates are local window starts on the instance memory calendar; legacy UTC-midnight values were re-stamped at local midnight of the same date in 4.10 (rezone-legacy-memory-occurred-at-v1).
  "narrativeTime" TEXT DEFAULT NULL,     -- added in 4.9: free-text in-story time for fictional-timeline chats ("the third night at sea")
  "entities" TEXT DEFAULT '[]',          -- added in 4.9: JSON string[] of the episode's proper nouns (places, people, named things)
  "kind" TEXT DEFAULT 'semantic',        -- added in 4.9: 'semantic' (standing fact) | 'episodic' (specific dated occurrence)
  "tier" TEXT DEFAULT 'hot',             -- added in 4.10 (add-memory-tiers-v1): 'hot' | 'cold'. Cold = consolidated member or cap-pressure demotion; hidden from ordinary recall, still read by the gate, search tool, UI and CLI
  "supersededById" TEXT DEFAULT NULL,    -- added in 4.10: id of the row that replaced this cold row — the CONSOLIDATED digest that folded it in (and lists it in consolidatedFrom), or, for the older side of a contradiction, the row carrying the newer fact (no consolidatedFrom entry). Admission redirects only in the first case (4.13).
  "supersededAt" TEXT DEFAULT NULL,      -- added in 4.10 (add-memory-superseded-at-v1): when the row went cold under its digest; set/cleared with supersededById. Cold retention ages by it, not updatedAt (bug 225). Backfilled from updatedAt for rows already superseded
  "consolidatedFrom" TEXT DEFAULT '[]',  -- added in 4.10: on a digest, JSON string[] of the member memory ids it folds
  "consolidatedAt" TEXT DEFAULT NULL,    -- added in 4.10: last time the consolidator considered this row
  "keystone" INTEGER NOT NULL DEFAULT 0  -- added in 4.11 (add-memory-keystone-v1): 1 = operator-marked standing fact. Always in the frozen archive (full text) when its subject is present, the holder, or in the inner circle; never folded, consolidated, demoted, footnoted or cascade-retired. At most 5 hot per (characterId, subject), enforced by updateMemory / the manual create route
);

CREATE INDEX "idx_memories_characterId" ON "memories" ("characterId");
CREATE INDEX "idx_memories_chatId" ON "memories" ("chatId");
CREATE INDEX "idx_memories_createdAt" ON "memories" ("createdAt" DESC);
CREATE INDEX "idx_memories_occurredAt" ON "memories" ("occurredAt" DESC);  -- added in 4.9 (episodic spine)
CREATE INDEX "idx_memories_projectId" ON "memories" ("projectId");
CREATE INDEX "idx_memories_reinforcedImportance" ON "memories" ("reinforcedImportance" DESC);
CREATE INDEX "idx_memories_character_tier" ON "memories" ("characterId", "tier");  -- added in 4.10 (add-memory-tiers-v1)
CREATE INDEX "idx_memories_supersededById" ON "memories" ("supersededById") WHERE "supersededById" IS NOT NULL;  -- added in 4.10 (add-memories-superseded-by-index-v1): the delete chokepoint's "members of a deleted digest" lookup
CREATE INDEX "idx_memories_keystone" ON "memories" ("characterId", "aboutCharacterId") WHERE "keystone" = 1;  -- added in 4.11 (add-memory-keystone-v1): the frozen archive's keystone reads (findKeystones / countKeystones)
CREATE INDEX "idx_memories_sceneCloseId" ON "memories" ("sceneCloseId");  -- added in 4.19 (add-history-and-scene-close-tables-v1): a close's memories, retired when the close is removed
```

Instances born on 2.x declared `"embedding" TEXT`, which holds the same BLOBs. `normalize-upgraded-schema-v1` (4.20) rebuilds the table to the statement a new instance has when its columns differ, in one transaction, copying every row and stored byte (embeddings and compressed columns are never decoded).

`sceneCloseId` (4.19): the `chat_scene_closes` row whose `scene-close` pass admitted this memory. The memories of one close share it and are siblings (none is linked as a fragment of another); recall prints it as the handle `read_conversation` takes as `scene`. Removing the close retires them (`retireMemories`, reason `scene-close-removed`).

`aboutCharacterId` semantics: the character the memory is *about*. Three buckets are valid:

- `aboutCharacterId === characterId` — self-referential memory (the holder's own knowledge of themselves; produced by the `self-turn` extraction pass, `lib/memory/extraction/passes/self-turn.ts`).
- `aboutCharacterId !== characterId` — inter-character memory (the holder remembers something about another character — including a user-controlled persona, in which case `characters.controlledBy === 'user'` for the about-target).
- `aboutCharacterId IS NULL` — legacy / ambiguous. New auto-extracted memories should not produce nulls; the `align-about-character-id-v1` migration (v4.4.0) backfilled existing nulls per the name-presence rule.

Admission (`admitCandidate`, `lib/memory/admission/`, the chokepoint for AUTO writes) applies a name-presence safety net before insert: when `aboutCharacterId` differs from the holder, the about-character's `name + aliases` (plus `user` / `the user` for `controlledBy: 'user'` characters) must appear in `summary + content`; otherwise `aboutCharacterId` is collapsed to the holder. Manual memories bypass the safety net.

Tiers (4.10+): `tier` is `'hot'` (default; eligible for recall) or `'cold'`. A `source = 'CONSOLIDATED'` row is a digest; its `consolidatedFrom` lists the member ids, and each member is `tier = 'cold'` with `supersededById` pointing back at the digest. A cold row with no `supersededById` was demoted by cap pressure. `supersededAt` records when a member went cold under its digest (stamped and cleared by `updateTierBulk` alongside `supersededById`); `coldRetentionDays` ages superseded rows by it rather than by `updatedAt`, which every link rewrite resets. Deleting a memory through the chokepoint (`retireMemories`, `lib/memory/retire.ts`) scrubs it from every row's `relatedMemoryIds` and surviving digests' `consolidatedFrom`, and cuts `supersededById` (and `supersededAt`) on the surviving members of a deleted digest, which become cap-demoted cold rows; a digest whose `consolidatedFrom` the deletion empties is retired with its last member (except by retention). `embedding` and `tier` are the memory index (4.10, Phase B): written only through `memoryIndex` (`lib/memory/index-store/`), and the in-process search cache loads `id, embedding, tier` from here. Export bundles and backups carry all five columns; rows from before tiers read as hot / null / `[]`, and restore/import remap `supersededById` and `consolidatedFrom` with the memory ids (as `relatedMemoryIds`).

### prompt_templates

```sql
CREATE TABLE "prompt_templates" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT,  -- legacy, never read: NULL for built-ins and for user templates created from 4.17
  "name" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "description" TEXT,
  "isBuiltIn" INTEGER DEFAULT 0,
  "category" TEXT,
  "modelHint" TEXT,
  "tags" TEXT DEFAULT '[]',
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_prompt_templates_createdAt" ON "prompt_templates" ("createdAt" DESC);
CREATE INDEX "idx_prompt_templates_userId" ON "prompt_templates" ("userId");
```

### roleplay_templates

```sql
CREATE TABLE "roleplay_templates" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT,  -- legacy, never read: NULL for built-ins and for user templates created from 4.17
  "name" TEXT NOT NULL,
  "description" TEXT,
  "systemPrompt" TEXT NOT NULL,
  "isBuiltIn" INTEGER DEFAULT 0,
  "tags" TEXT DEFAULT '[]',
  "delimiters" TEXT DEFAULT '[]',
  "renderingPatterns" TEXT DEFAULT '[]',
  "dialogueDetection" TEXT,
  "narrationDelimiters" TEXT DEFAULT '"*"',
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "unmarkedStyle" TEXT,
  "markdownAsterisks" INTEGER DEFAULT 1
);

CREATE INDEX "idx_roleplay_templates_createdAt" ON "roleplay_templates" ("createdAt" DESC);
CREATE INDEX "idx_roleplay_templates_userId" ON "roleplay_templates" ("userId");
```

> **Built-in ids (since `rekey-built-in-roleplay-templates-v1`, 4.13):** a row with
> `isBuiltIn = 1` has the fixed id `builtInRoleplayTemplateId(name)` — a UUIDv5 of its
> name in a fixed namespace (`lib/roleplay-templates/built-in-ids.ts`) — the same on
> every instance, so restored and imported pointers resolve. The migration re-keyed
> older rows and `characters.defaultRoleplayTemplateId`, `chats.roleplayTemplateId`,
> `chats.participants[].roleplayTemplateId` and `chat_settings.defaultRoleplayTemplateId`;
> projects' pointers (in `properties.json`) are re-keyed at boot from the
> `instance_settings` key `builtInRoleplayTemplateRekeys`, which is then deleted.

> **`delimiters` JSON shape (since `rp-delimiter-kinds-v1`):** each entry is a
> discriminated union on `kind`: `{ kind: 'wrap', name, buttonName, delimiters, style }`
> (string or `[open, close]`), `{ kind: 'linePrefix', name, buttonName, marker, style }`,
> or `{ kind: 'tagPrefix', name, buttonName, open, close, tokenPattern?, style }`. Legacy
> entries with no `kind` are read as `wrap`. Every kind also accepts two optional fields:
> `hideDelimiter` (boolean — strip the delimiter/prefix from rendered output) and
> `addOns` (`{ bold, italic, reverse, underline: 'none'|'single'|'double', border:
> 'none'|'solid'|'dashed', font: ''|'sans'|'serif'|'mono'|'display'|'script' }`). Both are
> absent on legacy/built-in entries (treated as off). `renderingPatterns` entries may carry
> an optional `scope: 'inline' | 'line'` (absent ⇒ `inline`) and an optional `hideDelimiters`
> boolean (the renderer then emits the pattern's `rpBody` capture group instead of the full
> match); add-ons are baked into the pattern's `className`. `linePrefix`/`tagPrefix` rules are
> `line`-scoped (the class lands on the whole block, not an inline span).
>
> **`narrationDelimiters`** is JSON text written by the repository itself
> (`roleplay-template-narration-codec.ts`): `"*"`, `["[","]"]`, or `null` (narration is
> unmarked prose). Legacy rows holding a raw delimiter (`*`) still decode; a NULL column reads
> as `'*'`. **`unmarkedStyle`** (since `add-roleplay-template-unmarked-fields-v1`) is JSON
> `{ style, addOns? }` or NULL — the class for text no delimiter claims. **`markdownAsterisks`**
> (same migration, default 1) — 0 takes `*` away from Markdown. `wrap` delimiters may also carry
> `matchCurlyQuotes` and `closeOptional` booleans. `renderingPatterns.scope` may additionally be
> `unmarked` (class for unclaimed text), `literal` (escape matches before Markdown) or `strip`
> (remove matches before Markdown); `className` is empty for the last two.

### tags

```sql
CREATE TABLE "tags" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,  -- legacy: filled with the single user's id at insert, never read
  "name" TEXT NOT NULL,
  "nameLower" TEXT NOT NULL,
  "quickHide" INTEGER DEFAULT 0,
  "visualStyle" TEXT,  -- JSON TagVisualStyle: {emoji (≤16 UTF-16 units), svg (4.19, SVG glyph, sanitised on write, ≤16 KB), foregroundColor, backgroundColor, emojiOnly, bold, italic, strikethrough}; no migration for svg
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  UNIQUE("userId", "nameLower")
);

CREATE INDEX "idx_tags_createdAt" ON "tags" ("createdAt" DESC);
CREATE INDEX "idx_tags_userId" ON "tags" ("userId");
```

### background_jobs

```sql
CREATE TABLE "background_jobs" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,  -- legacy: filled with the single user's id at insert, never read
  "type" TEXT NOT NULL,
  "status" TEXT DEFAULT 'PENDING',               -- PENDING, PROCESSING, COMPLETED, FAILED, DEAD, PAUSED or HELD (BackgroundJobStatusEnum)
  "payload" TEXT DEFAULT '{}',
  "priority" INTEGER DEFAULT 0,                   -- a lane from lib/background-jobs/job-lanes.ts: 400 foreground, 300 indexing, 200 conversation, 100 backfill
  "attempts" INTEGER DEFAULT 0,
  "maxAttempts" INTEGER DEFAULT 3,
  "lastError" TEXT,
  "scheduledAt" TEXT NOT NULL,
  "startedAt" TEXT,
  "completedAt" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_background_jobs_createdAt" ON "background_jobs" ("createdAt" DESC);
CREATE INDEX "idx_background_jobs_scheduledAt" ON "background_jobs" ("scheduledAt");
CREATE INDEX "idx_background_jobs_status" ON "background_jobs" ("status");
CREATE INDEX "idx_background_jobs_userId" ON "background_jobs" ("userId");
```

`priority` is a lane value, written into a new row only by `newJobRow` (`lib/background-jobs/queue-service.ts`). A waiting (`PENDING` or `HELD`) job that absorbs a request of a higher lane is raised to that lane by `enqueueDeduped`, through `updateQueuedPriority`, and is never lowered (#1010). The claimer orders by `priority DESC, createdAt ASC`, and passes over a job while another of its subject runs (`serialKey` in the job definitions; no column holds it). The column default of 0 is never used by an insert; a queued row holding any value that is not a lane (one an older build wrote) is re-ranked when the dispatcher starts.

`status`: the claimer takes `PENDING` and `FAILED` (with attempts left) whose `scheduledAt` has come. `PAUSED` waits for the operator; `HELD` waits for its chat's next turn (today only `CHARACTER_AVATAR_GENERATION` with `payload.awaitingTurn: true`), with an ordinary `scheduledAt`, and is moved to `PENDING` when the turn starts. Deleting a chat deletes its `PENDING`, `FAILED`, `HELD` and `PAUSED` jobs (those whose `payload.chatId` names it) in the same transaction. Until 4.17 a held job was a `PENDING` row scheduled at `9999-12-31T23:59:59.999Z`; the migration `convert-held-avatar-jobs-to-held-status-v1` (4.17.0) gave those rows `HELD` and their `createdAt` as `scheduledAt` (#598). The column has no `CHECK`, so the new value needed no table change.

### embedding_profiles

```sql
CREATE TABLE "embedding_profiles" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,  -- legacy: filled with the single user's id at insert, never read
  "name" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "apiKeyId" TEXT,
  "baseUrl" TEXT,
  "modelName" TEXT NOT NULL,
  "dimensions" INTEGER,
  "truncateToDimensions" INTEGER DEFAULT NULL,
  "normalizeL2" INTEGER DEFAULT 1,
  -- At most one default per userId; see connection_profiles.
  "isDefault" INTEGER DEFAULT 0,
  "tags" TEXT DEFAULT '[]',
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_embedding_profiles_createdAt" ON "embedding_profiles" ("createdAt" DESC);
CREATE INDEX "idx_embedding_profiles_userId" ON "embedding_profiles" ("userId");

-- Profile names are unique per user, case-insensitive and whitespace-trimmed,
-- as for connection_profiles (normalizeProfileName() in lib/profiles/names.ts).
-- Added by add-profile-unique-name-indexes-v1 (4.17), which renames later
-- duplicates first ("name (2)", "name (3)" …, the oldest keeps its name).
CREATE UNIQUE INDEX "idx_embedding_profiles_userId_name" ON "embedding_profiles" ("userId", lower(trim("name")));
```

### embedding_status

```sql
CREATE TABLE "embedding_status" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,  -- legacy: filled with the single user's id at insert, never read
  "entityType" TEXT NOT NULL,
  "entityId" TEXT NOT NULL,
  "profileId" TEXT NOT NULL,
  "status" TEXT DEFAULT 'PENDING',  -- 'PENDING' | 'EMBEDDED' | 'FAILED'. FAILED is a failure that will come back, or the last attempt of one that may not (a timeout); "error" tells which, by embeddingFailureKind
  "embeddedAt" TEXT,
  "error" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  UNIQUE("entityType", "entityId", "profileId")
);

CREATE INDEX "idx_embedding_status_createdAt" ON "embedding_status" ("createdAt" DESC);
CREATE INDEX "idx_embedding_status_entityType_entityId" ON "embedding_status" ("entityType", "entityId");
CREATE INDEX "idx_embedding_status_status" ON "embedding_status" ("status");
CREATE INDEX "idx_embedding_status_userId" ON "embedding_status" ("userId");
```

### image_profiles

```sql
CREATE TABLE "image_profiles" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,  -- legacy: filled with the single user's id at insert, never read
  "name" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "apiKeyId" TEXT,
  "baseUrl" TEXT,
  "modelName" TEXT NOT NULL,
  "parameters" TEXT DEFAULT '{}',
  -- At most one default per userId; see connection_profiles.
  "isDefault" INTEGER DEFAULT 0,
  "tags" TEXT DEFAULT '[]',
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "isDangerousCompatible" INTEGER DEFAULT 0
);

CREATE INDEX "idx_image_profiles_createdAt" ON "image_profiles" ("createdAt" DESC);
CREATE INDEX "idx_image_profiles_userId" ON "image_profiles" ("userId");

-- Profile names are unique per user, case-insensitive and whitespace-trimmed,
-- as for connection_profiles (normalizeProfileName() in lib/profiles/names.ts).
-- Added by add-profile-unique-name-indexes-v1 (4.17), which renames later
-- duplicates first ("name (2)", "name (3)" …, the oldest keeps its name).
CREATE UNIQUE INDEX "idx_image_profiles_userId_name" ON "image_profiles" ("userId", lower(trim("name")));
```

> **`parameters` JSON shape:** an open bag, deliberately. Host-owned keys
> (`size`, `aspectRatio`, `quality`, `style`, `n`, `seed`, `guidanceScale`,
> `steps`, `negativePrompt`) map onto named `ImageGenParams` fields; every other
> key is forwarded to the provider plugin verbatim as
> `ImageGenParams.profileParameters`, and the plugin decides what reaches the
> wire. One key is reserved and structured: **`loras`**, an array of
> `{ source, scale?, triggerPhrase?, label? }` LoRA adapters (since 4.9). It is
> validated on write by `ImageLoraSpecSchema` (`lib/schemas/profile.types.ts`) —
> `source` non-empty, `scale` finite within `0..10` — so a malformed list is a
> 400 rather than a row that fails at generation time. Per-model caps are *not*
> enforced here: an over-cap list is stored as given and capped at request time
> by `lib/image-gen/params-builder.ts`, so narrowing the model and widening it
> again loses nothing. No column change was needed for any of this; the bag
> absorbed it.

### provider_models

```sql
CREATE TABLE "provider_models" (
  "id" TEXT PRIMARY KEY,
  "provider" TEXT NOT NULL,
  "modelId" TEXT NOT NULL,
  "modelType" TEXT DEFAULT 'chat',
  "displayName" TEXT NOT NULL,
  "baseUrl" TEXT,
  "contextWindow" INTEGER,
  "maxOutputTokens" INTEGER,
  "deprecated" INTEGER DEFAULT 0,
  "experimental" INTEGER DEFAULT 0,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_provider_models_createdAt" ON "provider_models" ("createdAt" DESC);
CREATE INDEX "idx_provider_models_modelType" ON "provider_models" ("modelType");
CREATE INDEX "idx_provider_models_provider" ON "provider_models" ("provider");
CREATE UNIQUE INDEX "idx_provider_models_identity" ON "provider_models" ("provider", "modelType", "modelId", COALESCE("baseUrl", '')); -- 4.16 (collapse-duplicate-provider-models-v1)
```

**A cache keyed by provider + model type + model id + base URL.** A model fetched from a local server's address (Ollama, LM Studio) is a different row from the same model id fetched without one; a missing base URL is stored as NULL, never `''`, and is its own key. Every write goes through `ProviderModelsRepository.upsertModel` / `upsertModelsForProvider` (`upsertByKey`, base URL always in the filter) — the model fetch, backup restore and `.qtap` import alike. A fetched list (`upsertModelsForProvider`) stands as the whole of what is offered: saved rows with the same provider, model type and base URL that it does not name are deleted, and an empty list deletes nothing, so an outage keeps the saved rows (#1086). Rows are not saved per API key; where two keys see different models, the last list saved stands. `collapse-duplicate-provider-models-v1` cleared blank base URLs to NULL and NULL model types to `'chat'`, then kept the most recently refreshed row of each key (a missing context window or output limit taken from a duplicate) before building the index (#414). Nothing references a provider model by id.

### plugin_configs

```sql
CREATE TABLE "plugin_configs" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,  -- legacy: filled with the single user's id at insert, never read
  "pluginName" TEXT NOT NULL,
  "config" TEXT NOT NULL,
  "enabled" INTEGER,                     -- the operator's on/off choice from Settings > Plugins; NULL = no choice, use the manifest's enabledByDefault. Written by persistPluginEnablement, read at plugin load by applyStoredPluginEnablement (lib/plugins/enablement.ts)
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  UNIQUE("userId", "pluginName")
);

CREATE INDEX "idx_plugin_configs_createdAt" ON "plugin_configs" ("createdAt" DESC);
CREATE INDEX "idx_plugin_configs_pluginName" ON "plugin_configs" ("pluginName");
CREATE INDEX "idx_plugin_configs_userId" ON "plugin_configs" ("userId");
```

### tfidf_vocabularies

```sql
CREATE TABLE "tfidf_vocabularies" (
  "id" TEXT PRIMARY KEY,
  "profileId" TEXT NOT NULL UNIQUE,
  "userId" TEXT NOT NULL,  -- legacy: filled with the single user's id at insert, never read
  "vocabulary" TEXT NOT NULL,
  "idf" TEXT NOT NULL,
  "avgDocLength" REAL NOT NULL,
  "vocabularySize" INTEGER NOT NULL,
  "includeBigrams" INTEGER DEFAULT 1,
  "fittedAt" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  "textShapeVersion" INTEGER DEFAULT 0,  -- text shape fitted on (LEXICAL_TEXT_SHAPE_VERSION); 0 = anchored, refit once
  FOREIGN KEY ("profileId") REFERENCES "embedding_profiles"("id") ON DELETE CASCADE
);

CREATE INDEX "idx_tfidf_vocabularies_createdAt" ON "tfidf_vocabularies" ("createdAt" DESC);
CREATE INDEX "idx_tfidf_vocabularies_profileId" ON "tfidf_vocabularies" ("profileId");
CREATE INDEX "idx_tfidf_vocabularies_userId" ON "tfidf_vocabularies" ("userId");
```

### vector_indices / vector_entries (retired)

Dropped in 4.10 by `retire-memory-vector-entries-v1` (memory refactor Phase B). They mirrored
`memories.embedding` per character; the mirror had no foreign key, so a delete or tier move it
missed left the index wrong (bugs 200, 205). The migration copies any vector the mirror held that
its memory row lacked, then drops both tables. A memory's vector and tier now live only on its row
(`memories.embedding`, `memories.tier`), and the in-process index loads them from there. Backups no
longer write `vector-entries.json` / `vector-index-metas.json`; a restore of an older archive uses
`vector-entries.json` only to backfill a memory row that arrived without an embedding.

### instance_settings

```sql
CREATE TABLE "instance_settings" (
  "key" TEXT PRIMARY KEY,
  "value" TEXT NOT NULL
);
```

Known keys (others may be present from migrations / startup hooks):
- `highest_app_version` — startup version guard (string).
- `wardrobe_folder_migrated_v1`, `wardrobe_json_refreshed_v1` — one-shot startup migration flags ("true").
- `commonplace_mirrors_rewritten_v2` (5.1+) — "true" once every `Commonplace/` vault file has been rewritten from the saved digests, at start-up or after a restore, which clears it unless the backup carries it (`lib/startup/rewrite-commonplace-mirrors.ts`). An archive with files on the next list counts as not done. 5.0 wrote `commonplace_mirrors_rewritten_v1`; that row may still be there, and nothing reads it.
- `headshoulders_backfill_enqueued_v1` — "true" once the head-and-shoulders pass has looked at every character, at the first start that runs it (`lib/startup/enqueue-headshoulders-backfill.ts`). Delete All Data and a replace restore leave it "true", so that no later start looks at everybody again.
- `headshoulders_owed_v1` (5.1+) — JSON array of character ids: the characters a restore brought here that the pass has still to look at. Every character of a backup that does not say its own instance had run the pass, else those still owed it there. Written before the first character is, so that a restore that is cut short owes them too; an id comes off when the next start has queued the character, or found that it needs nothing or is gone (`lib/characters/headshoulders-owed.ts`).
- `commonplace_files_owed_v1` (5.1+) — JSON array of `[holderId, subjectId]` pairs: the `Commonplace/` vault files that a changed memory digest left out of date. A pair is added before the digest changes and taken off when its file is written; every start writes what is left (`lib/memory/commonplace-owed.ts`).
- `summary_removals_owed_v1` (5.1+) — JSON array of what is still to be taken out of document stores that were frozen or being converted when it was deleted, or where the removal failed. Each entry has a `kind`: `{ kind: 'summary', id, mountPointId, linkId, gone? }` is the copy of a chat's summary in a vault, by its file (`linkId` is null for every copy there, when they could not be told apart; `gone` when the chat was deleted and not only its summary withdrawn), and `{ kind: 'tag' | 'project', id, mountPointId }` is the id of a deleted tag or project on the files of a store. An array `[chatId, mountPointId, linkId]`, as the first builds of 5.1 wrote it, is read as a summary, which is why the key keeps its name. An entry is taken off when its removal is made, when the store is gone, and when the thing is there again under its id; every start and every store that is unfrozen tries again (`lib/file-storage/removals-owed.ts`, `settle-removals.ts`). A wipe deletes the key; it is absent when nothing is owed.
- `store_builds_v1` (5.1+) — JSON array of store ids: the document stores that an overwriting `.qtap` import is building and has not swapped in yet. An id is added before its store is made and taken off when the store is gone; every start removes the stores still listed (`lib/mount-index/store-builds.ts`).
- `restore_unfinished_v1` (5.1+) — ISO timestamp: when the restore began that has not ended, or that ended without the characters' vaults. Written by the wipe of a Replace restore and by an Import as New Data, cleared at a restore's end and by Delete All Data, read by the start-up phase `mount-index-gate`. Never in a backup, and never written from one (`lib/instance-settings/unfinished-restore.ts`).
- `woken_memories_repaired_v1` (5.1+) — "true" once the memories that a wake before 5.1 stripped have been repaired from the archive bundles on disk, at start-up or after a Replace restore, which clears it unless the backup carries it. The wake of an archived character clears it too, until the repair of that character has succeeded (`lib/startup/repair-woken-memories.ts`, `lib/characters/woken-memory-marker.ts`).
- `wardrobe_folder_projected_characters_v1` (4.20+) — JSON array of character ids whose legacy `wardrobe_items` rows the vault wardrobe projection put in their vault. Written by `lib/startup/refresh-vault-wardrobe.ts` (the first pass, then the catch-up pass for a character given its vault later); read by `drop-wardrobe-items-table-v1` and `remove-wardrobe-items-snapshot-v1` through `migrations/lib/wardrobe-projection-evidence.ts` (#761). Absent on a database projected before 4.20, where the vault's own garment files are the proof.
- `maxConcurrentJobs` (4.7+) — integer 1–32, default 4. Global cap on how many background jobs of any type the dispatcher runs at once. Read fresh each claim cycle by `lib/background-jobs/host/job-dispatcher.ts` (`getMaxConcurrentJobs`), so a change applies within ~2 s without a restart; updated by `POST /api/v1/system/tools?action=job-concurrency` (surfaced as the "Simultaneous Labours" slider in the Tasks Queue card). Accessors in `lib/instance-settings/index.ts`.
- `memoryMaintenance` (4.10+) — JSON: `{enabled: boolean, perCharacterCap: number, perCharacterCapOverrides: Record<characterId, number>, phases: {foldNearDuplicates: boolean, demote: boolean, retire: boolean}}` (caps 100–100,000; defaults off, 2000, `{}`, every phase on). Memory maintenance: whether the watermark and the daily sweep run `MEMORY_MAINTENANCE` jobs, the per-character cap on demotable memories and its per-character overrides, and which of the job's own phases a scheduled or watermark request may run (a phase asked for by hand runs regardless; consolidation has its own switch in `memoryConsolidation`). A value stored before `phases` existed reads with every phase on. Read through `resolveMemorySettings()` (`lib/memory/settings.ts`), whose `maintenance.capFor(characterId)` is the one cap resolver; updated by `POST /api/v1/memories?action=maintenance-config` (the Commonplace Book tab's Maintenance card). Moved here from `chat_settings.autoHousekeepingSettings` (for SINGLE_USER_ID) by `move-memory-maintenance-settings-v1`, which dropped the retired `mergeSimilar` / `autoMergeSimilarThreshold` on the way; a restore of an older backup derives it the same way. Schema: `MemoryMaintenanceSettingsSchema` in `lib/schemas/settings.types.ts`.
- `memoryExtractionLimits` (4.4+) — JSON: `{enabled, maxPerHour, softStartFraction, softFloor}` (`maxPerHour` 1–10,000). Per-instance memory extraction rate limits, edited on the Extraction Grain card. Read by `lib/background-jobs/handlers/memory-extraction.ts` and the dry-run extraction route; updated by `POST /api/v1/memories?action=extraction-limits-config`. Migrated from `chat_settings.memoryExtractionLimits` for SINGLE_USER_ID by `migrate-extraction-knobs-to-instance-settings-v1`.
- `memoryRecall` (4.7+) — JSON: `{scopePolicy: 'down-weight' | 'exclude', expandRelated: boolean, perTurnConversationSummaries: boolean}`. Per-instance Commonplace Book recall relevance settings. `scopePolicy` controls what happens to a `scope: narrow` memory whose `projectId` differs from the current chat's project (cross-project leakage): `down-weight` (default) applies a strong recall penalty, `exclude` filters it out entirely. `expandRelated` (default `false`, added in Phase 2) is the opt-in related-memory one-hop expansion toggle: when on, recall pulls each top hit's strongly-linked related memories in as extra candidates (capped at 3 per hit, 10 total), scores them against the same query embedding, and re-ranks the union. `perTurnConversationSummaries` (default `false`, added in 4.9) makes every turn's consolidated Commonplace Book whisper carry a freshly-searched relevant-past-conversations list from the character's vault `Conversation Summaries/` folder, reusing the vector the turn's memory search already embedded (no extra embedding call); off, that list refreshes only at chat start / character join, on each summary fold, and on retrospective turns. Read on the per-turn recall path (`lib/chat/context-manager.ts`, `lib/services/chat-message/pre-compute.service.ts`) via `getMemoryRecallSettings`; updated by `POST /api/v1/memories?action=recall-config`. No column on `chat_settings` (every memory knob lives instance-wide, behind `resolveMemorySettings`). Schema: `MemoryRecallSettingsSchema` in `lib/schemas/settings.types.ts`.
- `dataRetention` (4.8+) — JSON: `{staleChatDays: number}` (1–3650, default 30). Per-instance stale-chat retention window: how many days a chat must sit with no *played* message (participant character or human user; feature whispers don't count) before the daily maintenance sweep collapses its regenerable data — superseded generated images, `chats.compressionCache`/`compiledIdentityStacks`, and the discardable `chat_messages` columns (`rawResponse`, `reasoningContent`, `reasoningSegments`, `renderedHtml`, `debugMemoryLogs`). Conversation-chunk embeddings are deliberately **not** touched (4.10+): they are ~1 KB each and are what lets semantic search reach old conversations. Resolved by `resolveStaleChatDays()` (`lib/background-jobs/maintenance/retention-constants.ts`); accessors in `lib/instance-settings`; updated by `PUT /api/v1/settings/data-retention` (Settings → Chat → Data Retention). Schema: `DataRetentionSettingsSchema` in `lib/schemas/settings.types.ts`.
- `characterLog` (4.17+) — JSON: `{retentionDays: number}` (integer 0–3650, default 0 = keep every line). How long the characters' Log (`log_entries`, in `quilltap-llm-logs.db`) keeps its lines. Read daily by `runScheduledCleanup` (`lib/background-jobs/scheduled-cleanup.ts`), which enqueues `LLM_LOG_CLEANUP` when it is above 0, whether or not LLM logging is on, and again by the job, which deletes by what it reads then; the LLM logs keep their own `llmLoggingSettings.retentionDays`, applied only while logging is on. Accessors `getCharacterLogSettings` / `setCharacterLogSettings` in `lib/instance-settings`; updated by `PUT /api/v1/settings/character-log` (Settings → Context & Memory → The Log). Schema: `CharacterLogSettingsSchema` in `lib/schemas/settings.types.ts`. No migration: an absent key reads as the default. Portable (travels in the `instance-settings` export).
- `brahmaConsole` — JSON: `{maxAgentTurns: number, inlineConnectionProfileId?: UUID | null}` (`maxAgentTurns` integer ≥ 1, no upper bound, default 10). The Brahma Console's agent-turn budget (resolved by `resolveBrahmaMaxAgentTurns`) and, since 4.12, the connection profile the inline `@Brahma:` / `@Brahma?` answerer uses in Salon chats (null = the user's default profile; a project's `brahmaConnectionProfileId` in `properties.json` overrides it; resolved only by `resolveInlineBrahmaConnectionProfile` in `lib/services/brahma-console/inline-profile.ts`, which lets a stale id fall through). Updated by `PUT /api/v1/settings/brahma-console` (Settings → Chat → Brahma Console; the PUT merges over the stored value). Backup restore in new-account mode remaps `inlineConnectionProfileId`. Schema: `BrahmaConsoleSettingsSchema` in `lib/schemas/settings.types.ts`.
- `characterGeneration` (4.16+) — JSON: `{maxParallelCalls: number}` (integer 1–16, default 4). How many of a run's independent model calls the character generators have in flight at once: the field calls of the AI Wizard (`lib/services/character-wizard.service.ts`), the suggestion passes of Refine from Memories and Instructions (`lib/services/character-optimizer.service.ts`) and the content steps of Summon From Lore (`lib/services/ai-import.service.ts`), all through `mapLimited` (`lib/utils/map-limited.ts`). Read once at the start of each run; 1 is strictly sequential. Accessors in `lib/instance-settings`; updated by `PUT /api/v1/settings/character-generation` (Settings → Characters & Prompts → Character Generation). Schema: `CharacterGenerationSettingsSchema` in `lib/schemas/settings.types.ts`. Portable (travels in the instance-settings export).
- `chatParallelCalls` (4.16+) — JSON: `{maxParallelCalls: number}` (integer 1–16, default 4). How many calls a chat makes at once where they do not read one another's answers. Three readers, each once per unit of work: `processToolCalls` (`lib/services/chat-message/tool-execution.service.ts`) for the read-only tool calls of one model response, split by `planToolCallSteps` (`lib/tools/parallel-calls.ts`) and run through `mapLimited`; `buildExtractionContext` (`lib/memory/extraction/context.ts`) for the gate (`ctx.modelCalls`, `lib/utils/call-gate.ts`) a memory extraction's model calls go through — one lane for a `backfill` context; and the context-summary fold (`lib/chat/context-summary.ts`), which shares one gate between its two memory passes and its title call. 1 is strictly sequential. Separate from `characterGeneration` on purpose. Accessors in `lib/instance-settings`; updated by `PUT /api/v1/settings/chat-parallel-calls` (Settings → Connections → Parallel Calls in Chats). Schema: `ChatParallelCallsSettingsSchema` in `lib/schemas/settings.types.ts`. Portable (travels in the instance-settings export).
- `webSearch` (4.16+) — JSON: `{providerName?: string | null}`. The search provider (`metadata.providerName`, e.g. `SERPER`, `BRAVE`) the `search_web` tool runs on when neither the chat (`chats.webSearchProviderName`) nor its project (`properties.json` `webSearchProviderName`) names one; null = automatic (the first registered provider that can run). A choice that cannot run, or whose search fails, falls through to the next candidate. Resolved only by `resolveSearchProvider` (`lib/tools/handlers/web-search-handler.ts`). Accessors `getWebSearchSettings` / `setWebSearchSettings` in `lib/instance-settings`; updated by `PUT /api/v1/settings/web-search` (Settings → Games & Tools → Web Search Provider). Schema: `WebSearchSettingsSchema` in `lib/schemas/settings.types.ts`. Portable (travels in the instance-settings export).
- `taboo` (4.8+) — JSON: `{phrases: string[]}` (each 1–200 chars after trim, at most 500 entries, default `[]`). Per-instance list of phrases characters must never say. Normalized on write (trim, drop empties, case-insensitive dedupe, **user order preserved** — the rendering sits in the cacheable system-prompt prefix, so order is deliberately not sorted). Read once per turn by `buildContext()` (`lib/chat/context-manager.ts`) via `getTabooSettings` and rendered by `renderTabooSection` (`lib/chat/context/system-prompt-builder.ts`) between the universal math-formatting note and the per-turn tool instructions; an empty list renders no section at all. Updated by `PUT /api/v1/settings/taboo` (Settings → Chat → Taboo). Accessors in `lib/instance-settings`. Schema: `TabooSettingsSchema` in `lib/schemas/settings.types.ts`.
- `fileReferenceRetarget` (4.17+) — JSON `"done"` once the boot step `settleLegacyFileReferences` (`lib/startup/settle-legacy-file-references.ts`) has made a full pass with nothing failing: disk-keyed `files` rows filed into a store and aliased, and project backgrounds and item pictures re-addressed to link ids (refactor 4.17 file identity, Phase 4). Absent until then, and the step runs at every boot; a value its schema refuses reads as not done. Read by `isFileReferenceRetargetDone`, written by `markFileReferenceRetargetDone` (`lib/instance-settings`, parent only). `drop-files-table-v1` (4.19) also reads it: a loose row with no link holds the drop open only until it is set. Class `state`: never in an Instance Settings export; a backup carries it, and only a replace restore writes it.
- `fileReferenceSweepArchive` (4.20+) — JSON `"done"` once `settleLegacyFileReferences` has filed the retired disk-keyed rows whose bytes a 4.4 `_general/` sweep archived (#721), or found none: written with `fileReferenceRetarget` after a full pass with nothing failing, or on its own at a boot whose step had already finished, after a pass that files only the rows with no link whose bytes are in a sweep archive, or at once when no such row waits. Once it is set the step is not reopened, so a recovered file the user deletes stays deleted. A row the strict row schema refuses is repaired before it is filed (`readLegacyFileRows`, by the link-meta backfill's rule). Read by `isFileReferenceSweepArchiveDone`, written by `markFileReferenceSweepArchiveDone` (`lib/instance-settings`, parent only). `drop-files-table-v1` reads it too (`isSweepArchiveFilingDone`, `migrations/lib/file-row-facts-sql.ts`): a row with no link whose bytes are in a sweep archive holds the drop only until it is set. Class `state`: never in an Instance Settings export; a backup carries it, and only a replace restore writes it.
- `workspaceScopeId` (4.19+) — text, a random UUID minted on first read by `getOrCreateWorkspaceScopeId` (`lib/instance-settings`, parent only; the job child reads it but never mints it). `GET /api/v1/session` returns it as `instanceId`, and the browser keys its saved workspace layout by it, so instances served from one origin keep their own tabs (#663). Class `state`: never in an Instance Settings export; a backup carries it, and no restore writes it.
- `consoleUploads` (5.0.2+) — JSON: `Record<linkId, {folder, path, sha256, uploadedAt}>`, default `{}`. The files the console composers (Brahma, Calliope) uploaded to Quilltap General that the daily maintenance has not settled yet, each as it was stored (#1055). Written only by `recordConsoleUpload` and `forgetConsoleUploads` (`lib/instance-settings`, parent only); read by `sweepUnsentConsoleUploads` (`lib/background-jobs/maintenance/sweep-unsent-console-uploads.ts`), which settles an upload once it is 7 days old: it deletes one that was never sent, or takes it off the ledger if it was sent or the person has made it theirs. An unreadable value reads as empty, and a file with no entry is never swept. Class `state`: never in an Instance Settings export; a backup carries it, and only a replace restore writes it.
- `lastMaintenanceSweepAt` (4.7+) — ISO 8601 timestamp of the last completed scheduled-maintenance pass. Written/read by `lib/background-jobs/scheduled-maintenance.ts` to skip the startup tick when a sweep ran within the last 20 h (dev-restart friendliness). Internal; not exported.
- `lanternBackgroundsMountPointId` (4.3+) — UUID of the global "Lantern Backgrounds" database-backed mount point in `quilltap-mount-index.db`. Read by `lib/file-storage/lantern-store-bridge.ts`; written by `provision-lantern-backgrounds-mount-v1`, and since 5.1 by `ensureBuiltInStores` (`lib/mount-index/built-in-stores.ts`) when the store it names is gone. Used to land story-background job output and generic `generate_image` tool output when no project context is available.
- `userUploadsMountPointId` (4.4+) — UUID of the global "Quilltap Uploads" database-backed mount point in `quilltap-mount-index.db`. Read by `lib/file-storage/user-uploads-bridge.ts`; written by `provision-user-uploads-mount-v1`, and since 5.1 by `ensureBuiltInStores` (`lib/mount-index/built-in-stores.ts`) when the store it names is gone. Used for every project-less file write: chat attachments, paste/drag-drop images, the Files-tab uploader, capabilities-report exports, and backup-restore replay of project-less files. Replaces the legacy `<filesDir>/_general/` namespace as the catch-all destination.
- `generalMountPointId` (4.4+) — UUID of the global "Quilltap General" database-backed mount point in `quilltap-mount-index.db`. Read by `lib/scenarios/location.ts` (General's scenario location) / `lib/mount-index/general-state.ts`, and by the doc tools' `general` scope (`lib/doc-edit/path-resolver.ts`, #402); written by `provision-general-mount-v1`, and since 5.1 by `ensureBuiltInStores` (`lib/mount-index/built-in-stores.ts`) when the store it names is gone. Houses the instance-wide `Scenarios/` folder offered alongside project- and character-specific scenarios in every non-help New Chat dialog (managed via `/api/v1/scenarios` and the `/scenarios` page), **and** a root **`state.json`** — the **general tier** of the four-tier state cascade (chat → project → group → general). The `state.json` document is seeded idempotently at startup by `ensureGeneralStateFile()` (start-up, right after General's scenarios-folder heal, `resolveScenarioLocation('general', …, { ensure: true })`): a `{}` file is created when absent and never healed if the user has edited it (mirrors `ensureCharacterMetadataFile`). Read/written via `readGeneralState()` / `writeGeneralState()` (both `{}`-graceful and warn-on-corrupt), exposed at `GET/PUT/DELETE /api/v1/settings/general-state` and edited from Settings → Chat → General State. No migration and no `instance_settings` row of its own — the state lives as a mount document, not a column.

**Preference keys (4.17+).** The instance-wide preferences that were the
`chat_settings` row, folded by `fold-chat-settings-into-instance-settings-v1`.
Each value is JSON. A one-column key holds the column of the same name; a
group key holds an object whose fields keep their column names (a field it
lacks reads as its default). Read only by `getInstanceSettings()` (one `SELECT`
over the 25 keys; a value its schema refuses reads as its default, field by
field in a group, and is an error for a caller that requires it) and
`readInstanceSettingsForEdit()` (the same, with the good fields of such a value) and written only by `updateInstanceSettings(patch)` (each
field validated, a group merged field by field, every touched key in one
transaction, parent process only). Schemas: `InstanceSettingsSchema` and the
group schemas in `lib/schemas/settings.types.ts`; the registry is
`lib/instance-settings/keys.ts`.

| Key | Holds (former `chat_settings` columns) |
|---|---|
| `tagStyles`, `cheapLLMSettings`, `themePreference`, `dynamicBackgrounds`, `defaultTimestampConfig`, `memoryCascadePreferences`, `autonomousRoomSettings`, `tokenDisplaySettings`, `contextCompressionSettings`, `llmLoggingSettings`, `agentModeSettings`, `coreWhisper`, `thinkingDisplay`, `answerConfirmationSettings`, `smartTypographySettings`, `storyBackgroundsSettings`, `wardrobeImageSettings`, `conciergeSettings`, `autoLockSettings` | the JSON column of the same name, value unchanged |
| `timezone` | `timezone` (IANA name or `null`) |
| `defaultRoleplayTemplateId` | `defaultRoleplayTemplateId` (UUID or `null`) |
| `imageDescriptionProfileId` | `imageDescriptionProfileId` (UUID or `null`) |
| `display` | `avatarDisplayMode`, `avatarDisplayStyle`, `autoScrollOnResponseComplete` |
| `composer` | `compositionModeDefault`, `composerSpellcheck`, `composerEmoji`, `composerUnicode`, `composerSlashCommands`, `composerDocReferences`, `textReplacementsEnabled`, `impersonationVoiceMode` |
| `pascal` | `autoDetectRng`, `customTools`, `customToolTriggers`, `customToolIntervention` |

The ids inside them (profile and template choices, `tagStyles` keyed by tag id,
and `memoryMaintenance.perCharacterCapOverrides` keyed by character id) are
the registry's `idFields`, listed in the id-field table as entity
`instanceSetting` (`lib/backup/id-fields.ts`).

**Classes.** Every key has a class in the registry; a key it does not name is
`state`.

| Class | Keys | Instance Settings export | Restore, replace mode | Restore, new-account mode |
|---|---|---|---|---|
| `preference` | the 25 keys above | yes, with the ids inside them matched by name on import | cleared (`deleteInstancePreferences`), then written from the archive | written only where the key is absent |
| `setting` | `memoryExtractionLimits`, `memoryRecall`, `memoryConsolidation`, `memoryExtractionMode`, `memoryMaintenance`, `dataRetention`, `brahmaConsole`, `calliope`, `taboo`, `characterGeneration`, `chatParallelCalls`, `webSearch`, `maxConcurrentJobs`, `characterLog` | yes | upserted | upserted |
| `state` | the three mount-point pointers, `lastMaintenanceSweepAt`, `highest_app_version`, `builtInRoleplayTemplateRekeys`, `fileReferenceRetarget`, `fileReferenceSweepArchive`, `workspaceScopeId`, `consoleUploads`, the lists of work owed, the one-shot flags, any unregistered key | no; import skips one an older archive carries | by whose fact the key is, below | by whose fact the key is, below |

Restore writes through `restoreInstanceSettingRows` (`lib/instance-settings/restore-rows.ts`); in new-account mode the
`instanceSetting` id fields are remapped (`instanceSettingValueRemapper`, `lib/backup/restore/uuid-remap.ts`).

**Whose fact a `state` key is (5.1).** Each state key's entry in the registry has
a `fact`, and `applyStateFacts` (`lib/instance-settings/state-facts.ts`) acts on
it alone. `database`: true of this database file; no restore writes it and no
wipe deletes it. `data`: true of the content; a replace restore writes the
archive's value, or deletes the key when the archive has none, and Delete All
Data deletes it. The third column is what Import as New Data does with a `data`
key: `follow` moves the pointer to the restored store, if that store was really
written; `keep` leaves the instance's own; `reopen` deletes the key unless the
archive carries it as done, so that the pass runs again. A `data` key with a
`whenNone` in the registry has that value, and is not deleted, once the data is
gone and no archive has one.

| Key | Owner | Import as New Data | Why |
|---|---|---|---|
| `highest_app_version` | database | | the schema on disk does not change in a restore |
| `workspaceScopeId` | database | | it tells two instances apart |
| `lastMaintenanceSweepAt` | database | | when this server last swept |
| `restore_unfinished_v1` | database | | a restore under way, or cut short, here; only the wipe and the restore set and clear it |
| `shared_wardrobe_moved_to_general_v1`, `wardrobe_folder_migrated_v1`, `wardrobe_folder_projected_characters_v1` | database | | they speak of this database's rows of the retired `wardrobe_items` table |
| `generalMountPointId`, `userUploadsMountPointId`, `lanternBackgroundsMountPointId` | data | follow | they name stores, which arrive with the data |
| `builtInRoleplayTemplateRekeys` | data | keep | work owed to the projects it came with |
| `fileReferenceRetarget`, `fileReferenceSweepArchive` | data | keep | reopened beside the instance's own files, the pass would bring back one the person deleted |
| `headshoulders_backfill_enqueued_v1` | data | keep | the characters that arrive are owed the pass by name; `whenNone` is "true" |
| `headshoulders_owed_v1` | data | keep | it names characters by id; the restore itself adds the ones that arrive |
| `consoleUploads`, `commonplace_files_owed_v1`, `summary_removals_owed_v1`, `store_builds_v1` | data | keep | they name rows by id, and the archive's ids are not used here |
| `woken_memories_repaired_v1` | data | keep | the rows get ids that no archive bundle knows |
| `commonplace_mirrors_rewritten_v2` | data | reopen | the pass must see what arrives |

A key that the registry does not name counts as `database`: one that an older
version retired is not written from an archive. Before 5.1 a replace restore
wrote every state key of the archive and left the ones the archive lacked.
Backups (format 5) dump every key, preferences included. The
`instance-settings` `.qtap` type carries every `preference` and `setting` key
that has a stored value (`listPortableInstanceSettings`, from the registry),
each record with `refs`: the name of the row each id field names. Its import
(`importInstanceSettings`) skips a key of any other class, validates each value
with its key's schema, swaps each id for the receiving instance's row of the
same name (a built-in roleplay template id is kept; a `tagStyles` entry is
re-keyed by tag name; a cap override is kept only for a character id the
instance has; an archive without `refs` keeps an id the instance has), clears
one with no match with a warning, and overwrites the receiving instance's
value.

### quilltap_meta — DROPPED in 4.20 (`normalize-upgraded-schema-v1`)

```sql
CREATE TABLE quilltap_meta (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT,
  updated_at TEXT DEFAULT (datetime('now'))
);
```

The Mongo-era "preferred backend" store (`lib/database/meta.ts`, added in 2.8.0 with the MongoDB-to-SQLite converter): keys `preferred_backend`, `last_migration` and `migration_timestamp`. Nothing has read it since SQLite became the only backend (2.8.0), and nothing has created it since `meta.ts` was deleted (4.9). The migration ledger (`migrations_state`) records what ran. New instances never had it; `normalize-upgraded-schema-v1` drops it on an upgraded one when its columns are exactly these three.

### migrations_state

```sql
CREATE TABLE "migrations_state" (
  "id" TEXT PRIMARY KEY,
  "completedAt" TEXT NOT NULL,
  "quilltapVersion" TEXT NOT NULL,
  "itemsAffected" INTEGER NOT NULL DEFAULT 0,
  "message" TEXT
);
```

### migrations_metadata

```sql
CREATE TABLE "migrations_metadata" (
  "key" TEXT PRIMARY KEY,
  "value" TEXT NOT NULL
);
```

Keys: `lastChecked` and `quilltapVersion` (stamped with every ledger write), and `freshRunVersion`: the version whose migration runner began creating this database, written when a run starts with no ledger rows and no tables and deleted when a run finishes with nothing failed, deferred or unanswered. While it names the running version, the baseline treats the database as fresh (`migrations/lib/baseline.ts`, #745).

### SQLite statistics tables (auto-managed)

```sql
CREATE TABLE sqlite_stat1(tbl, idx, stat);
CREATE TABLE sqlite_stat4(tbl, idx, neq, nlt, ndlt, sample);
```

---

## LLM Logs Database Schema (`quilltap-llm-logs.db`)

This database uses the same encryption mechanism as the main database — the same pepper, unwrapped from the same `quilltap.dbkey`.

### llm_logs

```sql
CREATE TABLE "llm_logs" (
  "id" TEXT PRIMARY KEY,
  "userId" TEXT NOT NULL,  -- legacy: filled with the single user's id at insert, never read
  "type" TEXT NOT NULL,
  "messageId" TEXT,
  "chatId" TEXT,
  "characterId" TEXT,
  "provider" TEXT NOT NULL,
  "modelName" TEXT NOT NULL,
  "request" TEXT NOT NULL,
  "response" TEXT NOT NULL,
  "usage" TEXT,
  "cacheUsage" TEXT,
  "rawProviderUsage" TEXT,
  "requestHashes" TEXT,
  "durationMs" INTEGER,
  "autonomousRunId" TEXT,
  "storytellerRoundId" TEXT,
  "connectionProfileId" TEXT,
  "imageProfileId" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_llm_logs_chatId" ON "llm_logs" ("chatId");
CREATE INDEX "idx_llm_logs_createdAt" ON "llm_logs" ("createdAt" DESC);
CREATE INDEX "idx_llm_logs_type" ON "llm_logs" ("type");
CREATE INDEX "idx_llm_logs_userId" ON "llm_logs" ("userId");
CREATE INDEX "idx_llm_logs_autonomousRunId" ON "llm_logs" ("autonomousRunId");
CREATE INDEX "idx_llm_logs_storytellerRoundId" ON "llm_logs" ("storytellerRoundId");
CREATE INDEX "idx_llm_logs_connectionProfileId" ON "llm_logs" ("connectionProfileId");
CREATE INDEX "idx_llm_logs_imageProfileId" ON "llm_logs" ("imageProfileId");
```

On instances where `add-llm-logs-request-hashes-column-v1` added `requestHashes`, it is declared `TEXT DEFAULT NULL`. `normalize-upgraded-schema-v1` (4.20) rebuilds the table to the statement a new instance has when its columns differ, in one transaction, copying every row and stored byte (embeddings and compressed columns are never decoded).

`request` and `response` are JSON columns stored **brotli-compressed** since 4.10 (`compress-llm-log-payloads-v1`; see "Compressed text BLOB format" above). They are the single largest thing in any Quilltap instance — `request` re-serializes the whole prompt payload on every call, so the same system blocks and character sheets repeat across every row, and on the reference instance the table was 318 MB for *seven days* of logs. Nothing text-searches them. **Raw SQL that reads inside either column must wrap it in `qt_text()`** — as `USAGE_AGGREGATE_COLUMNS` does for its `failures` count — or SQLite's JSON functions fail with "malformed JSON".

`connectionProfileId` / `imageProfileId` are the profile-attribution columns added by `add-llm-logs-profile-columns-v1` (4.9). `provider` and `modelName` are flattened copies taken from the serving profile at call time — they *look* like profile attribution but cannot distinguish two profiles that share a provider/model pair, which is exactly what The Almanack's per-profile statistics need. Both are nullable: rows written before the columns landed carry NULL and are attributed by joining on `(provider, modelName)`, which the report labels "approximate". `connectionProfileId` is populated by the streaming path, the shared cheap-LLM path, auto-configure, the gatekeeper's LLM classifier, and the character optimizer; `imageProfileId` by the three image-generation call sites (tool handler, story background, character avatar), including the Concierge reroute's fallback profile.

`durationMs` is the wall-clock of the provider call. The shared cheap-LLM path (`lib/memory/cheap-llm-tasks/core-execution.ts`) and several service call sites did not populate it before 4.9; the character optimizer hardcoded `0`, which poisoned any average taken over the column. All of those now measure.

`autonomousRunId` is stamped on every LLM call made within an autonomous-room turn (the turn plus its agent-mode tool sub-calls), via an `AsyncLocalStorage` context the turn handler establishes. It is `NULL` for all non-autonomous calls. The autonomous-room turn handler sums `usage.totalTokens` for a run by this column to enforce the per-run token budget — superseding the older timestamp-window sum, which double-counted overlapping chat activity and background housekeeping. Added by migration `add-llm-logs-autonomous-run-id-column-v1`.

`storytellerRoundId` is stamped on every LLM call made for a storyteller round — each bid (`type = 'STORYTELLER_BID'`, the only record a losing bid leaves) and each speaking turn the round runs — via the round `AsyncLocalStorage` (`lib/storyteller/round-context.ts`). `NULL` outside a round. The Salon's LLM inspector groups a round by it. Added by migration `add-llm-logs-storyteller-round-id-column-v1`.

### log_entries

```sql
CREATE TABLE "log_entries" (
  "id" TEXT PRIMARY KEY,
  "message" TEXT NOT NULL,
  "chatId" TEXT NOT NULL,
  "characterId" TEXT,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);

CREATE INDEX "idx_log_entries_createdAt" ON "log_entries" ("createdAt" DESC);
CREATE INDEX "idx_log_entries_chatId" ON "log_entries" ("chatId", "createdAt" DESC);
CREATE INDEX "idx_log_entries_characterId" ON "log_entries" ("characterId", "createdAt" DESC);
```

The log: short lines written by characters (`log_create_entry`) and by Pascal custom tools (the `log` side effect), readable by characters through `log_grep` and `log_read`. Created by `LogEntriesRepository` from the Zod schema in `lib/schemas/log-entry.types.ts`; there is no migration. The table is instance-wide: every chat and every character reads and writes the same one.

`message` is 1 to 4000 characters, written once and never edited (`updatedAt` equals `createdAt`). It is plain text, not compressed. `chatId` is the chat the line was written from. `characterId` is the calling character, or NULL when the operator ran a tool with no character seat. `createdAt` / `updatedAt` are ISO-8601 text.

Every connection to the LLM logs database, the read-write one and `run_sql`'s read-only one, registers a SQL function `regexp(pattern, value[, flags])` (`lib/database/backends/sqlite/regexp-function.ts`, listed in `LLM_LOGS_DATABASE.sqlFunctions` in `sibling-database.ts` and applied by `prepareConnection`), so `message REGEXP 'pat'` works in this database. It uses JavaScript `RegExp`; flags are `i`, `m`, `s`, `u`. `log_grep` and `searchMessages` use it.

Pruning (4.17+): the `LLM_LOG_CLEANUP` job deletes rows older than the `characterLog` instance setting's `retentionDays`, which it reads when it runs (default 0, which keeps every row). It runs whether or not LLM logging is on and is independent of `llmLoggingSettings.retentionDays`. Before 4.17 the table was pruned on the LLM logs' retention, and only while LLM logging was on. The table is not part of `.qtap` exports or logical backups (treated like `llm_logs`); a physical backup of the llm-logs database includes it. In the job child, writes are buffered and land when the job commits.

### SQLite statistics tables (auto-managed)

```sql
CREATE TABLE sqlite_stat1(tbl, idx, stat);
CREATE TABLE sqlite_stat4(tbl, idx, neq, nlt, ndlt, sample);
```

---

## Mount Index Database Schema (`quilltap-mount-index.db`)

This database uses the same encryption mechanism as the main database — the same pepper, unwrapped from the same `quilltap.dbkey`. Foreign-key enforcement is switched **on** for the read-write connection (unlike the LLM logs DB), but that only matters where a table declares one.

Tables are auto-created on first access by their respective repositories via `CREATE TABLE IF NOT EXISTS`. **Most of them carry no foreign keys.** Tables backed by a Zod schema (`doc_mount_points`, `doc_mount_folders`, `doc_mount_files`, `doc_mount_file_links`, `doc_mount_chunks`, `doc_mount_documents`, `project_doc_mount_links`, `group_doc_mount_links`) are minted by the schema translator (`generateDDL`, `lib/database/schema-translator.ts`), which emits no `REFERENCES` clause; the blocks below are the statements a new instance has (the schema snapshot). Tables the pre-4.5 `add-doc-mount-file-links` migration and the early provisioning migrations built carried `REFERENCES … ON DELETE CASCADE` clauses, other declared types (`INTEGER` counts, a `BLOB` embedding) and other NOT NULL and defaults; `normalize-upgraded-schema-v1` (4.20) rebuilds each such table to the new-instance statement when its columns differ, which drops those clauses. A table it could not rebuild (a NULL where the new statement refuses one, rows that break a unique index) keeps its old statement and is logged. `doc_mount_blobs` has no Zod schema and its repository creates it with its `fileId` foreign key. Nothing may rely on a cascade: a link and everything hanging from it leave through `removeLinkTx` / `removeLinksTx` (`doc-mount-file-links.repository.ts`), which delete chunks, payload and content rows explicitly (#189).

### doc_mount_points

```sql
CREATE TABLE "doc_mount_points" (
    "id" TEXT PRIMARY KEY,
    "name" TEXT NOT NULL,
    "basePath" TEXT NOT NULL DEFAULT '',
    "mountType" TEXT NOT NULL DEFAULT 'filesystem',
    "storeType" TEXT NOT NULL DEFAULT 'documents',
    "includePatterns" TEXT NOT NULL DEFAULT '[]',
    "excludePatterns" TEXT NOT NULL DEFAULT '[]',
    "enabled" INTEGER NOT NULL DEFAULT 1,
    "lastScannedAt" TEXT,
    "scanStatus" TEXT NOT NULL DEFAULT 'idle',
    "lastScanError" TEXT,
    "conversionStatus" TEXT NOT NULL DEFAULT 'idle',
    "conversionError" TEXT,
    "fileCount" INTEGER NOT NULL DEFAULT 0,
    "chunkCount" INTEGER NOT NULL DEFAULT 0,
    "totalSizeBytes" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  , "formerNames" TEXT NOT NULL DEFAULT '[]');  -- formerNames: JSON string[], names the store used to carry, oldest first
CREATE INDEX "idx_doc_mount_points_createdAt" ON "doc_mount_points" ("createdAt" DESC);
CREATE UNIQUE INDEX "idx_doc_mount_points_name_nocase" ON "doc_mount_points" ("name" COLLATE NOCASE);
```

`mountType` is one of `'filesystem'`, `'obsidian'`, or `'database'`. For `'database'` stores the `basePath` column is empty — all document bytes live in `doc_mount_documents` and attached blobs in `doc_mount_blobs` within this same SQLCipher-encrypted database.

`storeType` is one of `'documents'` (default — general notes, references, research) or `'character'` (character sheets and related Aurora material). It classifies the store's content orthogonally to `mountType` so downstream features can treat character stores differently from general-purpose document stores. The column is added by in-repo `ALTER TABLE` on first access for legacy databases that predate this feature.

`conversionStatus` is one of `'idle'`, `'converting'`, `'deconverting'`, or `'error'`, and tracks the Convert / Deconvert action that moves a store between filesystem- and database-backed storage (see `POST /api/v1/mount-points/:id?action=convert` / `?action=deconvert`). Distinct from the file-level `doc_mount_files.conversionStatus`, which tracks pdf/docx→text extraction. `conversionError` holds the failure message when `conversionStatus = 'error'`. Both columns are added by in-repo `ALTER TABLE` on first access for legacy databases that predate this feature.

```sql
CREATE UNIQUE INDEX "idx_doc_mount_points_name_nocase" ON "doc_mount_points" ("name" COLLATE NOCASE);
```

**`name` uniqueness (case-insensitive):** store names form one case-insensitive namespace — no two stores may share a name, even in different casing, because a name is an address (`qtap://` authorities, every doc tool's `mount_point`). `DocMountPointsRepository.create` / `update` refuse a name another store holds with `MountPointNameTakenError` (the mount-points routes answer 409); callers that want a free name pick one with `nextUniqueMountPointName` (` (N)` suffix). The unique NOCASE index is the backstop: `ensureMountPointNameUniqueIndex` (`lib/database/repositories/mount-index-case-repair.ts`) runs on every table init, first suffixing any surviving collisions with `repairMountPointNameCollisions` (keep-oldest wins), then (re)creating the index. NOCASE folds ASCII only; the JS checks fold the rest. A backup restore picks a free name for each incoming store before inserting it.

**Renames and `formerNames`:** a store is identified by `id`; its `name` is an address people and models type, and the operator may change it. Nothing persisted names a store by `name` — `chat_documents.mountPoint`, workspace tabs, search results, scenario sources, console context, link tables and settings all hold the id. What cannot be rewritten is text already written: a `qtap://Old Name/…` address in a chat message or a document, a `mount_point` a character remembers. So a store keeps the names it gave up in `formerNames`, and `matchStoreRef` (`lib/mount-index/store-ref.ts`) — the one function that decides which store a reference means — tries the current name, then the id, then a former name. Three rules (`planFormerNames`, `store-names.ts`) keep that fallback from guessing: a name some store holds now is nobody's former name; a former name belongs to one store, the last to give it up; a store's own name is not among its former names. They are applied by the only writers of the column — `DocMountPointsRepository.create` (strips the new name from every other store, keeps only incoming former names no store holds or held), `update` (a rename goes to `renameStores`; a caller's `formerNames` is ignored) and `renameStores` (one transaction, two-phase so names can swap, former names re-planned for every store; also the repair when called with no renames). An update writes only the columns it names, so a status write can never rewind a rename. `repairMountPointNameCollisions` is the one other writer of `name`: a collision loser's old name is still held by the keeper, so it is nobody's former name. The column is added by in-repo `ALTER TABLE` on first access; a backup carries it as JSON text (`coerceDocMountPointRow`), a `.qtap` export as the optional `formerNames` array. A grep-test (`store-ref-chokepoint.test.ts`) keeps a second reference matcher and a second rename from appearing.

**Character-vault names** (`lib/mount-index/store-names.ts`, applied by `reconcileStoreNames` in `reconcile-store-names.ts`): the store a character's `characterDocumentMountPointId` names is called `<Name> Character Vault` (live characters sharing a name: the holder of the plain name, else the older character, keeps it; each other namesake takes the lowest free ` (N)`). A vault-shaped name is recognised with any number of trailing ` (N)` suffixes. A `storeType = 'character'` store no character points at, still carrying a vault-shaped name, is retired to `<Name> Version <createdAt as YYYY-MM-DDTHHMMSSZ> Store` — unless a character with no vault bears that name, since `ensureCharacterVault` may adopt it. The reconcile runs at boot (after the character-vault backfill), at the end of a restore and a `.qtap` import, and from `CharactersRepository` on create, rename and delete. It is parent-only and renames through `renameStores`, so a swap of names never trips the index and a vault that follows its character through a rename still answers to its old name. The mount-points rename route refuses to rename a live vault (409): rename the character instead.

### doc_mount_folders

```sql
CREATE TABLE "doc_mount_folders" (
    "id" TEXT PRIMARY KEY,
    "mountPointId" TEXT NOT NULL,
    "parentId" TEXT,
    "name" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  );
CREATE UNIQUE INDEX "idx_doc_mount_folders_mp_path" ON "doc_mount_folders" ("mountPointId", "path");
CREATE INDEX "idx_doc_mount_folders_createdAt" ON "doc_mount_folders" ("createdAt" DESC);
CREATE UNIQUE INDEX "idx_doc_mount_folders_mp_parent_name_nocase" ON "doc_mount_folders" ("mountPointId", COALESCE("parentId", ''), "name" COLLATE NOCASE);
```

**`path` uniqueness:** a store has one folder row per path. `idx_doc_mount_folders_mp_path` is UNIQUE on (mountPointId, path), compared exactly (the NOCASE rule below is the one that folds case). The provisioning migrations (`provision-general-mount-v1`, `provision-user-uploads-mount-v1`, `provision-lantern-backgrounds-mount-v1`, `convert-project-files-to-document-stores-v1`) create it, and they run before the repository on every start; `ensureFolderPathUniqueIndex` (`lib/database/repositories/mount-index-case-repair.ts`) runs on every table init and replaces a plain index of that name, from a database older than those migrations, with the unique one. If such a database holds two folder rows with the same path, the plain index is kept and a warning is logged (#750).

Folder rows exist for both kinds of store. Database-backed stores keep their folders only here. Folder-backed (`filesystem` / `obsidian`) stores take their structure from the disk, but indexing a file records its folders as rows too: `linkFilesystemFile` calls `ensureLinkFolderId`, so their links carry a `folderId` like any other. A scan removes a folder-backed store's row whose directory has gone from disk when no link and no surviving folder row is filed under it, deepest first; a directory the walk could not read keeps its rows (`pruneFolderRowsWithoutDirectory`, `lib/mount-index/scanner.ts`). Deleting such a folder through the store browser removes its row as well, including a row whose directory is already gone, provided nothing is filed under it (`deleteEmptyFolder`, `lib/mount-index/folder-ops.ts`). The unique index on (mountPointId, COALESCE(parentId, ''), name COLLATE NOCASE) enforces one folder per parent per name **case-insensitively** — sibling folders may never differ only by casing (the read paths already treat paths case-insensitively, so `Lore` and `lore` would be ambiguous). The COALESCE is required because SQLite treats each NULL as distinct in UNIQUE constraints. Folder resolution is case-preserving: `ensureFolderPath` / `ensureLinkFolderId` reuse an existing case-variant folder and continue under its stored casing. `ensureFolderNocaseUniqueIndex` (`lib/database/repositories/mount-index-case-repair.ts`) runs on every table init — effectively every startup — as a double-check against out-of-band edits: it scans for case-colliding siblings unconditionally (renaming the newer with a ` (N)` suffix, subtree paths and link rows repaired with it) and recreates the index unless a genuine `UNIQUE … NOCASE` definition is already present under that name (existence alone is not trusted — a hand-made stand-in with the right name but the wrong definition is replaced). NOCASE folds ASCII only, and the repair scan groups siblings the same way (`foldStorePath`, `lib/mount-index/store-path-fold.ts`): folders that differ only in non-ASCII case (`Ärger`, `ärger`) are two folders to the index, the lookups and the writers, and the scan leaves them alone. The repair and the index DDL are skipped on a connection that must not be written (a read-only handle, or any handle in the job child: `isReadOnlyHandle`); the parent runs them on its own first access.

### doc_mount_files

```sql
CREATE TABLE "doc_mount_files" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "sha256" TEXT NOT NULL,
  "fileSizeBytes" REAL NOT NULL,
  "fileType" TEXT NOT NULL,
  "source" TEXT DEFAULT 'filesystem',
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);
CREATE INDEX "idx_doc_mount_files_createdAt" ON "doc_mount_files" ("createdAt" DESC);
CREATE INDEX idx_doc_mount_files_sha256 ON doc_mount_files (sha256);
```

A `doc_mount_files` row is the **content identity** for a set of bytes — one row per file's bytes, regardless of how many mount points reference them. Per-mount metadata (relativePath, fileName, folderId, conversion lifecycle, extracted text) lives on `doc_mount_file_links`; bytes for database-backed files live in `doc_mount_documents` (text) or `doc_mount_blobs` (binary), keyed by `fileId`.

`fileType` is one of `'pdf'`, `'docx'`, `'markdown'`, `'txt'`, `'json'`, `'jsonl'`, or `'blob'`. Which text type a file is stored as comes from its name, through the one list of text files (`lib/mount-index/text-file-types.ts`): `.md`/`.markdown` are `'markdown'`, `.json` is `'json'`, `.jsonl`/`.ndjson` are `'jsonl'`, and every other text kind — YAML, HTML, CSS, code, and the diagram files `.svg`, `.mmd`, `.mermaid`, `.dot`, `.gv` (#768) — is `'txt'`. A standalone `.svg` is stored as text only when it is UTF-8 XML of at most 1 MB; otherwise it is a `'blob'`, and so is one from before 5.0 whose link carries `extractedText` (a picture kept in an album, or one that was described), with its hard links: `convert-svg-blobs-to-documents-v1`, and the same conversion on restore and import (`lib/mount-index/svg-blob-conversion.ts`), leave those as they are. `'blob'` is the catch-all for arbitrary binaries with no extracted text representation (images, audio, archives, etc.) — their bytes live in `doc_mount_blobs`. `source` is `'filesystem'` when the bytes are read from disk or `'database'` when they live in `doc_mount_documents` / `doc_mount_blobs`.

**A content row is the bytes, where they are kept, and their kind — nothing a location decides (#398).** Every writer finds its row by `(sha256, source, kind)` (`findContentRow` in `doc-mount-file-links.repository`): kind is text (`markdown`/`txt`/`json`/`jsonl`) or binary (`pdf`/`docx`/`blob`) (`contentKindTypes`, `lib/mount-index/path-utils.ts`), so a document and a blob of the same bytes never share a row, and bytes on disk never share one with bytes in the database. A row is never rewritten to suit one of its locations. What a location reports is derived when it is read, in the one projection (`doc-mount-link-projection.ts`): its `fileType` is the text type its own name says for a text row (`locationFileType` — `notes.md` and `notes.txt` holding the same text are a markdown file and a plain-text one, and a rename touches no shared row), and its `source` is `'database'` whenever the link sits in a database-backed store (`resolveLinkSources`), whatever an older row says. A folder-backed store's link reads its row's `source`: `'filesystem'` for a file on disk, `'database'` for a blob uploaded into the store through the blob route. Before 4.16 a filesystem→database conversion flipped a shared row's `source`, a rename rewrote a shared row's `fileType`, and restore refused a second filesystem link to one row — so two identical files in a folder store lost one on restore. The projection makes those older rows read correctly without a migration, and the next write to such a link moves it to a row of its own. Any number of links may share a row of either source. A filesystem link the scanner re-points at another row (`linkFilesystemFile`) collects the row it left when nothing else uses it.

The `sha256` INDEX is not UNIQUE because pre-refactor databases may carry duplicate sha rows from the days when every (mountPoint, relativePath) was its own file row; the migration deliberately leaves them in place rather than collapsing. `findContentRow` takes the oldest match.

**Invariant (enforced at write time):** `sha256` equals the SHA-256 of the stored bytes. New content rows are minted by `linkBlobContent` in `doc-mount-file-links.repository`, which recomputes the sha from the actual bytes rather than trusting the caller. Any caller-supplied sha that diverges from the actual bytes hash triggers a warning log; the recomputed value wins. The `repair-mount-blob-sha256-from-bytes-v1` migration corrects pre-existing drifted rows. `files.sha256` in the *main* DB carries the same invariant and is joined against this column; it used to hold the pre-transcode *input* hash instead, which broke every such join for transcoded uploads (bug 117, fixed in 4.9.0 by `realign-file-entry-sha256-v1`).

### doc_mount_file_links

```sql
CREATE TABLE "doc_mount_file_links" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "fileId" TEXT NOT NULL,
  "linkGroupId" TEXT,  -- added in 4.8 (add-doc-mount-link-groups-v1): deliberate hard-link group
  "mountPointId" TEXT NOT NULL,
  "relativePath" TEXT NOT NULL,
  "fileName" TEXT NOT NULL,
  "folderId" TEXT,
  "originalFileName" TEXT,
  "originalMimeType" TEXT,
  "description" TEXT DEFAULT '',
  "descriptionUpdatedAt" TEXT,
  "conversionStatus" TEXT DEFAULT 'pending',
  "conversionError" TEXT,
  "plainTextLength" REAL,
  "extractedText" TEXT,
  "extractedTextSha256" TEXT,
  "extractionStatus" TEXT DEFAULT 'none',
  "extractionError" TEXT,
  "chunkCount" REAL DEFAULT 0,
  "allowEmbed" INTEGER DEFAULT 1,
  "allowCharacterRead" INTEGER DEFAULT 1,
  "allowCharacterWrite" INTEGER DEFAULT 1,
  "lastModified" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);
CREATE INDEX "idx_doc_mount_file_links_createdAt" ON "doc_mount_file_links" ("createdAt" DESC);
CREATE INDEX "idx_doc_mount_file_links_linkGroupId" ON "doc_mount_file_links" ("linkGroupId") WHERE "linkGroupId" IS NOT NULL;
CREATE UNIQUE INDEX "idx_doc_mount_file_links_mp_path_nocase" ON "doc_mount_file_links" ("mountPointId", "relativePath" COLLATE NOCASE);
CREATE INDEX "idx_doc_mount_file_links_fileId" ON "doc_mount_file_links" ("fileId");
CREATE INDEX "idx_doc_mount_file_links_mountPointId" ON "doc_mount_file_links" ("mountPointId");
```

One row per visible location of a file (i.e. the hard link). Multiple link rows may point at the same `doc_mount_files` row, meaning the same bytes appear at multiple `(mountPointId, relativePath)` tuples. Per-consumer extraction state (conversion lifecycle, extracted text, chunk count) lives here so two consumers hard-linking the same content can re-extract or re-caption independently.

**`folderId`** names the `doc_mount_folders` row of the link's directory, NULL at the store's root. It has no foreign key, so nothing in the database stops it naming a folder row that is gone; the same is true of `doc_mount_folders.parentId`. The content writers (`linkDocumentContent`, `linkBlobContent`, `linkFilesystemFile`) and `moveLink` derive it from the link's path with `ensureLinkFolderId`, in the transaction that writes the link, and make any missing folder row; `moveLink` does not store the `folderId` its caller passes (#1110). `addLinkAt` does store its caller's. `repair-doc-mount-missing-folder-refs-v1` (5.0.2) re-files by path the links and folders whose folder row is missing. The repair is `repairMissingFolderRefs` (`migrations/lib/missing-folder-refs.ts`). A backup restore runs it too, right after it writes the folders and links (step 22d-i in `restore.ts`), because a restore runs no migrations and an older backup can hold such rows; there each repaired row keeps its archived `updatedAt` (#1118).

**`linkGroupId` is what makes a hard link a hard link — a shared `fileId` is not.** Content rows are addressed by sha256, so two *unrelated* documents with byte-identical content (an empty file, a boilerplate header) land on one `doc_mount_files` row by coincidence; in the field a single row was shared by 36 character vaults. A write must fork those apart, and it does: `linkDocumentContent` / `linkBlobContent` find-or-create a content row for the new sha and repoint the written link at it. Links carrying the same non-null `linkGroupId` were instead linked *deliberately* (`docs link` → `linkFile` → `bindLinkGroup`), and for those the same write fans the new `fileId` out to every group member (`fanOutGroupFileId`), giving POSIX write-through: edit either path, both change. A member in a folder-backed store is passed over: it is a file on disk, and its entry follows that file. It is left in a group with a database link when the store of the other one is converted into the database. `docs copy` deliberately does **not** bind a group — a copy shares a deduped content row until the first write and then goes its own way. Per-link metadata (`description`, `extractedText`) is never fanned out; only the bytes are shared. What is stale is cleared, though: a document written through one member clears `extractedText`, `extractedTextSha256`, `extractionStatus` and `extractionError` on every member it moves whose path is extractable, as on its own link, since a document's content is its text. The album record of a picture (`extractedText` at any other path) stays. Chunks are keyed by `linkId`, so `reindexLinkGroupSiblings` (`lib/mount-index/link-groups.ts`) rebuilds each sibling's chunk set on the parent process after the write commits, and also when the store watcher or `linkFile` finds that a grouped file's bytes were changed outside Quilltap (#1036). `removeLinkTx` (behind `deleteWithGC` and every other link delete) NULLs the group once a single member is left, and so do `clearLinkGroup` and `bindLinkGroup`, the latter for the group a link leaves to join another (5.1, S9.P4), each in the transaction that takes the link out. **No bind leaves a group of one**, and a link bound to itself makes none: a group of one is not a link. (Ones that earlier versions left behind are not repaired, and a restore brings them back.) Nothing else is keyed by a group's id, and the one left behind keeps its content, text and chunks.

Whenever a write repoints a link, the content row it abandoned is collected if nothing else references it (`gcOrphanedFileRow`, shared with `removeLinkTx`). The payload rows in `doc_mount_documents` / `doc_mount_blobs` are deleted explicitly rather than left to `ON DELETE CASCADE`, because that FK only exists on databases whose tables came from `add-doc-mount-file-links-v1` — tables generated from the Zod schema carry no foreign keys at all. Before this landed the abandoned rows were never collected on the write path, and the `add-doc-mount-link-groups-v1` migration sweeps up the backlog.

The UNIQUE index on `(mountPointId, relativePath COLLATE NOCASE)` enforces "one file per location" **case-insensitively** — `Notes.md` and `notes.md` are the same location, matching the path lookups, which all compare through `pathEquals` (`lib/database/repositories/doc-mount-link-projection.ts`: `relativePath = ? COLLATE NOCASE`, the only form this index can serve). The joined link + file row those lookups return is one projection, `LINK_FILE_COLUMNS` with `mapLinkFileRow`, in the same file. Upserts are case-preserving: a database-store write addressed in a different casing updates the existing row and keeps its stored `relativePath`/`fileName`; filesystem-scan writes (`linkFilesystemFile`) instead adopt the on-disk casing, since disk is the source of truth there. `ensureLinkNocaseUniqueIndex` (`lib/database/repositories/mount-index-case-repair.ts`) runs on every table init — effectively every startup — as a double-check against out-of-band edits: it scans for case-colliding rows unconditionally (the newer is renamed `stem (N).ext`) and recreates the index unless a genuine `UNIQUE … NOCASE` definition is already present under that name; the legacy case-sensitive `idx_doc_mount_file_links_mp_path` is dropped on the way. Same ASCII-only rule as the folders index, on both sides: the scan groups paths with `foldStorePath`, so `Café.md` and `CAFÉ.md` are two rows to the index, to `pathEquals`, to the writers and to the scan (#224), and neither is renamed. Like the folders repair, it is skipped on a connection that must not be written. Every link delete goes through `removeLinkTx` / `removeLinksTx` (`deleteWithGC` runs one in a transaction, and the repository's inherited `delete(id)` is `deleteWithGC`; `deleteStoreCascade`, `swapStoreContents` and the orphan reaper use the bulk form, `removeMountLinksTx`): the link's chunks, aliases, meta and subjects (`doc_mount_link_aliases`, `doc_mount_link_meta`, `doc_mount_link_subjects`) are deleted explicitly, a hard-link group left with one member is dissolved, and if it was the last link for its file the file row and its payload go through `gcOrphanedFileRow`. A grep-test (`__tests__/unit/lib/mount-index/delete-path-chokepoint.test.ts`) keeps raw `DELETE FROM doc_mount_*` to the links repository, the cascade, the swap of a store's contents (`swap-store.ts`) and the orphan reaper, and `DELETE FROM doc_mount_file_links` to the links repository alone (shipped migrations under `migrations/scripts/` are exempt). A link changes store only through `moveLink`, which updates the link row (its `folderId` derived from the new path) and its chunks' `mountPointId` in one transaction and then drops both stores' cached chunks. A second link to existing content (a copy or hard link between database-backed stores) is minted only by `addLinkAt`, which copies the source link's caption, extracted text, conversion state and the three policy flags, with `chunkCount` 0 and no `linkGroupId`, and in the same transaction its `doc_mount_link_meta` row less `generationKey` (never its subjects). `sweepOrphanedFiles()` is the defense-in-depth GC for content rows no link references, through the same collector.

**`lastModified` and `createdAt` are per-location and may be caller-supplied.** `LinkDocumentInput` / `LinkBlobInput` take optional `lastModified` (honoured on INSERT and UPDATE) and `createdAt` (INSERT only); `setLinkTimestamps(linkId, …)` moves them without touching bytes. Every ordinary writer omits both and gets `now` — the one caller that supplies them is the document-store sync (`lib/mount-index/sync/`), which must be able to make a link carry the mtime of the file on disk, or the two sides never stop copying to each other. `updatedAt` is the row's own audit column and always moves to `now`; it is not the file's mtime. `descriptionUpdatedAt` is the caption's clock, and the sync uses it as the `<file>.description.md` sidecar's mtime.

**An omitted metadata field on `linkBlobContent`'s UPDATE branch means "keep", not "blank" (bug 155).** `description`/`descriptionUpdatedAt`, `extractedText`/`extractedTextSha256`, and `extractionStatus` join the SET clause only when their input field is present, so a byte-only overwrite — `file-ops.writeDestBytes`, `docs write --force`, the sync's store-side applier — leaves the caption alone. An explicit `description: ''` still clears it. The INSERT branch keeps its blank defaults.

**A repoint zeroes `chunkCount` and deletes the link's chunks (bug 156).** Chunks are keyed by `linkId` and are dropped only when the link is deleted (explicitly — see `doc_mount_chunks` below), so an overwrite used to orphan the previous revision's rows in place while the link went on claiming `chunkCount > 0, conversionStatus = 'converted'` — exactly the predicate `rescanDatabaseMountPoint` uses to decide a link needs nothing done. `linkDocumentContent` now drops them whenever `fileId` actually changes (and `fanOutGroupFileId` does the same for the group members whose content moved), so writers that re-chunk immediately set the real count back moments later and writers that do not are collected by the next rescan. `linkBlobContent` does the blob half. When an overwrite changes the bytes at a path the pipeline extracts text from (`isExtractableBlobPath`: PDF, DOCX, native-text uploads) and the caller passes no `extractedText`, it clears `extractedText`, `extractedTextSha256`, `extractionError` and `conversionError`, sets `extractionStatus = 'none'`, sets `conversionStatus` to the caller's value or else the file type's default (`pending` for pdf/docx, `skipped` for blob), nulls `plainTextLength`, zeroes `chunkCount` and deletes the link's chunks (`retireDerivedBlobState`); hard-link group members at an extractable path whose content moved get the same. `description` is always kept, and on any other blob (an image) the link's text is kept too (bug 155).

The three `allow*` columns are the per-document policy, derived from a markdown document's YAML frontmatter at index time (positive sense: `1` == permissive == the frontmatter default of `true`). `allowEmbed` (frontmatter `embed`) gates inclusion in the embedding pipeline — `0` skips embedding and NULLs any existing chunk vectors, keeps the file's chunks out of every search by meaning while a vector is left (`chunksToFind`), and on a picture keeps Quilltap from sending it to a vision model unasked (`isPictureClosed`; an `.svg` is `0` by its type, which does not count there). `allowCharacterRead` (`character_read`) gates whether LLM characters may read/list/grep/RAG the document — `0` makes it invisible to them (the human operator is unaffected). `allowCharacterWrite` (`character_write`) gates character-initiated mutation. `character_read` is the master gate: the coercion in `lib/doc-edit/document-policy.ts` forces `allowEmbed` and `allowCharacterWrite` to `0` whenever `allowCharacterRead` is `0`, so the stored columns are the *effective* policy (a row with `allowCharacterRead = 0, allowEmbed = 1` should never be written by the normal path). Non-markdown links keep the permissive defaults (no frontmatter to parse), except a hard link of a Markdown file, which its text closes too. A file that was closed so and has lost its Markdown name (converted, moved or copied without it) has only these columns to say it: while one of them is closed though the path does not ask for it (`isClosedBeyondPath`), new text is read for frontmatter as Markdown is, so a save keeps the file closed until the text no longer asks for it. Such a file keeps a row, with no chunks and `conversionStatus = 'skipped'`, even where its store's patterns leave it out of the index. A row of a file on disk with all three closed and `conversionStatus = 'pending'` was closed because the file could not be read when it moved; the next pass that reads it sets the flags from its text. The columns are re-derived whenever the file's text or bytes are stored, on a move, and on every reindex, so editing the frontmatter (operator or on-disk) is the control surface. A Markdown file uploaded as a blob is read for its frontmatter like any other. See `lib/doc-edit/document-policy.ts`, the `add-doc-mount-file-policy-flags-v1` migration, and `close-held-markdown-by-frontmatter-v1` (5.0.4), which closed the uploads, the documents with Windows line ends, and their hard links under other names, that earlier versions had left open. `close-other-text-by-frontmatter-v1` (5.0.6) closed, once, the text files that are not Markdown and whose own text starts with frontmatter saying `character_read: false` or `character_write: false`; it changes no column and no table.

**`conversionError` on a link has a second use.** While a folder-backed store is being converted, and after a Convert that did not finish, a fixed sentence there (`MOVED_BY_CONVERSION`, links repository) marks an entry that the conversion has moved into the database while its file is still in the folder. Without it such an entry looks like an upload. Only `linkDocumentContent` and `linkBlobContent` with `movedByConversion` write it, in the transaction that moves the entry; any other write of the entry's content, and a copy of the entry, drops it. `settleConvertedEntries` (`lib/mount-index/converted-entries.ts`) reads and clears it. `conversionStatus` is not changed by the mark.

### doc_mount_chunks

What the schema translator emits on a fresh install (no foreign keys):

```sql
CREATE TABLE "doc_mount_chunks" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "linkId" TEXT NOT NULL,               -- doc_mount_file_links.id; no FK
  "mountPointId" TEXT NOT NULL,         -- doc_mount_points.id, denormalized; no FK
  "chunkIndex" REAL NOT NULL,
  "content" TEXT NOT NULL,
  "tokenCount" REAL NOT NULL,
  "headingContext" TEXT,
  "embedding" TEXT,                     -- declared TEXT, holds a BLOB (a `blob` column in lib/database/tables/)
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);
```

An instance whose table the pre-4.5 `add-doc-mount-file-links` migration built had `"chunkIndex"` and `"tokenCount"` as `INTEGER`, `"embedding"` as `BLOB` and `FOREIGN KEY ("linkId") REFERENCES "doc_mount_file_links" ("id") ON DELETE CASCADE`; `normalize-upgraded-schema-v1` (4.20) rebuilds it to the statement above, carrying every value and embedding byte for byte. Nothing depends on which shape a database has.

Chunks are keyed by **linkId**, not by fileId — every hard link to a file maintains its own chunk + embedding set so consumers can re-extract independently. **No cascade collects them (#189).** A link delete drops its chunks explicitly (`removeLinkTx` / `removeLinksTx`), emptying a store also drops any chunk still filed under its `mountPointId` whose link is gone, and `reapOrphanedStoreChildren` collects, at boot and in the daily sweep, chunks whose link is gone. That matters because semantic search (`findAllWithEmbeddingsByMountPointIds`) selects chunks by `mountPointId` with no join to the links, so a stranded chunk keeps answering. The `embedding` column stores quantized vectors (see "Embedding BLOB format" in the main-DB section; same codec as `conversation_chunks.embedding`). `mountPointId` is denormalized off the link row for fast per-mount queries and must equal the link's: `moveLink` updates the link and its chunks in one transaction, and the same sweep re-files any chunk whose `mountPointId` differs from its link's (`chunksRefiled` in the sweep's result).

### project_doc_mount_links

```sql
CREATE TABLE "project_doc_mount_links" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "projectId" TEXT NOT NULL,
  "mountPointId" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);
CREATE INDEX "idx_project_doc_mount_links_createdAt" ON "project_doc_mount_links" ("createdAt" DESC);
CREATE UNIQUE INDEX "idx_project_doc_mount_links_proj_mp" ON "project_doc_mount_links" ("projectId", "mountPointId");
CREATE INDEX "idx_project_doc_mount_links_mountPointId" ON "project_doc_mount_links" ("mountPointId");
```

Both indexes are ensured by the repository on first table access (`OwnerDocMountLinksRepository.onTableEnsured`, `lib/database/repositories/owner-doc-mount-links.repository.ts`), not only by the `convert-project-files-to-document-stores` migration, which has nothing to do on a fresh install. Where the unique index is missing, exact duplicate `(projectId, mountPointId)` rows are removed first, keeping the oldest (ties by id). `link()` reads before it inserts; a caller that loses a race takes the constraint violation and resolves to the row that won. Skipped on a connection that must not be written (the job child).

Note: `projectId` references the `projects` table in the main database. Cross-database foreign keys are not enforced by SQLite; referential integrity is maintained at the application layer.

### group_doc_mount_links

A group's *additional linked* stores (the official store is recorded on the
`groups` row as `officialMountPointId`, not here). Direct analogue of
`project_doc_mount_links`.

```sql
CREATE TABLE IF NOT EXISTS "group_doc_mount_links" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "groupId" TEXT NOT NULL,
  "mountPointId" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);
-- UNIQUE(groupId, mountPointId) prevents duplicate links and serves
-- groupId-prefix lookups (so no separate groupId index is kept).
CREATE UNIQUE INDEX IF NOT EXISTS "idx_group_doc_mount_links_group_mount"
  ON "group_doc_mount_links" ("groupId", "mountPointId");
CREATE INDEX IF NOT EXISTS "idx_group_doc_mount_links_mountPointId"
  ON "group_doc_mount_links" ("mountPointId");
```

The same repository base ensures both indexes on first table access, so a database where `create-group-join-tables-v1` did not run (the tables already existed) still has them; duplicates are removed first, as for projects.

Note: `groupId` references the `groups` table in the main database. Cross-database foreign keys are not enforced by SQLite; referential integrity is maintained at the application layer.

### group_character_members

Many-to-many membership between characters and groups. `findByCharacterId` is the
hot path for per-responding-character tier resolution, so `characterId` is
indexed.

```sql
CREATE TABLE IF NOT EXISTS "group_character_members" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "groupId" TEXT NOT NULL,
  "characterId" TEXT NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);
-- characterId is the hot path for per-responding-character tier resolution.
CREATE INDEX IF NOT EXISTS "idx_group_character_members_characterId"
  ON "group_character_members" ("characterId");
-- UNIQUE(groupId, characterId) prevents duplicate memberships and serves
-- groupId-prefix lookups (so no separate groupId index is kept).
CREATE UNIQUE INDEX IF NOT EXISTS "idx_group_character_members_group_char"
  ON "group_character_members" ("groupId", "characterId");
```

Both indexes are created by `create-group-join-tables-v1` and, since 4.20, by `GroupCharacterMembersRepository.onTableEnsured` on first table access (removing the later copy of any duplicate membership first), so a table the repository made before that migration was asked has them too.

Before 4.20, `create-group-join-tables-v1` created both group tables with `"id" TEXT PRIMARY KEY`, which lets SQLite store a NULL id; the generated DDL a new instance gets says `NOT NULL`. `rebuild-group-join-tables-not-null-id-v1` (4.20, #767) rebuilds an older table in one transaction under the generated statements, with its rows and indexes, and leaves alone a table that holds a NULL id.

Note: both `groupId` and `characterId` reference tables in the main database (`groups`, `characters`). Cross-database foreign keys are not enforced by SQLite; referential integrity is maintained at the application layer.

### doc_mount_link_aliases

```sql
CREATE TABLE IF NOT EXISTS "doc_mount_link_aliases" (
  "legacyFileId" TEXT PRIMARY KEY,   -- a retired files.id
  "linkId" TEXT NOT NULL,            -- doc_mount_file_links.id
  "matchedBy" TEXT NOT NULL,         -- 'recorded' (files.mountLinkId, or a link the boot step wrote for the row) | 'inferred' (store, content, name, time) | 'backup' (content hash from an older backup; quilltap maintenance relink-from-backup)
  "createdAt" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_doc_mount_link_aliases_link" ON "doc_mount_link_aliases" ("linkId");
```

Added in 4.17 (refactor file identity, Phase 4). One row per retired `files.id` that the reference rewrite re-addressed to a link: `retarget-file-references-to-links-v1` writes them for `mount-blob:` rows, the boot step `settleLegacyFileReferences` for the disk-keyed rows it files into a store, and (from Phase 5) restore for the rows of a backup made before the rewrite (matched by restore's file fold, `foldLegacyFileRows`, over the backup's own rows and links; keyed by the row's id in the backup, and also by its id here when a new-account restore gave it another). **Permanent.** An `inferred` alias is the migration's one-to-one match: among the key's store's links to the row's content (`photos/` links only when the store has no other), leaving out links another row recorded or was already given, each row gets the link nearest it by file name then creation time (`matchLegacyRowsToLinks`, `lib/file-storage/legacy-row-link.ts`); when there are more rows than links, a row left over shares the link it most likely made. A row whose bytes are gone, or whose content no link in its key's store holds, has no alias.

- **Read** by `resolveStoredFile(…, { fromText: true })` (`lib/files/stored-file-ref.ts`), after the link step, for ids found in text Quilltap cannot rewrite (old `/api/v1/files/<id>` URLs in prose, uuids in old tool results); by the item pictures' reference matching (`resolvePictureRefs`, `findLinkIdsByLegacyFileIds`) for a stored reference that is still a retired id; by a wardrobe transfer (`findLegacyFileIdsByLinkId`, so an item still holding a retired id keeps its picture); and whole by the boot step (`findAllWithLiveLink`, which skips a malformed row with a warning). Importers and restore never translate ids through it. From 4.19 (Phase 11) there is no `files` row to read it "with the row in hand"; the row-in-hand helpers (`linkIdForFileRow`, `linkIdsForFileRows`, `findFileRowForId`) are gone.
- **Written** only with `INSERT OR IGNORE` (`DOC_MOUNT_LINK_ALIASES_INSERT_SQL`): by the migration, by `DocMountLinkAliasesRepository.addAliases` (the boot step; restore, both for the aliases a backup carries and for the rows of an older backup it re-addresses). An alias is never replaced.
- **Deleted** with its link: `removeLinkTx` / `removeLinksTx` delete a link's aliases in the same transaction, so an alias never names a link that is gone (an old prose URL for a deleted file answers 404). A replace-mode restore and "delete all data" empty the table with the other mount-index tables.
- **Not minted from the Zod schema** (`DocMountLinkAliasSchema`): its key is `legacyFileId`, not `id`. DDL single source: `lib/database/backends/sqlite/doc-mount-link-aliases-ddl.ts`; the repository (`doc-mount-link-aliases.repository.ts`) and the migration both create it through `ensureDocMountLinkAliasesTable`, never on a read-only handle.
- **Backups** carry it as `data/doc-mount-link-aliases.json` (optional on restore; no format change). A replace-mode restore puts each row back as it was; a new-account restore remaps `linkId` with the links it travels beside, drops an alias whose link the backup does not carry, and keeps `legacyFileId` verbatim (the text that quotes it is not rewritten). `.qtap` exports do not carry it: the retired ids are this instance's.

### doc_mount_link_meta and doc_mount_link_subjects

```sql
CREATE TABLE IF NOT EXISTS "doc_mount_link_meta" (
  "linkId" TEXT PRIMARY KEY,               -- doc_mount_file_links.id
  "category" TEXT NOT NULL,                -- FileCategoryEnum less BACKUP and ARCHIVE
  "source" TEXT NOT NULL,                  -- UPLOADED | GENERATED | IMPORTED | SYSTEM
  "width" INTEGER,                         -- measured from the stored bytes
  "height" INTEGER,
  "generationPrompt" TEXT,
  "generationModel" TEXT,
  "generationRevisedPrompt" TEXT,
  "generationKey" TEXT,                    -- avatar cache key; derived only by lib/image-gen/avatar-cache.ts
  "generationModeration" TEXT,             -- GenerationModerationEnum
  "tags" TEXT NOT NULL DEFAULT '[]',       -- JSON array of ids
  "refiledFromFolder" TEXT,                -- 4.19: the folder a file re-filed under Uploads recovered/ or restored/ was filed under
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_doc_mount_link_meta_generationKey"
  ON "doc_mount_link_meta" ("generationKey") WHERE "generationKey" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "doc_mount_link_subjects" (   -- was files.linkedTo
  "linkId" TEXT NOT NULL,                  -- doc_mount_file_links.id
  "subjectId" TEXT NOT NULL,               -- a chat, message, character, item, project… (untyped)
  "createdAt" TEXT NOT NULL,
  PRIMARY KEY ("linkId", "subjectId")
);
CREATE INDEX IF NOT EXISTS "idx_doc_mount_link_subjects_subject"
  ON "doc_mount_link_subjects" ("subjectId");
```

Added in 4.18 (refactor 4.17 file identity, Phase 7). What a `files` row knows about a stored file that its link does not, kept beside the link: one meta row per link, and one subject row per id the file is "for" (`files.linkedTo`). The rest of a row already has a home on the link, its content row or its store (§5.5 of the spec). No foreign keys.

- **`refiledFromFolder` (4.19, Phase 11).** For a file Quilltap re-filed into Quilltap Uploads under `recovered/` (the start-up filing of a pre-4.17 loose file), `restored/` (restore's replay of a pre-4.18 backup's row) or `imported/`, the folder it was filed under before (`/story-backgrounds/`), which its path no longer says. Read only by `filedFolderPaths` (`lib/files/refiled-folder.ts`), and only for a link under one of those folders. Written by those paths through the bridge's `meta` or `setRefiledFromFolder` (only where none is set), and by `move-file-row-facts-onto-links-v1` from the retired rows. Added to a table made before 4.19 by `ensureDocMountLinkMetaTables` (an `ALTER TABLE … ADD COLUMN` when it is missing). Copied by `addLinkAt` with the other descriptive columns; carried by `.qtap` exports in the meta record.
- **A project as a subject (4.19, Phase 11).** A file filed for a project whose link is outside the project's own store (an older file in Quilltap Uploads or a folder-backed store) carries the project's id as a subject: `findProjectFileStats` counts a project's files as the links with meta in its own store plus the links that carry its id, one file once. Project `remove-file` takes the subject off; a project delete takes it off every link (`takeIdOffFiles`, `lib/file-storage/deleted-ids.ts`; a frozen store's files keep it until the store is unfrozen).
- **The stored file's only record from 4.18 (Phase 8 part 2); the `files` table went in Phase 11 (4.19).** Phase 7 wrote them beside the `files` rows (a dual write); the readers moved onto them in Phase 8 part 1 and the writers stopped writing rows in part 2 (see `files`). Every writer that stores a file hands its storage bridge `meta` and `subjects` (`LinkMetaWrite`, `lib/schemas/mount-index.types.ts`), and the bridge writes them in the parent with the link, immediately after `storeMountFile` returns (`writeLinkMeta`, `lib/file-storage/link-meta-write.ts`, called by `writeStoreBlob` and the character vault's main-avatar path). A job handler's meta crosses with its host-RPC call, so it is never a buffered write. A generated picture's are built by `linkMetaForGenerated` (`lib/files/generated-file-row.ts`); every other writer maps the fields it knows with `linkMetaFromFileRow` (`lib/files/link-meta-from-row.ts`). A bridge write that re-points a link at new bytes (`overwrite`) replaces the descriptive columns and keeps `createdAt`.
- **Later additions** are ordinary repository writes (buffered in the job child): `addSubject` for the message a picture is posted in (the finalizer, operator post, tool execution, the Lantern writer), `addSubjects` when a reused upload gains a chat (the chat and image upload dedupe, which finds the content with `findStoredFilesBySha256`), `addTag` / `removeTag` for tag edits (a deleted tag is removed from every link's meta through `findByTag`; tag usage counts are `findTagUsageCounts`), and `addLinkMeta` (`INSERT OR IGNORE`) when the boot step files an older row into a store. Every insert lands only while its link exists (`WHERE EXISTS` on `doc_mount_file_links`).
- **Backfill.** `copy-file-metadata-beside-links-v1` (4.18) copies every `files` row that is not `ARCHIVE` or `BACKUP` onto its link: the recorded `mountLinkId` while that link exists, else the link its alias names while that link exists. A recorded row is written before an aliased one, all with `INSERT OR IGNORE`, so when rows share a link the first row's meta stands and the subjects are every row's `linkedTo` together. `resumable`; a second run changes nothing. `files.description` was not copied here; `move-file-row-facts-onto-links-v1` (4.19) copied it to the link's caption.
- **Deleted** with the link: `removeLinkTx` / `removeLinksTx` delete its meta and subjects in the same transaction. `moveLink` keeps both (the link keeps its id). `addLinkAt` copies the meta to the new link in its transaction, less `generationKey` (a roll is one link), and not the subjects (a copy in an album is not the chat's attachment). A replace-mode restore and "delete all data" empty both tables with the other mount-index tables.
- **Not minted from the Zod schemas** (`DocMountLinkMetaSchema`, `DocMountLinkSubjectSchema`): the meta key is `linkId`, the subjects key is composite and the `generationKey` index is partial, none of which `generateDDL` expresses. DDL single source: `lib/database/backends/sqlite/doc-mount-link-meta-ddl.ts`; the repository (`DocMountLinkMetaRepository`, `doc-mount-link-meta.repository.ts`: `findByLinkIds`, `findByGenerationKey`, `findLinksBySubject(s)`, and from Phase 8 `findSubjectsByLinkIds`, `findByTag`, `findGeneratedImages`, `findInMountPoints` and `findModerationBySha256s` (the uncensored badge's one query over meta, links and content); the writers above; `addRows` for restore) and the migration create them through `ensureDocMountLinkMetaTables`, never on a read-only handle. Readers that want a stored file whole take `lib/files/stored-file-records.ts` (`findStoredFilesByLinkIds`, `findStoredFilesBySubject(s)`, and `findStoredFilesBySha256`, the content lookup over `DocMountFileLinksRepository.findBySha256` (#659): every live link to some bytes, in any store, with its meta; the link with its content and its meta). The store listing (`listForBrowser`) joins a summary of each link's meta in its own query. Subjects are taken off a link that stays only by `DocMountFileLinksRepository.removeSubjects` (dissociating a file before a delete), since raw mount-index deletes stay in that repository. 
- **Backups** carry them as `data/doc-mount-link-meta.json` and `data/doc-mount-link-subjects.json` (optional on restore; no format change; `tags` travels as the JSON text SQLite holds and is parsed when the archive is read). Restore puts the rows back with `INSERT OR IGNORE` for links it restored; a new-account restore remaps `linkId` with the links, and the tags and subject ids by the same polymorphic remap as `files.tags` / `linkedTo`. For a backup made before 4.18, which carries none, restore's file fold (`foldLegacyFileRows`, `lib/backup/restore/legacy-migrations.ts`) plans each carried row's meta and subjects onto the archived link it matches the row to, and restore writes them right after the backup's own (`INSERT OR IGNORE`); a link the backup carries meta for keeps the backup's meta and subjects whole. A replayed row's bridge writes its meta with the new link. From 4.19 restore writes no `files` row: a pre-4.19 backup's rows are folded onto links (their caption, project subject and re-filed folder too), and a 4.19 backup carries no `data/files.json`.
- **`.qtap` exports (4.18, refactor 4.17 Phase 10).** A `files` export is every live link with meta (its folder never decides; archive bundles are not links and never travel in one), each a `library_file` record (link id, file names, MIME types, file type, sha256, size, caption, folder, store kind, the project whose own store holds it, its meta and its subjects) followed by its bytes as `file_blob` / `file_blob_chunk` keyed by the link id (`lib/export/library-files.ts`). A `document-stores` or `characters` export follows each document or blob whose link has meta with a `doc_mount_link_meta` record (meta and subjects). Import writes a `library_file`'s meta, subjects and caption beside the link it writes, and a store's records onto the links its store phase wrote (`addRows`; tags through the tag map, subjects through the id maps, an unknown subject kept). `.qtap` exports never carry aliases.

### doc_mount_documents

```sql
CREATE TABLE "doc_mount_documents" (
  "id" TEXT PRIMARY KEY NOT NULL,
  "fileId" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "contentSha256" TEXT NOT NULL,
  "plainTextLength" REAL NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);
CREATE INDEX "idx_doc_mount_documents_createdAt" ON "doc_mount_documents" ("createdAt" DESC);
CREATE UNIQUE INDEX "idx_doc_mount_documents_fileId" ON "doc_mount_documents" ("fileId");
```

Text content for database-backed files. Content-addressable: one document row per `doc_mount_files` row (UNIQUE on `fileId`). Per-link metadata (relativePath, fileName, folderId, lastModified) lives on `doc_mount_file_links` — multiple hard links may reference the same document. When the last link goes away `gcOrphanedFileRow` deletes the document explicitly (the generated table has no foreign key to cascade from). `contentSha256` mirrors `doc_mount_files.sha256` for sanity.

### doc_mount_blobs

```sql
CREATE TABLE IF NOT EXISTS "doc_mount_blobs" (
  "id" TEXT PRIMARY KEY,
  "fileId" TEXT NOT NULL REFERENCES "doc_mount_files"("id") ON DELETE CASCADE,
  "sha256" TEXT NOT NULL,
  "sizeBytes" INTEGER NOT NULL,
  "storedMimeType" TEXT NOT NULL,
  "data" BLOB NOT NULL,
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "idx_doc_mount_blobs_fileId"
  ON "doc_mount_blobs" ("fileId");
```

**Image bytes are normalized on write (4.10+).** Every insert goes through
`DocMountFileLinksRepository.linkBlobContent`, which calls
`normalizeLinkBlobImage` (`lib/mount-index/normalize-blob-image.ts`) before
hashing: bitmaps (PNG/JPEG/GIF/TIFF/HEIC/AVIF) and **large lossless WebP**
are transcoded to lossy WebP, and `storedMimeType`, `relativePath` and
`fileName` are rewritten to match. Lossy WebP and non-images pass through
untouched. This is a chokepoint, not a courtesy — it replaced per-call-site
transcoding that eight write paths skipped. The only opt-out is
`normalizeImages: false`, used solely by `.qtap` import and archive rehydrate,
where bytes must round-trip exactly.

`sha256` is always recomputed from the stored bytes, so it describes what is
actually in `data`. The `recompress-oversized-mount-blobs-v1` migration
re-encoded rows written before the chokepoint existed (moving the matching
`files` row's `sha256`, `mimeType` and `size` with it); it deliberately leaves
`relativePath` alone (a `.png` may hold WebP bytes), because stored Markdown
references the path and the serving routes take `Content-Type` from
`storedMimeType`.

Binary assets for **any** mount point type. Content-addressable: one blob row per `doc_mount_files` row (UNIQUE on `fileId`). Per-link metadata (relativePath, originalFileName, originalMimeType, description, extractedText) lives on `doc_mount_file_links` so a hard-linked image can carry different descriptions or extraction results in two different mounts without disturbing the bytes themselves. Bitmap images and oversized lossless WebP are transcoded to lossy WebP on write using `sharp` (see the normalization note above); lossy WebP, SVG and other MIME types are stored as-is. `storedMimeType` is what `data` actually contains, as the first link to those bytes was typed. The repository's joined view (`findByMountPointAndPath`, `findByLinkId`, `listByMountPoint`) answers each link's own `originalMimeType` instead, unless the row's type is a bitmap (which the transcode may have changed) or the link's says nothing.

Cascade off `doc_mount_files` reaps the blob row (and its bytes) when the last link goes away. The extraction lifecycle (`extractedText`, `extractedTextSha256`, `extractionStatus`, `extractionError`) is no longer on this table — it moved to `doc_mount_file_links` so each consumer can override.

**Invariant (enforced at write time):** `doc_mount_blobs.sha256` equals the SHA-256 of the `data` bytes stored in that row, recomputed by `linkBlobContent` in `doc-mount-file-links.repository` at write time. Callers supply a sha as a hint (used for the pre-write dedup check against `doc_mount_files.sha256`), but the value written to `doc_mount_blobs.sha256` is always the result of hashing the actual bytes. A mismatch between the caller's hint and the recomputed value is logged as a warning. The `repair-mount-blob-sha256-from-bytes-v1` migration corrects pre-existing drifted rows.

---

## Notes

- **Three triggers, no views.** The main database has three triggers on `chat_messages` that keep the message search index current: `chat_messages_fts_ai` (after insert), `chat_messages_fts_ad` (after delete) and `chat_messages_fts_au` (after an update of `content`). Their DDL is in `lib/database/backends/sqlite/chat-message-fts.ts`, the only place that spells it. The mount-index and LLM-logs databases have no triggers, and no database has a view.
- **No foreign key constraints** are defined between tables (referential integrity is enforced at the application layer), except `tfidf_vocabularies.profileId → embedding_profiles.id`, `conversation_annotations.chatId → chats.id`, and `conversation_chunks.chatId → chats.id` with `ON DELETE CASCADE`.
- All `TEXT DEFAULT '[]'` and `TEXT DEFAULT '{}'` columns store JSON. The application parses them with Zod schemas.
- All IDs are UUIDs stored as TEXT.
- All timestamps (`createdAt`, `updatedAt`) are ISO 8601 strings.
- Columns added by migrations appear after the original `CREATE TABLE` columns (SQLite `ALTER TABLE ADD COLUMN` appends to the end). `chat_messages.reasoningContent` / `reasoningSegments` were added by `add-chat-message-reasoning-columns-v1`.
- `chat_messages.reasoningContent` (full chain-of-thought) and `reasoningSegments` (JSON array of `{ anchorOffset, content, seq }` positioning blocks) hold reasoning models' "thinking". They are **DISPLAY ONLY** — surfaced in the Salon but never re-fed to any model as history, summary, or memory. The only in-request reuse of reasoning is the in-turn tool round-trip, which uses an in-memory value, not these columns.
- The `request` and `response` columns in `llm_logs` contain full JSON payloads of the LLM API calls; these can be large.
- **Owner columns (`userId`).** Quilltap has one user per instance, `ffffffff-ffff-ffff-ffff-ffffffffffff`. Fifteen tables keep a `userId` column: `api_keys`, `background_jobs`, `characters`, `chats`, `connection_profiles`, `embedding_profiles`, `embedding_status`, `files`, `image_profiles`, `plugin_configs`, `prompt_templates`, `roleplay_templates`, `tags`, `tfidf_vocabularies` (main) and `llm_logs` (LLM logs); `folders` and `chat_settings` had one until `drop-legacy-folders-table-v1` and `drop-chat-settings-table-v1` dropped them. All are `NOT NULL` but the two template tables'. The unique keys that include it are `connection_profiles`, `image_profiles` and `embedding_profiles (userId, lower(trim(name)))`, `tags (userId, nameLower)` and `plugin_configs (userId, pluginName)`. **Since 4.17 the columns are legacy: no schema declares `userId`, nothing reads or filters by it, and exports and backups no longer carry it.** They stay physically (dropping a column a unique key names means rebuilding the table). The insert fills them: `SQLiteCollection.insertOne` / `insertMany` set `userId` to the single user's id on every table in `LEGACY_OWNER_COLUMN_TABLES` (`lib/database/legacy-owner-columns.ts`: the thirteen `NOT NULL` tables above) that physically has the column, checked once per table, whatever the row carries. Every repository write reaches those two builders, the dedicated databases' and the parent's apply of the job child's buffered writes included. The template tables are not registered: a built-in and every user template created from 4.17 have a `NULL` owner, and built-ins are told apart by `isBuiltIn` alone. Restore and import take a legacy `userId` off the rows of an older file (`withoutLegacyOwner`). Until 4.17, lists, exports, backups and a replace-mode restore's delete pass read rows by the single user's id, so `rehome-retired-user-rows-v1` (4.17) gives every row saved under another id to the single user: every table above but `users` (not `chat_settings`, nor `folders` before its drop); in the template tables only rows with `isBuiltIn = 0` (a user-made row with a `NULL` owner too). On a collision a profile of any kind or a tag is renamed with a ` (2)`, ` (3)` … suffix (`makeUniqueProfileName`), a plugin config the single user already has for that plugin is deleted (it was never read), and a moved default profile loses its `isDefault` flag when the single user already has a default of that kind. `UsersRepository.migrateUserId` (folding a legacy user into the single user) moves the same tables through the same code, `lib/database/rehome-owner-rows.ts`.

## Key source files

| File | Purpose |
|------|---------|
| `lib/database/backends/sqlite/client.ts` | Main DB connection, encryption key, PRAGMAs |
| `lib/database/backends/sqlite/sibling-database.ts` | The two sibling databases (mount index, LLM logs): their specs (`MOUNT_INDEX_DATABASE`, `LLM_LOGS_DATABASE`) and their open-handle and degraded state on `globalThis` |
| `lib/database/backends/sqlite/sibling-client.ts` | `createSiblingClient`: the one open / cold-open retry / degrade / close for both sibling databases |
| `lib/database/backends/sqlite/database-protection.ts` | `createDatabaseProtection`: integrity check and WAL checkpoints for all three databases |
| `lib/database/backends/sqlite/prepare-connection.ts` | `prepareConnection`: keys a sibling or read-only connection, registers its SQL functions, and verifies it |
| `lib/database/backends/sqlite/llm-logs-client.ts` | LLM logs DB connection: a `createSiblingClient` instance under the existing export names |
| `lib/database/backends/sqlite/mount-index-client.ts` | Mount index DB connection: a `createSiblingClient` instance under the existing export names |
| `lib/database/backends/sqlite/mount-index-file.ts` | `openOrCreateMountIndexFile`: the one place that makes the mount index file, when the main database names no store |
| `lib/database/backends/sqlite/backend.ts` | Backend lifecycle, initialization |
| `lib/database/config.ts` | Config schema and path resolution |
| `lib/database/manager.ts` | Singleton database manager |
| `lib/startup/dbkey.ts` | Pepper lifecycle and `.dbkey` management |
| `lib/paths.ts` | Centralized path resolution |
| `migrations/` | All migration scripts |
| `migrations/bootstrap/` | The bootstrap that creates a new instance's three databases at the current schema, and its generated snapshot `current-schema.generated.json` |
| `docs/developer/DATABASE_ENCRYPTION.md` | Encryption architecture details |
