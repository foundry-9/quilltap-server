/**
 * Migration: Re-address stored-file references from `files.id` to link ids
 *
 * Refactor 4.17 file identity spec §5.4, Phase 4. Since Phase 3 every writer
 * binds a document-store link id; references written before then still hold
 * a `files.id` (or, in some older chats' attachments, a content id). This
 * migration rewrites them, and records each re-addressed `files.id` as an
 * alias so an id quoted in text that cannot be rewritten (an old prose URL, a
 * uuid in an old tool result) still resolves.
 *
 *   1. **Aliases** (mount-index database, `doc_mount_link_aliases`). For every
 *      `files` row with a `mount-blob:` key and no alias yet, its link is
 *      (`planLegacyRowAliases`, `lib/files/legacy-row-aliases.ts`, which
 *      restore shares):
 *      - `recorded`: its `mountLinkId`, when that link still exists and holds
 *        the key's content;
 *      - else `inferred`: the key's store's links to that content (`photos/`
 *        links only when the store holds no other), matched to the rows that
 *        name that store and content **one to one** by file name and nearest
 *        creation time (`matchLegacyRowsToLinks`), leaving out links another
 *        row has already recorded or been given. When there are more rows than
 *        links, a row left over shares the link it most likely made: every
 *        candidate holds the same bytes, so its references keep showing the
 *        same picture, as they do today.
 *      A row whose blob is gone, or whose content no link in the key's store
 *      holds, gets no alias. `INSERT OR IGNORE`. `files.mountLinkId` is never
 *      written: a guess is never recorded as fact (#401).
 *   2. **References** (main database). Every holder in §5.2's main-database
 *      rows is rewritten through the alias map (`lib/files/retarget-references.ts`),
 *      one table per transaction. A value that is already a link id, or names
 *      nothing, is left exactly as it is; a content id in `attachments` becomes
 *      the content's oldest link; `pendingExternalAttachments[].downloadUrl` is
 *      rebuilt. `characters.archivedAvatarFileId` is nulled (§8 item 9), and
 *      each id's thumbnail `files` row is deleted in the same transaction
 *      unless another holder names it (its bytes on disk become a stray).
 *   3. **Disk-keyed rows** (not `mount-blob:`, not `ARCHIVE`) are left for the
 *      boot step `settleLegacyFileReferences`, which files them into a store
 *      and records their aliases; store-held references (project
 *      `properties.json`, item `imageFileId`) are the boot step's too.
 *
 * Last, the index on `files.mountLinkId` that the Phase 3 lookups
 * (`findByIdOrMountLinkId`, `findByIdsOrMountLinkIds`) scan without.
 *
 * `resumable`, and idempotent: the alias table is the memo (a row with an alias
 * is not matched again, and its link is out of the others' pool); every
 * holder rewrites only what is not yet a link id; the index is created last,
 * so `shouldRun` stays true until a run has finished. A second run changes
 * nothing.
 *
 * Migration ID: retarget-file-references-to-links-v1
 */

import type { Database as DatabaseType } from 'better-sqlite3';
import type { Migration, MigrationResult } from '../types';
import { logger } from '../lib/logger';
import { reportProgress } from '../lib/progress';
import {
  isSQLiteBackend,
  getSQLiteDatabase,
  sqliteTableExists,
  openMountIndexDbIfPresent,
} from '../lib/database-utils';
import {
  ensureDocMountLinkAliasesTable,
  DOC_MOUNT_LINK_ALIASES_INSERT_SQL,
} from '../../lib/database/backends/sqlite/doc-mount-link-aliases-ddl';
import {
  contentOfBlob,
  planLegacyRowAliases,
  readAliases,
  readLinkIndex,
  type AliasPlanResult,
  type LinkIndex,
} from '../../lib/files/legacy-row-aliases';
import {
  buildReferenceRetargeter,
  rewriteMainDbReferences,
  type HolderRewriteResult,
} from '../../lib/files/retarget-references';
import {
  archivedAvatarIdsNamedByHolders,
  readMountBlobFileRows,
  retireArchivedAvatarFiles,
} from '../lib/legacy-file-rows';

const MIGRATION_ID = 'retarget-file-references-to-links-v1';
const LOG_CONTEXT = `migration.${MIGRATION_ID}`;

/** Created last: its presence is what says a run finished. */
const MOUNT_LINK_ID_INDEX = 'idx_files_mountLinkId';

/** What step 1 found and wrote. */
interface AliasStepResult extends AliasPlanResult {
  written: number;
}

