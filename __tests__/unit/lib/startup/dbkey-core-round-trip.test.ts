/**
 * The key-file and archive-bundle core (S3.P9), across both sides.
 *
 * The server reaches `lib/startup/dbkey-file.ts` and
 * `lib/characters/archive-format.ts` from source; the CLI reaches the same
 * modules through `packages/quilltap/lib/cli-core.generated.js`. These tests
 * cross the two over real files in a temp folder: a key file written by one
 * side is read by the other, an archive encrypted by the core opens through
 * the CLI's `tryDecryptArchiveBundle`, and a key file whose authentication
 * tag has been shortened is refused by both.
 *
 * @jest-environment node
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

const cliDbKey = require('../../../../packages/quilltap/lib/dbkey');
const { tryDecryptArchiveBundle } = require('../../../../packages/quilltap/lib/db-commands');

jest.mock('@/lib/paths', () => ({ getDataDir: () => global.__dbkeyCoreRoundTripDataDir }));
jest.mock('../../../../migrations/lib/logger', () => {
  const mockLogger: Record<string, unknown> = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  mockLogger.child = jest.fn(() => mockLogger);
  return { logger: mockLogger };
});

declare global {
  var __dbkeyCoreRoundTripDataDir: string;
}

const PEPPER = 'q4YrhbUq4nQ0Ml3lJmA9m1kEmZ0Lz4G0mAqTUwPTJhE=';
const CLI_UNWRAP_MESSAGE =
  "That passphrase does not open this instance's key file, or the key file is damaged.";

let tmpDir: string;

function keyPath(): string {
  return path.join(tmpDir, 'quilltap.dbkey');
}

async function importServerDbKey() {
  jest.resetModules();
  const server = await import('@/lib/startup/dbkey');
  const resolved = path.resolve(server.getDbKeyPath());
  if (!resolved.startsWith(tmpDir + path.sep)) {
    throw new Error(`Refusing to run: key file ${resolved} is outside the test folder ${tmpDir}`);
  }
  return server;
}

async function importCore() {
  return await import('@/lib/startup/dbkey-file');
}

/** Rewrite the key file on disk with its authentication tag cut to 4 bytes. */
function shortenTagOnDisk(): void {
  const data = JSON.parse(fs.readFileSync(keyPath(), 'utf8'));
  data.authTag = data.authTag.slice(0, 8);
  fs.writeFileSync(keyPath(), JSON.stringify(data, null, 2), { mode: 0o600 });
}

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-dbkey-core-'));
  global.__dbkeyCoreRoundTripDataDir = tmpDir;
  delete process.env.ENCRYPTION_MASTER_PEPPER;
  delete global.__quilltapDbKeyState;
  delete global.__quilltapHasUserPassphrase;
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.ENCRYPTION_MASTER_PEPPER;
  delete global.__quilltapDbKeyState;
  delete global.__quilltapHasUserPassphrase;
});

