/**
 * fileStorageManager.readRawOrThrow / readRaw: an absent file and an
 * unreadable one are told apart. The start-up legacy-file settle reads
 * through readRawOrThrow, so a file it cannot read is an error (retried next
 * boot), never "no bytes" (which lets drop-files-table-v1 drop the table).
 */
import path from 'path';
import fs from 'fs';
import os from 'os';

jest.unmock('@/lib/file-storage/manager');
jest.mock('@/lib/paths', () => ({
  ...jest.requireActual('@/lib/paths'),
  getFilesDir: jest.fn(() => (global as unknown as { __filesDir: string }).__filesDir),
}));

import { fileStorageManager } from '@/lib/file-storage/manager';

const KEY = 'file-x/avatar.png';
let tmp: string;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'read-raw-'));
  (global as unknown as { __filesDir: string }).__filesDir = tmp;
  fs.mkdirSync(path.join(tmp, 'file-x'));
  fs.writeFileSync(path.join(tmp, KEY), Buffer.from('PNGBYTES'));
  fs.writeFileSync(path.join(tmp, 'file-x/readable.png'), Buffer.from('OK'));
  fs.chmodSync(path.join(tmp, KEY), 0o000); // stat works, read fails with EACCES
});

afterAll(() => {
  fs.chmodSync(path.join(tmp, KEY), 0o644);
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('fileStorageManager raw reads', () => {
  it('readRawOrThrow answers null only when nothing is at the key', async () => {
    await expect(fileStorageManager.readRawOrThrow('file-x/missing.png')).resolves.toBeNull();
    await expect(fileStorageManager.readRawOrThrow('file-x/readable.png')).resolves.toEqual(Buffer.from('OK'));
  });

  it('readRawOrThrow throws for a file that is there but cannot be read', async () => {
    await expect(fileStorageManager.readRawOrThrow(KEY)).rejects.toThrow(/EACCES|permission/i);
  });

  it('readRaw (derived data) still answers null for the unreadable file', async () => {
    await expect(fileStorageManager.readRaw(KEY)).resolves.toBeNull();
  });
});
