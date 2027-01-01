/**
 * `doc_list_files` and `doc_grep` take a path by the rules of the store it is in
 * (refactor 5.1, S10.P5). The listing took no notice of `recursive: false` in a
 * database-backed store (L189), and the search matched its path as a bare prefix:
 * `lore` missed `Lore/`, and `Notes` also searched `Notes-archive/` (L190). The same
 * table of questions is asked of both kinds of store, with one set of answers.
 */

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { getGeneralMountPointId } from '@/lib/instance-settings';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { getRepositories } from '@/lib/repositories/factory';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { sha256OfString } from '@/lib/utils/sha256';

type Kind = 'database' | 'filesystem';

let instance: RealInstance;
/** Whether two spellings in other letter case are one file on this machine's disk. */
let diskFoldsCase: boolean;
let kind: Kind;
let root: string;
let store: string;
let counter = 0;

const OPERATOR = { userId: 'user-1', operatorOverride: true };
/** A character whose reach is this store, as a member of its project would have it. */
const character = () => ({
  userId: 'user-1',
  characterId: 'char-mirela',
  mountPool: {
    characterMountPointId: null, participantMountPointIds: [], groupMountPointIds: [],
    projectMountPointIds: [store], globalMountPointId: null,
  },
});

interface ToolAnswer {
  success: boolean;
  error?: string;
  result?: { files?: Array<{ path: string; kind?: string }>; matches?: Array<{ path: string }> };
}

const ask = async (tool: string, input: object, context: object = OPERATOR) => await executeDocEditTool(
  tool as never, { scope: 'document_store', mount_point: store, ...input } as never, context as never) as ToolAnswer;

/** What a listing names: folders with a slash after them. */
async function listed(input: object = {}, context?: object) {
  const answer = await ask('doc_list_files', input, context);
  expect(answer).toMatchObject({ success: true });
  return answer.result!.files!.map((file) => (file.kind === 'folder' ? `${file.path}/` : file.path)).sort();
}

/** The files a search for `lantern` finds it in. */
async function found(input: object = {}, context?: object) {
  const answer = await ask('doc_grep', { query: 'lantern', ...input }, context);
  expect(answer).toMatchObject({ success: true });
  return answer.result!.matches!.map((match) => match.path).sort();
}

/** Put a document in the store the way its kind keeps one. */
async function write(relativePath: string, text = 'A lantern.') {
  if (kind === 'database') {
    await writeDatabaseDocument(store, relativePath, text);
    return;
  }
  await fs.mkdir(path.join(root, path.dirname(relativePath)), { recursive: true });
  await fs.writeFile(path.join(root, relativePath), text);
}

/** Put an upload in the store that the database keeps, whichever kind the store is. */
async function upload(relativePath: string, text = 'A lantern.') {
  await storeMountFile({
    mountPointId: store, relativePath, data: Buffer.from(`the bytes of ${relativePath}`), originalMimeType: 'application/pdf',
    transcodeImages: false, extractText: false, treatNativeTextAsDocument: false, assetStorage: 'database',
  });
  const { docMountBlobs, docMountFileLinks } = getRepositories();
  const blob = (await docMountBlobs.findByMountPointAndPath(store, relativePath))!;
  const link = (await docMountFileLinks.findByMountPointAndPath(store, relativePath))!;
  await docMountBlobs.updateExtractedText(blob.id, {
    extractedText: text, extractedTextSha256: sha256OfString(text), extractionStatus: 'converted',
  }, link.id);
}

