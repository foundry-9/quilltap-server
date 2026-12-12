/**
 * The passphrase from a file: the global `--passphrase-file <path>` (spec 4.17
 * CLI surface, §6 Phase 9).
 *
 * - The file's content is the passphrase, with one trailing newline (`\n` or
 *   `\r\n`) removed and nothing else trimmed.
 * - A file that cannot be read, an empty file, and both `--passphrase` and
 *   `--passphrase-file` on one line are usage errors (exit 2).
 * - It takes `--passphrase`'s place: it wins over QUILLTAP_DB_PASSPHRASE.
 * - `--passphrase <pass>` still works and adds one PASSPHRASE_ON_COMMAND_LINE
 *   warning, which never contains the value.
 * - The help and the hints name `--passphrase-file` and the environment
 *   variable, not `--passphrase <pass>`.
 *
 * `doctor`'s key check shows which passphrase reached the key file: it opens
 * the instance's `.dbkey` with the passphrase the command was given.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { runLine, parse } = require('./helpers/invoke');
const dbkey = require('../dbkey');
const { loadDbKey } = require('../db-helpers');

const PASSPHRASE = 'brass key';

let root;
let savedFetch;
let savedEnvPassphrase;

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-passphrase-file-'));
  fs.mkdirSync(path.join(root, 'data'));
  dbkey.writeDbKeyFile(path.join(root, 'data'), dbkey.encryptDbKey('a'.repeat(64), PASSPHRASE));
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

beforeEach(() => {
  savedEnvPassphrase = process.env.QUILLTAP_DB_PASSPHRASE;
  delete process.env.QUILLTAP_DB_PASSPHRASE;
  savedFetch = global.fetch;
  global.fetch = jest.fn(async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); });
});

afterEach(() => {
  global.fetch = savedFetch;
  if (savedEnvPassphrase === undefined) delete process.env.QUILLTAP_DB_PASSPHRASE;
  else process.env.QUILLTAP_DB_PASSPHRASE = savedEnvPassphrase;
  jest.restoreAllMocks();
});

/** A file under the scratch folder holding `content`; its path. */
function passphraseFile(name, content) {
  const file = path.join(root, name);
  fs.writeFileSync(file, content);
  return file;
}

/** doctor's verdict on the key file: ok, fail or skip. */
function keyStatus(r) {
  const report = r.json.ok ? r.json.data : r.json.error.details;
  return report.checks.find((c) => c.id === 'key').status;
}

function doctor(extra) {
  return runLine(['doctor', '--data-dir', root, '--json', ...extra]);
}

describe('--passphrase-file is a global flag', () => {
  it('is parsed anywhere on the line, in both spellings', () => {
    expect(parse(['--passphrase-file', '/tmp/p', 'doctor']).globals.passphraseFile).toBe('/tmp/p');
    expect(parse(['doctor', '--passphrase-file=/tmp/p']).globals.passphraseFile).toBe('/tmp/p');
    expect(parse(['stores', 'ls', 'Notes', '--passphrase-file', '/tmp/p']).globals.passphraseFile).toBe('/tmp/p');
  });

  it('needs a value', async () => {
    const r = await runLine(['doctor', '--passphrase-file']);
    expect(r.code).toBe(2);
  });
});

describe('the file\'s content is the passphrase', () => {
  it.each([
    ['no newline', PASSPHRASE],
    ['one \\n', `${PASSPHRASE}\n`],
    ['one \\r\\n', `${PASSPHRASE}\r\n`],
  ])('with %s at the end, it opens the key file', async (label, content) => {
    const r = await doctor(['--passphrase-file', passphraseFile('ok.txt', content)]);
    expect(keyStatus(r)).toBe('ok');
    expect(r.json.warnings.map((w) => w.code)).not.toContain('PASSPHRASE_ON_COMMAND_LINE');
  });

  it.each([
    ['two newlines', `${PASSPHRASE}\n\n`],
    ['a trailing space', `${PASSPHRASE} \n`],
    ['a leading space', ` ${PASSPHRASE}`],
  ])('only one newline is removed: with %s it does not open the key file', async (label, content) => {
    const r = await doctor(['--passphrase-file', passphraseFile('near.txt', content)]);
    expect(keyStatus(r)).toBe('fail');
  });

  it('wins over QUILLTAP_DB_PASSPHRASE, as --passphrase does', async () => {
    process.env.QUILLTAP_DB_PASSPHRASE = 'tin key';
    const r = await doctor(['--passphrase-file', passphraseFile('wins.txt', `${PASSPHRASE}\n`)]);
    expect(keyStatus(r)).toBe('ok');
  });

  it('is never written to stdout or stderr', async () => {
    const r = await runLine(['doctor', '--data-dir', root, '--passphrase-file', passphraseFile('quiet.txt', `${PASSPHRASE}\n`)]);
    expect(r.stdout).not.toContain(PASSPHRASE);
    expect(r.stderr).not.toContain(PASSPHRASE);
  });
});

