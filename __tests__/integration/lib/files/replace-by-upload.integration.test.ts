/**
 * An upload that replaces a file writes the new bytes onto the file that is
 * there (S8.P4): the Files page's upload under a name already filed in the
 * folder, and "Replace" in a project chat. Before, the old file was deleted
 * first, so a write that failed lost it, and the new one had another id, so
 * every message, chat and portrait that named the old one showed nothing.
 *
 * A real instance, real routes; only the vision model is a stand-in, and a PDF's
 * conversion where a test needs a slow one.
 */

jest.unmock('@/lib/file-storage/manager');
jest.unmock('@/lib/file-storage/user-uploads-bridge');
jest.unmock('@/lib/files/tag-inheritance');
// Started and not waited for by a write, and they would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));
// A conversion to a folder starts one, not waited for either.
jest.mock('@/lib/mount-index/watcher', () => ({
  ...jest.requireActual('@/lib/mount-index/watcher'),
  refreshMountPoint: jest.fn(async () => undefined),
}));
// The real converters, which a test can hold up or have fail.
jest.mock('@/lib/mount-index/converters', () => {
  const actual = jest.requireActual('@/lib/mount-index/converters');
  return { ...actual, convertBufferToPlainText: jest.fn(actual.convertBufferToPlainText) };
});
jest.mock('@/lib/photos/auto-describe-attachment', () => ({
  autoDescribeChatImageAttachment: jest.fn(async () => ({ linksUpdated: 0, description: null })),
}));

