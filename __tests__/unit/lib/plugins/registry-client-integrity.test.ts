/**
 * A plugin tarball downloaded from the registry is checked against the
 * registry's integrity value before anything is unpacked.
 *
 * `dist.integrity` (SRI: one or more space-separated `<algorithm>-<base64>`
 * entries; the strongest of sha512, sha384 and sha256 present is used) is
 * compared first; only when it is absent is `dist.shasum` (sha1, hex). A
 * mismatch, or neither value, refuses the install and nothing is extracted.
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import * as tar from 'tar';

jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

jest.mock('@/lib/net/safe-fetch', () => ({
  ...jest.requireActual('@/lib/net/safe-fetch'),
  safeFetch: jest.fn(),
}));

import { safeFetch } from '@/lib/net/safe-fetch';
import { SafeFetchError } from '@/lib/net/safe-fetch';
import { installPackageFromRegistry, registryFailureKind } from '@/lib/plugins/registry-client';

const PKG = 'qtap-plugin-integrity-fixture';
const TARBALL_URL = `https://registry.npmjs.org/${PKG}/-/${PKG}-1.0.0.tgz`;

let root: string;
let tarball: Buffer;

function sri(algorithm: string, bytes: Buffer): string {
  return `${algorithm}-${crypto.createHash(algorithm).update(bytes).digest('base64')}`;
}

function sha1Hex(bytes: Buffer): string {
  return crypto.createHash('sha1').update(bytes).digest('hex');
}

/** Serve a packument whose 1.0.0 has this `dist`, and the tarball's bytes. */
function registryServes(dist: Record<string, string>, bytes: Buffer = tarball): void {
  jest.mocked(safeFetch).mockImplementation(async (url: string) => {
    if (url === TARBALL_URL) {
      return { ok: true, status: 200, body: bytes } as never;
    }
    const packument = {
      name: PKG,
      'dist-tags': { latest: '1.0.0' },
      versions: { '1.0.0': { version: '1.0.0', dist: { tarball: TARBALL_URL, ...dist } } },
    };
    return { ok: true, status: 200, json: async () => packument } as never;
  });
}

function extractDir(targetDir: string): string {
  return path.join(targetDir, 'node_modules', PKG);
}

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-registry-integrity-'));
  const src = path.join(root, 'src');
  fs.mkdirSync(path.join(src, 'package'), { recursive: true });
  fs.writeFileSync(path.join(src, 'package', 'package.json'), JSON.stringify({ name: PKG, version: '1.0.0' }));
  fs.writeFileSync(path.join(src, 'package', 'index.js'), 'module.exports = {};\n');
  const file = path.join(root, 'fixture.tgz');
  await tar.create({ gzip: true, cwd: src, file }, ['package']);
  tarball = fs.readFileSync(file);
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

let targetDir: string;

beforeEach(() => {
  jest.clearAllMocks();
  targetDir = fs.mkdtempSync(path.join(root, 'target-'));
});