describe('the key file crosses between the server and the CLI', () => {
  it('the CLI reads and unwraps what the server core wrote, extra fields and all', async () => {
    const core = await importCore();
    const existing = { ...core.wrapPepper(PEPPER, 'the old key'), minServerVersion: '4.17.0' };
    core.writeDbKeyFile(keyPath(), core.rewrapDbKey(existing, PEPPER, 'the lamplighter'));

    expect(fs.statSync(keyPath()).mode & 0o777).toBe(0o600);
    const data = cliDbKey.readDbKeyFile(tmpDir);
    expect(data.minServerVersion).toBe('4.17.0');
    expect(cliDbKey.tryDecryptDbKey(data, cliDbKey.INTERNAL_PASSPHRASE)).toBeNull();
    expect(cliDbKey.decryptDbKey(data, 'the lamplighter')).toBe(PEPPER);
  });

  it('the server core reads and unwraps what the CLI wrote', async () => {
    cliDbKey.writeDbKeyFile(
      tmpDir,
      cliDbKey.preserveExtraFields({ minServerVersion: '4.17.0' }, cliDbKey.encryptDbKey(PEPPER, 'the lamplighter'))
    );

    const core = await importCore();
    const data = core.readDbKeyFile(core.dbKeyPathFor(tmpDir));
    expect(data).not.toBeNull();
    expect(data!.minServerVersion).toBe('4.17.0');
    expect(core.unwrapPepper(data!, core.INTERNAL_PASSPHRASE)).toBeNull();
    expect(core.unwrapPepper(data!, 'the lamplighter')).toBe(PEPPER);
    expect(core.decryptPepperFromFile(data!, 'the lamplighter')).toBe(PEPPER);
  });

  it('the server state machine unlocks a file the CLI wrote, and the CLI reads one the server set up', async () => {
    cliDbKey.writeDbKeyFile(tmpDir, cliDbKey.encryptDbKey(PEPPER, 'the lamplighter'));
    let server = await importServerDbKey();
    await expect(server.provisionDbKey()).resolves.toBe('needs-passphrase');
    expect(server.unlockDbKey('the lamplighter')).toBe(true);
    expect(process.env.ENCRYPTION_MASTER_PEPPER).toBe(PEPPER);

    fs.rmSync(keyPath());
    delete process.env.ENCRYPTION_MASTER_PEPPER;
    delete global.__quilltapDbKeyState;
    delete global.__quilltapHasUserPassphrase;
    server = await importServerDbKey();
    await server.provisionDbKey();
    const { pepper } = server.setupDbKey('');
    expect(cliDbKey.decryptDbKey(cliDbKey.readDbKeyFile(tmpDir), cliDbKey.INTERNAL_PASSPHRASE)).toBe(pepper);
  });

  it('the CLI gives one message for a wrong passphrase', () => {
    cliDbKey.writeDbKeyFile(tmpDir, cliDbKey.encryptDbKey(PEPPER, 'the lamplighter'));
    const data = cliDbKey.readDbKeyFile(tmpDir);
    expect(() => cliDbKey.decryptDbKey(data, 'the wrong key')).toThrow(CLI_UNWRAP_MESSAGE);
  });

  it('the CLI gives the same message when the pepper hash does not match', () => {
    cliDbKey.writeDbKeyFile(tmpDir, cliDbKey.encryptDbKey(PEPPER, 'the lamplighter'));
    const data = { ...cliDbKey.readDbKeyFile(tmpDir), pepperHash: '0'.repeat(64) };
    expect(cliDbKey.tryDecryptDbKey(data, 'the lamplighter')).toBeNull();
    expect(() => cliDbKey.decryptDbKey(data, 'the lamplighter')).toThrow(CLI_UNWRAP_MESSAGE);
  });

  it('a damaged key file throws on the CLI and reads as absent on the server', async () => {
    fs.writeFileSync(keyPath(), 'not a key file', { mode: 0o600 });
    expect(() => cliDbKey.readDbKeyFile(tmpDir)).toThrow(SyntaxError);

    const server = await importServerDbKey();
    await expect(server.provisionDbKey()).resolves.toBe('needs-setup');
  });

  it('both sides drop the legacy hasPassphrase flag; only the server rewrites the file', async () => {
    const core = await importCore();
    core.writeDbKeyFile(keyPath(), { ...core.wrapPepper(PEPPER, core.INTERNAL_PASSPHRASE), hasPassphrase: false });
    expect(cliDbKey.readDbKeyFile(tmpDir)).not.toHaveProperty('hasPassphrase');
    // A CLI read writes nothing (S3.P11 rework 10): the flag stays on disk.
    expect(JSON.parse(fs.readFileSync(keyPath(), 'utf8'))).toHaveProperty('hasPassphrase');
    core.readDbKeyFile(keyPath());
    expect(JSON.parse(fs.readFileSync(keyPath(), 'utf8'))).not.toHaveProperty('hasPassphrase');

    core.writeDbKeyFile(keyPath(), { ...core.wrapPepper(PEPPER, core.INTERNAL_PASSPHRASE), hasPassphrase: true });
    const info = jest.fn();
    const read = core.readDbKeyFile(keyPath(), { debug: jest.fn(), info, warn: jest.fn(), error: jest.fn() });
    expect(read).not.toHaveProperty('hasPassphrase');
    expect(info).toHaveBeenCalledWith('Stripping legacy hasPassphrase flag from .dbkey file', { path: keyPath() });
  });
});