import '../../../helpers/real-instance-mocks';
import { randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { fillDiskAt } from '../../../helpers/failing-writes';
import { getRepositories } from '@/lib/repositories/factory';
import { getServerSession } from '@/lib/auth/session';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { startupState } from '@/lib/startup/startup-state';
import { getUserUploadsStore } from '@/lib/file-storage/user-uploads-bridge';
import { enqueueEmbeddingJobsForMountPoint } from '@/lib/mount-index/embedding-scheduler';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { convertBufferToPlainText } from '@/lib/mount-index/converters';
import { linkFile, moveFile } from '@/lib/mount-index/file-ops';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { writeStoreFile } from '@/lib/mount-index/sync/apply-store';
import { deconvertStoreToFilesystem } from '@/lib/mount-index/store-admin';
import { readStoredFileBytes } from '@/lib/files/stored-file-ref';
import { findStoredFilesByLinkIds } from '@/lib/files/stored-file-records';
import { autoDescribeChatImageAttachment } from '@/lib/photos/auto-describe-attachment';
import { POST as FILES_POST } from '@/server/routes/v1/files/route';
import { POST as CHAT_FILES_POST, GET as CHAT_FILES_GET } from '@/server/routes/v1/chats/[id]/files/route';

const BASE = 'http://localhost:3000/api/v1';
const repos = () => getRepositories();
const links = () => repos().docMountFileLinks;
const meta = () => repos().docMountLinkMeta;

let instance: RealInstance;
let projectId: string;
let projectStore: string;
let firstChat: string;
let secondChat: string;
let tagId: string;
let counter = 0;

/** A small PNG, another one for each color. */
const png = (red: number) =>
  sharp({ create: { width: 8, height: 8, channels: 3, background: { r: red, g: 40, b: 90 } } }).png().toBuffer();

const fileOf = (name: string, data: Buffer | string, type: string) =>
  new File([new Uint8Array(Buffer.from(data))], name, { type });

async function answerOf(res: Response) {
  return { status: res.status, body: await res.json() as Record<string, any> };
}

const uploadToChat = async (chatId: string, file: File, answer: Record<string, string> = {}) => {
  const form = new FormData();
  form.append('file', file);
  for (const [key, value] of Object.entries(answer)) form.append(key, value);
  return answerOf(await CHAT_FILES_POST(
    new Request(`${BASE}/chats/${chatId}/files`, { method: 'POST', body: form }),
    { params: Promise.resolve({ id: chatId }) } as never,
  ));
};
const replaceInChat = (chatId: string, file: File, conflictingFileId: string) =>
  uploadToChat(chatId, file, { resolution: 'replace', conflictingFileId });

const uploadToFiles = async (file: File, fields: Record<string, string> = {}) => {
  const form = new FormData();
  form.append('file', file);
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return answerOf(await FILES_POST(new Request(`${BASE}/files?action=upload`, { method: 'POST', body: form })));
};

const filesOfChat = async (chatId: string): Promise<string[]> => {
  const res = await CHAT_FILES_GET(new Request(`${BASE}/chats/${chatId}/files`), { params: Promise.resolve({ id: chatId }) } as never);
  return ((await res.json()) as { files: Array<{ id: string }> }).files.map((f) => f.id);
};

const linkOf = (id: string) => links().findByIdWithContent(id);
const bytesOf = async (id: string) => {
  const link = await linkOf(id);
  return link ? (await readStoredFileBytes(link))?.bytes.toString('latin1') ?? null : null;
};
const subjectsOf = async (id: string) => (await meta().findSubjectsByLinkIds([id])).get(id) ?? [];
const metaOf = async (id: string) => (await meta().findByLinkIds([id])).get(id) ?? null;
const pathsIn = async (store: string) => (await links().findByMountPointId(store)).map((l) => l.relativePath).sort();

/** A disk that fills up as the new file is stored. */
const failTheWrite = () => jest.spyOn(links(), 'linkBlobContent').mockRejectedValue(new Error('database or disk is full'));
/** Do `act` once, between what the next write read and the write itself. */
const whileStoring = (act: () => Promise<unknown>) => {
  const write = links().linkBlobContent.bind(links()) as (input: never) => Promise<never>;
  jest.spyOn(links(), 'linkBlobContent').mockImplementationOnce((async (input: never) => {
    await act();
    return write(input);
  }) as never);
};

const makeStore = async (name: string, basePath: string) => (await repos().docMountPoints.create({
  name, basePath, mountType: basePath ? 'filesystem' : 'database', storeType: 'documents',
  includePatterns: [], excludePatterns: [], enabled: true,
  lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
  fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
} as never)).id;

beforeAll(async () => {
  instance = await startRealInstance('replace-by-upload');
  if (!(await repos().users.findById(SINGLE_USER_ID))) {
    await repos().users.create({ username: 'operator' } as never, { id: SINGLE_USER_ID } as never);
  }
  // The routes ask the start-up stand-in one thing jest.setup.ts leaves out.
  Object.assign(startupState, { areMigrationsComplete: () => true });
  jest.mocked(getServerSession).mockResolvedValue({ user: { id: SINGLE_USER_ID } } as never);
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  projectId = (await repos().projects.create({ name: `Harbour Survey ${counter}` } as never)).id;
  projectStore = (await repos().projects.findByIdRaw(projectId))!.officialMountPointId!;
  [firstChat, secondChat] = [randomUUID(), randomUUID()];
  for (const id of [firstChat, secondChat]) {
    await repos().chats.create({ userId: SINGLE_USER_ID, title: 'Survey', participants: [], tags: [], projectId } as never, { id } as never);
  }
  tagId = randomUUID();
  jest.mocked(autoDescribeChatImageAttachment).mockClear();
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('L159: a replace that fails leaves the file that was there', () => {
  it('on the Files page, in a project', async () => {
    const old = await uploadToFiles(fileOf('quay.txt', 'the first survey', 'text/plain'), { projectId });
    expect(old.status).toBe(201);
    failTheWrite();

    expect((await uploadToFiles(fileOf('quay.txt', 'the second survey', 'text/plain'), { projectId })).status).toBe(500);

    expect(await bytesOf(old.body.data.id)).toBe('the first survey');
    expect(await pathsIn(projectStore)).toContain('quay.txt');
  });

  it('on the Files page, outside a project', async () => {
    const old = await uploadToFiles(fileOf(`tide ${counter}.txt`, 'the first survey', 'text/plain'), { folderPath: '/Letters/' });
    failTheWrite();

    expect((await uploadToFiles(fileOf(`tide ${counter}.txt`, 'the second survey', 'text/plain'), { folderPath: '/Letters/' })).status).toBe(500);

    expect(await bytesOf(old.body.data.id)).toBe('the first survey');
  });

  it('in a chat', async () => {
    const old = await uploadToChat(firstChat, fileOf('quay.txt', 'the first survey', 'text/plain'));
    failTheWrite();

    expect((await replaceInChat(secondChat, fileOf('quay.txt', 'the second survey', 'text/plain'), old.body.file.id)).status).toBe(500);

    expect(await bytesOf(old.body.file.id)).toBe('the first survey');
    expect(await subjectsOf(old.body.file.id)).toEqual([firstChat]);
  });
});

describe('L167: "Replace" in one chat keeps the file in the others', () => {
  it('files it for both chats, and both list it', async () => {
    const old = await uploadToChat(firstChat, fileOf('quay.txt', 'the first survey', 'text/plain'));
    const asked = await uploadToChat(secondChat, fileOf('quay.txt', 'the second survey', 'text/plain'));
    expect(asked.body).toMatchObject({ duplicate: true, existingFile: { id: old.body.file.id } });

    const replaced = await replaceInChat(secondChat, fileOf('quay.txt', 'the second survey', 'text/plain'), old.body.file.id);

    expect(replaced.status).toBe(200);
    const id = replaced.body.file.id;
    expect((await subjectsOf(id)).sort()).toEqual([firstChat, secondChat].sort());
    expect(await filesOfChat(firstChat)).toEqual([id]);
    expect(await filesOfChat(secondChat)).toEqual([id]);
    expect(await bytesOf(id)).toBe('the second survey');
  });
});

describe('L168: what referred to a replaced file shows the new one', () => {
  it('keeps the id on the Files page, with its subjects and tags beside the upload\'s own', async () => {
    const other = randomUUID();
    const old = await uploadToFiles(fileOf('quay.txt', 'the first survey', 'text/plain'), {
      projectId, tags: JSON.stringify([{ tagType: 'THEME', tagId }]),
    });
    const again = await uploadToFiles(fileOf('quay.txt', 'the second survey', 'text/plain'), {
      projectId, tags: JSON.stringify([{ tagType: 'THEME', tagId: other }]),
    });

    expect(again.status).toBe(200);
    expect(again.body.data.id).toBe(old.body.data.id);
    expect(await bytesOf(old.body.data.id)).toBe('the second survey');
    expect((await metaOf(old.body.data.id))?.tags).toEqual([tagId, other]);
    expect((await subjectsOf(old.body.data.id)).sort()).toEqual([tagId, other].sort());
  });

  it('a message in another chat still finds a picture that "Replace" replaced', async () => {
    const old = await uploadToChat(firstChat, fileOf('quay.png', await png(10), 'image/png'));
    const messageId = randomUUID();
    await repos().chats.addMessage(firstChat, {
      type: 'message', id: messageId, role: 'USER', content: 'The quay.', attachments: [old.body.file.id], createdAt: new Date().toISOString(),
    } as never);
    const before = await bytesOf(old.body.file.id);

    const replaced = await replaceInChat(secondChat, fileOf('quay.png', await png(200), 'image/png'), old.body.file.id);

    expect(replaced.status).toBe(200);
    const [message] = (await repos().chats.getMessages(firstChat)) as Array<{ attachments?: string[] }>;
    const [shown] = await findStoredFilesByLinkIds(message.attachments ?? [], repos());
    expect(shown?.linkId).toBe(replaced.body.file.id);
    const now = await bytesOf(shown!.linkId);
    expect(now).toBeTruthy();
    expect(now).not.toBe(before);
  });
});

describe('what a replaced file keeps, and what goes with the old bytes', () => {
  /** A picture in the project's store that has a caption, a described text and a generation record. */
  const describedPicture = async () => {
    const id = (await uploadToChat(firstChat, fileOf('map.png', await png(10), 'image/png'))).body.file.id as string;
    await links().update(id, {
      description: 'A red harbour', descriptionUpdatedAt: new Date().toISOString(),
      extractedText: 'A red harbour', extractionStatus: 'converted',
    } as never);
    await meta().upsertLinkMeta(id, {
      meta: { category: 'IMAGE', source: 'GENERATED', width: 8, height: 8, generationPrompt: 'a red harbour', generationModel: 'paint-1', tags: [tagId], refiledFromFolder: '/maps/' } as never,
    });
    return id;
  };

  it('forgets the caption, size and generation record of the old picture, and has the new one described', async () => {
    const id = await describedPicture();
    jest.mocked(autoDescribeChatImageAttachment).mockClear();

    expect((await replaceInChat(secondChat, fileOf('map.png', await png(200), 'image/png'), id)).body.file).toMatchObject({
      id, filename: 'map.png', mimeType: 'image/webp', filepath: `/api/v1/files/${id}`,
    });

    expect(await linkOf(id)).toMatchObject({ relativePath: 'map.webp', description: '', descriptionUpdatedAt: null, extractedText: null, extractionStatus: 'none' });
    expect(await metaOf(id)).toMatchObject({
      category: 'IMAGE', source: 'UPLOADED', width: null, height: null, generationPrompt: null, generationModel: null,
      tags: [tagId], refiledFromFolder: '/maps/',
    });
    expect(autoDescribeChatImageAttachment).toHaveBeenCalledTimes(1);
    expect(autoDescribeChatImageAttachment).toHaveBeenCalledWith(expect.objectContaining({ linkId: id, chatId: secondChat }));
  });

  it('changes the name when the type changes, and not the id; an open document follows', async () => {
    const id = await describedPicture();
    await repos().chatDocuments.create({
      chatId: firstChat, filePath: 'map.webp', scope: 'document_store', mountPoint: projectStore, displayTitle: 'map.webp', isActive: true,
    } as never);

    expect((await replaceInChat(secondChat, fileOf('map.pdf', '%PDF-1.4 a chart', 'application/pdf'), id)).status).toBe(200);

    expect(await linkOf(id)).toMatchObject({ relativePath: 'map.pdf', fileName: 'map.pdf', originalFileName: 'map.pdf', fileType: 'pdf', description: '' });
    expect(await pathsIn(projectStore)).toEqual(expect.arrayContaining(['map.pdf']));
    expect(await pathsIn(projectStore)).not.toContain('map.webp');
    expect((await repos().chatDocuments.findByChatId(firstChat)).map((d) => d.filePath)).toEqual(['map.pdf']);
    expect((await subjectsOf(id)).sort()).toEqual([firstChat, secondChat].sort());
  });

  it('takes a free name when another file has the new one, also one that arrives during the write', async () => {
    const id = await describedPicture();
    const other = await uploadToFiles(fileOf('map.pdf', '%PDF-1.4 another chart', 'application/pdf'), { projectId });
    whileStoring(() => storeMountFile({ mountPointId: projectStore, relativePath: 'map (2).pdf', data: Buffer.from('%PDF-1.4 a third'), enqueueEmbedding: false }));

    await replaceInChat(secondChat, fileOf('map.pdf', '%PDF-1.4 a chart', 'application/pdf'), id);

    expect(await linkOf(id)).toMatchObject({ relativePath: 'map (3).pdf' });
    expect(await bytesOf(id)).toBe('%PDF-1.4 a chart');
    expect(await bytesOf(other.body.data.id)).toBe('%PDF-1.4 another chart');
  });

  it('only adds the subjects and tags when the bytes are the same', async () => {
    const id = await describedPicture();
    const before = await linkOf(id);
    jest.mocked(autoDescribeChatImageAttachment).mockClear();

    // The same picture under another name: "this exact file already exists".
    const again = await replaceInChat(secondChat, fileOf('chart.png', await png(10), 'image/png'), id);

    expect(again.body.file).toMatchObject({ id, filename: 'map.png' });
    expect(await linkOf(id)).toEqual(before);
    expect(await metaOf(id)).toMatchObject({ source: 'GENERATED', generationPrompt: 'a red harbour', tags: [tagId] });
    expect((await subjectsOf(id)).sort()).toEqual([firstChat, secondChat].sort());
    expect(autoDescribeChatImageAttachment).not.toHaveBeenCalled();
  });

  it('replaces the text of a text file for search, and a file that is empty', async () => {
    const id = (await uploadToChat(firstChat, fileOf('quay.txt', 'the first survey', 'text/plain'))).body.file.id;
    expect((await linkOf(id))?.extractedText).toBe('the first survey');
    await replaceInChat(secondChat, fileOf('quay.txt', 'the second survey', 'text/plain'), id);
    expect((await linkOf(id))?.extractedText).toBe('the second survey');
    expect((await replaceInChat(secondChat, fileOf('quay.txt', '', 'text/plain'), id)).body.file).toMatchObject({ id, size: 0 });
    expect((await linkOf(id))?.extractedText).toBeNull();
  });

  it('keeps a drawing a document', async () => {
    const svg = (r: number) => `<svg xmlns="http://www.w3.org/2000/svg"><circle r="${r}"/></svg>`;
    const id = (await uploadToChat(firstChat, fileOf('crest.svg', svg(1), 'image/svg+xml'))).body.file.id;
    expect((await linkOf(id))?.fileType).not.toBe('blob');
    expect((await replaceInChat(secondChat, fileOf('crest.svg', svg(2), 'image/svg+xml'), id)).body.file.id).toBe(id);
    expect((await linkOf(id))?.fileType).not.toBe('blob');
    expect(await bytesOf(id)).toBe(svg(2));
  });

  it('gives the hard links of a picture the new one and nothing of the old, and refuses one of another type', async () => {
    const id = await describedPicture();
    const sibling = await links().addLinkAt(id, { mountPointId: projectStore, relativePath: 'kept.webp', fileName: 'kept.webp', folderId: null }) as string;
    await links().bindLinkGroup(id, sibling);

    const refused = await replaceInChat(secondChat, fileOf('map.pdf', '%PDF-1.4 a chart', 'application/pdf'), id);
    expect(refused).toMatchObject({ status: 409, body: { code: 'CONFLICT' } });
    expect((await linkOf(id))?.description).toBe('A red harbour');

    expect((await replaceInChat(secondChat, fileOf('map.png', await png(200), 'image/png'), id)).status).toBe(200);
    expect(await bytesOf(sibling)).toBe(await bytesOf(id));
    expect(await linkOf(sibling)).toMatchObject({ description: '', extractedText: null, relativePath: 'kept.webp' });
    expect(await metaOf(sibling)).toMatchObject({ source: 'UPLOADED', generationPrompt: null, width: null });
    expect((await linkOf(sibling))?.linkGroupId).toBe((await linkOf(id))?.linkGroupId);
    expect(await subjectsOf(sibling)).toEqual([]);
  });

  it('leaves the caption of another file that holds the same bytes', async () => {
    const id = await describedPicture();
    const copy = await links().addLinkAt(id, { mountPointId: projectStore, relativePath: 'copy.webp', fileName: 'copy.webp', folderId: null }) as string;
    const before = await bytesOf(copy);
    await replaceInChat(secondChat, fileOf('map.png', await png(200), 'image/png'), id);
    expect(await linkOf(copy)).toMatchObject({ description: 'A red harbour' });
    expect(await bytesOf(copy)).toBe(before);
  });

  it('leaves a closed file closed when the new one cannot say', async () => {
    const id = await describedPicture();
    await links().updatePolicyFlags(id, { allowEmbed: false, allowCharacterRead: false, allowCharacterWrite: false });
    await replaceInChat(secondChat, fileOf('map.pdf', '%PDF-1.4 a chart', 'application/pdf'), id);
    expect(await linkOf(id)).toMatchObject({ relativePath: 'map.pdf', allowCharacterRead: false, allowEmbed: false });
  });

  it('does not take a caption that was being written for the old picture', async () => {
    const id = await describedPicture();
    const old = (await repos().docMountBlobs.findByLinkId(id))!;
    // Another file holds the old bytes, so its blob is still there.
    await links().addLinkAt(id, { mountPointId: projectStore, relativePath: 'copy.webp', fileName: 'copy.webp', folderId: null });
    await replaceInChat(secondChat, fileOf('map.png', await png(200), 'image/png'), id);
    expect(await repos().docMountBlobs.updateDescription(old.id, 'A red harbour, again', id)).toBeNull();
    expect((await linkOf(id))?.description).toBe('');
  });
});

describe('what changes while a file is replaced', () => {
  it('follows a file that is moved to another folder meanwhile', async () => {
    const id = (await uploadToChat(firstChat, fileOf('quay.txt', 'the first survey', 'text/plain'))).body.file.id;
    whileStoring(() => moveFile({ sourceMountPointId: projectStore, sourcePath: 'quay.txt', destMountPointId: projectStore, destPath: 'Old/quay.txt' }));

    expect((await replaceInChat(secondChat, fileOf('quay.txt', 'the second survey', 'text/plain'), id)).body.file.id).toBe(id);

    expect(await linkOf(id)).toMatchObject({ relativePath: 'Old/quay.txt' });
    expect(await bytesOf(id)).toBe('the second survey');
    expect(await pathsIn(projectStore)).not.toContain('quay.txt');
  });

  it('stores the upload as a new file when the old one is deleted meanwhile', async () => {
    const id = (await uploadToFiles(fileOf('quay.txt', 'the first survey', 'text/plain'), { projectId })).body.data.id;
    whileStoring(() => links().deleteWithGC(id));

    const again = await uploadToFiles(fileOf('quay.txt', 'the second survey', 'text/plain'), { projectId });

    expect(again.status).toBe(201);
    expect(again.body.data.id).not.toBe(id);
    expect(await bytesOf(again.body.data.id)).toBe('the second survey');
  });

  it('leaves the bytes, the caption and the subjects alone when the filing fails', async () => {
    const id = (await uploadToChat(firstChat, fileOf('quay.txt', 'the first survey', 'text/plain'))).body.file.id;
    await links().update(id, { description: 'The quay' } as never);
    const { getRawMountIndexDatabase } = jest.requireActual('@/lib/database/backends/sqlite/mount-index-client');
    const db = getRawMountIndexDatabase();
    db.exec(`CREATE TRIGGER no_subjects BEFORE INSERT ON doc_mount_link_subjects BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`);
    try {
      expect((await replaceInChat(secondChat, fileOf('quay.txt', 'the second survey', 'text/plain'), id)).status).toBe(500);
    } finally {
      db.exec('DROP TRIGGER no_subjects');
    }
    expect(await bytesOf(id)).toBe('the first survey');
    expect(await linkOf(id)).toMatchObject({ description: 'The quay' });
  });

  it('does not take a failed read for "no such file"', async () => {
    const id = (await uploadToChat(firstChat, fileOf('quay.txt', 'the first survey', 'text/plain'))).body.file.id;
    const paths = await pathsIn(projectStore);
    // As the repositories fail: empty to an ordinary caller, an error to a strict one.
    const { strictRepositoryFailuresActive } = jest.requireActual('@/lib/database/repositories/strict-failures');
    const failing = <T,>(empty: T) => async () => {
      if (strictRepositoryFailuresActive()) throw new Error('disk I/O error');
      return empty;
    };
    jest.spyOn(links(), 'findByIdWithContent').mockImplementation(failing(null));
    expect((await replaceInChat(secondChat, fileOf('quay.txt', 'the second survey', 'text/plain'), id)).status).toBe(500);
    jest.restoreAllMocks();
    jest.spyOn(meta(), 'findInMountPoints').mockImplementation(failing([]));
    expect((await uploadToFiles(fileOf('quay.txt', 'the second survey', 'text/plain'), { projectId })).status).toBe(500);
    jest.restoreAllMocks();
    expect(await pathsIn(projectStore)).toEqual(paths);
  });

  it('answers 409 when the store takes no writes, and stores nothing anywhere', async () => {
    // A file filed for the project outside its own store.
    const other = await makeStore(`Archive ${counter}`, '');
    const { linkId: id } = await storeMountFile({
      mountPointId: other, relativePath: 'quay.pdf', data: Buffer.from('%PDF-1.4 old'), enqueueEmbedding: false,
    });
    await meta().addSubjects(id!, [projectId]);
    await repos().docMountPoints.update(other, { enabled: false });
    const paths = await pathsIn(projectStore);
    const file = () => fileOf('quay.pdf', '%PDF-1.4 new', 'application/pdf');

    const { body } = await uploadToChat(firstChat, file());
    expect(body).toMatchObject({ duplicate: true, existingFile: { id } });
    expect(await replaceInChat(firstChat, file(), id!)).toMatchObject({ status: 409, body: { code: 'CONFLICT' } });

    expect(await bytesOf(id!)).toBe('%PDF-1.4 old');
    expect(await pathsIn(projectStore)).toEqual(paths);
    // Replaced where it is once the store takes writes.
    await repos().docMountPoints.update(other, { enabled: true });
    expect((await replaceInChat(firstChat, file(), id!)).body.file.id).toBe(id);
    expect(await bytesOf(id!)).toBe('%PDF-1.4 new');
    expect(await pathsIn(projectStore)).toEqual(paths);
  });

  it('two replaces at once leave one of the two files, with the subjects of both', async () => {
    const id = (await uploadToChat(firstChat, fileOf('quay.txt', 'the first survey', 'text/plain'))).body.file.id;
    const answers = await Promise.all([firstChat, secondChat].map((chat, i) =>
      replaceInChat(chat, fileOf('quay.txt', `the later survey ${i}`, 'text/plain'), id)));
    expect(answers.map((a) => a.body.file.id)).toEqual([id, id]);
    expect(await bytesOf(id)).toMatch(/^the later survey [01]$/);
    expect((await subjectsOf(id)).sort()).toEqual([firstChat, secondChat].sort());
  });
});

describe('text still being taken from the old bytes when they are replaced', () => {
  it.each([
    ['is converted, and another file holds the old bytes', true, true],
    ['cannot be converted, and another file holds the old bytes', true, false],
    ['is converted, and the old bytes are gone', false, true],
    ['cannot be converted, and the old bytes are gone', false, false],
  ])('is not written to the new file: it %s', async (_name, shared, converts) => {
    // Bytes of its own for each case: a file of an earlier one would hold them too.
    const [first, slowly, last] = ['first', 'slow', 'last and longest'].map((which) => `the ${which} chart ${counter}`);
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let begun = () => {};
    const converting = new Promise<void>((resolve) => { begun = resolve; });
    const real = jest.mocked(convertBufferToPlainText).getMockImplementation()!;
    jest.mocked(convertBufferToPlainText).mockImplementation(async (bytes) => {
      const text = bytes.toString('latin1').replace('%PDF-1.4 ', '');
      if (text !== slowly) return text;
      begun();
      await held;
      if (!converts) throw new Error('bad XRef entry');
      return text;
    });
    try {
      const chart = (text: string) => fileOf('chart.pdf', `%PDF-1.4 ${text}`, 'application/pdf');
      const id = (await uploadToChat(firstChat, chart(first))).body.file.id;
      const slow = replaceInChat(firstChat, chart(slowly), id);
      await converting;
      if (shared) {
        await links().addLinkAt(id, { mountPointId: projectStore, relativePath: 'copy.pdf', fileName: 'copy.pdf', folderId: null });
      }
      expect((await replaceInChat(secondChat, chart(last), id)).status).toBe(200);
      release();
      expect((await slow).status).toBe(200);

      expect(await bytesOf(id)).toBe(`%PDF-1.4 ${last}`);
      expect(await linkOf(id)).toMatchObject({
        extractedText: last, extractionStatus: 'converted', extractionError: null,
        conversionStatus: 'converted', plainTextLength: last.length,
      });
    } finally {
      release();
      jest.mocked(convertBufferToPlainText).mockImplementation(real);
    }
  });
});

describe('L337: the other names of a hard-linked upload are read again with it, without a restart', () => {
  const PDF = '%PDF-1.4 ';
  let shelf: string;
  let real: typeof convertBufferToPlainText;

  beforeEach(async () => {
    shelf = await makeStore(`Reading room ${counter}`, '');
    real = jest.mocked(convertBufferToPlainText).getMockImplementation()!;
    jest.mocked(convertBufferToPlainText).mockImplementation(async (bytes) => bytes.toString('latin1').replace(PDF, ''));
  });

  afterEach(() => {
    jest.mocked(convertBufferToPlainText).mockImplementation(real);
  });

  /** An upload in the project's store, and hard links of it in a second store. */
  const linkedUpload = async (name: string, bytes: string, type: string, names = [`other-${name}`]) => {
    const id = (await uploadToChat(firstChat, fileOf(name, bytes, type))).body.file.id as string;
    const others: string[] = [];
    for (const destPath of names) {
      await linkFile({ sourceMountPointId: projectStore, sourcePath: name, destMountPointId: shelf, destPath });
      others.push((await links().findByMountPointAndPath(shelf, destPath))!.id);
    }
    return { id, others };
  };
  const chunksOf = async (id: string) => (await repos().docMountChunks.findByLinkId(id)).map((chunk) => chunk.content).join('\n');
  /** The follow-up of an upload is not waited for by the request. */
  const chunksOnceSettled = async (id: string, text: string) => {
    for (let i = 0; i < 100 && !(await chunksOf(id)).includes(text); i += 1) await new Promise((done) => { setTimeout(done, 20); });
    return chunksOf(id);
  };
  const expectRead = async (ids: string[], text: string, stored = text) => {
    for (const id of ids) {
      expect(await bytesOf(id)).toBe(stored);
      expect(await linkOf(id)).toMatchObject({ extractedText: text, extractionStatus: 'converted', conversionStatus: 'converted' });
      expect(await chunksOnceSettled(id, text)).toBe(text);
    }
  };

  it.each([
    ['a text file', 'quay.txt', 'text/plain', ''],
    ['a PDF', 'quay.pdf', 'application/pdf', PDF],
  ])('%s that is replaced', async (_what, name, type, prefix) => {
    const { id, others } = await linkedUpload(name, `${prefix}the first survey ${counter}`, type);
    expect((await replaceInChat(secondChat, fileOf(name, `${prefix}the second survey ${counter}`, type), id)).status).toBe(200);
    await expectRead([id, ...others], `the second survey ${counter}`, `${prefix}the second survey ${counter}`);
  });

  it.each([
    ['a text file', 'quay.txt', 'text/plain', ''],
    ['a PDF', 'quay.pdf', 'application/pdf', PDF],
  ])('%s that is written over at its path', async (_what, name, type, prefix) => {
    const { id, others } = await linkedUpload(name, `${prefix}the first survey ${counter}`, type);
    await storeMountFile({
      mountPointId: projectStore, relativePath: name, data: Buffer.from(`${prefix}the second survey ${counter}`),
      originalMimeType: type, treatNativeTextAsDocument: false, force: true,
    });
    await expectRead([id, ...others], `the second survey ${counter}`, `${prefix}the second survey ${counter}`);
  });

  it('a PDF that a directory sync writes', async () => {
    const { id, others } = await linkedUpload('quay.pdf', `${PDF}the first survey ${counter}`, 'application/pdf');
    await writeStoreFile(projectStore, 'quay.pdf', Buffer.from(`${PDF}the second survey ${counter}`), {});
    await expectRead([id, ...others], `the second survey ${counter}`, `${PDF}the second survey ${counter}`);
  });

  it('converts the bytes once, however many names they have', async () => {
    const { id, others } = await linkedUpload('quay.pdf', `${PDF}the first survey ${counter}`, 'application/pdf', ['one.pdf', 'two.pdf', 'three.pdf']);
    jest.mocked(convertBufferToPlainText).mockClear();
    jest.mocked(enqueueEmbeddingJobsForMountPoint).mockClear();
    await replaceInChat(secondChat, fileOf('quay.pdf', `${PDF}the second survey ${counter}`, 'application/pdf'), id);
    await expectRead([id, ...others], `the second survey ${counter}`, `${PDF}the second survey ${counter}`);
    expect(convertBufferToPlainText).toHaveBeenCalledTimes(1);
    expect(enqueueEmbeddingJobsForMountPoint).toHaveBeenCalledWith(shelf);
  });

  it('says on every name that the new bytes cannot be read, and keeps no text of the old ones', async () => {
    const { id, others } = await linkedUpload('quay.pdf', `${PDF}the first survey ${counter}`, 'application/pdf');
    jest.mocked(convertBufferToPlainText).mockRejectedValue(new Error('bad XRef entry'));
    expect((await replaceInChat(secondChat, fileOf('quay.pdf', `${PDF}broken ${counter}`, 'application/pdf'), id)).status).toBe(200);
    for (const link of [id, ...others]) {
      expect(await linkOf(link)).toMatchObject({ extractedText: null, extractionStatus: 'failed' });
      expect(await chunksOf(link)).toBe('');
    }
  });

  it('a name whose text cannot be stored does not fail the upload, or the names after it', async () => {
    const { id, others } = await linkedUpload('quay.txt', `the first survey ${counter}`, 'text/plain', ['one.txt', 'two.txt']);
    const { getRawMountIndexDatabase } = jest.requireActual('@/lib/database/backends/sqlite/mount-index-client');
    const db = getRawMountIndexDatabase();
    db.exec(`CREATE TRIGGER no_text BEFORE UPDATE OF extractedText ON doc_mount_file_links
      WHEN NEW.id = '${others[0]}' AND NEW.extractedText IS NOT NULL BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END`);
    try {
      expect((await replaceInChat(secondChat, fileOf('quay.txt', `the second survey ${counter}`, 'text/plain'), id)).status).toBe(200);
      await expectRead([id, others[1]], `the second survey ${counter}`);
    } finally {
      db.exec('DROP TRIGGER no_text');
    }
    expect(await linkOf(others[0])).toMatchObject({ extractedText: null, extractionStatus: 'none' });
  });
});

describe('a file in a folder on disk', () => {
  let root: string;
  let shelf: string;
  let id: string;

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'replace-by-upload-')));
    shelf = await makeStore(`Shelf ${counter}`, root);
    id = (await storeMountFile({ mountPointId: shelf, relativePath: 'tides.txt', data: Buffer.from('the old table'), enqueueEmbedding: false })).linkId!;
    expect((await linkOf(id))?.source).toBe('filesystem');
    await links().update(id, { description: 'High water' } as never);
    await meta().addLinkMeta(id, { meta: { category: 'DOCUMENT', source: 'IMPORTED', tags: [tagId] } as never, subjects: [projectId, firstChat] });
  });

  afterEach(async () => {
    await repos().docMountPoints.update(shelf, { enabled: false });
    await fs.rm(root, { recursive: true, force: true });
  });

  it('is replaced where it stands', async () => {
    const replaced = await replaceInChat(secondChat, fileOf('tides.txt', 'the new table', 'text/plain'), id);

    expect(replaced.body.file).toMatchObject({ id, filename: 'tides.txt' });
    expect(await fs.readFile(path.join(root, 'tides.txt'), 'utf-8')).toBe('the new table');
    expect(await fs.readdir(root)).toEqual(['tides.txt']);
    expect(await linkOf(id)).toMatchObject({ relativePath: 'tides.txt', description: '' });
    expect(await metaOf(id)).toMatchObject({ source: 'UPLOADED', category: 'ATTACHMENT', tags: [tagId] });
    expect((await subjectsOf(id)).sort()).toEqual([projectId, firstChat, secondChat].sort());
    expect(await pathsIn(projectStore)).not.toContain('tides.txt');
  });

  it('is not replaced by a file of another type', async () => {
    expect(await replaceInChat(secondChat, fileOf('tides.pdf', '%PDF-1.4 a table', 'application/pdf'), id))
      .toMatchObject({ status: 409, body: { code: 'CONFLICT' } });
    expect(await fs.readFile(path.join(root, 'tides.txt'), 'utf-8')).toBe('the old table');
    expect(await linkOf(id)).toMatchObject({ description: 'High water' });
  });

  it.each([
    ['Quilltap made', () => linkFile({ sourceMountPointId: shelf, sourcePath: 'tides.txt', destMountPointId: shelf, destPath: 'other.txt' })],
    ['another program made', () => fs.link(path.join(root, 'tides.txt'), path.join(root, 'other.txt'))],
  ])('is replaced under every name when it has a hard link that %s, and nothing of the old one stays', async (_name, makeLink) => {
    await makeLink();
    await scanMountPoint((await repos().docMountPoints.findById(shelf))!);
    const other = (await links().findByMountPointAndPath(shelf, 'other.txt'))!;
    await links().update(other.id, { description: 'High water' } as never);
    await meta().addLinkMeta(other.id, {
      meta: { category: 'DOCUMENT', source: 'GENERATED', tags: [tagId], width: 8, height: 8, generationPrompt: 'a table of tides' } as never, subjects: [firstChat],
    });
    const { linkGroupId } = (await linkOf(id))!;

    // Its own bytes: nothing is written, so it is filed as any file is.
    expect((await replaceInChat(secondChat, fileOf('tides.txt', 'the old table', 'text/plain'), id)).status).toBe(200);
    expect(await linkOf(other.id)).toMatchObject({ description: 'High water' });

    const replaced = await replaceInChat(secondChat, fileOf('tides.txt', 'the new table', 'text/plain'), id);

    expect(replaced).toMatchObject({ status: 200, body: { file: { id } } });
    for (const name of ['tides.txt', 'other.txt']) {
      expect(await fs.readFile(path.join(root, name), 'utf-8')).toBe('the new table');
    }
    expect((await fs.stat(path.join(root, 'tides.txt'))).nlink).toBe(2);
    expect((await fs.readdir(root)).sort()).toEqual(['other.txt', 'tides.txt']);
    for (const link of [id, other.id]) {
      expect(await linkOf(link)).toMatchObject({ description: '', linkGroupId });
      expect((await repos().docMountChunks.findByLinkId(link)).map((chunk) => chunk.content).join()).toContain('the new table');
    }
    expect((await linkOf(other.id))?.sha256).toBe((await linkOf(id))?.sha256);
    // The other name is filed as it was; only what described the old bytes has gone.
    expect(await metaOf(other.id)).toMatchObject({ source: 'UPLOADED', category: 'DOCUMENT', tags: [tagId], width: null, height: null, generationPrompt: null });
    expect(await subjectsOf(other.id)).toEqual([firstChat]);
  });

  it('keeps its bytes, its caption and its hard link when the disk fills up', async () => {
    await linkFile({ sourceMountPointId: shelf, sourcePath: 'tides.txt', destMountPointId: shelf, destPath: 'other.txt' });
    await fillDiskAt('the new table');
    expect((await replaceInChat(secondChat, fileOf('tides.txt', 'the new table', 'text/plain'), id)).status).toBe(500);
    for (const name of ['tides.txt', 'other.txt']) {
      expect(await fs.readFile(path.join(root, name), 'utf-8')).toBe('the old table');
    }
    expect(await linkOf(id)).toMatchObject({ description: 'High water' });
    expect(await subjectsOf(id)).not.toContain(secondChat);
  });

  it('is refused, and nothing changes, when a hard link of it is in a store that is switched off', async () => {
    const elsewhere = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'replace-by-upload-off-')));
    const off = await makeStore(`Switched off ${counter}`, elsewhere);
    await fs.link(path.join(root, 'tides.txt'), path.join(elsewhere, 'kept.txt'));
    await scanMountPoint((await repos().docMountPoints.findById(off))!);
    const kept = (await links().findByMountPointAndPath(off, 'kept.txt'))!;
    await links().update(kept.id, { description: 'Kept as it was' } as never);
    const before = await linkOf(kept.id);
    await repos().docMountPoints.update(off, { enabled: false });
    try {
      expect(await replaceInChat(secondChat, fileOf('tides.txt', 'the new table', 'text/plain'), id))
        .toMatchObject({ status: 409, body: { code: 'CONFLICT', error: expect.stringContaining(`Switched off ${counter}`) } });
      expect(await fs.readFile(path.join(elsewhere, 'kept.txt'), 'utf-8')).toBe('the old table');
      expect(await linkOf(kept.id)).toEqual(before);
      expect(await linkOf(id)).toMatchObject({ description: 'High water' });
    } finally {
      await fs.rm(elsewhere, { recursive: true, force: true });
    }
  });

  it('leaves the caption of a former hard link that has a text of its own by now', async () => {
    await linkFile({ sourceMountPointId: shelf, sourcePath: 'tides.txt', destMountPointId: shelf, destPath: 'other.txt' });
    const other = (await links().findByMountPointAndPath(shelf, 'other.txt'))!;
    await links().update(other.id, { description: 'Low water' } as never);
    // An editor that saves by replacing the file splits the two; the group stays.
    await fs.writeFile(path.join(root, 'new.tmp'), 'their own table');
    await fs.rename(path.join(root, 'new.tmp'), path.join(root, 'other.txt'));
    expect((await replaceInChat(secondChat, fileOf('tides.txt', 'the new table', 'text/plain'), id)).status).toBe(200);
    expect(await fs.readFile(path.join(root, 'other.txt'), 'utf-8')).toBe('their own table');
    expect(await linkOf(other.id)).toMatchObject({ description: 'Low water' });
  });

  it('a picture whose store was turned into a folder keeps the bytes that were uploaded, and stays closed', async () => {
    const drawer = await makeStore(`Drawer ${counter}`, '');
    const picture = (await storeMountFile({ mountPointId: drawer, relativePath: 'map.png', data: await png(10), transcodeImages: false, enqueueEmbedding: false })).linkId!;
    const { relativePath } = (await linkOf(picture))!;
    const target = path.join(root, 'drawer');
    await fs.mkdir(target);
    await deconvertStoreToFilesystem(drawer, target);
    await links().updatePolicyFlags(picture, { allowEmbed: false, allowCharacterRead: false, allowCharacterWrite: false });
    const bytes = await sharp(await png(200)).webp().toBuffer();
    expect(relativePath).toBe('map.webp');

    expect((await replaceInChat(secondChat, fileOf(relativePath, bytes, 'image/webp'), picture)).status).toBe(200);

    expect(await fs.readFile(path.join(target, relativePath))).toEqual(bytes);
    expect(await linkOf(picture)).toMatchObject({ id: picture, description: '', allowCharacterRead: false });
    await repos().docMountPoints.update(drawer, { enabled: false });
  });

  it('an upload the folder store keeps in the database is replaced there', async () => {
    const held = await storeMountFile({
      mountPointId: shelf, relativePath: 'held.pdf', data: Buffer.from('%PDF-1.4 old'), assetStorage: 'database', enqueueEmbedding: false,
    });
    expect((await replaceInChat(secondChat, fileOf('plan.txt', 'a plan', 'text/plain'), held.linkId!)).body.file.id).toBe(held.linkId);
    expect(await linkOf(held.linkId!)).toMatchObject({ relativePath: 'plan.txt', source: 'database' });
    expect(await fs.readdir(root)).toEqual(['tides.txt']);
  });
});
