/**
 * Orchestration tests for the partitioned write applier in job-dispatcher.ts.
 *
 * Each background-job batch is split by target database and committed in its
 * own transaction on its own connection. These tests drive `applyWritesUnsafe`
 * with fake `Database` handles (recording BEGIN/COMMIT/ROLLBACK) and a
 * recording repository container to assert:
 *   - cross-DB isolation + ordering (secondary partitions before main for
 *     idempotent handlers; main first for main-primary autonomous turns),
 *   - best-effort secondary semantics for autonomous turns (chat survives a
 *     dropped doc-store effect),
 *   - the cross-job concurrent folder-create reconcile (unique conflict →
 *     resolve to the existing folder + remap references for the rest of the
 *     batch).
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { applyWritesUnsafe, documentsWrittenIn } from '../job-dispatcher';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getRawLLMLogsDatabase } from '@/lib/database/backends/sqlite/llm-logs-client';
import type { ChildWritePayload } from '../../ipc-types';

// `@/lib/repositories/factory` is already mocked globally in jest.setup.ts.
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({ getRawMountIndexDatabase: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ getRawLLMLogsDatabase: jest.fn() }));
jest.mock('../processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
jest.mock('@/lib/mount-index/normalize-blob-image', () => ({ normalizeLinkBlobImage: jest.fn() }));
import { normalizeLinkBlobImage } from '@/lib/mount-index/normalize-blob-image';

interface FakeDb {
  exec: jest.Mock;
  _calls: string[];
}

function fakeDb(opts?: { failCommit?: string }): FakeDb {
  const _calls: string[] = [];
  const exec = jest.fn((sql: string) => {
    _calls.push(sql);
    if (opts?.failCommit && sql === 'COMMIT') throw new Error(opts.failCommit);
  });
  return { exec, _calls } as unknown as FakeDb;
}

/** Build a recording repo container; `calls` lists applied write methods in order. */
function makeRepos() {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const rec = (name: string) =>
    jest.fn((...args: unknown[]) => {
      calls.push({ method: name, args });
      return Promise.resolve({ ok: true });
    });
  const repos = {
    chats: { update: rec('chats.update'), addMessage: rec('chats.addMessage') },
    embeddingStatus: { markAsEmbedded: rec('embeddingStatus.markAsEmbedded') },
    docMountChunks: { updateEmbedding: rec('docMountChunks.updateEmbedding') },
    docMountFolders: {
      create: rec('docMountFolders.create'),
      findByMountPointAndPath: jest.fn().mockResolvedValue(null),
    },
    docMountFileLinks: { create: rec('docMountFileLinks.create'), linkBlobContent: rec('docMountFileLinks.linkBlobContent') },
    llmLogs: { cleanupOldLogs: rec('llmLogs.cleanupOldLogs') },
  };
  return { repos, calls };
}

const AUTONOMOUS = 'AUTONOMOUS_ROOM_TURN';

