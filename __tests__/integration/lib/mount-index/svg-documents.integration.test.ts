/**
 * A standalone `.svg` a database store keeps as a text document (#768) is
 * still a picture: every reader that shows pictures finds it, and its caption,
 * original name and type live on its link as a blob's do. A real instance, the
 * real repositories and the real route handlers; only the vision model is a
 * stand-in.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.unmock('@/lib/plugins/provider-validation');
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});
jest.mock('@/lib/database/backends/sqlite/protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/protection'),
  startPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/llm-logs-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/llm-logs-protection'),
  startLLMLogsPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/mount-index-protection', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/mount-index-protection'),
  startMountIndexPeriodicCheckpoints: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/instance-lock', () => ({
  acquireInstanceLock: jest.fn(),
  releaseActiveInstanceLock: jest.fn(),
  releaseInstanceLock: jest.fn(),
  startLockHeartbeat: jest.fn(),
  stopLockHeartbeat: jest.fn(),
  registerInstanceLockShutdownHandler: jest.fn(),
  InstanceLockError: class InstanceLockError extends Error {},
}));

// Started and not waited for by a write, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

// A conversion back to a folder starts one, not waited for either.
jest.mock('@/lib/mount-index/watcher', () => ({
  ...jest.requireActual('@/lib/mount-index/watcher'),
  refreshMountPoint: jest.fn(async () => undefined),
}));

jest.mock('@/lib/services/markdown-renderer.service', () => ({
  renderMarkdownToHtml: jest.fn(async () => ''),
  canPreRenderMessage: () => false,
}));

jest.mock('@/lib/chat/file-attachment-fallback', () => ({
  ...jest.requireActual('@/lib/chat/file-attachment-fallback'),
  generateImageDescription: jest.fn(async () => ({ type: 'image_description', imageDescription: 'A circle on a plain ground' })),
}));
jest.mock('@/lib/file-storage/character-vault-bridge', () => ({
  ...jest.requireActual('@/lib/file-storage/character-vault-bridge'),
  getCharacterVaultStore: jest.fn(async () => ({ mountPointId: (global as Record<string, unknown>).__albumStoreId })),
}));

import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { startupState } from '@/lib/startup/startup-state';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { moveFile } from '@/lib/mount-index/file-ops';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { syncMountPoint } from '@/lib/mount-index/sync';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { loadChatFilesForLLM, uploadChatFile, type ChatFileUploadResult } from '@/lib/chat-files';
import { describeConsoleAttachments, discardConsoleAttachment, storeConsoleAttachment } from '@/lib/console-engine/attachments';
import { getConsoleUploads } from '@/lib/instance-settings';
import { autoDescribeChatImageAttachment } from '@/lib/photos/auto-describe-attachment';
import { projectChatTranscript } from '@/lib/chat/transcript-projection';
import { listChatGallery } from '@/lib/photos/chat-gallery';
import { saveLinkToCharacterGallery } from '@/lib/photos/character-gallery-service';
import { saveImageToAlbum } from '@/lib/photos/save-image-to-album';
import { generateImageDescription } from '@/lib/chat/file-attachment-fallback';
import { streamExportRecords } from '@/lib/export/ndjson-writer';
import { importDocumentStores } from '@/lib/import/quilltap-import/import-document-stores';
import { createIdMappingState } from '@/lib/import/quilltap-import/types';
import { GET as LIST_CHAT_FILES, POST as ATTACH } from '@/server/routes/v1/chats/[id]/files/route';
import { PATCH as FILES_PATCH, PUT as FILES_PUT } from '@/server/routes/v1/mount-points/[id]/files/[...path]/route';
import { PATCH as BLOBS_PATCH } from '@/server/routes/v1/mount-points/[id]/blobs/[...path]/route';
import { POST as BLOBS_POST } from '@/server/routes/v1/mount-points/[id]/blobs/route';

const BASE = 'http://localhost:3000/api/v1';
const CHAT = '00000000-0000-4000-8000-000000000060';
const svg = (n: number) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg"><circle r="${n}"/></svg>`);

let instance: RealInstance;
let storeId: string;
let folderStoreId: string;
let workDir: string;

async function makeStore(name: string, mountType: 'database' | 'filesystem' = 'database', basePath = ''): Promise<string> {
  const created = await getRepositories().docMountPoints.create({
    name, basePath, mountType, storeType: 'documents', includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null,
    conversionStatus: 'idle', conversionError: null, fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never);
  return created.id;
}

/** Store an SVG by the ordinary door and check it is a document. */
async function putSvg(relativePath: string, data: Buffer, description?: string): Promise<string> {
  const stored = await storeMountFile({
    mountPointId: storeId, relativePath, data, description,
    originalMimeType: 'image/svg+xml', originalFileName: 'My Map.svg', enqueueEmbedding: false,
  });
  expect(stored.kind).toBe('document');
  return stored.linkId!;
}

