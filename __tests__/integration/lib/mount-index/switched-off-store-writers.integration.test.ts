/**
 * A document store that is switched off takes no write of any kind (refactor 5.1,
 * S9.P32, #1507): not a person's, not a character's, and not Quilltap's own
 * records. One table of the writers above the store doors, on a real instance.
 * Each is run with its store switched off, with a conversion of it under way, and
 * with it switched on. Off or converting, nothing in the store changes: no row, no
 * text, no byte, no caption, no tag. Switched on, the same call changes it.
 */

jest.unmock('@/lib/file-storage/manager');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.unmock('@/lib/file-storage/lantern-store-bridge');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/files/tag-inheritance');
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
// The watcher queues a store's chunks two seconds after a write, and would outlast the suite.
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

import '../../../helpers/real-instance-mocks';
import { createHash, randomUUID } from 'crypto';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getInstanceSettings } from '@/lib/instance-settings';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { getBuiltInStoreIdOrThrow } from '@/lib/instance-settings';
import { deleteDatabaseDocument, readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { isStoreShut } from '@/lib/mount-index/file-op-error';
import { linkFile } from '@/lib/mount-index/file-ops';
import { writeGeneralState } from '@/lib/mount-index/general-state';
import { reindexLinks } from '@/lib/mount-index/reindex';
import { scanStore } from '@/lib/mount-index/store-admin';
import { captionTargetOf, writeCaption } from '@/lib/mount-index/link-caption';
import { resolveScenarioLocation } from '@/lib/scenarios/location';
import { resolveWardrobeLocation } from '@/lib/wardrobe/location';
import { writeAesthetic } from '@/lib/image-gen/aesthetic';
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';
import { writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge';
import { writeCharacterAvatarToVault } from '@/lib/file-storage/character-vault-bridge';
import { deleteWardrobeItemImageLink, writeWardrobeItemImage } from '@/lib/file-storage/wardrobe-image-bridge';
import { writeConversationSummaryToVaults } from '@/lib/file-storage/conversation-summary-vault-bridge';
import { writeCommonplaceDigestsToVault } from '@/lib/file-storage/commonplace-digest-vault-bridge';
import { saveFileToCharacterGallery } from '@/lib/photos/character-gallery-service';
import { saveToUserGallery } from '@/lib/photos/user-gallery-service';
import { storeConsoleAttachment } from '@/lib/console-engine/attachments';
import { deliverLetter, markAlerted } from '@/lib/post-office/mailbox';
import { executeSendMailTool } from '@/lib/tools/handlers/send-mail-handler';
import { executeStateTool } from '@/lib/tools/handlers/state-handler';
import { archiveCharacter } from '@/lib/characters/archive-service';
import { replaceStoredFile } from '@/lib/files/replace-stored-file';

let instance: RealInstance;
let picture: Buffer;
let counter = 0;
const repos = () => getRepositories();
const index = () => getRawMountIndexDatabase()!;

/** What the cases write to, made anew for each: a character with a vault, a project, a group, two shelves. */
interface World {
  characterId: string; vault: string;
  senderId: string; senderVault: string;
  projectId: string; projectStore: string;
  groupId: string; groupStore: string;
  shelf: string; shelfPicture: string;
  other: string; otherPicture: string;
  general: string; uploads: string; lantern: string;
  chatId: string;
}
let w: World;

const makeStore = async (name: string) => (await repos().docMountPoints.create({
  name, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [],
  enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

/** A new picture each time: the same bytes would be the same stored file. */
const freshPicture = () => sharp({ create: { width: 8, height: 8, channels: 3, background: { r: counter % 256, g: (counter * 7) % 256, b: ++counter % 256 } } }).png().toBuffer();

const pictureIn = async (store: string, path: string, data: Buffer) => {
  const { link } = await repos().docMountFileLinks.linkBlobContent({
    mountPointId: store, relativePath: path, fileName: path, folderId: null, originalFileName: path,
    originalMimeType: 'image/png', storedMimeType: 'image/png', sha256: createHash('sha256').update(data).digest('hex'),
    description: '', data, linkMeta: { meta: { category: 'IMAGE', source: 'UPLOADED', tags: [] }, subjects: [] },
  } as never);
  return link.id;
};

/** Everything the store has: its rows, and the texts, bytes, captions, tags and subjects of its files. */
function contentsOf(store: string): string {
  const all = (sql: string) => index().prepare(sql).all(store);
  const ofLinks = 'IN (SELECT id FROM doc_mount_file_links WHERE mountPointId = ?)';
  const ofFiles = 'IN (SELECT fileId FROM doc_mount_file_links WHERE mountPointId = ?)';
  return JSON.stringify({
    links: all('SELECT * FROM doc_mount_file_links WHERE mountPointId = ? ORDER BY id'),
    folders: all('SELECT * FROM doc_mount_folders WHERE mountPointId = ? ORDER BY id'),
    chunks: all('SELECT id, linkId FROM doc_mount_chunks WHERE mountPointId = ? ORDER BY id'),
    texts: all(`SELECT * FROM doc_mount_documents WHERE fileId ${ofFiles} ORDER BY id`),
    blobs: all(`SELECT * FROM doc_mount_blobs WHERE fileId ${ofFiles} ORDER BY id`),
    meta: all(`SELECT * FROM doc_mount_link_meta WHERE linkId ${ofLinks} ORDER BY linkId`),
    subjects: all(`SELECT * FROM doc_mount_link_subjects WHERE linkId ${ofLinks} ORDER BY linkId, subjectId`),
  });
}

const setStore = (id: string, patch: object) => repos().docMountPoints.update(id, patch as never);

beforeAll(async () => {
  instance = await startRealInstance('switched-off-store-writers', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  await getInstanceSettings();
  await ensureBuiltInStores();
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  const n = ++counter;
  picture = await freshPicture();
  const character = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${n}`, description: 'Keeps the lamp.' } as never);
  const sender = await repos().characters.create({ userId: SINGLE_USER_ID, name: `Barnaby Quill ${n}`, description: 'Writes letters.' } as never);
  const project = await repos().projects.create({ name: `Harbour Survey ${n}`, state: { tide: 1 } } as never);
  const group = await repos().groups.create({ name: `The Guild ${n}`, state: { dues: 1 } } as never);
  const shelf = await makeStore(`Shelf ${n}`);
  const other = await makeStore(`Annex ${n}`);
  await writeDatabaseDocument(shelf, 'notes/tides.md', `# Tides ${n}\n`);
  const vaultOf = async (id: string) => (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId!;
  const twin = await freshPicture();
  w = {
    characterId: character.id, vault: await vaultOf(character.id),
    senderId: sender.id, senderVault: await vaultOf(sender.id),
    projectId: project.id, projectStore: (await repos().projects.findByIdRaw(project.id))!.officialMountPointId!,
    groupId: group.id, groupStore: (await repos().groups.findByIdRaw(group.id))!.officialMountPointId!,
    shelf, shelfPicture: await pictureIn(shelf, 'lamp.png', twin),
    other, otherPicture: await pictureIn(other, 'lamp.png', twin),
    general: (await getBuiltInStoreIdOrThrow('generalMountPointId'))!,
    uploads: (await getBuiltInStoreIdOrThrow('userUploadsMountPointId'))!,
    lantern: (await getBuiltInStoreIdOrThrow('lanternBackgroundsMountPointId'))!,
    chatId: (await repos().chats.create({
      userId: SINGLE_USER_ID, title: 'The harbour', tags: [], projectId: project.id,
      participants: [{
        id: randomUUID(), type: 'CHARACTER', characterId: sender.id, controlledBy: 'llm', status: 'active', displayOrder: 0, isActive: true,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
      }],
    } as never)).id,
  };
});

type StoreKey = 'vault' | 'projectStore' | 'groupStore' | 'shelf' | 'general' | 'uploads' | 'lantern';
interface Writer {
  store: StoreKey;
  /** Work done while the store still takes writes, for a writer that changes what is there. */
  before?: () => Promise<unknown>;
  run: () => Promise<unknown>;
  /** `refused`: throws the guard's refusal. `skipped`: nobody asked, so it says nothing. A pattern: a tool's answer. */
  outcome: 'refused' | 'skipped' | RegExp;
}
let made: string;
const upload = (over: object = {}) => ({ filename: 'lamp.png', content: picture, contentType: 'image/png', ...over });
const generated = () => ({ meta: { category: 'IMAGE', source: 'GENERATED', tags: [] }, subjects: [] }) as never;
const stateTool = async (context: string) => executeStateTool(
  { operation: 'set', context, path: 'mark', value: counter } as never,
  { userId: SINGLE_USER_ID, chatId: w.chatId, projectId: w.projectId } as never,
);
const summary = () => ({
  chatId: w.chatId, chatTitle: 'The harbour', participantCharacterIds: [w.characterId], summary: `They spoke of tides ${counter}.`,
  messageCount: 4, updatedAt: '2026-01-02T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z',
}) as never;

const WRITERS: Record<string, Writer> = {
  // ── a person's, through the shared doors ──
  'a character\'s fields': { store: 'vault', outcome: 'refused', run: () => repos().characters.update(w.characterId, { description: `Changed ${counter}` } as never) },
  'a character\'s name and fields together': {
    store: 'vault', outcome: 'refused',
    run: () => repos().characters.update(w.characterId, { name: `Renamed ${counter}`, description: `Changed ${counter}` } as never),
  },
  'a character\'s prompts': {
    store: 'vault', outcome: 'refused',
    run: () => repos().characters.addSystemPrompt(w.characterId, { name: `Mood ${counter}`, content: 'Be brisk.', isDefault: false } as never),
  },
  'a project\'s instructions': { store: 'projectStore', outcome: 'refused', run: () => repos().projects.update(w.projectId, { instructions: `Mind the tide ${counter}` } as never) },
  'a group\'s description': { store: 'groupStore', outcome: 'refused', run: () => repos().groups.update(w.groupId, { description: `A guild ${counter}` } as never) },
  'General\'s state': { store: 'general', outcome: 'refused', run: () => writeGeneralState({ bell: counter }) },
  'a scenario file': {
    store: 'general', outcome: 'refused',
    run: async () => (await resolveScenarioLocation('general', null, repos()))!.create({ filename: `Fog ${counter}`, name: `Fog ${counter}`, body: 'Fog rolls in.' } as never),
  },
  'the image style': { store: 'general', outcome: 'refused', run: () => writeAesthetic(w.general, 'lantern', `Oils ${counter}`) },
  'a wardrobe item': {
    store: 'vault', outcome: 'refused',
    run: async () => (await resolveWardrobeLocation('character', w.characterId, repos()))!.create({ title: `Coat ${counter}`, types: ['top'], description: 'Green.' } as never),
  },
  'a wardrobe picture': {
    store: 'vault', outcome: 'refused',
    run: () => writeWardrobeItemImage({ mountPointId: w.vault, itemId: w.characterId, kind: 'uploaded', content: picture, contentType: 'image/png' }),
  },
  'the delete of a wardrobe picture': {
    store: 'vault', outcome: 'refused',
    before: async () => { made = (await writeWardrobeItemImage({ mountPointId: w.vault, itemId: w.characterId, kind: 'uploaded', content: picture, contentType: 'image/png' })).leafName; },
    run: () => deleteWardrobeItemImageLink(w.vault, w.characterId, made),
  },
  'an upload': { store: 'uploads', outcome: 'refused', run: () => writeUserUploadToMountStore(upload({ subfolder: 'chat' }) as never) },
  'a Console attachment': {
    store: 'general', outcome: 'refused',
    run: () => storeConsoleAttachment({ folder: 'Brahma', bytes: picture, filename: 'lamp.png', mimeType: 'image/png', userId: SINGLE_USER_ID }),
  },
  'a picture kept in My Photos': { store: 'uploads', outcome: 'refused', run: () => saveToUserGallery({ linkId: w.otherPicture, userId: SINGLE_USER_ID, repos: repos() } as never) },
  'a picture kept in a character\'s album': { store: 'vault', outcome: 'refused', run: () => saveFileToCharacterGallery({ characterId: w.characterId, linkId: w.otherPicture, repos: repos() } as never) },
  'a main portrait': { store: 'vault', outcome: 'refused', run: () => writeCharacterAvatarToVault({ characterId: w.characterId, kind: 'main', ...upload() }) },
  'a caption': {
    store: 'shelf', outcome: 'refused',
    run: async () => writeCaption((await captionTargetOf((await repos().docMountFileLinks.findByIdWithContent(w.shelfPicture))!, repos()))!, `A lamp ${counter}`, repos()),
  },
  'the tags of an upload that holds the same bytes': {
    store: 'shelf', outcome: 'refused',
    run: async () => replaceStoredFile(w.shelfPicture, {
      filename: 'lamp.png', contentType: 'image/png', category: 'IMAGE', addSubjects: [w.chatId], addTags: [w.characterId],
      content: (await repos().docMountBlobs.readDataByFileId((await repos().docMountFileLinks.findByIdWithContent(w.shelfPicture))!.fileId))!,
    } as never),
  },
  'the archive of a character': { store: 'vault', outcome: 'refused', run: () => archiveCharacter(SINGLE_USER_ID, w.characterId) },

  // ── a character's tools ──
  'send_mail': {
    store: 'vault', outcome: /could not be delivered/,
    run: async () => executeSendMailTool({ character: (await repos().characters.findByIdRaw(w.characterId))!.name, message: 'The tide is out.' } as never, {
      userId: SINGLE_USER_ID, chatId: w.chatId, characterId: w.senderId,
    } as never),
  },
  'the state tool, project': { store: 'projectStore', outcome: /cannot be changed right now/, run: () => stateTool('project') },
  'the state tool, General': { store: 'general', outcome: /cannot be changed right now/, run: () => stateTool('general') },

  // ── Quilltap's own records ──
  'a letter': {
    store: 'vault', outcome: 'refused',
    run: () => deliverLetter({ recipientVaultId: w.vault, fromName: 'Barnaby', fromCharacterId: w.senderId, sentAt: '2026-01-01T00:00:00.000Z', body: 'Hello.', inReplyTo: null } as never),
  },
  'the mark that a letter was announced': {
    store: 'vault', outcome: 'skipped',
    before: async () => { made = (await deliverLetter({ recipientVaultId: w.vault, fromName: 'Barnaby', fromCharacterId: w.senderId, sentAt: '2026-01-01T00:00:00.000Z', body: 'Hello.', inReplyTo: null } as never)).path; },
    run: () => markAlerted(w.vault, made),
  },
  'a portrait of the avatar history': { store: 'vault', outcome: 'refused', run: () => writeCharacterAvatarToVault({ characterId: w.characterId, kind: 'history', ...upload(), ...(generated() as object) }) },
  'a generated picture': { store: 'lantern', outcome: 'refused', run: () => writeLanternBackgroundToMountStore(upload({ subfolder: 'generated' }) as never) },
  'the copy of a chat summary': { store: 'vault', outcome: 'skipped', run: () => writeConversationSummaryToVaults(summary()) },
  'the copy of the Commonplace digests': {
    store: 'vault', outcome: 'skipped',
    run: () => writeCommonplaceDigestsToVault({
      holderCharacterId: w.characterId, updatedAt: '2026-01-02T00:00:00.000Z',
      files: [{ subjectCharacterId: w.senderId, subjectName: 'Barnaby', digests: [{ id: 'd1', summary: `Barnaby writes ${counter}.`, content: 'He writes.', occurredAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z' }] }],
    } as never),
  },
};

describe.each([
  ['switched off', { enabled: false }],
  ['being converted', { conversionStatus: 'converting' }],
] as const)('a store that is %s', (_how, shut) => {
  it.each(Object.entries(WRITERS))('is not changed by %s; switched on, it is', async (_name, writer) => {
    await writer.before?.();
    const store = w[writer.store];
    const row = await repos().characters.findByIdRaw(w.characterId);
    await setStore(store, shut);
    const before = contentsOf(store);
    try {
      let refusal: unknown;
      const answer = await writer.run().catch((error: unknown) => { refusal = error; });
      expect(contentsOf(store)).toBe(before);
      if (writer.outcome === 'refused') {
        expect(refusal).toMatchObject({ message: expect.stringContaining((await repos().docMountPoints.findById(store))!.name) });
        expect(isStoreShut(refusal)).toBe(true);
      } else {
        expect(refusal).toBeUndefined();
      }
      if (writer.outcome instanceof RegExp) {
        const said = JSON.stringify(answer);
        expect(said).toMatch(writer.outcome);
        expect(said).toContain('"success":false');
        expect(said).not.toContain((await repos().docMountPoints.findById(store))!.name);
      }
      // A row beside the store does not go ahead of it.
      expect(await repos().characters.findByIdRaw(w.characterId)).toEqual(row);
    } finally {
      await setStore(store, { enabled: true, conversionStatus: 'idle' });
    }
    await writer.run();
    expect(contentsOf(store)).not.toBe(before);
  });
});

describe('a hard link between two database stores', () => {
  const twins = async () => {
    await linkFile({ sourceMountPointId: w.shelf, sourcePath: 'notes/tides.md', destMountPointId: w.other, destPath: 'tides.md' });
  };

  it.each([['switched off', { enabled: false }], ['being converted', { conversionStatus: 'deconverting' }]] as const)(
    'a save in one store is refused while the other is %s, and changes neither', async (_how, shut) => {
      await twins();
      await setStore(w.other, shut);
      const before = [contentsOf(w.shelf), contentsOf(w.other)];
      const refusal = await writeDatabaseDocument(w.shelf, 'notes/tides.md', 'New tides.').then(() => null, (error: unknown) => error as Error & { forCharacter?: string });
      expect(isStoreShut(refusal)).toBe(true);
      expect(refusal!.message).toContain('Annex');
      expect(refusal!.forCharacter).not.toContain('Annex');
      expect([contentsOf(w.shelf), contentsOf(w.other)]).toEqual(before);

      await setStore(w.other, { enabled: true, conversionStatus: 'idle' });
      await writeDatabaseDocument(w.shelf, 'notes/tides.md', 'New tides.');
      expect((await readDatabaseDocument(w.other, 'tides.md')).content).toBe('New tides.');
    });

  it('a save of the same bytes passes, and so does the delete of the name in the open store', async () => {
    await twins();
    const same = (await readDatabaseDocument(w.shelf, 'notes/tides.md')).content;
    await setStore(w.other, { enabled: false });
    const before = contentsOf(w.other);
    await writeDatabaseDocument(w.shelf, 'notes/tides.md', same);
    expect(contentsOf(w.other)).toBe(before);
    await deleteDatabaseDocument(w.shelf, 'notes/tides.md');
    expect(JSON.parse(contentsOf(w.other)).texts).toEqual(JSON.parse(before).texts);
    expect((await readDatabaseDocument(w.other, 'tides.md')).content).toBe(same);
  });
});

describe('Scan and Re-chunk', () => {
  it('are refused for a store that is switched off, and run once it is on', async () => {
    await setStore(w.shelf, { enabled: false });
    const mount = (await repos().docMountPoints.findById(w.shelf))!;
    const before = contentsOf(w.shelf);
    await expect(scanStore(w.shelf)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(reindexLinks(mount, { force: true })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(contentsOf(w.shelf)).toBe(before);
    await setStore(w.shelf, { enabled: true });
    expect((await reindexLinks((await repos().docMountPoints.findById(w.shelf))!, { force: true })).failed).toBe(0);
  });
});

describe('what a store that is switched off still gives', () => {
  it('a character\'s fields, a project\'s instructions and General\'s state are read as ever', async () => {
    await writeGeneralState({ bell: 'rung' });
    for (const store of [w.vault, w.projectStore, w.general]) await setStore(store, { enabled: false });
    try {
      expect((await repos().characters.findById(w.characterId))!.description).toBe('Keeps the lamp.');
      expect((await repos().projects.findById(w.projectId))!.state).toEqual({ tide: 1 });
      const { readGeneralState } = await import('@/lib/mount-index/general-state');
      expect(await readGeneralState()).toEqual({ bell: 'rung' });
      // A change of the row alone needs no store.
      await repos().characters.update(w.characterId, { isFavorite: true } as never);
      expect((await repos().characters.findById(w.characterId))!.isFavorite).toBe(true);
    } finally {
      for (const store of [w.vault, w.projectStore, w.general]) await setStore(store, { enabled: true });
    }
  });
});
