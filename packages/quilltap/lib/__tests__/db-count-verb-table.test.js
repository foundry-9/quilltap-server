/**
 * `quilltap db count <table>` counts the table even when the table shares its
 * name with a `db` verb (#492).
 *
 * In 4.16 the command was `db --count <table>`, and the verb finder took the
 * first bare word on the line, `--count`'s value, so `db --count memories`
 * went to the verb path and failed with "Unknown db subcommand: --count". The
 * count is a command of its own since 4.17; the flag spelling ran as a hidden
 * alias through 4.19 and stopped in 4.20.0. The `db --help` example also
 * counted a table called `messages`, which does not exist (`chat_messages`
 * does).
 *
 * The count itself, against a real database, is checked in
 * __tests__/integration/packages/quilltap/db-count-verb-table.integration.test.js.
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const { parse } = require('./helpers/invoke');

const BIN = path.join(__dirname, '..', '..', 'bin', 'quilltap.js');

describe('db count takes a table named like a verb', () => {
  it.each(['memories', 'messages', 'chats', 'logs', 'characters'])('db count %s counts the table', (table) => {
    const parsed = parse(['db', 'count', table]);
    expect(parsed.entry.name).toBe('db count');
    expect(parsed.flags).toEqual({});
    expect(parsed.args).toEqual([table]);
  });

  it('the old flag spelling db --count is a usage error', () => {
    expect(() => parse(['db', '--count', 'memories'])).toThrow(expect.objectContaining({ code: 'UNKNOWN_FLAG', exitCode: 2 }));
  });

  it('a command flag before its command words is a usage error (flags go after the command words)', () => {
    // --json is global and may sit anywhere; --database is the raw commands' own.
    expect(() => parse(['db', '--database', 'logs', 'tables'])).toThrow(expect.objectContaining({ code: 'FLAG_POSITION', exitCode: 2 }));
  });

  it('the global --json before a verb no longer swallows it', () => {
    const parsed = parse(['db', '--json', 'logs']);
    expect(parsed.entry.name).toBe('db logs');
    expect(parsed.globals.json).toBe(true);
  });

  it('db count memories reaches the database rather than the verb table', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-db-count-'));
    try {
      fs.mkdirSync(path.join(root, 'data'));
      const r = spawnSync(process.execPath, [BIN, 'db', 'count', 'memories', '--data-dir', root], {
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
    const r = spawnSync(process.execPath, [BIN, 'db', 'count', '--help'], { encoding: 'utf8' });
    expect(r.stdout).toContain('quilltap db count chat_messages');
    expect(r.stdout).not.toMatch(/count messages\b/);
  });
});