describe('applyWritesUnsafe — partitioned applier', () => {
  let mainDb: FakeDb;
  let mountDb: FakeDb;
  let llmDb: FakeDb;
  let repos: ReturnType<typeof makeRepos>['repos'];
  let calls: ReturnType<typeof makeRepos>['calls'];

  beforeEach(() => {
    jest.clearAllMocks();
    mainDb = fakeDb();
    mountDb = fakeDb();
    llmDb = fakeDb();
    ({ repos, calls } = makeRepos());

    jest.mocked(getRawDatabase).mockReturnValue(mainDb as never);
    jest.mocked(getRawMountIndexDatabase).mockReturnValue(mountDb as never);
    jest.mocked(getRawLLMLogsDatabase).mockReturnValue(llmDb as never);
    jest.mocked(getRepositories).mockReturnValue(repos as never);
  });

  it('isolates each database in its own transaction and applies secondary partitions before main (idempotent handler)', async () => {
    const writes: ChildWritePayload[] = [
      { method: 'chats.update', args: [{ id: 'c1' }] },
      { method: 'docMountChunks.updateEmbedding', args: [{ id: 'ch1' }] },
      { method: 'embeddingStatus.markAsEmbedded', args: [{ id: 'ch1' }] },
    ];

    await applyWritesUnsafe('job-1', writes, 'EMBEDDING_GENERATE');

    // Mount partition committed before the main partition.
    expect(mountDb._calls).toEqual(['BEGIN IMMEDIATE', 'COMMIT']);
    expect(mainDb._calls).toEqual(['BEGIN IMMEDIATE', 'COMMIT']);
    expect(llmDb.exec).not.toHaveBeenCalled(); // no llm writes
    // Cross-partition ordering: mount-index write runs before the main writes.
    expect(calls.map(c => c.method)).toEqual([
      'docMountChunks.updateEmbedding',
      'chats.update',
      'embeddingStatus.markAsEmbedded',
    ]);
  });

  it('transcodes blob images before the transaction opens, and the replay does not transcode again', async () => {
    let openedBeforeNormalize: boolean | null = null;
    jest.mocked(normalizeLinkBlobImage).mockImplementation(async (input: any) => {
      openedBeforeNormalize = mountDb._calls.includes('BEGIN IMMEDIATE');
      return { ...input, storedMimeType: 'image/webp', relativePath: 'images/a.webp' };
    });
    const writes: ChildWritePayload[] = [
      { method: 'docMountFileLinks.linkBlobContent', args: [{ relativePath: 'images/a.png', storedMimeType: 'image/png' }] },
    ];

    await applyWritesUnsafe('job-blob', writes, 'EMBEDDING_GENERATE');

    expect(openedBeforeNormalize).toBe(false);
    expect(mountDb._calls).toEqual(['BEGIN IMMEDIATE', 'COMMIT']);
    expect(calls).toEqual([
      {
        method: 'docMountFileLinks.linkBlobContent',
        args: [{ relativePath: 'images/a.webp', storedMimeType: 'image/webp', normalizeImages: false }],
      },
    ]);
  });

  it('fails the whole job and never touches main when a secondary partition fails (idempotent handler)', async () => {
    repos.docMountChunks.updateEmbedding = jest.fn().mockRejectedValue(new Error('mount boom'));
    const writes: ChildWritePayload[] = [
      { method: 'chats.update', args: [{ id: 'c1' }] },
      { method: 'docMountChunks.updateEmbedding', args: [{ id: 'ch1' }] },
    ];

    await expect(applyWritesUnsafe('job-2', writes, 'EMBEDDING_GENERATE')).rejects.toThrow('mount boom');

    // Mount rolled back; main never opened a transaction (secondary-first ordering).
    expect(mountDb._calls).toEqual(['BEGIN IMMEDIATE', 'ROLLBACK']);
    expect(mainDb.exec).not.toHaveBeenCalled();
    expect(repos.chats.update).not.toHaveBeenCalled();
  });

  it('keeps the chat turn when a secondary (doc-store) partition fails for an autonomous turn', async () => {
    repos.docMountChunks.updateEmbedding = jest.fn().mockRejectedValue(new Error('mount degraded'));
    const writes: ChildWritePayload[] = [
      { method: 'chats.addMessage', args: [{ id: 'm1' }] },
      { method: 'chats.update', args: [{ id: 'c1', runState: 'idle' }] },
      { method: 'docMountChunks.updateEmbedding', args: [{ id: 'ch1' }] },
    ];

    // Must NOT throw — the committed chat survives the dropped doc-store effect.
    await expect(applyWritesUnsafe('job-3', writes, AUTONOMOUS)).resolves.toBeUndefined();

    // Main committed first and authoritatively.
    expect(mainDb._calls).toEqual(['BEGIN IMMEDIATE', 'COMMIT']);
    expect(repos.chats.addMessage).toHaveBeenCalledTimes(1);
    expect(repos.chats.update).toHaveBeenCalledTimes(1);
    // Mount partition was attempted best-effort and rolled back.
    expect(mountDb._calls).toEqual(['BEGIN IMMEDIATE', 'ROLLBACK']);
  });

  it('aborts before any doc-store write when the main partition fails for an autonomous turn', async () => {
    repos.chats.addMessage = jest.fn().mockRejectedValue(new Error('main boom'));
    const writes: ChildWritePayload[] = [
      { method: 'chats.addMessage', args: [{ id: 'm1' }] },
      { method: 'docMountFolders.create', args: [{ mountPointId: 'MP', path: 'foo', parentId: null, name: 'foo' }, { id: 'F1' }] },
    ];

    await expect(applyWritesUnsafe('job-4', writes, AUTONOMOUS)).rejects.toThrow('main boom');

    expect(mainDb._calls).toEqual(['BEGIN IMMEDIATE', 'ROLLBACK']);
    expect(mountDb.exec).not.toHaveBeenCalled(); // main-first: secondary never attempted
    expect(repos.docMountFolders.create).not.toHaveBeenCalled();
  });

  it('reconciles a concurrent folder create to the existing folder and remaps references', async () => {
    repos.docMountFolders.create = jest.fn().mockRejectedValue(
      Object.assign(new Error('UNIQUE constraint failed: doc_mount_folders'), { code: 'SQLITE_CONSTRAINT_UNIQUE' }),
    );
    repos.docMountFolders.findByMountPointAndPath = jest.fn().mockResolvedValue({ id: 'EXIST' });
    repos.docMountFileLinks.create = jest.fn((...args: unknown[]) => {
      calls.push({ method: 'docMountFileLinks.create', args });
      return Promise.resolve({ ok: true });
    });

    const writes: ChildWritePayload[] = [
      { method: 'docMountFolders.create', args: [{ mountPointId: 'MP', path: 'foo', parentId: null, name: 'foo' }, { id: 'BUF' }] },
      { method: 'docMountFileLinks.create', args: [{ mountPointId: 'MP', folderId: 'BUF', relativePath: 'foo/x.md' }, { id: 'L1' }] },
    ];

    await expect(applyWritesUnsafe('job-5', writes, 'EMBEDDING_GENERATE')).resolves.toBeUndefined();

    // The mount partition committed rather than failing on the unique conflict.
    expect(mountDb._calls).toEqual(['BEGIN IMMEDIATE', 'COMMIT']);
    expect(repos.docMountFolders.findByMountPointAndPath).toHaveBeenCalledWith('MP', 'foo');
    // The file link's buffered folderId (BUF) was rewritten to the surviving row (EXIST).
    const linkCall = calls.find(c => c.method === 'docMountFileLinks.create');
    expect((linkCall?.args[0] as Record<string, unknown>).folderId).toBe('EXIST');
  });

  it('surfaces a unique conflict that has no matching existing folder (genuine corruption)', async () => {
    repos.docMountFolders.create = jest.fn().mockRejectedValue(
      Object.assign(new Error('UNIQUE constraint failed'), { code: 'SQLITE_CONSTRAINT_UNIQUE' }),
    );
    repos.docMountFolders.findByMountPointAndPath = jest.fn().mockResolvedValue(null);

    const writes: ChildWritePayload[] = [
      { method: 'docMountFolders.create', args: [{ mountPointId: 'MP', path: 'foo', parentId: null, name: 'foo' }, { id: 'BUF' }] },
    ];

    await expect(applyWritesUnsafe('job-6', writes, 'EMBEDDING_GENERATE')).rejects.toThrow(/UNIQUE constraint/);
    expect(mountDb._calls).toEqual(['BEGIN IMMEDIATE', 'ROLLBACK']);
  });

  it('applies an llm-logs-only batch on the llm-logs connection alone', async () => {
    const writes: ChildWritePayload[] = [
      { method: 'llmLogs.cleanupOldLogs', args: [30] },
    ];

    await applyWritesUnsafe('job-7', writes, 'LLM_LOG_CLEANUP');

    expect(llmDb._calls).toEqual(['BEGIN IMMEDIATE', 'COMMIT']);
    expect(repos.llmLogs.cleanupOldLogs).toHaveBeenCalledWith(30);
    expect(mainDb.exec).not.toHaveBeenCalled();
    expect(mountDb.exec).not.toHaveBeenCalled();
  });

  it('throws when a partition has writes but its connection is unavailable', async () => {
    jest.mocked(getRawMountIndexDatabase).mockReturnValue(null as never);
    const writes: ChildWritePayload[] = [
      { method: 'docMountChunks.updateEmbedding', args: [{ id: 'ch1' }] },
    ];
    await expect(applyWritesUnsafe('job-8', writes, 'EMBEDDING_GENERATE')).rejects.toThrow(/connection is not initialized/);
  });
});

