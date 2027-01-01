/**
 * `doc_list_files` and `doc_grep` go on after a folder or a file of a folder-backed
 * store that cannot be read, and say which it was (refactor 5.1, S10.P6). One such
 * folder ended the whole walk without a word, and everything after it was missing
 * from the answer (L192). A place a character may not know of is not named.
 *
 * A failure here is one call to the disk that rejects, for one path, with the code
 * the system gives, or a folder whose permissions are taken away.
 */

import '../../../helpers/real-instance-mocks';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { sqliteError } from '../../../helpers/sqlite-fault';
import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { getRepositories } from '@/lib/repositories/factory';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { sha256OfString } from '@/lib/utils/sha256';

let instance: RealInstance;
let root: string;
let store: string;
let counter = 0;

const OPERATOR = { userId: 'user-1', operatorOverride: true };
const character = (own = false) => ({
  userId: 'user-1',
  characterId: 'char-mirela',
  mountPool: {
    characterMountPointId: own ? store : null, participantMountPointIds: [], groupMountPointIds: [],
    projectMountPointIds: own ? [] : [store], globalMountPointId: null,
  },
});

interface Unread { storeName: string; at: string; reason: string }
interface ToolAnswer {
  success: boolean;
  error?: string;
  formattedText?: string;
  result?: { files?: Array<{ path: string; kind?: string }>; matches?: Array<{ path: string }>; unread?: Unread[]; incomplete?: true };
}

/** One answer of each tool about the same place. */
async function ask(at: string | undefined, context: object, more: object = {}) {
  const call = async (tool: string, input: object) => await executeDocEditTool(
    tool, { mount_point: store, ...input, ...more } as never, context as never) as ToolAnswer;
  const listing = await call('doc_list_files', { folder: at });
  const search = await call('doc_grep', { query: 'lantern', path: at });
  const unreadOf = (answer: ToolAnswer) => (answer.result?.unread ?? []).map((place) => `${place.reason} ${place.at}`).sort();
  return {
    listing,
    search,
    listed: (listing.result?.files ?? []).filter((file) => file.kind !== 'folder').map((file) => file.path).sort(),
    found: (search.result?.matches ?? []).map((match) => match.path).sort(),
    notListed: unreadOf(listing),
    notSearched: unreadOf(search),
  };
}

async function write(relativePath: string, text = 'A lantern.') {
  await fs.mkdir(path.join(root, path.dirname(relativePath)), { recursive: true });
  await fs.writeFile(path.join(root, relativePath), text);
}

async function upload(relativePath: string, { mimeType = 'application/pdf', bytes = `the bytes of ${relativePath}` } = {}) {
  await storeMountFile({
    mountPointId: store, relativePath, data: Buffer.from(bytes), originalMimeType: mimeType,
    transcodeImages: false, extractText: false, treatNativeTextAsDocument: false, assetStorage: 'database',
  });
  if (mimeType !== 'application/pdf') return;
  const { docMountBlobs, docMountFileLinks } = getRepositories();
  const blob = (await docMountBlobs.findByMountPointAndPath(store, relativePath))!;
  const link = (await docMountFileLinks.findByMountPointAndPath(store, relativePath))!;
  const text = 'A lantern.';
  await docMountBlobs.updateExtractedText(blob.id, {
    extractedText: text, extractedTextSha256: sha256OfString(text), extractionStatus: 'converted',
  }, link.id);
}

type DiskCall = 'readdir' | 'readFile' | 'stat' | 'lstat';
const disk = Object.fromEntries((['readdir', 'readFile', 'stat', 'lstat'] as const).map((call) => [call, fs[call]])) as
  Record<DiskCall, (...args: unknown[]) => Promise<unknown>>;
/** The code each call fails with, by the path it fails for. */
const failures: Record<DiskCall, Map<unknown, string>> = { readdir: new Map(), readFile: new Map(), stat: new Map(), lstat: new Map() };

