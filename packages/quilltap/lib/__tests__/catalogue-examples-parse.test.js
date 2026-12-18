/**
 * Every command's documented examples parse, reach that command, and hand its
 * module the same arguments the pre-catalogue parsers did.
 *
 * fixtures/pre-catalogue-parse.json holds what the old parsers (bin's
 * dispatch and the twelve per-module parsers at HEAD 76df4f15e) gave each
 * command module for each catalogue example, recorded before they were
 * removed. Here the same argv goes through lib/cli/args.js and the module's
 * own option builder, and the result is put in the old shape to compare.
 *
 * Phase 4 (S4.P4) renamed commands (`docs` → `stores`, `sync` → `stores
 * sync`, `db characters` → `characters`, the diagnostics → `dev`, raw `db`'s
 * flags → `db sql|tables|count|repl` and `lock`). The recorded lines are the
 * old spellings, which ran as hidden aliases through 4.19 and stopped in
 * 4.20.0. Each recorded line is put in its current spelling (`currentArgv`)
 * before it is parsed, so the file still pins that the renamed command gets
 * what the old one received. The catalogue's own examples use the new
 * spellings.
 */

'use strict';

const path = require('path');

const { loadCatalogue } = require('../cli/catalogue');
const { parse } = require('./helpers/invoke');
const { exampleArgv } = require('./helpers/example-argv');
const FIXTURE = require('./fixtures/pre-catalogue-parse.json');

const lib = (name) => require(path.join('..', name));

/** JSON round trip, as the fixture was written: undefined and the cwd marked. */
function asRecorded(value) {
  const cwd = process.cwd();
  return JSON.parse(JSON.stringify(value, (k, v) => (v === undefined ? '__undefined__' : v === cwd ? '<cwd>' : v)));
}

/** The globals, as the old per-module parsers stored them (empty string when absent). */
function globalsOf(g) {
  return { dataDir: g.dataDir || '', instance: g.instance || '', passphrase: g.passphrase || '' };
}

const CHARACTER_VERBS = ['status', 'archives', 'archive', 'rehydrate', 'export'];
const DIAGNOSTICS = ['memory-diff', 'recall-replay', 'anchor-probe'];

/**
 * A recorded line in today's spelling: the word renames of Phase 4 and
 * Phase 6, raw `db`'s flags as the commands they became, and `migrations run
 * --dry-run` as `migrations pending`.
 */
function currentArgv(argv) {
  const [first, second, ...rest] = argv;
  if (first === 'sync') return ['stores', ...argv];
  if (DIAGNOSTICS.includes(first)) return ['dev', ...argv];
  if (first === 'migrations' && second === 'run') return ['migrations', 'pending', ...rest.filter((w) => w !== '--dry-run')];
  if (first !== 'db') return argv;
  if (second === 'chats') return ['chats', 'ls', ...rest];
  if (second === 'characters') return ['characters', ...(CHARACTER_VERBS.includes(rest[0]) ? [] : ['status']), ...rest];
  if (second === '--tables') return ['db', 'tables', ...rest];
  if (second === '--count') return ['db', 'count', ...rest];
  if (second === '--repl') return ['db', 'repl', ...rest];
  if (second === '--lock-status') return ['lock', 'status', ...rest];
  if (second === '--write') return ['db', 'sql', rest[0], '--write', ...rest.slice(1)];
  // Anything else after `db` that is no verb of it was the SQL.
  return loadCatalogue().nodes.has(`db ${second}`) ? argv : ['db', 'sql', second, ...rest];
}

/** What the new parser hands a command, in the shape the old parsers gave it. */
/** The old namespace and words of a command Phase 4 renamed. */
function oldPath(parsed, argv) {
  const [ns, ...rest] = parsed.path.length ? parsed.path : ['start'];
  if (ns === 'stores') return rest[0] === 'sync' ? ['sync'] : ['docs', ...rest];
  if (ns === 'dev') return rest;
  if (ns === 'characters') {
    // `db characters` alone ran status; the sub word was the verb's first word.
    const sub = argv[argv.indexOf('characters') + 1];
    return ['db', 'characters', ...(rest[0] === 'status' && sub !== 'status' ? [] : rest)];
  }
  if (ns === 'lock' || (ns === 'db' && ['sql', 'tables', 'count', 'repl'].includes(rest[0]))) return ['db'];
  // Phase 6 (S4.P6): `db chats` became `chats ls`.
  if (ns === 'chats' && rest[0] === 'ls' && argv.includes('db')) return ['db', 'chats'];
  return [ns, ...rest];
}

