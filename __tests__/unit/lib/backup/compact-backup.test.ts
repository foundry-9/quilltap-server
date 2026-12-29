/**
 * Compact backup: opt-in, and it must actually leave the weight behind.
 *
 * Search indexes are the overwhelming majority of a well-used archive. A
 * compact backup nulls memory embeddings and omits every derived embedding
 * collection outright — writing empty files instead would be pointless, since
 * the whole purpose is archive size, and the restore reader treats all of
 * those files as optional anyway.
 *
 * Full fidelity stays the default: a backup restores the *same* instance,
 * where the vectors are still valid on arrival, and re-embedding costs real
 * money and time exactly when the user is recovering from something.
 *
 * The test drives the real `createBackup` and intercepts the shell `zip`
 * call, reading the staging directory at that moment — which is the only
 * point where the archive's contents exist on disk before cleanup.
 */

import fs from 'fs';
import path from 'path';

jest.mock('@/lib/logger', () => ({
  logger: {
    child: jest.fn().mockReturnValue({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  },
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/file-storage/manager', () => ({
  fileStorageManager: { downloadFile: jest.fn() },
}));

jest.mock('@/lib/paths', () => ({
  getNpmPluginsDir: jest.fn(() => '/tmp/qt-compact-test-absent-plugins'),
  getFilesDir: jest.fn(() => '/tmp/qt-backup-test-absent-files'),
  getThemesDir: jest.fn(() => '/tmp/qt-compact-test-absent-themes'),
}));

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  getRawDatabase: jest.fn(() => null),
}));
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  runBackupCheckpoint: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({
  getRawLLMLogsDatabase: jest.fn(() => null),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  runLLMLogsBackupCheckpoint: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(() => null),
  isMountIndexDegraded: jest.fn(() => true),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  runMountIndexBackupCheckpoint: jest.fn(),
}));

// Stand in for the shell `zip`, capturing what was staged before cleanup and
// leaving a file behind so the caller's `fs.stat` succeeds.
const stagedFilesByRun: string[][] = [];
const stagedMemoriesByRun: unknown[][] = [];
jest.mock('child_process', () => ({
  execFile: (
    _cmd: string,
    args: string[],
    opts: { cwd: string },
    cb: (err: Error | null, out: { stdout: string; stderr: string }) => void
  ) => {
    // args are ['-r', <zipPath>, <folderName>]
    const [, zipPath, folderName] = args;
    const dataDir = path.join(opts.cwd, folderName, 'data');
    stagedFilesByRun.push(fs.existsSync(dataDir) ? fs.readdirSync(dataDir).sort() : []);
    const memoriesPath = path.join(dataDir, 'memories.json');
    stagedMemoriesByRun.push(
      fs.existsSync(memoriesPath) ? JSON.parse(fs.readFileSync(memoriesPath, 'utf8')) : []
    );
    fs.writeFileSync(zipPath, 'not really a zip');
    cb(null, { stdout: '', stderr: '' });
  },
}));

import { createBackup } from '@/lib/backup/backup-service';
import { getRepositories } from '@/lib/repositories/factory';
import { plainRepositoryMocks } from '../../../helpers/plain-repository-mocks';

/**
 * A repository-container stand-in: any repository you touch exists, and any
 * method on it resolves to []. `createBackup` reaches into a long tail of
 * repositories that have nothing to do with this test; naming them all would
 * bury the two things being asserted.
 */
function methodStub(overrides: Record<string, unknown> = {}) {
  const cache = new Map<string, unknown>();
  return new Proxy(overrides, {
    get(target, prop: string) {
      if (prop in target) return (target as Record<string, unknown>)[prop];
      if (!cache.has(prop)) cache.set(prop, jest.fn().mockResolvedValue(prop.startsWith('readEvery') ? { rows: [], skipped: [] } : []));
      return cache.get(prop);
    },
  });
}

function repoStub(overrides: Record<string, unknown> = {}) {
  const cache = new Map<string, unknown>();
  return new Proxy(overrides, {
    get(target, prop: string) {
      if (prop in target) return (target as Record<string, unknown>)[prop];
      if (!cache.has(prop)) cache.set(prop, methodStub());
      return cache.get(prop);
    },
  });
}

const DERIVED_EMBEDDING_FILES = [
  'conversation-chunks.json',
  'tfidf-vocabularies.json',
  'embedding-status.json',
  'doc-mount-chunks.json',
];

/** The retired vector mirror: never written, in any mode (memory rows carry the vectors). */
const RETIRED_MIRROR_FILES = ['vector-entries.json', 'vector-index-metas.json'];