function indexExists(db: DatabaseType, name: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?`).get(name);
}

/** Step 1: plan and write the aliases, in one mount-index transaction. */
function writeAliases(db: DatabaseType, mountDb: DatabaseType, index: LinkIndex): AliasStepResult {
  ensureDocMountLinkAliasesTable(mountDb);
  const plan = planLegacyRowAliases(readMountBlobFileRows(db), readAliases(mountDb), index, contentOfBlob(mountDb), {
    onProgress: (done, total) => reportProgress(done, total, 'files examined'),
  });
  const { aliases } = plan;
  const result: AliasStepResult = { ...plan.result, written: 0 };
  const insert = mountDb.prepare(DOC_MOUNT_LINK_ALIASES_INSERT_SQL);
  const now = new Date().toISOString();
  mountDb.transaction(() => {
    for (let i = 0; i < aliases.length; i++) {
      const alias = aliases[i];
      result.written += insert.run(alias.legacyFileId, alias.linkId, alias.matchedBy, now).changes;
      reportProgress(i + 1, aliases.length, 'aliases recorded');
    }
  })();
  logger.info('Recorded link aliases for retired file ids', { context: LOG_CONTEXT, ...result });
  return result;
}

/** Step 2: every main-database holder, through the alias map. */
function rewriteReferences(db: DatabaseType, mountDb: DatabaseType | null, index: LinkIndex): HolderRewriteResult[] {
  const retargeter = buildReferenceRetargeter({
    isLink: (id) => index.linkIds.has(id),
    aliases: readAliases(mountDb),
    oldestLinkByContentId: index.oldestByContent,
  });
  const results = rewriteMainDbReferences(db, retargeter, step => db.transaction(step)(), (done, total, holder) => reportProgress(done, total, holder));
  logger.info('Rewrote stored-file references to link ids', {
    context: LOG_CONTEXT,
    holders: results.map(h => `${h.holder}: ${h.rewritten}/${h.scanned}${h.unparseable ? ` (${h.unparseable} unparseable)` : ''}`),
  });
  return results;
}

export const retargetFileReferencesToLinksMigration: Migration = {
  id: MIGRATION_ID,
  description: 'Re-address stored-file references from files.id to document-store link ids, with aliases for the retired ids',
  introducedInVersion: '4.17.0',
  dependsOn: [
    'sqlite-initial-schema-v1',
    'add-files-mount-link-id-v1',
    'add-chat-avatar-timeline-table-v1',
    'add-chat-disguise-timeline-table-v1',
    'add-courier-transport-fields-v1',
    'drop-legacy-folders-table-v1',
  ],
  // Nothing at start-up needs it finished: until it has run, the resolver's
  // legacy-row step serves every reference it would rewrite. A failed pass
  // (a mount index that will not open, a table's transaction) writes no ledger
  // row, `shouldRun` stays true (the index is created last), and the next
  // boot finishes it. The boot step `settleLegacyFileReferences` waits for the
  // ledger row, so it never runs over half an alias table.
  resumable: true,

  /**
   * True until a run has finished: the `files.mountLinkId` index is created
   * last. Two `sqlite_master` lookups. Rows whose bytes are gone never hold
   * it true: they are simply left without an alias, and the run finishes.
   */
  async shouldRun(): Promise<boolean> {
    if (!isSQLiteBackend()) return false;
    if (!sqliteTableExists('files')) return false;
    return !indexExists(getSQLiteDatabase(), MOUNT_LINK_ID_INDEX);
  },

  async run(): Promise<MigrationResult> {
    const startTime = Date.now();
    let mountDb: DatabaseType | null = null;
    try {
      const db = getSQLiteDatabase();
      // Absent on an instance that has never had a document store: then no
      // row has a link, and there is nothing to alias.
      mountDb = openMountIndexDbIfPresent();
      const index = readLinkIndex(mountDb);

      const aliasStep = mountDb ? writeAliases(db, mountDb, index) : null;
      // Asked before the holders are rewritten: afterwards a store-held
      // thumbnail's id is a link id in every holder, and it would look unnamed.
      // Through the aliases too: a pass cut off after the `characters` holder
      // committed has already turned a portrait's X into alias(X).
      const archivedNamedElsewhere = archivedAvatarIdsNamedByHolders(db, readAliases(mountDb));
      const holders = rewriteReferences(db, mountDb, index);
      const archived = retireArchivedAvatarFiles(db, archivedNamedElsewhere);
      const archivedAvatarsCleared = archived.cleared;
      db.exec(`CREATE INDEX IF NOT EXISTS "${MOUNT_LINK_ID_INDEX}" ON "files" ("mountLinkId")`);

      const rewritten = holders.reduce((sum, h) => sum + h.rewritten, 0);
      const unparseable = holders.reduce((sum, h) => sum + h.unparseable, 0);
      const durationMs = Date.now() - startTime;
      const message =
        `Recorded ${aliasStep?.written ?? 0} alias(es) (${aliasStep?.recorded ?? 0} recorded, ` +
        `${aliasStep?.inferred ?? 0} inferred, ${aliasStep?.shared ?? 0} sharing a link; ` +
        `${aliasStep?.noBytes ?? 0} with no bytes, ${aliasStep?.noLink ?? 0} with no link); ` +
        `rewrote ${rewritten} row(s) of references; left ${unparseable} unparseable value(s); ` +
        `cleared ${archivedAvatarsCleared} archived-avatar id(s) (${archived.rowsDeleted} thumbnail row(s) deleted, ` +
        `${archived.rowsKept} kept because something else names them)`;
      logger.info('Stored-file references re-addressed to link ids', {
        context: LOG_CONTEXT,
        aliasStep,
        rewritten,
        unparseable,
        archived,
        durationMs,
      });
      return {
        id: MIGRATION_ID,
        success: true,
        itemsAffected: (aliasStep?.written ?? 0) + rewritten + archivedAvatarsCleared + archived.rowsDeleted,
        message,
        durationMs,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      logger.error('Failed to re-address stored-file references', { context: LOG_CONTEXT, error: errorMessage });
      return {
        id: MIGRATION_ID,
        success: false,
        itemsAffected: 0,
        message: 'Failed to re-address stored-file references to link ids',
        error: errorMessage,
        durationMs: Date.now() - startTime,
        timestamp: new Date().toISOString(),
      };
    } finally {
      if (mountDb) {
        try {
          mountDb.close();
        } catch {
          // Closing a connection that failed mid-run is best-effort.
        }
      }
    }
  },
};
