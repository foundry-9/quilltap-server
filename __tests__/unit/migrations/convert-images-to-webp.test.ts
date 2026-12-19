/**
 * convert-images-to-webp-v1 (#719), against real files and a real database.
 *
 *   - an image sharp cannot decode is skipped, not fatal;
 *   - two images that would share a `.webp` name get two files, and an
 *     existing `.webp` is never written over;
 *   - an animated GIF keeps its frames, and a photo is turned upright by its
 *     EXIF orientation.
 *
 * Guards: migrations/scripts/convert-images-to-webp.ts
 */

import path from 'path';
import fs from 'fs';
import os from 'os';
import sharp from 'sharp';

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../migrations/lib/progress', () => ({
  reportProgress: jest.fn(),
}));

jest.mock('../../../migrations/lib/database-utils', () => {
  const mainDb = () => (global as Record<string, any>).__testMainDb;
  return {
    isSQLiteBackend: jest.fn(() => true),
    getSQLiteDatabase: jest.fn(() => mainDb()),
    sqliteTableExists: jest.fn(() => true),
    querySQLite: jest.fn((sql: string, params: unknown[] = []) => mainDb().prepare(sql).all(...params)),
    executeSQLite: jest.fn((sql: string, params: unknown[] = []) => {
      mainDb().prepare(sql).run(...params);
    }),
  };
});

jest.mock('../../../lib/paths', () => ({
  getFilesDir: jest.fn(() => (global as Record<string, unknown>).__testFilesDir as string),
}));

import {
  convertImagesToWebPMigration as migration,
  convertBufferToWebP,
  pickFreeStorageKey,
} from '../../../migrations/scripts/convert-images-to-webp';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

let filesDir: string;
let db: any;

async function solid(format: 'png' | 'jpeg' | 'webp', rgb: [number, number, number]): Promise<Buffer> {
  const image = sharp({
    create: { width: 8, height: 4, channels: 3, background: { r: rgb[0], g: rgb[1], b: rgb[2] } },
  });
  return format === 'png' ? image.png().toBuffer() : format === 'jpeg' ? image.jpeg().toBuffer() : image.webp().toBuffer();
}

function addFile(id: string, storageKey: string, mimeType: string, bytes: Buffer): void {
  const abs = path.join(filesDir, storageKey);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, bytes);
  db.prepare(
    'INSERT INTO files (id, storageKey, originalFilename, mimeType, size, sha256) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, storageKey, path.basename(storageKey), mimeType, bytes.length, `sha-${id}`);
}

function row(id: string): { storageKey: string; mimeType: string; size: number; sha256: string } {
  return db.prepare('SELECT storageKey, mimeType, size, sha256 FROM files WHERE id = ?').get(id);
}

beforeEach(() => {
  filesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-webp-migration-'));
  (global as Record<string, unknown>).__testFilesDir = filesDir;
  db = new Database(':memory:');
  (global as Record<string, unknown>).__testMainDb = db;
  db.exec(`
    CREATE TABLE "files" (
      "id" TEXT PRIMARY KEY, "storageKey" TEXT, "originalFilename" TEXT,
      "mimeType" TEXT, "size" INTEGER, "sha256" TEXT
    )
  `);
});

afterEach(() => {
  db.close();
  fs.rmSync(filesDir, { recursive: true, force: true });
});

