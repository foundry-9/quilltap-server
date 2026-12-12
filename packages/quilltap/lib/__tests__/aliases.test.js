/**
 * The old spellings of 4.16 (spec 4.17 CLI surface, §5.7, and the hidden
 * aliases of §5.2): each runs its new command with the same input, and says
 * so in one line on stderr — a DEPRECATED_ALIAS warning in the envelope under
 * --json, never in `data`, and nothing under --quiet. They last through
 * 4.18.x and go in 4.19.0. The permanent second names (`docs`, `docs dir`,
 * the `instances` synonyms) say nothing.
 *
 * What each old spelling hands its command is also pinned, line by line,
 * against the 4.16 parsers in catalogue-examples-parse.test.js.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const { loadCatalogue, ALIAS_UNTIL } = require('../cli/catalogue');
const { parse, runLine } = require('./helpers/invoke');
const { renderHelp, describeCatalogue } = require('../cli/help');

/** [old line, new command, its args, its flags, the notice (from → to)]. */
const ALIASES = [
  [['db', 'SELECT 1'], 'db sql', ['SELECT 1'], {}, ['db <SQL>', 'db sql <SQL>']],
  [['db', 'VACUUM'], 'db sql', ['VACUUM'], {}, ['db <SQL>', 'db sql <SQL>']],
  [['db', '--write', 'UPDATE t SET a = 1'], 'db sql', ['UPDATE t SET a = 1'], { write: true }, ['db <SQL> --write', 'db sql <SQL> --write']],
  [['db', '--tables'], 'db tables', [], {}, ['db --tables', 'db tables']],
  [['db', '--tables', '--llm-logs'], 'db tables', [], { database: 'logs' }, ['db --tables --llm-logs', 'db tables --database logs']],
  [['db', '--count', 'memories'], 'db count', ['memories'], {}, ['db --count <table>', 'db count <table>']],
  [['db', '--count', 'x', '--mount-points'], 'db count', ['x'], { database: 'mounts' }, ['db --count <table> --mount-points', 'db count <table> --database mounts']],
  [['db', '--repl'], 'db repl', [], {}, ['db --repl', 'db repl']],
  [['db', '--repl', '--write'], 'db repl', [], { write: true }, ['db --repl --write', 'db repl --write']],
  [['db', '--lock-status'], 'lock status', [], {}, ['db --lock-status', 'lock status']],
  [['db', '--lock-clean'], 'lock clean', [], {}, ['db --lock-clean', 'lock clean']],
  [['db', '--lock-override'], 'lock override', [], { write: true }, ['db --lock-override', 'lock override --write']],
  // --dry-run goes to the command an old spelling maps to (the WRITE_REQUIRED hint suggests it).
  [['db', 'DELETE FROM t', '--dry-run'], 'db sql', ['DELETE FROM t'], { 'dry-run': true }, ['db <SQL> --dry-run', 'db sql <SQL> --dry-run']],
  [['db', '--lock-override', '--dry-run'], 'lock override', [], { 'dry-run': true }, ['db --lock-override --dry-run', 'lock override --dry-run']],
  [['db', 'sql', 'SELECT 1', '--llm-logs'], 'db sql', ['SELECT 1'], { database: 'logs' }, ['db sql --llm-logs', 'db sql --database logs']],
  [['db', 'tables', '--mount-points'], 'db tables', [], { database: 'mounts' }, ['db tables --mount-points', 'db tables --database mounts']],
  [['db', 'chats'], 'chats ls', [], {}, ['db chats', 'chats ls']],
  [['db', 'chats', '--character', 'Lorian'], 'chats ls', [], { character: 'Lorian' }, ['db chats', 'chats ls']],
  [['db', 'chats', '--project', 'Clockwork Garden', '--limit', '5'], 'chats ls', [], { project: 'Clockwork Garden', limit: '5' }, ['db chats', 'chats ls']],
  [['db', 'characters'], 'characters status', [], {}, ['db characters', 'characters status']],
  [['db', 'characters', '--diverged'], 'characters status', [], { diverged: true }, ['db characters', 'characters status']],
  [['db', 'characters', 'status'], 'characters status', [], {}, ['db characters status', 'characters status']],
  [['db', 'characters', 'archives'], 'characters archives', [], {}, ['db characters archives', 'characters archives']],
  [['db', 'characters', 'archive', 'Lorian', '--write'], 'characters archive', ['Lorian'], { write: true }, ['db characters archive', 'characters archive']],
  [['db', 'characters', 'rehydrate', 'Lorian'], 'characters rehydrate', ['Lorian'], {}, ['db characters rehydrate', 'characters rehydrate']],
  [['db', 'characters', 'export', 'Lorian', '--out', 'l.qtap'], 'characters export', ['Lorian'], { out: 'l.qtap' }, ['db characters export', 'characters export']],
  [['sync', 'Lore', '/tmp/lore', '--dry-run'], 'stores sync', ['Lore', '/tmp/lore'], { 'dry-run': true }, ['sync', 'stores sync']],
  [['docs', 'sync', 'Lore', '/tmp/lore'], 'stores sync', ['Lore', '/tmp/lore'], {}, null],
  [['memory-diff', 'c1', '--concurrency', '8'], 'dev memory-diff', ['c1'], { concurrency: '8' }, ['memory-diff', 'dev memory-diff']],
  [['recall-replay', 'c1', '--turn', '3'], 'dev recall-replay', ['c1'], { turn: '3' }, ['recall-replay', 'dev recall-replay']],
  [['anchor-probe', 'k1'], 'dev anchor-probe', ['k1'], {}, ['anchor-probe', 'dev anchor-probe']],
  [['migrations', 'run', '--dry-run'], 'migrations pending', [], {}, ['migrations run --dry-run', 'migrations pending']],
  [['docs', 'docker-mounts', '--format', 'json'], 'stores docker-mounts', [], {}, ['stores docker-mounts --format json', 'stores docker-mounts --json']],
  // The permanent second names: no notice.
  [['docs', 'ls', 'Notes'], 'stores ls', ['Notes'], {}, null],
  [['docs', 'dir', 'Notes'], 'stores ls', ['Notes'], {}, null],
  [['instances', 'ls'], 'instances list', [], {}, null],
  [['instances', 'rebuild-key', 'Sandbox'], 'instances restore-key', ['Sandbox'], {}, null],
];