async function openStore(mountType: Kind) {
  counter += 1;
  kind = mountType;
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'list-and-search-')));
  store = (await getRepositories().docMountPoints.create({
    name: `Shelf ${counter}`, basePath: mountType === 'database' ? '' : root, mountType, storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
}

beforeAll(async () => {
  instance = await startRealInstance('list-and-search-paths');
  const probe = await fs.mkdtemp(path.join(os.tmpdir(), 'list-and-search-probe-'));
  await fs.writeFile(path.join(probe, 'probe'), '');
  diskFoldsCase = await fs.stat(path.join(probe, 'PROBE')).then(() => true, () => false);
  await fs.rm(probe, { recursive: true, force: true });
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

const IN_LORE = ['Lore/Old/pier.md', 'Lore/Old/tides.pdf', 'Lore/harbor.md'];
const IN_NOTES = ['Notes/chart.pdf', 'Notes/plan.md'];

describe.each(['database', 'filesystem'] as const)('a path to list or search, in a %s store', (mountType) => {
  beforeEach(async () => {
    await openStore(mountType);
    for (const at of ['top.md', 'Notes.md', 'Notes/plan.md', 'Notes-archive/plan.md', 'Lore/harbor.md', 'Lore/Old/pier.md']) await write(at);
    // `Annex/` is there through an upload alone.
    for (const at of ['Notes/chart.pdf', 'Notes-archive/chart.pdf', 'Lore/Old/tides.pdf', 'Annex/Deep/map.pdf']) await upload(at);
  });

  it('recursive: false lists one level', async () => {
    expect(await listed({ recursive: false })).toEqual(['Annex/', 'Lore/', 'Notes-archive/', 'Notes.md', 'Notes/', 'top.md']);
    expect(await listed({ folder: 'Lore', recursive: false })).toEqual(['Lore/Old/', 'Lore/harbor.md']);
    expect(await listed({ folder: 'Lore/Old', recursive: false })).toEqual(['Lore/Old/pier.md', 'Lore/Old/tides.pdf']);
    expect(await listed({ folder: 'Annex', recursive: false })).toEqual(['Annex/Deep/']);
    expect(await listed({ recursive: false, pattern: '*.md' }).then((all) => all.filter((at) => !at.endsWith('/')))).toEqual(['Notes.md', 'top.md']);
    expect(await listed({ recursive: false }, character())).toEqual(['Annex/', 'Lore/', 'Notes-archive/', 'Notes.md', 'Notes/', 'top.md']);
  });

  it('every level is listed without it', async () => {
    const all = ['Lore/Old/', ...IN_LORE].sort();
    expect(await listed({ folder: 'Lore' })).toEqual(all);
    expect(await listed({ folder: 'Lore', recursive: true })).toEqual(all);
    expect(await listed()).toHaveLength(16);
  });

  it.each(['Lore', 'Lore/', './Lore', './Lore/', 'Lore//', './/Lore', 'Lore\\'])('%s is the folder Lore', async (typed) => {
    expect(await found({ path: typed })).toEqual(IN_LORE);
    expect(await listed({ folder: typed })).toEqual(['Lore/Old/', ...IN_LORE].sort());
  });

  it.each(['lore', './LORE'])('%s is the folder Lore where the store says so', async (typed) => {
    // A database store folds the letters A to Z. In a folder the disk decides, for the files on it.
    const one = mountType === 'database' || diskFoldsCase;
    const onlyUpload = ['Lore/Old/tides.pdf'];
    expect(await found({ path: typed })).toEqual(one ? IN_LORE : onlyUpload);
    expect(await listed({ folder: typed }).then((all) => all.filter((at) => !at.endsWith('/')))).toEqual(one ? IN_LORE : onlyUpload);
  });

  it.each([
    ['/Lore', 'Path must be relative, not absolute'],
    ['/', 'Path must be relative, not absolute'],
    ['Lore/../Notes', 'Path contains traversal segments (..)'],
    ['..\\Lore', 'Path contains traversal segments (..)'],
  ])('%s is refused in the same words by both tools', async (typed, words) => {
    for (const mount_point of [store, undefined]) {
      expect(await ask('doc_grep', { query: 'lantern', path: typed, mount_point })).toMatchObject({ success: false, error: words });
      expect(await ask('doc_list_files', { folder: typed, mount_point })).toMatchObject({ success: false, error: words });
    }
  });

  it('a folder is not every path that begins with its name', async () => {
    expect(await found({ path: 'Notes' })).toEqual(IN_NOTES);
    expect(await found({ path: 'Notes/' })).toEqual(IN_NOTES);
    expect(await listed({ folder: 'Notes' })).toEqual(IN_NOTES);
    expect(await found({ path: 'Not' })).toEqual([]);
    expect(await found({ path: 'Notes/pl' })).toEqual([]);
  });

  it('a path to one file searches that file', async () => {
    expect(await found({ path: 'Notes.md' })).toEqual(['Notes.md']);
    expect(await found({ path: 'Notes/plan.md' })).toEqual(['Notes/plan.md']);
    expect(await found({ path: './Notes//chart.pdf' })).toEqual(['Notes/chart.pdf']);
    await write('Notes/plan.md.md');
    expect(await found({ path: 'Notes/plan.md' })).toEqual(['Notes/plan.md']);
  });

  it.each(['', '.', './'])('"%s" is the whole store', async (typed) => {
    expect(await found({ path: typed })).toHaveLength(10);
    expect(await listed({ folder: typed })).toHaveLength(16);
  });

  it('a hidden folder is looked in when it is named', async () => {
    await write('Lore/.drafts/reef.md');
    await write('Lore/.drafts/keeper.md', '---\ncharacter_read: false\n---\nThe lantern keeper lied.');
    await upload('Lore/.drafts/quay.pdf');
    for (const context of [OPERATOR, character()]) {
      const open = ['Lore/.drafts/quay.pdf', 'Lore/.drafts/reef.md', ...(context === OPERATOR ? ['Lore/.drafts/keeper.md'] : [])].sort();
      expect(await found({ path: 'Lore/.drafts' }, context)).toEqual(open);
      expect(await listed({ folder: 'Lore/.drafts' }, context)).toEqual(open);
      expect(await found({ path: 'Lore/.drafts/reef.md' }, context)).toEqual(['Lore/.drafts/reef.md']);
      expect(await found({ path: 'Lore/.drafts/quay.pdf' }, context)).toEqual(['Lore/.drafts/quay.pdf']);
    }
    expect(await found({ path: 'Lore/.drafts/keeper.md' }, character())).toEqual([]);
  });

  it('a closed file stays closed, however its folder is spelled', async () => {
    await write('Lore/keeper.md', '---\ncharacter_read: false\n---\nThe lantern keeper lied.');
    await write('Disguises/mask.md');
    for (const typed of ['Lore', './Lore', 'lore', 'Lore/keeper.md']) {
      expect(await found({ path: typed }, character())).not.toContain('Lore/keeper.md');
    }
    for (const typed of ['Disguises', './disguises', 'Disguises/mask.md']) expect(await found({ path: typed }, character())).toEqual([]);
    expect(await found({ path: 'Lore/keeper.md' })).toEqual(['Lore/keeper.md']);
  });
});

describe('in a database store', () => {
  beforeEach(() => openStore('database'));

  it('recursive: false lists one level of Quilltap General under its own scope', async () => {
    const own = store;
    store = (await getGeneralMountPointId())!;
    await write('Almanacs/Old/tides.md');
    store = own;
    const answer = async (input: object) => (await ask('doc_list_files', { scope: 'general', mount_point: undefined, ...input }))
      .result!.files!.map((file) => file.path).filter((at) => at.startsWith('Almanacs')).sort();
    expect(await answer({ recursive: false })).toEqual(['Almanacs']);
    expect(await answer({ folder: 'almanacs', recursive: false })).toEqual(['Almanacs/Old']);
    expect(await answer({})).toEqual(['Almanacs', 'Almanacs/Old', 'Almanacs/Old/tides.md']);
  });

  it('one level names a folder that has files and no row of its own', async () => {
    await write('Maps/Old/pier.md');
    await write('maps/reef.md');
    getRawMountIndexDatabase()!.prepare('UPDATE doc_mount_file_links SET folderId = NULL WHERE mountPointId = ?').run(store);
    getRawMountIndexDatabase()!.prepare('DELETE FROM doc_mount_folders WHERE mountPointId = ?').run(store);
    expect((await listed({ recursive: false })).map((at) => at.toLowerCase())).toEqual(['maps/']);
    expect(await listed({ folder: 'Maps', recursive: false })).toEqual(['Maps/Old/', expect.stringMatching(/^maps\/reef\.md$/i)]);
  });

  it('an upload is searched beside a document whose name differs in an accented capital', async () => {
    await write('CAF\u00c9.md');
    await upload('Caf\u00e9.md');
    expect(await found()).toEqual(['CAF\u00c9.md', 'Caf\u00e9.md']);
  });
});

describe('in a folder on disk', () => {
  beforeEach(() => openStore('filesystem'));

  it('the disk says which folder a name in another spelling is, and the answer has the disk\'s own', async () => {
    await write('Caf\u00e9/menu.md');
    await upload('Caf\u00e9/prices.pdf');
    for (const typed of ['CAF\u00c9', 'Cafe\u0301']) {
      if (!(await fs.stat(path.join(root, typed)).then(() => true, () => false))) continue; // this disk keeps them apart
      expect(await found({ path: typed })).toEqual(['Caf\u00e9/menu.md', 'Caf\u00e9/prices.pdf']);
      expect(await listed({ folder: typed })).toEqual(['Caf\u00e9/menu.md', 'Caf\u00e9/prices.pdf']);
    }
  });

  it('two folders that differ in letter case are two, where the disk has both', async () => {
    if (diskFoldsCase) return;
    await write('Notes/plan.md');
    await write('notes/draft.md');
    expect(await found({ path: 'Notes' })).toEqual(['Notes/plan.md']);
    expect(await found({ path: 'notes' })).toEqual(['notes/draft.md']);
  });

  it('a link to a folder leads the search there, and a closed file in it stays closed', async () => {
    await write('kept/.private/quay.md');
    await write('kept/.private/keeper.md', '---\ncharacter_read: false\n---\nThe lantern keeper lied.');
    await fs.symlink(path.join(root, 'kept/.private'), path.join(root, 'Shortcut'));
    for (const typed of ['Shortcut', './Shortcut/', 'Shortcut/quay.md']) {
      expect(await found({ path: typed }, character())).toEqual(['kept/.private/quay.md']);
    }
    expect(await listed({ folder: 'Shortcut' }, character())).toEqual(['Shortcut/quay.md']);
  });
});
