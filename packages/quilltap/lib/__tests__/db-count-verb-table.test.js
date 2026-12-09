/**
 * `quilltap db --count <table>` counts the table even when the table shares
 * its name with a `db` verb (#492).
 *
 * The verb finder took the first bare word on the line, which for `db --count
 * memories` is `--count`'s value, so the line went to the verb path and failed
 * with "Unknown db subcommand: --count". The `db --help` example also counted
 * a table called `messages`, which does not exist (`chat_messages` does).
 *
 * The count itself, against a real database, is checked in
 * __tests__/unit/packages/quilltap/db-count-verb-table.integration.test.js.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { parse } = require('./helpers/invoke');

const BIN = path.join(__dirname, '..', '..', 'bin', 'quilltap.js');

describe('the verb finder skips --count\'s value', () => {
  it.each(['memories', 'messages', 'chats', 'logs', 'characters'])('db --count %s is the old spelling of db count', (table) => {
    const parsed = parse(['db', '--count', table]);
    expect(parsed.entry.name).toBe('db count');
    expect(parsed.flags).toEqual({});
    expect(parsed.args).toEqual([table]);
    expect(parsed.notices).toEqual([{ from: 'db --count <table>', to: 'db count <table>' }]);
  });

  it('a verb named after a db flag is a usage error (flags go after the command words)', () => {
    // --json is global now and may sit anywhere; --tables is raw db's own.
    expect(() => parse(['db', '--tables', 'chats'])).toThrow(expect.objectContaining({ code: 'FLAG_POSITION', exitCode: 2 }));
  });

  it('the global --json before a verb no longer swallows it', () => {
    // `db chats` is the hidden old spelling of `chats ls` since Phase 6.
    const parsed = parse(['db', '--json', 'chats']);
    expect(parsed.entry.name).toBe('chats ls');
    expect(parsed.globals.json).toBe(true);
  });

  it('db --count memories reaches the database rather than the verb table', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-db-count-'));
    try {
      fs.mkdirSync(path.join(root, 'data'));
      const r = spawnSync(process.execPath, [BIN, 'db', '--count', 'memories', '--data-dir', root], {
        encoding: 'utf8',
      });
      expect(r.stderr).not.toContain('Unknown db subcommand');
      expect(r.stderr).toContain('Database not found');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('db count --help', () => {
  it('counts a table that exists', () => {
    // The example moved with the command (`db --count` is now `db count`).
    const r = spawnSync(process.execPath, [BIN, 'db', 'count', '--help'], { encoding: 'utf8' });
    expect(r.stdout).toContain('quilltap db count chat_messages');
    expect(r.stdout).not.toMatch(/count messages\b/);
  });
});