/** Makes one call of the disk fail for one path of the store. */
function failing(call: DiskCall, relativePath: string, code: string) {
  failures[call].set(path.join(root, relativePath), code);
  jest.spyOn(fs, call as never).mockImplementation((async (...args: unknown[]) => {
    const failsWith = failures[call].get(args[0]);
    if (failsWith === undefined) return disk[call].apply(fs, args);
    throw Object.assign(new Error(`${failsWith}: the disk said no, ${call} '${String(args[0])}'`), { code: failsWith, syscall: call, path: args[0] });
  }) as never);
}

beforeAll(async () => {
  instance = await startRealInstance('unreadable-subfolder');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

beforeEach(async () => {
  counter += 1;
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'unreadable-subfolder-')));
  store = (await getRepositories().docMountPoints.create({
    name: `Shelf ${counter}`, basePath: root, mountType: 'filesystem', storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never)).id;
  for (const at of ['Atlas/map.md', 'Lore/harbor.md', 'Lore/Old/pier.md', 'Maps/reef.md', 'Zoo/ape.md', 'top.md']) await write(at);
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const paths of Object.values(failures)) paths.clear();
  await getRepositories().docMountPoints.update(store, { enabled: false });
  await fs.rm(root, { recursive: true, force: true });
});

/** Root may read every folder, whatever its permissions say. */
const canDeny = process.platform !== 'win32' && process.getuid?.() !== 0;

/** Does something while a folder of the store has other permissions. */
async function withMode<T>(relativePath: string, mode: number, act: () => Promise<T>): Promise<T> {
  await fs.chmod(path.join(root, relativePath), mode);
  try {
    return await act();
  } finally {
    await fs.chmod(path.join(root, relativePath), 0o755);
  }
}

const scan = async () => scanMountPoint((await getRepositories().docMountPoints.findById(store))!);

