/**
 * The one-time pass that closes to characters the text files, other than
 * Markdown, whose own text starts with frontmatter saying `character_read: false`
 * or `character_write: false` (`closeHeldTextByFrontmatter`, the migration
 * `close-other-text-by-frontmatter-v1`).
 *
 * Such a file is closed only by its flags, and until 5.0.4 a save or an import
 * of one wrote open flags. Nothing tells those from a text file that was never
 * closed, so the pass goes by the text, once, in the database and on disk.
 */

// --- Mocks (hoisted). The block a real-instance suite copies; see
// __tests__/helpers/real-instance.ts.
jest.mock('better-sqlite3', () => ({
  __esModule: true,
  default: require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3')),
}));
jest.unmock('@/lib/database/manager');
jest.unmock('@/lib/repositories/factory');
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

// Started and not waited for by a save, and it would outlive the suite.
jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  ...jest.requireActual('@/lib/mount-index/embedding-scheduler'),
  enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0),
}));

jest.mock('@/lib/files/cloud-placeholder', () => {
  const real = jest.requireActual('@/lib/files/cloud-placeholder');
  return { ...real, isEvictedCloudPlaceholder: jest.fn(real.isEvictedCloudPlaceholder) };
});


import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

import { startRealInstance, type RealInstance } from '../../../helpers/real-instance';
import { getRepositories } from '@/lib/repositories/factory';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { isEvictedCloudPlaceholder } from '@/lib/files/cloud-placeholder';
import { scanMountPoint } from '@/lib/mount-index/scanner';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { canReadOtherText, closeHeldMarkdownByFrontmatter, closeHeldTextByFrontmatter } from '@/migrations/lib/held-markdown-policy';
import { closeOtherTextByFrontmatterMigration } from '@/migrations/scripts/close-other-text-by-frontmatter-v1';

let instance: RealInstance;
let store: string;
let root: string;
const made: Array<{ id: string; root: string }> = [];

const OPEN = { read: true, write: true, embed: true };
const CLOSED = { read: false, write: false, embed: false };
const READ_ONLY = { read: true, write: false, embed: true };
const front = (lines: string, body = 'The harbormaster lied.') => `---\n${lines}\n---\n${body}\n`;
const SEALED = front('character_read: false');

const db = () => getRawMountIndexDatabase()!;
const rawLink = (id: string) => db().prepare('SELECT * FROM doc_mount_file_links WHERE id = ?').get(id) as Record<string, unknown>;
const links = () => getRepositories().docMountFileLinks;
const scan = async () => scanMountPoint((await getRepositories().docMountPoints.findById(store))!);
const at = (relativePath: string) => path.join(root, relativePath);
const flagsAt = async (relativePath: string) => {
  const link = await links().findByMountPointAndPath(store, relativePath);
  return link && { read: link.allowCharacterRead, write: link.allowCharacterWrite, embed: link.allowEmbed };
};
const pass = (onClosed?: (link: { relativePath: string }) => void) =>
  closeHeldTextByFrontmatter(db(), { stampUpdatedAt: false, ...(onClosed ? { onClosed } : {}) });

async function openStore(mountType: 'database' | 'filesystem') {
  const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'other-text-policy-')));
  const { id } = await getRepositories().docMountPoints.create({
    name: `Tide Office ${made.length + 1}`, basePath: mountType === 'database' ? '' : folder, mountType, storeType: 'documents',
    includePatterns: [], excludePatterns: [], enabled: true,
    lastScannedAt: null, scanStatus: 'idle', lastScanError: null, conversionStatus: 'idle', conversionError: null,
    fileCount: 0, chunkCount: 0, totalSizeBytes: 0,
  } as never);
  made.push({ id, root: folder });
  return { id, root: folder };
}

