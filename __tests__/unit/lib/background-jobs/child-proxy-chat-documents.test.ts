/**
 * Document Mode in the job child (#417).
 *
 * An autonomous room's turn runs `doc_open_document` and `doc_focus` in the
 * forked job child, where `chatDocuments.openDocument` is buffered for the
 * parent. Without an overlay a later `findOpenForChat` read only committed
 * rows, so focus could not see a document opened earlier in the same turn.
 *
 * These drive the real handlers through the child proxy, then apply the
 * flushed batch the way the parent's repository would.
 */

import { handleOpenDocument, handleDocFocus } from '@/lib/tools/handlers/doc-edit/document-ui-handlers';
import { getRepositories } from '@/lib/repositories/factory';
import { getRepositories as realRepositorySource } from '@/lib/database/repositories';
import { PathResolutionError, resolveDocEditPath } from '@/lib/doc-edit';
import { ensureDocument, readDocument, viewTargetFor } from '@/lib/documents/core';
import { assertCharacterMayCreateAt } from '@/lib/tools/handlers/doc-edit/shared';
import {
  __resetProxyCacheForTesting,
  flushPendingWrites,
  getChildRepositoriesProxy,
  runWithJobScope,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import type { ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import type { ChatDocument } from '@/lib/schemas/chat-document.types';

jest.mock('@/lib/database/repositories', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/doc-edit', () => {
  const actual = jest.requireActual('@/lib/doc-edit');
  return {
    ...actual,
    resolveDocEditPath: jest.fn(),
    resolveMountPointRef: jest.fn(async (ref: string) => ref),
  };
});

jest.mock('@/lib/documents/core', () => ({
  // Which path and row a document is open under is the core's, and real.
  ...jest.requireActual('@/lib/documents/core'),
  ensureDocument: jest.fn(),
  readDocument: jest.fn(),
  takenByOtherSpelling: jest.fn(async () => null),
  viewTargetFor: jest.fn(),
}));

jest.mock('@/lib/tools/handlers/doc-edit/shared', () => {
  const actual = jest.requireActual('@/lib/tools/handlers/doc-edit/shared');
  return {
    ...actual,
    buildReadResolutionContext: jest.fn(async () => ({ characterId: 'char-1' })),
    buildWriteResolutionContext: jest.fn(async () => ({ characterId: 'char-1' })),
    assertCharacterMayRead: jest.fn(async () => undefined),
    assertCharacterMayCreateAt: jest.fn(async () => undefined),
    openDocumentStanding: jest.fn(async () => 'open'),
    // The mocked resolver above, not the one `shared` has.
    resolvePathToCreate: jest.fn((...args: Parameters<typeof resolveDocEditPath>) =>
      jest.requireMock<typeof import('@/lib/doc-edit')>('@/lib/doc-edit').resolveDocEditPath(...args)),
    resolveActorOrigin: jest.fn(async () => undefined),
    uriForResolvedPath: jest.fn(async () => 'qtap://Lore/Notes/plan.md'),
  };
});

jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianOpenAnnouncement: jest.fn(),
  documentHiddenFromCharacters: jest.fn(async () => false),
  toLibrarianOpenKind: jest.fn(() => 'character'),
}));

const CHAT = 'chat-1';
const ctx = { userId: 'user-1', chatId: CHAT, characterId: 'char-1' };
const STORE_ID = 'mp-lore';

function row(id: string, filePath: string, isActive: boolean, createdAt: string): ChatDocument {
  return {
    id, chatId: CHAT, filePath, scope: 'document_store', mountPoint: STORE_ID,
    displayTitle: filePath.split('/').pop() ?? filePath, isActive, createdAt, updatedAt: createdAt,
  };
}

let snapshot: ChatDocument[];
let real: {
  chatDocuments: Record<string, jest.Mock>;
  chats: Record<string, jest.Mock>;
  docMountPoints: Record<string, jest.Mock>;
  docMountFileLinks: Record<string, jest.Mock>;
  docMountFolders: Record<string, jest.Mock>;
};