describe('applyWritesUnsafe — __finalizeFile', () => {
  it('renames a staged file inside the main partition transaction', async () => {
    jest.clearAllMocks();
    const mainDb = fakeDb();
    jest.mocked(getRawDatabase).mockReturnValue(mainDb as never);
    jest.mocked(getRawMountIndexDatabase).mockReturnValue(fakeDb() as never);
    jest.mocked(getRawLLMLogsDatabase).mockReturnValue(fakeDb() as never);
    const { repos } = makeRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-finalize-'));
    const stagingPath = path.join(dir, 'staged.bin');
    const finalPath = path.join(dir, 'final', 'image.webp');
    fs.writeFileSync(stagingPath, 'payload');

    await applyWritesUnsafe('job-finalize', [
      { method: '__finalizeFile', args: [{ stagingPath, finalPath }] },
    ], 'STORY_BACKGROUND');

    expect(mainDb._calls).toEqual(['BEGIN IMMEDIATE', 'COMMIT']);
    expect(fs.existsSync(finalPath)).toBe(true);
    expect(fs.existsSync(stagingPath)).toBe(false);
    expect(fs.readFileSync(finalPath, 'utf8')).toBe('payload');

    fs.rmSync(dir, { recursive: true, force: true });
  });
});

jest.mock('@/lib/services/dangerous-content/refusal-ledger', () => ({
  maybeAutoSwitchAfterRefusal: jest.fn(async () => ({ switched: false })),
}));

