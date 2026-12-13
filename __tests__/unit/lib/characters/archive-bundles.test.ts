/**
 * @jest-environment node
 *
 * Archive bundles on disk and their `bundle.json` sidecars (refactor 4.17
 * file identity spec §5.7, decision 12), on a real temp `files/` directory.
 */

import { afterAll, beforeEach, describe, expect, it } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

let mockFilesDir = '';

jest.mock('@/lib/paths', () => ({
  ...jest.requireActual('@/lib/paths'),
  getFilesDir: () => mockFilesDir,
}));

import {
  ARCHIVE_BUNDLE_FILENAME,
  ARCHIVE_SIDECAR_FILENAME,
  archiveBundleExistsSync,
  archiveBundleKey,
  archiveBundlePath,
  archiveSidecarFromLegacyRow,
  archiveSidecarKey,
  archiveSidecarPath,
  deleteArchiveBundle,
  isArchiveBundleId,
  listArchiveBundles,
  readArchiveBundleBytes,
  readArchiveSidecar,
  readArchiveSidecarSync,
  serializeArchiveSidecar,
  writeArchiveBundleBytes,
  writeArchiveSidecar,
  writeArchiveSidecarSync,
  type ArchiveBundleSidecar,
} from '@/lib/characters/archive-bundles';

const ID_A = '00000000-0000-4000-8000-00000000000a';
const ID_B = '00000000-0000-4000-8000-00000000000b';

const tempDirs: string[] = [];

function sidecar(id: string, overrides: Partial<ArchiveBundleSidecar> = {}): ArchiveBundleSidecar {
  return {
    id,
    sha256: 'c'.repeat(64),
    size: 12,
    originalFilename: '2026-08-10T00-00-00-000Z-character-archive.qtap',
    mimeType: 'application/octet-stream',
    createdAt: '2026-08-10T00:00:00.000Z',
    updatedAt: '2026-08-10T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  mockFilesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-archive-bundles-'));
  tempDirs.push(mockFilesDir);
});

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe('ids, keys and paths', () => {
  it('a bundle id is a UUID', () => {
    expect(isArchiveBundleId(ID_A)).toBe(true);
    expect(isArchiveBundleId('_thumbnails')).toBe(false);
    expect(isArchiveBundleId('../etc')).toBe(false);
    expect(isArchiveBundleId(null)).toBe(false);
  });

  it('names the bundle and sidecar under files/<id>/', () => {
    expect(archiveBundleKey(ID_A)).toBe(`${ID_A}/${ARCHIVE_BUNDLE_FILENAME}`);
    expect(archiveSidecarKey(ID_A)).toBe(`${ID_A}/${ARCHIVE_SIDECAR_FILENAME}`);
    expect(archiveBundlePath(ID_A)).toBe(path.join(mockFilesDir, ID_A, 'character-archive.qtap'));
    expect(archiveSidecarPath(ID_A, '/elsewhere')).toBe(path.join('/elsewhere', ID_A, 'bundle.json'));
  });

  it('refuses a path for an id that is not a UUID', () => {
    expect(() => archiveBundlePath('../../escape')).toThrow(/Not an archive bundle id/);
    expect(() => archiveSidecarPath('x')).toThrow(/Not an archive bundle id/);
  });
});

