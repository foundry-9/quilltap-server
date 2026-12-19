/**
 * compress-llm-log-payloads-v1, against a real LLM-logs database: the pass
 * compresses long payloads, and its gate sees the rest of the table after an
 * interrupted pass, in either column (#734).
 *
 * Guards: migrations/scripts/compress-llm-log-payloads.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const actual = jest.requireActual('../../../migrations/lib/database-utils');
  const Database = require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'));
  return {
    isSQLiteBackend: jest.fn(() => true),
    tableExists: actual.tableExists,
    // The migration closes the connection it is handed, so each call opens one.
    openLlmLogsDbIfPresent: jest.fn(() => {
      const logsPath = (global as Record<string, unknown>).__testLlmLogsPath as string;
      return require('fs').existsSync(logsPath) ? new Database(logsPath) : null;
    }),
  };
});

import { compressLlmLogPayloadsMigration as migration } from '../../../migrations/scripts/compress-llm-log-payloads';
import { blobToText, isCompressedTextBlob, textToBlob } from '@/lib/database/text-compression';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const LONG = JSON.stringify({ messages: Array.from({ length: 30 }, (_, i) => ({ role: 'user', content: `Turn ${i} of the evening's talk.` })) });

let tmpDir: string;
let db: any;

function addLog(id: string, request: string | Buffer | null, response: string | Buffer | null): void {
  db.prepare('INSERT INTO llm_logs (id, request, response) VALUES (?, ?, ?)').run(id, request, response);
}

function row(id: string): { request: unknown; response: unknown } {
  return db.prepare('SELECT request, response FROM llm_logs WHERE id = ?').get(id);
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-llm-logs-migration-'));
  const logsPath = path.join(tmpDir, 'quilltap-llm-logs.db');
  (global as Record<string, unknown>).__testLlmLogsPath = logsPath;
  db = new Database(logsPath);
  db.exec('CREATE TABLE "llm_logs" ("id" TEXT PRIMARY KEY, "request" TEXT, "response" TEXT)');
});

afterEach(() => {
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('compress-llm-log-payloads-v1', () => {
  it('compresses long payloads and then has nothing to do', async () => {
    addLog('long', LONG, LONG);
    addLog('short', '{"a":1}', null);

    await expect(migration.shouldRun()).resolves.toBe(true);
    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(isCompressedTextBlob(row('long').request)).toBe(true);
    expect(blobToText(row('long').response)).toBe(LONG);
    expect(row('short').request).toBe('{"a":1}');
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('sees the rest of the table after an interrupted pass (#734)', async () => {
    const packed = textToBlob(LONG) as Buffer;
    for (let i = 0; i < 60; i++) addLog(`done-${String(i).padStart(3, '0')}`, packed, packed);
    for (let i = 0; i < 4; i++) addLog(`left-${i}`, LONG, LONG);

    await expect(migration.shouldRun()).resolves.toBe(true);

    const result = await migration.run();
    expect(result.itemsAffected).toBe(4);
    await expect(migration.shouldRun()).resolves.toBe(false);
  });

  it('runs for a long response beside a short request (#734)', async () => {
    addLog('response-only', '{"a":1}', LONG);

    await expect(migration.shouldRun()).resolves.toBe(true);
  });

  it('answers false with no LLM-logs database', async () => {
    db.close();
    fs.rmSync(path.join(tmpDir, 'quilltap-llm-logs.db'));

    await expect(migration.shouldRun()).resolves.toBe(false);

    // Reopen so afterEach has a connection to close.
    db = new Database(':memory:');
  });
});
