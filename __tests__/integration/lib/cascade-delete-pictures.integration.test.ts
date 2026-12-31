// A background embedding pass can outlive the test database and Jest environment.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

import '../../helpers/real-instance-mocks';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { rawQuery } from '@/lib/database/manager';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { linkMetaForGenerated } from '@/lib/files/generated-file-row';
import { getBuiltInStoreIdOrThrow } from '@/lib/instance-settings';
import { getRepositories } from '@/lib/repositories/factory';
import { startupState } from '@/lib/startup/startup-state';
import { DELETE, GET } from '@/server/routes/v1/characters/[id]/route';

jest.setTimeout(120_000);

let instance: RealInstance;
let storeId: string;

beforeAll(async () => {
  instance = await startRealInstance('cascade-delete-pictures');
  const repos = getRepositories();
  if (!(await repos.users.findById(SINGLE_USER_ID))) {
    await repos.users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
  storeId = (await repos.docMountPoints.create({
    name: 'Cascade pictures', basePath: '', mountType: 'database', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true, scanStatus: 'idle',
    conversionStatus: 'idle', fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  })).id;
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

/** A picture as the store browser stores one: Quilltap recorded nothing about it. */
async function picture(background: string, mountPointId = storeId, folder = ''): Promise<string> {
  const relativePath = `${folder}${randomUUID()}.webp`;
  const stored = await storeMountFile({
    mountPointId, relativePath, originalFileName: relativePath,
    data: await sharp({ create: { width: 8, height: 8, channels: 3, background } }).webp().toBuffer(),
    originalMimeType: 'image/webp', enqueueEmbedding: false,
  });
  if (!stored.linkId) throw new Error('The test picture was not stored');
  return stored.linkId;
}

/** Generated in a chat, as the image tools file one: in Lantern Backgrounds, for the chat. */
async function pictureMadeIn(chatId: string, background: string): Promise<string> {
  const linkId = await picture(background, (await getBuiltInStoreIdOrThrow('lanternBackgroundsMountPointId'))!);
  await getRepositories().docMountLinkMeta.upsertLinkMeta(linkId, linkMetaForGenerated({ linkedTo: [chatId] }));
  return linkId;
}

/** A portrait in the character's own vault, filed for the character. */
async function portraitOf(characterId: string, background: string): Promise<string> {
  const { characterDocumentMountPointId } = (await getRepositories().characters.findByIdRaw(characterId))!;
  const linkId = await picture(background, characterDocumentMountPointId!, 'images/history/');
  await getRepositories().docMountLinkMeta.upsertLinkMeta(linkId, linkMetaForGenerated({ linkedTo: [characterId] }));
  return linkId;
}

async function chat(title: string, characterId?: string) {
  const timestamp = new Date().toISOString();
  return getRepositories().chats.create({
    title, tags: [],
    participants: characterId ? [{
      id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm',
      displayOrder: 0, isActive: true, createdAt: timestamp, updatedAt: timestamp,
    }] : [],
  });
}

async function attach(chatId: string, fileIds: string[]) {
  const id = randomUUID();
  await getRepositories().chats.addMessage(chatId, {
    id, type: 'message', role: 'USER', content: 'Pictures',
    attachments: fileIds, createdAt: new Date().toISOString(),
  });
  return id;
}

function preview(id: string) {
  return GET(new Request(`http://localhost/api/v1/characters/${id}?action=cascade-preview`),
    { params: Promise.resolve({ id }) });
}

function remove(id: string, cascadeChats = true, cascadeImages = true) {
  return DELETE(new Request(`http://localhost/api/v1/characters/${id}?cascadeChats=${cascadeChats}&cascadeImages=${cascadeImages}`,
    { method: 'DELETE' }), { params: Promise.resolve({ id }) });
}

const isThere = async (linkId: string) => !!(await getRepositories().docMountFileLinks.findByIdWithContent(linkId));

async function showIn(chatId: string, characterId: string, shown: { background?: string; portrait?: string }) {
  const { chats } = getRepositories();
  if (shown.background) expect(await chats.update(chatId, { storyBackgroundImageId: shown.background })).not.toBeNull();
  if (shown.portrait) {
    expect(await chats.setCharacterAvatar(chatId, characterId, {
      imageId: shown.portrait, generatedAt: new Date().toISOString(), afterMessageCount: 0,
    })).toBe(true);
  }
}

const storeAvatars = (chatId: string, text: string) =>
  rawQuery('UPDATE "chats" SET "characterAvatars" = ? WHERE "id" = ?', [text, chatId]);

/** Through both routes: what the preview offers, and how many pictures the delete then takes. */
async function expectOutcome(
  characterId: string,
  { offered, deletedImages, cascadeChats = true }: { offered: Record<string, number | null>; deletedImages: number; cascadeChats?: boolean },
) {
  const before = await preview(characterId);
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject(offered);
  const deleted = await remove(characterId, cascadeChats);
  expect(deleted.status).toBe(200);
  expect(await deleted.json()).toMatchObject({ success: true, deletedImages });
  expect(await getRepositories().characters.findForDelete(characterId)).toBeNull();
}

/** Through both routes: the preview says why, a delete that asks for the pictures is refused whole, and one without them goes ahead. */
async function expectRefused(characterId: string, why: string) {
  const before = await preview(characterId);
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject({ totalExclusiveImageCount: 0, imagesUnchecked: expect.stringContaining(why) });
  const refused = await remove(characterId);
  expect(refused.status).toBe(409);
  expect(JSON.stringify(await refused.json())).toContain(JSON.stringify(why).slice(1, -1));
  expect(await getRepositories().characters.findForDelete(characterId)).not.toBeNull();
  expect((await remove(characterId, true, false)).status).toBe(200);
  expect(await getRepositories().characters.findForDelete(characterId)).toBeNull();
}

it('keeps a picture carried into another transcript and deletes an exclusive one', async () => {
  const repos = getRepositories();
  const character = await repos.characters.create({ name: 'Mira' });
  const source = await chat('Original', character.id);
  const kept = await chat('Continued');
  const shared = await pictureMadeIn(source.id, '#334455');
  const exclusive = await pictureMadeIn(source.id, '#556677');
  await attach(source.id, [shared, exclusive]);
  const messageId = await attach(kept.id, [shared]);

  const before = await preview(character.id);
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject({ exclusiveChatImageCount: 1, totalExclusiveImageCount: 1 });
  const deleted = await remove(character.id);
  expect(deleted.status).toBe(200);
  expect(await deleted.json()).toMatchObject({ deletedChats: 1, deletedImages: 1 });
  expect(await repos.chats.findById(source.id)).toBeNull();
  expect(await repos.chats.findMessage(kept.id, messageId)).toMatchObject({ attachments: [shared] });
  expect(await repos.docMountFileLinks.findByIdWithContent(shared)).not.toBeNull();
  expect(await repos.docMountFileLinks.findByIdWithContent(exclusive)).toBeNull();
});

it('keeps a background and a portrait shown in a surviving chat without message references', async () => {
  const repos = getRepositories();
  const character = await repos.characters.create({ name: 'Elin' });
  const source = await chat('Original', character.id);
  const kept = await chat('Another scene');
  const background = await pictureMadeIn(source.id, '#667788');
  const portrait = await pictureMadeIn(source.id, '#8899aa');
  await attach(source.id, [background, portrait]);
  expect(await repos.chats.update(kept.id, { storyBackgroundImageId: background }))
    .toMatchObject({ storyBackgroundImageId: background });
  expect(await repos.chats.setCharacterAvatar(kept.id, character.id, {
    imageId: portrait, generatedAt: new Date().toISOString(), afterMessageCount: 0,
  })).toBe(true);

  const before = await preview(character.id);
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject({ totalExclusiveImageCount: 0 });
  const deleted = await remove(character.id);
  expect(deleted.status).toBe(200);
  expect(await deleted.json()).toMatchObject({ deletedChats: 1, deletedImages: 0 });
  expect(await repos.docMountFileLinks.findByIdWithContent(background)).not.toBeNull();
  expect(await repos.docMountFileLinks.findByIdWithContent(portrait)).not.toBeNull();
});

it('keeps a picture the deleted chat only shows: it may belong to an album, the Library or a store', async () => {
  const repos = getRepositories();
  const character = await repos.characters.create({ name: 'Orla' });
  const source = await chat('Original', character.id);
  const background = await picture('#445566');
  const portrait = await picture('#778899');
  await showIn(source.id, character.id, { background, portrait });

  await expectOutcome(character.id, { offered: { exclusiveChatImageCount: 0, totalExclusiveImageCount: 0 }, deletedImages: 0 });
  expect(await isThere(background)).toBe(true);
  expect(await isThere(portrait)).toBe(true);
});

it('keeps both project background fields when they reference different pictures', async () => {
  const repos = getRepositories();
  const character = await repos.characters.create({ name: 'Nadia' });
  const source = await chat('Original', character.id);
  const storyBackground = await pictureMadeIn(source.id, '#aabbcc');
  const staticBackground = await pictureMadeIn(source.id, '#ccbbaa');
  await attach(source.id, [storyBackground, staticBackground]);
  const project = await repos.projects.create({ name: 'Two backgrounds' } as never);
  expect(await repos.projects.update(project.id, {
    storyBackgroundImageId: storyBackground,
    staticBackgroundImageId: staticBackground,
  })).toMatchObject({ storyBackgroundImageId: storyBackground, staticBackgroundImageId: staticBackground });

  const before = await preview(character.id);
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject({ totalExclusiveImageCount: 0 });
  const deleted = await remove(character.id);
  expect(deleted.status).toBe(200);
  expect(await deleted.json()).toMatchObject({ deletedChats: 1, deletedImages: 0 });
  expect(await repos.docMountFileLinks.findByIdWithContent(storyBackground)).not.toBeNull();
  expect(await repos.docMountFileLinks.findByIdWithContent(staticBackground)).not.toBeNull();
});

it('previews and deletes an existing character with a malformed avatar list', async () => {
  const repos = getRepositories();
  const character = await repos.characters.create({ name: 'Seren' });
  await rawQuery('UPDATE "characters" SET "avatarOverrides" = ? WHERE "id" = ?', ['{', character.id]);

  const before = await preview(character.id);
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject({ characterId: character.id, totalExclusiveImageCount: 0 });
  const deleted = await remove(character.id, true, false);
  expect(deleted.status).toBe(200);
  expect(await repos.characters.findForDelete(character.id)).toBeNull();
});

it('takes no picture of a character whose avatar list is damaged', async () => {
  const repos = getRepositories();
  const character = await repos.characters.create({ name: 'Ione' });
  const source = await chat('Original', character.id);
  const portrait = await portraitOf(character.id, '#102030');
  const attached = await pictureMadeIn(source.id, '#203040');
  await repos.characters.update(character.id, { defaultImageId: portrait });
  await attach(source.id, [attached]);
  const { characterDocumentMountPointId: vaultMountPointId } = (await repos.characters.findByIdRaw(character.id))!;
  await rawQuery('UPDATE "characters" SET "avatarOverrides" = ? WHERE "id" = ?', ['{', character.id]);
  expect(await repos.characters.findForDelete(character.id)).toEqual({
    id: character.id, name: 'Ione', pictureIds: [portrait], picturesUnreadable: true,
    vaultMountPointId,
  });

  await expectRefused(character.id, 'the list of chat avatars of "Ione" is damaged');
  expect(await isThere(portrait)).toBe(true);
  expect(await isThere(attached)).toBe(true);
});

it('keeps every picture while the store of a project cannot be read', async () => {
  const repos = getRepositories();
  const character = await repos.characters.create({ name: 'Maren' });
  const source = await chat('Original', character.id);
  const background = await pictureMadeIn(source.id, '#304050');
  await attach(source.id, [background]);
  const project = await repos.projects.create({ name: 'A store gone' } as never);
  await repos.projects.update(project.id, { storyBackgroundImageId: background });
  const { officialMountPointId } = (await repos.projects.findByIdRaw(project.id))!;
  await rawQuery('UPDATE "projects" SET "officialMountPointId" = NULL WHERE "id" = ?', [project.id]);

  try {
    await expectRefused(character.id, 'the settings of the project "A store gone" are missing');
    expect(await isThere(background)).toBe(true);
  } finally {
    await rawQuery('UPDATE "projects" SET "officialMountPointId" = ? WHERE "id" = ?', [officialMountPointId, project.id]);
  }
});

describe('a portrait that a chat of its own uses as well', () => {
  async function portraits() {
    const repos = getRepositories();
    const character = await repos.characters.create({ name: 'Petra' });
    const attached = await portraitOf(character.id, '#405060');
    const shown = await portraitOf(character.id, '#506070');
    const alone = await portraitOf(character.id, '#607080');
    await repos.characters.update(character.id, {
      defaultImageId: attached,
      avatarOverrides: [{ chatId: randomUUID(), imageId: shown }, { chatId: randomUUID(), imageId: alone }],
    });
    const source = await chat('Original', character.id);
    await attach(source.id, [attached]);
    await showIn(source.id, character.id, { portrait: shown });
    return { character, attached, shown, alone };
  }
  const offered = { exclusiveCharacterImageCount: 1, exclusiveChatImageCount: 2, totalExclusiveImageCount: 3 };

  it('goes when the chats go too', async () => {
    const { character, attached, shown, alone } = await portraits();
    await expectOutcome(character.id, { offered, deletedImages: 3 });
    expect([await isThere(attached), await isThere(shown), await isThere(alone)]).toEqual([false, false, false]);
  });

  it('stays when the chats stay', async () => {
    const { character, attached, shown, alone } = await portraits();
    await expectOutcome(character.id, { offered, deletedImages: 1, cascadeChats: false });
    expect([await isThere(attached), await isThere(shown), await isThere(alone)]).toEqual([true, true, false]);
  });
});

it('keeps the picture that the damaged portraits of a chat name in their text, and takes another', async () => {
  const repos = getRepositories();
  const character = await repos.characters.create({ name: 'Sabine' });
  const source = await chat('Original', character.id);
  const [named, free] = [await pictureMadeIn(source.id, '#708090'), await pictureMadeIn(source.id, '#718191')];
  await attach(source.id, [named, free]);
  const kept = await chat('Another scene');

  try {
    await storeAvatars(kept.id, '"a word"');
    expect(await repos.chats.findShownPictures([named, free])).toEqual([]);
    await storeAvatars(kept.id, `{"${character.id}":{"imageId":"${named}"`);
    expect(await repos.chats.findShownPictures([named, free])).toEqual([{ fileId: named, chatId: kept.id }]);
    await expectOutcome(character.id, { offered: { totalExclusiveImageCount: 1, imagesUnchecked: null }, deletedImages: 1 });
    expect([await isThere(named), await isThere(free)]).toEqual([true, false]);
  } finally {
    await storeAvatars(kept.id, '{}');
  }
});

it('reads a portrait stored as a bare id: that picture stays and another goes', async () => {
  const character = await getRepositories().characters.create({ name: 'Tamsin' });
  const source = await chat('Original', character.id);
  const [named, free] = [await pictureMadeIn(source.id, '#8090a0'), await pictureMadeIn(source.id, '#90a0b0')];
  await attach(source.id, [named, free]);
  const kept = await chat('Another scene');
  await storeAvatars(kept.id, JSON.stringify({ [randomUUID()]: named, [randomUUID()]: null }));
  await storeAvatars((await chat('A third scene')).id, '[]');

  await expectOutcome(character.id, { offered: { totalExclusiveImageCount: 1 }, deletedImages: 1 });
  expect(await isThere(named)).toBe(true);
  expect(await isThere(free)).toBe(false);
});

it('answers 404 to the second of two deletes at once', async () => {
  const character = await getRepositories().characters.create({ name: 'Willa' });
  const answers = await Promise.all([remove(character.id), remove(character.id)]);
  expect(answers.map((answer) => answer.status).sort()).toEqual([200, 404]);
});