describe('convert-images-to-webp-v1', () => {
  it('is labelled with the release that first shipped it (#759)', () => {
    expect(migration.introducedInVersion).toBe('4.2.0');
  });

  it('skips an image that cannot be decoded and converts the rest', async () => {
    addFile('good', 'proj/good.png', 'image/png', await solid('png', [200, 10, 10]));
    addFile('empty', 'proj/empty.png', 'image/png', Buffer.alloc(0));
    addFile('garbage', 'proj/garbage.jpg', 'image/jpeg', Buffer.from('this is not a picture'));

    const result = await migration.run();

    expect(result.success).toBe(true);
    expect(result.error).toBeUndefined();
    expect(result.itemsAffected).toBe(1);
    expect(row('good')).toMatchObject({ storageKey: 'proj/good.webp', mimeType: 'image/webp' });
    expect(row('empty')).toMatchObject({ storageKey: 'proj/empty.png', mimeType: 'image/png', sha256: 'sha-empty' });
    expect(row('garbage')).toMatchObject({ storageKey: 'proj/garbage.jpg', mimeType: 'image/jpeg' });
    expect(fs.existsSync(path.join(filesDir, 'proj/empty.png'))).toBe(true);
    expect(fs.readFileSync(path.join(filesDir, 'proj/garbage.jpg')).toString()).toBe('this is not a picture');
  });

  it('gives two images of one stem two files', async () => {
    addFile('png', 'proj/cover.png', 'image/png', await solid('png', [255, 0, 0]));
    addFile('jpg', 'proj/cover.jpg', 'image/jpeg', await solid('jpeg', [0, 0, 255]));

    const result = await migration.run();

    expect(result.success).toBe(true);
    const keys = [row('png').storageKey, row('jpg').storageKey].sort();
    expect(keys).toEqual(['proj/cover (2).webp', 'proj/cover.webp']);
    for (const id of ['png', 'jpg']) {
      const stored = fs.readFileSync(path.join(filesDir, row(id).storageKey));
      expect(stored.length).toBe(row(id).size);
    }
    expect(row('png').sha256).not.toBe(row('jpg').sha256);
    expect(fs.existsSync(path.join(filesDir, 'proj/cover.png'))).toBe(false);
    expect(fs.existsSync(path.join(filesDir, 'proj/cover.jpg'))).toBe(false);
  });

  it('never writes over an existing .webp', async () => {
    const existing = await solid('webp', [0, 255, 0]);
    addFile('webp', 'proj/cover.webp', 'image/webp', existing);
    addFile('png', 'proj/cover.png', 'image/png', await solid('png', [255, 0, 0]));

    await migration.run();

    expect(row('png').storageKey).toBe('proj/cover (2).webp');
    expect(fs.readFileSync(path.join(filesDir, 'proj/cover.webp')).equals(existing)).toBe(true);
    expect(row('webp')).toMatchObject({ storageKey: 'proj/cover.webp', sha256: 'sha-webp' });
  });

  describe('a run cut off between writing the .webp and updating the row', () => {
    const webpFiles = () => fs.readdirSync(path.join(filesDir, 'proj')).filter(name => name.endsWith('.webp')).sort();

    it('takes back the .webp a killed run left with no row, rather than write cover (2).webp', async () => {
      const png = await solid('png', [255, 0, 0]);
      addFile('png', 'proj/cover.png', 'image/png', png);
      // The killed run's step 7: the .webp is on disk, the row still names the PNG.
      fs.writeFileSync(path.join(filesDir, 'proj/cover.webp'), await convertBufferToWebP(png));

      const result = await migration.run();

      expect(result.success).toBe(true);
      expect(row('png')).toMatchObject({ storageKey: 'proj/cover.webp', mimeType: 'image/webp' });
      expect(webpFiles()).toEqual(['cover.webp']);
      expect(fs.existsSync(path.join(filesDir, 'proj/cover.png'))).toBe(false);
    });

    it('removes the .webp when the row update throws, and the retry writes the plain name', async () => {
      addFile('png', 'proj/cover.png', 'image/png', await solid('png', [255, 0, 0]));
      const { executeSQLite } = jest.requireMock('../../../migrations/lib/database-utils') as { executeSQLite: jest.Mock };
      executeSQLite.mockImplementationOnce(() => {
        throw new Error('SQLITE_FULL: database or disk is full');
      });

      const first = await migration.run();

      expect(first.success).toBe(false);
      expect(row('png')).toMatchObject({ storageKey: 'proj/cover.png', mimeType: 'image/png' });
      expect(webpFiles()).toEqual([]);

      const retry = await migration.run();

      expect(retry.success).toBe(true);
      expect(row('png').storageKey).toBe('proj/cover.webp');
      expect(webpFiles()).toEqual(['cover.webp']);
    });

    it('still never takes a .webp no row holds whose bytes differ', async () => {
      addFile('png', 'proj/cover.png', 'image/png', await solid('png', [255, 0, 0]));
      const stray = await solid('webp', [0, 255, 0]);
      fs.writeFileSync(path.join(filesDir, 'proj/cover.webp'), stray);

      await migration.run();

      expect(row('png').storageKey).toBe('proj/cover (2).webp');
      expect(fs.readFileSync(path.join(filesDir, 'proj/cover.webp')).equals(stray)).toBe(true);
    });
  });

  it('keeps every frame of an animated GIF', async () => {
    // Three opaque frames of different colours.
    const frame = (r: number, g: number, b: number) =>
      Buffer.concat(Array.from({ length: 16 }, () => Buffer.from([r, g, b, 255])));
    const gif = await sharp(Buffer.concat([frame(255, 0, 0), frame(0, 255, 0), frame(0, 0, 255)]), {
      raw: { width: 4, height: 12, channels: 4, pageHeight: 4 },
    })
      .gif()
      .toBuffer();
    expect((await sharp(gif, { animated: true }).metadata()).pages).toBe(3);

    const webp = await convertBufferToWebP(gif);

    const meta = await sharp(webp, { animated: true }).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.pages).toBe(3);
  });

  it('turns a photo upright by its EXIF orientation', async () => {
    const sideways = await sharp({
      create: { width: 8, height: 4, channels: 3, background: { r: 9, g: 9, b: 9 } },
    })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();

    const webp = await convertBufferToWebP(sideways);

    const meta = await sharp(webp).metadata();
    expect([meta.width, meta.height]).toEqual([4, 8]);
    expect(meta.orientation ?? 1).toBe(1);
  });
});

describe('pickFreeStorageKey', () => {
  it('keeps the desired key when nothing holds it, or when it is the row\'s own', () => {
    expect(pickFreeStorageKey('a/b.webp', 'a/b.png', () => false)).toBe('a/b.webp');
    expect(pickFreeStorageKey('a/b.webp', 'a/b.webp', () => true)).toBe('a/b.webp');
  });

  it('counts up past taken names', () => {
    const taken = new Set(['a/b.webp', 'a/b (2).webp']);
    expect(pickFreeStorageKey('a/b.webp', 'a/b.png', (key) => taken.has(key))).toBe('a/b (3).webp');
  });
});
