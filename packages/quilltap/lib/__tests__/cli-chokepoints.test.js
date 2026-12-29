/**
 * The CLI's output and exit chokepoints (spec 4.17 CLI surface, §5.1, §5.4,
 * §7 Phase 3):
 *
 * - `process.exit` appears only in bin/quilltap.js: a command throws a
 *   CliError and lib/cli/errors.js's table picks the status.
 * - Nothing in lib/ writes to the terminal itself: `console.*` and
 *   `process.stdout.write` / `process.stderr.write` appear only in
 *   lib/cli/output.js (so `console.log(JSON.stringify` does too).
 * - The ANSI escape `\x1b[` appears only in lib/cli/output.js and
 *   lib/cli/colour.js.
 * - The literal 3000 appears only as `start`'s default listen port: no client
 *   command guesses a server's port (§8 item 7).
 * - Only lib/cli/server-client.js calls `fetch(` or spells `localhost:`, so
 *   every call to a Quilltap server is found, checked and timed by it (§5.6).
 *   theme-commands.js fetches theme bundles from the registry, and
 *   download-manager.js the server's files, from the internet: those are no
 *   Quilltap server and stay outside it.
 *
 * Generated bundles (`*.generated.js`) are built from the server's own
 * modules and are not scanned. Comments are stripped first.
 */

'use strict';

const { readSourceFiles, stripComments } = require('../../../../__tests__/helpers/source-tree');

const OUTPUT = 'packages/quilltap/lib/cli/output.js';
const COLOUR = 'packages/quilltap/lib/cli/colour.js';
const BIN = 'packages/quilltap/bin/quilltap.js';
const SERVER_CLIENT = 'packages/quilltap/lib/cli/server-client.js';

const files = readSourceFiles({
  roots: ['packages/quilltap/lib', 'packages/quilltap/bin'],
  extensions: ['.js'],
  exclude: [/\.generated\.js$/, /\/__tests__\//, /\/completion\//],
});

/** `file:line` for every line (comments stripped) matching `re`, outside `allowed`. */
function offenders(re, allowed) {
  return files
    .filter(({ rel }) => !allowed.includes(rel))
    .flatMap(({ rel, text }) => stripComments(text).split('\n')
      .map((line, i) => ({ rel, line, n: i + 1 })))
    .filter(({ line }) => re.test(line))
    .map(({ rel, n, line }) => `${rel}:${n}: ${line.trim()}`);
}

describe('CLI chokepoints', () => {
  it('scans the CLI', () => {
    expect(files.map((f) => f.rel)).toEqual(expect.arrayContaining([OUTPUT, COLOUR, BIN]));
  });

  it('process.exit appears only in bin/quilltap.js', () => {
    expect(offenders(/\bprocess\.exit\b/, [BIN])).toEqual([]);
  });

  it('only lib/cli/output.js writes to stdout or stderr', () => {
    expect(offenders(/\bconsole\.[a-z]+\s*\(|process\.std(out|err)\.write\b/, [OUTPUT, BIN])).toEqual([]);
  });

  it('console.log(JSON.stringify appears nowhere but lib/cli/output.js', () => {
    expect(offenders(/console\.log\(\s*JSON\.stringify/, [OUTPUT])).toEqual([]);
  });

  it('the ANSI escape appears only in lib/cli/output.js and lib/cli/colour.js', () => {
    expect(offenders(/\\x1b\[|\\u001b\[|\x1b\[/, [OUTPUT, COLOUR])).toEqual([]);
  });

  it('the literal 3000 appears only as start\'s default listen port', () => {
    const found = offenders(/(^|[^\d.])3000(?!\d)/, []);
    expect(found.map((f) => f.replace(/:\d+:.*$/, '')).sort()).toEqual([
      // start's default listen port (code and its help text)
      'packages/quilltap/lib/cli/catalogue/core.js',
      'packages/quilltap/lib/cli/help.js',
      'packages/quilltap/lib/start-command.js',
    ]);
  });

  it('only lib/cli/server-client.js calls fetch( or spells localhost:', () => {
    const outside = [SERVER_CLIENT, 'packages/quilltap/lib/download-manager.js'];
    const fetches = offenders(/\bfetch\(/, outside);
    // The theme registry's two downloads: bundles from the internet, not a Quilltap server.
    expect(fetches.map((f) => f.replace(/:\d+:.*$/, ''))).toEqual([
      'packages/quilltap/lib/theme-commands.js',
      'packages/quilltap/lib/theme-commands.js',
    ]);
    expect(offenders(/localhost:/, outside)).toEqual([]);
  });

  it('the server client is scanned and is where fetch lives', () => {
    const client = files.find((f) => f.rel === SERVER_CLIENT);
    expect(client).toBeTruthy();
    expect(stripComments(client.text)).toMatch(/\bfetch\(/);
  });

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
