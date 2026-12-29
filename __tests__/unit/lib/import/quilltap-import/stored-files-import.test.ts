/**
 * `idMaps.storedFiles` (refactor 4.17 file identity spec §5.9, Phase 5): every
 * stored-file reference an import writes lands as a link id.
 *
 * Two bundle shapes, each run through the file library phase
 * (`importFiles`, which fills the map) and reconciliation
 * (`reconcileRelationships`, which translates through it):
 *
 *  - a pre-cutover bundle: `file` records and references that hold their
 *    `files.id`s (message attachments, a Courier descriptor, the chat's
 *    backdrop and outfit avatar, a character's portrait and per-chat avatar);
 *  - a bundle whose attachments arrive as link ids: the store phase mapped
 *    them (a re-minted link and a kept one), and a link already here stays.
 *
 * Afterwards every reference is a link id that resolves; an id the bundle
 * does not map is kept, as the id-field table says.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/mount-index/delete-store-cascade', () => ({ deleteStoreCascade: jest.fn() }));
jest.mock('@/lib/file-storage/library-file-writer', () => ({ writeLibraryFileBytes: jest.fn() }));

import { importFiles } from '@/lib/import/quilltap-import/import-files';
import { reconcileRelationships } from '@/lib/import/quilltap-import/reconcile';
import { createIdMappingState, type IdMappingState } from '@/lib/import/quilltap-import/types';
import { resolveStoredFile } from '@/lib/files/stored-file-ref';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { getRepositories } from '@/lib/repositories/factory';

const CHAT = 'chat-harbour';
const CHARACTER = 'char-wren';

/** The links this instance holds once the import has written its files. */
const LINKS = new Set(['link-chart', 'link-portrait', 'link-here', 'link-reminted', 'link-kept']);

function fileRecord(id: string, name: string) {
  return {
    id,
    sha256: 'a'.repeat(64),
    originalFilename: name,
    mimeType: 'image/png',
    size: 4,
    linkedTo: [],
    tags: [],
    source: 'UPLOADED',
    category: 'IMAGE',
    dataBase64: Buffer.from('png!').toString('base64'),
    createdAt: '2026-03-01T00:00:00.000Z',
    updatedAt: '2026-03-01T00:00:00.000Z',
  };
}

function makeRepos(chat: Record<string, unknown>, messages: Array<Record<string, unknown>>, character: Record<string, unknown> | null) {
  const chatUpdate = jest.fn(async () => chat);
  const updateMessage = jest.fn(async () => null);
  const characterUpdate = jest.fn(async () => character);
  const repos = {
    chats: {
      findById: jest.fn(async (id: string) => (id === CHAT ? chat : null)),
      getMessages: jest.fn(async () => messages),
      update: chatUpdate,
      updateMessage,
    },
    characters: {
      findById: jest.fn(async (id: string) => (id === CHARACTER ? character : null)),
      update: characterUpdate,
    },
    projects: { findById: jest.fn(async () => null) },
    connections: { findAll: jest.fn(async () => []) },
    imageProfiles: { findAll: jest.fn(async () => []) },
    embeddingProfiles: { findAll: jest.fn(async () => []) },
    docMountFileLinks: {
      findByIdWithContent: jest.fn(async (id: string) => (LINKS.has(id) ? { id, mountPointId: 'mp-uploads', relativePath: `imported/${id}.webp` } : null)),
    },
    docMountLinkAliases: { findLinkIdByLegacyFileId: jest.fn(async () => null) },
  };
  (getRepositories as jest.Mock).mockReturnValue({
    roleplayTemplates: { findAll: jest.fn(async () => []) },
    docMountPoints: { findById: jest.fn(async () => null), findAll: jest.fn(async () => []), update: jest.fn() },
  });
  return { repos, chatUpdate, updateMessage, characterUpdate };
}

/** The chat and character this import wrote, as the earlier phases left them. */
function writtenIdMaps(): IdMappingState {
  const idMaps = createIdMappingState();
  idMaps.chats.set(CHAT, CHAT);
  idMaps.characters.set(CHARACTER, CHARACTER);
  idMaps.writtenRows.add(CHAT).add(CHARACTER);
  return idMaps;
}

beforeEach(() => {
  jest.clearAllMocks();
  (writeLibraryFileBytes as jest.Mock).mockImplementation(async ({ filename }: { filename: string }) => ({
    storageKey: `mount-blob:mp-uploads:blob-${filename}`,
    storedMimeType: 'image/webp',
    sizeBytes: 4,
    sha256: 'b'.repeat(64),
    linkId: filename.startsWith('chart.') ? 'link-chart' : 'link-portrait',
  }));
});

