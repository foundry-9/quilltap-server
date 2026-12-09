/**
 * What the CLI and its README say is true of an installed CLI (#499, #501).
 *
 * #499: messages told npm users to run `npm run dev`, which needs a source
 * checkout, and `db schema <table>` pointed at `docs/developer/DDL.md`, a path
 * that exists only in one.
 *
 * #501: six statements in the help and the README did not match the code.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const PKG = path.join(__dirname, '..', '..');
const BIN = path.join(PKG, 'bin', 'quilltap.js');
const README = fs.readFileSync(path.join(PKG, 'README.md'), 'utf8');
const { readSourceFiles } = require('../../../../__tests__/helpers/source-tree');

describe('#499: nothing assumes a source checkout', () => {
  it('no CLI message says npm run dev', () => {
    const offenders = readSourceFiles({
      roots: ['packages/quilltap/bin', 'packages/quilltap/lib'],
      extensions: ['.js'],
      exclude: [/\.generated\.js$/],
    })
      .filter(({ text }) => text.includes('npm run dev'))
      .map(({ rel }) => rel);
    expect(offenders).toEqual([]);
  });

  it('db schema <table> links the schema reference by a full URL', () => {
    const { ddlAnchor } = require('../db-commands');
    expect(ddlAnchor('chat_messages')).toMatch(/^https:\/\/github\.com\/foundry-9\/quilltap-server\/.*DDL\.md#chat_messages$/);
  });

  it('the no-server hint names the installed command', async () => {
    const { findServer } = require('../cli/server-client');
    const err = await findServer({}, { dataDir: '/nonexistent/quilltap-test/data', root: '/nonexistent/quilltap-test', instanceName: 'Sandbox', source: 'instance-flag' }, { env: {} })
      .then(() => null, (e) => e);
    expect(err).toMatchObject({ code: 'SERVER_NOT_RUNNING' });
    expect(`${err.message}\n${err.hint}`).not.toContain('npm');
    expect(err.message).toContain('quilltap start --instance Sandbox');
  });
});

describe('#501: the help and the README match the code', () => {
  const topHelp = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' }).stdout;

  it('1. the README does not say every docs verb takes --json', () => {
    expect(README).not.toContain('`--json` is supported by every verb; `reindex`');
  });

  it('2. the db --help example counts a table that exists', () => {
    const dbHelp = spawnSync(process.execPath, [BIN, 'db', '--help'], { encoding: 'utf8' }).stdout;
    expect(dbHelp).not.toMatch(/--count messages\b/);
  });

  it('3. the README gives one lock path', () => {
    expect(README).not.toContain('<dataDir>/data/quilltap.lock');
  });

  it('4. the README names memories among the commands that read the lock\'s port', () => {
    const section = README.slice(README.indexOf('### Finding the server'));
    expect(section.slice(0, 600)).toMatch(/`memories`/);
  });

  it('5. the README usage block lists --instance and the subcommands', () => {
    const usage = README.slice(README.indexOf('## Usage'), README.indexOf('### Examples'));
    expect(usage).toContain('-i, --instance <name>');
    // 4.17 (S4.P4): docs is stores, and sync is stores sync.
    for (const sub of ['db', 'stores', 'memories', 'logs', 'instances', 'lock', 'characters', 'dev']) {
      expect(usage).toMatch(new RegExp(`^\\s+${sub}\\b`, 'm'));
    }
  });

  it('6. the top-level help\'s claim about -i holds for memories too', () => {
    const { parse } = require('./helpers/invoke');
    expect(topHelp).toMatch(/-i\/--instance/);
    expect(parse(['memories', '-i', 'Sandbox', 'ls']).globals.instance).toBe('Sandbox');
  });
});
