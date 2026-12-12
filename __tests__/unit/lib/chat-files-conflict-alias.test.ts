/**
 * @jest-environment node
 *
 * #599: a project chat upload that collides with an earlier file is resolved
 * with the id the client was handed for that file — its link id. A row written
 * before 4.17 records no link, and `files.findByIdOrMountLinkId` missed it, so
 * "skip" linked nothing and "replace" deleted nothing. Both now find the row
 * through the link's alias (`findFileRowForId`).
 */

import { uploadChatFile } from '@/lib/chat-files';
import { getRepositories } from '@/lib/repositories/factory';
import { fileStorageManager } from '@/lib/file-storage/manager';
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';

jest.mock('@/lib/photos/auto-describe-attachment', () => ({
  autoDescribeChatImageAttachment: jest.fn().mockResolvedValue({ describedFileEntry: false, linksUpdated: 0, description: null }),
}));

const USER_ID = '11111111-1111-1111-1111-111111111111';
const CHAT_ID = '22222222-2222-2222-2222-222222222222';
const PROJECT_ID = '33333333-3333-3333-3333-333333333333';
const LEGACY_ROW_ID = '44444444-4444-4444-4444-444444444444';
const ALIAS_LINK_ID = '55555555-5555-4555-8555-555555555555';

const LEGACY_ROW = {
  id: LEGACY_ROW_ID,
  mountLinkId: null,
  projectId: PROJECT_ID,
  originalFilename: 'ledger.txt',
  mimeType: 'text/plain',
  size: 12,
  sha256: 'sha-old',
  storageKey: 'mount-blob:mp-1:blob-old',
  linkedTo: [],
};

function stubRepos() {
  const repos = {
    files: {
      findBySha256: jest.fn(async () => [] as unknown[]),
      findByFilenameInProject: jest.fn(async () => [LEGACY_ROW]),
      findByProjectId: jest.fn(async () => [LEGACY_ROW]),
      findById: jest.fn(async (id: string) => (id === LEGACY_ROW_ID ? LEGACY_ROW : null)),
      // Matches a row's own id or its recorded link: the alias link misses.
      findByIdOrMountLinkId: jest.fn(async (id: string) => (id === LEGACY_ROW_ID ? LEGACY_ROW : null)),
      findByIds: jest.fn(async () => [] as unknown[]),
      addLink: jest.fn(async (id: string, entityId: string) => ({ ...LEGACY_ROW, id, linkedTo: [entityId] })),
      update: jest.fn(async () => null),
      delete: jest.fn(async () => true),
      create: jest.fn(async (data: Record<string, unknown>, opts?: { id?: string }) => ({ id: opts?.id ?? 'file-created', ...data })),
    },
    docMountLinkAliases: {
      findLegacyFileIdsByLinkId: jest.fn(async (linkId: string) => (linkId === ALIAS_LINK_ID ? [LEGACY_ROW_ID] : [])),
      findLinkIdByLegacyFileId: jest.fn(async (fileId: string) => (fileId === LEGACY_ROW_ID ? ALIAS_LINK_ID : null)),
    },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async () => null),
      findByIdsWithContent: jest.fn(async () => [] as unknown[]),
      findByFileId: jest.fn(async () => [] as unknown[]),
    },
    docMountBlobs: { findById: jest.fn(async () => null) },
  };
  return repos;
}

const upload = () => new File([new TextEncoder().encode('ledger lines')], 'ledger.txt', { type: 'text/plain' });

describe('chat upload conflict resolved by an alias link id (#599)', () => {
  let repos: ReturnType<typeof stubRepos>;

  beforeEach(() => {
    jest.clearAllMocks();
    repos = stubRepos();
    jest.mocked(getRepositories).mockReturnValue(repos as never);
    jest.mocked(writeUserUploadToMountStore).mockImplementation(async (input: any) => ({
      storageKey: 'mount-blob:mp-1:blob-new',
      mountPointId: 'mp-1',
      blobId: 'blob-new',
      relativePath: `chat/${input.filename}`,
      storedMimeType: input.contentType,
      sizeBytes: input.content.length,
      sha256: 'sha-new',
      linkId: 'link-new',
    }) as never);
  });

  it('skip links the existing pre-4.17 row to the chat', async () => {
    await uploadChatFile(upload(), CHAT_ID, USER_ID, {
      projectId: PROJECT_ID,
      resolution: 'skip',
      conflictingFileId: ALIAS_LINK_ID,
    });

    expect(repos.files.addLink).toHaveBeenCalledWith(LEGACY_ROW_ID, CHAT_ID);
    expect(repos.files.create).not.toHaveBeenCalled();
  });

  it('replace deletes that row and its bytes, and nothing else', async () => {
    await uploadChatFile(upload(), CHAT_ID, USER_ID, {
      projectId: PROJECT_ID,
      resolution: 'replace',
      conflictingFileId: ALIAS_LINK_ID,
    });

    expect(fileStorageManager.deleteFile).toHaveBeenCalledTimes(1);
    expect(fileStorageManager.deleteFile).toHaveBeenCalledWith(LEGACY_ROW);
    expect(repos.files.delete).toHaveBeenCalledTimes(1);
    expect(repos.files.delete).toHaveBeenCalledWith(LEGACY_ROW_ID);
  });
});
