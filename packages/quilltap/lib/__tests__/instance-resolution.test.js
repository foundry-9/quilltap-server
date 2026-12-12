/**
 * Which instance a CLI command addresses: the CLI's one door,
 * `resolveDataDirAndPassphrase` (db-helpers.js), over the core's
 * `resolveInstanceRoot` (lib/paths/instance-root.ts), for the subcommands,
 * the server start and `instances restore-key`.
 *
 * #506: the server expands a leading `~` in QUILLTAP_DATA_DIR; the CLI used
 * the raw value, so `QUILLTAP_DATA_DIR='~/Quilltap/Sandbox' quilltap db schema`
 * looked under `./~/Quilltap/Sandbox/data` in the working directory.
 *
 * The registry and the platform default live under a scratch home: under Jest
 * `os.homedir()` ignores a test's HOME, so it is spied, and every test refuses
 * to run unless the registry path is inside the scratch folder.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const ENV_KEYS = ['QUILLTAP_DATA_DIR', 'DOCKER_CONTAINER', 'HOME', 'APPDATA', 'QUILLTAP_QUIET_HINTS'];

let tempDir;
let scratchHome;
let savedEnv;
let homedirSpy;
let stderrLines;
let stderrSpy;
let consoleErrorSpy;
let helpers;

/** The host's own platform default under the scratch home. */
function platformDefaultRoot() {
  if (process.platform === 'darwin') return path.join(scratchHome, 'Library', 'Application Support', 'Quilltap');
  if (process.platform === 'win32') return path.join(process.env.APPDATA, 'Quilltap');
  return path.join(scratchHome, '.quilltap');
}

/** A suite running inside a container cannot test the non-Docker steps. */
const inRealContainer = fs.existsSync('/.dockerenv');
const itOutsideDocker = inRealContainer ? it.skip : it;

function register(name, folder, { create = true, passphrase } = {}) {
  const { upsertInstance } = require('../instances');
  if (create) fs.mkdirSync(folder, { recursive: true });
  upsertInstance(name, { instancePath: folder, passphrase });
  return folder;
}

function setDefault(name) {
  require('../instances').setDefaultInstance(name);
}

beforeEach(() => {
  jest.resetModules();
  savedEnv = {};
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  delete process.env.QUILLTAP_DATA_DIR;
  delete process.env.DOCKER_CONTAINER;
  process.env.QUILLTAP_QUIET_HINTS = '1';

  tempDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-instance-res-')));
  scratchHome = path.join(tempDir, 'home');
  fs.mkdirSync(scratchHome, { recursive: true });
  process.env.HOME = scratchHome;
  process.env.APPDATA = path.join(scratchHome, 'AppData', 'Roaming');
  homedirSpy = jest.spyOn(os, 'homedir').mockReturnValue(scratchHome);

  const { getInstancesPath } = require('../instances');
  for (const p of [getInstancesPath(), platformDefaultRoot()]) {
    if (!path.resolve(p).startsWith(tempDir + path.sep)) {
      throw new Error(`Refusing to run: ${p} is outside the test folder ${tempDir}`);
    }
  }

  stderrLines = [];
  stderrSpy = jest.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
    stderrLines.push(String(chunk));
    return true;
  });
  // Phase 3: warnings and hints reach stderr through lib/cli/output.js, which
  // writes a line with console.error.
  consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation((...parts) => {
    stderrLines.push(`${parts.join(' ')}\n`);
  });

  helpers = require('../db-helpers');
});