const linkAt = async (mountPointId: string, relativePath: string) =>
  (await getRepositories().docMountFileLinks.findByMountPointAndPath(mountPointId, relativePath))!;

const json = (method: string, url: string, body: unknown) =>
  new Request(`${BASE}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const patchFile = (p: string, body: unknown) =>
  FILES_PATCH(json('PATCH', `/mount-points/${storeId}/files/${p}`, body), { params: Promise.resolve({ id: storeId, path: p.split('/') }) });

beforeAll(async () => {
  instance = await startRealInstance('svg-documents');
  workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'svg-documents-work-'));
  await fs.mkdir(path.join(workDir, 'folder-store'));
  const repos = getRepositories();
  if (!(await repos.users.findById(SINGLE_USER_ID))) {
    await repos.users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  // The routes ask the start-up stand-in one thing jest.setup.ts leaves out.
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
  storeId = await makeStore('Drawings');
  folderStoreId = await makeStore('On disk', 'filesystem', path.join(workDir, 'folder-store'));
  (global as Record<string, unknown>).__albumStoreId = await makeStore('Album');
}, 240_000);

afterAll(async () => {
  delete (global as Record<string, unknown>).__albumStoreId;
  await instance?.stop();
  if (workDir) await fs.rm(workDir, { recursive: true, force: true });
});

describe('where pictures are read', () => {
  let linkId: string;

  beforeAll(async () => {
    linkId = await putSvg('art/map.svg', svg(4), 'A map of the harbour');
    const note = await storeMountFile({ mountPointId: storeId, relativePath: 'art/note.md', data: Buffer.from('# Note'), enqueueEmbedding: false });
    const repos = getRepositories();
    await repos.chats.create({ userId: SINGLE_USER_ID, title: 'T', participants: [], tags: [] } as never, { id: CHAT } as never);
    await repos.chats.addMessage(CHAT, {
      type: 'message', id: '00000000-0000-4000-8000-000000000061', role: 'ASSISTANT', content: 'Attached.',
      attachments: [linkId, note.linkId], createdAt: new Date().toISOString(),
    } as never);
  });

  it('shows an attached SVG in its message, and still not a text document', async () => {
    const repos = getRepositories();
    const transcript = await projectChatTranscript(CHAT, (await repos.chats.findById(CHAT))!, repos);
    expect(transcript.messages[0]!.attachments).toEqual([
      expect.objectContaining({
        id: linkId,
        filename: 'My Map.svg',
        mimeType: 'image/svg+xml',
        filepath: `/api/v1/mount-points/${storeId}/blobs/art/map.svg`,
        sha256: expect.any(String),
      }),
    ]);
  });

  it('lists it in the chat gallery, and as a picture among the chat\'s files', async () => {
    const gallery = await listChatGallery(CHAT, getRepositories());
    expect(gallery.map((e) => [e.id, e.filename, e.mimeType, e.source])).toEqual([
      [linkId, 'My Map.svg', 'image/svg+xml', 'attachment'],
    ]);
    const res = await LIST_CHAT_FILES(new Request(`${BASE}/chats/${CHAT}/files`), { params: Promise.resolve({ id: CHAT }) });
    const { files } = await res.json() as { files: Array<{ filename: string; mimeType: string }> };
    expect(files.map((f) => [f.filename, f.mimeType])).toEqual(expect.arrayContaining([
      ['My Map.svg', 'image/svg+xml'],
      ['note.md', 'text/markdown'],
    ]));
  });

  it('saves it to a character\'s photo album', async () => {
    const repos = getRepositories();
    const character = await repos.characters.create({ userId: SINGLE_USER_ID, name: 'Percival Odell' } as never);
    const saved = await saveLinkToCharacterGallery({ characterId: character.id, sourceLinkId: linkId, caption: 'Kept', repos });
    const link = (await repos.docMountFileLinks.findByIdWithContent(saved.linkId))!;
    expect(link).toMatchObject({ fileType: 'blob', originalMimeType: 'image/svg+xml', description: 'Kept' });
    expect(await repos.docMountBlobs.readDataByFileId(link.fileId)).toEqual(svg(4));
  });

  it('answers as a picture when a new drawing is written over the one in the album (#1008)', async () => {
    const repos = getRepositories();
    const albumId = (global as Record<string, unknown>).__albumStoreId as string;
    const sourceId = await putSvg('art/crest.svg', svg(20));
    const character = await repos.characters.create({ userId: SINGLE_USER_ID, name: 'Ottoline Fenwick' } as never);
    const saved = await saveLinkToCharacterGallery({ characterId: character.id, sourceLinkId: sourceId, caption: 'The crest', repos });
    const kept = (await repos.docMountFileLinks.findByIdWithContent(saved.linkId))!;
    const { relativePath, extractedText } = kept;
    expect(extractedText).toBeTruthy();
    const blobAt = async () => (await repos.docMountBlobs.findByMountPointAndPath(albumId, relativePath))!;
    const expectKept = async (data: Buffer) => {
      const link = (await repos.docMountFileLinks.findByIdWithContent(kept.id))!;
      expect(link).toMatchObject({ relativePath, fileType: 'blob', extractedText, description: 'The crest' });
      expect(await repos.docMountBlobs.readDataByFileId(link.fileId)).toEqual(data);
    };

    const stored = await storeMountFile({
      mountPointId: albumId, relativePath, data: svg(21), collisionStrategy: 'overwrite', enqueueEmbedding: false,
    });
    expect(stored).toMatchObject({ kind: 'blob', fileType: 'blob', linkId: kept.id, blobId: (await blobAt()).id });
    await expectKept(svg(21));

    const post = async (mountPointId: string, p: string, data: Buffer) => {
      const form = new FormData();
      form.set('file', new File([new Uint8Array(data)], 'Crest.svg', { type: 'image/svg+xml' }));
      form.set('path', p);
      const res = await BLOBS_POST(
        new Request(`${BASE}/mount-points/${mountPointId}/blobs`, { method: 'POST', body: form }),
        { params: Promise.resolve({ id: mountPointId }) },
      );
      expect(res.status).toBe(201);
      return res.json();
    };
    const uploaded = await post(albumId, relativePath, svg(22));
    expect(uploaded).not.toHaveProperty('document');
    expect(uploaded).toMatchObject({ blob: { id: (await blobAt()).id, relativePath } });
    await expectKept(svg(22));

    const put = await FILES_PUT(
      json('PUT', `/mount-points/${albumId}/files/${relativePath}`, { content: svg(23).toString('utf-8'), encoding: 'utf-8', force: true }),
      { params: Promise.resolve({ id: albumId, path: relativePath.split('/') }) },
    );
    expect(put.status).toBe(200);
    expect(await put.json()).toMatchObject({ kind: 'blob', fileType: 'blob', mimeType: 'image/svg+xml' });
    await expectKept(svg(23));

    // One with no record is still a document.
    const plain = await post(storeId, 'art/crest.svg', svg(24));
    expect(plain).toMatchObject({ document: { fileType: 'txt' } });
    expect(plain).not.toHaveProperty('blob');
  });

  const attach = async (relativePath: string) => {
    const res = await ATTACH(
      json('POST', `/chats/${CHAT}/files?action=attach-mount-file`, { mountPointId: storeId, relativePath }),
      { params: Promise.resolve({ id: CHAT }) },
    );
    const body = await res.json() as { file: { mimeType: string; url: string }; announcement: { id: string } };
    const events = await getRepositories().chats.getMessages(CHAT);
    const message = events.find((e) => (e as { id?: string }).id === body.announcement.id) as { content: string };
    return { file: body.file, content: message.content };
  };

  it('announces a newly attached SVG as a picture, with its caption', async () => {
    const { file, content } = await attach('art/map.svg');
    expect(file).toMatchObject({ mimeType: 'image/svg+xml', url: `/api/v1/mount-points/${storeId}/blobs/art/map.svg` });
    expect(content).toContain('A map of the harbour');
    expect(generateImageDescription).not.toHaveBeenCalled();
  });

  it('describes one with no caption, and keeps the description on its link', async () => {
    await putSvg('art/plain.svg', svg(5));
    const { content } = await attach('art/plain.svg');
    expect(content).toContain('A circle on a plain ground');
    const [sent] = jest.mocked(generateImageDescription).mock.calls[0]!;
    expect(Buffer.from(sent.data!, 'base64')).toEqual(svg(5));
    expect((await linkAt(storeId, 'art/plain.svg')).description).toBe('A circle on a plain ground');
  });
});

describe('one uploaded through the storage bridges (#1014)', () => {
  const CHAT_2 = '00000000-0000-4000-8000-000000000070';
  const linkOf = async (id: string) => (await getRepositories().docMountFileLinks.findByIdWithContent(id))!;
  const upload = async (data: Buffer, name = 'Harbour.svg') => {
    const file = new File([new Uint8Array(data)], name, { type: 'image/svg+xml' });
    const result = await uploadChatFile(file, CHAT_2, SINGLE_USER_ID) as ChatFileUploadResult;
    expect(result.mimeType).toBe('image/svg+xml');
    return linkOf(result.id);
  };

  beforeAll(async () => {
    await getRepositories().chats.create({ userId: SINGLE_USER_ID, title: 'U', participants: [], tags: [] } as never, { id: CHAT_2 } as never);
  });

  beforeEach(() => {
    // The upload's own background description: nothing, so each test says when one is written.
    jest.mocked(generateImageDescription).mockReset().mockResolvedValue({ type: 'unsupported', error: 'no profile' } as never);
  });

  it('is a document filed for the chat, still shown as a picture, and survives a description and an edit', async () => {
    const repos = getRepositories();
    const link = await upload(svg(40));
    expect(link).toMatchObject({ fileType: 'txt', originalFileName: 'Harbour.svg', originalMimeType: 'image/svg+xml' });
    expect((await repos.docMountDocuments.findByMountPointAndPath(link.mountPointId, link.relativePath))!.content).toBe(svg(40).toString());
    expect(await repos.docMountBlobs.findByFileId(link.fileId)).toBeNull();
    expect((await repos.docMountLinkMeta.findByLinkIds([link.id])).get(link.id)).toMatchObject({ category: 'IMAGE', source: 'UPLOADED' });
    expect((await repos.docMountLinkMeta.findLinksBySubjects([CHAT_2])).get(CHAT_2)).toContain(link.id);

    await repos.chats.addMessage(CHAT_2, {
      type: 'message', id: '00000000-0000-4000-8000-000000000071', role: 'USER', content: 'Here.',
      attachments: [link.id], createdAt: new Date().toISOString(),
    } as never);
    const transcript = await projectChatTranscript(CHAT_2, (await repos.chats.findById(CHAT_2))!, repos);
    expect(transcript.messages[0]!.attachments).toEqual([expect.objectContaining({ id: link.id, mimeType: 'image/svg+xml' })]);
    expect((await listChatGallery(CHAT_2, repos)).map((entry) => entry.id)).toContain(link.id);

    jest.mocked(generateImageDescription).mockResolvedValue({ type: 'image_description', imageDescription: 'A harbour' } as never);
    const described = await autoDescribeChatImageAttachment({ linkId: link.id, userId: SINGLE_USER_ID, repos });
    expect(described.linksUpdated).toBe(1);
    expect(await linkOf(link.id)).toMatchObject({ description: 'A harbour', chunkCount: 0 });
    expect((await linkOf(link.id)).extractedText ?? '').toBe('');

    await writeDatabaseDocument(link.mountPointId, link.relativePath, svg(41).toString());
    expect(await linkOf(link.id)).toMatchObject({ fileType: 'txt', description: 'A harbour' });
  });

  it('keeps both of two drawings with one name', async () => {
    const first = await upload(svg(42), 'Twin.svg');
    const second = await upload(svg(43), 'Twin.svg');
    expect(second.relativePath).not.toBe(first.relativePath);
    const contentOf = async (link: typeof first) =>
      (await getRepositories().docMountDocuments.findByMountPointAndPath(link.mountPointId, link.relativePath))!.content;
    expect([await contentOf(first), await contentOf(second)]).toEqual([svg(42).toString(), svg(43).toString()]);
  });

  it('stays a picture when it is over 1 MB or not UTF-8', async () => {
    const large = Buffer.concat([svg(44), Buffer.from(`<!--${'x'.repeat(1024 * 1024)}-->`)]);
    const noise = Buffer.concat([Buffer.from('<svg>'), Buffer.from([0xff, 0xfe]), Buffer.from('</svg>')]);
    for (const [data, name] of [[large, 'Large.svg'], [noise, 'Noise.svg']] as const) {
      const link = await upload(data, name);
      expect(link.fileType).toBe('blob');
      expect(await getRepositories().docMountBlobs.readDataByFileId(link.fileId)).toEqual(data);
    }
  });
});

describe('one attached in a console (#1014)', () => {
  const attachTo = (folder: string, bytes: Buffer, filename: string) =>
    storeConsoleAttachment({ folder, bytes, filename, mimeType: 'image/svg+xml', userId: SINGLE_USER_ID });

  it.each(['Brahma', 'Calliope'])('is a document in %s/, sent as its code, shown as a picture, and still its ledger entry\'s', async (folder) => {
    const repos = getRepositories();
    const attachment = await attachTo(folder, svg(50), 'Sundial.svg');
    expect(attachment).toMatchObject({ path: `${folder}/Sundial.svg`, mimeType: 'text/plain', isImage: false });
    const link = (await repos.docMountFileLinks.findByIdWithContent(attachment.id))!;
    expect(link).toMatchObject({ fileType: 'txt', relativePath: attachment.path, originalFileName: 'Sundial.svg' });
    expect((await repos.docMountDocuments.findByMountPointAndPath(link.mountPointId, link.relativePath))!.content).toBe(svg(50).toString());
    expect(await repos.docMountBlobs.findByFileId(link.fileId)).toBeNull();
    // The unsent-upload sweep deletes a file only while these still match.
    expect((await getConsoleUploads())[attachment.id]).toMatchObject({ folder, path: link.relativePath, sha256: link.sha256 });

    const [sent] = await loadChatFilesForLLM([attachment.id], { provider: 'OPENAI' });
    expect(sent).toMatchObject({ mimeType: 'text/plain', data: svg(50).toString('base64') });
    expect((await describeConsoleAttachments([attachment.id])).get(attachment.id)).toMatchObject({ isImage: true, missing: false });

    expect((await attachTo(folder, svg(51), 'Sundial.svg')).path).toBe(`${folder}/Sundial-2.svg`);
    await expect(discardConsoleAttachment(folder, attachment.id)).resolves.toBe('deleted');
  });

  it('stays a picture when it is over 1 MB', async () => {
    const large = Buffer.concat([svg(52), Buffer.from(`<!--${'x'.repeat(1024 * 1024)}-->`)]);
    const attachment = await attachTo('Brahma', large, 'Large.svg');
    expect(attachment).toMatchObject({ mimeType: 'image/svg+xml', isImage: true });
    expect((await getRepositories().docMountFileLinks.findByIdWithContent(attachment.id))!.fileType).toBe('blob');
  });
});

describe('its caption', () => {
  it('is kept from an upload, with the original name and type, and by an overwrite that gives none', async () => {
    const upload = (data: Buffer, description?: string) => {
      const form = new FormData();
      form.set('file', new File([new Uint8Array(data)], 'Chart.svg', { type: 'image/svg+xml' }));
      form.set('path', 'up/chart.svg');
      if (description !== undefined) form.set('description', description);
      return BLOBS_POST(new Request(`${BASE}/mount-points/${storeId}/blobs`, { method: 'POST', body: form }), { params: Promise.resolve({ id: storeId }) });
    };
    expect((await upload(svg(6), 'A chart')).status).toBe(201);
    const facts = { fileType: 'txt', description: 'A chart', originalFileName: 'Chart.svg', originalMimeType: 'image/svg+xml' };
    expect(await linkAt(storeId, 'up/chart.svg')).toMatchObject(facts);
    expect((await upload(svg(7))).status).toBe(201);
    expect(await linkAt(storeId, 'up/chart.svg')).toMatchObject(facts);
    expect((await upload(svg(7), '')).status).toBe(201);
    expect((await linkAt(storeId, 'up/chart.svg')).description).toBe('');
  });

  it('is edited and cleared through both routes, and once cleared the file moves to a folder store', async () => {
    await putSvg('move/plan.svg', svg(8), 'A plan');
    expect((await patchFile('move/plan.svg', { description: 'A better plan' })).status).toBe(200);
    expect((await linkAt(storeId, 'move/plan.svg')).description).toBe('A better plan');

    const toDisk = () => moveFile({
      sourceMountPointId: storeId, sourcePath: 'move/plan.svg', destMountPointId: folderStoreId, destPath: 'plan.svg',
    });
    await expect(toDisk()).rejects.toThrow('caption');
    const cleared = await BLOBS_PATCH(
      json('PATCH', `/mount-points/${storeId}/blobs/move/plan.svg`, { description: '' }),
      { params: Promise.resolve({ id: storeId, path: ['move', 'plan.svg'] }) },
    );
    expect(cleared.status).toBe(200);
    await toDisk();
    expect(await fs.readFile(path.join(workDir, 'folder-store', 'plan.svg'))).toEqual(svg(8));
  });

  it('is refused on any other text document, and with a rename that would leave it nowhere, before anything changes', async () => {
    expect((await patchFile('art/note.md', { description: 'x' })).status).toBe(400);
    await putSvg('ren/a.svg', svg(10), 'A');
    expect((await patchFile('ren/a.svg', { rename: 'ren/a.txt', description: 'B' })).status).toBe(400);
    expect((await linkAt(storeId, 'ren/a.svg')).description).toBe('A');
    expect((await patchFile('ren/a.svg', { rename: 'ren/b.svg', description: 'B' })).status).toBe(200);
    expect((await linkAt(storeId, 'ren/b.svg')).description).toBe('B');
  });

  it('is taken from its sidecar by a sync, and the next run has nothing to do', async () => {
    const target = path.join(workDir, 'sync');
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, 'map.svg'), svg(11));
    await fs.writeFile(path.join(target, 'map.svg.description.md'), 'A map from disk\n');
    const syncedId = await makeStore('Synced');
    const sync = async () => syncMountPoint((await getRepositories().docMountPoints.findById(syncedId))!, {
      targetPath: target, dryRun: false, direction: 'both', prefer: 'newer', propagateDeletes: true, useManifest: true,
    });
    const first = await sync();
    expect(first.summary).toMatchObject({ failed: 0, described: 1 });
    expect(await linkAt(syncedId, 'map.svg')).toMatchObject({ fileType: 'txt', description: 'A map from disk' });
    const second = await sync();
    expect(second.summary).toMatchObject({ failed: 0, described: 0, skipped: 0 });
  });

  it('travels in a .qtap export with the original name and type', async () => {
    const records: Array<{ kind: string; data: Record<string, unknown> }> = [];
    for await (const r of streamExportRecords({ type: 'document-stores', scope: 'selected', selectedIds: [storeId] } as never)) {
      records.push(r as never);
    }
    const of = (kind: string) => records.filter((r) => r.kind === kind).map((r) => r.data);
    const facts = { description: 'A map of the harbour', originalFileName: 'My Map.svg', originalMimeType: 'image/svg+xml' };
    expect(of('doc_mount_document').find((d) => d.relativePath === 'art/map.svg')).toMatchObject(facts);
    expect(of('doc_mount_document').find((d) => d.relativePath === 'art/note.md')).not.toHaveProperty('description');

    const idMaps = createIdMappingState();
    const warnings: string[] = [];
    await importDocumentStores(
      of('doc_mount_point') as never, of('doc_mount_folder'), of('doc_mount_document') as never, [], [],
      { conflictStrategy: 'duplicate' } as never, getRepositories(), idMaps, warnings,
    );
    expect(warnings).toEqual([]);
    expect(await linkAt(idMaps.mountPoints.get(storeId)!, 'art/map.svg')).toMatchObject({ fileType: 'txt', ...facts });
  });
});

describe('one in the album of a store converted back to a folder (#1154)', () => {
  it('keeps its record\'s chunks, and the scan finds nothing modified', async () => {
    const repos = getRepositories();
    const albumId = await makeStore('Harbor Album');
    const { relativePath, linkId } = await saveImageToAlbum({
      mountPointId: albumId, fileId: await putSvg('art/quay.svg', svg(60)), caption: 'The quay',
      attribution: { name: 'You', id: 'user-1', role: 'user' },
    });
    // A picture with no record: the same status, and no chunks.
    const plain = await storeMountFile({
      mountPointId: albumId, relativePath: 'noise.svg', originalMimeType: 'image/svg+xml', enqueueEmbedding: false,
      data: Buffer.concat([Buffer.from('<svg>'), Buffer.from([0xff, 0xfe]), Buffer.from('</svg>')]),
    });
    expect(plain.kind).toBe('blob');
    const chunksOf = async () => (await repos.docMountChunks.findByLinkId(linkId)).map(({ id, content }) => ({ id, content }));
    const before = await chunksOf();
    expect(before).toHaveLength(1);

    const folder = path.join(workDir, 'harbor-album');
    await fs.mkdir(folder);
    const { mountPoint, scanResult } = await deconvertStoreToFilesystem(albumId, folder);
    const settled = { filesScanned: 2, filesNew: 0, filesModified: 0, filesDeleted: 0, errors: [] };
    expect(scanResult).toMatchObject(settled);
    expect(await scanMountPoint(mountPoint)).toMatchObject(settled);
    expect(await linkAt(albumId, relativePath)).toMatchObject({ id: linkId, source: 'filesystem', conversionStatus: 'skipped', chunkCount: 1 });
    expect(await chunksOf()).toEqual(before);
  });
});
