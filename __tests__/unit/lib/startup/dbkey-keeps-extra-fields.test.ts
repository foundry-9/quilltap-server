/**
 * Rewrapping the pepper must not drop fields the wrapping does not own (#508).
 *
 * `quilltap.dbkey` carries `minServerVersion` (written by
 * `lib/startup/version-guard.ts` for the desktop shell's pre-launch check)
 * beside the ten wrapper fields. Every server path that writes a fresh
 * wrapping — `changePassphrase`, `setupDbKey`, `storeEnvPepperInDbKey` — must
 * carry such fields across from the file on disk, as the CLI's
 * `preserveExtraFields` already does for `instances restore-key`.
 *
 * Real files in a real temp directory; each test refuses to run if the key
 * file would resolve outside it.
 *
 * @jest-environment node
 */

import fs from 'fs';
import os from 'os';
import path from 'path';

jest.mock('@/lib/paths', () => ({ getDataDir: () => global.__dbkeyExtraFieldsDataDir }));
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
  var __dbkeyExtraFieldsDataDir: string;
}

const WRAPPER_FIELDS = [
  'version',
  'algorithm',
  'kdf',
  'kdfIterations',
  'kdfDigest',
  'salt',
  'iv',
  'ciphertext',
  'authTag',
  'pepperHash',
];

const EXTRA_FIELDS = {
  minServerVersion: '4.17.0-dev.3',
  someFutureField: { nested: ['kept', 1] },
};

let tmpDir: string;

async function importServerDbKey() {
  jest.resetModules();
  const server = await import('@/lib/startup/dbkey');
  const keyPath = path.resolve(server.getDbKeyPath());
  if (!keyPath.startsWith(tmpDir + path.sep)) {
    throw new Error(`Refusing to run: key file ${keyPath} is outside the test folder ${tmpDir}`);
  }
  return server;
}

function keyPath(): string {
  return path.join(tmpDir, 'quilltap.dbkey');
}

function readKeyFile(): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(keyPath(), 'utf8'));
}

function addExtraFields(extra: Record<string, unknown>): void {
  const data = { ...readKeyFile(), ...extra };
  fs.writeFileSync(keyPath(), JSON.stringify(data, null, 2), { mode: 0o600 });
}

describe('server .dbkey writers keep fields outside the wrapping (#508)', () => {
  beforeEach(() => {
    tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-dbkey-extra-')));
    global.__dbkeyExtraFieldsDataDir = tmpDir;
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

  it('changePassphrase keeps minServerVersion and every other extra field', async () => {
    const server = await importServerDbKey();
    await server.provisionDbKey();
    const { pepper } = server.setupDbKey('');
    addExtraFields(EXTRA_FIELDS);
    const before = readKeyFile();

    expect(server.changePassphrase('', 'the lamplighter')).toEqual({ success: true });

    const after = readKeyFile();
    expect(after.minServerVersion).toBe(EXTRA_FIELDS.minServerVersion);
    expect(after.someFutureField).toEqual(EXTRA_FIELDS.someFutureField);
    expect(Object.keys(after).sort()).toEqual(Object.keys(before).sort());
    // The wrapping itself is fresh, not copied from the old file.
    expect(after.salt).not.toBe(before.salt);
    expect(after.ciphertext).not.toBe(before.ciphertext);

    // And the new wrapping opens with the new passphrase.
    delete process.env.ENCRYPTION_MASTER_PEPPER;
    delete global.__quilltapDbKeyState;
    delete global.__quilltapHasUserPassphrase;
    const reloaded = await importServerDbKey();
    await expect(reloaded.provisionDbKey()).resolves.toBe('needs-passphrase');
    expect(reloaded.unlockDbKey('the lamplighter')).toBe(true);
    expect(process.env.ENCRYPTION_MASTER_PEPPER).toBe(pepper);
  });

  it('removing the passphrase keeps the extra fields too', async () => {
    const server = await importServerDbKey();
    await server.provisionDbKey();
    server.setupDbKey('the lamplighter');
    addExtraFields(EXTRA_FIELDS);

    expect(server.changePassphrase('the lamplighter', '')).toEqual({ success: true });

    const after = readKeyFile();
    expect(after.minServerVersion).toBe(EXTRA_FIELDS.minServerVersion);
    expect(after.someFutureField).toEqual(EXTRA_FIELDS.someFutureField);
  });

  it('a failed passphrase change leaves the file untouched', async () => {
    const server = await importServerDbKey();
    await server.provisionDbKey();
    server.setupDbKey('the lamplighter');
    addExtraFields(EXTRA_FIELDS);
    const before = fs.readFileSync(keyPath(), 'utf8');

    expect(server.changePassphrase('the wrong lamp', 'anything').success).toBe(false);
    expect(fs.readFileSync(keyPath(), 'utf8')).toBe(before);
  });

  it('setupDbKey keeps extra fields from a key file already on disk', async () => {
    fs.writeFileSync(keyPath(), JSON.stringify(EXTRA_FIELDS, null, 2), { mode: 0o600 });
    const server = await importServerDbKey();
    server.overrideDbKeyState('needs-setup');

    server.setupDbKey('');

    const after = readKeyFile();
    expect(after.minServerVersion).toBe(EXTRA_FIELDS.minServerVersion);
    expect(after.someFutureField).toEqual(EXTRA_FIELDS.someFutureField);
    expect(Object.keys(after).sort()).toEqual(
      [...WRAPPER_FIELDS, ...Object.keys(EXTRA_FIELDS)].sort()
    );
  });

  it('storeEnvPepperInDbKey keeps extra fields from a key file already on disk', async () => {
    const pepper = 'q4YrhbUq4nQ0Ml3lJmA9m1kEmZ0Lz4G0mAqTUwPTJhE=';
    fs.writeFileSync(keyPath(), JSON.stringify(EXTRA_FIELDS, null, 2), { mode: 0o600 });
    process.env.ENCRYPTION_MASTER_PEPPER = pepper;
    const server = await importServerDbKey();
    server.overrideDbKeyState('needs-vault-storage');

    server.storeEnvPepperInDbKey('');

    const after = readKeyFile();
    expect(after.minServerVersion).toBe(EXTRA_FIELDS.minServerVersion);
    expect(after.someFutureField).toEqual(EXTRA_FIELDS.someFutureField);
    expect(Object.keys(after).sort()).toEqual(
      [...WRAPPER_FIELDS, ...Object.keys(EXTRA_FIELDS)].sort()
    );
  });

  it('a wrapper field left in the old file is replaced, never copied', async () => {
    const server = await importServerDbKey();
    await server.provisionDbKey();
    server.setupDbKey('');
    const before = readKeyFile();

    expect(server.changePassphrase('', 'the lamplighter')).toEqual({ success: true });

    const after = readKeyFile();
    for (const field of ['salt', 'iv', 'ciphertext', 'authTag']) {
      expect(after[field]).not.toBe(before[field]);
    }
    expect(Object.keys(after).sort()).toEqual([...WRAPPER_FIELDS].sort());
  });
});
