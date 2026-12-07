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

const { splitDbArgs } = require('../db-commands');

const BIN = path.join(__dirname, '..', '..', 'bin', 'quilltap.js');

describe('the verb finder skips --count\'s value', () => {
  it.each(['memories', 'messages', 'chats', 'logs', 'characters'])('db --count %s is the legacy count', (table) => {
    const split = splitDbArgs(['--count', table]);
    expect(split.verbArgs).toBeNull();
    expect(split.legacyArgs).toEqual(['--count', table]);
  });

  it('still finds a verb after a leading boolean flag', () => {
    expect(splitDbArgs(['--json', 'chats']).verbArgs).toEqual(['chats', '--json']);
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

describe('db --help', () => {
  it('counts a table that exists', () => {
    const r = spawnSync(process.execPath, [BIN, 'db', '--help'], { encoding: 'utf8' });
    expect(r.stdout).toContain('quilltap db --count chat_messages');
    expect(r.stdout).not.toMatch(/--count messages\b/);
  });
});
