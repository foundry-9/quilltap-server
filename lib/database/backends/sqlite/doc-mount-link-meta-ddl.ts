/**
 * The `doc_mount_link_meta` and `doc_mount_link_subjects` DDL (mount-index
 * database) — single source of truth.
 *
 * What a `files` row knew about a stored file that the link did not, kept
 * beside the link (refactor 4.17 file identity spec §5.5, Phase 7):
 *
 * - `doc_mount_link_meta`, one row per link: category, source, measured
 *   dimensions, the generation record, the avatar cache key, the moderation
 *   verdict, the tags and, for a file Quilltap re-filed into Quilltap Uploads
 *   (`recovered/`, `restored/`), the folder it was filed under before
 *   (`refiledFromFolder`, refactor 4.17 Phase 11: what the retired `files`
 *   row's `folderPath` held for it).
 * - `doc_mount_link_subjects`, one row per (link, subject): the ids the file
 *   is "for" (was `files.linkedTo`).
 *
 * No foreign keys (none of the mount-index tables carry them): both leave
 * with their link inside `removeLinkTx` / `removeLinksTx`
 * (`doc-mount-file-links.repository.ts`). `addLinkAt` copies the meta row
 * (less `generationKey`) in its own transaction.
 *
 * The repository (`doc-mount-link-meta.repository.ts`) and the migration
 * `copy-file-metadata-beside-links-v1` create the tables through
 * {@link ensureDocMountLinkMetaTables}; nothing else spells them. Not minted
 * from the Zod schemas: the meta key is `linkId`, the subjects key is
 * composite, and the `generationKey` index is partial, none of which the
 * schema translator (`generateDDL`) can express.
 *
 * @module database/backends/sqlite/doc-mount-link-meta-ddl
 */

import { getErrorMessage } from '@/lib/error-utils';

export const DOC_MOUNT_LINK_META_TABLE = 'doc_mount_link_meta';
export const DOC_MOUNT_LINK_SUBJECTS_TABLE = 'doc_mount_link_subjects';

