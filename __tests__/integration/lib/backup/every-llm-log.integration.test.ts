/**
 * A backup reads the LLM logs to the end: a page that a damaged log makes
 * short, or a log written meanwhile, ends nothing, and a page that cannot be
 * read is never taken for the last one. A real instance; the read fault is
 * injected at the driver.
 */

import '../../../helpers/real-instance-mocks';
import fs from 'fs';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { sqliteError } from '../../../helpers/sqlite-fault';
import { getRepositories } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { createBackup } from '@/lib/backup/backup-service';
import { readAllLlmLogs } from '@/lib/backup/owned-rows';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { LLM_LOGS_DATABASE, setSiblingDegraded } from '@/lib/database/backends/sqlite/sibling-database';
import type { BackupManifest } from '@/lib/backup/types';

const LOGS = 2500;
const PAGE_OF_LOGS = /^SELECT [^]* FROM "llm_logs"[^]* LIMIT /;

let instance: RealInstance;
const logs = () => getRawLLMLogsDatabase()!;
const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** Newest first: 1 is the newest. Seven logs share each moment, so pages end between logs of one moment. */
function fill(): void {
  const columns = (logs().prepare('SELECT name FROM pragma_table_info(?)').pluck().all('llm_logs') as string[])
    .filter((name) => name !== 'id' && name !== 'createdAt').map((name) => `"${name}"`).join(', ');
  const copy = logs().prepare(
    `INSERT INTO llm_logs (id, createdAt, ${columns}) SELECT ?, ?, ${columns} FROM llm_logs WHERE id = ?`,
  );
  logs().transaction(() => {
    for (let n = 1; n < LOGS; n++) {
      copy.run(idOf(n), new Date(Date.UTC(2026, 5, 1) - Math.floor(n / 7) * 1000).toISOString(), idOf(LOGS));
    }
  })();
}

/** Run `before` ahead of the `nth` page of logs that `run` reads. */
async function atPage<T>(nth: number, before: () => void, run: () => Promise<T>): Promise<T> {
  const db = logs();
  const prepare = db.prepare.bind(db);
  let pages = 0;
  const spy = jest.spyOn(db, 'prepare').mockImplementation(((sql: string) => {
    if (PAGE_OF_LOGS.test(sql) && ++pages === nth) before();
    return prepare(sql);
  }) as never);
  try {
    const answer = await run();
    expect(pages).toBeGreaterThanOrEqual(nth);
    return answer;
  } finally {
    spy.mockRestore();
  }
}
const failing = () => { throw sqliteError('SQLITE_CORRUPT'); };

async function backUp(): Promise<BackupManifest> {
  const { zipPath, manifest } = await createBackup(SINGLE_USER_ID);
  fs.rmSync(zipPath, { force: true });
  return manifest;
}

function damage(from: number, to: number): () => void {
  const set = logs().prepare('UPDATE llm_logs SET type = ? WHERE id BETWEEN ? AND ?');
  set.run('A_TYPE_NOBODY_KNOWS', idOf(from), idOf(to));
  return () => { set.run('CHAT_MESSAGE', idOf(from), idOf(to)); };
}

beforeAll(async () => {
  instance = await startRealInstance('every-llm-log', { template: true });
  await getRepositories().llmLogs.create({
    type: 'CHAT_MESSAGE', provider: 'TEST', modelName: 'small',
    request: { messageCount: 1, messages: [{ role: 'user', content: 'Is the lamp lit?', contentLength: 16, hasAttachments: false }], toolCount: 0 },
    response: { content: 'Since dusk.', contentLength: 11 },
  } as never, { id: idOf(LOGS), createdAt: '2020-01-01T00:00:00.000Z' });
  fill();
}, 240_000);
afterAll(async () => { await instance?.stop(); });

it('reads every log once, newest first, though many share a moment', async () => {
  const { rows, skipped } = await readAllLlmLogs();
  expect(skipped).toEqual([]);
  expect(new Set(rows.map((log) => log.id)).size).toBe(LOGS);
  expect(rows).toHaveLength(LOGS);
  expect(rows.map((log) => log.createdAt)).toEqual(rows.map((log) => log.createdAt).sort().reverse());
}, 240_000);

it('leaves out one damaged log and no other', async () => {
  const mend = damage(12, 12);
  try {
    const { rows, skipped } = await readAllLlmLogs();
    expect(rows).toHaveLength(LOGS - 1);
    expect(skipped).toEqual([expect.objectContaining({ id: idOf(12), reason: 'invalid' })]);
  } finally { mend(); }
}, 240_000);

it('goes on past a page with nothing but damaged logs', async () => {
  const mend = damage(1, 1200);
  try {
    const { rows, skipped } = await readAllLlmLogs();
    expect(rows).toHaveLength(LOGS - 1200);
    expect(skipped).toHaveLength(1200);
  } finally { mend(); }
}, 240_000);

it('reads no log twice when one is written meanwhile', async () => {
  const late = '00000000-0000-4000-9000-000000000001';
  const write = () => {
    logs().exec(`CREATE TEMP TABLE late AS SELECT * FROM llm_logs WHERE id = '${idOf(1)}';
      UPDATE late SET id = '${late}', createdAt = '2026-07-01T00:00:00.000Z';
      INSERT INTO llm_logs SELECT * FROM late; DROP TABLE late;`);
  };
  try {
    const { rows } = await atPage(2, write, () => readAllLlmLogs());
    expect(new Set(rows.map((log) => log.id)).size).toBe(rows.length);
    expect(rows).toHaveLength(LOGS);
  } finally {
    logs().prepare('DELETE FROM llm_logs WHERE id = ?').run(late);
  }
}, 240_000);

it('fails when a page cannot be read, and never takes it for the end', async () => {
  await expect(atPage(2, failing, () => readAllLlmLogs())).rejects.toMatchObject({ code: 'READ_FAILED' });
}, 240_000);

describe('a backup', () => {
  it('holds every log and names nothing when all can be read', async () => {
    const manifest = await backUp();
    expect(manifest.counts.llmLogs).toBe(LOGS);
    expect(manifest).not.toHaveProperty('unread');
  }, 240_000);

  it('holds every log but a damaged one, and names that one', async () => {
    const mend = damage(12, 12);
    try {
      const manifest = await backUp();
      expect(manifest.counts.llmLogs).toBe(LOGS - 1);
      expect(manifest.warnings).toEqual([expect.stringMatching(/^1 LLM log did not validate/)]);
      expect(manifest.unread).toEqual([{ kind: 'rows', name: 'llm_logs', count: 1, contents: '1 LLM log' }]);
    } finally { mend(); }
  }, 240_000);

  it('is still made when the logs cannot be read, and says that they are missing', async () => {
    const manifest = await atPage(2, failing, backUp);
    expect(manifest.counts.llmLogs).toBe(0);
    expect(manifest.unread).toEqual([{ kind: 'table', name: 'llm_logs', contents: 'the LLM logs' }]);
  }, 240_000);

  it('says that the logs are missing when their database could not be opened', async () => {
    setSiblingDegraded(LLM_LOGS_DATABASE, true);
    try {
      const manifest = await backUp();
      expect(manifest.counts.llmLogs).toBe(0);
      expect(manifest.unread).toEqual([{ kind: 'llm-logs', contents: 'the LLM logs and The Log' }]);
    } finally { setSiblingDegraded(LLM_LOGS_DATABASE, false); }
  }, 240_000);
});