describe('createBackup — compact mode', () => {
  const testUserId = 'user-compact';

  /** Reads of the derived tables that go through a repository. */
  const derivedReads = {
    conversationChunks: jest.fn(),
    tfidfVocabularies: jest.fn(),
    embeddingStatus: jest.fn(),
  };

  const memoryWithVector = {
    id: 'mem-1',
    characterId: 'char-1',
    content: 'A memory worth keeping',
    summary: 'kept',
    embedding: new Float32Array([0.1, 0.2, 0.3]),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    stagedFilesByRun.length = 0;
    stagedMemoriesByRun.length = 0;

    const userRepos = repoStub({
      characters: methodStub({
        readEveryRaw: jest.fn().mockResolvedValue({ rows: [{ id: 'char-1', name: 'Wexford' }], skipped: [] }),
        readEvery: jest.fn().mockResolvedValue({ rows: [{ id: 'char-1', name: 'Wexford' }], skipped: [] }),
      }),
      memories: methodStub({ readEveryOfCharacter: jest.fn().mockResolvedValue({ rows: [memoryWithVector], skipped: [] }) }),
      llmLogs: methodStub({ readEveryInBatches: async function* () {} }),
    });
    for (const read of Object.values(derivedReads)) read.mockReset().mockResolvedValue({ rows: [], skipped: [] });
    const globalRepos = repoStub({
      chats: methodStub({ readEvery: jest.fn().mockResolvedValue({ rows: [{ id: 'chat-1', title: 'The Regatta' }], skipped: [] }) }),
      conversationChunks: methodStub({ readEveryOfChat: derivedReads.conversationChunks }),
      tfidfVocabularies: methodStub({ readEvery: derivedReads.tfidfVocabularies }),
      embeddingStatus: methodStub({ readEvery: derivedReads.embeddingStatus }),
    });

    (getRepositories as jest.Mock).mockReturnValue(plainRepositoryMocks(globalRepos, userRepos));
  });

  async function runBackup(options?: { compact?: boolean }) {
    const { zipPath, manifest } = await createBackup(testUserId, options);
    const staged = stagedFilesByRun[stagedFilesByRun.length - 1];
    const memories = stagedMemoriesByRun[stagedMemoriesByRun.length - 1] as Array<
      Record<string, unknown>
    >;
    await fs.promises.rm(path.dirname(zipPath), { recursive: true, force: true });
    return { manifest, staged, memories };
  }

  // npm sets `npm_package_version` only in a process it started; `node
  // server.js` (Docker, the CLI) is not one (#923).
  it('names the version that made it, npm or no npm', async () => {
    const before = process.env.npm_package_version;
    delete process.env.npm_package_version;
    try {
      let isolated: typeof import('@/lib/backup/backup-service') | undefined;
      jest.isolateModules(() => {
        // The isolated copy asks its own copy of the factory.
        (require('@/lib/repositories/factory').getRepositories as jest.Mock).mockReturnValue(getRepositories());
        isolated = require('@/lib/backup/backup-service');
      });
      const { zipPath, manifest } = await isolated!.createBackup(testUserId);
      await fs.promises.rm(path.dirname(zipPath), { recursive: true, force: true });
      expect(manifest.appVersion).toBe(require('@/package.json').version);
    } finally {
      if (before !== undefined) process.env.npm_package_version = before;
    }
  });

  it('writes every derived embedding collection by default', async () => {
    const { manifest, staged } = await runBackup();

    expect(manifest.compact).toBeUndefined();
    for (const file of DERIVED_EMBEDDING_FILES) {
      expect(staged).toContain(file);
    }
    for (const file of RETIRED_MIRROR_FILES) {
      expect(staged).not.toContain(file);
    }
    expect(manifest.counts).not.toHaveProperty('vectorEntries');
    expect(manifest.counts).not.toHaveProperty('vectorIndexMetas');
  });

  it('omits the derived embedding collections entirely when compact', async () => {
    const { manifest, staged } = await runBackup({ compact: true });

    expect(manifest.compact).toBe(true);
    for (const file of [...DERIVED_EMBEDDING_FILES, ...RETIRED_MIRROR_FILES]) {
      expect(staged).not.toContain(file);
    }
    // Everything the user actually wrote is still there.
    expect(staged).toContain('memories.json');
    expect(staged).toContain('characters.json');
    expect(staged).toContain('chats.json');
    // A stored file is its link (4.19): no files.json, compact or not.
    expect(staged).toContain('doc-mount-file-links.json');
    expect(staged).not.toContain('files.json');
  });

  it('reads the derived tables for a full backup', async () => {
    await runBackup();

    for (const read of Object.values(derivedReads)) expect(read).toHaveBeenCalledTimes(1);
  });

  it('does not read the derived tables when compact, so damage to one cannot stop it (#1013)', async () => {
    for (const read of Object.values(derivedReads)) {
      read.mockRejectedValue(new Error('database disk image is malformed'));
    }

    const { manifest } = await runBackup({ compact: true });

    for (const read of Object.values(derivedReads)) expect(read).not.toHaveBeenCalled();
    expect(manifest.counts.chats).toBe(1);
  });

  it('keeps memory content but nulls the embedding when compact', async () => {
    const { manifest, memories } = await runBackup({ compact: true });

    // The memory travels in full — only its vector is dropped.
    expect(manifest.counts.memories).toBe(1);
    expect(memories).toHaveLength(1);
    expect(memories[0].content).toBe('A memory worth keeping');
    expect(memories[0].embedding).toBeNull();
  });

  it('keeps the embedding in a full backup', async () => {
    const { memories } = await runBackup();

    expect(memories).toHaveLength(1);
    // A number[] — not JSON.stringify's index-keyed object, which the
    // restore's MemorySchema refuses (bug 181).
    const embedding = memories[0].embedding as number[];
    expect(Array.isArray(embedding)).toBe(true);
    expect(embedding).toHaveLength(3);
    expect(embedding[0]).toBeCloseTo(0.1);
    expect(embedding[2]).toBeCloseTo(0.3);
  });
});
