'use strict';

/**
 * A small Quilltap instance in a temporary directory, for tests that run the
 * CLI binary against real (unencrypted) SQLite databases: no `.dbkey`, so the
 * CLI opens them without a key.
 *
 * The tables are created from the CREATE TABLE blocks in
 * docs/developer/DDL.md, never from a copy, so the fixture has the columns the
 * documented schema has. Rows use invented names only.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO = path.join(__dirname, '..', '..');
const QUILLTAP_PKG = path.join(REPO, 'packages', 'quilltap');
const BIN = path.join(QUILLTAP_PKG, 'bin', 'quilltap.js');
const DDL = path.join(REPO, 'docs', 'developer', 'DDL.md');

function loadDriver() {
  try {
    return require(path.join(QUILLTAP_PKG, 'node_modules', 'better-sqlite3-multiple-ciphers'));
  } catch {
    try {
      return require('better-sqlite3-multiple-ciphers');
    } catch {
      return require(path.join(REPO, 'node_modules', 'better-sqlite3'));
    }
  }
}

/**
 * The CREATE TABLE statement DDL.md documents for `table`. The statement ends
 * at the first line whose code (before any `--` comment) ends in `);`: the
 * blocks copied from the schema snapshot close with an indented `  );` or with
 * the last column and `);` on one line, not only with a bare `);`.
 */
function ddlFor(table) {
  const lines = fs.readFileSync(DDL, 'utf8').split('\n');
  const start = lines.findIndex((l) =>
    l.startsWith(`CREATE TABLE "${table}" (`) || l.startsWith(`CREATE TABLE IF NOT EXISTS "${table}" (`));
  if (start === -1) throw new Error(`DDL.md documents no table "${table}"`);
  const end = lines.findIndex((l, i) => i > start && /\);\s*$/.test(l.replace(/--.*$/, '')));
  if (end === -1) throw new Error(`DDL.md's CREATE TABLE "${table}" block has no closing ");"`);
  return lines.slice(start, end + 1).join('\n');
}

const MAIN_TABLES = [
  'characters', 'terminal_sessions', 'chats', 'chat_messages', 'memories', 'projects', 'background_jobs',
  'instance_settings', 'connection_profiles', 'image_profiles', 'embedding_profiles',
];
const LOG_TABLES = ['llm_logs'];
const MOUNT_TABLES = [
  'doc_mount_points', 'doc_mount_folders', 'doc_mount_files', 'doc_mount_file_links',
  'doc_mount_documents', 'doc_mount_blobs', 'doc_mount_chunks',
];

const T = '2026-12-06T05:09:12.000Z';
const IDS = {
  lorian: '6f1e0000-0000-4000-8000-000000000001',
  riya: '1b2c0000-0000-4000-8000-000000000002',
  chat: 'cf510000-0000-4000-8000-000000000003',
  chat2: 'cf520000-0000-4000-8000-000000000004',
  msg: '9a0c0000-0000-4000-8000-000000000005',
  memory: 'aa110000-0000-4000-8000-000000000006',
  memory2: 'aa120000-0000-4000-8000-000000000007',
  log: 'bb110000-0000-4000-8000-000000000008',
  store: 'cc110000-0000-4000-8000-000000000009',
  file: 'dd110000-0000-4000-8000-00000000000a',
  link: 'ee110000-0000-4000-8000-00000000000b',
};

function insert(db, table, row) {
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO "${table}" (${keys.map((k) => `"${k}"`).join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
    .run(...keys.map((k) => row[k]));
}

function seedMain(db) {
  for (const [id, name] of [[IDS.lorian, 'Lorian'], [IDS.riya, 'Riya']]) {
    insert(db, 'characters', { id, userId: 'u1', name, createdAt: T, updatedAt: T });
  }
  insert(db, 'chats', { id: IDS.chat, userId: 'u1', title: 'Sunday Coffee', createdAt: T, updatedAt: T });
  insert(db, 'chats', { id: IDS.chat2, userId: 'u1', title: 'Monday Coffee', createdAt: T, updatedAt: T });
  insert(db, 'chat_messages', {
    id: IDS.msg, chatId: IDS.chat, type: 'message', role: 'ASSISTANT',
    content: 'He wound the brass chronometer twice before breakfast.', createdAt: T,
  });
  insert(db, 'memories', {
    id: IDS.memory, characterId: IDS.lorian, content: 'Lorian keeps a brass chronometer.',
    summary: 'The brass chronometer', createdAt: T, updatedAt: T, embedding: Buffer.alloc(16),
  });
  insert(db, 'memories', {
    id: IDS.memory2, characterId: IDS.lorian, content: 'Riya prefers tea to coffee.',
    summary: 'Tea over coffee', createdAt: T, updatedAt: T,
  });
  insert(db, 'background_jobs', { id: 'job-1', userId: 'u1', type: 'MEMORY_EXTRACTION', status: 'COMPLETED', scheduledAt: T, createdAt: T, updatedAt: T });
}

function seedLogs(db) {
  insert(db, 'llm_logs', {
    id: IDS.log, userId: 'u1', type: 'CHAT_MESSAGE', provider: 'ANTHROPIC', modelName: 'model-x',
    request: '{}', response: '{}', createdAt: T, updatedAt: T, messageId: IDS.msg, chatId: IDS.chat,
  });
}

function seedMounts(db) {
  insert(db, 'doc_mount_points', { id: IDS.store, name: 'Notes', basePath: '', mountType: 'database', createdAt: T, updatedAt: T });
  insert(db, 'doc_mount_files', { id: IDS.file, sha256: 'x'.repeat(64), fileType: 'markdown', source: 'database', fileSizeBytes: 40, createdAt: T, updatedAt: T });
  insert(db, 'doc_mount_file_links', {
    id: IDS.link, fileId: IDS.file, mountPointId: IDS.store, relativePath: 'today.md', fileName: 'today.md',
    lastModified: T, createdAt: T, updatedAt: T,
  });
  insert(db, 'doc_mount_documents', {
    id: 'doc-1', fileId: IDS.file, content: '# Today\nThe brass chronometer is wound.\n',
    contentSha256: 'y'.repeat(64), plainTextLength: 40, createdAt: T, updatedAt: T,
  });
}

/** Build the instance. Returns `{ root, ids, cleanup() }`. */
function buildFixtureInstance() {
  const Database = loadDriver();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-fixture-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir);
  fs.mkdirSync(path.join(root, 'logs'));
  fs.writeFileSync(
    path.join(root, 'logs', 'combined.log'),
    `${JSON.stringify({ timestamp: T, level: 'info', message: 'Server ready' })}\nplain text line\n`,
  );
  const make = (file, tables, seed) => {
    const db = new Database(path.join(dataDir, file));
    for (const t of tables) db.exec(ddlFor(t));
    seed(db);
    db.close();
  };
  make('quilltap.db', MAIN_TABLES, seedMain);
  make('quilltap-llm-logs.db', LOG_TABLES, seedLogs);
  make('quilltap-mount-index.db', MOUNT_TABLES, seedMounts);
  return { root, ids: IDS, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

module.exports = {
  buildFixtureInstance, ddlFor, loadDriver, insert, BIN, QUILLTAP_PKG, REPO, IDS, MAIN_TABLES, LOG_TABLES, MOUNT_TABLES,
};