describe('applyWritesUnsafe — refusal-ledger commit hook', () => {
  // Imported lazily so the mock above is the module the dispatcher's dynamic
  // import resolves to.
  let maybeAutoSwitchAfterRefusal: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.mocked(getRawDatabase).mockReturnValue(fakeDb() as never);
    jest.mocked(getRawMountIndexDatabase).mockReturnValue(fakeDb() as never);
    jest.mocked(getRawLLMLogsDatabase).mockReturnValue(fakeDb() as never);
    const { repos } = makeRepos();
    const incrementModerationRefusalCount = jest.fn().mockResolvedValue(1);
    jest.mocked(getRepositories).mockReturnValue({
      ...repos,
      chats: { ...repos.chats, incrementModerationRefusalCount },
    } as never);
    ({ maybeAutoSwitchAfterRefusal } = jest.requireMock('@/lib/services/dangerous-content/refusal-ledger'));
  });

  it('runs the auto-switch check once per chat whose ledger the batch incremented, after commit', async () => {
    const writes: ChildWritePayload[] = [
      { method: 'chats.incrementModerationRefusalCount', args: ['c1', '2026-09-25T00:00:00Z', { provider: 'GOOGLE', modelName: 'a' }] },
      { method: 'chats.update', args: ['c1', { title: 'x' }] },
      { method: 'chats.incrementModerationRefusalCount', args: ['c1', '2026-09-25T00:00:01Z', { provider: 'OPENAI', modelName: 'b' }] },
      { method: 'chats.incrementModerationRefusalCount', args: ['c2', '2026-09-25T00:00:02Z'] },
    ];

    await applyWritesUnsafe('job-ledger', writes, 'STORY_BACKGROUND_GENERATION');

    expect(maybeAutoSwitchAfterRefusal).toHaveBeenCalledTimes(2);
    expect(maybeAutoSwitchAfterRefusal).toHaveBeenCalledWith('c1', { provider: 'OPENAI', modelName: 'b' });
    expect(maybeAutoSwitchAfterRefusal).toHaveBeenCalledWith('c2', null);
  });

  it('does not run for a batch that recorded no refusal', async () => {
    await applyWritesUnsafe('job-plain', [{ method: 'chats.update', args: ['c1', {}] }], 'TITLE_UPDATE');
    expect(maybeAutoSwitchAfterRefusal).not.toHaveBeenCalled();
  });

  it('does not run when the main partition fails to commit', async () => {
    jest.mocked(getRawDatabase).mockReturnValue(fakeDb({ failCommit: 'main boom' }) as never);
    await expect(applyWritesUnsafe('job-fail', [
      { method: 'chats.incrementModerationRefusalCount', args: ['c1', '2026-09-25T00:00:00Z'] },
    ], 'STORY_BACKGROUND_GENERATION')).rejects.toThrow('main boom');
    expect(maybeAutoSwitchAfterRefusal).not.toHaveBeenCalled();
  });

  it('a failing check never fails the committed job', async () => {
    maybeAutoSwitchAfterRefusal.mockRejectedValueOnce(new Error('flip failed'));
    await expect(applyWritesUnsafe('job-flip-fails', [
      { method: 'chats.incrementModerationRefusalCount', args: ['c1', '2026-09-25T00:00:00Z'] },
    ], 'STORY_BACKGROUND_GENERATION')).resolves.toBeUndefined();
  });
});

jest.mock('@/lib/services/dangerous-content/classifier-switch', () => ({
  maybeSwitchAfterClassification: jest.fn(async () => ({ switched: false })),
}));