beforeEach(() => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  snapshot = [];
  real = {
    chatDocuments: {
      // What the read-only connection holds: committed rows only.
      findByChatId: jest.fn(async () => snapshot.map((r) => ({ ...r }))),
      findOpenForChat: jest.fn(async () => snapshot.filter((r) => r.isActive)),
      openDocument: jest.fn(),
      closeDocumentById: jest.fn(),
    },
    chats: { update: jest.fn() },
    docMountPoints: { findAll: jest.fn(async () => []) },
    // No entry says otherwise, so a path is recorded as it was given.
    docMountFileLinks: { findByMountPointAndPath: jest.fn(async () => null) },
    docMountFolders: { findByMountPointAndPath: jest.fn(async () => null) },
  };
  jest.mocked(realRepositorySource).mockReturnValue(real as never);
  jest.mocked(getRepositories).mockImplementation(() => getChildRepositoriesProxy());
  jest.mocked(resolveDocEditPath).mockImplementation(async (scope, relativePath) => ({
    scope,
    relativePath,
    absolutePath: '',
    mountType: 'database',
    mountPointId: STORE_ID,
    mountPointName: 'Lore',
  }));
  jest.mocked(viewTargetFor).mockResolvedValue(null);
  jest.mocked(readDocument).mockResolvedValue({ content: '# Plan', mtime: 1 } as never);
});

afterEach(() => {
  __resetProxyCacheForTesting();
});

/**
 * Apply a flushed batch as the parent would: `openDocument` finds the chat's
 * row for the document (reactivating it) or creates one under an id of its
 * own; `closeDocumentById` deactivates a row of the chat by id.
 */
function applyBatch(writes: ChildWritePayload[], start: ChatDocument[]) {
  const rows = start.map((r) => ({ ...r }));
  let documentMode: string | undefined;
  let minted = 0;
  for (const write of writes) {
    if (write.method === 'chatDocuments.openDocument') {
      const [chatId, data] = write.args as [string, { filePath: string; scope: string; mountPoint?: string | null; displayTitle?: string | null }];
      const existing = rows.find((r) => r.chatId === chatId && r.filePath === data.filePath
        && r.scope === data.scope && (r.mountPoint || null) === (data.mountPoint || null));
      if (existing) {
        existing.isActive = true;
      } else {
        rows.push({ ...row(`parent-row-${++minted}`, data.filePath, true, '2026-12-01T12:00:00.000Z'), mountPoint: data.mountPoint ?? null });
      }
    } else if (write.method === 'chatDocuments.closeDocumentById') {
      const [chatId, id] = write.args as [string, string];
      const target = rows.find((r) => r.id === id && r.chatId === chatId);
      if (target) target.isActive = false;
    } else if (write.method === 'chats.update') {
      documentMode = (write.args[1] as { documentMode?: string }).documentMode ?? documentMode;
    } else {
      throw new Error(`Unexpected buffered write ${write.method}`);
    }
  }
  return { rows, documentMode };
}

it('focus finds a document opened earlier in the same turn; the batch leaves it open and the chat in Document Mode', async () => {
  const { focus, writes } = await runWithJobScope('job-open-focus', async () => {
    const opened = await handleOpenDocument({ mount_point: 'Lore', path: 'Notes/plan.md' }, ctx);
    expect(opened.success).toBe(true);
    const focus = await handleDocFocus({ path: 'Notes/plan.md', line: 3 }, ctx);
    return { focus, writes: flushPendingWrites() };
  });

  expect(focus.success).toBe(true);
  expect(focus.result).toEqual(expect.objectContaining({ filePath: 'Notes/plan.md', line: 3 }));
  expect(real.chatDocuments.openDocument).not.toHaveBeenCalled();

  const applied = applyBatch(writes, snapshot);
  expect(applied.rows.filter((r) => r.isActive).map((r) => r.filePath)).toEqual(['Notes/plan.md']);
  expect(applied.documentMode).toBe('split');
});

it('reopening a closed document reactivates its row', async () => {
  snapshot = [row('row-plan', 'Notes/plan.md', false, '2026-11-30T09:00:00.000Z')];

  const writes = await runWithJobScope('job-reopen', async () => {
    await handleOpenDocument({ mount_point: 'Lore', path: 'Notes/plan.md' }, ctx);
    return flushPendingWrites();
  });

  expect(writes.map((w) => w.method)).toEqual(['chatDocuments.openDocument', 'chats.update']);

  const applied = applyBatch(writes, snapshot);
  expect(applied.rows).toEqual([expect.objectContaining({ id: 'row-plan', isActive: true })]);
  expect(applied.documentMode).toBe('split');
});

