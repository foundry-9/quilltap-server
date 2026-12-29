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

function remove(id: string) {
  return DELETE(new Request(`http://localhost/api/v1/characters/${id}?cascadeChats=true&cascadeImages=true`,
    { method: 'DELETE' }), { params: Promise.resolve({ id }) });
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

it('previews and deletes pictures held only by the deleted chat background and avatar', async () => {
  const repos = getRepositories();
  const character = await repos.characters.create({ name: 'Orla' });
  const source = await chat('Original', character.id);
  const background = await picture('#445566');
  const portrait = await picture('#778899');
  expect(await repos.chats.update(source.id, { storyBackgroundImageId: background }))
    .toMatchObject({ storyBackgroundImageId: background });
  expect(await repos.chats.setCharacterAvatar(source.id, character.id, {
    imageId: portrait, generatedAt: new Date().toISOString(), afterMessageCount: 0,
  })).toBe(true);

  const before = await preview(character.id);
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject({
    exclusiveChatImageCount: 2,
    totalExclusiveImageCount: 2,
  });
  const deleted = await remove(character.id);
  expect(deleted.status).toBe(200);
  expect(await deleted.json()).toMatchObject({ deletedChats: 1, deletedImages: 2 });
  expect(await repos.docMountFileLinks.findByIdWithContent(background)).toBeNull();
  expect(await repos.docMountFileLinks.findByIdWithContent(portrait)).toBeNull();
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