describe.each([['the operator', () => OPERATOR], ['a character', () => character()]])('for %s', (_who, context) => {
  it.each(['EACCES', 'EIO'])('a folder that cannot be read (%s) is named, and what comes after it is there', async (code) => {
    failing('readdir', 'Lore', code);
    const answer = await ask(undefined, context());
    const others = ['Atlas/map.md', 'Maps/reef.md', 'Zoo/ape.md', 'top.md'];
    expect(answer.listed).toEqual(others);
    expect(answer.found).toEqual(others);
    expect(answer.notListed).toEqual(['folder-unreadable Lore']);
    expect(answer.notSearched).toEqual(['folder-unreadable Lore']);
    expect(answer.listing.result!.incomplete).toBe(true);
    expect(answer.listing.formattedText).toContain(`Could not be read, so not listed: the contents of the folder "Lore" in "Shelf ${counter}".`);
    expect(answer.search.formattedText).toContain(`Could not be read, so not searched: the contents of the folder "Lore" in "Shelf ${counter}".`);
    for (const text of [answer.listing.formattedText, answer.search.formattedText]) expect(text).not.toContain(root);
  });

  it('a folder that was asked for and cannot be read is not an empty one', async () => {
    failing('readdir', 'Lore', 'EACCES');
    const answer = await ask('Lore', context());
    expect(answer).toMatchObject({ listed: [], found: [], notListed: ['folder-unreadable Lore'], notSearched: ['folder-unreadable Lore'] });
    expect(answer.listing.formattedText).toContain('No files found in what could be read.');
    expect(answer.search.formattedText).toContain('No matches found for "lantern" in what could be read.');
  });

  (canDeny ? it : it.skip).each([['000', 0o000], ['600', 0o600]])('a place asked for below a folder that may not be entered (mode %s) is not taken for an empty one', async (_mode, mode) => {
    await scan();
    await withMode('Lore', mode, async () => {
      for (const at of ['Lore/Old', 'Lore/harbor.md', 'Lore/Old/pier.md', 'Lore/nowhere.md']) {
        const answer = await ask(at, context());
        expect(answer).toMatchObject({ listed: [], found: [], notListed: ['folder-unreadable Lore'], notSearched: ['folder-unreadable Lore'] });
        expect(answer.listing.formattedText).toContain(`Could not be read, so not listed: the contents of the folder "Lore" in "Shelf ${counter}".`);
        expect(answer.search.formattedText).toContain('No matches found for "lantern" in what could be read.');
        expect(answer.search.formattedText).toContain(`Could not be read, so not searched: the contents of the folder "Lore" in "Shelf ${counter}".`);
      }
    });
  });

  it('a file or a folder asked for that the disk fails to look at is named', async () => {
    await scan();
    for (const at of ['Maps/reef.md', 'Lore/Old']) failing('lstat', at, 'EIO');
    for (const at of ['Maps/reef.md', 'Lore/Old']) {
      const answer = await ask(at, context());
      expect(answer).toMatchObject({ notListed: [`file-unreadable ${at}`], notSearched: [`file-unreadable ${at}`] });
      expect(answer.listing.formattedText).toContain(`not listed: "${at}" in "Shelf ${counter}".`);
    }
    // One further down is missing because of the folder above it.
    expect(await ask('Lore/Old/pier.md', context())).toMatchObject({ notListed: ['folder-unreadable Lore/Old'], notSearched: ['folder-unreadable Lore/Old'] });
  });

  (canDeny ? it : it.skip)('a store whose own folder may not be entered fails for a path in it', async () => {
    await withMode('', 0o600, async () => {
      for (const answer of Object.values(await ask('Maps/reef.md', context())).slice(0, 2) as ToolAnswer[]) {
        expect(answer).toMatchObject({ success: false, error: expect.stringContaining(`"Shelf ${counter}" could not be read`) });
      }
    });
  });

  it('only the level asked for is listed, so a folder below it is not missed', async () => {
    failing('readdir', 'Lore', 'EACCES');
    expect((await ask(undefined, context(), { recursive: false })).notListed).toEqual([]);
  });

  it('a folder or a file that has just gone is left out without a word', async () => {
    failing('readdir', 'Lore', 'ENOENT');
    failing('readFile', 'Maps/reef.md', 'ENOENT');
    failing('stat', 'Maps/reef.md', 'ENOENT');
    const answer = await ask(undefined, context());
    expect(answer.listed).toEqual(['Atlas/map.md', 'Zoo/ape.md', 'top.md']);
    expect(answer.found).toEqual(['Atlas/map.md', 'Zoo/ape.md', 'top.md']);
    expect([...answer.notListed, ...answer.notSearched]).toEqual([]);
  });

  it('a folder or a path that is not there, or runs through a file, is nothing', async () => {
    for (const at of ['Nowhere', 'Nowhere/at/all.md', 'top.md/below']) {
      expect(await ask(at, context())).toMatchObject({ listed: [], found: [], notListed: [], notSearched: [] });
    }
  });

  it('a store whose own folder cannot be listed fails when it was asked for, and is named beside others', async () => {
    failing('readdir', '', 'EACCES');
    for (const answer of Object.values(await ask(undefined, context())).slice(0, 2) as ToolAnswer[]) {
      expect(answer).toMatchObject({ success: false, error: expect.stringContaining(`"Shelf ${counter}" could not be read`) });
      expect(answer.error).not.toContain(root);
    }
    if (context() === OPERATOR) return; // reaches every store of the instance
    const beside = await ask(undefined, context(), { mount_point: undefined });
    expect(beside).toMatchObject({ notListed: ['store-unreadable '], notSearched: ['store-unreadable '] });
  });

  it('an upload whose place on disk cannot be looked at is named, and the rest stands', async () => {
    await upload('Maps/chart.pdf');
    await upload('Maps/pier.pdf');
    await scan();
    failing('stat', 'Maps/chart.pdf', 'EIO');
    const answer = await ask('Maps', context());
    expect(answer.listed).toEqual(['Maps/pier.pdf', 'Maps/reef.md']);
    expect(answer.found).toEqual(['Maps/pier.pdf', 'Maps/reef.md']);
    expect(answer.notListed).toEqual(['file-unreadable Maps/chart.pdf']);
    expect(answer.notSearched).toEqual(['file-unreadable Maps/chart.pdf']);
    // It is not in the folder asked for here.
    expect(await ask('Atlas', context())).toMatchObject({ notListed: [], notSearched: [] });
    expect((await ask('Maps', context(), { pattern: '*.md' })).notListed).toEqual([]);
  });

  it('an upload under a file is shown, for the disk has said that no file is there', async () => {
    await upload('Notes/quay.pdf');
    await fs.writeFile(path.join(root, 'Notes'), 'a file of that name');
    const answer = await ask(undefined, context());
    expect(answer.listed).toContain('Notes/quay.pdf');
    expect(answer.found).toContain('Notes/quay.pdf');
    expect([...answer.notListed, ...answer.notSearched]).toEqual([]);
  });

  it('an upload whose links go round in a circle is named', async () => {
    await upload('Loop/quay.pdf');
    await fs.symlink(path.join(root, 'Loop'), path.join(root, 'Loop'));
    const answer = await ask(undefined, context());
    expect(answer.notListed).toEqual(['links-in-a-circle Loop/quay.pdf']);
    expect(answer.notSearched).toEqual(['links-in-a-circle Loop/quay.pdf']);
    expect(answer.found).toContain('top.md');
  });
});