describe('applyWritesUnsafe — classifier-switch commit hook', () => {
  let maybeSwitchAfterClassification: jest.Mock;
  const telemetry = (dangerous: boolean) => ({
    isDangerousChat: dangerous, dangerScore: 0.5, dangerCategories: [],
    dangerClassifiedAt: '2026-09-25T00:00:00Z', dangerClassifiedAtMessageCount: 4,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    jest.mocked(getRawDatabase).mockReturnValue(fakeDb() as never);
    jest.mocked(getRawMountIndexDatabase).mockReturnValue(fakeDb() as never);
    jest.mocked(getRawLLMLogsDatabase).mockReturnValue(fakeDb() as never);
    const { repos } = makeRepos();
    const setDangerClassification = jest.fn().mockResolvedValue(null);
    jest.mocked(getRepositories).mockReturnValue({
      ...repos,
      chats: { ...repos.chats, setDangerClassification },
    } as never);
    ({ maybeSwitchAfterClassification } = jest.requireMock('@/lib/services/dangerous-content/classifier-switch'));
  });

  it('asks the switch, after commit, for each chat the batch classified dangerous, with its verdict', async () => {
    const verdict = { score: 0.9, threshold: 0.7, categories: [] };
    await applyWritesUnsafe('job-classify', [
      { method: 'chats.setDangerClassification', args: ['c1', telemetry(true), verdict] },
      { method: 'chats.setDangerClassification', args: ['c2', telemetry(false), null] },
    ], 'CHAT_DANGER_CLASSIFICATION');

    expect(maybeSwitchAfterClassification).toHaveBeenCalledTimes(1);
    expect(maybeSwitchAfterClassification).toHaveBeenCalledWith('c1', verdict);
  });

  it('does not run when the main partition fails to commit', async () => {
    jest.mocked(getRawDatabase).mockReturnValue(fakeDb({ failCommit: 'main boom' }) as never);
    await expect(applyWritesUnsafe('job-fail', [
      { method: 'chats.setDangerClassification', args: ['c1', telemetry(true), null] },
    ], 'CHAT_DANGER_CLASSIFICATION')).rejects.toThrow('main boom');
    expect(maybeSwitchAfterClassification).not.toHaveBeenCalled();
  });

  it('a failing switch never fails the committed job', async () => {
    maybeSwitchAfterClassification.mockRejectedValueOnce(new Error('flip failed'));
    await expect(applyWritesUnsafe('job-switch-fails', [
      { method: 'chats.setDangerClassification', args: ['c1', telemetry(true), null] },
    ], 'CHAT_DANGER_CLASSIFICATION')).resolves.toBeUndefined();
  });
});

jest.mock('@/lib/mount-index/post-write-reindex', () => ({
  reindexAfterDatabaseWrite: jest.fn(async () => undefined),
}));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

describe('documentsWrittenIn', () => {
  it('names each database document the batch wrote once, in first-write order', () => {
    expect(documentsWrittenIn([
      { method: 'docMountFileLinks.linkDocumentContent', args: [{ mountPointId: 'mp-1', relativePath: 'Notes/a.md' }] },
      { method: 'chats.update', args: ['c1', {}] },
      { method: 'docMountFileLinks.linkDocumentContent', args: [{ mountPointId: 'mp-2', relativePath: 'Notes/a.md' }] },
      // The same path again, in another letter case: the store has one file there.
      { method: 'docMountFileLinks.linkDocumentContent', args: [{ mountPointId: 'mp-1', relativePath: 'notes/A.md' }] },
      { method: 'docMountFileLinks.linkBlobContent', args: [{ mountPointId: 'mp-1', relativePath: 'pic.webp' }] },
    ])).toEqual([
      { mountPointId: 'mp-1', relativePath: 'Notes/a.md' },
      { mountPointId: 'mp-2', relativePath: 'Notes/a.md' },
    ]);
  });

  it.each([
    [[]],
    [[null]],
    [[{ relativePath: 'a.md' }]],
    [[{ mountPointId: 'mp-1' }]],
    [[{ mountPointId: '', relativePath: 'a.md' }]],
    [[{ mountPointId: 'mp-1', relativePath: 7 }]],
  ])('ignores a write whose arguments name no document (%j)', (args) => {
    expect(documentsWrittenIn([{ method: 'docMountFileLinks.linkDocumentContent', args }])).toEqual([]);
  });
});