describe('sidecars', () => {
  it('round-trips through the default files directory', async () => {
    await writeArchiveSidecar(sidecar(ID_A));

    expect(await readArchiveSidecar(ID_A)).toEqual(sidecar(ID_A));
    expect(readArchiveSidecarSync(ID_A)).toEqual(sidecar(ID_A));
    const text = fs.readFileSync(path.join(mockFilesDir, ID_A, 'bundle.json'), 'utf8');
    expect(text).toBe(serializeArchiveSidecar(sidecar(ID_A)));
    expect(text.endsWith('\n')).toBe(true);
  });

  it('writes blocking for migrations, into a given files directory', () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-archive-bundles-other-'));
    tempDirs.push(other);

    writeArchiveSidecarSync(sidecar(ID_B), other);

    expect(readArchiveSidecarSync(ID_B, other)).toEqual(sidecar(ID_B));
    expect(readArchiveSidecarSync(ID_B)).toBeNull();
  });

  it('refuses to write an invalid sidecar', async () => {
    await expect(writeArchiveSidecar(sidecar(ID_A, { sha256: 'short' }))).rejects.toThrow();
    expect(fs.existsSync(path.join(mockFilesDir, ID_A, 'bundle.json'))).toBe(false);
  });

  it('reads null for a missing, malformed, mis-shaped or mismatched sidecar', async () => {
    expect(await readArchiveSidecar(ID_A)).toBeNull();
    expect(await readArchiveSidecar('not-an-id')).toBeNull();

    fs.mkdirSync(path.join(mockFilesDir, ID_A));
    fs.writeFileSync(path.join(mockFilesDir, ID_A, 'bundle.json'), '{ not json');
    expect(await readArchiveSidecar(ID_A)).toBeNull();

    fs.writeFileSync(path.join(mockFilesDir, ID_A, 'bundle.json'), JSON.stringify({ id: ID_A }));
    expect(await readArchiveSidecar(ID_A)).toBeNull();

    // Copied from another bundle: it describes that one, not this.
    fs.writeFileSync(path.join(mockFilesDir, ID_A, 'bundle.json'), JSON.stringify(sidecar(ID_B)));
    expect(await readArchiveSidecar(ID_A)).toBeNull();
    expect(readArchiveSidecarSync(ID_A)).toBeNull();
  });

  it('defaults a missing mimeType', async () => {
    const { mimeType: _m, ...rest } = sidecar(ID_A);
    fs.mkdirSync(path.join(mockFilesDir, ID_A));
    fs.writeFileSync(path.join(mockFilesDir, ID_A, 'bundle.json'), JSON.stringify(rest));

    expect((await readArchiveSidecar(ID_A))?.mimeType).toBe('application/octet-stream');
  });

  it('builds a sidecar from a retired ARCHIVE row', () => {
    expect(archiveSidecarFromLegacyRow({
      id: ID_A,
      sha256: 'c'.repeat(64),
      size: 12,
      originalFilename: 'x.qtap',
      mimeType: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: null,
    })).toEqual({
      id: ID_A,
      sha256: 'c'.repeat(64),
      size: 12,
      originalFilename: 'x.qtap',
      mimeType: 'application/octet-stream',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
  });
});

describe('bundle bytes', () => {
  it('writes, reads and reports the bytes', async () => {
    expect(archiveBundleExistsSync(ID_A)).toBe(false);
    expect(await readArchiveBundleBytes(ID_A)).toBeNull();

    await writeArchiveBundleBytes(ID_A, Buffer.from('ENC!payload'));

    expect(archiveBundleExistsSync(ID_A)).toBe(true);
    expect((await readArchiveBundleBytes(ID_A))?.toString()).toBe('ENC!payload');
    expect(await readArchiveBundleBytes('not-an-id')).toBeNull();
    expect(archiveBundleExistsSync('not-an-id')).toBe(false);
  });
});

describe('listing and deleting', () => {
  it('lists the bundles with a readable sidecar, newest first', async () => {
    await writeArchiveSidecar(sidecar(ID_A, { createdAt: '2026-01-01T00:00:00.000Z' }));
    await writeArchiveSidecar(sidecar(ID_B, { createdAt: '2026-02-01T00:00:00.000Z' }));
    // A bundle directory with no sidecar, a non-UUID directory, a loose file.
    fs.mkdirSync(path.join(mockFilesDir, '00000000-0000-4000-8000-0000000000ff'));
    fs.mkdirSync(path.join(mockFilesDir, '_thumbnails'));
    fs.writeFileSync(path.join(mockFilesDir, 'stray.txt'), 'x');

    const listed = await listArchiveBundles();

    expect(listed.map((b) => b.id)).toEqual([ID_B, ID_A]);
  });

  it('lists nothing when the files directory does not exist', async () => {
    expect(await listArchiveBundles(path.join(mockFilesDir, 'nowhere'))).toEqual([]);
  });

  it('deletes the bytes, the sidecar and the directory', async () => {
    await writeArchiveBundleBytes(ID_A, Buffer.from('x'));
    await writeArchiveSidecar(sidecar(ID_A));

    expect(await deleteArchiveBundle(ID_A)).toBe(true);

    expect(fs.existsSync(path.join(mockFilesDir, ID_A))).toBe(false);
    expect(await deleteArchiveBundle(ID_A)).toBe(false);
    expect(await deleteArchiveBundle('not-an-id')).toBe(false);
  });

  it('leaves the directory when something else is in it', async () => {
    await writeArchiveBundleBytes(ID_A, Buffer.from('x'));
    fs.writeFileSync(path.join(mockFilesDir, ID_A, 'other.txt'), 'keep me');

    expect(await deleteArchiveBundle(ID_A)).toBe(true);

    expect(fs.readdirSync(path.join(mockFilesDir, ID_A))).toEqual(['other.txt']);
  });
});
