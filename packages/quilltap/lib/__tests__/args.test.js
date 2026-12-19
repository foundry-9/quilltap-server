/**
 * The CLI's one parser (lib/cli/args.js), against the real catalogue: the
 * flags whose meaning or place changed (spec 4.17 CLI surface §5.2, the rows
 * Phase 2 owns), the nearest match, `--`, and where a command's flags may sit.
 * Every mistake is a CliUsageError that exits 2.
 */

'use strict';

const { parse } = require('./helpers/invoke');
const { options: memoriesOptions } = require('../memories-commands');
const { options: docsOptions } = require('../docs-commands');

const usage = (code) => expect.objectContaining({ code, exitCode: 2 });

describe('§5.2: flags whose meaning or position changes', () => {
  it('-i is --instance under memories; ignore-case is -I or --ignore-case', () => {
    const parsed = parse(['memories', 'grep', 'foo', '-i', 'Sandbox']);
    expect(parsed.globals.instance).toBe('Sandbox');
    expect(memoriesOptions(parsed).ignoreCase).toBe(false);
    expect(memoriesOptions(parse(['memories', 'grep', 'foo', '-I'])).ignoreCase).toBe(true);
    expect(memoriesOptions(parse(['memories', 'grep', 'foo', '--ignore-case'])).ignoreCase).toBe(true);
  });

  it('-I is ignore-case under docs grep too', () => {
    expect(docsOptions(parse(['docs', 'grep', 'foo', '-I'])).ignoreCase).toBe(true);
  });

  it('-p is --port under docs (#494)', () => {
    expect(parse(['docs', 'scan', 'Notes', '-p', '3005']).globals.port).toBe(3005);
  });

  it.each([
    [['--port', '3005', 'db', 'schema']],
    [['-p', '3005', 'db', 'schema']],
    [['db', '--port', '3005', 'schema']],
    [['db', 'schema', '-p', '3005']],
  ])('--port before or after db is the port (#494): %j', (argv) => {
    const parsed = parse(argv);
    expect(parsed.entry.name).toBe('db schema');
    expect(parsed.globals.port).toBe(3005);
  });

  it.each([
    [['-i', 'Sandbox', 'db', 'schema'], 'instance', 'Sandbox'],
    [['db', '-d', '/tmp/x', 'schema'], 'dataDir', '/tmp/x'],
  ])('-i and -d before db are globals: %j', (argv, key, value) => {
    expect(parse(argv).globals[key]).toBe(value);
  });

  it.each(['abc', '0', '70000'])('a bad --port (%s) is a usage error, not 3000', (bad) => {
    expect(() => parse(['stores', 'sync', 'Lore', '/tmp/lore', '--port', bad])).toThrow(usage('BAD_VALUE'));
  });

  it('a global flag works before the memories verb; a verb flag there is a usage error', () => {
    expect(parse(['memories', '--instance', 'Sandbox', 'ls']).entry.name).toBe('memories ls');
    expect(() => parse(['memories', '--character', 'Lorian', 'ls'])).toThrow(usage('FLAG_POSITION'));
  });

  it.each([
    [['chats', 'ls', '--limt', '3']],
    [['db', 'optimize', '--wirte']],
    [['logs', '--grpe', 'x']],
    [['logs', '--after', 'today']], // (--since is a logs flag since Phase 6)
    [['maintenance', 'status', '--jsno']],
  ])('an unknown flag is a usage error (#491, #496): %j', (argv) => {
    expect(() => parse(argv)).toThrow(usage('UNKNOWN_FLAG'));
  });

  it('--json under a db verb is a boolean and does not take the next word (#491)', () => {
    const parsed = parse(['db', 'find', 'character', '--json', 'Lorian']);
    // --json is a global flag since Phase 3 (the envelope).
    expect(parsed.globals).toEqual({ json: true });
    expect(parsed.args).toEqual(['character', 'Lorian']);
  });

  it.each([
    [['logs', '--json']],
    [['instances', 'show', 'Sandbox', '--json']],
    [['themes', 'list', '--json']],
  ])('--json is global: every command takes it (Phase 3, the envelope): %j', (argv) => {
    expect(parse(argv).globals.json).toBe(true);
  });

  // Phase 4 (S4.P4) moved these to the table's "After" column. The old
  // spellings ran as hidden aliases through 4.19 and stopped in 4.20.0.
  it('docs docker-mounts takes --format args; --format json (once --json) is a bad value', () => {
    expect(parse(['docs', 'docker-mounts', '--format', 'args']).flags).toEqual({ format: 'args' });
    expect(parse(['docs', 'docker-mounts', '--json']).globals.json).toBe(true);
    expect(() => parse(['docs', 'docker-mounts', '--format', 'json'])).toThrow(usage('BAD_VALUE'));
  });

  it('-y and --yes are --write, on every command that writes', () => {
    expect(parse(['instances', 'restore-key', 'Sandbox', '-y']).flags).toEqual({ write: true });
    expect(parse(['instances', 'restore-key', 'Sandbox', '--yes']).flags).toEqual({ write: true });
    expect(parse(['db', 'optimize', '-y']).flags).toEqual({ write: true });
    expect(parse(['stores', 'delete', 'Notes', 'a.md', '--yes']).flags).toEqual({ write: true });
  });

  it.each([
    [['db', 'tables', '--database', 'logs'], 'db tables', { database: 'logs' }],
    [['db', 'tables', '--database', 'mounts'], 'db tables', { database: 'mounts' }],
    [['db', 'sql', 'SELECT 1', '--database', 'logs'], 'db sql', { database: 'logs' }],
    [['db', 'tables'], 'db tables', {}],
    [['db', 'repl'], 'db repl', {}],
    [['lock', 'status'], 'lock status', {}],
    [['lock', 'clean'], 'lock clean', {}],
    [['lock', 'override', '--write'], 'lock override', { write: true }],
  ])('raw db\'s flags are commands: %j runs %s', (argv, name, flags) => {
    const parsed = parse(argv);
    expect(parsed.entry.name).toBe(name);
    expect(parsed.flags).toEqual(flags);
  });

  it('db count takes its table, even one named like a verb (#492)', () => {
    const parsed = parse(['db', 'count', 'memories']);
    expect(parsed.entry.name).toBe('db count');
    expect(parsed.args).toEqual(['memories']);
  });

  // The spellings of 4.16, hidden aliases from 4.17 through 4.19, are gone.
  it.each([
    [['db', 'SELECT 1'], 'UNKNOWN_COMMAND'],
    // --write is still a flag of the commands under db, so it is misplaced, not unknown.
    [['db', '--write', 'UPDATE t SET a = 1'], 'FLAG_POSITION'],
    [['db', '--tables'], 'UNKNOWN_FLAG'],
    [['db', '--count', 'memories'], 'UNKNOWN_FLAG'],
    [['db', '--repl'], 'UNKNOWN_FLAG'],
    [['db', '--lock-status'], 'UNKNOWN_FLAG'],
    [['db', '--lock-clean'], 'UNKNOWN_FLAG'],
    [['db', '--lock-override'], 'UNKNOWN_FLAG'],
    [['db', 'tables', '--llm-logs'], 'UNKNOWN_FLAG'],
    [['db', 'sql', 'SELECT 1', '--mount-points'], 'UNKNOWN_FLAG'],
    [['db', 'chats'], 'UNKNOWN_COMMAND'],
    [['db', 'characters'], 'UNKNOWN_COMMAND'],
    [['db', 'characters', 'archive', 'Lorian', '--write'], 'UNKNOWN_COMMAND'],
    [['sync', 'Lore', '/tmp/lore'], 'UNKNOWN_COMMAND'],
    [['memory-diff', 'c1'], 'UNKNOWN_COMMAND'],
    [['recall-replay', 'c1'], 'UNKNOWN_COMMAND'],
    [['anchor-probe', 'k1'], 'UNKNOWN_COMMAND'],
  ])('the old spelling %j is a usage error (%s)', (argv, code) => {
    expect(() => parse(argv)).toThrow(usage(code));
  });

  it('a mistyped db verb still gets the nearest one', () => {
    expect(() => parse(['db', 'shcema'])).toThrow(/Did you mean "schema"\?/);
  });

  it('bare db is its help', () => {
    const parsed = parse(['db']);
    expect(parsed.help).toBe(true);
    expect(parsed.helpPath).toEqual(['db']);
  });

  it.each(['--since', '--until'])('memories %s goes through the time parser; an unreadable value exits 2 (#497)', (flag) => {
    expect(parse(['memories', 'ls', flag, 'yesterday']).flags[flag.slice(2)]).toBe('yesterday');
    expect(() => parse(['memories', 'ls', flag, 'last tuesday'])).toThrow(usage('BAD_VALUE'));
  });

  it('-o is --open under start and --output under themes export, and is not global', () => {
    expect(parse(['start', '-o']).flags).toEqual({ open: true });
    expect(parse(['-o']).flags).toEqual({ open: true });
    expect(parse(['themes', 'export', 'my-theme', '-o', 'out.qtap-theme']).flags).toEqual({ output: 'out.qtap-theme' });
    expect(() => parse(['logs', '-o'])).toThrow(usage('UNKNOWN_FLAG'));
  });
});