it('a folder whose links go round in a circle is named when no store was', async () => {
  await fs.symlink(path.join(root, 'Loop'), path.join(root, 'Loop'));
  const answer = await ask('Loop', character(), { mount_point: undefined });
  expect(answer.notListed).toEqual(['links-in-a-circle Loop']);
  expect(answer.notSearched).toEqual(['links-in-a-circle Loop']);
});

it('a file that cannot be read is named by the search, to a character only when its row says that it is open', async () => {
  await scan();
  failing('readFile', 'Maps/reef.md', 'EIO');
  for (const context of [OPERATOR, character()]) {
    const answer = await ask(undefined, context);
    expect(answer.found).toEqual(['Atlas/map.md', 'Lore/Old/pier.md', 'Lore/harbor.md', 'Zoo/ape.md', 'top.md']);
    expect(answer.notSearched).toEqual(['file-unreadable Maps/reef.md']);
    expect(answer.listed).toContain('Maps/reef.md');
  }
  // Not indexed, and nothing says that a character may read it.
  await write('Maps/new.md');
  failing('readFile', 'Maps/new.md', 'EIO');
  expect((await ask(undefined, character())).search.formattedText).not.toContain('new.md');
  expect((await ask(undefined, OPERATOR)).notSearched).toContain('file-unreadable Maps/new.md');
});

it('a file that cannot be looked at is named by the listing', async () => {
  await write('Maps/.DS_Store', 'clutter');
  failing('stat', 'Maps/reef.md', 'EIO');
  failing('stat', 'Maps/.DS_Store', 'EIO');
  const answer = await ask(undefined, OPERATOR);
  expect(answer.listed).toEqual(['Atlas/map.md', 'Lore/Old/pier.md', 'Lore/harbor.md', 'Zoo/ape.md', 'top.md']);
  expect(answer.notListed).toEqual(['file-unreadable Maps/reef.md']);
});

