/**
 * In an autonomous room's turn, `doc_write_blob` never writes over a file the
 * same turn is still moving or deleting (refactor 5.1, S4.P27). The delete or
 * move is buffered in the job child until the turn commits, and the write goes
 * to the parent at once. The parent found the old link still at the path and
 * put the new bytes in it, so the change that then landed took them away.
 *
 * The tools, the child's repository proxy, the host-RPC dispatcher, the byte
 * pipeline and the applier are real, on a throwaway instance. Only the IPC
 * channel between the two processes is a direct call.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({ callHost: jest.fn() }));
// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories, provideChildRepositories, _resetRepositoriesForTesting } from '@/lib/repositories/factory';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import {
  __resetProxyCacheForTesting, flushPendingWrites, getChildRepositoriesProxy, runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { callHost } from '@/lib/background-jobs/child/host-rpc-client';
import { dispatchHostRpc } from '@/lib/background-jobs/host/host-rpc-dispatcher';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { provideParentCaller } from '@/lib/process/parent-call';
import { readMountFileBytes } from '@/lib/mount-index/read-file';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';

const OLD = Buffer.from([1, 2, 3, 4, 0, 255]);
const NEW = Buffer.from([9, 8, 7, 6, 0, 254]);

let instance: RealInstance;
let shelf: string;
let annex: string;
let chatId: string;
let counter = 0;

const repos = () => getRepositories();

/** Be the parent (the real repositories) or the job child (its proxy). */
function be(role: 'parent' | 'child') {
  if (role === 'child') process.env.QUILLTAP_JOB_CHILD = '1';
  else delete process.env.QUILLTAP_JOB_CHILD;
  _resetRepositoriesForTesting();
}