describe('each old spelling runs its new command', () => {
  it.each(ALIASES.map((a) => [a[0].join(' '), a]))('%s', (_label, [argv, name, args, flags, notice]) => {
    const parsed = parse(argv);
    expect(parsed.help).toBe(false);
    expect(parsed.entry.name).toBe(name);
    expect(parsed.args).toEqual(args);
    expect(parsed.flags).toEqual(flags);
    expect(parsed.notices).toEqual(notice ? [{ from: notice[0], to: notice[1] }] : []);
  });

  it.each([[['db', '--tables', '--dry-run'], 'db tables'], [['db', '--lock-status', '--dry-run'], 'lock status'], [['db', '--repl', '--dry-run'], 'db repl']])(
    '%j: --dry-run where the new command takes none is UNKNOWN_FLAG (2)', async (argv, target) => {
      const r = await runLine([...argv, '--json']);
      expect(r.code).toBe(2);
      expect(r.json.error.code).toBe('UNKNOWN_FLAG');
      expect(r.json.error.message).toContain(`"quilltap ${target}"`);
    },
  );

  it('docs docker-mounts --format json turns on --json', () => {
    expect(parse(['docs', 'docker-mounts', '--format', 'json']).globals.json).toBe(true);
  });

  it('covers every hidden word spelling the catalogue builds', () => {
    const covered = new Set(ALIASES.map(([argv]) => {
      const parsed = parse(argv);
      return parsed.notices.length ? parsed.notices[0].from : null;
    }));
    for (const spelling of loadCatalogue().aliases.keys()) {
      expect([spelling, covered.has(spelling)]).toEqual([spelling, true]);
    }
  });

  it('each hidden spelling goes in 4.19.0', () => {
    expect(ALIAS_UNTIL).toBe('4.19.0');
    for (const alias of loadCatalogue().aliases.values()) expect(alias.until).toBe('4.19.0');
  });
});