it('an upload whose own text cannot be read is named by the search', async () => {
  await upload('Maps/chart.svg', { mimeType: 'image/svg+xml', bytes: '<svg xmlns="http://www.w3.org/2000/svg"><text>lantern</text></svg>' });
  expect((await ask('Maps', character())).found).toContain('Maps/chart.svg');
  const db = getRawMountIndexDatabase()! as unknown as { prepare: (sql: string) => { get: (...given: unknown[]) => unknown } };
  const prepare = db.prepare.bind(db);
  jest.spyOn(db, 'prepare').mockImplementation((sql: string) => {
    const statement = prepare(sql);
    if (/^SELECT data FROM "doc_mount_blobs"/.test(sql)) statement.get = () => { throw sqliteError('SQLITE_IOERR_READ'); };
    return statement;
  });
  const answer = await ask('Maps', character());
  expect(answer.found).toEqual(['Maps/reef.md']);
  expect(answer.notSearched).toEqual(['file-unreadable Maps/chart.svg']);
});

describe('what a character may not know of is not named', () => {
  it('a folder of disguises', async () => {
    await write('Disguises/mask.md');
    await write('Disguises/Old/veil.md');
    failing('readdir', 'Disguises', 'EACCES');
    failing('readdir', 'Disguises/Old', 'EACCES');
    for (const at of [undefined, 'Disguises', 'Disguises/Old']) {
      const answer = await ask(at, character());
      expect([...answer.notListed, ...answer.notSearched]).toEqual([]);
      expect(answer.listing.result!.incomplete).toBeUndefined();
      for (const text of [answer.listing.formattedText, answer.search.formattedText]) expect(text).not.toMatch(/Disguises|could/i);
    }
    expect(await ask(undefined, OPERATOR)).toMatchObject({ notListed: ['folder-unreadable Disguises'], notSearched: ['folder-unreadable Disguises'] });
  });

  it('a link that leads to one', async () => {
    await write('Disguises/mask.md');
    await fs.symlink(path.join(root, 'Disguises'), path.join(root, 'Masks'));
    failing('readdir', 'Disguises', 'EACCES');
    failing('readdir', 'Masks', 'EACCES');
    const answer = await ask('Masks', character());
    expect([...answer.notListed, ...answer.notSearched]).toEqual([]);
  });

  it('a closed file, and a closed upload', async () => {
    await write('Maps/keeper.md', '---\ncharacter_read: false\n---\nThe lantern keeper lied.');
    await upload('Maps/secret.pdf');
    await scan();
    const { docMountFileLinks } = getRepositories();
    await docMountFileLinks.updatePolicyFlags((await docMountFileLinks.findByMountPointAndPath(store, 'Maps/secret.pdf'))!.id, {
      allowEmbed: false, allowCharacterRead: false, allowCharacterWrite: false,
    });
    failing('readFile', 'Maps/keeper.md', 'EIO');
    failing('stat', 'Maps/keeper.md', 'EIO');
    failing('stat', 'Maps/secret.pdf', 'EIO');
    const answer = await ask(undefined, character());
    expect([...answer.notListed, ...answer.notSearched]).toEqual([]);
    expect((await ask(undefined, OPERATOR)).notSearched).toEqual(['file-unreadable Maps/keeper.md', 'file-unreadable Maps/secret.pdf']);
  });

  it('a closed file that was asked for, which answers as one that is not there does', async () => {
    await write('Maps/keeper.md', '---\ncharacter_read: false\n---\nThe lantern keeper lied.');
    await scan();
    const answers = async () => {
      const [closed, missing] = [await ask('Maps/keeper.md', character()), await ask('Maps/nowhere.md', character())];
      expect(closed).toEqual(missing);
      return closed;
    };
    failing('lstat', 'Maps/keeper.md', 'EIO');
    expect(await answers()).toMatchObject({ notListed: [], notSearched: [] });
    expect((await ask('Maps/keeper.md', OPERATOR)).notSearched).toEqual(['file-unreadable Maps/keeper.md']);
    failures.lstat.clear();
    if (canDeny) {
      const answer = await withMode('Maps', 0o000, answers);
      expect(answer).toMatchObject({ notListed: ['folder-unreadable Maps'], notSearched: ['folder-unreadable Maps'] });
      expect(JSON.stringify(answer)).not.toContain('keeper');
    }
  });

  (canDeny ? it : it.skip)('a place below a folder of disguises that may not be entered', async () => {
    await write('Disguises/Old/veil.md');
    await withMode('Disguises', 0o000, async () => {
      for (const at of ['Disguises/Old', 'Disguises/Old/veil.md']) {
        const answer = await ask(at, character());
        expect([...answer.notListed, ...answer.notSearched]).toEqual([]);
        for (const text of [answer.listing.formattedText, answer.search.formattedText]) expect(text).not.toMatch(/Disguises|could/i);
      }
      expect((await ask('Disguises/Old', OPERATOR)).notSearched).toEqual(['folder-unreadable Disguises']);
    });
  });

  it('an upload whose path is found to lead to a folder of disguises at the second look', async () => {
    await upload('Masks/veil.pdf');
    await upload('Maps/chart.pdf');
    await write('Disguises/mask.md');
    await fs.symlink(path.join(root, 'Disguises'), path.join(root, 'Masks'));
    // The first looks at the path fail, so the link in it is missed. Then the disk answers.
    const real = fs.realpath.bind(fs) as (...args: unknown[]) => Promise<unknown>;
    let troubles = 0;
    jest.spyOn(fs, 'realpath').mockImplementation((async (...args: unknown[]) => {
      if (troubles > 0 && String(args[0]).startsWith(path.join(root, 'Masks'))) {
        throw Object.assign(new Error('EIO: i/o error, realpath'), { code: 'EIO' });
      }
      return real(...args);
    }) as never);
    jest.spyOn(fs, 'lstat').mockImplementation((async (...args: unknown[]) => {
      if (troubles > 0 && String(args[0]).startsWith(path.join(root, 'Masks'))) {
        throw Object.assign(new Error('EIO: i/o error, lstat'), { code: 'EIO' });
      }
      return disk.lstat.apply(fs, args);
    }) as never);
    jest.spyOn(fs, 'stat').mockImplementation((async (...args: unknown[]) => {
      if (troubles > 0 && args[0] === path.join(root, 'Masks/veil.pdf')) {
        troubles = 0;
        throw Object.assign(new Error('EIO: i/o error, stat'), { code: 'EIO' });
      }
      return disk.stat.apply(fs, args);
    }) as never);
    for (const [tool, input] of [['doc_list_files', {}], ['doc_grep', { query: 'lantern' }]] as const) {
      troubles = 1;
      const answer = await executeDocEditTool(tool, { mount_point: store, ...input } as never, character() as never) as ToolAnswer;
      expect(troubles).toBe(0);
      expect(answer.formattedText).toContain('Maps/chart.pdf');
      expect(answer.formattedText).not.toContain('veil.pdf');
    }
  });

  it('the core of an opaque character\'s own vault', async () => {
    await write('Prompts/voice.md');
    failing('readdir', 'Prompts', 'EACCES');
    failing('readdir', 'Lore', 'EACCES');
    const { characters } = getRepositories();
    jest.spyOn(characters, 'findById').mockResolvedValue({ id: 'char-mirela', name: 'Mirela', systemTransparency: false, characterDocumentMountPointId: store } as never);
    jest.spyOn(characters, 'findByIdRaw').mockResolvedValue({ id: 'char-mirela', name: 'Mirela', characterDocumentMountPointId: store } as never);
    const answer = await ask(undefined, character(true));
    expect(answer.notListed).toEqual(['folder-unreadable Lore']);
    expect(answer.notSearched).toEqual(['folder-unreadable Lore']);
  });
});

it('a long list of places is cut in the text and whole in the result', async () => {
  for (let i = 10; i < 40; i++) {
    await write(`Many/f${i}/a.md`);
    failing('readdir', `Many/f${i}`, 'EIO');
  }
  const { search, notSearched } = await ask('Many', OPERATOR);
  expect(notSearched).toHaveLength(30);
  expect(search.formattedText).toContain('and 20 more');
});
