/**
 * Which pictures a character's delete takes (refactor 5.1, S11.P1; issues 1310
 * and 1311): its own portraits and the ones made in the chats that go with it.
 * What another chat, character or project uses is in
 * cascade-delete-pictures.integration.test.ts too, through the routes.
 *
 * A real instance and the real writers; only the vision model is a stand-in.
 */

jest.unmock('@/lib/file-storage/manager');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/file-storage/lantern-store-bridge');
jest.unmock('@/lib/files/tag-inheritance');
// Started and not waited for by a write, and they would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/photos/auto-describe-attachment', () => ({
  autoDescribeChatImageAttachment: jest.fn(async () => ({ linksUpdated: 0, description: null })),
}));
// An ES module the continuation's imports reach, which this suite cannot load.
jest.mock('fontkit', () => ({}));

import '../../helpers/real-instance-mocks';
import { randomBytes, randomUUID } from 'crypto';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { executeCascadeDelete, getCascadeDeletePreview } from '@/lib/cascade-delete';
import { applyChatContinuation } from '@/lib/chat/apply-chat-continuation';
import { EMPTY_DISGUISE_LEDGER } from '@/lib/disguises/ledger';
import { uploadChatFile } from '@/lib/chat-files';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { countIndexedChatMessages, rebuildChatMessageFtsIndex } from '@/lib/database/backends/sqlite/chat-message-fts';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { writeCharacterAvatarToVault } from '@/lib/file-storage/character-vault-bridge';
import { writeLanternBackgroundToMountStore } from '@/lib/file-storage/lantern-store-bridge';
import { writeUserUploadToMountStore } from '@/lib/file-storage/user-uploads-bridge';
import { linkMetaForGenerated } from '@/lib/files/generated-file-row';
import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import { uploadImage } from '@/lib/images';
import { importFiles } from '@/lib/import/quilltap-import/import-files';
import { createIdMappingState } from '@/lib/import/quilltap-import/types';
import { moveFile } from '@/lib/mount-index/file-ops';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { deleteStoredFile } from '@/lib/files/delete-stored-file';
import { buildMountBlobUrl } from '@/lib/files/mount-file-url';
import { readStoredFileBytes } from '@/lib/files/stored-file-ref';
import { getRepositories } from '@/lib/repositories/factory';
import { postLibrarianAttachAnnouncement } from '@/lib/services/librarian-notifications/writer';
import { startupState } from '@/lib/startup/startup-state';
import { DELETE as DELETE_CHARACTER, GET as GET_CHARACTER } from '@/server/routes/v1/characters/[id]/route';

jest.setTimeout(120_000);

const repos = () => getRepositories();
const AT = '2026-12-01T10:00:00.000Z';

let instance: RealInstance;
/** The character that is deleted, its vault, and a chat held with nobody else. */
let hesper: string;
let vault: string;
let chat: string;

const png = () => sharp(randomBytes(16 * 16 * 3), { raw: { width: 16, height: 16, channels: 3 } }).png().toBuffer();
const fileOf = (data: Buffer, name = 'pressed-fern.png', type = 'image/png') => new File([new Uint8Array(data)], name, { type });

const makeCharacter = async (name: string) => (await repos().characters.create({ name } as never)).id;
const vaultOf = async (id: string) => (await repos().characters.findByIdRaw(id))!.characterDocumentMountPointId!;
const seat = (characterId: string) => ({
  id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', displayOrder: 0, isActive: true, createdAt: AT, updatedAt: AT,
});
const makeChat = async (characterIds: string[], more: Record<string, unknown> = {}) =>
  (await repos().chats.create({ userId: SINGLE_USER_ID, title: 'Under Glass', participants: characterIds.map(seat), tags: [], ...more } as never)).id;
const makeProject = async () => (await repos().projects.create({ name: `Herbarium ${randomUUID()}` } as never)).id;
/** A line whose attachments name these files; with `fileForLine`, each is filed for the line as a send does. */
const say = async (chatId: string, attachments: string[], fileForLine = true) => {
  const id = randomUUID();
  await repos().chats.addMessage(chatId, { id, type: 'message', role: 'USER', content: 'See here.', attachments, createdAt: AT } as never);
  if (fileForLine) for (const linkId of attachments) await repos().docMountLinkMeta.addSubject(linkId, id);
  return id;
};

const uploadInComposer = async (chatId: string, data?: Buffer) =>
  (await uploadChatFile(fileOf(data ?? await png()), chatId, SINGLE_USER_ID) as { id: string }).id;