afterEach(() => {
  stderrSpy.mockRestore();
  consoleErrorSpy.mockRestore();
  homedirSpy.mockRestore();
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('#506: a ~ in QUILLTAP_DATA_DIR', () => {
  itOutsideDocker('resolves under the home folder, as the server does', () => {
    process.env.QUILLTAP_DATA_DIR = '~/Quilltap/Sandbox';
    const resolved = helpers.resolveDataDirAndPassphrase({});
    expect(resolved.dataDir).toBe(path.join(scratchHome, 'Quilltap', 'Sandbox', 'data'));
    expect(resolved.root).toBe(path.join(scratchHome, 'Quilltap', 'Sandbox'));
    expect(resolved.source).toBe('environment');
    expect(resolved.usedPlatformDefault).toBe(false);
  });

  itOutsideDocker('beats the registered default', () => {
    register('Alpha', path.join(tempDir, 'alpha'));
    setDefault('Alpha');
    process.env.QUILLTAP_DATA_DIR = '~/elsewhere';
    const resolved = helpers.resolveDataDirAndPassphrase({});
    expect(resolved.root).toBe(path.join(scratchHome, 'elsewhere'));
    expect(resolved.instanceName).toBeNull();
  });
});

describe('the subcommands (fallbacks: all)', () => {
  it('expands a ~ in --data-dir and resolves it to an absolute root', () => {
    const resolved = helpers.resolveDataDirAndPassphrase({ dataDir: '~/explicit' });
    expect(resolved).toMatchObject({
      root: path.join(scratchHome, 'explicit'),
      dataDir: path.join(scratchHome, 'explicit', 'data'),
      source: 'data-dir-flag',
      instanceName: null,
      usedPlatformDefault: false,
    });
  });

  it('takes --instance from the registry, with its stored passphrase', () => {
    const beta = register('Beta', path.join(tempDir, 'beta'), { passphrase: 'stored-secret' });
    const resolved = helpers.resolveDataDirAndPassphrase({ instance: 'beta' });
    expect(resolved).toMatchObject({
      root: beta,
      dataDir: path.join(beta, 'data'),
      source: 'instance-flag',
      instanceName: 'Beta',
      passphrase: 'stored-secret',
    });
  });

  it('lets an explicit --passphrase win over the stored one', () => {
    register('Beta', path.join(tempDir, 'beta'), { passphrase: 'stored-secret' });
    expect(helpers.resolveDataDirAndPassphrase({ instance: 'Beta', passphrase: 'typed' }).passphrase).toBe('typed');
  });

  it('refuses both --instance and --data-dir', () => {
    register('Beta', path.join(tempDir, 'beta'));
    expect(() => helpers.resolveDataDirAndPassphrase({ instance: 'Beta', dataDir: '/x' }))
      .toThrow('Specify either --instance or --data-dir, not both.');
  });

  it('reports an unknown --instance', () => {
    expect(() => helpers.resolveDataDirAndPassphrase({ instance: 'Nobody' })).toThrow(/Unknown instance "Nobody"/);
  });

  itOutsideDocker('uses the registered default when nothing names an instance', () => {
    const alpha = register('Alpha', path.join(tempDir, 'alpha'), { passphrase: 'alpha-secret' });
    setDefault('Alpha');
    const resolved = helpers.resolveDataDirAndPassphrase({});
    expect(resolved).toMatchObject({
      root: alpha,
      source: 'registered-default',
      instanceName: 'Alpha',
      passphrase: 'alpha-secret',
      usedPlatformDefault: false,
    });
    expect(stderrLines).toEqual([]);
  });

  itOutsideDocker('falls back to the platform default with nothing registered, silently', () => {
    const resolved = helpers.resolveDataDirAndPassphrase({});
    expect(resolved).toMatchObject({
      root: platformDefaultRoot(),
      dataDir: path.join(platformDefaultRoot(), 'data'),
      source: 'platform-default',
      usedPlatformDefault: true,
    });
    expect(stderrLines).toEqual([]);
  });

  itOutsideDocker('warns once, in one line, when the registered default\'s folder is gone, then falls back', () => {
    const gone = register('Gone', path.join(tempDir, 'gone'), { create: false });
    setDefault('Gone');
    const first = helpers.resolveDataDirAndPassphrase({});
    const second = helpers.resolveDataDirAndPassphrase({});
    expect(first).toMatchObject({ root: platformDefaultRoot(), source: 'platform-default', usedPlatformDefault: true });
    expect(second.root).toBe(platformDefaultRoot());
    expect(stderrLines).toHaveLength(1);
    const line = stderrLines[0];
    expect(line.endsWith('\n')).toBe(true);
    expect(line.trimEnd().split('\n')).toHaveLength(1);
    expect(line).toContain('"Gone"');
    expect(line).toContain(gone);
    expect(line).toContain(platformDefaultRoot());
  });

  itOutsideDocker('warns when the registry names a default it does not hold', () => {
    const { getInstancesPath } = require('../instances');
    fs.mkdirSync(path.dirname(getInstancesPath()), { recursive: true });
    fs.writeFileSync(
      getInstancesPath(),
      JSON.stringify({ version: 1, instances: {}, defaultInstance: 'Ghost' }),
      { mode: 0o600 },
    );
    const resolved = helpers.resolveDataDirAndPassphrase({});
    expect(resolved.source).toBe('platform-default');
    expect(stderrLines).toHaveLength(1);
    expect(stderrLines[0]).toContain('"Ghost"');
    expect(stderrLines[0]).toContain('Unknown instance');
  });

  itOutsideDocker('does not also print the "registered instances" hint after the warning', () => {
    register('Gone', path.join(tempDir, 'gone'), { create: false });
    setDefault('Gone');
    delete process.env.QUILLTAP_QUIET_HINTS;
    const resolved = helpers.resolveDataDirAndPassphrase({});
    helpers.printDefaultInstanceHint(resolved);
    expect(stderrLines).toHaveLength(1);
  });
});

describe('#533: quilltap logs and the default-instance hint', () => {
  itOutsideDocker('prints the hint when it fell back to the platform default with instances registered', async () => {
    register('Alpha', path.join(tempDir, 'alpha'));
    delete process.env.QUILLTAP_QUIET_HINTS;
    const { invoke } = require('./helpers/invoke');
    // The platform default holds no logs, so the command fails after the hint.
    await invoke(['logs']).catch(() => {});
    const hint = stderrLines.filter((l) => l.includes('Hint: using the default instance'));
    expect(hint).toHaveLength(1);
    expect(hint[0]).toContain('Alpha');
    expect(hint[0]).toContain(platformDefaultRoot());
  });
});

describe('inside the Docker image', () => {
  beforeEach(() => {
    process.env.DOCKER_CONTAINER = 'true';
  });

  it('ignores QUILLTAP_DATA_DIR, as the server does', () => {
    process.env.QUILLTAP_DATA_DIR = '/elsewhere';
    const resolved = helpers.resolveDataDirAndPassphrase({});
    expect(resolved).toMatchObject({ root: '/app/quilltap', dataDir: '/app/quilltap/data', source: 'platform-default' });
  });

  it('still takes an explicit --data-dir', () => {
    expect(helpers.resolveDataDirAndPassphrase({ dataDir: '/explicit' }).root).toBe(path.resolve('/explicit'));
  });
});

describe('the server start (fallbacks: no-registered-default)', () => {
  /** What `quilltap start` with these flags hands the server, through the dispatcher's resolver. */
  function startTarget({ dataDir, instance } = {}) {
    const { contextFor } = require('./helpers/invoke');
    const argv = ['start'];
    if (dataDir) argv.push('--data-dir', dataDir);
    if (instance) argv.push('--instance', instance);
    return helpers.serverStartTarget(contextFor(argv).instance());
  }

  it('passes a --data-dir to the server, expanded', () => {
    const start = startTarget({ dataDir: '~/started' });
    expect(start.childDataDir).toBe(path.join(scratchHome, 'started'));
    expect(start.source).toBe('data-dir-flag');
  });

  it('passes an --instance path to the server', () => {
    const beta = register('Beta', path.join(tempDir, 'beta'));
    const start = startTarget({ instance: 'Beta' });
    expect(start).toMatchObject({ childDataDir: beta, root: beta, source: 'instance-flag' });
  });

  itOutsideDocker('does not use the registered default, and says nothing about it', () => {
    register('Gone', path.join(tempDir, 'gone'), { create: false });
    setDefault('Gone');
    const start = startTarget({});
    expect(start.childDataDir).toBeNull();
    expect(start.source).toBe('platform-default');
    expect(stderrLines).toEqual([]);
  });

  itOutsideDocker('leaves QUILLTAP_DATA_DIR to the server', () => {
    process.env.QUILLTAP_DATA_DIR = '~/from-env';
    const start = startTarget({});
    expect(start.source).toBe('environment');
    expect(start.childDataDir).toBeNull();
  });

  it('refuses both flags', () => {
    expect(() => startTarget({ instance: 'A', dataDir: '/x' }))
      .toThrow('Specify either --instance or --data-dir, not both.');
  });
});

describe('instances restore-key (fallbacks: explicit-only)', () => {
  function resolveTarget(name, dataDir) {
    return require('../dbkey-restore').resolveTarget(name, dataDir);
  }

  it('takes a registered name', () => {
    const beta = register('Beta', path.join(tempDir, 'beta'));
    expect(resolveTarget('beta', '')).toEqual({ dataDir: path.join(beta, 'data'), instanceName: 'Beta', root: beta });
  });

  it('takes an instance root, and names the registered instance it belongs to', () => {
    const beta = register('Beta', path.join(tempDir, 'beta'));
    expect(resolveTarget('', beta)).toEqual({ dataDir: path.join(beta, 'data'), instanceName: 'Beta', root: beta });
  });

  it('still accepts the data/ folder itself', () => {
    const loose = path.join(tempDir, 'loose');
    expect(resolveTarget('', path.join(loose, 'data'))).toEqual({
      dataDir: path.join(loose, 'data'),
      instanceName: null,
      root: loose,
    });
  });

  it('expands a ~ in --data-dir', () => {
    expect(resolveTarget('', '~/kept').root).toBe(path.join(scratchHome, 'kept'));
  });

  it('needs an explicit target: neither QUILLTAP_DATA_DIR nor the registered default will do', () => {
    register('Alpha', path.join(tempDir, 'alpha'));
    setDefault('Alpha');
    process.env.QUILLTAP_DATA_DIR = path.join(tempDir, 'alpha');
    expect(() => resolveTarget('', '')).toThrow('Usage: quilltap instances restore-key <name> | --data-dir <instance-root>');
  });

  it('refuses a name and --data-dir together', () => {
    expect(() => resolveTarget('Beta', '/x')).toThrow('Specify either an instance name or --data-dir, not both.');
  });
});