const makeStore = async (name: string, basePath = ''): Promise<string> => (await repos().docMountPoints.create({
  name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
  enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

const tool = (name: string, input: Record<string, unknown>) =>
  executeDocEditTool(name, { mount_point: shelf, ...input }, { userId: SINGLE_USER_ID, chatId, operatorOverride: true } as never);
const ok = async (name: string, input: Record<string, unknown>) => {
  const answer = await tool(name, input);
  expect(answer).toMatchObject({ success: true });
  return answer.result as never as Record<string, unknown>;
};
const write = (path: string, bytes: Buffer, mime_type = 'application/octet-stream', mount_point = shelf) =>
  tool('doc_write_blob', { mount_point, path, data_base64: bytes.toString('base64'), mime_type });
const remove = (path: string) => ok('doc_delete_blob', { path });
const move = (path: string, new_path: string) => ok('doc_move_file', { scope: 'document_store', path, new_path });

const put = async (path: string, bytes = OLD, mime?: string) => {
  expect((await write(path, bytes, mime)).error).toBeUndefined();
};
const files = async (store = shelf) =>
  (await repos().docMountFileLinks.findByMountPointId(store)).map((l) => l.relativePath).sort();
const bytesAt = async (path: string, store = shelf) => (await readMountFileBytes(store, path)).bytes;

/** The blob announcements the Librarian made in the chat. */
const uploadNotes = async () => (await repos().chats.getMessages(chatId))
  .filter((m) => 'systemKind' in m && m.systemKind === 'blob-written-by-user').length;

/** Run a turn in the child, then apply what it buffered in the parent. */
async function turn(work: () => Promise<void>) {
  be('child');
  let writes;
  try {
    writes = await runWithJobScope('job-turn', async () => {
      await work();
      return flushPendingWrites();
    });
  } finally {
    be('parent');
  }
  await applyWritesUnsafe('job-turn', writes, 'AUTONOMOUS_ROOM_TURN', chatId);
}

function expectRefused(answer: { success: boolean; error?: string }, path: string) {
  expect(answer.success).toBe(false);
  expect(answer.error).toContain(path);
  expect(answer.error).toMatch(/in this turn/);
  expect(answer.error).toMatch(/another path/);
}

beforeAll(async () => {
  provideChildRepositories(getChildRepositoriesProxy);
  provideParentCaller((method, ...args) => callHost(method as never, ...args));
  instance = await startRealInstance('blob-over-pending');
}, 240_000);

afterAll(async () => {
  delete process.env.QUILLTAP_JOB_CHILD;
  provideParentCaller(null);
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  __resetProxyCacheForTesting();
  be('parent');
  shelf = await makeStore(`Shelf ${counter}`);
  annex = await makeStore(`Annex ${counter}`);
  chatId = (await repos().chats.create({ title: 'The harbor office', participants: [] } as never)).id;
  jest.mocked(callHost).mockReset().mockImplementation(async (method, ...args) => {
    be('parent');
    try {
      const res = await dispatchHostRpc({ type: 'host-rpc', requestId: 'r', method, args: structuredClone(args) });
      if (!res.ok) throw new Error(res.error?.message);
      return structuredClone(res.result) as never;
    } finally {
      be('child');
    }
  });
});

describe('after a delete in the same turn (L056)', () => {
  it.each(['doc_delete_blob', 'doc_delete_file'])('refuses the path %s emptied, and reports no write', async (door) => {
    await put('charts/bay.bin');
    let answer!: Awaited<ReturnType<typeof write>>;
    await turn(async () => {
      await ok(door, { path: 'charts/bay.bin', ...(door === 'doc_delete_file' ? { scope: 'document_store' } : {}) });
      answer = await write('charts/bay.bin', NEW);
    });

    // Whatever the tool said was stored must be there once the turn commits.
    if (answer.success) expect(await files()).toEqual(['charts/bay.bin']);
    expectRefused(answer, 'charts/bay.bin');
    expect(await uploadNotes()).toBe(1); // the first upload's
    expect(await files()).toEqual([]);
  });

  it('compares the path the store keeps: a PNG goes in under a .webp name', async () => {
    const paint = (r: number) => sharp({ create: { width: 32, height: 24, channels: 3, background: { r, g: 20, b: 90 } } }).png().toBuffer();
    await put('charts/bay.png', await paint(10), 'image/png');
    expect(await files()).toEqual(['charts/bay.webp']);

    const second = await paint(200);
    let answer!: Awaited<ReturnType<typeof write>>;
    await turn(async () => {
      await remove('charts/bay.webp');
      answer = await write('charts/bay.png', second, 'image/png');
    });

    if (answer.success) expect(await files()).toEqual(['charts/bay.webp']);
    expectRefused(answer, 'charts/bay.webp');
    expect(await files()).toEqual([]);
  });

  it('refuses it when the deleted file was a document, or was spelled in other letter case', async () => {
    await ok('doc_write_file', { scope: 'document_store', path: 'Notes/Harbor.txt', content: 'The tide is out.' });
    let answer!: Awaited<ReturnType<typeof write>>;
    await turn(async () => {
      await ok('doc_delete_file', { scope: 'document_store', path: 'Notes/Harbor.txt' });
      answer = await write('notes/harbor.txt', NEW);
    });
    expectRefused(answer, 'notes/harbor.txt');
    expect(await files()).toEqual([]);
  });

  it('refuses a second write after the turn deleted its own first one', async () => {
    let answer!: Awaited<ReturnType<typeof write>>;
    await turn(async () => {
      await put('charts/bay.bin');
      await remove('charts/bay.bin');
      answer = await write('charts/bay.bin', NEW);
    });
    expectRefused(answer, 'charts/bay.bin');
    expect(await files()).toEqual([]);
  });

  it('takes the write in the next turn', async () => {
    await put('charts/bay.bin');
    await turn(async () => { await remove('charts/bay.bin'); });
    await turn(async () => { await put('charts/bay.bin', NEW); });
    expect((await bytesAt('charts/bay.bin')).equals(NEW)).toBe(true);
  });
});

describe('after a move in the same turn (L057)', () => {
  it('refuses the old path, and the original arrives whole', async () => {
    await put('charts/bay.bin');
    let answer!: Awaited<ReturnType<typeof write>>;
    await turn(async () => {
      await move('charts/bay.bin', 'archive/bay.bin');
      answer = await write('charts/bay.bin', NEW);
    });

    expect(await files()).toContain('archive/bay.bin');
    expect((await bytesAt('archive/bay.bin')).equals(OLD)).toBe(true);
    expectRefused(answer, 'charts/bay.bin');
    expect(await files()).toEqual(['archive/bay.bin']);
  });

  it('refuses the path a file is on its way to, and that file arrives', async () => {
    await put('charts/bay.bin');
    let answer!: Awaited<ReturnType<typeof write>>;
    await turn(async () => {
      await move('charts/bay.bin', 'archive/Bay.bin');
      answer = await write('archive/bay.bin', NEW);
    });

    expectRefused(answer, 'archive/bay.bin');
    expect(await files()).toEqual(['archive/Bay.bin']);
    expect((await bytesAt('archive/Bay.bin')).equals(OLD)).toBe(true);
  });

  it('writes nothing when the parent cannot read what is at the path', async () => {
    await put('charts/bay.bin');
    let answer!: Awaited<ReturnType<typeof write>>;
    await turn(async () => {
      await move('charts/bay.bin', 'archive/bay.bin');
      const host = jest.mocked(callHost).getMockImplementation()!;
      jest.mocked(callHost).mockImplementationOnce(async (...call) => {
        // Every read of the links fails, as on a damaged database.
        const reads = jest.spyOn(DocMountFileLinksRepository.prototype as never, 'queryJoined' as never)
          .mockRejectedValue(new Error('database disk image is malformed') as never);
        try {
          return await host(...call);
        } finally {
          reads.mockRestore();
        }
      });
      answer = await write('charts/bay.bin', NEW);
    });
    expect(answer).toMatchObject({ success: false, error: expect.stringMatching(/^Could not store the blob/) });
    expect(await files()).toEqual(['archive/bay.bin']);
    expect((await bytesAt('archive/bay.bin')).equals(OLD)).toBe(true);
  });

  it('refuses a path of a folder the turn has moved', async () => {
    await put('charts/bay.bin');
    let answer!: Awaited<ReturnType<typeof write>>;
    await turn(async () => {
      await ok('doc_move_folder', { path: 'charts', new_path: 'archive' });
      answer = await write('charts/bay.bin', NEW);
    });
    expectRefused(answer, 'charts/bay.bin');
    expect(await files()).toEqual(['archive/bay.bin']);
    expect((await bytesAt('archive/bay.bin')).equals(OLD)).toBe(true);
  });
});

describe('what the guard lets through', () => {
  it('another path, the same path in another store, and an ordinary overwrite', async () => {
    await put('charts/bay.bin');
    await put('charts/pier.bin');
    await put('charts/quay.bin');
    await turn(async () => {
      await remove('charts/bay.bin');
      await move('charts/pier.bin', 'archive/pier.bin');
      await put('charts/new.bin', NEW);
      await put('charts/quay.bin', NEW);
      expect(await write('charts/bay.bin', NEW, undefined, annex)).toMatchObject({ success: true });
      expect(await write('archive/pier.bin', NEW, undefined, annex)).toMatchObject({ success: true });
    });

    expect(await files()).toEqual(['archive/pier.bin', 'charts/new.bin', 'charts/quay.bin']);
    expect((await bytesAt('charts/quay.bin')).equals(NEW)).toBe(true);
    expect(await files(annex)).toEqual(['archive/pier.bin', 'charts/bay.bin']);
  });

  it('a name that differs from a moved file\'s in an accented letter\'s case, which is another file', async () => {
    await put('charts/bay.bin');
    await turn(async () => {
      await move('charts/bay.bin', 'archive/CAFÉ.bin');
      await put('archive/Café.bin', NEW);
      expectRefused(await write('archive/CAFÉ.bin', NEW), 'archive/CAFÉ.bin');
    });
    expect((await files()).length).toBe(2);
    expect((await bytesAt('archive/CAFÉ.bin')).equals(OLD)).toBe(true);
    expect((await bytesAt('archive/Café.bin')).equals(NEW)).toBe(true);
  });

  it('every write in the server process, where a delete has landed when it returns', async () => {
    await put('charts/bay.bin');
    await remove('charts/bay.bin');
    await put('charts/bay.bin', NEW);
    expect((await bytesAt('charts/bay.bin')).equals(NEW)).toBe(true);
    expect(callHost).not.toHaveBeenCalled();
  });
});

describe('an upload that a folder-backed store keeps in the database', () => {
  let folder: string;

  beforeEach(async () => {
    folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'blob-over-pending-')));
    shelf = await makeStore(`Folder ${counter}`, folder);
    await put('bay.bin');
    await put('pier.bin');
  });
  afterEach(async () => {
    await repos().docMountPoints.update(shelf, { enabled: false });
    await fs.rm(folder, { recursive: true, force: true });
  });

  it('is replaced after doc_delete_file and doc_move_file, which land at once there', async () => {
    await turn(async () => {
      await ok('doc_delete_file', { scope: 'document_store', path: 'bay.bin' });
      await put('bay.bin', NEW);
      await move('pier.bin', 'quay.bin');
      await put('pier.bin', NEW);
    });
    expect(await files()).toEqual(['bay.bin', 'pier.bin', 'quay.bin']);
    expect((await bytesAt('bay.bin')).equals(NEW)).toBe(true);
    expect((await bytesAt('pier.bin')).equals(NEW)).toBe(true);
    expect((await bytesAt('quay.bin')).equals(OLD)).toBe(true);
  });

  it('is refused after doc_delete_blob, which waits for the turn there too (L056)', async () => {
    let answer!: Awaited<ReturnType<typeof write>>;
    await turn(async () => {
      await remove('bay.bin');
      answer = await write('bay.bin', NEW);
    });
    if (answer.success) expect(await files()).toEqual(['bay.bin', 'pier.bin']);
    expectRefused(answer, 'bay.bin');
    expect(await files()).toEqual(['pier.bin']);
  });
});
