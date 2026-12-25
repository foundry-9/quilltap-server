/**
 * `convertWrittenSvgBlobs` (#1002): of the links a restore or an import has
 * just written, the plain `.svg` blobs become documents through
 * `storeMountFile`, by the migration's own rules, and no other link is
 * touched. A failure is reported, never thrown. The rules over the migration:
 * `__tests__/unit/migrations/convert-svg-blobs-to-documents.test.ts`; over a
 * real instance: `__tests__/integration/lib/backup/svg-blobs-restore-import.integration.test.ts`.
 */

jest.mock('better-sqlite3', () =>
  require(require('path').join(process.cwd(), 'node_modules', 'better-sqlite3'))
);
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/mount-index/store-file', () => ({ storeMountFile: jest.fn() }));
jest.mock('@/lib/database/backends/sqlite/mount-index-client', () => ({
  getRawMountIndexDatabase: jest.fn(),
  isMountIndexDegraded: jest.fn(() => false),
}));

import Database from 'better-sqlite3';
import { getRawMountIndexDatabase } from '@/lib/database/backends/sqlite/mount-index-client';
import { storeMountFile } from '@/lib/mount-index/store-file';
import { convertWrittenSvgBlobs, svgConversionWarning } from '@/lib/mount-index/svg-blob-conversion';
import { getRepositories } from '@/lib/repositories/factory';

const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>');
const NOT_UTF8 = Buffer.concat([Buffer.from('<svg>'), Buffer.from([0xff, 0xfe]), Buffer.from('</svg>')]);
const CHANGED = '2025-03-04T05:06:07.000Z';

let db: InstanceType<typeof Database>;
const setLinkTimestamps = jest.fn(async () => true);
const store = jest.mocked(storeMountFile);

function put(id: string, relativePath: string, data = SVG, extra: { text?: string; group?: string } = {}) {
  db.prepare('INSERT INTO doc_mount_file_links VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, `file-${id}`, 'store', relativePath, extra.text ?? null, extra.group ?? null, CHANGED);
  db.prepare('INSERT INTO doc_mount_blobs VALUES (?, ?, ?)').run(`blob-${id}`, `file-${id}`, data);
}
const stored = () => store.mock.calls.map(([input]) => input.relativePath);

beforeEach(() => {
  jest.clearAllMocks();
  db = new Database(':memory:');
  db.exec(`
    CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, mountType TEXT);
    CREATE TABLE doc_mount_file_links (id TEXT PRIMARY KEY, fileId TEXT, mountPointId TEXT, relativePath TEXT, extractedText TEXT, linkGroupId TEXT, lastModified TEXT);
    CREATE TABLE doc_mount_blobs (id TEXT PRIMARY KEY, fileId TEXT, data BLOB);
    INSERT INTO doc_mount_points VALUES ('store', 'database');
  `);
  jest.mocked(getRawMountIndexDatabase).mockReturnValue(db as never);
  jest.mocked(getRepositories).mockReturnValue({
    docMountBlobs: {
      readData: async (id: string) => (db.prepare('SELECT data FROM doc_mount_blobs WHERE id = ?').get(id) as { data: Buffer } | undefined)?.data ?? null,
    },
    docMountFileLinks: { setLinkTimestamps, findByIdWithContent: async () => null },
  } as never);
  store.mockImplementation(async ({ relativePath }) => ({ kind: 'document', relativePath }) as never);
});
afterEach(() => { db.close(); });

it('converts the links it is given and no other, and puts their dates back', async () => {
  put('mine', 'art/mine.svg');
  put('theirs', 'art/theirs.svg');
  await expect(convertWrittenSvgBlobs(['mine', 'never-was'])).resolves.toEqual({ converted: 1, failed: 0 });
  expect(stored()).toEqual(['art/mine.svg']);
  expect(store.mock.calls[0][0]).toMatchObject({ collisionStrategy: 'overwrite', allowDisabledStore: true, enqueueEmbedding: false });
  expect(setLinkTimestamps.mock.calls).toEqual([['mine', { lastModified: CHANGED }]]);
});

it('leaves a kept picture, a hard link of one, one too large and one that is not text', async () => {
  put('kept', 'photos/crest.svg', SVG, { text: 'The family crest', group: 'g' });
  put('twin', 'art/crest.svg', SVG, { group: 'g' });
  put('large', 'art/survey.svg', Buffer.from(`<svg>${' '.repeat(1024 * 1024)}</svg>`));
  put('noise', 'art/noise.svg', NOT_UTF8);
  await expect(convertWrittenSvgBlobs(['kept', 'twin', 'large', 'noise'])).resolves.toEqual({ converted: 0, failed: 0 });
  expect(store).not.toHaveBeenCalled();
});

it('counts a refused write and goes on to the next', async () => {
  put('a', 'art/a.svg');
  put('b', 'art/b.svg');
  store.mockRejectedValueOnce(new Error('The store is being converted'));
  await expect(convertWrittenSvgBlobs(['a', 'b'])).resolves.toEqual({ converted: 1, failed: 1 });
});

it('reports, and does not throw, when the store database cannot be asked', async () => {
  db.exec('DROP TABLE doc_mount_blobs');
  await expect(convertWrittenSvgBlobs(['a'])).resolves.toEqual({ converted: 0, failed: 1 });
});

it('asks nothing when nothing was written', async () => {
  await expect(convertWrittenSvgBlobs([])).resolves.toEqual({ converted: 0, failed: 0 });
  expect(getRawMountIndexDatabase).not.toHaveBeenCalled();
});

it('has one sentence for what could not be converted, and none for nothing', () => {
  expect(svgConversionWarning(0)).toBeNull();
  expect(svgConversionWarning(1)).toBe('1 SVG file from an older version could not be made editable as text and is kept as a picture');
  expect(svgConversionWarning(3)).toMatch(/^3 SVG files .* are kept as pictures$/);
});