describe('a key file with a shortened authentication tag', () => {
  it('is refused by the CLI', () => {
    cliDbKey.writeDbKeyFile(tmpDir, cliDbKey.encryptDbKey(PEPPER, cliDbKey.INTERNAL_PASSPHRASE));
    shortenTagOnDisk();
    const data = cliDbKey.readDbKeyFile(tmpDir);
    expect(data.authTag).toHaveLength(8);
    expect(cliDbKey.tryDecryptDbKey(data, cliDbKey.INTERNAL_PASSPHRASE)).toBeNull();
    expect(() => cliDbKey.decryptDbKey(data, cliDbKey.INTERNAL_PASSPHRASE)).toThrow(CLI_UNWRAP_MESSAGE);
  });

  it('is refused by the server', async () => {
    cliDbKey.writeDbKeyFile(tmpDir, cliDbKey.encryptDbKey(PEPPER, cliDbKey.INTERNAL_PASSPHRASE));
    shortenTagOnDisk();

    const core = await importCore();
    const data = core.readDbKeyFile(keyPath())!;
    expect(core.decryptPepperFromFile(data, core.INTERNAL_PASSPHRASE)).toBeNull();
    expect(core.unwrapPepper(data, core.INTERNAL_PASSPHRASE)).toBeNull();

    const server = await importServerDbKey();
    await expect(server.provisionDbKey()).resolves.toBe('needs-passphrase');
    expect(server.unlockDbKey(core.INTERNAL_PASSPHRASE)).toBe(false);
    expect(process.env.ENCRYPTION_MASTER_PEPPER).toBeUndefined();
  });
});

describe('an archive bundle encrypted by the core opens through the CLI', () => {
  it('round-trips, answers null to a wrong passphrase, and throws on damage', async () => {
    const { encryptArchive, ArchiveIntegrityError, ArchiveFormatError } = await import(
      '@/lib/characters/archive-format'
    );
    const plaintext = Buffer.from('{"kind":"character","line":1}\n'.repeat(64), 'utf8');
    const bundle = encryptArchive(plaintext, 'the lamplighter');
    const bundlePath = path.join(tmpDir, 'bundle.qtaparc');
    fs.writeFileSync(bundlePath, bundle);
    const onDisk = fs.readFileSync(bundlePath);

    expect(tryDecryptArchiveBundle(onDisk, 'the lamplighter').equals(plaintext)).toBe(true);
    expect(tryDecryptArchiveBundle(onDisk, 'the wrong key')).toBeNull();

    const tampered = Buffer.from(onDisk);
    tampered[tampered.length - 20] ^= 0xff;
    // The CLI's errors are the bundle's classes, not the source's: compare by name.
    expect(() => tryDecryptArchiveBundle(tampered, 'the lamplighter')).toThrow(
      expect.objectContaining({ name: new ArchiveIntegrityError('x').name })
    );
    expect(() => tryDecryptArchiveBundle(onDisk.subarray(0, 10), 'the lamplighter')).toThrow(
      expect.objectContaining({ name: new ArchiveFormatError('x').name })
    );
  });

  it('opens a no-passphrase bundle with the core sentinel', async () => {
    const { encryptArchive } = await import('@/lib/characters/archive-format');
    const core = await importCore();
    const plaintext = Buffer.from('plain bytes');
    const bundle = encryptArchive(plaintext, core.INTERNAL_PASSPHRASE);
    expect(tryDecryptArchiveBundle(bundle, cliDbKey.INTERNAL_PASSPHRASE).equals(plaintext)).toBe(true);
  });
});
