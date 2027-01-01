/**
 * The CLI's core: server modules the npm CLI runs as they are.
 *
 * `scripts/build-cli-core.mjs` bundles this entry into
 * `packages/quilltap/lib/cli-core.generated.js`, which the CLI requires
 * lazily. This file holds only `export … from` lines; the modules stay where
 * the server keeps them. Every file the bundle may contain is listed in
 * `inputs.json` beside this one, and both the build script and
 * `__tests__/unit/cli/cli-core-purity.test.ts` fail when what this entry
 * reaches differs from that list. A reached module imports only Node
 * built-ins and other reached modules: no logger (a module that logs takes a
 * `log` argument), no repositories, no instance settings.
 *
 * After changing anything this reaches, run `npm run build:cli-core`.
 *
 * @module cli-core
 */

// Connections: the key, qt_text, each database's SQL functions, the probe.
export {
  LLM_LOGS_CONNECTION,
  MAIN_DATABASE_CONNECTION,
  MOUNT_INDEX_CONNECTION,
  prepareConnection,
} from '@/lib/database/backends/sqlite/prepare-connection';

// What a typed statement changed besides the rows it names, for `db sql`.
export { INDEX_COMPANION_TABLES, statementChanges, watchStatement } from '@/lib/database/backends/sqlite/statement-effects';

// Compressed text columns.
export { blobToText, isCompressedTextBlob } from '@/lib/database/text-compression';

// Addresses: the `qtap://` codec, with the producer's name-or-id rule.
export {
  QtapUriError,
  formatDocStoreUri,
  formatQtapUri,
  isQtapUri,
  parseQtapUri,
} from '@/lib/doc-edit/qtap-uri';

// Store references: name, then id, then a former name; the one name fold.
export { matchStoreRef } from '@/lib/mount-index/store-ref';
export { foldStoreName } from '@/lib/mount-index/store-names';

// Whether a store is frozen, and whether its folder may be read at all.
export { STORE_OUT_OF_SIGHT, storeIsFrozen, storeMayBeRead, storeOutOfSight } from '@/lib/mount-index/capabilities';

// The server's rule for a path typed by a caller, for every store path the CLI
// looks up itself.
export { normaliseRelativePath } from '@/lib/mount-index/relative-path';

// Whether a file's bytes are text, for what the CLI reads from a folder itself.
export { isValidUtf8 } from '@/lib/mount-index/valid-utf8';

// Store path equality and folder membership in SQL, for the CLI's mount-index
// lookups and listings.
export {
  pathDirectlyIn,
  pathDirectlyInArgs,
  pathEquals,
  pathInside,
  pathInsideArg,
} from '@/lib/database/repositories/store-path-sql';

// The name a database-backed store keeps a file under (a picture becomes a
// `.webp`), and the theme-draft folder that is exempt, for the previews
// of `stores write` and `stores copy`.
export { mimeForExtension, possibleStoredBlobPaths } from '@/lib/mount-index/stored-blob-path';
export { isUnderThemeDraftsFolder } from '@/lib/themes/drafts/folder';

// Retention windows, and the stale-chat window from its settings row.
export {
  CLOSED_TERMINAL_RETENTION_DAYS,
  COMPLETED_JOB_RETENTION_DAYS,
  DEAD_JOB_RETENTION_DAYS,
  STALE_CHAT_RETENTION_DAYS,
  retentionCutoff,
  staleChatDaysFromSetting,
} from '@/lib/background-jobs/maintenance/retention-windows';

// The conversation-chunk budget and its measure (`maintenance status` counts
// the chunks a server re-render would split).
export { CHUNK_CHAR_BUDGET, exceedsChunkBudget } from '@/lib/scriptorium/chunk-measure';

// Which instance: the one resolver, the OS default folders, `~` expansion.
export {
  DOCKER_INSTANCE_ROOT,
  InstanceRootError,
  expandHome,
  platformAppDir,
  resolveInstanceRoot,
} from '@/lib/paths/instance-root';

