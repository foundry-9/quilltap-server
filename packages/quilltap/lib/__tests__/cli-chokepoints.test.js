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
 * - Only lib/cli/server-client.js calls `fetch(` or spells `localhost:`, so
 *   every call to a Quilltap server is found, checked and timed by it (§5.6).
 *   theme-commands.js fetches theme bundles from the registry on the internet:
 *   that is no Quilltap server and stays outside it.
 * - A database is opened for writing only where the instance lock is held
 *   around it. Beside a running server the server does the work.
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
const SERVER_CLIENT = 'packages/quilltap/lib/cli/server-client.js';

const CLI = {
  roots: ['packages/quilltap/lib', 'packages/quilltap/bin'],
  extensions: ['.js'],
  exclude: [/\.generated\.js$/, /\/completion\//],
  sees: [OUTPUT, COLOUR, BIN, SERVER_CLIENT],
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
  name: 'only lib/cli/server-client.js calls fetch',
  door: 'lib/cli/server-client.js',
  find: /\bfetch\(/,
  allowed: {
    [SERVER_CLIENT]: 'the door itself, which calls the server',
    'packages/quilltap/lib/theme-commands.js': {
      reason: 'downloads theme bundles from the registry on the internet',
      matches: 2,
    },
  },
  catches: ['const answer = await fetch(url);'],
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
  name: 'a database is opened for writing only under the instance lock',
  door: 'acquireWriteLock (lib/lock-helpers.js) around the work, or the running server, asked through lib/cli/server-client.js',
  // A mode that is anything but `true` may be a writable one.
  find: /\breadonly:\s*(?!true\b)[^\s,}]|\bnew Database\((?!.*\breadonly\b)/,
  allowed: {
    'packages/quilltap/lib/db-commands.js#optimizeOneDb': { reason: 'cmdOptimize holds the lock around it', matches: 1 },
    'packages/quilltap/lib/db-commands.js#backupOneDb': {
      reason: 'cmdBackup holds the lock around it, and asks the server when one holds the lock',
      matches: 1,
    },
    'packages/quilltap/lib/db-raw.js': { reason: 'execute, the preview and the REPL each take the lock first', matches: 3 },
    'packages/quilltap/lib/maintenance-commands.js#handleRun': { reason: 'takes the lock first', matches: 2 },
  },
  catches: ['openMainDb(dir, pepper, { readonly: false });', 'openMainDb(dir, pepper, { readonly: !writable });', 'const db = new Database(file);'],
  passes: ['openMainDb(dir, pepper, { readonly: true });', 'const db = new Database(file, { readonly });'],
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