const generateIn = async (linkedTo: string[]) => (await writeLanternBackgroundToMountStore({
  filename: 'plate.png', content: await png(), contentType: 'image/png', subfolder: 'tool', ...linkMetaForGenerated({ linkedTo }),
})).linkId;
const portraitInVault = async (characterId: string, linkedTo: string[]) => (await writeCharacterAvatarToVault({
  characterId, kind: 'history', filename: 'portrait.png', content: await png(), contentType: 'image/png', ...linkMetaForGenerated({ linkedTo }),
})).linkId;
/** A picture put in Quilltap Uploads on the Files page. */
const libraryPicture = async (data?: Buffer) => (await writeUserUploadToMountStore({
  filename: 'fern.png', content: data ?? await png(), contentType: 'image/png', subfolder: 'uploads',
  ...linkMetaFromFileRow({ source: 'UPLOADED', category: 'IMAGE', linkedTo: [], tags: [] }),
})).linkId;
const makeStore = async () => (await repos().docMountPoints.create({
  name: `Herbarium ${randomUUID()}`, basePath: '', mountType: 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true, lastScannedAt: null, scanStatus: 'idle', lastScanError: null,
  conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;
const putInStore = async (mountPointId: string, relativePath: string, data: Buffer, type: string) =>
  (await storeMountFile({ mountPointId, relativePath, data, originalMimeType: type, originalFileName: relativePath.split('/').pop()! } as never) as { linkId: string }).linkId;
/** A picture kept in Hesper's photo album, which is the person's or the character's keepsake. */
const albumPicture = async () => putInStore(vault, `photos/${randomUUID()}.webp`, await png(), 'image/png');

const linkOf = async (linkId: string) => (await repos().docMountFileLinks.findByIdWithContent(linkId))!;
const isThere = async (linkId: string) => !!(await repos().docMountFileLinks.findByIdWithContent(linkId));
const listed = async () => {
  const preview = (await getCascadeDeletePreview(hesper))!;
  return [...preview.exclusiveCharacterImages, ...preview.exclusiveChatImages].map((image) => image.linkId).sort();
};
const deleteWith = (images = true, chats = true) =>
  executeCascadeDelete(hesper, { deleteExclusiveChats: chats, deleteExclusiveImages: images });
/** What the preview offered and what a delete of everything left, under the names given. */
async function outcome(pictures: Record<string, string>) {
  const offered = await listed();
  const result = await deleteWith();
  const names = Object.keys(pictures);
  const there = await Promise.all(names.map((name) => isThere(pictures[name])));
  return {
    offered: names.filter((name) => offered.includes(pictures[name])),
    gone: names.filter((_, n) => !there[n]),
    offeredCount: offered.length,
    deletedImages: result.deletedImages,
    success: result.success,
  };
}
/** Neither offered nor taken, when the character goes with its chats and images. */
const expectKept = async (pictures: Record<string, string>) =>
  expect(await outcome(pictures)).toEqual({ offered: [], gone: [], offeredCount: 0, deletedImages: 0, success: true });
/** All offered and taken, and nothing beside them. */
const expectTaken = async (pictures: Record<string, string>) => {
  const all = Object.keys(pictures);
  expect(await outcome(pictures)).toEqual({ offered: all, gone: all, offeredCount: all.length, deletedImages: all.length, success: true });
};
/** The preview says why, a delete that asks for the images is refused whole, and one that does not goes ahead. */
async function expectRefused(pictures: Record<string, string>, why: string) {
  const preview = (await getCascadeDeletePreview(hesper))!;
  expect([...preview.exclusiveCharacterImages, ...preview.exclusiveChatImages]).toEqual([]);
  expect(preview.imagesUnchecked).toContain(why);
  await expect(deleteWith()).rejects.toMatchObject({ name: 'CascadeImagesUncheckedError', message: expect.stringContaining(why) });
  expect([characterRowIsThere(), !!(await repos().chats.findById(chat))]).toEqual([true, true]);
  expect(await deleteWith(false)).toMatchObject({ success: true, deletedChats: 1, deletedImages: 0 });
  for (const linkId of Object.values(pictures)) expect(await isThere(linkId)).toBe(true);
}
const ask = async (route: typeof GET_CHARACTER | typeof DELETE_CHARACTER, method: string, query = '') => {
  const response = await route(new Request(`http://localhost:3000/api/v1/characters/${hesper}${query}`, { method }), { params: Promise.resolve({ id: hesper }) } as never);
  return { status: response.status, body: await response.json() as Record<string, unknown> };
};
/** One read of a repository fails as it does when its table cannot be read; every other read of the table works. */
function failWith(table: string, repository: () => object, method: string) {
  const target = repository() as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const real = target[method].bind(target);
  jest.spyOn(target, method).mockImplementation(async (...args: unknown[]) => {
    const mend = instance.breakTable(table);
    try {
      return await real(...args);
    } finally {
      mend();
    }
  });
}
/**
 * Do something when the delete door has read the links of its batch and has not
 * asked yet what uses them. That is the first read of links after the check
 * before the batch is over, whose last question is which characters use them.
 */
function whenTheDoorHasReadItsLinks(act: () => Promise<unknown>) {
  const { characters, docMountFileLinks } = repos();
  let at: 'before' | 'checking' | 'checked' | 'done' = 'before';
  const drop = characters.delete.bind(characters);
  jest.spyOn(characters, 'delete').mockImplementationOnce(async (id: string) => {
    at = 'checking';
    return drop(id);
  });
  const users = characters.findPictureUsers.bind(characters);
  jest.spyOn(characters, 'findPictureUsers').mockImplementation(async (ids) => {
    if (at === 'checking') at = 'checked';
    return users(ids);
  });
  const read = docMountFileLinks.findByIdsWithContentOrThrow.bind(docMountFileLinks);
  jest.spyOn(docMountFileLinks, 'findByIdsWithContentOrThrow').mockImplementation(async (ids) => {
    const links = await read(ids);
    if (at === 'checked') {
      at = 'done';
      await act();
    }
    return links;
  });
  return () => at === 'done';
}
const damagePortraits = (characterId: string, stored: string) =>
  getRawDatabase()!.prepare('UPDATE characters SET avatarOverrides = ? WHERE id = ?').run(stored, characterId);
const setChatPortraitsRaw = (chatId: string, stored: string) =>
  getRawDatabase()!.prepare('UPDATE chats SET characterAvatars = ? WHERE id = ?').run(stored, chatId);
const characterRowIsThere = () => !!getRawDatabase()!.prepare('SELECT 1 FROM characters WHERE id = ?').get(hesper);

beforeAll(async () => {
  instance = await startRealInstance('cascade-delete-own-pictures');
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
}, 240_000);
afterAll(async () => { await instance?.stop(); });
beforeEach(async () => {
  hesper = await makeCharacter('Hesper');
  vault = await vaultOf(hesper);
  chat = await makeChat([hesper]);
});
afterEach(() => {
  jest.restoreAllMocks();
  // Nothing a case damaged may protect or endanger the next one's pictures.
  getRawDatabase()!.exec('DELETE FROM characters; DELETE FROM chats; DELETE FROM projects;');
});

describe('pictures that others use stay', () => {
  it('a portrait another character shares, though that one\'s vault cannot be read', async () => {
    const shared = await portraitInVault(hesper, [hesper]);
    const tobiah = await makeCharacter('Tobiah');
    await repos().characters.update(hesper, { defaultImageId: shared });
    await repos().characters.update(tobiah, { defaultImageId: shared });
    getRawDatabase()!.prepare('UPDATE characters SET characterDocumentMountPointId = NULL WHERE id = ?').run(tobiah);
    await expectKept({ shared });
  });

  it('a picture made here that a line of another chat names', async () => {
    const upload = await uploadInComposer(chat);
    await say(chat, [upload], false);
    await say(await makeChat([]), [upload], false);
    await expectKept({ upload });
  });

  it('a portrait that a line of another chat names', async () => {
    const portrait = await portraitInVault(hesper, [hesper]);
    await repos().characters.update(hesper, { defaultImageId: portrait });
    await say(await makeChat([]), [portrait], false);
    await expectKept({ portrait });
  });

  it('a picture another chat shows as its backdrop or as a portrait', async () => {
    const [backdrop, portrait] = [await uploadInComposer(chat), await uploadInComposer(chat)];
    await say(chat, [backdrop, portrait], false);
    await makeChat([], { storyBackgroundImageId: backdrop });
    await makeChat([], { characterAvatars: { [randomUUID()]: { imageId: portrait, generatedAt: AT } } });
    await expectKept({ backdrop, portrait });
  });
});

describe('a file that was only attached stays (#1310)', () => {
  it('a document of a store', async () => {
    const document = await putInStore(await makeStore(), 'chapters/one.md', Buffer.from('# One\n'), 'text/markdown');
    await say(chat, [document], false);
    await expectKept({ document });
  });

  it('an album picture', async () => {
    const album = await albumPicture();
    await say(chat, [album], false);
    await expectKept({ album });
  });

  it('a Library picture', async () => {
    const library = await libraryPicture();
    await say(chat, [library], false);
    await expectKept({ library });
  });

  it('a store\'s picture attached with "Attach file from library", by the Librarian\'s own line', async () => {
    const store = await makeStore();
    const picture = await putInStore(store, 'plates/fern.webp', await png(), 'image/png');
    const line = await postLibrarianAttachAnnouncement({
      chatId: chat, displayTitle: 'fern.webp', filePath: 'plates/fern.webp', mountPoint: 'Herbarium', mountFileId: picture, mimeType: 'image/webp', description: 'A fern.',
    });
    expect(line?.attachments).toEqual([picture]);
    await expectKept({ picture });
  });

  it('a document, an album picture and a Library picture, filed for the line that carries them, as show_image files one', async () => {
    const document = await putInStore(await makeStore(), 'chapters/one.md', Buffer.from('# One\n'), 'text/markdown');
    const [album, library] = [await albumPicture(), await libraryPicture()];
    await say(chat, [document, album, library]);
    await expectKept({ document, album, library });
  });

  it('a Library picture whose bytes are uploaded into the composer again, which reuses it, before the line files it', async () => {
    const data = await png();
    const library = await libraryPicture(data);
    expect(await uploadInComposer(chat, data)).toBe(library);
    await say(chat, [library], false);
    await expectKept({ library });
  });

  it('the same, sent (filed for the chat and its line)', async () => {
    const data = await png();
    const library = await libraryPicture(data);
    expect(await uploadInComposer(chat, data)).toBe(library);
    await say(chat, [library]);
    await expectKept({ library });
  });

  it('Library pictures and generated keepsakes that 4.18 filed for the chat and its line when the composer reused them', async () => {
    const inFolder = async (place: { subfolder: 'images' | 'uploads'; folder?: string }, meta: object) => (await writeUserUploadToMountStore({
      filename: 'fern.png', content: await png(), contentType: 'image/png', ...place, ...meta,
    })).linkId;
    const uploaded = linkMetaFromFileRow({ source: 'UPLOADED', category: 'IMAGE', linkedTo: [], tags: [] })!;
    const pictures = {
      uploads: await inFolder({ subfolder: 'uploads' }, uploaded),
      images: await inFolder({ subfolder: 'images' }, uploaded),
      ferns: await inFolder({ subfolder: 'uploads', folder: 'Ferns/2026' }, uploaded),
      generated: await inFolder({ subfolder: 'uploads', folder: 'Mine' }, linkMetaForGenerated({ linkedTo: [] })),
    };
    for (const linkId of Object.values(pictures)) await repos().docMountLinkMeta.addSubject(linkId, chat);
    await say(chat, Object.values(pictures));
    await expectKept(pictures);
  });

  it('a picture the person uploads by hand that the chat already has: the person\'s own survives the chat', async () => {
    const data = await png();
    const own = await uploadInComposer(chat, data);
    await say(chat, [own], false);
    const mine = (await uploadImage(fileOf(data), SINGLE_USER_ID)).id;
    await deleteWith();
    expect({ reused: mine === own, mine: await isThere(mine) }).toEqual({ reused: false, mine: true });
  });

  it('KNOWN GAP: a WebP that was generated in the chat, uploaded again by hand and used nowhere, is answered with the chat\'s own file and goes with it', async () => {
    const webp = await sharp(await png()).webp({ lossless: true }).toBuffer();
    const own = (await writeLanternBackgroundToMountStore({
      filename: 'plate.webp', content: webp, contentType: 'image/webp', subfolder: 'tool', ...linkMetaForGenerated({ linkedTo: [chat] }),
    })).linkId;
    const mine = (await uploadImage(fileOf(webp, 'fern.webp', 'image/webp'), SINGLE_USER_ID)).id;
    await deleteWith();
    expect({ reused: mine === own, mine: await isThere(mine) }).toEqual({ reused: true, mine: false });
  });

  it('the same picture uploaded by hand for another character survives', async () => {
    const data = await png();
    const own = await uploadInComposer(chat, data);
    await say(chat, [own], false);
    const mine = (await uploadImage(fileOf(data), SINGLE_USER_ID, [await makeCharacter('Tobiah')])).id;
    await deleteWith();
    expect(await isThere(mine)).toBe(true);
  });

  it.each(['skip', 'overwrite'] as const)('a Library picture that an import with "%s" files for an imported chat', async (conflictStrategy) => {
    const library = await libraryPicture();
    const link = await linkOf(library);
    const bytes = (await readStoredFileBytes(link))!.bytes;
    const record = {
      id: conflictStrategy === 'overwrite' ? library : randomUUID(), fileName: 'fern.webp', originalFileName: 'fern.png',
      mimeType: 'image/webp', originalMimeType: 'image/png', fileType: 'blob', sha256: link.sha256, size: bytes.length, description: '',
      folder: 'chat', storeKind: 'uploads', projectId: null, meta: { category: 'IMAGE', source: 'UPLOADED', tags: [] },
      subjects: [chat], createdAt: AT, updatedAt: AT, dataBase64: bytes.toString('base64'),
    };
    await importFiles([], { conflictStrategy } as never, repos(), createIdMappingState(), [], [record as never]);
    expect((await repos().docMountLinkMeta.findSubjectsByLinkIds([library])).get(library)).toEqual([chat]);
    await say(chat, [library], false);
    await expectKept({ library });
  });
});

describe('the chats\' own pictures go with them (#1311)', () => {
  it('an uploaded picture, filed for the chat and for the line that carries it', async () => {
    const upload = await uploadInComposer(chat);
    await say(chat, [upload]);
    await expectTaken({ upload });
  });

  it('a generated picture, filed for the chat and for the line that carries it', async () => {
    const generated = await generateIn([chat]);
    await say(chat, [generated]);
    await expectTaken({ generated });
  });

  it('a generated picture filed for the chat and not for its line', async () => {
    const generated = await generateIn([chat]);
    await say(chat, [generated], false);
    await expectTaken({ generated });
  });

  it('a backdrop and a chat portrait, which no line names, filed for the chat and the character as the image jobs do', async () => {
    const backdrop = await generateIn([chat, hesper]);
    const portrait = await portraitInVault(hesper, [chat, hesper]);
    await repos().chats.update(chat, {
      storyBackgroundImageId: backdrop,
      characterAvatars: { [hesper]: { imageId: portrait, generatedAt: AT } },
    } as never);
    await expectTaken({ backdrop, portrait });
  });

  it('a backdrop filed for the chat alone', async () => {
    const backdrop = await generateIn([chat]);
    await repos().chats.update(chat, { storyBackgroundImageId: backdrop } as never);
    await expectTaken({ backdrop });
  });
});

describe('the rule and its neighbours', () => {
  it('a portrait goes without the chats, and a chat\'s picture only with them', async () => {
    const portrait = await portraitInVault(hesper, [hesper]);
    await repos().characters.update(hesper, { defaultImageId: portrait });
    const upload = await uploadInComposer(chat);
    await say(chat, [upload], false);
    const preview = (await getCascadeDeletePreview(hesper))!;
    expect(preview.exclusiveCharacterImages.map((p) => p.linkId)).toEqual([portrait]);
    expect(preview.exclusiveChatImages.map((p) => p.linkId)).toEqual([upload]);
    expect(await deleteWith(true, false)).toMatchObject({ success: true, deletedChats: 0, deletedImages: 1 });
    expect([await isThere(portrait), await isThere(upload)]).toEqual([false, true]);
  });

  it.each(['main', 'history'] as const)('a portrait stored with no meta, as a starter\'s or an imported card\'s is (%s), goes', async (kind) => {
    const portrait = (await writeCharacterAvatarToVault({ characterId: hesper, kind, filename: 'portrait.png', content: await png(), contentType: 'image/png' })).linkId;
    await repos().characters.update(hesper, { defaultImageId: portrait });
    await expectTaken({ portrait });
  });

  it('a portrait that was moved to another folder of the vault stays', async () => {
    const portrait = await portraitInVault(hesper, [hesper]);
    await repos().characters.update(hesper, { defaultImageId: portrait });
    await moveFile({ sourceMountPointId: vault, sourcePath: (await linkOf(portrait)).relativePath, destMountPointId: vault, destPath: 'keepsakes/portrait.webp' });
    await expectKept({ portrait });
  });

  it('a picture generated in the chat that was moved out of the vault\'s portraits stays', async () => {
    const made = await portraitInVault(hesper, [chat, hesper]);
    await moveFile({ sourceMountPointId: vault, sourcePath: (await linkOf(made)).relativePath, destMountPointId: vault, destPath: 'keepsakes/made.webp' });
    await expectKept({ made });
  });

  it('a portrait made in a chat that is kept stays with that chat, worn or not', async () => {
    const portrait = await portraitInVault(hesper, [await makeChat([hesper, await makeCharacter('Tobiah')]), hesper]);
    await repos().characters.update(hesper, { defaultImageId: portrait });
    await expectKept({ portrait });
  });

  it('a chat portrait, bound as the avatar job binds it, is counted with its chat', async () => {
    const portrait = await portraitInVault(hesper, [chat, hesper]);
    await repos().characters.update(hesper, { avatarOverrides: [{ chatId: chat, imageId: portrait }] } as never);
    await repos().chats.update(chat, { characterAvatars: { [hesper]: { imageId: portrait, generatedAt: AT } } } as never);
    const preview = (await getCascadeDeletePreview(hesper))!;
    expect(preview.exclusiveCharacterImages).toEqual([]);
    expect(preview.exclusiveChatImages.map((p) => p.linkId)).toEqual([portrait]);
  });

  it('a picture stays when another owner has it: a project, a chat with others, an id nothing knows, a project\'s store', async () => {
    const project = await makeProject();
    const background = await generateIn([chat]);
    await repos().projects.update(project, { storyBackgroundImageId: background } as never);
    const shared = await generateIn([chat, await makeChat([hesper, await makeCharacter('Tobiah')])]);
    const unknown = await generateIn([chat, randomUUID()]);
    await say(chat, [background, shared, unknown], false);
    await expectKept({ background, shared, unknown });
  });

  it('a picture in a project\'s own store that is filed for the chat stays', async () => {
    const project = await makeProject();
    const inProject = await putInStore((await repos().projects.findByIdRaw(project))!.officialMountPointId!, 'chat/fern.webp', await png(), 'image/png');
    await repos().docMountLinkMeta.upsertLinkMeta(inProject, { meta: linkMetaForGenerated({ linkedTo: [] }).meta });
    await repos().docMountLinkMeta.addSubject(inProject, chat);
    await say(chat, [inProject], false);
    await expectKept({ inProject });
  });

  it('a subject read that fails: nothing is offered and no picture goes', async () => {
    const upload = await uploadInComposer(chat);
    await say(chat, [upload], false);
    const mend = instance.breakTable('doc_mount_link_subjects');
    let offered: string[];
    let result: Awaited<ReturnType<typeof deleteWith>> | undefined;
    try {
      offered = await listed();
      result = await deleteWith().catch(() => undefined);
    } finally {
      mend();
    }
    expect(offered).toEqual([]);
    expect(result?.deletedImages ?? 0).toBe(0);
    expect(await isThere(upload)).toBe(true);
  });

  it('a delete with images that cannot be checked is refused whole, with nothing deleted', async () => {
    const upload = await uploadInComposer(chat);
    await say(chat, [upload], false);
    damagePortraits(await makeCharacter('Tobiah'), '[{"imageId":');
    const refused = await ask(DELETE_CHARACTER, 'DELETE', '?cascadeChats=true&cascadeImages=true');
    expect({ status: refused.status, character: characterRowIsThere(), chat: !!(await repos().chats.findById(chat)), upload: await isThere(upload) })
      .toEqual({ status: 409, character: true, chat: true, upload: true });
  });

  it('the preview says why the images could not be checked', async () => {
    damagePortraits(await makeCharacter('Tobiah'), '[{"imageId":');
    await say(chat, [await uploadInComposer(chat)], false);
    expect((await ask(GET_CHARACTER, 'GET', '?action=cascade-preview')).body.imagesUnchecked).toEqual(expect.stringContaining('"Tobiah"'));
  });

  it('another character\'s damaged list of portraits: no picture goes', async () => {
    const upload = await uploadInComposer(chat);
    await say(chat, [upload], false);
    damagePortraits(await makeCharacter('Tobiah'), `[{"imageId":"${upload}`);
    await expectRefused({ upload }, 'the list of chat avatars of "Tobiah" is damaged');
  });

  it.each(['[{"imageId":', '{}', '"abc"'])('the deleted character\'s own damaged list (%s): the preview answers and it can go without its images', async (stored) => {
    damagePortraits(hesper, stored);
    const preview = await ask(GET_CHARACTER, 'GET', '?action=cascade-preview');
    expect(preview).toMatchObject({ status: 200, body: { characterName: 'Hesper', exclusiveCharacterImageCount: 0 } });
    expect(await ask(DELETE_CHARACTER, 'DELETE', '?cascadeChats=true')).toMatchObject({ status: 200, body: { deletedChats: 1, deletedImages: 0 } });
    expect([characterRowIsThere(), !!(await repos().chats.findById(chat))]).toEqual([false, false]);
  });

  it('a list with an entry of the wrong form can be read: the character\'s portrait still goes', async () => {
    const portrait = await portraitInVault(hesper, [hesper]);
    await repos().characters.update(hesper, { defaultImageId: portrait });
    damagePortraits(hesper, '[{"imageId":"x"}, null]');
    await expectTaken({ portrait });
  });

  it('a character that is not there is a 404 for both routes, and one whose vault cannot be read has a preview', async () => {
    const properties = (await repos().docMountFileLinks.findByMountPointId(vault)).find((link) => link.relativePath === 'properties.json')!;
    await repos().docMountFileLinks.delete(properties.id);
    await expect(repos().characters.findById(hesper)).rejects.toThrow();
    expect((await ask(GET_CHARACTER, 'GET', '?action=cascade-preview')).status).toBe(200);
    getRawDatabase()!.prepare('DELETE FROM characters WHERE id = ?').run(hesper);
    expect((await ask(GET_CHARACTER, 'GET', '?action=cascade-preview')).status).toBe(404);
    expect((await ask(DELETE_CHARACTER, 'DELETE')).status).toBe(404);
  });

  it('a store whose disk does not answer: none of its pictures is offered', async () => {
    const portrait = await portraitInVault(hesper, [hesper]);
    await repos().characters.update(hesper, { defaultImageId: portrait });
    getRawMountIndexDatabase()!.prepare('UPDATE doc_mount_points SET mountType = ?, basePath = ? WHERE id = ?').run('filesystem', `/nowhere/${randomUUID()}`, vault);
    expect(await listed()).toEqual([]);
  });

  it('asks again before the files go: one another chat took up and one filed for something else stay', async () => {
    const [taken, filed, free] = [await uploadInComposer(chat), await uploadInComposer(chat), await uploadInComposer(chat)];
    await say(chat, [taken, filed, free], false);
    const elsewhere = await makeChat([]);
    const drop = repos().characters.delete.bind(repos().characters);
    jest.spyOn(repos().characters, 'delete').mockImplementationOnce(async (id: string) => {
      await say(elsewhere, [taken], false);
      await repos().docMountLinkMeta.addSubject(filed, randomUUID());
      return drop(id);
    });
    expect(await deleteWith()).toMatchObject({ deletedImages: 1 });
    expect([await isThere(taken), await isThere(filed), await isThere(free)]).toEqual([true, true, false]);
  });

  it('asks again before the files go: one moved into an album meanwhile stays', async () => {
    const moved = await uploadInComposer(chat);
    await say(chat, [moved], false);
    const drop = repos().characters.delete.bind(repos().characters);
    jest.spyOn(repos().characters, 'delete').mockImplementationOnce(async (id: string) => {
      const { mountPointId, relativePath } = await linkOf(moved);
      await moveFile({ sourceMountPointId: mountPointId, sourcePath: relativePath, destMountPointId: mountPointId, destPath: 'photos/kept.webp' });
      return drop(id);
    });
    await deleteWith();
    expect(await isThere(moved)).toBe(true);
  });

  it('one moved into an album while the door reads its uses stays', async () => {
    const moved = await uploadInComposer(chat);
    const destPath = `photos/${randomUUID()}.webp`;
    const link = await linkOf(moved);
    const happened = whenTheDoorHasReadItsLinks(() =>
      moveFile({ sourceMountPointId: link.mountPointId, sourcePath: link.relativePath, destMountPointId: link.mountPointId, destPath }));
    expect(await deleteWith()).toMatchObject({ success: true, deletedImages: 0, keptImages: 1 });
    expect(happened()).toBe(true);
    expect((await linkOf(moved)).relativePath).toBe(destPath);
  });

  it('one that a kept chat or a project shows meanwhile stays, and the answer counts it', async () => {
    const [backdrop, background, free] = [await uploadInComposer(chat), await uploadInComposer(chat), await uploadInComposer(chat)];
    const project = await makeProject();
    const drop = repos().characters.delete.bind(repos().characters);
    jest.spyOn(repos().characters, 'delete').mockImplementationOnce(async (id: string) => {
      await makeChat([], { storyBackgroundImageId: backdrop });
      await repos().projects.update(project, { staticBackgroundImageId: background } as never);
      return drop(id);
    });
    expect(await deleteWith()).toMatchObject({ success: true, deletedImages: 1, keptImages: 2, imagesUnchecked: null });
    expect([await isThere(backdrop), await isThere(background), await isThere(free)]).toEqual([true, true, false]);
  });

  it('when they cannot be asked about again, the character is gone and the answer says that the images were kept, and why', async () => {
    const upload = await uploadInComposer(chat);
    let mend = () => {};
    const drop = repos().characters.delete.bind(repos().characters);
    jest.spyOn(repos().characters, 'delete').mockImplementationOnce(async (id: string) => {
      const gone = await drop(id);
      mend = instance.breakTable('doc_mount_link_subjects');
      return gone;
    });
    try {
      expect(await ask(DELETE_CHARACTER, 'DELETE', '?cascadeChats=true&cascadeImages=true')).toEqual({
        status: 200,
        body: { success: true, deletedChats: 1, deletedImages: 0, deletedMemories: 0, keptImages: 1, imagesUnchecked: 'Quilltap could not read what else uses them' },
      });
    } finally {
      mend();
    }
    expect([characterRowIsThere(), await isThere(upload)]).toEqual([false, true]);
  });

  it.each([['a bare id', (id: string) => [id]], ['another key', (id: string) => [{ picture: id }]], ['a nested one', (id: string) => [null, { imageId: { id } }]]])(
    'a picture that another character\'s list names in an odd form (%s) stays', async (_form, listOf) => {
      const [named, free] = [await uploadInComposer(chat), await uploadInComposer(chat)];
      damagePortraits(await makeCharacter('Tobiah'), JSON.stringify(listOf(named)));
      expect(await outcome({ named, free })).toMatchObject({ offered: ['free'], gone: ['free'] });
    });

  it('a character whose vault cannot be read is previewed and deleted with its portrait, through the routes', async () => {
    const portrait = await portraitInVault(hesper, [hesper]);
    await repos().characters.update(hesper, { defaultImageId: portrait });
    const upload = await uploadInComposer(chat);
    const properties = (await repos().docMountFileLinks.findByMountPointId(vault)).find((link) => link.relativePath === 'properties.json')!;
    await repos().docMountFileLinks.delete(properties.id);
    await expect(repos().characters.findById(hesper)).rejects.toThrow();
    expect(await ask(GET_CHARACTER, 'GET', '?action=cascade-preview'))
      .toMatchObject({ status: 200, body: { exclusiveCharacterImageCount: 1, exclusiveChatImageCount: 1, imagesUnchecked: null } });
    expect(await ask(DELETE_CHARACTER, 'DELETE', '?cascadeChats=true&cascadeImages=true'))
      .toMatchObject({ status: 200, body: { deletedChats: 1, deletedImages: 2 } });
    expect([characterRowIsThere(), await isThere(portrait), await isThere(upload)]).toEqual([false, false, false]);
  });

  it('a picture made in two chats goes when both do', async () => {
    const made = await generateIn([chat, await makeChat([hesper])]);
    await expectTaken({ made });
  });

  it('a picture that was put in the vault by hand and is worn, and an uploaded PDF, stay', async () => {
    const [byHand, pdf] = [await putInStore(vault, 'plates/fern.webp', await png(), 'image/png'),
      (await uploadChatFile(fileOf(Buffer.from('%PDF-1.4\n%%EOF\n'), 'notes.pdf', 'application/pdf'), chat, SINGLE_USER_ID) as { id: string }).id];
    await repos().characters.update(hesper, { defaultImageId: byHand });
    await say(chat, [byHand, pdf]);
    await expectKept({ byHand, pdf });
  });

  it.each(['before the second check', 'while the door reads'])('one that another window deletes %s is neither deleted here nor kept', async (when) => {
    const [taken, free] = [await uploadInComposer(chat), await uploadInComposer(chat)];
    let happened = () => true;
    if (when === 'before the second check') {
      const drop = repos().characters.delete.bind(repos().characters);
      jest.spyOn(repos().characters, 'delete').mockImplementationOnce(async (id: string) => {
        await deleteStoredFile(taken, { dissociate: true });
        return drop(id);
      });
    } else {
      happened = whenTheDoorHasReadItsLinks(() => deleteStoredFile(taken, { dissociate: true }));
    }
    expect(await deleteWith()).toMatchObject({ success: true, deletedImages: 1, keptImages: 0, imagesUnchecked: null });
    expect(happened()).toBe(true);
    expect([await isThere(taken), await isThere(free)]).toEqual([false, false]);
  });

  it('gives other work a turn between the batches', async () => {
    for (let n = 0; n < 60; n++) await uploadInComposer(chat);
    let turns = 0;
    const real = globalThis.setImmediate;
    const spy = jest.spyOn(globalThis, 'setImmediate').mockImplementation(((...args: Parameters<typeof real>) => { turns++; return real(...args); }) as never);
    const drop = repos().characters.delete.bind(repos().characters);
    let before = 0;
    jest.spyOn(repos().characters, 'delete').mockImplementationOnce(async (id: string) => {
      const gone = await drop(id);
      before = turns;
      return gone;
    });
    expect(await deleteWith()).toMatchObject({ deletedImages: 60 });
    spy.mockRestore();
    expect(turns - before).toBeGreaterThanOrEqual(2);
  });

  it('many pictures go, and a refused one costs only itself', async () => {
    const uploads: string[] = [];
    for (let n = 0; n < 30; n++) uploads.push(await uploadInComposer(chat));
    await say(chat, uploads, false);
    getRawMountIndexDatabase()!.exec(`CREATE TEMP TRIGGER keep_one BEFORE DELETE ON doc_mount_file_links WHEN OLD.id = '${uploads[3]}' BEGIN SELECT RAISE(ABORT, 'refused'); END`);
    try {
      expect(await deleteWith()).toMatchObject({ success: true, deletedImages: 29, keptImages: 1, imagesUnchecked: null });
    } finally {
      getRawMountIndexDatabase()!.exec('DROP TRIGGER keep_one');
    }
    expect(await isThere(uploads[3])).toBe(true);
  });
});

describe('a kept picture that the deleted chat or character only shows stays', () => {
  const kinds = {
    album: () => albumPicture(),
    Library: () => libraryPicture(),
    'document store': async () => putInStore(await makeStore(), 'plates/fern.webp', await png(), 'image/png'),
  };
  it.each(Object.entries(kinds))('one from the %s that is its backdrop', async (_kind, make) => {
    const picture = await make();
    await repos().chats.update(chat, { storyBackgroundImageId: picture } as never);
    await expectKept({ picture });
  });
  it.each(Object.entries(kinds))('one from the %s that is its chat portrait', async (_kind, make) => {
    const picture = await make();
    await repos().chats.setCharacterAvatar(chat, hesper, { imageId: picture, generatedAt: AT, afterMessageCount: 0 });
    await expectKept({ picture });
  });
  it.each(Object.entries(kinds))('one from the %s that is the character\'s own portrait', async (_kind, make) => {
    const picture = await make();
    await repos().characters.update(hesper, { defaultImageId: picture });
    await expectKept({ picture });
  });
});

describe('a kept chat with a damaged or old-form map of portraits', () => {
  it('that names the picture, cut off: the picture stays, and one it does not name goes', async () => {
    const [named, free] = [await uploadInComposer(chat), await uploadInComposer(chat)];
    await say(chat, [named, free], false);
    setChatPortraitsRaw(await makeChat([]), `{"a":{"imageId":"${named}`);
    expect(await outcome({ named, free })).toMatchObject({ offered: ['free'], gone: ['free'] });
  });

  it('that names the picture as a bare string: the picture stays', async () => {
    const named = await uploadInComposer(chat);
    await say(chat, [named], false);
    setChatPortraitsRaw(await makeChat([]), JSON.stringify({ [randomUUID()]: named }));
    await expectKept({ named });
  });

  it('that names another picture as a bare string: this chat\'s own picture still goes', async () => {
    const free = await uploadInComposer(chat);
    await say(chat, [free], false);
    setChatPortraitsRaw(await makeChat([]), JSON.stringify({ [randomUUID()]: randomUUID() }));
    await expectTaken({ free });
  });

  it('that holds null and an empty list elsewhere: this chat\'s own picture still goes', async () => {
    const free = await uploadInComposer(chat);
    await say(chat, [free], false);
    setChatPortraitsRaw(await makeChat([]), JSON.stringify({ [randomUUID()]: null }));
    setChatPortraitsRaw(await makeChat([]), '[]');
    await expectTaken({ free });
  });
});

describe('a project whose settings cannot be read', () => {
  it.each(['storyBackgroundImageId', 'staticBackgroundImageId'])('%s, its store pointer gone', async (field) => {
    const picture = await uploadInComposer(chat);
    await say(chat, [picture], false);
    const project = await makeProject();
    await repos().projects.update(project, { [field]: picture } as never);
    getRawDatabase()!.prepare('UPDATE projects SET officialMountPointId = NULL WHERE id = ?').run(project);
    await expectRefused({ picture }, 'the settings of the project "Herbarium');
  });

  it('and whose row does not validate: it is named, or called a project when it has no name', async () => {
    const picture = await uploadInComposer(chat);
    const project = await makeProject();
    getRawDatabase()!.prepare('UPDATE projects SET officialMountPointId = NULL, createdAt = ?, name = ? WHERE id = ?').run('no date', 'Fernery', project);
    expect((await getCascadeDeletePreview(hesper))!.imagesUnchecked).toBe(
      'the settings of the project "Fernery" are missing, and any picture may be the background there. Restart Quilltap, which puts such a project to rights',
    );
    getRawDatabase()!.prepare('UPDATE projects SET name = ? WHERE id = ?').run('', project);
    await expectRefused({ picture }, 'the settings of a project are missing');
    expect((await getCascadeDeletePreview(hesper))?.imagesUnchecked ?? '').not.toContain(project);
  });

  it('its properties.json gone from the store', async () => {
    const picture = await uploadInComposer(chat);
    await say(chat, [picture], false);
    const project = await makeProject();
    await repos().projects.update(project, { storyBackgroundImageId: picture } as never);
    const store = (await repos().projects.findByIdRaw(project))!.officialMountPointId!;
    const properties = (await repos().docMountFileLinks.findByMountPointId(store)).find((link) => link.relativePath === 'properties.json')!;
    await repos().docMountFileLinks.delete(properties.id);
    await expectRefused({ picture }, 'the settings of the project "Herbarium');
  });

  it('the projects table cannot be read at all', async () => {
    const picture = await uploadInComposer(chat);
    await say(chat, [picture], false);
    const mend = instance.breakTable('projects');
    try {
      await expectRefused({ picture }, 'Quilltap could not read what else uses them');
    } finally {
      mend();
    }
  });

  it('its properties.json damaged: the picture that its text names stays, and another goes', async () => {
    const [named, free] = [await uploadInComposer(chat), await uploadInComposer(chat)];
    const project = await makeProject();
    await repos().projects.update(project, { storyBackgroundImageId: named } as never);
    const store = (await repos().projects.findByIdRaw(project))!.officialMountPointId!;
    const damaged = getRawMountIndexDatabase()!.prepare(`UPDATE doc_mount_documents SET content = ? WHERE fileId IN
      (SELECT fileId FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = 'properties.json')`)
      .run(`{"storyBackgroundImageId":"${named}","color":`, store);
    expect(damaged.changes).toBe(1);
    await expect(repos().projects.findById(project)).rejects.toThrow();
    expect(await outcome({ named, free })).toMatchObject({ offered: ['free'], gone: ['free'], success: true });
  });

  it('with no picture in question, the images box is not refused', async () => {
    getRawDatabase()!.prepare('UPDATE projects SET officialMountPointId = NULL WHERE id = ?').run(await makeProject());
    await expectKept({ library: await libraryPicture() });
  });
});

describe('a chat whose delete fails', () => {
  it.each(['throws', 'answers false'])('keeps its pictures when the delete %s, and the other chat\'s go', async (how) => {
    const other = await makeChat([hesper]);
    const [kept, backdrop, gone] = [await uploadInComposer(chat), await uploadInComposer(chat), await uploadInComposer(other)];
    await say(chat, [kept], false);
    await repos().chats.update(chat, { storyBackgroundImageId: backdrop } as never);
    await say(other, [gone], false);
    const drop = repos().chats.delete.bind(repos().chats);
    jest.spyOn(repos().chats, 'delete').mockImplementation(async (...args: Parameters<typeof drop>) => {
      if (args[0] !== chat) return drop(...args);
      if (how === 'throws') throw new Error('database or disk is full');
      return false;
    });
    expect(await deleteWith()).toMatchObject({ success: true, deletedChats: 1, deletedImages: 1 });
    expect([await isThere(kept), await isThere(backdrop), await isThere(gone)]).toEqual([true, true, false]);
  });

  it('a character whose own delete fails keeps every picture', async () => {
    const portrait = await portraitInVault(hesper, [hesper]);
    await repos().characters.update(hesper, { defaultImageId: portrait });
    jest.spyOn(repos().characters, 'delete').mockResolvedValueOnce(false);
    expect(await deleteWith()).toMatchObject({ success: false, deletedImages: 0 });
    expect(await isThere(portrait)).toBe(true);
  });
});

describe('what is counted is what goes', () => {
  it('a mix, through the routes: totalExclusiveImageCount, deletedImages and the pictures gone agree', async () => {
    const portrait = await portraitInVault(hesper, [hesper]);
    await repos().characters.update(hesper, { defaultImageId: portrait });
    const [own, twice, shared] = [await uploadInComposer(chat), await uploadInComposer(chat), await uploadInComposer(chat)];
    await say(chat, [own, twice, shared], false);
    await say(await makeChat([hesper]), [twice], false);
    await say(await makeChat([]), [shared], false);
    const { body: preview } = await ask(GET_CHARACTER, 'GET', '?action=cascade-preview');
    const { body: result } = await ask(DELETE_CHARACTER, 'DELETE', '?cascadeChats=true&cascadeImages=true');
    const there = await Promise.all([portrait, own, twice, shared].map(isThere));
    expect({ counted: preview.totalExclusiveImageCount, deleted: result.deletedImages, there })
      .toEqual({ counted: 3, deleted: 3, there: [false, false, false, true] });
  });

  it('a portrait of the character that its own chat also shows or carries goes with both', async () => {
    const [carried, shown] = [await portraitInVault(hesper, [hesper]), await portraitInVault(hesper, [hesper])];
    await repos().characters.update(hesper, { defaultImageId: carried, avatarOverrides: [{ chatId: chat, imageId: shown }] } as never);
    await say(chat, [carried], false);
    await repos().chats.setCharacterAvatar(chat, hesper, { imageId: shown, generatedAt: AT, afterMessageCount: 0 });
    await expectTaken({ carried, shown });
  });

  it('that portrait stays when the chat that shows it is kept', async () => {
    const shown = await portraitInVault(hesper, [hesper]);
    await repos().characters.update(hesper, { avatarOverrides: [{ chatId: chat, imageId: shown }] } as never);
    await repos().chats.setCharacterAvatar(chat, hesper, { imageId: shown, generatedAt: AT, afterMessageCount: 0 });
    expect(await deleteWith(true, false)).toMatchObject({ success: true, deletedImages: 0 });
    expect(await isThere(shown)).toBe(true);
  });
});

describe('the operator\'s profile picture', () => {
  const setProfile = (image: string | null) => getRawDatabase()!.prepare('UPDATE users SET image = ? WHERE id = ?').run(image, SINGLE_USER_ID);
  afterEach(() => { setProfile(null); });

  it.each(['its link id', 'a files.id from before 4.17'])('a picture made in the chat that the profile shows, by %s, stays; another goes', async (by) => {
    const [mine, free] = [await generateIn([chat]), await generateIn([chat])];
    const old = randomUUID();
    if (by !== 'its link id') await repos().docMountLinkAliases.addAliases([{ legacyFileId: old, linkId: mine, matchedBy: 'recorded' }] as never);
    setProfile(`/api/v1/files/${by === 'its link id' ? mine : old}`);
    expect(await outcome({ mine, free })).toMatchObject({ offered: ['free'], gone: ['free'], success: true });
  });

  it('the users cannot be read: a delete with images is refused, and one without them works', async () => {
    const mine = await generateIn([chat]);
    setProfile(`/api/v1/files/${mine}`);
    // For this read alone: the route reads the operator's row for itself first.
    failWith('users', () => repos().users, 'findImages');
    const refused = await ask(DELETE_CHARACTER, 'DELETE', '?cascadeChats=true&cascadeImages=true');
    expect([refused.status, characterRowIsThere(), await isThere(mine)]).toEqual([409, true, true]);
    await expectRefused({ mine }, 'Quilltap could not read what else uses them');
  });

  it('chosen between the check and the delete, it is refused by the door too', async () => {
    const mine = await generateIn([chat]);
    const happened = whenTheDoorHasReadItsLinks(async () => setProfile(`/api/v1/files/${mine}`));
    expect(await deleteWith()).toMatchObject({ success: true, deletedImages: 0, keptImages: 1 });
    expect(happened()).toBe(true);
    expect(await isThere(mine)).toBe(true);
  });

  it.each(['its link id', 'a files.id from before 4.17', 'its link id, in a row that does not validate'])('a delete by hand is refused with the use named, and one that goes ahead clears the profile (%s)', async (by) => {
    const mine = await generateIn([]);
    const old = randomUUID();
    await repos().docMountLinkAliases.addAliases([{ legacyFileId: old, linkId: mine, matchedBy: 'recorded' }] as never);
    setProfile(`/api/v1/files/${by.startsWith('a files.id') ? old : mine}`);
    const { createdAt } = getRawDatabase()!.prepare('SELECT createdAt FROM users WHERE id = ?').get(SINGLE_USER_ID) as { createdAt: string };
    const setCreated = (value: string) => getRawDatabase()!.prepare('UPDATE users SET createdAt = ? WHERE id = ?').run(value, SINGLE_USER_ID);
    if (by.endsWith('validate')) setCreated('no date');
    expect(await deleteStoredFile(mine)).toMatchObject({ status: 'in-use', associations: { characters: [], messages: [], profile: true } });
    expect(await deleteStoredFile(mine, { dissociate: true })).toMatchObject({ status: 'deleted' });
    setCreated(createdAt);
    expect(getRawDatabase()!.prepare('SELECT image FROM users WHERE id = ?').get(SINGLE_USER_ID)).toEqual({ image: null });
  });
});

describe('a picture that the text of a kept chat names', () => {
  const write = (chatId: string, content: string, more: Record<string, unknown> = {}) =>
    repos().chats.addMessage(chatId, { id: randomUUID(), type: 'message', role: 'ASSISTANT', content, attachments: [], createdAt: AT, ...more } as never);
  const forms: Array<[string, (linkId: string) => Promise<string>]> = [
    ['the file\'s address', async (linkId) => `/api/v1/files/${linkId}`],
    ['the address with a query', async (linkId) => `/api/v1/files/${linkId}?action=thumbnail`],
    ['a files.id from before 4.17', async (linkId) => {
      const old = randomUUID();
      await repos().docMountLinkAliases.addAliases([{ legacyFileId: old, linkId, matchedBy: 'recorded' }] as never);
      return `/api/v1/files/${old}`;
    }],
    ['its place in the store', async (linkId) => {
      const link = await linkOf(linkId);
      return buildMountBlobUrl(link.mountPointId, link.relativePath);
    }],
  ];
  it.each(forms)('by %s stays, and another goes', async (_form, addressOf) => {
    const [named, free] = [await generateIn([chat]), await generateIn([chat])];
    await write(await makeChat([]), `Look: ![it](${await addressOf(named)}) there.`);
    expect(await outcome({ named, free })).toMatchObject({ offered: ['free'], gone: ['free'], success: true });
  });

  it('by its path in the vault, written by a character that keeps a seat, stays', async () => {
    const portrait = await portraitInVault(hesper, [hesper]);
    await repos().characters.update(hesper, { defaultImageId: portrait });
    await write(await makeChat([hesper, await makeCharacter('Tobiah')]), `![me](${(await linkOf(portrait)).relativePath})`);
    await expectKept({ portrait });
  });

  it.each([['the staff', { systemSender: 'librarian' }], ['a tool', { role: 'TOOL' }]])('in a line of %s, which the message index leaves out, stays', async (_who, more) => {
    const named = await generateIn([chat]);
    await write(await makeChat([]), `![it](/api/v1/files/${named})`, more);
    await expectKept({ named });
  });

  it.each([
    ['brackets in the words for it', (id: string) => `![a [fern] leaf](/api/v1/files/${id})`],
    ['its address in angle brackets', (id: string) => `![a](</api/v1/files/${id}>)`],
  ])('with %s, stays', async (_form, lineOf) => {
    const named = await generateIn([chat]);
    await write(await makeChat([]), lineOf(named));
    await expectKept({ named });
  });

  describe('while the message index lacks lines', () => {
    const raw = () => getRawDatabase()!;
    /** One transaction for each step, as the server's own rebuild has. */
    const atomically = ((step: () => unknown) => raw().transaction(step)()) as never;
    afterEach(() => { rebuildChatMessageFtsIndex(raw(), atomically); });
    const prepare = async () => {
      const [named, free] = [await generateIn([chat]), await generateIn([chat])];
      const elsewhere = await makeChat([]);
      return { named, free, elsewhere, line: `![it](/api/v1/files/${named})` };
    };

    it('all of them: a picture that one names stays', async () => {
      const { named, free, elsewhere, line } = await prepare();
      await write(elsewhere, line);
      raw().exec('DELETE FROM chat_messages_fts; DELETE FROM chat_messages_fts_map');
      expect(await outcome({ named, free })).toMatchObject({ offered: ['free'], gone: ['free'] });
    });

    it('all of them, though its list says it has them: a picture that one names stays', async () => {
      const { named, free, elsewhere, line } = await prepare();
      await write(elsewhere, line);
      raw().exec('DELETE FROM chat_messages_fts');
      expect(await outcome({ named, free })).toMatchObject({ offered: ['free'], gone: ['free'] });
    });

    it('the later ones, because a rebuild stopped at its second step: a picture that one of them names stays', async () => {
      const { named, free, elsewhere, line } = await prepare();
      const early = await generateIn([chat]);
      await write(elsewhere, `![it](/api/v1/files/${early})`);
      const insert = raw().prepare(`INSERT INTO chat_messages (id, chatId, type, role, content, attachments, createdAt) VALUES (?, ?, 'message', 'USER', 'Rain.', '[]', ?)`);
      raw().transaction(() => { for (let n = 0; n < 600; n++) insert.run(randomUUID(), elsewhere, AT); })();
      await write(elsewhere, line);
      let steps = 0;
      expect(() => rebuildChatMessageFtsIndex(raw(), ((step: () => unknown) => {
        if (++steps === 2) throw new Error('database or disk is full');
        return raw().transaction(step)();
      }) as never)).toThrow('database or disk is full');
      expect(countIndexedChatMessages(raw())).toBe(500);
      expect(await outcome({ named, early, free })).toMatchObject({ offered: ['free'], gone: ['free'] });
    });
  });

  it('only in the deleted chat, or not as a picture, goes', async () => {
    const [own, prose] = [await generateIn([chat]), await generateIn([chat])];
    await write(chat, `![it](/api/v1/files/${own})`);
    await write(await makeChat([]), `The address was /api/v1/files/${prose}, she said.`);
    await expectTaken({ own, prose });
  });

  it('written after the character went stays', async () => {
    const [named, free] = [await generateIn([chat]), await generateIn([chat])];
    const elsewhere = await makeChat([]);
    const drop = repos().characters.delete.bind(repos().characters);
    jest.spyOn(repos().characters, 'delete').mockImplementationOnce(async (id: string) => {
      await write(elsewhere, `![it](/api/v1/files/${named})`);
      return drop(id);
    });
    expect(await deleteWith()).toMatchObject({ deletedImages: 1, keptImages: 1 });
    expect([await isThere(named), await isThere(free)]).toEqual([true, false]);
  });

  it.each([['chat_messages_fts_map', 'findSaidLinesNamingPictures'], ['chat_messages', 'findUnindexedLinesWithImages']])('with %s unreadable: refused', async (table, method) => {
    const named = await generateIn([chat]);
    failWith(table, () => repos().chats, method);
    await expect(deleteWith()).rejects.toMatchObject({ name: 'CascadeImagesUncheckedError' });
    expect([characterRowIsThere(), await isThere(named)]).toEqual([true, true]);
  });
});

describe('Continue Elsewhere', () => {
  it.each([[false, 'filed for the chat alone'], [true, 'sent, so filed for its line too']])('a picture carried into the new chat (filed for its line: %s; %s) stays, and still shows there', async (fileForLine) => {
    const upload = await uploadInComposer(chat);
    await say(chat, [upload], fileForLine);
    const next = await makeChat([hesper, await makeCharacter('Tobiah')]);
    expect(await applyChatContinuation({ newChatId: next, sourceChatId: chat, sourceLedger: EMPTY_DISGUISE_LEDGER, userId: SINGLE_USER_ID, repos: repos() }))
      .toMatchObject({ newChatGone: false });
    const carried = async () => (await repos().chats.getMessages(next)).flatMap((row) => (row.type === 'message' ? row.attachments ?? [] : []));
    expect(await carried()).toEqual([upload]);
    await expectKept({ upload });
    expect(await repos().chats.findById(chat)).toBeNull();
    expect(await carried()).toEqual([upload]);
  });
});

describe('the character\'s portrait is a picture its own chat holds', () => {
  it.each([['the portrait', 'chat'], ['a chat avatar', 'chat'], ['the portrait', 'nothing'], ['a chat avatar', 'nothing']])('%s, filed for %s, and attached there', async (as, filedFor) => {
    const picture = await generateIn(filedFor === 'chat' ? [chat] : []);
    await say(chat, [picture], false);
    await repos().characters.update(hesper, (as === 'the portrait' ? { defaultImageId: picture } : { avatarOverrides: [{ chatId: chat, imageId: picture }] }) as never);
    // One that was made for no chat was chosen from Lantern Backgrounds, and belongs there.
    await (filedFor === 'chat' ? expectTaken : expectKept)({ picture });
  });
});