describe('usage errors (exit 2)', () => {
  it('a file that does not exist, naming the path', async () => {
    const missing = path.join(root, 'no-such-file.txt');
    const r = await doctor(['--passphrase-file', missing]);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('BAD_VALUE');
    expect(r.json.error.message).toContain(missing);
  });

  it('a folder, naming the path', async () => {
    const r = await doctor(['--passphrase-file', root]);
    expect(r.code).toBe(2);
    expect(r.json.error.message).toContain(root);
  });

  it('an empty file', async () => {
    const empty = passphraseFile('empty.txt', '');
    const r = await doctor(['--passphrase-file', empty]);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('BAD_VALUE');
    expect(r.json.error.message).toContain(empty);
  });

  it('a file holding only a newline', async () => {
    const r = await doctor(['--passphrase-file', passphraseFile('newline.txt', '\n')]);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('BAD_VALUE');
  });

  it('both --passphrase and --passphrase-file', async () => {
    const r = await doctor(['--passphrase', PASSPHRASE, '--passphrase-file', passphraseFile('both.txt', PASSPHRASE)]);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('FLAG_CONFLICT');
    expect(JSON.stringify(r.json)).not.toContain(PASSPHRASE);
  });

  it('in text mode, on stderr', async () => {
    const r = await runLine(['doctor', '--data-dir', root, '--passphrase-file', path.join(root, 'absent.txt')]);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/^Error: .*absent\.txt/m);
  });
});

describe('--passphrase <pass> still works, with a warning', () => {
  it('opens the key file and adds one PASSPHRASE_ON_COMMAND_LINE warning without the value (--json)', async () => {
    const r = await doctor(['--passphrase', PASSPHRASE]);
    expect(keyStatus(r)).toBe('ok');
    const warnings = r.json.warnings.filter((w) => w.code === 'PASSPHRASE_ON_COMMAND_LINE');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].message).toMatch(/--passphrase-file/);
    expect(warnings[0].message).toMatch(/QUILLTAP_DB_PASSPHRASE/);
    expect(warnings[0].message).toMatch(/shell history/);
    expect(warnings[0].message).not.toContain(PASSPHRASE);
    expect(r.stderr).not.toContain(PASSPHRASE);
  });

  it('prints the warning on stderr in text mode, without the value', async () => {
    const r = await runLine(['doctor', '--data-dir', root, '--passphrase', PASSPHRASE]);
    expect(r.stderr).toMatch(/^Warning: .*--passphrase-file/m);
    expect(r.stderr).not.toContain(PASSPHRASE);
    expect(r.stdout).not.toContain(PASSPHRASE);
  });

  it('warns even when the command fails for another reason', async () => {
    const r = await runLine(['doctor', '--data-dir', path.join(root, 'nowhere'), '--passphrase', PASSPHRASE, '--json']);
    expect(r.json.warnings.map((w) => w.code)).toContain('PASSPHRASE_ON_COMMAND_LINE');
  });
});

describe('the help and the hints', () => {
  it('the top help shows --passphrase-file <path>, not --passphrase <pass>', async () => {
    const r = await runLine(['--help']);
    expect(r.stdout).toContain('--passphrase-file <path>');
    expect(r.stdout).not.toMatch(/--passphrase <pass>/);
    expect(r.stdout).not.toMatch(/--passphrase[ ,]/);
  });

  it('a command\'s help names --passphrase-file in its global line, not --passphrase <pass>', async () => {
    const r = await runLine(['doctor', '--help']);
    // The line is wrapped; read it as one.
    const text = r.stdout.replace(/\s+/g, ' ');
    expect(text).toContain('--passphrase-file <path>');
    expect(text).not.toMatch(/--passphrase <pass>/);
  });

  it('commands --json lists --passphrase-file among the global flags, and not --passphrase', async () => {
    const r = await runLine(['commands', '--json']);
    const names = r.json.data.globalFlags.map((f) => f.name);
    expect(names).toContain('passphrase-file');
    expect(names).not.toContain('passphrase');
  });

  it('the passphrase prompt\'s INPUT_REQUIRED hint names --passphrase-file and QUILLTAP_DB_PASSPHRASE', async () => {
    const wasTTY = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    try {
      await expect(loadDbKey(path.join(root, 'data'), '')).rejects.toMatchObject({
        code: 'INPUT_REQUIRED',
        hint: expect.stringMatching(/--passphrase-file <path>.*QUILLTAP_DB_PASSPHRASE/),
      });
      await expect(loadDbKey(path.join(root, 'data'), '')).rejects.toMatchObject({
        hint: expect.not.stringMatching(/--passphrase </),
      });
    } finally {
      if (wasTTY) Object.defineProperty(process.stdin, 'isTTY', wasTTY);
      else delete process.stdin.isTTY;
    }
  });

  it('doctor\'s skipped key check points at --passphrase-file', async () => {
    const r = await doctor([]);
    const key = r.json.data.checks.find((c) => c.id === 'key');
    expect(key.status).toBe('skip');
    expect(key.hint).toMatch(/--passphrase-file/);
    expect(key.hint).not.toMatch(/--passphrase[ ,]/);
  });
});