/** The files of a store, each as a save of today leaves it: a text file that is not Markdown is open whatever it says. */
const FILES: Record<string, string> = {
  'sealed.txt': SEALED,
  'Ledgers/hours.txt': front('character_write: false'),
  'quoted.txt': front('character_read: "no"'),
  'windows.txt': SEALED.replace(/\n/g, '\r\n'),
  'unsearched.txt': front('embed: false'),
  'settings.yaml': '---\nembed: false\nharbour: north\n',
  'calm.txt': front('mood: calm'),
  'plain.txt': 'character_read: false\nNo frontmatter here.\n',
  'late.txt': `A line first.\n${SEALED}`,
};
const AFTER: Record<string, typeof OPEN> = {
  'sealed.txt': CLOSED,
  'Ledgers/hours.txt': READ_ONLY,
  'quoted.txt': CLOSED,
  'windows.txt': CLOSED,
  'unsearched.txt': OPEN,
  'settings.yaml': OPEN,
  'calm.txt': OPEN,
  'plain.txt': OPEN,
  'late.txt': OPEN,
};
const allFlags = async () => Object.fromEntries(await Promise.all(Object.keys(FILES).map(async (name) => [name, await flagsAt(name)])));
const everyOneOpen = Object.fromEntries(Object.keys(FILES).map((name) => [name, OPEN]));

async function fill(mountType: 'database' | 'filesystem') {
  ({ id: store, root } = await openStore(mountType));
  for (const [relativePath, text] of Object.entries(FILES)) {
    if (mountType === 'database') {
      await storeMountFile({ mountPointId: store, relativePath, data: Buffer.from(text), enqueueEmbedding: false });
    } else {
      await fs.mkdir(path.dirname(at(relativePath)), { recursive: true });
      await fs.writeFile(at(relativePath), text);
    }
  }
  if (mountType === 'filesystem') await scan();
}

const readAsCharacter = async (relativePath: string) => (await executeDocEditTool(
  'doc_read_file' as never,
  { mount_point: store, path: relativePath } as never,
  {
    userId: 'user-1', characterId: 'char-odalys',
    mountPool: {
      characterMountPointId: null, participantMountPointIds: [], groupMountPointIds: [],
      projectMountPointIds: made.map((one) => one.id), globalMountPointId: null,
    },
  } as never,
) as { success: boolean }).success;

beforeAll(async () => {
  instance = await startRealInstance('other-text-policy');
}, 240_000);

afterAll(async () => {
  await instance?.stop();
});

afterEach(async () => {
  jest.restoreAllMocks();
  jest.mocked(isEvictedCloudPlaceholder).mockReset()
    .mockImplementation(jest.requireActual('@/lib/files/cloud-placeholder').isEvictedCloudPlaceholder);
  global.__quilltapMigrationWarnings = [];
  for (const { id, root: folder } of made.splice(0)) {
    for (const link of await links().findByMountPointId(id)) await links().deleteWithGC(link.id);
    await getRepositories().docMountPoints.delete(id);
    await fs.rm(folder, { recursive: true, force: true });
  }
});