/** Raw `db`'s old options, from the command a raw-db line became. */
function legacyDbOptions(parsed) {
  const f = parsed.flags;
  const name = parsed.entry.name;
  return {
    useLlmLogs: f.database === 'logs',
    useMountPoints: f.database === 'mounts',
    showTables: name === 'db tables',
    countTable: name === 'db count' ? parsed.args[0] : '',
    repl: name === 'db repl',
    // `db --lock-override` became `lock override --write`; it never wrote.
    writable: Boolean(f.write) && name !== 'lock override',
    sql: name === 'db sql' ? parsed.args[0] : '',
    lockStatus: name === 'lock status',
    lockClean: name === 'lock clean',
    lockOverride: name === 'lock override',
  };
}

function inOldShape(parsed, argv) {
  const [ns, ...rest] = oldPath(parsed, argv);
  const g = parsed.globals;
  const input = { args: parsed.args, flags: parsed.flags, globals: g };
  switch (ns) {
    case 'start':
      return {
        ns,
        opts: { ...lib('start-command').options(input, g), dataDir: g.dataDir || '', instance: g.instance || '', help: false, version: false },
      };
    case 'db': {
      const globals = { dataDir: g.dataDir || '', passphrase: g.passphrase || '', instance: g.instance || '', port: g.port };
      if (rest.length === 0) {
        return { ns, verb: null, globals, legacy: { ...legacyDbOptions(parsed), showHelp: false, asJson: Boolean(g.json) } };
      }
      // `db characters <sub> …` reached one verb, with the sub as its first
      // word. --write and --dry-run are class flags now; the old verbs read
      // --write themselves.
      return { ns, verb: rest[0], globals, flags: parsed.flags, positional: [...rest.slice(1), ...parsed.args] };
    }
    case 'docs':
      return {
        ns,
        flags: { ...globalsOf(g), port: g.port, help: false, ...lib('docs-commands').options(input) },
        positional: [rest[0], ...parsed.args],
      };
    case 'sync':
      return { ns, flags: { ...globalsOf(g), port: g.port, help: false, ...lib('sync-command').options(input) }, positional: parsed.args };
    case 'memories':
      return {
        ns,
        flags: { ...globalsOf(g), port: g.port, help: false, ...lib('memories-commands').options(input) },
        positional: [rest[0], ...parsed.args],
      };
    case 'logs':
      return { ns, flags: { ...globalsOf(g), help: false, ...lib('logs-commands').options(input) } };
    case 'migrations':
      return { ns, flags: { ...globalsOf(g), help: false, json: Boolean(parsed.flags.json), dryRun: Boolean(parsed.flags['dry-run']) }, positional: [rest[0]] };
    case 'maintenance':
      return { ns, flags: { ...globalsOf(g), help: false, json: Boolean(parsed.flags.json) }, positional: [rest[0]] };
    case 'file-verify': {
      const { passphrase, ...gl } = globalsOf(g);
      void passphrase;
      return { ns, flags: { ...gl, help: false, ...lib('file-verify-commands').options(input) } };
    }
    case 'memory-diff':
      return { ns, flags: { ...globalsOf(g), port: g.port, help: false, ...lib('memory-diff-command').options(input) }, positional: parsed.args };
    case 'recall-replay':
    case 'anchor-probe': {
      const { passphrase, ...gl } = globalsOf(g);
      void passphrase;
      const mod = ns === 'recall-replay' ? 'recall-replay-command' : 'anchor-probe-command';
      return { ns, flags: { ...gl, port: g.port, help: false, ...lib(mod).options(input) }, positional: parsed.args };
    }
    case 'instances': {
      const verb = rest[0] || 'list';
      const f = parsed.flags;
      switch (verb) {
        case 'list': return { ns, verb, namesOnly: Boolean(f['names-only']), json: Boolean(f.json) };
        case 'show': return { ns, verb, name: parsed.args[0] };
        case 'path': return { ns, verb };
        case 'default': return { ns, verb, json: Boolean(f.json), args: f.clear ? ['--clear', ...parsed.args] : parsed.args };
        case 'restore-key': {
          // -y/--yes are --write now, and --force no longer changes anything
          // (the guard decides); the old options, from the new ones.
          const { write, ...opts } = lib('instances-commands').restoreKeyOptions(input, g);
          return { ns, verb, opts: { ...opts, force: Boolean(parsed.flags.force), yes: write } };
        }
        default: return { ns, verb, args: parsed.args };
      }
    }
    case 'themes': {
      const out = {
        ns,
        dataDirOverride: g.dataDir || '',
        instanceName: g.instance || '',
        outputPath: rest[0] === 'export' ? (parsed.flags.output || '') : '',
        command: rest[0],
        positional: parsed.args,
      };
      if (rest[0] === 'registry') {
        // The registry verbs got their words and flags from `registry`, which
        // re-read what the themes parser left (flags included); that
        // intermediate list is not compared.
        delete out.positional;
        const options = {};
        for (const k of ['key', 'name', 'output']) if (parsed.flags[k] !== undefined) options[k] = parsed.flags[k];
        out.registry = { subcommand: rest[1], positional: parsed.args, options };
      }
      return out;
    }
    case 'completion':
      return { ns, shell: parsed.args[0] };
    default:
      throw new Error(`no old shape for ${ns}`);
  }
}