export const DOC_MOUNT_LINK_META_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "doc_mount_link_meta" (
    "linkId" TEXT PRIMARY KEY,
    "category" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "generationPrompt" TEXT,
    "generationModel" TEXT,
    "generationRevisedPrompt" TEXT,
    "generationKey" TEXT,
    "generationModeration" TEXT,
    "tags" TEXT NOT NULL DEFAULT '[]',
    "refiledFromFolder" TEXT,
    "createdAt" TEXT NOT NULL,
    "updatedAt" TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS "idx_doc_mount_link_meta_generationKey"
    ON "doc_mount_link_meta" ("generationKey") WHERE "generationKey" IS NOT NULL`,
  `CREATE TABLE IF NOT EXISTS "doc_mount_link_subjects" (
    "linkId" TEXT NOT NULL,
    "subjectId" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL,
    PRIMARY KEY ("linkId", "subjectId")
  )`,
  `CREATE INDEX IF NOT EXISTS "idx_doc_mount_link_subjects_subject"
    ON "doc_mount_link_subjects" ("subjectId")`,
];

export const DOC_MOUNT_LINK_META_COLUMNS = [
  'linkId',
  'category',
  'source',
  'width',
  'height',
  'generationPrompt',
  'generationModel',
  'generationRevisedPrompt',
  'generationKey',
  'generationModeration',
  'tags',
  'refiledFromFolder',
  'createdAt',
  'updatedAt',
] as const;

export const DOC_MOUNT_LINK_SUBJECTS_COLUMNS = ['linkId', 'subjectId', 'createdAt'] as const;

/** The descriptive columns: everything but the key and the timestamps. */
const DESCRIPTIVE_COLUMNS = DOC_MOUNT_LINK_META_COLUMNS.filter(
  c => c !== 'linkId' && c !== 'createdAt' && c !== 'updatedAt',
);

const META_PLACEHOLDERS = DOC_MOUNT_LINK_META_COLUMNS.map(() => '?').join(', ');
const META_COLUMN_LIST = DOC_MOUNT_LINK_META_COLUMNS.map(c => `"${c}"`).join(', ');

/**
 * Every write below lands only while the link exists: the last parameter of
 * each is the link id again, checked here, so a write replayed after its link
 * has gone (a buffered subject from the job child, a backup's row for a link
 * restore skipped) leaves no row that nothing would ever delete.
 */
const WHILE_LINK_EXISTS = `WHERE EXISTS (SELECT 1 FROM "doc_mount_file_links" WHERE "id" = ?)`;

/**
 * Insert a meta row, keeping one already there (`OR IGNORE`). Parameters in
 * {@link DOC_MOUNT_LINK_META_COLUMNS} order, then the link id. The backfill
 * migration and restore use it, so a rerun changes nothing.
 */
export const DOC_MOUNT_LINK_META_INSERT_OR_IGNORE_SQL =
  `INSERT OR IGNORE INTO "doc_mount_link_meta" (${META_COLUMN_LIST}) SELECT ${META_PLACEHOLDERS} ${WHILE_LINK_EXISTS}`;

/**
 * Write a link's meta, replacing the descriptive columns of one already there
 * and keeping its `createdAt`. Parameters in {@link DOC_MOUNT_LINK_META_COLUMNS}
 * order, then the link id. A bridge write that re-points a link at new bytes
 * (an `overwrite`) re-describes it this way.
 */
export const DOC_MOUNT_LINK_META_UPSERT_SQL =
  `INSERT INTO "doc_mount_link_meta" (${META_COLUMN_LIST}) SELECT ${META_PLACEHOLDERS} ${WHILE_LINK_EXISTS}
   ON CONFLICT("linkId") DO UPDATE SET ${[...DESCRIPTIVE_COLUMNS, 'updatedAt'].map(c => `"${c}" = excluded."${c}"`).join(', ')}`;

/**
 * Insert a subject row, keeping one already there. Parameters: linkId,
 * subjectId, createdAt, then the link id.
 */
export const DOC_MOUNT_LINK_SUBJECT_INSERT_SQL =
  `INSERT OR IGNORE INTO "doc_mount_link_subjects" ("linkId", "subjectId", "createdAt") SELECT ?, ?, ? ${WHILE_LINK_EXISTS}`;

/**
 * Copy one link's descriptive meta to another link (the meta half of
 * `addLinkAt`): everything but `generationKey`, which belongs to the one link
 * that is the avatar roll. Parameters: new linkId, createdAt, updatedAt,
 * source linkId. Keeps a meta row the new link already has.
 */
export const DOC_MOUNT_LINK_META_COPY_SQL =
  `INSERT OR IGNORE INTO "doc_mount_link_meta" (${META_COLUMN_LIST})
   SELECT ?, ${DESCRIPTIVE_COLUMNS.map(c => (c === 'generationKey' ? 'NULL' : `"${c}"`)).join(', ')}, ?, ?
     FROM "doc_mount_link_meta" WHERE "linkId" = ?`;

/**
 * The parameters of {@link DOC_MOUNT_LINK_META_INSERT_OR_IGNORE_SQL} and
 * {@link DOC_MOUNT_LINK_META_UPSERT_SQL} for one meta row: its columns in
 * order (`tags` as JSON text), then the link id the existence check takes.
 */
export function linkMetaRowParams(row: { linkId: string } & Partial<Record<(typeof DOC_MOUNT_LINK_META_COLUMNS)[number], unknown>>): unknown[] {
  return [
    ...DOC_MOUNT_LINK_META_COLUMNS.map(column => (column === 'tags' ? JSON.stringify(row.tags ?? []) : row[column] ?? null)),
    row.linkId,
  ];
}

/** What `exec` needs: better-sqlite3's `Database`, or anything shaped like it. */
interface ExecDb {
  exec(sql: string): unknown;
  prepare?(sql: string): { all(...params: unknown[]): unknown[] };
}

/**
 * Columns added to `doc_mount_link_meta` after its first release, each with
 * the `ALTER TABLE` that adds it to a table made before it. The `CREATE`
 * above already carries them, so a new table needs none.
 */
const ADDED_META_COLUMNS: ReadonlyArray<{ column: string; sql: string }> = [
  // Refactor 4.17 Phase 11 (4.19): the folder a re-filed file was filed under.
  { column: 'refiledFromFolder', sql: 'ALTER TABLE "doc_mount_link_meta" ADD COLUMN "refiledFromFolder" TEXT' },
];

/**
 * Create both tables and their indexes when they are absent, and add any
 * column a table made by an earlier release lacks. Idempotent.
 */
export function ensureDocMountLinkMetaTables(db: ExecDb): void {
  for (const statement of DOC_MOUNT_LINK_META_DDL) db.exec(statement);
  const present = db.prepare
    ? new Set((db.prepare('PRAGMA table_info("doc_mount_link_meta")').all() as Array<{ name: string }>).map((c) => c.name))
    : null;
  for (const added of ADDED_META_COLUMNS) {
    if (present?.has(added.column)) continue;
    try {
      db.exec(added.sql);
    } catch (error) {
      // Without `prepare` the column's presence is learned by trying.
      if (!/duplicate column/i.test(getErrorMessage(error))) throw error;
    }
  }
}
