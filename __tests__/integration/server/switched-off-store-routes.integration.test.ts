/**
 * What a person is told when what they change is kept in a document store that is
 * switched off (refactor 5.1, S9.P32, #1507): a 409 with the guard's sentence,
 * which names the store, and never a 500. What only reads such a store answers as
 * ever, the settings and the character's own page among it.
 */

jest.unmock('@/lib/auth/session');
jest.unmock('@/lib/file-storage/manager');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.unmock('@/lib/file-storage/lantern-store-bridge');
jest.unmock('@/lib/file-storage/character-vault-bridge');
jest.unmock('@/lib/files/tag-inheritance');
jest.mock('@/lib/startup/startup-state', () => ({
  startupState: {
    isReady: () => true, waitForReady: async () => true, areMigrationsComplete: () => true,
    isPepperResolved: () => true, getPhase: () => 'complete', getPepperState: () => 'resolved',
    getStructuralProblems: () => [], getStartupStop: () => null, addMigrationWarning: () => undefined,
  },
}));
// ESM only, and reached through the routes' imports.
jest.mock('fontkit', () => ({}));
jest.mock('@/lib/services/markdown-render-html', () => ({}));
jest.mock('@/lib/background-jobs/processor', () => ({ ensureProcessorRunning: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
jest.mock('@/lib/mount-index/db-store-events', () => ({
  ...jest.requireActual('@/lib/mount-index/db-store-events'), onDocumentWritten: jest.fn(),
}));

import '../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../helpers/real-instance';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { getBuiltInStoreIdOrThrow, getInstanceSettings, updateInstanceSettings } from '@/lib/instance-settings';
import { ensureBuiltInStores } from '@/lib/mount-index/built-in-stores';
import { sha256OfBuffer } from '@/lib/utils/sha256';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import { getRepositories } from '@/lib/repositories/factory';
import * as character from '@/server/routes/v1/characters/[id]/route';
import * as chat from '@/server/routes/v1/chats/[id]/route';
import * as image from '@/server/routes/v1/images/[id]/route';
import * as images from '@/server/routes/v1/images/route';
import * as project from '@/server/routes/v1/projects/[id]/route';
import * as file from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';
import * as store from '@/server/routes/v1/mount-points/[id]/route';
import * as generalState from '@/server/routes/v1/settings/general-state/route';
import * as scenarios from '@/server/routes/v1/scenarios/route';

let instance: RealInstance;
let characterId: string, vault: string, projectId: string, projectStore: string, shelf: string, linkId: string, chatId: string;
let general: string, uploads: string, lantern: string, imageProfileId: string;
let counter = 0;
const repos = () => getRepositories();

type Handler = (request: Request, context?: unknown) => Promise<Response>;
const call = async (handler: unknown, method: string, path: string, body?: object | FormData, id?: string) => {
  const res = await (handler as Handler)(new Request(`http://localhost:3000/api/v1/${path}`, {
    method,
    ...(body instanceof FormData ? { body } : body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  }), id ? { params: Promise.resolve({ id }) } : undefined);
  return { status: res.status, body: await res.json() as Record<string, unknown> & { error?: string } };
};

beforeAll(async () => {
  instance = await startRealInstance('switched-off-store-routes', { template: true });
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  await getInstanceSettings();
  await ensureBuiltInStores();
  general = (await getBuiltInStoreIdOrThrow('generalMountPointId'))!;
  uploads = (await getBuiltInStoreIdOrThrow('userUploadsMountPointId'))!;
  lantern = (await getBuiltInStoreIdOrThrow('lanternBackgroundsMountPointId'))!;
  // Needs no key, and is never asked: the store refuses first.
  imageProfileId = (await repos().imageProfiles.create({
    userId: SINGLE_USER_ID, name: 'The painter', provider: 'OPENAI', modelName: 'none', parameters: {}, isDefault: false, tags: [],
    apiKeyId: (await repos().connections.createApiKey({ label: 'Painter', provider: 'OPENAI', key_value: 'sk-test', isActive: true } as never)).id,
  } as never)).id;
}, 240_000);

afterAll(async () => { await instance?.stop(); });

beforeEach(async () => {
  counter += 1;
  characterId = (await repos().characters.create({ userId: SINGLE_USER_ID, name: `Ottoline Marsh ${counter}`, description: 'Keeps the lamp.' } as never)).id;
  vault = (await repos().characters.findByIdRaw(characterId))!.characterDocumentMountPointId!;
  projectId = (await repos().projects.create({ name: `Harbour Survey ${counter}` } as never)).id;
  projectStore = (await repos().projects.findByIdRaw(projectId))!.officialMountPointId!;
  shelf = (await repos().docMountPoints.create({
    name: `Shelf ${counter}`, basePath: '', mountType: 'database', storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  const data = Buffer.from(`a picture ${counter}`);
  linkId = (await repos().docMountFileLinks.linkBlobContent({
    mountPointId: shelf, relativePath: 'lamp.png', fileName: 'lamp.png', folderId: null, originalFileName: 'lamp.png', normalizeImages: false,
    originalMimeType: 'image/png', storedMimeType: 'image/png', sha256: sha256OfBuffer(data), description: '', data,
    linkMeta: { meta: { category: 'IMAGE', source: 'UPLOADED', tags: [] }, subjects: [] },
  } as never)).link.id;
  chatId = (await repos().chats.create({ userId: SINGLE_USER_ID, title: 'The harbour', participants: [], tags: [] } as never)).id;
});

const uploadForm = async () => {
  const form = new FormData();
  const png = await sharp({ create: { width: 9, height: 9, channels: 3, background: { r: counter, g: 90, b: 200 } } }).png().toBuffer();
  form.append('file', new File([new Uint8Array(png)], 'lamp.png', { type: 'image/png' }));
  return form;
};

const CHANGES: Record<string, { store: () => string; ask: () => ReturnType<typeof call>; done?: number }> = {
  'a character\'s fields': { store: () => vault, ask: () => call(character.PUT, 'PUT', `characters/${characterId}`, { description: 'Changed.' }, characterId) },
  'a project\'s instructions': { store: () => projectStore, ask: () => call(project.PUT, 'PUT', `projects/${projectId}`, { instructions: 'Mind the tide.' }, projectId) },
  'General\'s state': { store: () => general, ask: () => call(generalState.PUT, 'PUT', 'settings/general-state', { state: { bell: 1 } }) },
  'a scenario of General': { store: () => general, ask: () => call(scenarios.POST, 'POST', 'scenarios', { filename: `Fog ${counter}`, name: `Fog ${counter}`, body: 'Fog rolls in.' }) },
  'an upload of a picture': { store: () => uploads, ask: async () => call(images.POST, 'POST', 'images', await uploadForm()) },
  'a tag on a picture': { store: () => shelf, ask: () => call(image.POST, 'POST', `images/${linkId}?action=add-tag`, { tagType: 'THEME', tagId: randomUUID() }, linkId) },
  'a file of the store': {
    store: () => shelf,
    ask: async () => {
      const res = await (file.PUT as never as Handler)(new Request(`http://localhost:3000/api/v1/mount-points/${shelf}/files/Tools/spin.tool.json`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: '{}' }),
      }), { params: Promise.resolve({ id: shelf, path: ['Tools', 'spin.tool.json'] }) });
      return { status: res.status, body: await res.json() };
    },
  },
  'a new portrait': {
    store: () => vault,
    ask: async () => {
      const at = '2026-01-01T00:00:00.000Z';
      const id = (await repos().chats.create({
        userId: SINGLE_USER_ID, title: 'The harbour', tags: [], imageProfileId,
        participants: [{ id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', status: 'active', displayOrder: 0, isActive: true, createdAt: at, updatedAt: at }],
      } as never)).id;
      return call(chat.POST, 'POST', `chats/${id}?action=regenerate-avatar`, { characterId, imageProfileId }, id);
    },
  },
  'a history that is started': { store: () => projectStore, ask: () => call(project.PUT, 'PUT', `projects/${projectId}?action=history`, { start: true }, projectId) },
  'standing facts that are accepted': {
    store: () => projectStore,
    ask: async () => {
      const { row } = await repos().histories.upsertForOwner('project', projectId, () => ({
        ownerKind: 'project', ownerId: projectId, sweepEnabled: false, sourceProjectIds: [], sweepFrom: '2026-01-01T00:00:00.000Z', lastSweptAt: null,
      }) as never);
      const filing = await repos().historyFilings.create({
        historyId: row.id, kind: 'standing-proposal', origin: 'sweep', filedAt: '2026-01-01T00:00:00.000Z', status: 'pending', proposedText: 'The lamp is kept lit.', baseMtime: null, facts: [], leads: [],
        mountPointId: null, path: null, chatId: null, title: null, settledAt: null,
      } as never);
      return call(project.POST, 'POST', `projects/${projectId}?action=history-filing`, { op: 'accept', filingId: filing.id }, projectId);
    },
  },
  'Scan': { store: () => shelf, ask: () => call(store.POST, 'POST', `mount-points/${shelf}?action=scan`, {}, shelf) },
  'Re-chunk': { store: () => shelf, ask: () => call(store.POST, 'POST', `mount-points/${shelf}?action=reindex`, {}, shelf) },
  'Archive': { store: () => vault, ask: () => call(character.POST, 'POST', `characters/${characterId}?action=archive`, {}, characterId) },
};

it.each(Object.entries(CHANGES))('%s: 409 with the reason while the store is switched off, and done once it is on', async (what, { store: storeOf, ask }) => {
  const id = storeOf();
  const { name } = (await repos().docMountPoints.findById(id))!;
  await repos().docMountPoints.update(id, { enabled: false } as never);
  let refused;
  try {
    refused = await ask();
  } finally {
    await repos().docMountPoints.update(id, { enabled: true } as never);
  }
  expect(refused).toMatchObject({ status: 409, body: { error: expect.stringContaining(name) } });
  // By this a page tells it from a file that somebody else changed. Scan and Re-chunk write no file.
  if (!['Scan', 'Re-chunk'].includes(what)) expect(refused.body.storeShut).toBe(true);
  expect(refused.body.error).toMatch(/the store is frozen/);
  const done = await ask();
  expect([200, 201]).toContain(done.status);
});

it('a picture is refused before its provider is asked for it', async () => {
  // Answers nothing, so that no provider can be reached whatever the route does.
  const fetched = jest.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in this suite'));
  await repos().docMountPoints.update(lantern, { enabled: false } as never);
  try {
    const answer = await call(images.POST, 'POST', 'images?action=generate', { prompt: 'A brass lamp', profileId: imageProfileId });
    expect(answer).toMatchObject({ status: 409, body: { error: expect.stringContaining('is frozen') } });
    expect(fetched).not.toHaveBeenCalled();
  } finally {
    await repos().docMountPoints.update(lantern, { enabled: true } as never);
    fetched.mockRestore();
  }
});

it('what only reads them answers as ever', async () => {
  for (const id of [vault, projectStore, general]) await repos().docMountPoints.update(id, { enabled: false } as never);
  try {
    expect(await call(character.GET, 'GET', `characters/${characterId}`, undefined, characterId)).toMatchObject({ status: 200, body: { character: { description: 'Keeps the lamp.' } } });
    expect((await call(project.GET, 'GET', `projects/${projectId}`, undefined, projectId)).status).toBe(200);
    expect((await call(generalState.GET, 'GET', 'settings/general-state')).status).toBe(200);
    expect((await call(scenarios.GET, 'GET', 'scenarios')).status).toBe(200);
    // A change of the row alone needs no store, and a chat with the character in it opens and is renamed.
    expect((await call(chat.PUT, 'PUT', `chats/${chatId}`, { chat: { title: 'The lighthouse' } }, chatId)).status).toBe(200);
  } finally {
    for (const id of [vault, projectStore, general]) await repos().docMountPoints.update(id, { enabled: true } as never);
  }
});

it('a new background for a chat in a project: 409 while its store is switched off, and when it has none', async () => {
  const at = '2026-01-01T00:00:00.000Z';
  await updateInstanceSettings({ storyBackgroundsSettings: { enabled: true, defaultImageProfileId: imageProfileId } } as never);
  const id = (await repos().chats.create({
    userId: SINGLE_USER_ID, title: 'The harbour', tags: [], projectId, imageProfileId,
    participants: [{ id: randomUUID(), type: 'CHARACTER', characterId, controlledBy: 'llm', status: 'active', displayOrder: 0, isActive: true, createdAt: at, updatedAt: at }],
  } as never)).id;
  const ask = () => call(chat.POST, 'POST', `chats/${id}?action=regenerate-background`, {}, id);
  await repos().docMountPoints.update(projectStore, { enabled: false } as never);
  expect(await ask()).toMatchObject({ status: 409, body: { error: expect.stringMatching(/frozen/) } });
  getRawDatabase()!.prepare('UPDATE projects SET officialMountPointId = NULL WHERE id = ?').run(projectId);
  expect(await ask()).toMatchObject({ status: 409, body: { error: expect.stringMatching(/nowhere to be kept/) } });
});
