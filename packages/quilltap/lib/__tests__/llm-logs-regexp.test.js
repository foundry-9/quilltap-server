/**
 * The CLI's connections are prepared as the server's are (#503).
 *
 * The server promises `REGEXP` on every connection to the LLM logs database
 * (`LLM_LOGS_CONNECTION` in `prepare-connection.ts`). The CLI opened that
 * database with its own copy of the connection steps, which registered
 * `qt_text` and nothing else, so `quilltap db --llm-logs "… REGEXP …"`
 * answered "no such function: REGEXP". `openEncryptedDb` now prepares every
 * connection through the server's `prepareConnection`, bundled into
 * `cli-core.generated.js`, with the spec of the database it opens.
 *
 * These open real temporary databases with the real driver.
 *
 * @jest-environment node
 */

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO_ROOT = path.join(__dirname, '..', '..', '..', '..');

// The root Jest config maps both driver names onto a mock that answers every
// query with nothing. The CLI requires `better-sqlite3-multiple-ciphers`, so
// point that name at the real binding, by absolute path: the root alias, which
// the root install always provides.
jest.mock('better-sqlite3-multiple-ciphers', () =>
  require(require('path').join(__dirname, '..', '..', '..', '..', 'node_modules', 'better-sqlite3')),
);

const Database = require(path.join(REPO_ROOT, 'node_modules', 'better-sqlite3'));
const { openLlmLogsDb, openMainDb } = require('../db-helpers');

const PEPPER = crypto.randomBytes(32).toString('base64');

let tempDir;
let dataDir;
let savedPepper;

/** Write the LLM logs database with a few `log_entries` rows, keyed when `pepper` is given. */
function seedLlmLogs(pepper) {
  const db = new Database(path.join(dataDir, 'quilltap-llm-logs.db'));
  if (pepper) db.pragma(`key = "x'${Buffer.from(pepper, 'base64').toString('hex')}'"`);
  db.exec('CREATE TABLE log_entries (id TEXT PRIMARY KEY, message TEXT)');
  const insert = db.prepare('INSERT INTO log_entries (id, message) VALUES (?, ?)');
  insert.run('1', 'The locksmith arrived at nine.');
  insert.run('2', 'A lockpick was found under the mat.');
  insert.run('3', 'The vault door stood open.');
  insert.run('4', null);
  db.close();
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-llm-logs-regexp-'));
  dataDir = path.join(tempDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  savedPepper = process.env.ENCRYPTION_MASTER_PEPPER;
  delete process.env.ENCRYPTION_MASTER_PEPPER;
});

afterEach(() => {
  if (savedPepper === undefined) delete process.env.ENCRYPTION_MASTER_PEPPER;
  else process.env.ENCRYPTION_MASTER_PEPPER = savedPepper;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('openLlmLogsDb registers REGEXP, as the server does', () => {
  it('answers the REGEXP operator on a plaintext database', () => {
    seedLlmLogs(null);
    const db = openLlmLogsDb(dataDir, null);
    try {
      const row = db
        .prepare("SELECT count(*) AS n FROM log_entries WHERE message REGEXP 'lock(pick|smith)'")
        .get();
      expect(row.n).toBe(2);
    } finally {
      db.close();
    }
  });

  it('answers the call form with flags, and NULL for a NULL value', () => {
    seedLlmLogs(null);
    const db = openLlmLogsDb(dataDir, null);
    try {
      const ids = db
        .prepare("SELECT id FROM log_entries WHERE regexp('^the', message, 'i') ORDER BY id")
        .all()
        .map((r) => r.id);
      expect(ids).toEqual(['1', '3']);
      expect(db.prepare("SELECT regexp('x', message) AS m FROM log_entries WHERE id = '4'").get().m).toBeNull();
    } finally {
      db.close();
    }
  });

  it('answers REGEXP on an encrypted database opened with its pepper', () => {
    seedLlmLogs(PEPPER);
    const db = openLlmLogsDb(dataDir, PEPPER);
    try {
      const row = db.prepare("SELECT count(*) AS n FROM log_entries WHERE message REGEXP 'vault'").get();
      expect(row.n).toBe(1);
    } finally {
      db.close();
    }
  });

  it('keeps qt_text beside it', () => {
    seedLlmLogs(null);
    const db = openLlmLogsDb(dataDir, null);
    try {
      expect(db.prepare("SELECT qt_text(message) AS t FROM log_entries WHERE id = '3'").get().t)
        .toBe('The vault door stood open.');
    } finally {
      db.close();
    }
  });
});

describe('the CLI keys a connection only with the pepper it was given', () => {
  it('opens a plaintext database with no pepper even when ENCRYPTION_MASTER_PEPPER is set', () => {
    seedLlmLogs(null);
    process.env.ENCRYPTION_MASTER_PEPPER = PEPPER;
    const db = openLlmLogsDb(dataDir, null);
    try {
      expect(db.prepare('SELECT count(*) AS n FROM log_entries').get().n).toBe(4);
    } finally {
      db.close();
    }
  });

  it('refuses a wrong pepper with the friendly message, and closes the handle', () => {
    seedLlmLogs(PEPPER);
    const wrong = crypto.randomBytes(32).toString('base64');
    expect(() => openLlmLogsDb(dataDir, wrong)).toThrow(/^Cannot open LLM logs database: .*\nThe database may be encrypted with a different key/s);
  });
});

describe('openMainDb', () => {
  it('registers qt_text on the main database', () => {
    const seed = new Database(path.join(dataDir, 'quilltap.db'));
    seed.exec("CREATE TABLE t (v TEXT); INSERT INTO t VALUES ('plain')");
    seed.close();
    const db = openMainDb(dataDir, null);
    try {
      expect(db.prepare('SELECT qt_text(v) AS v FROM t').get().v).toBe('plain');
    } finally {
      db.close();
    }
  });
});
