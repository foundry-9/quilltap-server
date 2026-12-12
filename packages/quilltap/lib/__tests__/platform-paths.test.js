/**
 * Platform default instance root, including the Docker case, as the CLI sees
 * it: the core's platformAppDir (lib/paths/instance-root.ts) behind the CLI's
 * one resolver, resolveDataDirAndPassphrase.
 *
 * The bug this guards: inside the Docker image `quilltap db --lock-status`
 * fell through to `~/.quilltap` (a home directory the image never creates),
 * reported "No instance lock found" while the server held one, and
 * `db --tables` reported a missing database.
 *
 * The home folder is a scratch folder (under Jest `os.homedir()` ignores a
 * test's HOME, so it is spied), so no real registry is read.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { platformAppDir } = require('../cli-core.generated');
const { isDockerContainer, resolveDataDirAndPassphrase } = require('../db-helpers');

const savedEnv = { ...process.env };
let scratchHome;
let homedirSpy;

beforeEach(() => {
  scratchHome = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-platform-paths-')));
  homedirSpy = jest.spyOn(os, 'homedir').mockReturnValue(scratchHome);
  process.env.QUILLTAP_QUIET_HINTS = '1';
  delete process.env.QUILLTAP_DATA_DIR;
});

afterEach(() => {
  homedirSpy.mockRestore();
  process.env = { ...savedEnv };
  fs.rmSync(scratchHome, { recursive: true, force: true });
});

describe('platformAppDir', () => {
  it('is the per-OS location', () => {
    expect(platformAppDir('darwin', {}, '/Users/u')).toBe('/Users/u/Library/Application Support/Quilltap');
    expect(platformAppDir('linux', {}, '/home/u')).toBe('/home/u/.quilltap');
    expect(platformAppDir('win32', { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' }, 'C:\\Users\\u'))
      .toBe('C:\\Users\\u\\AppData\\Roaming\\Quilltap');
    expect(platformAppDir('win32', {}, 'C:\\Users\\u')).toBe('C:\\Users\\u\\AppData\\Roaming\\Quilltap');
  });
});

describe('platform default instance root', () => {
  it('is /app/quilltap inside the Docker image', () => {
    process.env.DOCKER_CONTAINER = 'true';
    expect(isDockerContainer()).toBe(true);
    expect(resolveDataDirAndPassphrase({}).root).toBe('/app/quilltap');
  });

  it('is the per-OS location outside a container', () => {
    delete process.env.DOCKER_CONTAINER;
    if (isDockerContainer()) return; // the suite itself is running in a container
    expect(resolveDataDirAndPassphrase({}).root).toBe(platformAppDir(process.platform, process.env, scratchHome));
  });
});

describe('the data directory inside the image', () => {
  it('defaults to the Docker data directory', () => {
    process.env.DOCKER_CONTAINER = 'true';
    expect(resolveDataDirAndPassphrase({}).dataDir).toBe('/app/quilltap/data');
  });

  it('ignores QUILLTAP_DATA_DIR, as the server does', () => {
    process.env.DOCKER_CONTAINER = 'true';
    process.env.QUILLTAP_DATA_DIR = '/elsewhere';
    expect(resolveDataDirAndPassphrase({}).dataDir).toBe('/app/quilltap/data');
  });

  it('still lets an explicit override win', () => {
    process.env.DOCKER_CONTAINER = 'true';
    expect(resolveDataDirAndPassphrase({ dataDir: '/explicit' }).dataDir).toBe(path.join('/explicit', 'data'));
  });
});