describe('applyWritesUnsafe — document re-chunk commit hook', () => {
  let reindexAfterDatabaseWrite: jest.Mock;
  let enqueueEmbeddingJobsForMountPoint: jest.Mock;
  let refreshStats: jest.Mock;
  let order: string[];

  beforeEach(() => {
    jest.clearAllMocks();
    order = [];
    const mountDb = fakeDb();
    mountDb.exec.mockImplementation((sql: string) => { order.push(sql); });
    jest.mocked(getRawDatabase).mockReturnValue(fakeDb() as never);
    jest.mocked(getRawMountIndexDatabase).mockReturnValue(mountDb as never);
    jest.mocked(getRawLLMLogsDatabase).mockReturnValue(fakeDb() as never);
    const { repos } = makeRepos();
    refreshStats = jest.fn(async (id: string) => { order.push(`refreshStats ${id}`); });
    jest.mocked(getRepositories).mockReturnValue({
      ...repos,
      docMountFileLinks: {
        ...repos.docMountFileLinks,
        linkDocumentContent: jest.fn(async () => { order.push('linkDocumentContent'); return {}; }),
      },
      docMountPoints: { refreshStats },
    } as never);
    ({ reindexAfterDatabaseWrite } = jest.requireMock('@/lib/mount-index/post-write-reindex'));
    ({ enqueueEmbeddingJobsForMountPoint } = jest.requireMock('@/lib/mount-index/embedding-scheduler'));
    reindexAfterDatabaseWrite.mockImplementation(async (mp: string, rel: string) => { order.push(`reindex ${mp} ${rel}`); });
    enqueueEmbeddingJobsForMountPoint.mockImplementation(async (mp: string) => { order.push(`embed ${mp}`); return 0; });
  });

  const docWrite = (mountPointId: string, relativePath: string): ChildWritePayload => ({
    method: 'docMountFileLinks.linkDocumentContent',
    args: [{ mountPointId, relativePath, content: 'body' }],
  });

  it('builds the chunks of each document the batch wrote, after the write has committed', async () => {
    await applyWritesUnsafe('job-docs', [docWrite('mp-1', 'Notes/a.md')], AUTONOMOUS);

    expect(order).toEqual([
      'BEGIN IMMEDIATE',
      'linkDocumentContent',
      'COMMIT',
      'reindex mp-1 Notes/a.md',
      'embed mp-1',
      'refreshStats mp-1',
    ]);
  });

  it('re-chunks each document once and follows up once per store', async () => {
    await applyWritesUnsafe('job-docs', [
      docWrite('mp-1', 'Notes/a.md'),
      docWrite('mp-1', 'Notes/b.md'),
      docWrite('mp-1', 'Notes/a.md'),
      docWrite('mp-2', 'c.md'),
    ], AUTONOMOUS);

    expect(reindexAfterDatabaseWrite.mock.calls).toEqual([
      ['mp-1', 'Notes/a.md'],
      ['mp-1', 'Notes/b.md'],
      ['mp-2', 'c.md'],
    ]);
    expect(enqueueEmbeddingJobsForMountPoint.mock.calls).toEqual([['mp-1'], ['mp-2']]);
    expect(refreshStats.mock.calls).toEqual([['mp-1'], ['mp-2']]);
  });

  it('does not run for a batch that wrote no document', async () => {
    await applyWritesUnsafe('job-plain', [{ method: 'chats.update', args: ['c1', {}] }], AUTONOMOUS);

    expect(reindexAfterDatabaseWrite).not.toHaveBeenCalled();
    expect(enqueueEmbeddingJobsForMountPoint).not.toHaveBeenCalled();
    expect(refreshStats).not.toHaveBeenCalled();
  });

  it('does not run when a partition the job depends on fails to commit', async () => {
    jest.mocked(getRawDatabase).mockReturnValue(fakeDb({ failCommit: 'main boom' }) as never);

    await expect(applyWritesUnsafe('job-fail', [
      docWrite('mp-1', 'Notes/a.md'),
      { method: 'chats.update', args: ['c1', {}] },
    ], AUTONOMOUS)).rejects.toThrow('main boom');

    expect(reindexAfterDatabaseWrite).not.toHaveBeenCalled();
  });

  it('a failing follow-up never fails the committed job', async () => {
    enqueueEmbeddingJobsForMountPoint.mockRejectedValueOnce(new Error('queue closed'));

    await expect(applyWritesUnsafe('job-docs', [docWrite('mp-1', 'Notes/a.md')], AUTONOMOUS)).resolves.toBeUndefined();
    expect(reindexAfterDatabaseWrite).toHaveBeenCalledTimes(1);
  });
});
