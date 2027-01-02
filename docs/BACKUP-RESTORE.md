# Backup and Restore Guide

## Overview

Quilltap stores application data in **SQLite** and files on the **local filesystem**. This guide covers backing up and restoring your Quilltap data safely.

## Built-in Backup & Restore (Recommended)

Quilltap includes a built-in backup and restore system on the **Backup & Restore** card of **Settings** → **Data & Maintenance** (`/settings?section=backup-restore`).

### Using the UI

1. Open **Settings**, then the **Data & Maintenance** group, and find the **Backup & Restore** card
2. Click **Create Backup** to export your data as a downloadable ZIP file
3. Click **Restore from Backup** to import data from a previously downloaded ZIP file

### What's Included in Backups

The backup creates a ZIP file containing:

**Data (JSON files)**
- All characters and their metadata (including user-controlled characters)
- Character plugin data (per-character, per-plugin metadata such as Commonplace Book entries)
- Chat history, messages, impersonation state, and each chat's turn rotation
  (the turn queue, who has spoken this cycle, and the order still to come),
  which a restore writes back after it has replayed the messages
- Each chat's `system` event rows (one per background model call, such as a
  title or a memory extraction), from 5.0.1. No screen shows them; they are the
  per-event list of `GET /api/v1/chats/[id]?action=cost&detailed=true`. They are
  not counted as messages. A backup made earlier does not hold them