describe.each(['database', 'filesystem'] as const)('the text files of a %s store, read once for their frontmatter', (mountType) => {
  it('are closed where they say character_read or character_write: false, and nowhere else', async () => {
    await fill(mountType);
    expect(await allFlags()).toEqual(everyOneOpen);
    expect(await readAsCharacter('sealed.txt')).toBe(true);
    expect(canReadOtherText(db())).toBe(true);

    const named: string[] = [];
    const counts = await pass((link) => named.push(link.relativePath));
    expect(counts).toMatchObject({ closed: 4, skipped: 0, unread: 0 });
    expect(named.sort()).toEqual(['Ledgers/hours.txt', 'quoted.txt', 'sealed.txt', 'windows.txt']);
    expect(await allFlags()).toEqual(AFTER);
    expect(await readAsCharacter('sealed.txt')).toBe(false);
    expect(await readAsCharacter('calm.txt')).toBe(true);

    // It only ever closes: a second pass finds nothing to do.
    expect(await pass()).toMatchObject({ closed: 0, skipped: 0 });
    expect(await allFlags()).toEqual(AFTER);
  });

  it('leave the date of a row alone unless asked to stamp it', async () => {
    await fill(mountType);
    const updatedAt = () => (db().prepare('SELECT updatedAt FROM doc_mount_file_links WHERE mountPointId = ? AND relativePath = ?')
      .get(store, 'sealed.txt') as { updatedAt: string }).updatedAt;
    db().prepare("UPDATE doc_mount_file_links SET updatedAt = '2026-01-01' WHERE mountPointId = ?").run(store);
    await pass();
    expect(updatedAt()).toBe('2026-01-01');
    db().prepare('UPDATE doc_mount_file_links SET allowCharacterRead = 1, allowCharacterWrite = 1 WHERE mountPointId = ?').run(store);
    await closeHeldTextByFrontmatter(db(), { stampUpdatedAt: true });
    expect(updatedAt()).not.toBe('2026-01-01');
  });

  it('lose their vectors with the right to be read, and keep them when only writing is closed', async () => {
    await fill(mountType);
    const { docMountChunks } = getRepositories();
    for (const name of ['sealed.txt', 'Ledgers/hours.txt']) {
      const link = (await links().findByMountPointAndPath(store, name))!;
      db().prepare('DELETE FROM doc_mount_chunks WHERE linkId = ?').run(link.id);
      await docMountChunks.create({
        linkId: link.id, mountPointId: store, chunkIndex: 0, content: 'The harbormaster lied.', tokenCount: 4,
        headingContext: null, embedding: new Float32Array([0.25, 0.5, 0.75]),
      } as never);
    }
    const vectorsOf = async (name: string) => (db().prepare(
      'SELECT COUNT(*) AS n FROM doc_mount_chunks WHERE linkId = ? AND embedding IS NOT NULL',
    ).get((await links().findByMountPointAndPath(store, name))!.id) as { n: number }).n;
    expect([await vectorsOf('sealed.txt'), await vectorsOf('Ledgers/hours.txt')]).toEqual([1, 1]);
    await pass();
    expect([await vectorsOf('sealed.txt'), await vectorsOf('Ledgers/hours.txt')]).toEqual([0, 1]);
  });

  it('stay closed over the saves and scans that follow, until the line is taken out', async () => {
    await fill(mountType);
    await pass();
    const save = async (text: string) => {
      if (mountType === 'database') {
        await storeMountFile({ mountPointId: store, relativePath: 'sealed.txt', data: Buffer.from(text), collisionStrategy: 'overwrite', enqueueEmbedding: false });
      } else {
        await fs.writeFile(at('sealed.txt'), text);
        await scan();
      }
    };
    await save(front('character_read: false', 'And the pilot knew.'));
    expect(await flagsAt('sealed.txt')).toEqual(CLOSED);
    await save('The harbormaster told the truth.\n');
    expect(await flagsAt('sealed.txt')).toEqual(OPEN);
  });

  it('is what the migration does, which tells the person how many it closed', async () => {
    await fill(mountType);
    expect(await closeOtherTextByFrontmatterMigration.shouldRun()).toBe(true);
    expect(await closeOtherTextByFrontmatterMigration.run()).toMatchObject({ success: true, itemsAffected: 4 });
    expect(await allFlags()).toEqual(AFTER);
    expect(global.__quilltapMigrationWarnings).toEqual([expect.stringMatching(/^4 text files [\s\S]*character_read: false[\s\S]*named in the log/)]);

    // Run again, it closes nothing and says nothing.
    global.__quilltapMigrationWarnings = [];
    expect(await closeOtherTextByFrontmatterMigration.run()).toMatchObject({ success: true, itemsAffected: 0 });
    expect(global.__quilltapMigrationWarnings).toEqual([]);
  });
});

