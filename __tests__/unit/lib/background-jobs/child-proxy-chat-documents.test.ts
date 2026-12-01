/**
 * @jest-environment node
 *
 * Document Mode in the job child (#417).
 *
 * An autonomous room's turn runs `doc_open_document`, `doc_focus` and
 * `doc_close_document` in the forked job child, where `chatDocuments.openDocument`
 * and `closeDocumentById` are buffered for the parent. Without an overlay a
 * later `findOpenForChat` read only committed rows, so focus and close could
 * not see a document opened earlier in the same turn, and closing it with
 * nothing else open left the chat in normal mode beside an open row.
 *
 * These drive the real handlers through the child proxy, then apply the
 * flushed batch the way the parent's repository would.
 */

import { handleOpenDocument, handleCloseDocument, handleDocFocus } from '@/lib/tools/handlers/doc-edit/document-ui-handlers';
import { getRepositories } from '@/lib/repositories/factory';
import { getRepositories as realRepositorySource } from '@/lib/database/repositories';
import { resolveDocEditPath } from '@/lib/doc-edit';
import { readDocument, viewTargetFor } from '@/lib/documents/core';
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
  ensureDocument: jest.fn(),
  readDocument: jest.fn(),
  viewTargetFor: jest.fn(),
}));

jest.mock('@/lib/tools/handlers/doc-edit/shared', () => {
  const actual = jest.requireActual('@/lib/tools/handlers/doc-edit/shared');
  return {
    ...actual,
    buildReadResolutionContext: jest.fn(async () => ({ characterId: 'char-1' })),
    assertCharacterMayRead: jest.fn(async () => undefined),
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

it('focus and close find a document opened earlier in the same turn; the batch leaves nothing open and the chat in normal mode', async () => {
  const { focus, close, writes } = await runWithJobScope('job-open-close', async () => {
    const opened = await handleOpenDocument({ mount_point: 'Lore', path: 'Notes/plan.md' }, ctx);
    expect(opened.success).toBe(true);
    const focus = await handleDocFocus({ path: 'Notes/plan.md', line: 3 }, ctx);
    const close = await handleCloseDocument({ path: 'Notes/plan.md' }, ctx);
    return { focus, close, writes: flushPendingWrites() };
  });

  expect(focus.success).toBe(true);
  expect(focus.result).toEqual(expect.objectContaining({ filePath: 'Notes/plan.md', line: 3 }));
  expect(close).toEqual(expect.objectContaining({ success: true }));
  expect(close.formattedText).not.toMatch(/No document was open/);
  expect(real.chatDocuments.openDocument).not.toHaveBeenCalled();
  expect(real.chatDocuments.closeDocumentById).not.toHaveBeenCalled();

  const applied = applyBatch(writes, snapshot);
  expect(applied.rows.filter((r) => r.isActive)).toEqual([]);
  expect(applied.documentMode).toBe('normal');
});

it('reopening a closed document reactivates its row, and closing it again leaves that row inactive', async () => {
  snapshot = [row('row-plan', 'Notes/plan.md', false, '2026-11-30T09:00:00.000Z')];

  const { close, writes } = await runWithJobScope('job-reopen', async () => {
    await handleOpenDocument({ mount_point: 'Lore', path: 'Notes/plan.md' }, ctx);
    const close = await handleCloseDocument({ path: 'Notes/plan.md' }, ctx);
    return { close, writes: flushPendingWrites() };
  });

  expect(close.success).toBe(true);
  expect(writes.map((w) => w.method)).toEqual([
    'chatDocuments.openDocument',
    'chats.update',
    'chatDocuments.closeDocumentById',
    'chats.update',
  ]);
  expect(writes[2].args).toEqual([CHAT, 'row-plan']);

  const applied = applyBatch(writes, snapshot);
  expect(applied.rows).toEqual([expect.objectContaining({ id: 'row-plan', isActive: false })]);
  expect(applied.documentMode).toBe('normal');
});

it('closes the document it opened while another stays open, and keeps the chat in Document Mode', async () => {
  snapshot = [row('row-outline', 'Notes/outline.md', true, '2026-11-30T09:00:00.000Z')];

  const { close, writes } = await runWithJobScope('job-two-open', async () => {
    await handleOpenDocument({ mount_point: 'Lore', path: 'Notes/plan.md' }, ctx);
    const close = await handleCloseDocument({ path: 'Notes/plan.md' }, ctx);
    return { close, writes: flushPendingWrites() };
  });

  // Not "No open document matches … nothing was closed".
  expect(close.success).toBe(true);
  const applied = applyBatch(writes, snapshot);
  expect(applied.rows.filter((r) => r.isActive).map((r) => r.filePath)).toEqual(['Notes/outline.md']);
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

it('leaves another chat\'s reads to the snapshot', async () => {
  await runWithJobScope('job-other-chat', async () => {
    await handleOpenDocument({ mount_point: 'Lore', path: 'Notes/plan.md' }, ctx);
    await getChildRepositoriesProxy().chatDocuments.findOpenForChat('chat-2');
  });

  expect(real.chatDocuments.findOpenForChat).toHaveBeenCalledWith('chat-2');
});
