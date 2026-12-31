/**
 * The daily maintenance pass's #699 steps (lib/background-jobs/scheduled-maintenance.ts):
 *
 *  12. conversation chunks whose chat is gone are deleted;
 *  13. embedding status rows whose entity or profile is gone are pruned,
 *      after step 12 so the chunks it removed lose their status rows too;
 *  14. the conversation render/embed reconcile runs daily, not only at start-up.
 *
 *  15. files a console composer uploaded and never sent are swept (#1055).
 *
 *  16. document chunks without a vector are queued for one (5.1, S9.P6).
 *
 * Each step records its result in the summary, and one that throws is listed
 * in `failures` without stopping the rest.
 */

jest.mock('@/lib/logger', () => {
  const child = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  return { logger: { ...child, child: () => child } };
});

jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));

jest.mock('@/lib/instance-settings', () => ({
  getLastMaintenanceSweepAt: jest.fn(async () => null),
  setLastMaintenanceSweepAt: jest.fn(async () => undefined),
}));

jest.mock('@/lib/background-jobs/queue-service', () => ({
  cleanupFinishedJobs: jest.fn(async () => ({ completed: 0, dead: 0 })),
}));

jest.mock('@/lib/background-jobs/maintenance/collapse-stale-chat-assets', () => ({
  collapseStaleChatAssets: jest.fn(async () => ({ staleChats: 0, chatsCollapsed: 0, filesDeleted: 0 })),
}));

jest.mock('@/lib/background-jobs/maintenance/collapse-stale-chat-caches', () => ({
  collapseStaleChatCaches: jest.fn(async () => ({
    staleChats: 0, chatsCollapsed: 0, chatRowsCleared: 0, messageRowsCleared: 0,
  })),
}));

jest.mock('@/lib/background-jobs/maintenance/sweep-orphaned-thumbnails', () => ({
  sweepOrphanedThumbnails: jest.fn(async () => ({ scanned: 0, deleted: 0, unparseable: 0 })),
}));

jest.mock('@/lib/background-jobs/maintenance/fold-catchup', () => ({
  enqueueFoldCatchups: jest.fn(async () => ({ enqueued: 0, deferred: 0 })),
}));

jest.mock('@/lib/background-jobs/maintenance/history-sweeps', () => ({
  enqueueDueHistorySweeps: jest.fn(async () => ({ enqueued: 0, alreadyRunning: 0 })),
}));

jest.mock('@/lib/background-jobs/maintenance/sweep-unsent-console-uploads', () => ({
  sweepUnsentConsoleUploads: jest.fn(async () => ({ due: 3, deleted: 1, kept: 2 })),
}));

jest.mock('@/lib/embedding/builtin-refit-policy', () => ({
  checkBuiltinRefit: jest.fn(async () => ({ reason: null, enqueued: false })),
}));

jest.mock('@/lib/embedding/prune-embedding-status', () => ({ pruneEmbeddingStatus: jest.fn() }));

jest.mock('@/lib/startup/reconcile-conversation-rendering', () => ({ reconcileConversationRendering: jest.fn() }));

jest.mock('@/lib/startup/requeue-unembedded-chunks', () => ({
  requeueUnembeddedChunks: jest.fn(async () => ({ skippedReason: null, stores: [], queued: 5, heldBack: 2, unread: ['store-1'] })),
}));

jest.mock('@/lib/terminal/pty-manager', () => ({ ptyManager: { get: jest.fn(() => undefined) } }));

jest.mock('@/lib/background-jobs/interval-scheduler', () => ({
  createIntervalScheduler: jest.fn(() => ({ start: jest.fn(), stop: jest.fn(), isRunning: jest.fn(() => false) })),
}));

import { runScheduledMaintenance } from '@/lib/background-jobs/scheduled-maintenance';
import { operationsOpenSince } from '@/lib/process/open-operations';
import { getRepositories } from '@/lib/repositories/factory';
import { sweepUnsentConsoleUploads } from '@/lib/background-jobs/maintenance/sweep-unsent-console-uploads';
import { pruneEmbeddingStatus } from '@/lib/embedding/prune-embedding-status';
import { requeueUnembeddedChunks } from '@/lib/startup/requeue-unembedded-chunks';
import { reconcileConversationRendering } from '@/lib/startup/reconcile-conversation-rendering';

const order: string[] = [];
const deleteOrphaned = jest.fn(async () => {
  order.push('orphan-chunks');
  return 4;
});