describe('the pass over text files, beside what it does not touch', () => {
  it('leaves Markdown to the pass that reads Markdown, and that one leaves text files alone', async () => {
    ({ id: store, root } = await openStore('database'));
    for (const name of ['notes.md', 'notes.txt']) {
      await storeMountFile({ mountPointId: store, relativePath: name, data: Buffer.from(SEALED), enqueueEmbedding: false });
    }
    db().prepare('UPDATE doc_mount_file_links SET allowEmbed = 1, allowCharacterRead = 1, allowCharacterWrite = 1 WHERE mountPointId = ?').run(store);
    closeHeldMarkdownByFrontmatter(db(), { stampUpdatedAt: false });
    expect([await flagsAt('notes.md'), await flagsAt('notes.txt')]).toEqual([CLOSED, OPEN]);
    db().prepare('UPDATE doc_mount_file_links SET allowEmbed = 1, allowCharacterRead = 1, allowCharacterWrite = 1 WHERE mountPointId = ?').run(store);
    await pass();
    expect([await flagsAt('notes.md'), await flagsAt('notes.txt')]).toEqual([OPEN, CLOSED]);
  });

  it('never opens a flag, and keeps a file that is already closed to reading as it is', async () => {
    ({ id: store, root } = await openStore('database'));
    await storeMountFile({ mountPointId: store, relativePath: 'calm.txt', data: Buffer.from(front('mood: calm')), enqueueEmbedding: false });
    await storeMountFile({ mountPointId: store, relativePath: 'sealed.txt', data: Buffer.from(SEALED), enqueueEmbedding: false });
    db().prepare('UPDATE doc_mount_file_links SET allowCharacterWrite = 0, allowEmbed = 0 WHERE mountPointId = ?').run(store);
    expect(await pass()).toMatchObject({ closed: 1 });
    expect(await flagsAt('calm.txt')).toEqual({ read: true, write: false, embed: false });
    expect(await flagsAt('sealed.txt')).toEqual(CLOSED);
  });

  it('closes nothing where no text file has a flag open, and answers that it cannot be made without the tables', async () => {
    ({ id: store, root } = await openStore('database'));
    await storeMountFile({ mountPointId: store, relativePath: 'notes.md', data: Buffer.from(SEALED), enqueueEmbedding: false });
    await storeMountFile({ mountPointId: store, relativePath: 'sealed.txt', data: Buffer.from(SEALED), enqueueEmbedding: false });
    db().prepare("UPDATE doc_mount_file_links SET allowCharacterRead = 0, allowCharacterWrite = 0 WHERE relativePath NOT LIKE '%.md'").run();
    expect(await pass()).toEqual({ read: 0, closed: 0, skipped: 0, unread: 0 });
    // The migration is made all the same, so that it is settled and does not come later.
    expect(await closeOtherTextByFrontmatterMigration.shouldRun()).toBe(true);
    const { default: Database } = await import('better-sqlite3');
    const empty = new Database(':memory:');
    try {
      expect(canReadOtherText(empty)).toBe(false);
      expect(await closeHeldTextByFrontmatter(empty, { stampUpdatedAt: true })).toEqual({ read: 0, closed: 0, skipped: 0, unread: 0 });
    } finally {
      empty.close();
    }
  });

  it('reads only the links it is given, as a restore gives it the ones it wrote', async () => {
    ({ id: store, root } = await openStore('database'));
    for (const name of ['here-before.txt', 'restored.txt']) {
      await storeMountFile({ mountPointId: store, relativePath: name, data: Buffer.from(SEALED), enqueueEmbedding: false });
    }
    const before = (await links().findByMountPointAndPath(store, 'here-before.txt'))!.id;
    expect(await closeHeldTextByFrontmatter(db(), { stampUpdatedAt: false, inScope: (linkId) => linkId !== before })).toMatchObject({ closed: 1 });
    expect([await flagsAt('here-before.txt'), await flagsAt('restored.txt')]).toEqual([OPEN, CLOSED]);
  });

  it('counts a file the database holds neither text nor bytes of, and leaves it as it is', async () => {
    ({ id: store, root } = await openStore('database'));
    await storeMountFile({ mountPointId: store, relativePath: 'sealed.txt', data: Buffer.from(SEALED), enqueueEmbedding: false });
    await storeMountFile({ mountPointId: store, relativePath: 'empty.txt', data: Buffer.from(front('character_read: false', 'Another text.')), enqueueEmbedding: false });
    const empty = (await links().findByMountPointAndPath(store, 'empty.txt'))!;
    db().prepare('DELETE FROM doc_mount_documents WHERE fileId = ?').run(empty.fileId);
    db().prepare('DELETE FROM doc_mount_blobs WHERE fileId = ?').run(empty.fileId);
    const skipped: string[] = [];
    expect(await closeHeldTextByFrontmatter(db(), { stampUpdatedAt: false, onSkipped: (link) => skipped.push(link.linkId) }))
      .toMatchObject({ closed: 1, skipped: 1 });
    expect(skipped).toEqual([empty.id]);
    expect([await flagsAt('empty.txt'), await flagsAt('sealed.txt')]).toEqual([OPEN, CLOSED]);
  });

  it('lets the server take other turns while it reads many files', async () => {
    ({ id: store, root } = await openStore('database'));
    await storeMountFile({ mountPointId: store, relativePath: 'first.txt', data: Buffer.from(SEALED), enqueueEmbedding: false });
    const first = (await links().findByMountPointAndPath(store, 'first.txt'))!;
    const copy = db().prepare(
      `INSERT INTO doc_mount_file_links (${Object.keys(first).filter((key) => key in rawLink(first.id)).join(', ')})
       SELECT ${Object.keys(first).filter((key) => key in rawLink(first.id)).map((key) => (key === 'id' ? '?' : key === 'relativePath' ? '?' : key === 'fileName' ? '?' : key)).join(', ')}
         FROM doc_mount_file_links WHERE id = ?`,
    );
    for (let n = 0; n < 450; n += 1) copy.run(`00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, `many/${n}.txt`, `${n}.txt`, first.id);
    let turns = 0;
    const timer = setInterval(() => { turns += 1; }, 0);
    try {
      expect(await pass()).toMatchObject({ closed: 451, skipped: 0 });
    } finally {
      clearInterval(timer);
    }
    expect(turns).toBeGreaterThan(0);
  });
});

describe('a text file in a store\'s folder that the pass cannot or must not read', () => {
  const calm = front('mood: calm');
  const write = async (relativePath: string, text = SEALED) => {
    await fs.mkdir(path.dirname(at(relativePath)), { recursive: true });
    await fs.writeFile(at(relativePath), text);
  };
  const reopen = () => db().prepare('UPDATE doc_mount_file_links SET allowEmbed = 1, allowCharacterRead = 1, allowCharacterWrite = 1 WHERE mountPointId = ?').run(store);
  const forgetText = async (relativePath: string) =>
    db().prepare('DELETE FROM doc_mount_chunks WHERE linkId = ?').run((await links().findByMountPointAndPath(store, relativePath))!.id);
  const unreadBy = async () => {
    const unread: Array<[string, string]> = [];
    const counts = await closeHeldTextByFrontmatter(db(), { stampUpdatedAt: false, onUnread: (link, reason) => unread.push([link.relativePath, reason]) });
    return { counts, unread };
  };

  it('is left open and uncounted when it has gone from the disk while its store is there', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await write('gone.txt');
    await write('here.txt');
    await scan();
    await fs.rm(at('gone.txt'));
    expect(await pass()).toMatchObject({ closed: 1, skipped: 0, unread: 0 });
    expect([await flagsAt('gone.txt'), await flagsAt('here.txt')]).toEqual([OPEN, CLOSED]);
  });

  it('is judged by the text the index last read when its store\'s folder is away, and named when the index has none', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await write('sealed.txt');
    await write('calm.txt', calm);
    await write('unknown.txt');
    await scan();
    await forgetText('unknown.txt');
    db().prepare('UPDATE doc_mount_points SET basePath = ? WHERE id = ?').run(path.join(root, 'unplugged'), store);
    const { counts, unread } = await unreadBy();
    expect(counts).toMatchObject({ closed: 1, skipped: 0, unread: 1 });
    expect(unread).toEqual([['unknown.txt', 'the folder of its store is not there']]);
    expect([await flagsAt('sealed.txt'), await flagsAt('calm.txt'), await flagsAt('unknown.txt')]).toEqual([CLOSED, OPEN, OPEN]);
  });

  it('is not believed from an index chunk that was cut and joined again, unless that chunk closes it', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    const lines = Array.from({ length: 900 }, (_, n) => `oil ${n} lamps`).join('\n');
    // No blank line after the block and no full stop: one long paragraph, which the chunker cuts at words.
    await write('ledger.txt', `---\ncharacter_read: false\n---\n${lines}\n`);
    // A value that ends a sentence before the key: cut there, the key joins the title's line.
    await write('titled.txt', `---\ntitle: The tide came in.\ncharacter_read: false\n---\n${lines}\n`);
    // The same on Windows, where no paragraph ends.
    await write('windows.txt', `---\r\ncharacter_read: false\r\n---\r\n\r\n${lines.replace(/\n/g, '\r\n')}\r\n`);
    // A blank line after the block: the block is a paragraph of its own, and whole.
    await write('spaced.txt', `---\ncharacter_read: false\n---\n\n${lines}\n`);
    // Long, and nothing to close.
    await write('long-calm.txt', `---\nmood: calm\n---\n\n${lines}\n`);
    await write('long-plain.txt', `${lines}\n`);
    await scan();
    const chunks = async (name: string) => (await links().findByMountPointAndPath(store, name))!.chunkCount;
    expect(await chunks('ledger.txt')).toBeGreaterThan(1);

    // With the files there, each is read for what it says.
    expect(await pass()).toMatchObject({ closed: 4, unread: 0 });
    reopen();

    db().prepare('UPDATE doc_mount_points SET basePath = ? WHERE id = ?').run(path.join(root, 'unplugged'), store);
    const { counts, unread } = await unreadBy();
    const flags = Object.fromEntries(await Promise.all(
      ['ledger.txt', 'titled.txt', 'windows.txt', 'spaced.txt', 'long-calm.txt', 'long-plain.txt'].map(async (name) => [name, (await flagsAt(name))!.read]),
    ));
    // Whatever the index could not answer for is named, and none of the four is passed over as saying nothing.
    const named = unread.map(([name]) => name).sort();
    for (const name of ['ledger.txt', 'titled.txt', 'windows.txt', 'spaced.txt']) {
      expect([name, flags[name] === false || named.includes(name)]).toEqual([name, true]);
    }
    expect(flags['spaced.txt']).toBe(false);
    expect(flags['long-plain.txt']).toBe(true);
    expect(named).not.toContain('long-plain.txt');
    expect(counts.unread).toBe(named.length);
    expect(counts.skipped).toBe(0);
  });

  it('is not downloaded when a cloud provider holds it: the index answers, or it is named', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await write('cloud.txt');
    await write('cloud-unknown.txt');
    await scan();
    await forgetText('cloud-unknown.txt');
    jest.mocked(isEvictedCloudPlaceholder).mockImplementation(() => true);
    const open = jest.spyOn(require('fs'), 'openSync');
    const { counts, unread } = await unreadBy();
    expect(open).not.toHaveBeenCalled();
    expect(counts).toMatchObject({ closed: 1, skipped: 0, unread: 1 });
    expect(unread).toEqual([['cloud-unknown.txt', 'a cloud provider holds it']]);
    expect([await flagsAt('cloud.txt'), await flagsAt('cloud-unknown.txt')]).toEqual([CLOSED, OPEN]);
  });

  it('is judged by the index when it cannot be read, and the others are still closed', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    ({ id: store, root } = await openStore('filesystem'));
    await write('locked.txt');
    await write('locked-unknown.txt');
    await write('open.txt');
    await scan();
    await forgetText('locked-unknown.txt');
    await fs.chmod(at('locked.txt'), 0o000);
    await fs.chmod(at('locked-unknown.txt'), 0o000);
    try {
      const { counts, unread } = await unreadBy();
      expect(counts).toMatchObject({ closed: 2, skipped: 0, unread: 1 });
      expect(unread).toEqual([['locked-unknown.txt', 'EACCES']]);
    } finally {
      await fs.chmod(at('locked.txt'), 0o600);
      await fs.chmod(at('locked-unknown.txt'), 0o600);
    }
    expect([await flagsAt('locked.txt'), await flagsAt('locked-unknown.txt'), await flagsAt('open.txt')]).toEqual([CLOSED, OPEN, CLOSED]);
  });

  it('reads no file outside the store: not by a path that leaves it, a link at its name, or a linked folder above it', async () => {
    if (process.platform === 'win32') return;
    ({ id: store, root } = await openStore('filesystem'));
    // Each is a calm file to the index. What the path leads to now says otherwise, outside the store.
    for (const name of ['escaped.txt', 'linked.txt', 'Notes/inside.txt']) await write(name, calm);
    await scan();
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'other-text-outside-')));
    made.push({ id: '00000000-0000-4000-8000-00000000dead', root: outside });
    for (const name of ['secret.txt', 'inside.txt']) await fs.writeFile(path.join(outside, name), SEALED);
    await fs.writeFile(path.join(path.dirname(root), 'other-text-escape.txt'), SEALED);
    try {
      db().prepare("UPDATE doc_mount_file_links SET relativePath = '../other-text-escape.txt' WHERE mountPointId = ? AND relativePath = 'escaped.txt'").run(store);
      await fs.rm(at('linked.txt'));
      await fs.symlink(path.join(outside, 'secret.txt'), at('linked.txt'));
      await fs.rm(at('Notes'), { recursive: true });
      await fs.symlink(outside, at('Notes'));
      const opened = jest.spyOn(require('fs'), 'openSync');
      expect(await pass()).toMatchObject({ closed: 0, skipped: 0, unread: 0 });
      expect(opened).not.toHaveBeenCalled();
    } finally {
      await fs.rm(path.join(path.dirname(root), 'other-text-escape.txt'), { force: true });
    }
    expect([await flagsAt('linked.txt'), await flagsAt('Notes/inside.txt')]).toEqual([OPEN, OPEN]);

    // And the file itself is read where a linked folder leads to another folder of the same store.
    await fs.rm(at('Notes'));
    await write('Real/inside.txt');
    await fs.symlink(at('Real'), at('Notes'));
    expect(await pass()).toMatchObject({ closed: 1 });
    expect(await flagsAt('Notes/inside.txt')).toEqual(CLOSED);
  });

  it('is read only at its top: a closing line past the first 64 KiB is not frontmatter that was read', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await fs.writeFile(at('long.txt'), `---\nnote: ${'x'.repeat(70 * 1024)}\ncharacter_read: false\n---\nBody.\n`);
    await fs.writeFile(at('short.txt'), SEALED + 'y'.repeat(200 * 1024));
    await scan();
    expect(await pass()).toMatchObject({ closed: 1, skipped: 0 });
    expect([await flagsAt('long.txt'), await flagsAt('short.txt')]).toEqual([OPEN, CLOSED]);
  });

  it('goes by the file on disk, and not by an older text in the index, where the file can be read', async () => {
    ({ id: store, root } = await openStore('filesystem'));
    await write('changed.txt');
    await scan();
    await fs.writeFile(at('changed.txt'), 'The line was taken out with another program.\n');
    expect(await pass()).toMatchObject({ closed: 0, unread: 0 });
    expect(await flagsAt('changed.txt')).toEqual(OPEN);
    reopen();
  });
});