it('two opens of one path in a turn show one open document', async () => {
  const open = await runWithJobScope('job-open-twice', async () => {
    await handleOpenDocument({ mount_point: 'Lore', path: 'Notes/plan.md' }, ctx);
    await handleOpenDocument({ mount_point: 'Lore', path: 'Notes/plan.md' }, ctx);
    return getChildRepositoriesProxy().chatDocuments.findOpenForChat(CHAT);
  });

  expect(open).toHaveLength(1);
  expect(open[0]).toEqual(expect.objectContaining({ filePath: 'Notes/plan.md', mountPoint: STORE_ID, isActive: true }));
});

it('in the server, a chat that has gone meanwhile is not told that the document is open', async () => {
  jest.mocked(getRepositories).mockImplementation(() => realRepositorySource());
  real.chats.update.mockResolvedValue(null);
  expect(await handleOpenDocument({ mount_point: 'Lore', path: 'Notes/plan.md' }, ctx))
    .toMatchObject({ success: false, error: expect.stringContaining('no longer there') });
});

describe('a new document at a path the caller names (create: true)', () => {
  it('makes the document through the core, opens it, and reads nothing back', async () => {
    jest.mocked(ensureDocument).mockResolvedValue({ created: true, mtime: 5 });

    const { opened, writes } = await runWithJobScope('job-create', async () => {
      const opened = await handleOpenDocument({ mount_point: 'Lore', path: 'Journal/first.md', create: true }, ctx);
      return { opened, writes: flushPendingWrites() };
    });

    expect(opened.success).toBe(true);
    expect(opened.result).toEqual(expect.objectContaining({ filePath: 'Journal/first.md', isNew: true, mtime: 5, displayTitle: 'first.md' }));
    expect(ensureDocument).toHaveBeenCalledWith(
      expect.objectContaining({ relativePath: 'Journal/first.md', mountPointId: STORE_ID }), { neverReplace: true },
    );
    // In the job child the write is only buffered: the new file is not read back.
    expect(readDocument).not.toHaveBeenCalled();
    expect(writes.map((w) => w.method)).toEqual(['chatDocuments.openDocument', 'chats.update']);
  });

  it('opens what is already at the path, changing nothing', async () => {
    jest.mocked(ensureDocument).mockResolvedValue({ created: false });

    const opened = await runWithJobScope('job-create-taken', async () =>
      handleOpenDocument({ mount_point: 'Lore', path: 'Notes/plan.md', create: true }, ctx));

    expect(opened.success).toBe(true);
    expect(opened.result).toEqual(expect.objectContaining({ filePath: 'Notes/plan.md', isNew: false, mtime: 1 }));
    expect(readDocument).toHaveBeenCalled();
  });

  it('is refused where the character may not write, and makes nothing', async () => {
    jest.mocked(assertCharacterMayCreateAt).mockRejectedValueOnce(
      new PathResolutionError('That path cannot be written: Journal/first.md.', 'ACCESS_DENIED'),
    );

    const opened = await runWithJobScope('job-create-refused', async () =>
      handleOpenDocument({ mount_point: 'Lore', path: 'Journal/first.md', create: true }, ctx));

    expect(opened.success).toBe(false);
    expect(opened.error).toContain('That path cannot be written');
    expect(ensureDocument).not.toHaveBeenCalled();
  });

  it('refuses a path that is not a text file', async () => {
    const opened = await runWithJobScope('job-create-binary', async () =>
      handleOpenDocument({ mount_point: 'Lore', path: 'Pictures/map.png', create: true }, ctx));

    expect(opened.success).toBe(false);
    expect(opened.error).toContain('must be a text file');
    expect(ensureDocument).not.toHaveBeenCalled();
  });

  it('without create, a missing file is an error that says how to start one', async () => {
    jest.mocked(readDocument).mockRejectedValueOnce(new Error('ENOENT'));

    const opened = await runWithJobScope('job-missing', async () =>
      handleOpenDocument({ mount_point: 'Lore', path: 'Journal/first.md' }, ctx));

    expect(opened.success).toBe(false);
    expect(opened.error).toContain('File not found: Journal/first.md');
    expect(opened.error).toContain('create: true');
    expect(ensureDocument).not.toHaveBeenCalled();
  });
});

it('leaves another chat\'s reads to the snapshot', async () => {
  await runWithJobScope('job-other-chat', async () => {
    await handleOpenDocument({ mount_point: 'Lore', path: 'Notes/plan.md' }, ctx);
    await getChildRepositoriesProxy().chatDocuments.findOpenForChat('chat-2');
  });

  expect(real.chatDocuments.findOpenForChat).toHaveBeenCalledWith('chat-2');
});
