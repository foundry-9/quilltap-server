/**
 * The `doc_mount_link_aliases` DDL (mount-index database) — single source of
 * truth.
 *
 * One row per retired `files.id` that refactor 4.17 Phase 4 re-addressed to a
 * document-store link: the migration `retarget-file-references-to-links-v1`
 * writes them for rows whose bytes a store already held, and the boot step
 * `settleLegacyFileReferences` for the disk-keyed rows it files into a store.
 * The table is permanent. It is read only by
 * `resolveStoredFile(…, { fromText: true })` (`lib/files/stored-file-ref.ts`),
 * for ids found in text Quilltap cannot rewrite, and a link's aliases leave
 * with the link in `removeLinkTx` / `removeLinksTx`.
 *
 * The repository (`doc-mount-link-aliases.repository.ts`) and the migration
 * create the table through {@link ensureDocMountLinkAliasesTable}; nothing
 * else spells it. The table is not minted from the Zod schema: its key is
 * `legacyFileId`, and the generated-DDL repository base assumes an `id` key.
 *
 * @module database/backends/sqlite/doc-mount-link-aliases-ddl
 */

export const DOC_MOUNT_LINK_ALIASES_TABLE = 'doc_mount_link_aliases';

export const DOC_MOUNT_LINK_ALIASES_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "doc_mount_link_aliases" (
    "legacyFileId" TEXT PRIMARY KEY,
    "linkId" TEXT NOT NULL,
    "matchedBy" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS "idx_doc_mount_link_aliases_link"
    ON "doc_mount_link_aliases" ("linkId")`,
];

export const DOC_MOUNT_LINK_ALIASES_COLUMNS = ['legacyFileId', 'linkId', 'matchedBy', 'createdAt'] as const;

/**
 * The one insert. `OR IGNORE`: an alias, once written, is never replaced, so
 * every writer (the migration, the boot step, restore) can run again safely.
 */
export const DOC_MOUNT_LINK_ALIASES_INSERT_SQL = `
  INSERT OR IGNORE INTO "doc_mount_link_aliases" ("legacyFileId", "linkId", "matchedBy", "createdAt")
  VALUES (?, ?, ?, ?)
`;

/** What `exec` needs: better-sqlite3's `Database`, or anything shaped like it. */
interface ExecDb {
  exec(sql: string): unknown;
}

/** Create the table and its index when they are absent. */
export function ensureDocMountLinkAliasesTable(db: ExecDb): void {
  for (const statement of DOC_MOUNT_LINK_ALIASES_DDL) db.exec(statement);
}
