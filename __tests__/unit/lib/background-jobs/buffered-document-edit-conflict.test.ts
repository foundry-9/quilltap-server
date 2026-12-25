/**
 * An autonomous turn's document edit and an edit saved while the turn ran
 * (#869), end to end over a real mount index: the job child's repository
 * proxy buffers the character's write, the user's write lands, and the parent
 * replays the job's.
 *
 * Before the fix the replay wrote the character's whole text over the user's.
 */

import path from 'path';
import { randomUUID } from 'crypto';

jest.mock('@/lib/database/repositories', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/repositories/locator', () => ({
  ...jest.requireActual('@/lib/repositories/locator'),
  getRepositories: jest.fn(),
}));
jest.mock('@/lib/database/backends/sqlite/client', () => ({ getRawDatabase: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/llm-logs-client', () => ({ getRawLLMLogsDatabase: jest.fn() }));
jest.mock('@/lib/background-jobs/host/processor-host', () => ({ sendToChild: jest.fn(() => true), notifyChild: jest.fn() }));
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) }));
jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  postLibrarianEditRefusedAnnouncement: jest.fn(async () => null),
  contentHiddenFromCharacters: (content: string) => content.includes('character_read: false'),
}));

import { getRepositories as realRepositories } from '@/lib/database/repositories';
import { getRepositories } from '@/lib/repositories/factory';
import { getRepositories as locatedRepositories } from '@/lib/repositories/locator';
import { getRawDatabase } from '@/lib/database/backends/sqlite/client';
import {
  runWithJobScope,
  flushPendingWrites,
  getChildRepositoriesProxy,
  __resetProxyCacheForTesting,
} from '@/lib/background-jobs/child/child-repositories-proxy';
import { applyWritesUnsafe } from '@/lib/background-jobs/host/job-dispatcher';
import type { ChildWritePayload } from '@/lib/background-jobs/ipc-types';
import { readDatabaseBlobForDocument, readDatabaseDocument, writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { postLibrarianEditRefusedAnnouncement } from '@/lib/services/librarian-notifications/writer';
import { sha256OfString } from '@/lib/utils/sha256';
import { DocMountFileLinksRepository } from '@/lib/database/repositories/doc-mount-file-links.repository';
import { DocMountFilesRepository } from '@/lib/database/repositories/doc-mount-files.repository';
import { DocMountFoldersRepository } from '@/lib/database/repositories/doc-mount-folders.repository';
import { DocMountDocumentsRepository } from '@/lib/database/repositories/doc-mount-documents.repository';
import { DocMountChunksRepository } from '@/lib/database/repositories/doc-mount-chunks.repository';
import { DocMountBlobsRepository } from '@/lib/database/repositories/doc-mount-blobs.repository';

// The real binding, by absolute path (the bare name is a stand-in in Jest).
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const STORE = randomUUID();
const PLAN = 'Drafts/Plan.md';
const TEXT = '# Plan\n\nMeet at the pier.\n\nBring the lamp.\n\nLeave by dawn.\n';
const refusal = jest.mocked(postLibrarianEditRefusedAnnouncement);

let db: any;
let repos: any;

/** Give both repository doors this container: the real one, or the job child's. */
function useContainer(container: unknown) {
  jest.mocked(getRepositories).mockReturnValue(container as never);
  jest.mocked(locatedRepositories).mockReturnValue(container as never);
}

const pause = () => new Promise(resolve => setTimeout(resolve, 5));
const stored = async (relativePath = PLAN) => readDatabaseDocument(STORE, relativePath);

/** Read, change and write a document, as the four edit tools do. */
async function edit(relativePath: string, change: (text: string) => string, mergeBase: 'base' | null = 'base') {
  const { content, mtime } = await readDatabaseDocument(STORE, relativePath);
  await writeDatabaseDocument(STORE, relativePath, change(content), mtime, { mergeBase: mergeBase && content });
}

/** What a job buffers: the work runs against the child's proxy and writes nothing. */
async function buffered(work: () => Promise<void>): Promise<ChildWritePayload[]> {
  process.env.QUILLTAP_JOB_CHILD = '1';
  useContainer(getChildRepositoriesProxy());
  try {
    return await runWithJobScope(`job-${randomUUID()}`, async () => {
      await work();
      return flushPendingWrites();
    });
  } finally {
    delete process.env.QUILLTAP_JOB_CHILD;
    useContainer(repos);
    // The replay's own time is later than the turn's.
    await pause();
  }
}

const apply = (writes: ChildWritePayload[], chatId: string | undefined = 'chat-1') =>
  applyWritesUnsafe('job-turn', writes, 'AUTONOMOUS_ROOM_TURN', chatId);

beforeEach(async () => {
  jest.clearAllMocks();
  __resetProxyCacheForTesting();
  db = new Database(':memory:');
  (globalThis as any).__quilltapMountIndexDatabase = db;
  (globalThis as any).__quilltapMountIndexDegraded = false;
  repos = {
    docMountFileLinks: new DocMountFileLinksRepository(),
    docMountFiles: new DocMountFilesRepository(),
    docMountFolders: new DocMountFoldersRepository(),
    docMountDocuments: new DocMountDocumentsRepository(),
    docMountChunks: new DocMountChunksRepository(),
    docMountBlobs: new DocMountBlobsRepository(),
    docMountPoints: {
      findById: async (id: string) => ({
        id, name: 'Notes', mountType: 'database', enabled: true, conversionStatus: 'idle',
        includePatterns: [], excludePatterns: [],
      }),
      refreshStats: async () => undefined,
    },
  };
  jest.mocked(realRepositories).mockReturnValue(repos);
  useContainer(repos);
  jest.mocked(getRawDatabase).mockReturnValue({ exec: jest.fn() } as never);
  await repos.docMountFiles.findBySha256('seed');
  await repos.docMountFolders.findByMountPointId('seed');
  await repos.docMountDocuments.findByFileId('seed');
  await repos.docMountChunks.findByLinkId('seed');
  await repos.docMountBlobs.findByFileId('seed');
  await repos.docMountFileLinks.findByMountPointId('seed');
  await writeDatabaseDocument(STORE, PLAN, TEXT);
  await pause();
});

afterEach(() => {
  db.close();
  delete (globalThis as any).__quilltapMountIndexDatabase;
  delete (globalThis as any).__quilltapMountIndexDegraded;
});

it('puts the character\'s edit onto the text the user saved meanwhile', async () => {
  const writes = await buffered(() => edit(PLAN, t => t.replace('the pier', 'the lighthouse')));
  await edit(PLAN, t => `${t}\nThe user adds: pack the charts.\n`);
  const users = await stored();

  await apply(writes);

  const after = await stored();
  expect(after.content).toBe(`${TEXT.replace('the pier', 'the lighthouse')}\nThe user adds: pack the charts.\n`);
  expect(after.mtime).toBeGreaterThan(users.mtime);
  const file = db.prepare('SELECT f.sha256, f.fileSizeBytes FROM doc_mount_file_links l JOIN doc_mount_files f ON f.id = l.fileId').get();
  expect(file).toEqual({ sha256: sha256OfString(after.content), fileSizeBytes: Buffer.byteLength(after.content) });
  expect(refusal).not.toHaveBeenCalled();
});

it('keeps the user\'s text and tells the chat when both changed the same line', async () => {
  const writes = await buffered(() => edit(PLAN, t => t.replace('the pier', 'the lighthouse')));
  await edit(PLAN, t => t.replace('the pier', 'the station'));
  const users = await stored();

  await apply(writes);

  expect(await stored()).toEqual(users);
  expect(refusal.mock.calls).toEqual([[{
    chatId: 'chat-1', displayTitle: 'Plan.md', filePath: PLAN, mountPoint: STORE, hiddenFromCharacters: false,
  }]]);
});

it('keeps both edits of one document in a turn, before and after a merge', async () => {
  const work = async () => {
    await edit(PLAN, t => t.replace('the pier', 'the lighthouse'));
    await pause();
    await edit(PLAN, t => t.replace('by dawn', 'by dusk'));
  };
  const both = TEXT.replace('the pier', 'the lighthouse').replace('by dawn', 'by dusk');

  await apply(await buffered(work));
  expect((await stored()).content).toBe(both);

  await writeDatabaseDocument(STORE, PLAN, TEXT);
  await pause();
  const writes = await buffered(work);
  await edit(PLAN, t => t.replace('the lamp', 'two lamps'));
  await apply(writes);
  expect((await stored()).content).toBe(both.replace('the lamp', 'two lamps'));
  expect(refusal).not.toHaveBeenCalled();
});

it('lands a later edit after an earlier one of the same document was refused, and tells of it once', async () => {
  const writes = await buffered(async () => {
    await edit(PLAN, t => t.replace('the pier', 'the lighthouse'));
    await pause();
    await edit(PLAN, t => t.replace('by dawn', 'by dusk'));
  });
  await edit(PLAN, t => t.replace('the pier', 'the station'));

  await apply(writes);

  expect((await stored()).content).toBe(TEXT.replace('the pier', 'the station').replace('by dawn', 'by dusk'));
  expect(refusal).toHaveBeenCalledTimes(1);
});

it('never merges a whole-file replacement; it is refused and told', async () => {
  const writes = await buffered(() => edit(PLAN, () => 'Rewritten.\n', null));
  await edit(PLAN, t => `${t}\nThe user's line.\n`);

  await apply(writes);

  expect((await stored()).content).toBe(`${TEXT}\nThe user's line.\n`);
  expect(refusal).toHaveBeenCalledTimes(1);
});

it('refuses a merge that would leave a JSON file broken', async () => {
  await writeDatabaseDocument(STORE, 'list.json', '{\n  "a": 1,\n\n\n  "z": 2\n}\n');
  await pause();
  const writes = await buffered(() => edit('list.json', () => '{\n  "a": 1\n\n\n}\n'));
  const users = '{\n  "a": 1,\n\n  "m": 3,\n\n  "z": 2\n}\n';
  await edit('list.json', () => users);

  await apply(writes);

  // Each side's change is on lines of its own, and the two together do not parse.
  expect((await stored('list.json')).content).toBe(users);
  expect(refusal).toHaveBeenCalledTimes(1);
});

it('refuses a merge that would leave the front matter broken', async () => {
  const base = '---\na: 1\nb: 2\nc: 3\n---\n\nText.\n';
  await writeDatabaseDocument(STORE, PLAN, base);
  await pause();
  const writes = await buffered(() => edit(PLAN, t => t.replace('c: 3\n', 'c: 3\nstatus: final\n')));
  await edit(PLAN, t => t.replace('a: 1\n', 'a: 1\nstatus: draft\n'));
  const users = await stored();

  await apply(writes);

  expect(await stored()).toEqual(users);
  expect(refusal).toHaveBeenCalledTimes(1);
});

it('does not change a document the user closed to characters meanwhile', async () => {
  const writes = await buffered(() => edit(PLAN, t => t.replace('by dawn', 'by dusk')));
  await edit(PLAN, t => `---\ncharacter_write: false\n---\n${t}`);
  const users = await stored();

  await apply(writes);

  expect(await stored()).toEqual(users);
  expect(refusal).toHaveBeenCalledTimes(1);
});

it('merges into an uploaded text file, and into a kept SVG with its record', async () => {
  const upload = (relativePath: string, text: string, mimeType: string, record?: string) =>
    repos.docMountFileLinks.linkBlobContent({
      mountPointId: STORE, relativePath, fileName: path.posix.basename(relativePath), folderId: null,
      originalFileName: 'upload', originalMimeType: mimeType, storedMimeType: mimeType,
      sha256: sha256OfString(text), data: Buffer.from(text),
      ...(record ? { extractedText: record, extractedTextSha256: sha256OfString(record), extractionStatus: 'converted' } : {}),
    });
  const change = async (relativePath: string, from: string, to: string) => {
    const read = (await readDatabaseBlobForDocument(STORE, relativePath))!;
    await writeDatabaseDocument(STORE, relativePath, read.content.replace(from, to), read.mtime, { mergeBase: read.content });
  };
  const svg = '<svg xmlns="http://www.w3.org/2000/svg">\n<circle r="4"/>\n<g/>\n<rect width="9"/>\n</svg>\n';
  await upload('notes.md', TEXT, 'text/markdown');
  await upload('photos/chart.svg', svg, 'image/svg+xml', 'Kept by Rosalind.');
  await pause();

  const writes = await buffered(async () => {
    await change('notes.md', 'the pier', 'the lighthouse');
    await change('photos/chart.svg', 'r="4"', 'r="5"');
  });
  await change('notes.md', 'by dawn', 'by dusk');
  await change('photos/chart.svg', 'width="9"', 'width="8"');
  await apply(writes);

  expect((await stored('notes.md')).content).toBe(TEXT.replace('the pier', 'the lighthouse').replace('by dawn', 'by dusk'));
  expect(await readDatabaseBlobForDocument(STORE, 'photos/chart.svg')).toMatchObject({
    source: 'blob-bytes', content: svg.replace('r="4"', 'r="5"').replace('width="9"', 'width="8"'),
  });
  expect((await repos.docMountBlobs.findByMountPointAndPath(STORE, 'photos/chart.svg')).extractedText).toBe('Kept by Rosalind.');
  expect(refusal).not.toHaveBeenCalled();
});

it('says nothing where there is no chat, and marks a document hidden from characters', async () => {
  const clash = async (users: (t: string) => string) => {
    const writes = await buffered(() => edit(PLAN, t => t.replace('the pier', 'the lighthouse')));
    await edit(PLAN, users);
    return writes;
  };
  await applyWritesUnsafe('job-sweep', await clash(t => t.replace('the pier', 'the station')), 'AUTONOMOUS_ROOM_TURN');
  expect(refusal).not.toHaveBeenCalled();

  await writeDatabaseDocument(STORE, PLAN, TEXT);
  await pause();
  await apply(await clash(t => `---\ncharacter_read: false\n---\n${t.replace('the pier', 'the station')}`));
  expect(refusal).toHaveBeenCalledWith(expect.objectContaining({ hiddenFromCharacters: true }));
});

it('replays an edit of an unchanged document exactly as the turn made it', async () => {
  const writes = await buffered(() => edit(PLAN, t => t.replace('the pier', 'the lighthouse')));
  const input = writes.find(w => w.method === 'docMountFileLinks.linkDocumentContent')!.args[0] as { lastModified: string };

  await apply(writes);

  expect(await stored()).toMatchObject({
    content: TEXT.replace('the pier', 'the lighthouse'),
    mtime: new Date(input.lastModified).getTime(),
  });
});
