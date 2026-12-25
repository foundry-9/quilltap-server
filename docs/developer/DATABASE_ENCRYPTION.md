# Database Encryption

This document describes Quilltap's database-at-rest encryption system: ChaCha20-Poly1305 page encryption from SQLite3 Multiple Ciphers. For user-facing documentation, see [help/database-protection.md](../../help/database-protection.md).

## Overview

All Quilltap databases are encrypted at rest using **ChaCha20-Poly1305**, the default cipher of [SQLite3 Multiple Ciphers](https://utelle.github.io/SQLite3MultipleCiphers/), compiled into the `better-sqlite3-multiple-ciphers` npm package (aliased as `better-sqlite3`). Every page on disk is encrypted with ChaCha20 and authenticated with a Poly1305 tag, so a page that has been altered or decrypted with the wrong key fails to read rather than returning garbage. Every byte on disk is encrypted — there is no plaintext window after initial setup. This replaces the earlier approach of per-field AES-256-GCM encryption on individual API key values.

### Key Concepts

| Term | Description |
|------|-------------|
| **Pepper** | A 32-byte random value (44-char base64 string) used as the database key. Lives in `process.env.ENCRYPTION_MASTER_PEPPER` at runtime. |
| **`.dbkey` file** | A JSON file on disk that stores the pepper, encrypted with AES-256-GCM. Located at `<data-dir>/quilltap.dbkey`. One per instance. |
| **Passphrase** | An optional user-supplied string used to derive the AES key that wraps the pepper inside the `.dbkey` file. When omitted, an internal sentinel (`__quilltap_no_passphrase__`) is used instead — the `.dbkey` file is always encrypted. |

All three databases — main (`quilltap.db`), LLM logs (`quilltap-llm-logs.db`), and mount index (`quilltap-mount-index.db`) — open with the same pepper, unwrapped from the one `quilltap.dbkey`. Each client module reads `ENCRYPTION_MASTER_PEPPER` rather than a key file of its own.

> **Historical note.** Before 4.8.1, `changePassphrase()` also wrote a byte-identical copy to `quilltap-llm-logs.dbkey` — the remnant of a per-database-key design that was never built. Nothing ever read it, and because the other two writers of the main key file (`setupDbKey`, `storeEnvPepperInDbKey`) did not touch it, it could hold a stale wrapping. The write was removed; the file is inert wherever it still exists. See [Bug 60](https://github.com/foundry-9/quilltap-server/blob/dd200c695d4472ad4a268602b5a57e16dd09ca0d/docs/developer/bugs/fixed/bug-60-phantom-per-database-key-files.md).

## Architecture

### Source Files

```
lib/startup/
├── dbkey.ts                  # pepper lifecycle: the state machine around the key file
├── dbkey-file.ts             # .dbkey format, read/write, wrap/unwrap (pure; shared with the CLI)
├── pepper-crypto.ts          # AES-256-GCM + PBKDF2 string primitives
├── db-encryption-state.ts    # Detects whether a DB file is encrypted or plaintext
├── db-encryption-converter.ts # Converts plaintext DBs to encrypted format
├── startup-state.ts          # Global startup state machine (includes locked mode)
└── pepper-vault.ts           # Legacy pepper vault (migration support only)

lib/database/backends/sqlite/
├── client.ts                 # Main DB connection
├── sibling-client.ts         # createSiblingClient(): opens the mount-index and LLM logs connections
├── sibling-database.ts       # The two sibling databases' specs and handle/degraded state
├── llm-logs-client.ts        # LLM logs DB connection (instance of sibling-client)
├── mount-index-client.ts     # Mount-index DB connection (instance of sibling-client)
├── prepare-connection.ts     # prepareConnection(): key, SQL functions, verify probe for sibling and read-only connections
├── readonly-query-client.ts  # Read-only connections for run_sql
├── child-client.ts           # The job child's readonly connection
└── sqlcipher-key.ts          # applySqlcipherKey() — the one place the pepper becomes a key pragma

server/routes/v1/system/unlock/
└── route.ts                  # Unlock/setup/change-passphrase API endpoints

web/src/app/surfaces/settings-cards/system/
└── encryption-passphrase-card.ts   # Settings UI for changing the passphrase

migrations/scripts/
├── drop-api-key-encryption-columns.ts  # Removes legacy per-field encryption columns
└── drop-pepper-vault.ts               # Drops legacy pepper_vault table
```

### How the Key Reaches the Database

The pepper flows from the `.dbkey` file to the database connection:

```
.dbkey file → PBKDF2 decrypt → process.env.ENCRYPTION_MASTER_PEPPER (base64)
                                        ↓
                              Buffer.from(pepper, 'base64').toString('hex')
                                        ↓
                              PRAGMA key = "x'<hex>'"
```

A raw key (`x'...'`, 64 hex digits) is used as the 256-bit ChaCha20 key directly: SQLite3 Multiple Ciphers skips its own PBKDF2-SHA256 pass (the `kdf_iter` it would otherwise run), since the pepper is already 32 random bytes. The per-database 16-byte salt is still generated and stored in the file header. The key is set as the very first pragma, before any other pragma or query touches the file. No `PRAGMA cipher` is issued, so the driver's default (`chacha20`, `legacy = 0`) applies.

Every connection — main, LLM logs, mount index, the job child's readonly connection, and ad-hoc maintenance connections — keys itself through `applySqlcipherKey()` in `lib/database/backends/sqlite/sqlcipher-key.ts`. The mount index and LLM logs connections (`sibling-client.ts`) and the read-only `run_sql` connections (`readonly-query-client.ts`) reach it through `prepareConnection()` (`prepare-connection.ts`), which then reads page 1 so a wrong key fails at open; `client.ts` and `child-client.ts` call it directly:

```typescript
export function applySqlcipherKey(db: DatabaseType): boolean {
  const sqlcipherKey = process.env.ENCRYPTION_MASTER_PEPPER;
  if (!sqlcipherKey) return false;
  const keyHex = Buffer.from(sqlcipherKey, 'base64').toString('hex');
  db.pragma(`key = "x'${keyHex}'"`);
  return true;
}
```

> **Naming.** `applySqlcipherKey`, `sqlcipher-key.ts`, the `.pre-sqlcipher.bak` backup and a few other identifiers say "SQLCipher" for historical reasons. The databases are not SQLCipher-format files, and the `sqlcipher` command-line tool cannot open them.

## The `.dbkey` File Format

The `.dbkey` file is a JSON document containing all cryptographic parameters needed to decrypt the pepper:

```json
{
  "version": 1,
  "algorithm": "aes-256-gcm",
  "kdf": "pbkdf2",
  "kdfIterations": 600000,
  "kdfDigest": "sha256",
  "salt": "<hex>",
  "iv": "<hex>",
  "ciphertext": "<hex>",
  "authTag": "<hex>",
  "pepperHash": "<hex>"
}
```

| Field | Purpose |
|-------|---------|
| `version` | Schema version for forward compatibility (currently `1`) |
| `algorithm` | Always `aes-256-gcm` — authenticated encryption |
| `kdf` / `kdfIterations` / `kdfDigest` | PBKDF2 parameters: 600,000 iterations of SHA-256 |
| `salt` | 32-byte random salt for PBKDF2 (hex-encoded) |
| `iv` | 16-byte random IV for AES-GCM (hex-encoded) |
| `ciphertext` | The encrypted pepper (hex-encoded) |
| `authTag` | GCM authentication tag for tamper detection (hex-encoded); must be the full 16 bytes |
| `pepperHash` | SHA-256 of the plaintext pepper — used for verification, not decryption |

### Security Properties

- **File permissions**: Set to exactly `0o600` (owner read/write only) by every safe write, whatever the umask or the old mode. The owner is kept: when the existing file's uid/gid differ from the writer's, the temporary file is `fchown`ed to them before the rename. A key file the process may not write (`access W_OK`) is refused, as before.
- **Atomic writes**: Every write goes through `writeDbKeyFileContent` (`lib/startup/dbkey-file.ts`): a temporary file beside the key file, `fchmod` 0600, flushed, renamed over it, and the folder flushed where the platform allows. A crash or a full disk mid-write leaves the whole old file. A symlinked key file is written through to its target (a relative link read against the real folder that holds it). Hard links, extended attributes and ACLs are not carried across a replacement.
- **In-place fallback**: where a rename is impossible (an existing key file, and the safe write failed with `EBUSY`, `EXDEV`, `EACCES`, `EPERM` or `EROFS`, or the owner could not be kept: a single-file bind mount, an unwritable folder, a file held open on Windows), the bytes are written in place and flushed, owner and mode unchanged, with a warning that the write was not crash-safe. Never on `ENOSPC`, `EIO` or any other failure.
- **Opaque design**: The file does not reveal whether a user passphrase was used. The `hasPassphrase` field was intentionally removed to prevent information leakage — an attacker cannot determine whether to attempt cracking a passphrase.
- **Tamper detection**: The GCM auth tag ensures that any modification to the file (including the ciphertext, IV, or salt) causes decryption to fail.
- **Fresh random values**: Each encryption operation generates a new random salt and IV, even when re-wrapping with the same passphrase.

## Startup Lifecycle

### DbKeyState (4 states)

Defined in `lib/startup/dbkey.ts`:

| State | Meaning |
|-------|---------|
| `resolved` | Pepper is in `process.env`, database is accessible |
| `needs-setup` | No pepper exists; first-run setup required |
| `needs-passphrase` | `.dbkey` exists with a user passphrase; unlock required |
| `needs-vault-storage` | Pepper is set via env var but has no `.dbkey` file yet |

### Startup Phase Sequence

The startup sequence is the start-up phase table, `lib/startup/phases/server.ts`, run by `runServerStartup()` from `server/main.ts` before the listener opens ([platform.md, "Start-up phases"](rules/platform.md#start-up-phases)):

#### `provision-db-key`: Database Key Provisioning

`provisionDbKey()` runs before any logger/env imports to avoid circular dependencies. Resolution logic:

1. **Env var set + `.dbkey` exists** → Verify pepper hash matches stored `pepperHash`. Fatal exit on mismatch (prevents serving data with wrong key). Return `resolved`.
2. **Env var set + no `.dbkey`** → Return `needs-vault-storage`. The pepper works but should be persisted.
3. **No env var + `.dbkey` exists** → Try internal sentinel passphrase first. If it decrypts successfully, set `process.env.ENCRYPTION_MASTER_PEPPER` and return `resolved`. If it fails, return `needs-passphrase` (user passphrase required).
4. **Neither exists** → Return `needs-setup` (first run).

If the state is `needs-passphrase`, the server enters **locked mode** (`startup-state.ts` sets `isLockedMode = true`). All API routes return `423 Locked` until the unlock endpoint is called.

#### `encrypt-databases`: Database Encryption Conversion

If the pepper is resolved and a database file exists but is plaintext (detected by `isDatabaseEncrypted()` in `db-encryption-state.ts`, which checks whether the first 16 bytes match the SQLite magic header `"SQLite format 3\0"`), the `convertDatabaseToEncrypted()` function runs.

#### `run-migrations` onward

Migrations, seeding, plugins, and other startup tasks proceed normally.

### Legacy Pepper Vault Migration

For users upgrading from the old in-database `pepper_vault` system:

- During startup: if `provisionDbKey()` returns `needs-setup` but a database file exists, the system tries the legacy `provisionPepper()` function. If that succeeds, a `.dbkey` file is written immediately.
- During unlock: if the unlock endpoint is called and the `.dbkey` state is `needs-setup` but `startupState` says `needs-passphrase`, the legacy `unlockPepper()` function is used, then the pepper is migrated to `.dbkey` format via `storeEnvPepperInDbKey()`.

## Database Encryption Conversion

Implemented in `lib/startup/db-encryption-converter.ts`.

### Conversion Steps

1. **Backup**: Copy original DB to `<name>.pre-sqlcipher.bak` (safety rollback)
2. **Working copy**: Copy original DB to `<name>.encrypting` — avoids iCloud/Spotlight file locks
3. **Copy WAL/SHM**: Copy sidecar files to the working copy for consistency
4. **Checkpoint + journal mode**: Open working copy, run `TRUNCATE` checkpoint, switch to `DELETE` journal mode (required by `PRAGMA rekey`)
5. **Encrypt**: Run `PRAGMA rekey = "x'<keyHex>'"` on the working copy
6. **Restore WAL**: Switch back to `WAL` journal mode
7. **Verify**: Reopen with key and run `SELECT count(*) FROM sqlite_master`
8. **Replace**: Remove original WAL/SHM files, rename working copy over original

The `.pre-sqlcipher.bak` copy outlives the start that made it. At each later start, `encrypt-databases` first calls `sweepPreEncryptionBackup` for each of the three databases, which deletes the copy only when the database file is encrypted and opens with the key (a database converted by the running process keeps its copy until the next start).

### Error Recovery

On failure at any step:
- Close DB handle if open
- Delete working copy and its WAL/SHM files
- Restore original from the `.pre-sqlcipher.bak` backup
- Re-throw the error

### Platform Considerations

- **iCloud sync / Spotlight (macOS)**: The converter works on a temporary `.encrypting` copy to avoid file coordination locks held by macOS services on the original database file.
- **WAL journal mode**: `PRAGMA rekey` does not work in WAL mode. The converter switches to DELETE mode, runs rekey, then restores WAL mode.

## API Endpoints

All endpoints are at `/api/v1/system/unlock`. They are **unauthenticated** because they must be accessible before the app is fully operational.

| Method | Action | Body | Description |
|--------|--------|------|-------------|
| `GET` | — | — | Returns `{ state: DbKeyState }` |
| `POST` | `?action=setup` | `{ passphrase?: string }` | First-run: generate pepper, write `.dbkey`, encrypt existing plaintext DBs |
| `POST` | `?action=unlock` | `{ passphrase: string }` | Decrypt `.dbkey` with passphrase; triggers deferred startup if in locked mode. Answers `409` (`ALREADY_UNLOCKED`), without testing the passphrase, when the key is already in hand |
| `POST` | `?action=store` | `{ passphrase?: string }` | Persist an env-var pepper into a new `.dbkey` file |
| `POST` | `?action=change-passphrase` | `{ oldPassphrase: string, newPassphrase: string }` | Re-wrap the pepper with a new passphrase |

### Rebuilding a `.dbkey` Offline

`npx quilltap instances restore-key` (`packages/quilltap/lib/dbkey-restore.js`) writes a `.dbkey` from the pepper with the server down — the recovery twin of `?action=store`, and the only route out of a forgotten passphrase, since a locked server accepts nothing but the passphrase it no longer has.

The format, the read and write, the wrap and the unwrap are `lib/startup/dbkey-file.ts`, a pure module the CLI runs from its core bundle (`packages/quilltap/lib/cli-core.generated.js`); `packages/quilltap/lib/dbkey.js` only keeps the CLI's `dataDir`-based signatures around it. Both sides therefore refuse a tag shorter than 16 bytes and check the unwrapped pepper against `pepperHash`. On the CLI a wrong passphrase or a damaged file gives one message; the server still tells the two apart in its log and in `changePassphrase`'s answer. A key file that exists but cannot be parsed throws in the core; the server's state machine reads it as absent and logs it. `__tests__/unit/lib/startup/dbkey-cli-format.test.ts` and `dbkey-core-round-trip.test.ts` drive real files through both sides in both directions.

Two properties of that command exist because of the resolution logic above:

1. **The candidate pepper is proved against every encrypted database before the write.** Case 1 exits the process on a hash mismatch and case 3 unwraps a wrong pepper without complaint, so a mis-keyed `.dbkey` presents as either a fatal boot or a corrupt-looking database. The proof is not waivable while an encrypted database exists.
2. **Fields outside the wrapping are carried across.** `minServerVersion` is patched into this same file by `version-guard.ts` for the Electron shell's pre-launch check; a rewrap that rebuilt the JSON from scratch would take the version floor with it.

It is lock-gated. A running server holds the pepper and the effective passphrase in memory (`passphrase-cache.ts`), and archive encryption reads the latter — a key file rewritten underneath it leaves both stale.

### Setup Flow Details

After `?action=setup` generates a pepper and writes the `.dbkey` file:

1. The pepper is returned **once** in the response for the user to save
2. Any existing plaintext databases are encrypted immediately (closes migration and app DB connections first)
3. If post-setup encryption fails, it's non-fatal — `encrypt-databases` will retry on next restart

### Unlock Flow Details

After `?action=unlock` successfully decrypts the pepper:

1. `startupState.setPepperState('resolved')` exits locked mode
2. `resumeDatabase()` reopens the databases if a lock had suspended them, and the job processor is started again
3. If the server phase was `locked` and there was no suspended database to reopen (the start stopped at the passphrase prompt), `runServerStartup()` is called again via `setImmediate()` to run the start-up phases again from the top (migrations, seeding, plugins)
4. If the phase was `locked` and a suspended database was reopened (an auto-lock), start-up has already run: the phase goes back to `complete` and start-up is not run again

A locked instance keeps its instance lock (`data/quilltap.lock`) and the lock's heartbeat. The process is still running, so no other Quilltap may claim the data directory while it waits for the passphrase.

## Settings UI

The **Encryption Passphrase** card is in the **Security** group of Settings (`/settings?section=encryption-passphrase`). Implemented in `web/src/app/surfaces/settings-cards/system/encryption-passphrase-card.ts`.

- Three password fields: Current Passphrase, New Passphrase, Confirm New Passphrase
- Client-side validation: new and confirm must match
- Both old and new passphrases can be empty (empty = no passphrase)
- Calls `POST /api/v1/system/unlock?action=change-passphrase`
- This only re-wraps the pepper — it does **not** re-encrypt the database

## Related Migrations

| Migration ID | Script | Purpose |
|--------------|--------|---------|
| `drop-api-key-encryption-columns-v1` | `migrations/scripts/drop-api-key-encryption-columns.ts` | Renames `ciphertext` → `key_value`, drops `iv` and `authTag` columns from `api_keys` table. API keys are now stored as plaintext within the encrypted database. |
| `drop-pepper-vault-v1` | `migrations/scripts/drop-pepper-vault.ts` | Drops the legacy `pepper_vault` table from the database. |

## CLI Access

The Quilltap CLI replicates the same `.dbkey` decryption logic:

```bash
# Standard usage (auto-decrypts .dbkey with internal passphrase)
npx quilltap db tables
npx quilltap db sql "SELECT COUNT(*) FROM characters;"
npx quilltap db repl

# If passphrase-protected
npx quilltap db tables --passphrase <pass>

# Query LLM logs database
npx quilltap db tables --database logs

# Custom data directory
npx quilltap db tables --data-dir /path/to/data
```

**Important**: Neither the standard `sqlite3` CLI nor the `sqlcipher` CLI can open these databases. Always use the Quilltap CLI.

## Security Summary

| Aspect | Implementation |
|--------|---------------|
| Database encryption | ChaCha20-Poly1305 per page (SQLite3 Multiple Ciphers default cipher), 256-bit raw key, own KDF bypassed |
| Pepper generation | `crypto.randomBytes(32)` → base64 (44 chars) |
| Pepper wrapping | AES-256-GCM with PBKDF2 key derivation |
| PBKDF2 iterations | 600,000 (upgraded from 100,000 in legacy system) |
| File permissions | `.dbkey` files set to `0o600` |
| Hash verification | SHA-256 of plaintext pepper stored in `.dbkey` for verification |
| Fatal on mismatch | Env pepper hash ≠ stored hash → `process.exit(1)` |
| Opaque `.dbkey` | No `hasPassphrase` flag — prevents information leakage |
| Legacy migration | Transparent upgrade from pepper_vault to `.dbkey` format |
