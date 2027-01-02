/**
 * The CLI's output and exit chokepoints (spec 4.17 CLI surface, §5.1, §5.4,
 * §7 Phase 3):
 *
 * - `process.exit` appears only in bin/quilltap.js: a command throws a
 *   CliError and lib/cli/errors.js's table picks the status.
 * - Nothing in lib/ writes to the terminal itself: `console.*` and
 *   `process.stdout.write` / `process.stderr.write` appear only in
 *   lib/cli/output.js; `console.log(JSON.stringify` appears nowhere.
 * - The ANSI escape `\x1b[` appears only in lib/cli/colour.js.
 * - The literal 3000 appears only as `start`'s default listen port: no client
 *   command guesses a server's port (§8 item 7).
 * - Only lib/cli/server-client.js makes a request (`fetch(`, or `get` and
 *   `request` of Node's `http` and `https`) or spells `localhost:`, so every
 *   call to a Quilltap server is found, checked and timed by it (§5.6).
 *   theme-commands.js fetches theme bundles from the registry, and
 *   download-manager.js the server's files, from the internet: those are no
 *   Quilltap server and stay outside it.
 * - Only lib/write-door.js claims the instance lock and opens a database for
 *   writing, and it checks the instance's version between the two. Beside a
 *   running server the server does the work.
 *
 * Generated bundles (`*.generated.js`) are built from the server's own
 * modules and are not scanned. Comments are stripped first.
 */

'use strict';

const { defineFence } = require('../../../../__tests__/helpers/fence');
const { readSourceFiles, stripComments } = require('../../../../__tests__/helpers/source-tree');

const OUTPUT = 'packages/quilltap/lib/cli/output.js';
const COLOUR = 'packages/quilltap/lib/cli/colour.js';
const BIN = 'packages/quilltap/bin/quilltap.js';
const WRITE_DOOR = 'packages/quilltap/lib/write-door.js';
const SERVER_CLIENT = 'packages/quilltap/lib/cli/server-client.js';

const CLI = {
  roots: ['packages/quilltap/lib', 'packages/quilltap/bin'],
  extensions: ['.js'],
  exclude: [/\.generated\.js$/],
  sees: [OUTPUT, COLOUR, BIN, SERVER_CLIENT, WRITE_DOOR],
};

defineFence({
  ...CLI,
  name: 'process.exit appears only in bin/quilltap.js',
  door: 'a CliError, whose status lib/cli/errors.js picks',
  find: /\bprocess\.exit\b/,
  allowed: { [BIN]: 'the one place that ends the process' },
  catches: ['process.exit(1);'],
  passes: ["throw new CliError('No such chat');", 'process.exitCode = 1;'],
});