// The instance lock: the records, the verdict, the file primitives and the
// claim mutex. The CLI's lifecycle around them is lock-helpers.js.
export {
  CORRUPT_LOCK_SETTLE_MS,
  HEARTBEAT_FRESH_MS,
  HEARTBEAT_INTERVAL_MS,
  MAX_ACQUIRE_ATTEMPTS,
  addHistoryEntry,
  buildLockRecord,
  claimMutexPathFor,
  createLockFileExclusive,
  decideLockClaim,
  detectEnvironmentType,
  isPidAlive,
  pidLooksLikeNode,
  removeLockUnderClaimMutex,
  replaceLockUnderClaimMutex,
  waitForClaimMutex,
  writeLockFile,
} from '@/lib/database/backends/sqlite/instance-lock-core';

// What a child process never inherits (the server's childProcessEnv drops the
// same keys): the CLI's process probe and its other children use it.
export { CHILD_ENV_WITHHELD_KEYS, withoutWithheldEnv } from '@/lib/process/withheld-env';

// The key file: its path, read, write (atomic, through
// lib/files/atomic-write-core.ts), wrap and unwrap. The CLI's dbkey.js wraps
// these with its dataDir signatures.
export {
  DBKEY_FILENAME,
  INTERNAL_PASSPHRASE,
  KEY_WRAPPER_FIELDS,
  PBKDF2_ITERATIONS,
  dbKeyPathFor,
  readDbKeyFile,
  rewrapDbKey,
  unwrapPepper,
  wrapPepper,
  writeDbKeyFile,
  writeDbKeyFileContent,
} from '@/lib/startup/dbkey-file';
export { hashPepper } from '@/lib/startup/pepper-crypto';

// Archived-character bundles: the format and its decryption.
export {
  ArchivePassphraseMismatchError,
  decryptArchive,
  isEncryptedArchive,
} from '@/lib/characters/archive-format';

// Version order by the semver rules, a pre-release below its release. And
// whether this CLI is older than an instance (the version guard's rule), with
// the stored version that decides it, for the write door and `quilltap doctor`.
export { compareVersions, isOlderThanInstance } from '@/lib/utils/semver';
export { readHighestAppVersion } from '@/lib/startup/highest-app-version';

// Chats: which message rows a reader sees (the search index's rule and its
// wider levels), the index's query plan, the snippet around a hit, the
// Staff's display names, the one name fold, and the single user's id.
export {
  CHAT_MESSAGE_VISIBILITY_LEVELS,
  chatMessageVisibilitySql,
  chatMessageLiveSwipeSql,
} from '@/lib/database/backends/sqlite/chat-message-visibility';
export { buildFtsMatchExpression, tokenizeLikeUnicode61 } from '@/lib/database/repositories/fts-query';
export { escapeLikeLiteral } from '@/lib/database/repositories/like-escape';
export { createSnippet } from '@/lib/database/repositories/fts-snippet';
export { staffDisplayName } from '@/lib/chat/staff-display-names';
export { foldName } from '@/lib/utils/fold-name';
export { SINGLE_USER_ID } from '@/lib/auth/single-user-id';

// An API error body's sentence: `message`, else `error` (the server client's
// httpError and the commands that read a refusal themselves).
export { errorSentence } from '@/lib/api/contract/errors';

// Editable text document file types and predicate, for `stores` commands.
export { EDITABLE_TEXT_FILE_TYPES, isTextDocumentFileType } from '@/lib/schemas/text-document-types';

// Terminal background job statuses, for `stores` job polling.
export { FINISHED as FINISHED_JOB_STATUSES } from '@/lib/schemas/job-status-sets';

// Log level severity order, for `logs --level`.
export { LOG_LEVELS } from '@/lib/logging/level';

// Cloud-evicted placeholder check, for `file-verify`, `status` and backups.
export { isNotFullyMaterialized } from '@/lib/files/cloud-placeholder';