- Conversation annotations (per-message annotations added during roleplay)
- Tags
- Memories (including inter-character relationships)
- Connection profiles (API key references preserved, but keys require re-entry)
- Image profiles
- Embedding profiles
- Prompt templates (user-created)
- Roleplay templates (user-created)
- Projects and their configurations
- Character groups (slim rows plus the `group_character_members` and `group_doc_mount_links` join tables; the group's description/scenarios/knowledge ride along in the document-store tables)
- LLM request/response logs
- Plugin configurations (per-plugin settings)
- Provider model cache
- Instance settings (every `instance_settings` key/value row: the display and
  chat preferences, which until 4.17 were a separate chat-settings record, and
  the mount-point ids that runtime routing depends on). A replace restore
  writes the preferences and settings. An **Import as New Data** restore writes
  them by its own rules. Of the instance's internal state keys, the ones that
  are about this database (the highest version that has opened it, the
  workspace id, the time of the last maintenance sweep) stay as they are in
  both (5.1). The ones that are about the data are the backup's after a replace,
  and are deleted when it has none; an import moves the three store pointers to
  the restored stores, makes the rewrite of the `Commonplace/` files due again
  unless the backup has it done, and leaves the rest. The characters that arrive
  from a backup that never ran the head-and-shoulders pass are listed for it in
  `headshoulders_owed_v1`; no other character is. The table is in [DDL.md](developer/DDL.md), under `instance_settings`.
  An older backup's chat-settings record is
  folded into these keys on restore. Either kind of restore clears
  `commonplace_mirrors_rewritten_v2` unless the backup carries it as done, and
  then rewrites the restored `Commonplace/` vault files in the background once it
  has finished; if that fails, the next start tries again (5.0). It
  does so as well when the backup carries files that were still owed
  (`commonplace_files_owed_v1`). A
  backup made before 5.1 never carries that marker, only its `_v1`. A Replace
  restore does the same with `woken_memories_repaired_v1`: memories that a wake
  before 5.1 stripped are repaired from the restored archive bundles. A Replace
  restore also drops the instance's own list of chat summary copies still to be
  removed from vaults that were off (`summary_removals_owed_v1`) and takes the
  backup's.
- Text replacement rules (the global find→replace list)
- Folder structure

**Document stores (the Scriptorium)**
- Mount points, their folder hierarchy, file and content rows, and hard links
- Database-backed document text, and binary blobs (staged as loose files under
  `mount-blobs/` rather than base64-inflated into JSON)
- Project ↔ store and group ↔ store associations
- Link aliases (`doc_mount_link_aliases`, 4.17): each retired `files.id` and the
  link it was re-addressed to, so ids quoted in old chat text still resolve
  after a restore (`data/doc-mount-link-aliases.json`; optional, so older
  archives restore without it)
- Link meta and subjects (`doc_mount_link_meta`, `doc_mount_link_subjects`,
  4.18): what each file's `files` row records (category, source, dimensions,
  generation record, tags, and the ids it is filed for), kept beside its link
  (`data/doc-mount-link-meta.json`, `data/doc-mount-link-subjects.json`;
  optional, so older archives restore without them, and restore then writes
  each restored row's meta onto its link)
- A backup made before 4.17 holds file ids where attachments, avatars, chat and
  project backgrounds, and item pictures now hold document-store link ids. A
  restore re-addresses them at the end: each restored file is matched to the
  link that holds its bytes, an alias is recorded for it, and every reference
  is rewritten to that link. A reference whose file did not come back is left
  as it is (it shows nothing, as before). The match uses the backup's own
  aliases, never this instance's, so restoring this instance's own backup as
  a new account lands on the restored copy's files. When a new-account restore
  gives a file a fresh id, its alias is recorded under that id as well.
- This is where vault-first content travels: character fields, scenarios,
  knowledge, and **wardrobe items** are `Wardrobe/*.md` and `Scenarios/*.md`
  documents in a store, not rows of their own. (The `wardrobe_items` and
  `outfit_presets` tables were dropped in 4.7 and 4.5 respectively.)

**Document Mode**
- Per-chat Document Mode pane state

**Embeddings** (omitted wholesale in *compact* mode, which flags the archive so
a restore queues a full re-index, renders the chats and scans the document
stores again)
- Memory embeddings, per-character vector indices and vector entries
- Conversation chunks and document-store chunks
- TF-IDF vocabularies and per-entity embedding sync flags

**Files**
- All uploaded files (images, documents, attachments)
- File metadata and folder organization

**Plugins**
- npm-installed plugins from the `plugins/npm/` directory
- Plugin configuration settings

**Themes**
- User-installed theme bundles (from `<data-dir>/themes/`), skipping working dot-folders (`.cache`, `.staging`, `.previous`)
- Installed-theme index (`themes-index.json`), merged by theme ID on restore so other installed themes keep their entries
- Added theme registries (`sources.json`), merged by name on restore so existing registries on this instance stand
- In Replace Existing Data mode, a restored theme replaces an already-installed theme of the same folder name; in Import as New Data mode, an already-installed theme stays as it is
- Restored themes are loaded into the theme registry at once so they can be chosen without a restart
- Bundled/built-in themes are not included (they ship with the app)

**Not included**
- API key values (encrypted with user-specific keys; must be re-entered after
  restore). This is the only category withheld for secrecy — everything else
  left out is either regenerable or meaningless on another instance.
- Previous backup files (to avoid recursion)
- Help documentation (`help_docs` and `help_doc_chunks`) — shipped with the
  app and rebuilt from disk at startup whenever a document's content hash
  changes, so restoring a copy would only pin stale text
- The background job queue and terminal sessions — transient runtime state
- `migrations_state` / `migrations_metadata` — the receiving instance keeps its
  own migration history

### API Endpoints

For automation or scripting, you can use the backup API directly:

```bash
# Create a backup (returns backupId for download)
curl -X POST http://localhost:3000/api/v1/system/backup

# Download the backup (use the backupId from the previous response)
curl http://localhost:3000/api/v1/system/backup/{backupId} \
  -o quilltap-backup.zip

# Upload a backup to restore (returns uploadId)
curl -X POST "http://localhost:3000/api/v1/system/restore?action=upload" \
  -H "Content-Type: application/octet-stream" \
  -T quilltap-backup.zip

# Preview it before restoring
curl -X POST "http://localhost:3000/api/v1/system/restore?action=preview" \
  -H "Content-Type: application/json" \
  -d '{"uploadId": "<uploadId>"}'

# Restore it (mode is "replace" or "new-account")
curl -X POST http://localhost:3000/api/v1/system/restore \
  -H "Content-Type: application/json" \
  -d '{"uploadId": "<uploadId>", "mode": "replace"}'
```

When part of the instance could not be read as a backup was made, the manifest
says so twice: in `warnings`, for people, and in `unread`, a list naming each
missing part (5.0.1). A `replace` restore of such a backup would delete those
parts with nothing to put back, so it is refused with status 409, code
`BACKUP_INCOMPLETE` and the list in `details.unread`, before anything is
deleted. The upload is kept: send the same `uploadId` again with
`"acceptMissingData": true` to go ahead, or with `"mode": "new-account"`, which
deletes nothing and is never refused. The preview returns the same `unread`
list. Backups without the field restore as before.

Wardrobe items that are still only in the retired `wardrobe_items` table (5.1)
are in `data/wardrobe-items.json` when a restore can write them into a vault,
and in `unread` when it cannot: the character has no vault or is archived, the
row does not validate, or the document stores are not open.

A `replace` restore of a backup that a newer Quilltap made is refused with status
409, code `BACKUP_FROM_NEWER_VERSION` and both versions in `details`, before
anything is deleted (5.1). Update Quilltap, or restore with `"mode":
"new-account"`, which goes on with a warning. The preview names the version in
`newerVersion`.

A `replace` restore stops the running background jobs first. If one cannot be
stopped, it is refused with status 409 and code `JOBS_STILL_RUNNING`, before
anything is deleted. The upload is kept: send the same request again.

---

## Manual Backup Procedures

For server administrators who need direct database access or want additional backup strategies involving SQLite:

## Data Structure

Quilltap keeps its data in three encrypted SQLite databases in the instance's `data/` folder: the main database (`quilltap.db`), the document-store index (`quilltap-mount-index.db`) and the LLM request logs (`quilltap-llm-logs.db`). All three are opened with the key in `quilltap.dbkey`. The main database includes tables for:

- `users` - The instance's one user record (Quilltap has no login)
- `characters` - Character definitions and metadata (includes `controlledBy` for LLM/user control)
- `chats`, `chat_messages` - Chat metadata and impersonation state, and message history
- `tags` - Tag definitions
- `memories` - Character memory data with inter-character relationships
- `connection_profiles` - LLM connection configurations
- `embedding_profiles` - Embedding provider configurations
- `image_profiles` - Image generation configurations
- `doc_mount_points`, `doc_mount_file_links`, `doc_mount_link_meta` (in `quilltap-mount-index.db`) - Document stores, the files in them, and what is recorded about each file (the older `files` table was dropped in 4.19)
- `llm_logs` (in `quilltap-llm-logs.db`) - LLM request/response logs for debugging and monitoring

### File Storage

Uploaded files and generated images are kept inside `quilltap-mount-index.db`, in database-backed document stores. The instance's `files/` folder holds thumbnails, archived-character bundles and loose files. Documents of filesystem and Obsidian stores stay in their own folders and need a backup of their own.

**Important:**

- `data/quilltap.dbkey` — the one `.dbkey` file, holding the encrypted database key (pepper). All three databases open with it; without it, none of them can be opened. Note the `data/` subdirectory: the key file sits alongside the `.db` files, not in the base directory. See [Database Encryption](developer/DATABASE_ENCRYPTION.md) for details.
- The instance's base directory (`QUILLTAP_DATA_DIR`, or the platform default): the databases live in its `data/` folder and the files in its `files/` folder

## Regular Backups

### Automated Daily Backups

For production environments, set up automated daily backups using cron:

```bash
#!/bin/bash
# Create backup script: backup-quilltap.sh
BACKUP_DIR="/backups/quilltap"
INSTANCE_DIR="/app/quilltap"          # the instance's base directory
FILES_PATH="$INSTANCE_DIR/files"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)

mkdir -p "$BACKUP_DIR"

# Snapshot of the three databases, plus the key that opens them. A running
# Quilltap makes the copies itself; the command exits 6 when it does not answer.
# If it is in a container published on another port, add --port <port>. A failed
# backup stops the script here, before it deletes any older archive.
SNAPSHOT="$BACKUP_DIR/quilltap_$TIMESTAMP"
if ! npx quilltap db backup --data-dir "$INSTANCE_DIR" --out "$SNAPSHOT"; then
  echo "$(date): Backup FAILED; older archives were kept" >&2
  exit 1
fi
cp "$INSTANCE_DIR/data/quilltap.dbkey" "$SNAPSHOT/" || exit 1
tar -czf "$SNAPSHOT.db.tar.gz" -C "$BACKUP_DIR" "quilltap_$TIMESTAMP" || exit 1
rm -rf "$SNAPSHOT"

# Backup files (if using local storage)
tar -czf "$BACKUP_DIR/files_$TIMESTAMP.tar.gz" "$FILES_PATH"

# Keep only last 7 days of backups
find "$BACKUP_DIR" -name "quilltap_*.db.tar.gz" -mtime +7 -delete
find "$BACKUP_DIR" -name "files_*.tar.gz" -mtime +7 -delete
```

Add to crontab:

```bash
crontab -e
# Add line: 0 2 * * * /path/to/backup-quilltap.sh
```

### Manual Backups

**SQLite Database Backup:**

```bash
# A snapshot of all three databases, encrypted with the instance's key. If the
# application is running, it makes the copies itself, and does not respond
# while it copies each one. A plain `cp` of a database the server has open can
# catch it mid-write.
npx quilltap db backup --data-dir /path/to/quilltap --out /backup/quilltap-$(date +%Y%m%d)

# With the server stopped, a plain copy of the data directory is also safe
tar -czf quilltap-data-$(date +%Y%m%d).tar.gz -C /path/to/quilltap data
```

**Local Files Backup:**

```bash
# Backup local file storage
tar -czf quilltap-files-$(date +%Y%m%d).tar.gz /path/to/quilltap/files/
```

**Docker Environment:**

```bash
# Snapshot the three databases, then copy the snapshot out of the container
docker exec quilltap quilltap db backup --out /tmp/snapshot
docker cp quilltap:/tmp/snapshot ./quilltap-$(date +%Y%m%d)

# Keep the key that opens them with it
docker cp quilltap:/app/quilltap/data/quilltap.dbkey ./quilltap-$(date +%Y%m%d)/
```

## Backup Best Practices

### Before Major Operations

Always backup before:

- Upgrading to a new version
- Making configuration changes
- Running production deployments
- Modifying encryption settings

### Backup Location

Store backups in multiple locations:

```bash
# Local SQLite backup
cp /path/to/quilltap.db ./quilltap-backup-$(date +%Y%m%d).db

# Network backup (NAS/Network share)
cp quilltap-backup-*.db /mnt/nas/quilltap-backups/

# Cloud backup for SQLite database (if using remote backup)
# aws s3 cp quilltap-backup-*.db s3://my-backup-bucket/quilltap/
```

### Encryption & Security

Quilltap databases are encrypted at rest with ChaCha20-Poly1305 (SQLite3 Multiple Ciphers). Physical backup files (`.db`) are already encrypted — they cannot be opened without the pepper stored in the `.dbkey` files. For additional protection or for logical backup ZIP files:

```bash
# Encrypt a logical backup ZIP with GPG
gpg --symmetric --cipher-algo AES256 -o quilltap-backup.zip.gpg quilltap-backup.zip

# Encrypt with OpenSSL
openssl enc -aes-256-cbc -in quilltap-backup.zip -out quilltap-backup.zip.enc

# Verify backup integrity
sha256sum quilltap-backup.zip > quilltap-backup.zip.sha256
```

**Important:** Always back up `data/quilltap.dbkey` alongside your database files. Without it (or the passphrase used to protect it), physical database backups are unrecoverable.

## Restore Procedures

### From SQLite Backup

**Stop the application first:**

```bash
docker stop quilltap
# OR for local development
# Kill the npm dev process
```

**Restore the databases** (all three from the same snapshot, since they refer to each other):

```bash
# From a `quilltap db backup` snapshot folder
cp quilltap-YYYYMMDD/quilltap*.db /path/to/quilltap/data/

# From the archive the daily script makes
tar -xzf quilltap_TIMESTAMP.db.tar.gz
cp quilltap_TIMESTAMP/quilltap*.db /path/to/quilltap/data/

# Leftovers of write-ahead logging must not meet the restored files
rm -f /path/to/quilltap/data/quilltap*.db-wal /path/to/quilltap/data/quilltap*.db-shm
```

**Restore files:**

```bash
# Restore local files
tar -xzf quilltap-files-YYYYMMDD.tar.gz -C /
```

**Restart the application:**

```bash
docker start quilltap
# OR
npm run dev
```

### From Docker Container Backup

```bash
# Stop container
docker stop quilltap

# Restore the three database files
for db in quilltap quilltap-mount-index quilltap-llm-logs; do
  docker cp ./quilltap-YYYYMMDD/$db.db quilltap:/app/quilltap/data/$db.db
done

# Restart
docker start quilltap
```

### From Encrypted Backup

```bash
# Decrypt (GPG)
gpg -d quilltap-backup-YYYYMMDD.db.gpg > quilltap-backup-YYYYMMDD.db

# Decrypt (OpenSSL)
openssl enc -d -aes-256-cbc -in quilltap-backup-YYYYMMDD.db.enc -out quilltap-backup-YYYYMMDD.db

# Then restore as normal
cp quilltap-backup-YYYYMMDD.db /path/to/quilltap.db
```

### From Cloud Storage

```bash
# Download SQLite backup from cloud storage (if using cloud backups)
# aws s3 cp s3://my-backup-bucket/quilltap/quilltap-backup-YYYYMMDD.db .

# Restore SQLite database
cp quilltap-backup-YYYYMMDD.db /path/to/quilltap.db
```

## Verification

### Check Backup Integrity

Since the databases are encrypted, neither the standard `sqlite3` CLI nor `sqlcipher` can open them. Use the Quilltap CLI instead:

```bash
# Verify database file is valid (requires .dbkey file in the data directory)
npx quilltap db sql "SELECT COUNT(*) FROM users;"

# For a specific data directory
npx quilltap db sql "SELECT COUNT(*) FROM users;" --data-dir /path/to/backup-data

# If the .dbkey is passphrase-protected
npx quilltap db sql "SELECT COUNT(*) FROM users;" --passphrase <pass>

# For compressed backups, verify archive integrity first
tar -tzf quilltap-backup-YYYYMMDD.db.tar.gz | head

# Verify checksum
sha256sum -c quilltap-backup-YYYYMMDD.db.sha256
```

### Test Restore (Optional Environment)

Before restoring to production, test with a separate data directory. Both the `.dbkey` file and the database file must be present, and both live under `data/`:

```bash
# Create a test directory with copies of the backup
mkdir -p /tmp/quilltap-test/data
cp quilltap-backup-YYYYMMDD.db /tmp/quilltap-test/data/quilltap.db
cp quilltap.dbkey /tmp/quilltap-test/data/quilltap.dbkey

# Verify data
npx quilltap db sql "SELECT COUNT(*) FROM users;" --data-dir /tmp/quilltap-test
npx quilltap db sql "SELECT COUNT(*) FROM characters;" --data-dir /tmp/quilltap-test

# Clean up
rm -rf /tmp/quilltap-test
```

## Recovery Scenarios

### Lost Encryption Key

**Without the `.dbkey` file:**

If the `.dbkey` file is lost or corrupted and you don't have a backup of it, the encrypted database files cannot be opened. You will need to:

1. Restore the `.dbkey` file from a backup, OR
2. Restore both the `.dbkey` file and database files from a backup made at the same time
3. Re-add API keys and other configuration as needed

**Prevention:**

```bash
# Back up the .dbkey file alongside your database.
# Note the data/ subdirectory — the key file lives beside the .db files.
cp ~/Library/Application\ Support/Quilltap/data/quilltap.dbkey /secure/location/
chmod 600 /secure/location/quilltap.dbkey
```

There is one `.dbkey` file per instance, and every database opens with it. If you find a `quilltap-llm-logs.dbkey` beside it, that is a leftover from before 4.8.1 — nothing reads it, and it may hold an out-of-date copy of the key, so do not treat it as a spare. Back up `quilltap.dbkey`.

If you set a custom passphrase on the `.dbkey` file, you must also remember the passphrase. See [Database Encryption](developer/DATABASE_ENCRYPTION.md) for details.

### Corrupted SQLite Database

If SQLite database is corrupted:

```bash
# Check database integrity (uses the Quilltap CLI since databases are encrypted)
npx quilltap db sql "PRAGMA integrity_check;"

# If corrupted, restore from backup (include the .dbkey file if restoring to a fresh location)
cp quilltap-backup-YYYYMMDD.db /path/to/quilltap.db

# Restart the application
docker restart quilltap
```

### Lost Files

If files are lost but metadata exists in the SQLite database:

```bash
# The application handles missing files gracefully
# Users can re-upload avatars and files as needed

# Or restore from file backup
tar -xzf quilltap-files-YYYYMMDD.tar.gz -C /
```

## Monitoring Backups

### Backup Validation Script

```bash
#!/bin/bash
# backup-validate.sh
BACKUP_FILE="$1"

echo "Validating backup: $BACKUP_FILE"

# Check file exists
if [ ! -f "$BACKUP_FILE" ]; then
  echo "ERROR: Backup file not found"
  exit 1
fi

# Check file size
SIZE=$(du -h "$BACKUP_FILE" | cut -f1)
echo "Backup size: $SIZE"

# Verify gzip integrity
if gunzip -t "$BACKUP_FILE" 2>/dev/null; then
  echo "✓ Archive integrity verified"
else
  echo "✗ Archive corrupted"
  exit 1
fi

echo "Validation complete"
```

Usage:

```bash
bash backup-validate.sh quilltap-20250120_120000.db.tar.gz
```

### Alert on Missing Backups

```bash
#!/bin/bash
# check-backup-age.sh
BACKUP_DIR="/backups/quilltap"
MAX_AGE_DAYS=2

LATEST=$(ls -t "$BACKUP_DIR"/quilltap_*.db.tar.gz 2>/dev/null | head -1)

if [ -z "$LATEST" ]; then
  echo "ERROR: No backups found in $BACKUP_DIR"
  # Send alert (email, webhook, etc.)
  exit 1
fi

MODIFIED=$(stat -f %m "$LATEST" 2>/dev/null || stat -c %Y "$LATEST")
NOW=$(date +%s)
AGE=$((($NOW - $MODIFIED) / 86400))

if [ $AGE -gt $MAX_AGE_DAYS ]; then
  echo "WARNING: Latest backup is $AGE days old"
  # Send alert
  exit 1
fi

echo "Latest backup is current: $AGE days old"
```

## Disaster Recovery Plan

### Recovery Time Objective (RTO): 30 minutes

1. **Detection** (5 min): Monitor alerts, confirm data loss
2. **Access Backup** (5 min): Retrieve latest SQLite and file backups from secure location
3. **Preparation** (10 min): Verify backup integrity, prepare SQLite and files
4. **Restore** (5 min): Restore SQLite and file data
5. **Verification** (5 min): Check application starts and data is correct

### Recovery Point Objective (RPO): 24 hours

- Daily automated backups at 2 AM
- Last backup ensures maximum 24-hour data loss
- Increase frequency to hourly for production critical systems

### Step-by-Step Recovery

1. **Verify you have the backup:**

   ```bash
   ls -lh /backups/quilltap/quilltap_*.db.tar.gz | tail -3
   ```

2. **Stop the application:**

   ```bash
   docker stop quilltap
   ```

3. **Restore the `.dbkey` file (if needed):**

   ```bash
   cp /secure/location/quilltap.dbkey /app/quilltap/data/quilltap.dbkey
   chmod 600 /app/quilltap/data/quilltap.dbkey
   ```

4. **Restore the three databases:**

   ```bash
   tar -xzf /backups/quilltap/quilltap_LATEST.db.tar.gz -C /tmp
   cp /tmp/quilltap_LATEST/quilltap*.db /app/quilltap/data/
   ```

5. **Restore files (if backed up separately):**

   ```bash
   tar -xzf /backups/quilltap/files_LATEST.tar.gz -C /
   ```

6. **Start application:**

   ```bash
   docker start quilltap
   ```

7. **Verify:**

   ```bash
   docker logs -f quilltap
   curl http://localhost:3000/api/health
   ```

## Compliance & Retention

### Data Retention Policy

- **Active backups**: Keep 7 days of daily backups
- **Archive backups**: Keep 4 weekly backups
- **Historical**: Keep 1 backup per month for 1 year

```bash
# Implement retention policy
BACKUP_DIR="/backups/quilltap"

# Delete SQLite backups older than 7 days
find "$BACKUP_DIR" -name "quilltap_*.db.tar.gz" -mtime +7 -delete

# Verify deletion
ls -lh "$BACKUP_DIR"
```

### Backup Auditing

```bash
# Log all backup operations
echo "$(date): Backup started" >> $BACKUP_DIR/backup.log
if npx quilltap db backup --data-dir "$INSTANCE_DIR" --out "$BACKUP_FILE" >> $BACKUP_DIR/backup.log 2>&1; then
  echo "$(date): Backup completed. Size: $(du -h $BACKUP_FILE)" >> $BACKUP_DIR/backup.log
else
  echo "$(date): Backup FAILED" >> $BACKUP_DIR/backup.log
fi
```

## Troubleshooting

### Backup is Too Large

The databases are encrypted, so compressing them saves almost nothing. If they are large, compact them with the server stopped:

```bash
npx quilltap db optimize --write --data-dir /path/to/quilltap

# Monitor backup file size
du -h quilltap-backup-*.db*
```

### Restore Takes Too Long

SQLite restore is typically fast since it's a file copy operation:

```bash
# Monitor restore progress
ls -lh /path/to/quilltap.db

# Check application startup logs
docker logs -f quilltap
```

### Logical Restore Completed but Stores or Files Are Missing

Fixed in 4.8. Restores performed on earlier builds could report success while
silently dropping every document store, every store file link, and every user
file — most visibly when restoring into a fresh or freshly-wiped instance. The
archives themselves are correct: re-run the restore on 4.8 or later and the
same archive comes back whole.

To confirm a restore landed:

```bash
# Stores and links live in the mount-index database
npx quilltap db sql "SELECT COUNT(*) FROM doc_mount_points;" --database mounts
npx quilltap db sql "SELECT COUNT(*) FROM doc_mount_file_links;" --database mounts

# What is recorded about uploaded and generated files, in the same database
npx quilltap db sql "SELECT COUNT(*) FROM doc_mount_link_meta;" --database mounts
```

A restored archive that held document stores must come back with non-zero
counts in the first two, and in the third if it held uploaded or generated
files. Zeros in the first two are the signature of the
pre-4.8 defect.

### Verification Failures

```bash
# Check SQLite database validity (requires .dbkey file)
npx quilltap db sql "PRAGMA integrity_check;"

# Verify table counts
npx quilltap db sql "SELECT COUNT(*) FROM users;"
npx quilltap db sql "SELECT COUNT(*) FROM characters;"

# Check file storage connectivity
ls -la /path/to/quilltap/files/
```

## Further Reading

- [Data Management](../README.md#data-management)
- [Deployment Guide](DEPLOYMENT.md)
