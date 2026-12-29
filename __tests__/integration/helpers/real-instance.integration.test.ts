/**
 * A test instance copied from the worker's template is a real new instance
 * (`__tests__/helpers/real-instance.ts`), and what the helper breaks fails the
 * way a damaged database does.
 */

const mockFork = jest.fn();
jest.mock('child_process', () => ({
  ...jest.requireActual('child_process'),
  fork: (...args: unknown[]) => mockFork(...args),
}));

const mockEmbeddingPass = jest.fn();
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: async (id: string) => { mockEmbeddingPass(id); return 0; },
}));

import '../../helpers/real-instance-mocks';

import { EventEmitter } from 'events';
import fs from 'fs';
import path from 'path';
import type { Database } from 'better-sqlite3';
import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { applyWritesUnsafe, settlePostCommitWork } from '@/lib/background-jobs/host/job-dispatcher';
import { ensureProcessorRunning, isProcessorRunning, stopProcessor } from '@/lib/background-jobs/host/processor-host';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import '@/lib/mount-index/watcher';
import { getRepositories } from '@/lib/repositories/factory';
import { getSQLiteDatabasePath } from '@/lib/paths';
import { describeSchema, type InstanceDatabase } from '@/migrations/bootstrap/schema-snapshot';
import { openEncryptedSqlite } from '@/migrations/lib/database-utils';

const HANDLES: Record<InstanceDatabase, () => Database | null> = {
  main: getRawDatabase,
  mountIndex: getRawMountIndexDatabase,
  llmLogs: getRawLLMLogsDatabase,
};
const DATABASES = Object.keys(HANDLES) as InstanceDatabase[];

/** Not SQLite's own: `sqlite_stat1` and its like are the notes `PRAGMA optimize` makes at every close. */
const tablesOf = (db: Database) => db
  .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%' AND name NOT LIKE 'sqlite_%' ORDER BY name")
  .pluck().all() as string[];

/** Every table of the three databases: its part of the schema, and how many rows a new instance has in it. */
function takePicture() {
  const schema: string[] = [];
  const rows: Record<string, number> = {};
  for (const key of DATABASES) {
    const db = HANDLES[key]()!;
    schema.push(...describeSchema(db, key));
    for (const name of tablesOf(db)) {
      rows[`${key}.${name}`] = db.prepare(`SELECT count(*) FROM "${name}"`).pluck().get() as number;
    }
  }
  return { schema, rows };
}

const makeTag = (name: string) => getRepositories().tags.create({ name, nameLower: name.toLowerCase(), quickHide: false });
const tagNames = async () => (await getRepositories().tags.findAll()).map((tag) => tag.name);
const makeChat = (title: string) => getRepositories().chats.create({ title, participants: [] } as never);
const chatTitles = async () => (await getRepositories().chats.findAllOrThrow()).map((chat) => chat.title);

let instance: RealInstance | undefined;
const fromTemplate = async () => (instance = await startRealInstance('qt-from-template', { template: true }));
const stop = async () => {
  await instance?.stop();
  instance = undefined;
};
afterEach(stop);

describe('an instance from the template', () => {
  it('has the schema and the first rows of an instance the migrations built, table by table', async () => {
    instance = await startRealInstance('qt-built');
    const built = takePicture();
    await stop();

    await fromTemplate();
    const copied = takePicture();
    expect(copied).toEqual(built);
    expect(Object.keys(copied.rows)).toEqual(expect.arrayContaining(['main.chats', 'mountIndex.doc_mount_points', 'llmLogs.llm_logs']));
    // A new instance is not an empty one.
    expect(copied.rows['main.migrations_state']).toBeGreaterThan(0);
  }, 120_000);

  it("does not see another's rows, and leaves none in the template", async () => {
    const first = await fromTemplate();
    await makeTag('Fog');
    await expect(tagNames()).resolves.toEqual(['Fog']);
    await stop();

    const second = await fromTemplate();
    expect(second.baseDir).not.toBe(first.baseDir);
    await expect(tagNames()).resolves.toEqual([]);
    await makeTag('Tide');
    await expect(tagNames()).resolves.toEqual(['Tide']);
  }, 60_000);

  it('names neither the template nor the run in its rows or its files', async () => {
    const { baseDir } = await fromTemplate();
    const templates = path.basename(process.env.QUILLTAP_TEST_TEMPLATES!);
    const found: string[] = [];
    for (const key of DATABASES) {
      const db = HANDLES[key]()!;
      for (const name of tablesOf(db)) {
        if (JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()).includes(templates)) found.push(`${key}.${name}`);
      }
    }
    for (const file of fs.readdirSync(baseDir, { recursive: true, encoding: 'utf8' })) {
      const abs = path.join(baseDir, file);
      if (fs.statSync(abs).isFile() && fs.readFileSync(abs).includes(templates)) found.push(file);
    }
    expect(found).toEqual([]);
  }, 60_000);

  it('does not wait for the disk, and puts the environment back', async () => {
    const before = [process.env.QUILLTAP_DATA_DIR, process.env.SQLITE_SYNCHRONOUS];
    const { baseDir } = await fromTemplate();
    for (const key of DATABASES) expect(HANDLES[key]()!.pragma('synchronous', { simple: true })).toBe(0);
    await stop();
    expect([process.env.QUILLTAP_DATA_DIR, process.env.SQLITE_SYNCHRONOUS]).toEqual(before);
    expect(fs.existsSync(baseDir)).toBe(false);
  }, 60_000);
});

