/**
 * CLI colour is on only for a terminal, and `NO_COLOR` or `--no-color` turns
 * it off (#495).
 *
 * Escapes were hard-coded in twelve files, and only `logs`, `memories` and
 * `sync` checked whether stdout was a terminal; `db --lock-status` piped into
 * a file carried `ESC[31m`. Every escape now comes from `lib/cli/colour.js`.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const colour = require('../cli/colour');
const { readSourceFiles } = require('../../../../__tests__/helpers/source-tree');

const PKG = path.join(__dirname, '..', '..');
const BIN = path.join(PKG, 'bin', 'quilltap.js');
const TTY = { isTTY: true };
const PIPE = { isTTY: false };

afterEach(() => colour.resetColourForTests());

describe('colourEnabled', () => {
  it('is on for a terminal', () => {
    expect(colour.colourEnabled(TTY, {})).toBe(true);
  });

  it('is off for a pipe or a file', () => {
    expect(colour.colourEnabled(PIPE, {})).toBe(false);
    expect(colour.colourEnabled(undefined, {})).toBe(false);
  });

  it('is off on a terminal when NO_COLOR is set to anything', () => {
    expect(colour.colourEnabled(TTY, { NO_COLOR: '1' })).toBe(false);
    expect(colour.colourEnabled(TTY, { NO_COLOR: 'false' })).toBe(false);
  });

  it('ignores an empty NO_COLOR, as no-color.org says', () => {
    expect(colour.colourEnabled(TTY, { NO_COLOR: '' })).toBe(true);
  });

  it('is off on a terminal after --no-color', () => {
    colour.disableColour();
    expect(colour.colourEnabled(TTY, {})).toBe(false);
  });
});

describe('palette', () => {
  it('gives escapes for a terminal and empty strings for a pipe', () => {
    const saved = process.env.NO_COLOR;
    delete process.env.NO_COLOR;
    try {
      expect(colour.palette(TTY).red).toBe('\x1b[31m');
      expect(colour.palette(TTY).reset).toBe('\x1b[0m');
      expect(colour.palette(PIPE).red).toBe('');
      expect(`${colour.palette(PIPE).green}ok${colour.palette(PIPE).reset}`).toBe('ok');
    } finally {
      if (saved !== undefined) process.env.NO_COLOR = saved;
    }
  });

  it('decides at each use, so a later --no-color still counts', () => {
    const saved = process.env.NO_COLOR;
    delete process.env.NO_COLOR;
    try {
      const p = colour.palette(TTY);
      expect(p.yellow).not.toBe('');
      colour.disableColour();
      expect(p.yellow).toBe('');
    } finally {
      if (saved !== undefined) process.env.NO_COLOR = saved;
    }
  });
});

describe('--no-color is a global flag', () => {
  const { parse } = require('./helpers/invoke');

  it('is taken wherever it sits', () => {
    const parsed = parse(['db', '--no-color', 'tables', '--database', 'logs']);
    expect(parsed.globals.noColor).toBe(true);
    expect(parsed.flags).toEqual({ database: 'logs' });
  });

  it('leaves everything after -- alone', () => {
    const parsed = parse(['db', 'sql', '--', '--no-color']);
    expect(parsed.globals.noColor).toBeUndefined();
    expect(parsed.args).toEqual(['--no-color']);
  });
});

describe('only lib/cli/colour.js spells an escape', () => {
  const query = {
    roots: ['packages/quilltap/bin', 'packages/quilltap/lib'],
    extensions: ['.js'],
    exclude: [/\.generated\.js$/, 'packages/quilltap/lib/cli/colour.js'],
  };

  it('scans the CLI sources', () => {
    const files = readSourceFiles(query).map(({ rel }) => rel);
    expect(files).toContain('packages/quilltap/bin/quilltap.js');
    expect(files).toContain('packages/quilltap/lib/docs-commands.js');
  });

  it('finds no escape outside it', () => {
    const offenders = readSourceFiles({
      roots: ['packages/quilltap/bin', 'packages/quilltap/lib'],
      extensions: ['.js'],
      exclude: [/\.generated\.js$/, 'packages/quilltap/lib/cli/colour.js'],
    })
      .filter(({ text }) => /\\x1b|\\u001b|\\033|\x1b/i.test(text))
      .map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });
});

describe('db --lock-status through a pipe', () => {
  let root;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-colour-'));
    fs.mkdirSync(path.join(root, 'data'));
    const then = new Date(Date.now() - 3600 * 1000).toISOString();
    fs.writeFileSync(path.join(root, 'data', 'quilltap.lock'), JSON.stringify({
      pid: 2 ** 22 + 12345,
      hostname: os.hostname(),
      startedAt: then,
      lastHeartbeat: then,
      environment: 'local',
      processTitle: 'node',
      history: [],
    }));
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('carries no escape', () => {
    const r = spawnSync(process.execPath, [BIN, 'db', '--lock-status', '--data-dir', root], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('STALE');
    expect(r.stdout).not.toContain('\x1b');
  });

  it('accepts --no-color', () => {
    const r = spawnSync(process.execPath, [BIN, '--no-color', 'db', '--lock-status', '--data-dir', root], { encoding: 'utf8' });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('STALE');
    expect(r.stdout).not.toContain('\x1b');
  });
});