defineFence({
  ...CLI,
  name: 'only lib/cli/output.js writes to the terminal',
  door: 'lib/cli/output.js',
  find: /\bconsole\.[a-z]+\s*\(|\bprocess\.std(?:out|err)\.write\b/,
  allowed: {
    [OUTPUT]: 'the door itself, which writes',
    [BIN]: 'the last error, when nothing else could print it',
  },
  catches: ["console.log('done');", "process.stderr.write('failed');"],
  passes: ['const wide = process.stdout.isTTY;'],
});

defineFence({
  ...CLI,
  name: 'nothing prints JSON with console.log',
  door: 'lib/cli/output.js',
  find: /console\.log\(\s*JSON\.stringify/,
  catches: ['console.log(JSON.stringify(rows));'],
  passes: ['const text = JSON.stringify(rows);'],
});

defineFence({
  ...CLI,
  name: 'the ANSI escape appears only in lib/cli/colour.js',
  door: 'lib/cli/colour.js',
  find: /\\x1b\[|\\u001b\[|\x1b\[/,
  allowed: { [COLOUR]: 'the door itself, which holds the escapes' },
  catches: [String.raw`const red = '\x1b[31m';`, String.raw`const red = '\u001b[31m';`, "const red = '\x1b[31m';"],
  passes: ["const text = 'a[31m';"],
});

defineFence({
  ...CLI,
  name: "the literal 3000 is only start's default listen port",
  door: 'the address that lib/cli/server-client.js finds',
  find: /(?:^|[^\d.])3000(?!\d)/,
  allowed: {
    'packages/quilltap/lib/cli/catalogue/core.js': { reason: "the help text of start's --port", matches: 1 },
    'packages/quilltap/lib/cli/help.js': { reason: 'the help text of the default port', matches: 1 },
    'packages/quilltap/lib/start-command.js': { reason: "start's default listen port", matches: 1 },
  },
  catches: ['const port = 3000;'],
  passes: ['const wait = 30000;', 'const wait = 13000;'],
});

defineFence({
  ...CLI,
  name: 'only lib/cli/server-client.js makes a request',
  door: 'lib/cli/server-client.js',
  find: /\bfetch\(|\bhttps?\.(?:get|request)\(/,
  allowed: {
    [SERVER_CLIENT]: 'the door itself, which calls the server',
    'packages/quilltap/lib/theme-commands.js': {
      reason: 'downloads theme bundles from the registry on the internet',
      matches: 2,
    },
    'packages/quilltap/lib/download-manager.js': {
      reason: 'downloads the files of the server from the internet',
      matches: 1,
    },
  },
  catches: ['const answer = await fetch(url);', 'const request = http.get(url, read);', 'const request = https.request(url);'],
  passes: ['const answer = await client.request(path);'],
});

defineFence({
  ...CLI,
  name: 'only lib/cli/server-client.js spells localhost with a port',
  door: 'lib/cli/server-client.js',
  find: /localhost:/,
  allowed: { [SERVER_CLIENT]: 'the door itself, which finds the server' },
  catches: ['const url = `http://localhost:${port}`;'],
  passes: ["const host = 'localhost';"],
});

defineFence({
  ...CLI,
  name: 'only lib/write-door.js opens a database for writing',
  door: 'withWriteSession (lib/write-door.js), or the running server, asked through lib/cli/server-client.js',
  // A mode that is anything but `true` may be a writable one, `{ readonly }` among them.
  find: /\breadonly:\s*(?!true\b)[^\s,}]|\breadonly\s*[,}]|\bnew Database\((?!.*\breadonly\b)/,
  allowed: {
    [WRITE_DOOR]: { reason: 'the door itself: the session, and the rollback after a crash', matches: 2 },
    'packages/quilltap/lib/db-helpers.js': { reason: "the opener, which passes on its caller's mode (read-only when none is given)", matches: 1 },
  },
  catches: ['openMainDb(dir, pepper, { readonly: false });', 'openMainDb(dir, pepper, { readonly });', 'openMainDb(dir, pepper, { readonly: !writable });', 'const db = new Database(file);'],
  passes: ['openMainDb(dir, pepper, { readonly: true });', 'const db = new Database(file, { readonly: true });', 'if (stmt.readonly) return;'],
});

defineFence({
  ...CLI,
  name: 'only lib/write-door.js claims the instance lock',
  door: 'withWriteSession (lib/write-door.js), which also checks the version',
  find: /\b(?:acquireWriteLock|releaseWriteLock)\b/,
  allowed: {
    [WRITE_DOOR]: 'the door itself, which claims and releases it',
    'packages/quilltap/lib/lock-helpers.js': 'where the claim and the release are written',
  },
  catches: ['acquireWriteLock(dataDir);', "const { releaseWriteLock } = require('./lock-helpers');"],
  passes: ["withWriteSession(ctx, { purpose: 'change' }, work);", 'const status = getLockStatus(dataDir);'],
});

defineFence({
  ...CLI,
  name: 'only restore-key holds the lock without the version check',
  door: 'withWriteSession (lib/write-door.js)',
  find: /\bwithInstanceLockOnly\(/,
  allowed: {
    [WRITE_DOOR]: { reason: 'where it is written', matches: 1 },
    'packages/quilltap/lib/dbkey-restore.js': { reason: 'runs when no key opens the databases, so it cannot read the version', matches: 1 },
  },
  catches: ['return withInstanceLockOnly(dataDir, work);'],
  passes: ["withWriteSession(ctx, { purpose: 'copy' }, work);"],
});

defineFence({
  ...CLI,
  name: 'only a backup opens a write session that does not check the version',
  door: "withWriteSession (lib/write-door.js) with the purpose 'change'",
  find: /\bpurpose:(?!\s*'change')/,
  allowed: { 'packages/quilltap/lib/db-commands.js#cmdBackup': { reason: 'a backup changes nothing in the instance', matches: 1 } },
  catches: ["withWriteSession(ctx, { purpose: 'copy' }, work);", 'withWriteSession(ctx, { purpose: why }, work);'],
  passes: ["withWriteSession(ctx, { purpose: 'change' }, work);"],
});

describe('CLI tests', () => {
  it('a CLI test takes doc_mount_* tables from DDL.md through ddlFor instead of creating them by hand', () => {
    const pattern = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["'`]?doc_mount_/i;
    expect(pattern.test('CREATE TABLE "doc_mount_files" (id TEXT PRIMARY KEY)')).toBe(true);

    const testFiles = readSourceFiles({
      roots: ['packages/quilltap/lib/__tests__', '__tests__/integration/packages/quilltap'],
      extensions: ['.js', '.ts'],
      includeTests: true,
      exclude: [/cli-chokepoints\.test\.js$/],
    });
    const matches = testFiles
      .filter(({ text }) => pattern.test(stripComments(text)))
      .map(({ rel }) => rel)
      .sort();

    // Known hand-written mount-index test tables; this list only gets shorter.
    expect(matches).toEqual([
      '__tests__/integration/packages/quilltap/db-helpers.integration.test.js',
      'packages/quilltap/lib/__tests__/docs-output.test.js',
      'packages/quilltap/lib/__tests__/find-store.test.js',
      'packages/quilltap/lib/__tests__/maintenance-embedding-status.test.js',
      'packages/quilltap/lib/__tests__/maintenance-orphan-sweep.test.js',
      'packages/quilltap/lib/__tests__/qtap-uri.test.js',
    ]);
  });
});
