/**
 * The `chat_disguise_timeline` DDL — single source of truth.
 *
 * The table-creation migration and the repository tests share these
 * statements; nothing else spells them. Append-only: nothing renumbers,
 * prunes or rewrites a row. See docs/developer/features/complete/disguises.md.
 *
 * @module database/backends/sqlite/chat-disguise-timeline-ddl
 */

export const CHAT_DISGUISE_TIMELINE_TABLE = 'chat_disguise_timeline';

/**
 * By character: a deleted character's rows go, and the avatar rolls ask which
 * disguises a character has worn. Added after the table shipped to
 * development instances; `add-chat-disguise-timeline-character-index-v1`
 * puts it on a table that already exists.
 */
export const CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX = 'idx_chat_disguise_timeline_character';
export const CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX_DDL = `CREATE INDEX IF NOT EXISTS "${CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX}"
    ON "chat_disguise_timeline" ("characterId")`;

export const CHAT_DISGUISE_TIMELINE_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "chat_disguise_timeline" (
    "id" TEXT PRIMARY KEY,
    "chatId" TEXT NOT NULL REFERENCES "chats"("id") ON DELETE CASCADE,
    "participantId" TEXT NOT NULL,
    "characterId" TEXT NOT NULL,
    "entryIndex" INTEGER NOT NULL,
    "effectiveAt" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "disguiseId" TEXT,
    "disguiseName" TEXT,
    "snapshot" TEXT,
    "announcement" TEXT NOT NULL,
    "knownTo" TEXT NOT NULL,
    "outfitEntryBefore" INTEGER,
    "sourceMountPointId" TEXT,
    "sourcePath" TEXT,
    "hostMessageId" TEXT,
    "source" TEXT NOT NULL,
    "createdAt" TEXT NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS "idx_chat_disguise_timeline_entry"
    ON "chat_disguise_timeline" ("chatId", "participantId", "entryIndex")`,
  `CREATE INDEX IF NOT EXISTS "idx_chat_disguise_timeline_at"
    ON "chat_disguise_timeline" ("chatId", "participantId", "effectiveAt")`,
  `CREATE INDEX IF NOT EXISTS "idx_chat_disguise_timeline_disguise"
    ON "chat_disguise_timeline" ("disguiseId")`,
  CHAT_DISGUISE_TIMELINE_CHARACTER_INDEX_DDL,
];

export const CHAT_DISGUISE_TIMELINE_COLUMNS = [
  'id', 'chatId', 'participantId', 'characterId', 'entryIndex', 'effectiveAt', 'kind',
  'disguiseId', 'disguiseName', 'snapshot', 'announcement', 'knownTo', 'outfitEntryBefore',
  'sourceMountPointId', 'sourcePath', 'hostMessageId', 'source', 'createdAt',
] as const;

/** The one INSERT, positional in {@link CHAT_DISGUISE_TIMELINE_COLUMNS} order. */
export const CHAT_DISGUISE_TIMELINE_INSERT_SQL = `
  INSERT INTO "chat_disguise_timeline"
    (${CHAT_DISGUISE_TIMELINE_COLUMNS.map((c) => `"${c}"`).join(', ')})
  VALUES (${CHAT_DISGUISE_TIMELINE_COLUMNS.map(() => '?').join(', ')})
`;