describe('import — a pre-cutover bundle', () => {
  it('lands its attachments, backdrop and avatars as the link ids its file records were written to', async () => {
    const chat = {
      id: CHAT,
      participants: [{ id: 'p-wren', type: 'CHARACTER', characterId: CHARACTER }],
      tags: [],
      storyBackgroundImageId: 'old-file-chart',
      characterAvatars: { [CHARACTER]: { imageId: 'old-file-portrait', generatedAt: 't' } },
    };
    const messages = [
      {
        type: 'message',
        id: 'msg-1',
        role: 'USER',
        content: 'The chart and the portrait.',
        attachments: ['old-file-chart', 'old-file-portrait', 'stranger-id'],
        pendingExternalAttachments: [
          { fileId: 'old-file-chart', filename: 'chart.png', mimeType: 'image/png', sizeBytes: 4, downloadUrl: '/api/v1/files/old-file-chart' },
        ],
      },
      { type: 'message', id: 'msg-2', role: 'ASSISTANT', content: 'No pictures here.', attachments: [] },
    ];
    const character = {
      id: CHARACTER,
      name: 'Wren',
      tags: [],
      defaultImageId: 'old-file-portrait',
      avatarOverrides: [{ chatId: CHAT, imageId: 'old-file-chart' }],
    };
    const { repos, chatUpdate, updateMessage, characterUpdate } = makeRepos(chat, messages, character);
    const idMaps = writtenIdMaps();
    const warnings: string[] = [];

    await importFiles(
      [fileRecord('old-file-chart', 'chart.png'), fileRecord('old-file-portrait', 'portrait.png')] as never,
      { conflictStrategy: 'duplicate', includeMemories: false, includeRelatedEntities: true },
      repos as never,
      idMaps,
      warnings,
    );
    expect([...idMaps.storedFiles]).toEqual([['old-file-chart', 'link-chart'], ['old-file-portrait', 'link-portrait']]);

    await reconcileRelationships(repos as never, idMaps, warnings);

    expect(warnings).toEqual([]);
    // The message: the bundle's ids become links; an id it did not map is kept.
    expect(updateMessage).toHaveBeenCalledTimes(1);
    const [chatId, messageId, patch] = updateMessage.mock.calls[0] as unknown as [string, string, Record<string, any>];
    expect([chatId, messageId]).toEqual([CHAT, 'msg-1']);
    expect(patch.attachments).toEqual(['link-chart', 'link-portrait', 'stranger-id']);
    expect(patch.pendingExternalAttachments[0]).toMatchObject({ fileId: 'link-chart', downloadUrl: '/api/v1/files/link-chart' });
    // The chat's backdrop and outfit avatar.
    const chatPatch = (chatUpdate.mock.calls[0] as unknown as [string, Record<string, any>])[1];
    expect(chatPatch.storyBackgroundImageId).toBe('link-chart');
    expect(chatPatch.characterAvatars[CHARACTER].imageId).toBe('link-portrait');
    // The character's portrait and per-chat avatar.
    expect(characterUpdate).toHaveBeenCalledWith(CHARACTER, expect.objectContaining({
      defaultImageId: 'link-portrait',
      avatarOverrides: [{ chatId: CHAT, imageId: 'link-chart' }],
    }));

    // Each is a stored reference that resolves.
    for (const id of ['link-chart', 'link-portrait']) {
      expect(await resolveStoredFile(id, repos as never)).toMatchObject({ linkId: id, via: 'link' });
    }
  });
});