describe('installPackageFromRegistry checks the download before unpacking it', () => {
  it('installs when the sha512 integrity matches', async () => {
    registryServes({ integrity: sri('sha512', tarball) });

    const result = await installPackageFromRegistry(PKG, targetDir, { version: '1.0.0' });

    expect(result).toEqual({ success: true, version: '1.0.0' });
    expect(fs.existsSync(path.join(extractDir(targetDir), 'package.json'))).toBe(true);
  });

  it('installs when only a sha1 shasum is given and it matches', async () => {
    registryServes({ shasum: sha1Hex(tarball) });

    const result = await installPackageFromRegistry(PKG, targetDir, { version: '1.0.0' });

    expect(result.success).toBe(true);
    expect(fs.existsSync(path.join(extractDir(targetDir), 'index.js'))).toBe(true);
  });

  it('uses the strongest of several integrity entries', async () => {
    const wrong = Buffer.from('not the tarball');
    registryServes({ integrity: `${sri('sha256', wrong)} ${sri('sha512', tarball)} ${sri('sha1', wrong)}` });

    const result = await installPackageFromRegistry(PKG, targetDir, { version: '1.0.0' });

    expect(result.success).toBe(true);
  });

  it('refuses a download whose integrity does not match, and extracts nothing', async () => {
    registryServes({ integrity: sri('sha512', Buffer.from('some other tarball')), shasum: sha1Hex(tarball) });

    const result = await installPackageFromRegistry(PKG, targetDir, { version: '1.0.0' });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/does not match/i);
    expect(fs.existsSync(extractDir(targetDir))).toBe(false);
  });

  it('refuses a download whose sha1 shasum does not match, and extracts nothing', async () => {
    registryServes({ shasum: sha1Hex(Buffer.from('some other tarball')) });

    const result = await installPackageFromRegistry(PKG, targetDir, { version: '1.0.0' });

    expect(result.success).toBe(false);
    expect(fs.existsSync(extractDir(targetDir))).toBe(false);
  });

  it('refuses a download the registry gives neither value for, and extracts nothing', async () => {
    registryServes({});

    const result = await installPackageFromRegistry(PKG, targetDir, { version: '1.0.0' });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/no integrity value/i);
    expect(fs.existsSync(extractDir(targetDir))).toBe(false);
  });

  it('refuses an integrity value with no algorithm it can check, and extracts nothing', async () => {
    registryServes({ integrity: sri('sha1', tarball) });

    const result = await installPackageFromRegistry(PKG, targetDir, { version: '1.0.0' });

    expect(result.success).toBe(false);
    expect(fs.existsSync(extractDir(targetDir))).toBe(false);
  });

  it('accepts a match with any entry of the strongest algorithm when several are listed', async () => {
    registryServes({ integrity: `${sri('sha512', Buffer.from('another build'))} ${sri('sha512', tarball)}` });

    const result = await installPackageFromRegistry(PKG, targetDir, { version: '1.0.0' });

    expect(result.success).toBe(true);
  });

  it('refuses when no entry of the strongest algorithm matches, even if a weaker one would', async () => {
    registryServes({ integrity: `${sri('sha512', Buffer.from('another build'))} ${sri('sha256', tarball)}` });

    const result = await installPackageFromRegistry(PKG, targetDir, { version: '1.0.0' });

    expect(result.success).toBe(false);
    expect(fs.existsSync(extractDir(targetDir))).toBe(false);
  });

  it('falls back to a matching shasum when integrity holds no sha512, sha384 or sha256 entry', async () => {
    registryServes({ integrity: sri('sha1', tarball), shasum: sha1Hex(tarball) });

    const result = await installPackageFromRegistry(PKG, targetDir, { version: '1.0.0' });

    expect(result.success).toBe(true);
  });

  it('refuses a wrong shasum when integrity holds no entry it can check, and extracts nothing', async () => {
    registryServes({ integrity: sri('sha1', tarball), shasum: sha1Hex(Buffer.from('some other tarball')) });

    const result = await installPackageFromRegistry(PKG, targetDir, { version: '1.0.0' });

    expect(result.success).toBe(false);
    expect(fs.existsSync(extractDir(targetDir))).toBe(false);
  });
});

describe('a failed registry call is named by what failed, not by words in its message (#1468)', () => {
  it('reads a timeout, an unreachable registry and anything else from the error itself', () => {
    expect(registryFailureKind(new SafeFetchError('TIMEOUT', 'Request timed out or was aborted (registry.npmjs.org)'))).toBe('timeout');
    expect(registryFailureKind(new SafeFetchError('DNS_FAILED', 'DNS lookup failed'))).toBe('unreachable');
    expect(registryFailureKind(new SafeFetchError('NETWORK', 'socket hang up'))).toBe('unreachable');
    expect(registryFailureKind(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe('timeout');
    expect(registryFailureKind(new Error('wrapped', { cause: Object.assign(new Error('getaddrinfo'), { code: 'ENOTFOUND' }) }))).toBe('unreachable');
    // Words alone decide nothing.
    expect(registryFailureKind(new Error('Download failed for qtap-plugin-abort-timeout: fetch failed ENOTFOUND 404'))).toBe('other');
    expect(registryFailureKind(new SafeFetchError('TOO_LARGE', 'aborted: body too large'))).toBe('other');
    expect(registryFailureKind('not an error')).toBe('other');
  });

  it('answers with the real reason for a package whose name contains "abort"', async () => {
    jest.mocked(safeFetch).mockRejectedValue(new SafeFetchError('TOO_LARGE', 'The answer for qtap-plugin-abort-tools is too large'));
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-registry-kind-'));
    try {
      const result = await installPackageFromRegistry('qtap-plugin-abort-tools', target);
      expect(result.success).toBe(false);
      expect(result.error).toBe('The answer for qtap-plugin-abort-tools is too large');
    } finally {
      fs.rmSync(target, { recursive: true, force: true });
    }
  });

  it('still says a real timeout timed out', async () => {
    jest.mocked(safeFetch).mockRejectedValue(new SafeFetchError('TIMEOUT', 'Request timed out or was aborted (registry.npmjs.org)'));
    const target = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-registry-kind-'));
    try {
      const result = await installPackageFromRegistry('qtap-plugin-moss', target);
      expect(result).toEqual({ success: false, error: 'Installation timed out - please try again' });
    } finally {
      fs.rmSync(target, { recursive: true, force: true });
    }
  });
});
