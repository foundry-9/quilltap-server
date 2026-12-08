/**
 * `quilltap logs --grep` searches the whole file and then keeps the last
 * `--tail` matches, and an unknown `logs` flag is an error (#496).
 *
 * The tail used to be taken first, so with the default of 100 lines a match
 * further back was reported as "No matching log entries." And the old flag
 * parser had no default branch, so a mistyped flag was silently ignored.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { invoke } = require('./helpers/invoke');
const { run } = require('../cli/dispatch');

let root;
let stdout;
let stderr;

function writeLog(lines) {
  fs.writeFileSync(path.join(root, 'logs', 'combined.log'), lines.join('\n') + '\n');
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-logs-grep-'));
  fs.mkdirSync(path.join(root, 'data'));
  fs.mkdirSync(path.join(root, 'logs'));
  stdout = [];
  stderr = [];
  jest.spyOn(console, 'log').mockImplementation((...a) => { stdout.push(a.join(' ')); });
  jest.spyOn(console, 'error').mockImplementation((...a) => { stderr.push(a.join(' ')); });
  jest.spyOn(process, 'exit').mockImplementation((code) => { throw new Error(`exit:${code}`); });
});

afterEach(() => {
  jest.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('logs --grep', () => {
  it('finds a match more than 100 lines from the end', async () => {
    const lines = Array.from({ length: 300 }, (_, i) => `{"level":"info","message":"line ${i}"}`);
    lines[10] = '{"level":"error","message":"the NEEDLE in the haystack"}';
    writeLog(lines);

    await invoke(['logs', '--data-dir', root, '--grep', 'NEEDLE']);

    expect(stdout).toEqual([lines[10]]);
    expect(stderr).not.toContain('No matching log entries.');
  });

  it('keeps only the last --tail matches', async () => {
    const lines = Array.from({ length: 300 }, (_, i) => `{"level":"info","message":"line ${i}${i % 50 === 0 ? ' HIT' : ''}"}`);
    writeLog(lines);

    await invoke(['logs', '--data-dir', root, '--grep', 'HIT', '--tail', '2']);

    expect(stdout).toEqual([lines[200], lines[250]]);
  });

  it('without --grep still prints the last --tail lines', async () => {
    const lines = Array.from({ length: 300 }, (_, i) => `line ${i}`);
    writeLog(lines);

    await invoke(['logs', '--data-dir', root, '--tail', '3']);

    expect(stdout).toEqual(lines.slice(-3));
  });
});

describe('an unknown logs flag', () => {
  it.each([['--since'], ['--grpe'], ['-x']])('%s exits 2 (a usage error) and names the flag', async (flag) => {
    writeLog(['line']);
    expect(await run(['logs', '--data-dir', root, flag, 'value'])).toBe(2);
    expect(stderr.join('\n')).toContain(flag);
    expect(stdout).toEqual([]);
  });
});