/**
 * Where the old parsers and the new one differ on purpose, with the reason.
 * Each is applied to the recorded old value before comparing.
 */
const KNOWN_DIFFERENCES = {
  // `migrations run --dry-run` became `migrations pending` (Phase 4), which
  // takes no --dry-run.
  'quilltap migrations run --dry-run --json --instance Sandbox': (old) => ({
    ...old,
    flags: { ...old.flags, dryRun: false },
    positional: ['pending'],
  }),
  // The old docs dispatcher saw the alias as typed; both reached handleLs.
  'quilltap docs dir Notes today.md --json --instance Sandbox': (old) => ({ ...old, positional: ['ls', ...old.positional.slice(1)] }),
  // The themes parser took -o/--output for itself, so `registry keygen
  // --output <dir>` never reached the key generator (a bug the per-command
  // flags fix).
  'quilltap themes registry keygen --output ./keys': (old) => ({
    ...old,
    outputPath: '',
    registry: { ...old.registry, options: { output: './keys' } },
  }),
};

/**
 * Phase 3 (S4.P3) moved --json and --full to the global flags (the envelope
 * is the dispatcher's), and made the commands that took --limit into lists
 * (--limit/--offset/--all, default 50). Each old field is checked against
 * where it now lives, then removed from both sides:
 *  - `json`, `asJson` (raw db) and `full` (db messages) → `parsed.globals`;
 *  - a list's `limit` (old 0 meant "the default") → the number the module
 *    now receives, its default 50 (`docs find` was 100, now 50); `offset` 0;
 *  - an unset `limit` that a namespace's shared options carried for a
 *    command that is no list → dropped.
 */
const MOVED_TO_GLOBALS = { json: 'json', asJson: 'json', full: 'full' };

function phase3(oldShape, newShape, parsed) {
  const isList = Boolean(parsed.entry && parsed.entry.list);
  const walk = (o, n) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return;
    for (const [key, value] of Object.entries(o)) {
      if (key in MOVED_TO_GLOBALS) {
        expect({ [key]: Boolean(parsed.globals[MOVED_TO_GLOBALS[key]]) }).toEqual({ [key]: Boolean(value) });
        delete o[key];
        if (n && typeof n === 'object') delete n[key];
      } else if (!isList && key === 'limit' && value === 0 && n && typeof n === 'object') {
        // The namespace's shared options carried an unset --limit for a
        // command that takes none; the module now gets nothing or the list
        // default there, which that command never reads.
        delete o.limit;
        delete n.limit;
        delete n.offset;
      } else if (isList && key === 'limit' && n && typeof n === 'object' && 'offset' in n) {
        const expected = Number(value) || 50;
        expect({ limit: Number(n.limit) }).toEqual({ limit: parsed.flags.all ? n.limit : expected });
        expect(n.offset).toBe(0);
        delete o.limit;
        delete n.limit;
        delete n.offset;
      } else if (isList && key === 'limit' && n && typeof n === 'object' && !('limit' in n)) {
        // The module reads --limit/--offset/--all itself (listBounds).
        delete o.limit;
      } else if (value && typeof value === 'object') {
        walk(value, n ? n[key] : undefined);
      }
    }
  };
  walk(oldShape, newShape);
  if (isList) {
    // A list's module may now also receive --offset (and nothing else new).
    const strip = (n) => {
      if (!n || typeof n !== 'object') return;
      if ('offset' in n && !('limit' in n)) delete n.offset;
      for (const v of Object.values(n)) strip(v);
    };
    strip(newShape);
  }
  // A module that no longer receives json/full at all.
  const dropMoved = (n) => {
    if (!n || typeof n !== 'object') return;
    for (const key of Object.keys(MOVED_TO_GLOBALS)) delete n[key];
    for (const v of Object.values(n)) dropMoved(v);
  };
  dropMoved(newShape);
}