describe('what is no longer a spelling', () => {
  it('a db word that is neither a verb nor SQL exits 2 with the nearest verb', () => {
    expect(() => parse(['db', 'shcema'])).toThrow(expect.objectContaining({ code: 'UNKNOWN_COMMAND', exitCode: 2, message: expect.stringContaining('Did you mean "schema"?') }));
  });

  it('two old db flags at once are a usage error', () => {
    expect(() => parse(['db', '--tables', '--lock-status'])).toThrow(expect.objectContaining({ code: 'FLAG_CONFLICT' }));
  });

  it('--llm-logs with --mount-points, or with --database, is a usage error', () => {
    expect(() => parse(['db', 'tables', '--llm-logs', '--mount-points'])).toThrow(expect.objectContaining({ code: 'FLAG_CONFLICT' }));
    expect(() => parse(['db', 'tables', '--llm-logs', '--database', 'main'])).toThrow(expect.objectContaining({ code: 'FLAG_CONFLICT' }));
  });

  it('bare db is its help', () => {
    const parsed = parse(['db']);
    expect(parsed.help).toBe(true);
    expect(parsed.helpPath).toEqual(['db']);
  });

  it('an old spelling\'s --help is its new command\'s', () => {
    expect(parse(['sync', '--help']).helpPath).toEqual(['stores', 'sync']);
    expect(parse(['memory-diff', '-h']).helpPath).toEqual(['dev', 'memory-diff']);
    expect(parse(['db', 'characters', 'archive', '--help']).helpPath).toEqual(['characters', 'archive']);
  });
});

describe('the notice', () => {
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-aliases-'));
    fs.mkdirSync(path.join(root, 'data'));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  // `lock status` on an instance with no lock: a quick, successful read.
  const LINE = ['db', '--lock-status', '-d'];
  const NOTICE = `"quilltap db --lock-status" is now "quilltap lock status"; the old spelling stops working in ${ALIAS_UNTIL}.`;

  it('is one line on stderr, and nothing on stdout', async () => {
    const r = await runLine([...LINE, root]);
    expect(r.code).toBe(0);
    expect(r.stderr.split('\n').filter((l) => l.includes('is now'))).toEqual([`Warning: ${NOTICE}`]);
    expect(r.stdout).not.toContain('is now');
  });

  it('is a DEPRECATED_ALIAS warning under --json, never in data, and not on stderr', async () => {
    const r = await runLine([...LINE, root, '--json']);
    expect(r.code).toBe(0);
    expect(r.json.command).toBe('lock status');
    expect(r.json.warnings).toEqual([{ code: 'DEPRECATED_ALIAS', message: NOTICE }]);
    expect(JSON.stringify(r.json.data)).not.toContain('is now');
    expect(r.stderr).not.toContain('is now');
  });

  it('is silent under --quiet', async () => {
    const r = await runLine([...LINE, root, '-q']);
    expect(r.code).toBe(0);
    expect(r.stderr).not.toContain('is now');
  });

  it('is in the envelope of a failure too', async () => {
    const r = await runLine(['db', '--tables', '-d', root, '--json']);
    expect(r.json.ok).toBe(false);
    expect(r.json.warnings.map((w) => w.code)).toContain('DEPRECATED_ALIAS');
  });

  it('a current spelling or a permanent second name says nothing', async () => {
    for (const argv of [['lock', 'status', '-d', root], ['docs', 'list', '-d', root]]) {
      const r = await runLine(argv);
      expect(r.stderr).not.toContain('is now');
    }
  });
});

describe('the old spellings are hidden', () => {
  it('help shows the new tree, not the old words', () => {
    const top = renderHelp([]);
    for (const word of ['sync', 'memory-diff', 'recall-replay', 'anchor-probe']) {
      expect(top).not.toMatch(new RegExp(`^  ${word}\\b`, 'm'));
    }
    const db = renderHelp(['db']);
    expect(db).not.toMatch(/^  characters\b/m);
    expect(db).not.toContain('--lock-status');
    expect(db).not.toContain('--tables');
  });

  it('commands --json lists no old spelling', () => {
    const names = describeCatalogue().commands.map((c) => c.name);
    for (const spelling of loadCatalogue().aliases.keys()) expect(names).not.toContain(spelling);
    expect(names).not.toContain('migrations run');
  });
});