describe('stop', () => {
  it("waits for the work a job's writes left behind, while the databases are open", async () => {
    await fromTemplate();
    await makeTag('Fog');
    await applyWritesUnsafe('job-1', []);
    const pending = globalThis.__quilltapJobDispatcher!.postCommitWork!;
    expect(pending.size).toBe(1);
    // A hook with more to do than an empty batch gives it.
    let found: string[] | undefined;
    const hook: Promise<void> = new Promise<void>((resolve) => { setTimeout(resolve, 50); })
      .then(async () => { found = await tagNames(); })
      .finally(() => { pending.delete(hook); });
    pending.add(hook);

    try {
      await stop();
      expect(found).toEqual(['Fog']);
      expect(pending.size).toBe(0);
    } finally {
      await settlePostCommitWork();
    }
  }, 60_000);
});

describe('stop, after a write into a document store', () => {
  it('leaves nothing to start when the timer of its follow-up comes due', async () => {
    await fromTemplate();
    const general = await getGeneralMountPointId() ?? (await getRepositories().docMountPoints.create({
      name: 'Harbor', basePath: '', mountType: 'database', storeType: 'documents', enabled: true,
      includePatterns: [], excludePatterns: [],
    } as never)).id;
    await writeDatabaseDocument(general, 'Fog.md', 'Fog on the harbor.');
    await stop();
    mockEmbeddingPass.mockClear();
    // Longer than the debounce of the follow-up (two seconds).
    await new Promise((resolve) => { setTimeout(resolve, 2_300); });
    expect(mockEmbeddingPass).not.toHaveBeenCalled();
  }, 60_000);
});

describe('stop, when the suite started the job processor', () => {
  it('waits for the job child to go, while the databases are open', async () => {
    await fromTemplate();
    await makeTag('Fog');
    // The child: it goes a moment after it is asked to, as the real one does.
    const child = Object.assign(new EventEmitter(), { killed: false, kill: jest.fn(), send: jest.fn() });
    let found: string[] | undefined;
    child.send.mockImplementation((message: { type: string }) => {
      if (message.type !== 'shutdown') return true;
      setTimeout(async () => {
        found = await tagNames();
        child.emit('exit', 0, null);
        child.emit('close', 0, null);
      }, 50);
      return true;
    });
    mockFork.mockReturnValueOnce(child);
    ensureProcessorRunning();
    expect(isProcessorRunning()).toBe(true);

    try {
      await stop();
      expect(isProcessorRunning()).toBe(false);
      expect(found).toEqual(['Fog']);
    } finally {
      await stopProcessor();
    }
  }, 60_000);
});

