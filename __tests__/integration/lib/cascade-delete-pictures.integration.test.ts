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

async function picture(background: string): Promise<string> {
  const relativePath = `${randomUUID()}.webp`;
  const stored = await storeMountFile({
    mountPointId: storeId, relativePath, originalFileName: relativePath,
    data: await sharp({ create: { width: 8, height: 8, channels: 3, background } }).webp().toBuffer(),
    originalMimeType: 'image/webp', enqueueEmbedding: false,
  });
  if (!stored.linkId) throw new Error('The test picture was not stored');
  return stored.linkId;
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

function remove(id: string, cascadeChats = true) {
  return DELETE(new Request(`http://localhost/api/v1/characters/${id}?cascadeChats=${cascadeChats}&cascadeImages=true`,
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
  { offered, deletedImages, cascadeChats = true }: { offered: Record<string, number>; deletedImages: number; cascadeChats?: boolean },
) {
  const before = await preview(characterId);
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject(offered);
  const deleted = await remove(characterId, cascadeChats);
  expect(deleted.status).toBe(200);
  expect(await deleted.json()).toMatchObject({ success: true, deletedImages });
  expect(await getRepositories().characters.findForDelete(characterId)).toBeNull();
}

it('keeps a picture carried into another transcript and deletes an exclusive one', async () => {
  const repos = getRepositories();
  const character = await repos.characters.create({ name: 'Mira' });
  const source = await chat('Original', character.id);
  const kept = await chat('Continued');
  const shared = await picture('#334455');
  const exclusive = await picture('#556677');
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
  const background = await picture('#667788');
  const portrait = await picture('#8899aa');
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
  const storyBackground = await picture('#aabbcc');
  const staticBackground = await picture('#ccbbaa');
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
  const deleted = await remove(character.id);
  expect(deleted.status).toBe(200);
  expect(await repos.characters.findForDelete(character.id)).toBeNull();
});

it('takes no picture of a character whose avatar list is damaged', async () => {
  const repos = getRepositories();
  const portrait = await picture('#102030');
  const attached = await picture('#203040');
  const character = await repos.characters.create({ name: 'Ione', defaultImageId: portrait });
  await attach((await chat('Original', character.id)).id, [attached]);
  await rawQuery('UPDATE "characters" SET "avatarOverrides" = ? WHERE "id" = ?', ['{', character.id]);
  expect(await repos.characters.findForDelete(character.id)).toEqual({
    id: character.id, name: 'Ione', pictureIds: [portrait], picturesUnreadable: true,
  });

  await expectOutcome(character.id, { offered: { totalExclusiveImageCount: 0 }, deletedImages: 0 });
  expect(await isThere(portrait)).toBe(true);
  expect(await isThere(attached)).toBe(true);
});

it('keeps every picture while the store of a project cannot be read', async () => {
  const repos = getRepositories();
  const character = await repos.characters.create({ name: 'Maren' });
  const background = await picture('#304050');
  await attach((await chat('Original', character.id)).id, [background]);
  const project = await repos.projects.create({ name: 'A store gone' } as never);
  await repos.projects.update(project.id, { storyBackgroundImageId: background });
  const { officialMountPointId } = (await repos.projects.findByIdRaw(project.id))!;
  await rawQuery('UPDATE "projects" SET "officialMountPointId" = NULL WHERE "id" = ?', [project.id]);

  try {
    await expectOutcome(character.id, { offered: { totalExclusiveImageCount: 0 }, deletedImages: 0 });
    expect(await isThere(background)).toBe(true);
  } finally {
    await rawQuery('UPDATE "projects" SET "officialMountPointId" = ? WHERE "id" = ?', [officialMountPointId, project.id]);
  }
});

describe('a portrait that a chat of its own uses as well', () => {
  async function portraits() {
    const repos = getRepositories();
    const [attached, shown, alone] = [await picture('#405060'), await picture('#506070'), await picture('#607080')];
    const character = await repos.characters.create({ name: 'Petra', defaultImageId: attached });
    await repos.characters.update(character.id, {
      avatarOverrides: [{ chatId: randomUUID(), imageId: shown }, { chatId: randomUUID(), imageId: alone }],
    });
    await repos.docMountLinkMeta.addSubject(attached, character.id);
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

it('keeps every picture while the portraits of a chat are damaged', async () => {
  const repos = getRepositories();
  const character = await repos.characters.create({ name: 'Sabine' });
  const named = await picture('#708090');
  await attach((await chat('Original', character.id)).id, [named]);
  const kept = await chat('Another scene');
  const error = { name: 'InvalidRowError', message: expect.stringContaining(kept.id) };

  try {
    for (const damaged of ['"a word"', `{"${character.id}":{"imageId":"${named}"`]) {
      await storeAvatars(kept.id, damaged);
      await expect(repos.chats.findShownPictures([named])).rejects.toMatchObject(error);
    }
    await expectOutcome(character.id, { offered: { totalExclusiveImageCount: 0 }, deletedImages: 0 });
    expect(await isThere(named)).toBe(true);
  } finally {
    await storeAvatars(kept.id, '{}');
  }
});

it('reads a portrait stored as a bare id: that picture stays and another goes', async () => {
  const character = await getRepositories().characters.create({ name: 'Tamsin' });
  const [named, free] = [await picture('#8090a0'), await picture('#90a0b0')];
  await attach((await chat('Original', character.id)).id, [named, free]);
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