describe('import — a 4.18 files bundle (refactor 4.17 Phase 10)', () => {
  it('lands the attachments and avatar that name its library files as the links its records were written to', async () => {
    const chat = { id: CHAT, participants: [], tags: [], storyBackgroundImageId: 'src-link-chart' };
    const messages = [
      { type: 'message', id: 'msg-1', role: 'USER', content: 'The chart.', attachments: ['src-link-chart', 'stranger-id'] },
    ];
    const character = { id: CHARACTER, name: 'Wren', tags: [], defaultImageId: 'src-link-portrait', avatarOverrides: [] };
    const { repos, chatUpdate, updateMessage, characterUpdate } = makeRepos(chat, messages, character);
    const idMaps = writtenIdMaps();
    const warnings: string[] = [];
    const libraryFile = (id: string, name: string) => ({
      id,
      fileName: name.replace(/\.png$/, '.webp'),
      originalFileName: name,
      mimeType: 'image/webp',
      originalMimeType: 'image/png',
      fileType: 'blob',
      sha256: 'a'.repeat(64),
      size: 4,
      description: '',
      folder: 'chat',
      storeKind: 'uploads',
      projectId: null,
      meta: { category: 'IMAGE', source: 'UPLOADED', tags: [], createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-03-01T00:00:00.000Z' },
      subjects: [CHAT],
      createdAt: '2026-03-01T00:00:00.000Z',
      updatedAt: '2026-03-01T00:00:00.000Z',
      dataBase64: Buffer.from('png!').toString('base64'),
    });

    await importFiles(
      [],
      { conflictStrategy: 'duplicate', includeMemories: false, includeRelatedEntities: true },
      repos as never,
      idMaps,
      warnings,
      [libraryFile('src-link-chart', 'chart.png'), libraryFile('src-link-portrait', 'portrait.png')] as never,
    );
    expect([...idMaps.storedFiles]).toEqual([['src-link-chart', 'link-chart'], ['src-link-portrait', 'link-portrait']]);

    await reconcileRelationships(repos as never, idMaps, warnings);

    expect(warnings).toEqual([]);
    const patch = (updateMessage.mock.calls[0] as unknown as [string, string, Record<string, any>])[2];
    expect(patch.attachments).toEqual(['link-chart', 'stranger-id']);
    expect((chatUpdate.mock.calls[0] as unknown as [string, Record<string, any>])[1].storyBackgroundImageId).toBe('link-chart');
    expect(characterUpdate).toHaveBeenCalledWith(CHARACTER, expect.objectContaining({ defaultImageId: 'link-portrait' }));
    // The subjects that name the chat this import wrote ride with the bytes.
    expect(writeLibraryFileBytes).toHaveBeenCalledWith(expect.objectContaining({ subjects: [CHAT], subfolder: 'imported' }));
  });
});

describe('import — a bundle whose attachments arrive as link ids', () => {
  it('follows the store phase\'s map and keeps a link already here', async () => {
    const chat = { id: CHAT, participants: [], tags: [] };
    const messages = [
      {
        type: 'message',
        id: 'msg-1',
        role: 'USER',
        content: 'Three pictures.',
        attachments: ['src-link-reminted', 'link-kept', 'link-here'],
      },
    ];
    const { repos, updateMessage } = makeRepos(chat, messages, null);
    const idMaps = writtenIdMaps();
    // What the document-store phase recorded: a link given a fresh id, and one kept.
    idMaps.storedFiles.set('src-link-reminted', 'link-reminted');
    idMaps.storedFiles.set('link-kept', 'link-kept');
    const warnings: string[] = [];

    await reconcileRelationships(repos as never, idMaps, warnings);

    expect(warnings).toEqual([]);
    const patch = (updateMessage.mock.calls[0] as unknown as [string, string, Record<string, any>])[2];
    expect(patch.attachments).toEqual(['link-reminted', 'link-kept', 'link-here']);
    for (const id of patch.attachments as string[]) {
      expect(await resolveStoredFile(id, repos as never)).toMatchObject({ linkId: id, via: 'link' });
    }
  });

  it('goes on with the other messages of a chat when one cannot be saved, and warns (S1.P12)', async () => {
    const messages = ['msg-1', 'msg-2', 'msg-3'].map((id) => ({
      type: 'message', id, role: 'USER', content: 'A picture.', attachments: ['src-link-reminted'],
    }));
    const { repos, updateMessage } = makeRepos({ id: CHAT, participants: [], tags: [] }, messages, null);
    updateMessage.mockRejectedValueOnce(new Error('database is locked'));
    const idMaps = writtenIdMaps();
    idMaps.storedFiles.set('src-link-reminted', 'link-reminted');
    const warnings: string[] = [];

    await reconcileRelationships(repos as never, idMaps, warnings);

    expect((updateMessage.mock.calls as unknown[][]).map((call) => call[1])).toEqual(['msg-1', 'msg-2', 'msg-3']);
    expect(warnings).toEqual([expect.stringMatching(/attachments of 1 message of an imported chat/)]);
  });

  it('reads no message when the bundle mapped no stored file', async () => {
    const { repos, updateMessage } = makeRepos({ id: CHAT, participants: [], tags: [] }, [], null);
    await reconcileRelationships(repos as never, writtenIdMaps(), []);
    expect(repos.chats.getMessages).not.toHaveBeenCalled();
    expect(updateMessage).not.toHaveBeenCalled();
  });
});
