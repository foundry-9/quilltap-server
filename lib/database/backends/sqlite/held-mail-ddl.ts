/**
 * The `held_mail` DDL — single source of truth.
 *
 * A letter addressed to a disguise that nobody is wearing waits here until
 * someone puts the disguise on (`releaseHeldMail`, lib/post-office/). The
 * migration and the repository tests share these statements; nothing else
 * spells them. See docs/developer/features/complete/disguises.md ("The post").
 *
 * @module database/backends/sqlite/held-mail-ddl
 */

export const HELD_MAIL_TABLE = 'held_mail';

export const HELD_MAIL_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "held_mail" (
    "id" TEXT PRIMARY KEY,
    "disguiseId" TEXT NOT NULL,
    "disguiseName" TEXT NOT NULL,
    "fromName" TEXT NOT NULL,
    "fromPostalId" TEXT NOT NULL,
    "sentAt" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "inReplyTo" TEXT,
    "createdAt" TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS "idx_held_mail_disguise"
    ON "held_mail" ("disguiseId", "sentAt")`,
];

export const HELD_MAIL_COLUMNS = [
  'id', 'disguiseId', 'disguiseName', 'fromName', 'fromPostalId', 'sentAt', 'body', 'inReplyTo', 'createdAt',
] as const;

/** The one INSERT, positional in {@link HELD_MAIL_COLUMNS} order. */
export const HELD_MAIL_INSERT_SQL = `
  INSERT INTO "held_mail"
    (${HELD_MAIL_COLUMNS.map((c) => `"${c}"`).join(', ')})
  VALUES (${HELD_MAIL_COLUMNS.map(() => '?').join(', ')})
`;
