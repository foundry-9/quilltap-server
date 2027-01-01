/**
 * Where `doc_open_document` looks, and what it records (#403, #402).
 *
 *  - With no `scope` it reads a `mount_point` as a store, as `doc_read_file`
 *    does: `{ mount_point: "self", path }` opens the character's own vault,
 *    and the `chat_documents` row and the Librarian's announcement name that
 *    vault by its id and its real name, never `self` (#403).
 *  - A `mount_point` given beside `project` or `general` scope is not where
 *    the file is, so it is neither recorded nor announced (#403).
 *  - A new blank document outside a project lands in the `general` scope,
 *    which is the Quilltap General store (#402).
 *
 * The path resolver is mocked (its own suite covers resolution); the handler's
 * choices of scope and store run for real.
 */

import { handleOpenDocument } from '../doc-edit/document-ui-handlers';
import { useFakeRepositories, type FakeRepositories } from '@/__tests__/helpers/fake-repositories';
import { resolveDocEditPath } from '@/lib/doc-edit';
import { ensureDocument, readDocument, viewTargetFor } from '@/lib/documents/core';
import { postLibrarianOpenAnnouncement } from '@/lib/services/librarian-notifications/writer';

jest.mock('@/lib/doc-edit', () => {
  const actual = jest.requireActual('@/lib/doc-edit');
  return { ...actual, resolveDocEditPath: jest.fn() };
});

jest.mock('@/lib/documents/core', () => ({
  ...jest.requireActual('@/lib/documents/core'),
  ensureDocument: jest.fn(),
  readDocument: jest.fn(),
  viewTargetFor: jest.fn(),
}));

jest.mock('@/lib/projects/roster-access', () => ({
  projectRosterAdmits: jest.fn(async () => false),
}));

jest.mock('@/lib/tools/handlers/doc-edit/shared', () => {
  const actual = jest.requireActual('@/lib/tools/handlers/doc-edit/shared');
  return {
    ...actual,
    buildReadResolutionContext: jest.fn(async (input: { mount_point?: string }) => ({
      characterId: 'char-ada',
      mountPoint: input.mount_point,
    })),
    assertCharacterMayRead: jest.fn(async () => undefined),
    resolveActorOrigin: jest.fn(async () => undefined),
    uriForResolvedPath: jest.fn(async () => 'qtap://Ada%20Character%20Vault/Notes/x.md'),
  };
});

jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianOpenAnnouncement: jest.fn(),
  documentHiddenFromCharacters: jest.fn(async () => false),
  toLibrarianOpenKind: jest.fn(() => 'character'),
}));

const VAULT = { id: 'vault-ada', name: 'Ada Character Vault' };
const GENERAL = { id: 'mp-general', name: 'Quilltap General' };
const ctx = { userId: 'user-1', chatId: 'chat-1', characterId: 'char-ada' };

let repos: FakeRepositories;

beforeEach(() => {
  jest.clearAllMocks();
  repos = useFakeRepositories({
    chatDocuments: { findByChatId: async () => [], openDocument: async () => ({ id: 'cd-1' }) as never },
    chats: { update: async () => ({}) as never },
    docMountFileLinks: { findByMountPointAndPath: async () => null },
    docMountFolders: { findByMountPointAndPath: async () => null },
  });
  jest.mocked(viewTargetFor).mockResolvedValue(null);
  jest.mocked(readDocument).mockResolvedValue({ content: 'notes', mtime: 5 } as never);
  jest.mocked(ensureDocument).mockResolvedValue({ created: true, mtime: 9 } as never);
});

describe('doc_open_document with a mount_point and no scope (#403)', () => {
  beforeEach(() => {
    jest.mocked(resolveDocEditPath).mockImplementation(async (scope, relativePath) => ({
      scope,
      relativePath,
      absolutePath: '',
      mountType: 'database',
      mountPointId: VAULT.id,
      mountPointName: VAULT.name,
    }));
  });

  it('opens the file in the store the mount_point names, as doc_read_file would', async () => {
    const result = await handleOpenDocument({ mount_point: 'self', path: 'Notes/x.md' }, ctx);

    expect(result.success).toBe(true);
    expect(resolveDocEditPath).toHaveBeenCalledWith(
      'document_store',
      'Notes/x.md',
      expect.objectContaining({ mountPoint: 'self' }),
    );
  });

  it('records the vault by its id and announces it by its real name, never "self"', async () => {
    const result = await handleOpenDocument({ mount_point: 'self', path: 'Notes/x.md' }, ctx);

    expect(repos.mocks.chatDocuments.openDocument).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      filePath: 'Notes/x.md',
      scope: 'document_store',
      mountPoint: VAULT.id,
    }));
    expect(postLibrarianOpenAnnouncement).toHaveBeenCalledWith(expect.objectContaining({
      scope: 'document_store',
      mountPoint: VAULT.name,
    }));
    expect(result.result).toEqual(expect.objectContaining({ scope: 'document_store', mountPoint: VAULT.name }));
  });
});

describe('a mount_point beside project scope (#403)', () => {
  it('is neither recorded nor announced', async () => {
    jest.mocked(resolveDocEditPath).mockImplementation(async (scope, relativePath) => ({
      scope,
      relativePath,
      absolutePath: '',
      mountType: 'database',
      mountPointId: 'mp-project',
      mountPointName: 'Project Files: Folio',
    }));

    const result = await handleOpenDocument({ scope: 'project', mount_point: 'self', path: 'Notes/x.md' }, ctx);

    expect(result.success).toBe(true);
    expect(repos.mocks.chatDocuments.openDocument).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      scope: 'project',
      mountPoint: null,
    }));
    const announced = jest.mocked(postLibrarianOpenAnnouncement).mock.calls[0][0];
    expect(announced.mountPoint).toBeUndefined();
  });
});

describe('a new blank document outside a project (#402)', () => {
  it('is made in the general scope, which resolves to the Quilltap General store', async () => {
    jest.mocked(resolveDocEditPath).mockImplementation(async (scope, relativePath) => ({
      scope,
      relativePath,
      absolutePath: '',
      mountType: 'database',
      mountPointId: GENERAL.id,
      mountPointName: GENERAL.name,
    }));

    const result = await handleOpenDocument({ title: 'Ideas' }, ctx);

    expect(result.success).toBe(true);
    expect(jest.mocked(resolveDocEditPath).mock.calls[0][0]).toBe('general');
    expect(ensureDocument).toHaveBeenCalledWith(expect.objectContaining({ mountPointId: GENERAL.id }), { neverReplace: true });
    expect(repos.mocks.chatDocuments.openDocument).toHaveBeenCalledWith('chat-1', expect.objectContaining({
      scope: 'general',
      mountPoint: null,
    }));
  });
});
