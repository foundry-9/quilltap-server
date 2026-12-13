/**
 * @jest-environment node
 *
 * Passphrase-change re-encryption of archive bundles (§4.2c). Uses the real
 * crypto module and real bundles with `bundle.json` sidecars in a temp
 * `files/` directory, so the sweep is proven against what is on disk.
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

jest.mock('@/lib/startup/dbkey', () => ({
  INTERNAL_PASSPHRASE: '__quilltap_no_passphrase__',
  getHasUserPassphrase: jest.fn(() => false),
}));

import { reencryptArchiveBundles } from '@/lib/characters/archive-reencrypt';
import { encryptArchive, decryptArchive } from '@/lib/characters/archive-crypto';

const OLD = 'old-passphrase';
const NEW = 'new-passphrase';

const ID_A = '00000000-0000-4000-8000-00000000000a';
const ID_B = '00000000-0000-4000-8000-00000000000b';
const ID_LEGACY = '00000000-0000-4000-8000-00000000000c';
const ID_STALE = '00000000-0000-4000-8000-00000000000d';
const ID_NOBYTES = '00000000-0000-4000-8000-00000000000e';
const ID_GOOD = '00000000-0000-4000-8000-00000000000f';

const tempDirs: string[] = [];

interface FixtureBundle {
  id: string;
  originalFilename: string;
  /** null: a sidecar whose bytes are gone. */
  bytes: Buffer | null;
}

function installFixtures(bundles: FixtureBundle[]) {
  for (const bundle of bundles) {
    const dir = path.join(mockFilesDir, bundle.id);
    fs.mkdirSync(dir, { recursive: true });
    if (bundle.bytes) fs.writeFileSync(path.join(dir, 'character-archive.qtap'), bundle.bytes);
    fs.writeFileSync(
      path.join(dir, 'bundle.json'),
      JSON.stringify({
        id: bundle.id,
        sha256: 'a'.repeat(64),
        size: bundle.bytes?.length ?? 0,
        originalFilename: bundle.originalFilename,
        mimeType: 'application/octet-stream',
        createdAt: '2026-08-10T00:00:00.000Z',
        updatedAt: '2026-08-10T00:00:00.000Z',
      })
    );
  }
}

function bytesOf(id: string): Buffer {
  return fs.readFileSync(path.join(mockFilesDir, id, 'character-archive.qtap'));
}

function sidecarOf(id: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(path.join(mockFilesDir, id, 'bundle.json'), 'utf8'));
}

beforeEach(() => {
  mockFilesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-archive-reencrypt-'));
  tempDirs.push(mockFilesDir);
});

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe('reencryptArchiveBundles', () => {
  it('rewrites every bundle — including pre-encryption plaintext ones — under the new passphrase', async () => {
    const contentA = Buffer.from('bundle A ndjson');
    const contentB = Buffer.from('bundle B ndjson');
    const contentLegacy = Buffer.from('{"kind":"manifest"}\n');
    installFixtures([
      { id: ID_A, originalFilename: 'a.qtap', bytes: encryptArchive(contentA, OLD) },
      { id: ID_B, originalFilename: 'b.qtap', bytes: encryptArchive(contentB, OLD) },
      // A bundle written before archive encryption existed: plaintext NDJSON.
      { id: ID_LEGACY, originalFilename: 'legacy.qtap', bytes: contentLegacy },
    ]);
    // A directory that is not a bundle (no sidecar) is not swept.
    fs.mkdirSync(path.join(mockFilesDir, '00000000-0000-4000-8000-000000000099'));

    const result = await reencryptArchiveBundles(OLD, NEW);

    expect(result).toMatchObject({ total: 3, reencrypted: 3, failures: [] });
    expect(decryptArchive(bytesOf(ID_A), NEW).equals(contentA)).toBe(true);
    expect(decryptArchive(bytesOf(ID_B), NEW).equals(contentB)).toBe(true);
    expect(decryptArchive(bytesOf(ID_LEGACY), NEW).equals(contentLegacy)).toBe(true);
    // The old passphrase no longer opens anything.
    expect(() => decryptArchive(bytesOf(ID_A), OLD)).toThrow(/predates/);
    // The sidecar's size tracks the rewritten bytes; the plaintext digest and
    // the rest of the record stand.
    const sidecar = sidecarOf(ID_A);
    expect(sidecar.size).toBe(bytesOf(ID_A).length);
    expect(sidecar.sha256).toBe('a'.repeat(64));
    expect(sidecar.originalFilename).toBe('a.qtap');
    expect(sidecar.createdAt).toBe('2026-08-10T00:00:00.000Z');
    expect(sidecar.updatedAt).not.toBe('2026-08-10T00:00:00.000Z');
  });

  it('names the bundles left behind and keeps sweeping past them', async () => {
    const good = Buffer.from('good bundle');
    const stale = encryptArchive(Buffer.from('stale'), 'even-older-passphrase');
    installFixtures([
      // Sealed under some third passphrase — an earlier change that failed
      // partway. It must be *named*, not silently skipped.
      { id: ID_STALE, originalFilename: 'stale.qtap', bytes: stale },
      { id: ID_NOBYTES, originalFilename: 'nobytes.qtap', bytes: null },
      { id: ID_GOOD, originalFilename: 'good.qtap', bytes: encryptArchive(good, OLD) },
    ]);

    const result = await reencryptArchiveBundles(OLD, NEW);

    expect(result.total).toBe(3);
    expect(result.reencrypted).toBe(1);
    expect(result.failures).toHaveLength(2);
    const staleFailure = result.failures.find((f) => f.fileId === ID_STALE)!;
    expect(staleFailure.filename).toBe('stale.qtap');
    expect(staleFailure.reason).toMatch(/does not open with the old passphrase/);
    const missing = result.failures.find((f) => f.fileId === ID_NOBYTES)!;
    expect(missing.reason).toMatch(/bytes are missing/);
    // The failure did not abort the sweep: the good bundle was still rewritten.
    expect(decryptArchive(bytesOf(ID_GOOD), NEW).equals(good)).toBe(true);
    // The stale bundle is untouched, still under its original passphrase.
    expect(decryptArchive(bytesOf(ID_STALE), 'even-older-passphrase').toString()).toBe('stale');
    expect(sidecarOf(ID_STALE).size).toBe(stale.length);
  });

  it('is a quiet no-op on an empty archive library', async () => {
    const result = await reencryptArchiveBundles(OLD, NEW);

    expect(result).toEqual({ total: 0, reencrypted: 0, failures: [] });
    expect(fs.readdirSync(mockFilesDir)).toEqual([]);
  });
});