describe('the rules', () => {
  it('--flag=value and --flag value are the same', () => {
    expect(parse(['chats', 'ls', '--limit=4']).flags).toEqual(parse(['chats', 'ls', '--limit', '4']).flags);
    expect(parse(['db', 'schema', '--instance=Sandbox']).globals).toEqual({ instance: 'Sandbox' });
  });

  it('a boolean given a value is a usage error', () => {
    expect(() => parse(['chats', 'ls', '--json=yes'])).toThrow(usage('BAD_VALUE'));
  });

  it('a value flag at the end of the line is a usage error', () => {
    expect(() => parse(['chats', 'ls', '--limit'])).toThrow(usage('MISSING_VALUE'));
    expect(() => parse(['chats', 'ls', '--character', '--json'])).toThrow(usage('MISSING_VALUE'));
  });

  it('short flags do not cluster', () => {
    expect(() => parse(['memories', 'grep', 'x', '-lI'])).toThrow(usage('UNKNOWN_FLAG'));
  });

  it('-- ends the flags, so an argument may start with a dash', () => {
    const parsed = parse(['memories', 'grep', '--', '-i']);
    expect(parsed.args).toEqual(['-i']);
    expect(parsed.globals).toEqual({});
    expect(parse(['docs', 'grep', '--', '--json']).args).toEqual(['--json']);
  });

  it('a command flag before its command words names the command it belongs to', () => {
    // --json is global since Phase 3, so these use command flags.
    expect(() => parse(['docs', '--names-only', 'list'])).toThrow(/--names-only belongs to "quilltap stores list"/);
    expect(() => parse(['db', '--database', 'logs', 'tables'])).toThrow(usage('FLAG_POSITION'));
    expect(() => parse(['instances', '--names-only'])).toThrow(/belongs to "quilltap instances list"/);
  });

  it('a bare word that is no command at the top level is a usage error; it does not start the server', () => {
    // (`chats` is a namespace since Phase 6; `chat` is still no command.)
    expect(() => parse(['chat'])).toThrow(usage('UNKNOWN_COMMAND'));
    expect(() => parse(['Sandbox'])).toThrow(usage('UNKNOWN_COMMAND'));
  });

  it('bare quilltap is start, with start\'s flags', () => {
    expect(parse([]).entry.name).toBe('start');
    expect(parse(['--update', '-p', '8080']).flags).toEqual({ update: true });
    expect(() => parse(['--host', '0.0.0.0', 'db', 'schema'])).toThrow(usage('FLAG_POSITION'));
  });

  it('a word a command does not take is a usage error', () => {
    expect(() => parse(['memories', 'ls', 'Sandbox'])).toThrow(usage('UNEXPECTED_ARGUMENT'));
    expect(() => parse(['stores', 'sync', 'Lore', '/a', '/b'])).toThrow(usage('UNEXPECTED_ARGUMENT'));
  });

  it('a command\'s aliases reach it', () => {
    // `docs` is the permanent second name of `stores` (Phase 4).
    expect(parse(['docs', 'dir', 'Notes']).entry.name).toBe('stores ls');
    expect(parse(['instances', 'rm', 'Novel']).entry.name).toBe('instances remove');
  });

  it('a value is checked against its type', () => {
    expect(() => parse(['docs', 'grep', 'x', '--semantic', '--threshold', '2'])).toThrow(usage('BAD_VALUE'));
    expect(() => parse(['dev', 'recall-replay', 'C', '--limit', '101'])).toThrow(usage('BAD_VALUE'));
    expect(() => parse(['dev', 'memory-diff', 'C', '--concurrency', 'many'])).toThrow(usage('BAD_VALUE'));
    expect(parse(['dev', 'recall-replay', 'C', '--turn', '3']).flags).toEqual({ turn: '3' });
  });
});