/**
 * Where a recorded line lands now (Phase 4): its new command, by the old
 * command's name. Raw `db` lines land on the command their flag names.
 */
const RENAMED = {
  sync: 'stores sync',
  'memory-diff': 'dev memory-diff',
  'recall-replay': 'dev recall-replay',
  'anchor-probe': 'dev anchor-probe',
  'migrations run': 'migrations pending',
  'db characters': 'characters status',
  'db characters status': 'characters status',
  'db characters archives': 'characters archives',
  'db characters archive': 'characters archive',
  'db characters rehydrate': 'characters rehydrate',
  'db characters export': 'characters export',
  'db chats': 'chats ls',
};
for (const record of FIXTURE.examples) {
  if (record.command.startsWith('docs')) RENAMED[record.command] = record.command.replace(/^docs/, 'stores');
}
const RAW_DB = {
  'quilltap db "SELECT count(*) FROM characters" --instance Sandbox': 'db sql',
  'quilltap db --tables --instance Sandbox': 'db tables',
  'quilltap db --count chat_messages --instance Sandbox': 'db count',
  'quilltap db --repl --instance Sandbox': 'db repl',
  'quilltap db --write "UPDATE characters SET title = \'rival\' WHERE id = \'<id>\'" --instance Sandbox': 'db sql',
  'quilltap db --lock-status --instance Sandbox': 'lock status',
};

describe('every runnable command has an example that reaches it', () => {
  const runnable = loadCatalogue().entries.filter((e) => e.handler);
  it.each(runnable.map((e) => [e.name, e]))('%s', (name, entry) => {
    expect(entry.examples.length).toBeGreaterThan(0);
    for (const example of entry.examples) {
      const parsed = parse(exampleArgv(example));
      expect(parsed.help).toBe(false);
      expect(parsed.entry.name).toBe(name);
    }
  });
});

describe('the fixture still covers every command it recorded', () => {
  // The catalogue's examples moved to the new spellings in Phase 4; the
  // recorded lines are the old ones, and each, respelled, reaches a command.
  it('every recorded line parses to a command of the catalogue', () => {
    const { byName } = loadCatalogue();
    for (const record of FIXTURE.examples) {
      const parsed = parse(currentArgv(record.argv));
      expect(parsed.help).toBe(false);
      expect(byName.get(parsed.entry.name)).toBe(parsed.entry);
    }
  });
});

describe('a recorded old spelling no longer runs (they stopped in 4.20.0)', () => {
  const old = FIXTURE.examples.filter((r) => currentArgv(r.argv) !== r.argv && r.command !== 'migrations run');
  it('the fixture holds old spellings to check', () => {
    expect(old.length).toBeGreaterThan(0);
  });
  it.each(old.map((r) => [r.example, r]))('%s', (_example, record) => {
    expect(() => parse(record.argv)).toThrow(expect.objectContaining({ usage: true, exitCode: 2 }));
  });
});

describe('the new parser hands each module what the old ones did', () => {
  it.each(FIXTURE.examples.map((r) => [r.example, r]))('%s', (example, record) => {
    expect(exampleArgv(example)).toEqual(record.argv);
    const parsed = parse(currentArgv(record.argv));
    expect(parsed.entry.name).toBe(RAW_DB[example] || RENAMED[record.command] || record.command);
    const fix = KNOWN_DIFFERENCES[example] || ((old) => old);
    const old = JSON.parse(JSON.stringify(record.old));
    if (old.ns === 'themes' && old.command === 'registry') delete old.positional;
    const now = asRecorded(inOldShape(parsed, record.argv));
    const expected = fix(old);
    phase3(expected, now, parsed);
    expect(now).toEqual(expected);
  });
});