describe('breakTable', () => {
  it('fails every read and write of the table, whoever asks, until it is mended', async () => {
    const { breakTable } = await fromTemplate();
    const { id } = await makeChat('Fog');
    const beside = openEncryptedSqlite(getSQLiteDatabasePath());
    try {
      const count = () => beside.prepare('SELECT count(*) FROM chats').pluck().get();
      expect(count()).toBe(1);

      const mend = breakTable('chats');
      await expect(chatTitles()).rejects.toThrow(/malformed/);
      await expect(makeChat('Tide')).rejects.toThrow(/malformed/);
      // Answered from an index alone, and by a connection that was open before.
      expect(() => getRawDatabase()!.prepare('SELECT id FROM chats WHERE id = ?').get(id)).toThrow(/malformed/);
      expect(count).toThrow(/malformed/);
      // The rest of the database is whole.
      await makeTag('Tide');
      await expect(tagNames()).resolves.toEqual(['Tide']);

      mend();
      await expect(chatTitles()).resolves.toEqual(['Fog']);
      expect(count()).toBe(1);
      expect(getRawDatabase()!.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally {
      beside.close();
    }
  }, 60_000);

  it('finds the table in any of the three databases, and the instance still stops', async () => {
    const { breakTable } = await fromTemplate();
    breakTable('doc_mount_points');
    breakTable('llm_logs');
    await expect(getRepositories().docMountPoints.findAllOrThrow()).rejects.toThrow(/malformed/);
    expect(() => getRawLLMLogsDatabase()!.prepare('SELECT * FROM llm_logs').all()).toThrow(/malformed/);
    await stop();
    await fromTemplate();
    await expect(getRepositories().docMountPoints.findAllOrThrow()).resolves.toEqual(expect.any(Array));
  }, 60_000);

  it('can break every ordinary table, and refuses what is none', async () => {
    const { breakTable } = await fromTemplate();
    const before = takePicture();
    const readable: string[] = [];
    const cleared: string[] = [];
    for (const key of DATABASES) {
      const db = HANDLES[key]()!;
      const names = db
        .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND wr = 0 AND name NOT LIKE 'sqlite_%'")
        .pluck().all() as string[];
      expect(names.length).toBeGreaterThan(0);
      for (const name of names) {
        const mend = breakTable(name);
        try {
          db.prepare(`SELECT * FROM "${name}"`).all();
          readable.push(`${key}.${name}`);
        } catch (error) {
          expect(error).toMatchObject({ code: 'SQLITE_CORRUPT' });
        }
        // SQLite may clear a whole table by its pages, without a look at what they are.
        try {
          db.prepare(`DELETE FROM "${name}"`).run();
          cleared.push(`${key}.${name}`);
        } catch (error) {
          expect(error).toMatchObject({ code: 'SQLITE_CORRUPT' });
        }
        mend();
        db.prepare(`SELECT * FROM "${name}"`).all();
      }
      expect([key, db.pragma('integrity_check', { simple: true })]).toEqual([key, 'ok']);
    }
    expect(readable).toEqual([]);
    expect(cleared).toEqual([]);
    expect(takePicture()).toEqual(before);
    expect(() => breakTable('lighthouses')).toThrow('no open database of the test instance has a table "lighthouses"');
    expect(() => breakTable('chat_messages_fts')).toThrow('"chat_messages_fts" is not an ordinary table');
  }, 60_000);
});

describe('closeDatabase', () => {
  it('keeps the main database shut for every later read, the raw handle too', async () => {
    const { closeDatabase } = await fromTemplate();
    await makeChat('Fog');
    closeDatabase('main');
    await expect(chatTitles()).rejects.toThrow(/not connected/);
    await expect(chatTitles()).rejects.toThrow(/not connected/);
    expect(() => getRawDatabase()!.prepare('SELECT 1')).toThrow(/not open/);
    await expect(getRepositories().docMountPoints.findAllOrThrow()).resolves.toEqual(expect.any(Array));
    await stop();
    await fromTemplate();
    await expect(chatTitles()).resolves.toEqual([]);
  }, 60_000);

  it('fails every statement on that database and leaves the others open', async () => {
    const { closeDatabase } = await fromTemplate();
    closeDatabase('mountIndex');
    await expect(getRepositories().docMountPoints.findAllOrThrow()).rejects.toThrow(/not open/);
    await expect(tagNames()).resolves.toEqual([]);
    expect(() => closeDatabase('mountIndex')).toThrow('mountIndex database is not open');
    await stop();
    await fromTemplate();
    await expect(getRepositories().docMountPoints.findAllOrThrow()).resolves.toEqual(expect.any(Array));
  }, 60_000);
});

describe('real-instance-mocks', () => {
  it('throws when the suite loaded the source before it', () => {
    jest.isolateModules(() => {
      require('@/lib/error-utils');
      expect(() => require('../../helpers/real-instance-mocks')).toThrow(
        "real-instance-mocks must be the suite's first import: lib/error-utils.ts was loaded before it",
      );
    });
  });

  it('does not when only the test helpers and packages were', () => {
    jest.isolateModules(() => {
      require('typescript');
      expect(() => require('../../helpers/real-instance-mocks')).not.toThrow();
    });
  });
});