function installRepos() {
  (getRepositories as jest.Mock).mockReturnValue({
    docMountFileLinks: {
      sweepOrphanedStoreChildren: jest.fn(async () => ({ links: 0, folders: 0, documents: 0 })),
      sweepOrphanedFiles: jest.fn(async () => 0),
    },
    terminalSessions: {
      cleanupClosedSessions: jest.fn(async () => ({ rows: 0, transcripts: 0 })),
      sweepOrphanedTranscripts: jest.fn(async () => ({ scanned: 0, deleted: 0 })),
    },
    chats: { findAll: jest.fn(async () => []) },
    memoryExtractionCursors: { findAllByChat: jest.fn(async () => new Map()) },
    conversationChunks: { deleteOrphaned },
  });
}

const PRUNED = {
  deadEntityRows: { MOUNT_CHUNK: 1, MEMORY: 2, CONVERSATION_CHUNK: 4, HELP_DOC: 0 },
  deadProfileRows: 3,
  unreadable: [],
};

beforeEach(() => {
  jest.clearAllMocks();
  order.length = 0;
  installRepos();
  (pruneEmbeddingStatus as jest.Mock).mockImplementation(async () => {
    order.push('prune');
    return { ...PRUNED, extra: 'not copied' };
  });
  (reconcileConversationRendering as jest.Mock).mockImplementation(async () => {
    order.push('reconcile');
    return { incompleteChats: 2, enqueued: 1, reused: 1, extra: 'not copied' };
  });
});

describe('runScheduledMaintenance — the #699 steps', () => {
  it('deletes orphaned chunks, then prunes status rows, then reconciles renders, recording each', async () => {
    const summary = await runScheduledMaintenance();

    expect(order).toEqual(['orphan-chunks', 'prune', 'reconcile']);
    expect(summary.orphanedConversationChunks).toBe(4);
    expect(summary.embeddingStatusPruned).toEqual(expect.objectContaining(PRUNED));
    expect(summary.conversationRenders).toEqual({ incompleteChats: 2, enqueued: 1, reused: 1 });
    expect(summary.failures).toEqual([]);
  });

  it('lists a failing step and still runs the ones after it', async () => {
    deleteOrphaned.mockRejectedValueOnce(new Error('chunks table locked'));
    (pruneEmbeddingStatus as jest.Mock).mockRejectedValueOnce(new Error('status table locked'));

    const summary = await runScheduledMaintenance();

    expect(summary.failures).toEqual(['orphan-conversation-chunks', 'embedding-status-prune']);
    expect(summary.orphanedConversationChunks).toBe(0);
    expect(summary.embeddingStatusPruned.deadProfileRows).toBe(0);
    expect(reconcileConversationRendering).toHaveBeenCalledTimes(1);
    expect(summary.conversationRenders.enqueued).toBe(1);
  });

  it('marks each sweep open under its name while it runs, for a report of a held event loop', async () => {
    let inside: string[] = [];
    deleteOrphaned.mockImplementationOnce(async () => {
      inside = operationsOpenSince(performance.now());
      throw new Error('chunks table locked');
    });
    await runScheduledMaintenance();
    expect(inside).toEqual(['maintenance: orphan-conversation-chunks']);
    expect(operationsOpenSince(performance.now())).toEqual([]);
  });

  it('queues document chunks without a vector, and lists a failure', async () => {
    expect((await runScheduledMaintenance()).unembeddedChunks).toEqual({ queued: 5, heldBack: 2, unreadStores: 1 });
    expect(requeueUnembeddedChunks).toHaveBeenCalledWith({ act: true });
    jest.mocked(requeueUnembeddedChunks).mockRejectedValueOnce(new Error('the stores could not be read'));
    const summary = await runScheduledMaintenance();
    expect(summary.failures).toEqual(['unembedded-chunks']);
    expect(summary.unembeddedChunks).toEqual({ queued: 0, heldBack: 0, unreadStores: 0 });
  });

  it('sweeps unsent console uploads, and lists a failure (#1055)', async () => {
    expect((await runScheduledMaintenance()).unsentConsoleUploads).toEqual({ due: 3, deleted: 1, kept: 2 });

    (sweepUnsentConsoleUploads as jest.Mock).mockRejectedValueOnce(new Error('messages unreadable'));
    const summary = await runScheduledMaintenance();
    expect(summary.failures).toEqual(['unsent-console-uploads']);
    expect(summary.unsentConsoleUploads).toEqual({ due: 0, deleted: 0, kept: 0 });
  });
});