describe('the nearest match', () => {
  it.each([
    [['docs', 'lss'], /Did you mean "ls"\?/],
    [['memoreis', 'ls'], /Did you mean "memories"\?/],
    [['chats', 'ls', '--limt', '3'], /Did you mean --limit\?/],
    [['themes', 'registr', 'list'], /Did you mean "registry"\?/],
  ])('%j', (argv, message) => {
    expect(() => parse(argv)).toThrow(message);
  });

  it('lists the commands there are when nothing is near', () => {
    let error;
    try { parse(['maintenance', 'zzzzzz']); } catch (err) { error = err; }
    expect(error.code).toBe('UNKNOWN_COMMAND');
    expect(error.hint).toMatch(/status, run/);
  });
});

describe('help and version', () => {
  it.each([
    [['help', 'docs', 'grep']],
    [['docs', 'grep', '--help']],
    [['docs', 'grep', '-h']],
    [['-h', 'docs', 'grep']],
    [['docs', 'grep', 'x', '--bogus', '--help']],
  ])('%j asks for the help of docs grep', (argv) => {
    const parsed = parse(argv);
    if (parsed.entry.name === 'help') {
      expect(parsed.args).toEqual(['docs', 'grep']);
    } else {
      expect(parsed.help).toBe(true);
      // `docs` is `stores` (Phase 4): the help path is the command's own.
      expect(parsed.helpPath).toEqual(['stores', 'grep']);
    }
  });

  it('a command that only groups others shows its help', () => {
    expect(parse(['memories'])).toMatchObject({ help: true, helpPath: ['memories'] });
    expect(parse(['themes', 'registry'])).toMatchObject({ help: true, helpPath: ['themes', 'registry'] });
  });

  it('-v anywhere is the version', () => {
    expect(parse(['-v']).version).toBe(true);
    expect(parse(['db', '--version']).version).toBe(true);
  });
});
