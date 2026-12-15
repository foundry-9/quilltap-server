/**
 * `quilltap maintenance` (#699): orphaned conversation chunks and embedding
 * status rows whose entity or profile is gone.
 *
 * Counted by `status` and removed by `run`, as the server's daily sweep does
 * (`deleteOrphaned`, then `pruneEmbeddingStatus`). Only rows whose owner is
 * truly gone go; a type whose owning table is absent is left alone; a second
 * pass finds nothing.
 */

'use strict';

const path = require('path');
// The real driver, by absolute path: jest maps the bare specifier to a mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
const {
  judgeDeadStatusRows,
  countOrphanedConversationChunks,
} = require('../maintenance-commands');

function createMain({ withHelpDocs = true } = {}) {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE chats (id TEXT PRIMARY KEY);
    CREATE TABLE memories (id TEXT PRIMARY KEY);
    CREATE TABLE conversation_chunks (id TEXT PRIMARY KEY, chatId TEXT, content TEXT, embedding BLOB);
    CREATE TABLE embedding_profiles (id TEXT PRIMARY KEY);
    CREATE TABLE embedding_status (id TEXT PRIMARY KEY, entityType TEXT, entityId TEXT, profileId TEXT, status TEXT, error TEXT);
  `);
  if (withHelpDocs) db.exec('CREATE TABLE help_docs (id TEXT PRIMARY KEY)');
  db.exec(`
    INSERT INTO chats VALUES ('chat-live');
    INSERT INTO memories VALUES ('mem-live');
    INSERT INTO conversation_chunks VALUES ('cc-live', 'chat-live', 'x', NULL), ('cc-orphan', 'chat-gone', 'y', NULL);
    INSERT INTO embedding_profiles VALUES ('p1');
    INSERT INTO embedding_status VALUES
      ('s1', 'MEMORY', 'mem-live', 'p1', 'EMBEDDED', NULL),
      ('s2', 'MEMORY', 'mem-gone', 'p1', 'PENDING', NULL),
      ('s3', 'CONVERSATION_CHUNK', 'cc-live', 'p1', 'PENDING', NULL),
      ('s4', 'CONVERSATION_CHUNK', 'cc-gone', 'p1', 'FAILED', 'Empty input'),
      ('s5', 'MOUNT_CHUNK', 'mc-live', 'p1', 'EMBEDDED', NULL),
      ('s6', 'MOUNT_CHUNK', 'mc-gone', 'p1', 'PENDING', NULL),
      ('s7', 'MEMORY', 'mem-live', 'p-deleted', 'PENDING', NULL);
  `);
  if (withHelpDocs) {
    db.exec(`
      INSERT INTO help_docs VALUES ('help-live');
      INSERT INTO embedding_status VALUES
        ('s8', 'HELP_DOC', 'help-live', 'p1', 'EMBEDDED', NULL),
        ('s9', 'HELP_DOC', 'help-gone', 'p1', 'FAILED', 'Help doc not found');
    `);
  }
  return db;
}

function createMounts() {
  const db = new Database(':memory:');
  db.exec("CREATE TABLE doc_mount_chunks (id TEXT PRIMARY KEY); INSERT INTO doc_mount_chunks VALUES ('mc-live');");
  return db;
}

const statusIds = (db) => db.prepare('SELECT id FROM embedding_status ORDER BY id').all().map((r) => r.id);

describe('judgeDeadStatusRows', () => {
  it('counts the rows of gone entities and deleted profiles without deleting', () => {
    const main = createMain();
    const counts = judgeDeadStatusRows(main, createMounts(), false);
    expect(counts).toEqual({ MEMORY: 1, CONVERSATION_CHUNK: 1, HELP_DOC: 1, MOUNT_CHUNK: 1, deletedProfiles: 1 });
    expect(statusIds(main)).toHaveLength(9);
  });

  it('deletes only rows whose owner is gone, and a second pass finds nothing', () => {
    const main = createMain();
    const mounts = createMounts();
    judgeDeadStatusRows(main, mounts, true);
    expect(statusIds(main)).toEqual(['s1', 's3', 's5', 's8']);
    expect(judgeDeadStatusRows(main, mounts, false)).toEqual({
      MEMORY: 0, CONVERSATION_CHUNK: 0, HELP_DOC: 0, MOUNT_CHUNK: 0, deletedProfiles: 0,
    });
  });

  it('leaves mount chunk rows alone when the mount index cannot be read, and a type whose table is absent', () => {
    const main = createMain({ withHelpDocs: false });
    main.exec("INSERT INTO embedding_status VALUES ('s9', 'HELP_DOC', 'help-gone', 'p1', 'FAILED', NULL)");
    const result = judgeDeadStatusRows(main, null, true);
    expect(result.MOUNT_CHUNK).toBeNull();
    expect(result.HELP_DOC).toBeNull();
    expect(statusIds(main)).toEqual(expect.arrayContaining(['s5', 's6', 's9']));
  });
});

describe('countOrphanedConversationChunks', () => {
  it('counts chunks whose chat is gone', () => {
    expect(countOrphanedConversationChunks(createMain())).toBe(1);
  });

  it('answers null when the tables are absent', () => {
    expect(countOrphanedConversationChunks(new Database(':memory:'))).toBeNull();
  });
});
