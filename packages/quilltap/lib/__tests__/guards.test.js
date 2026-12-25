/**
 * The effect classes and their guards (spec 4.17 CLI surface, §5.5), for
 * every command the catalogue holds.
 *
 * The inventory below is the table of what each command may change: its
 * class (read, write, destructive), what raises it, and whether it needs
 * --write. The catalogue must match it, so a command cannot gain or lose a
 * guard without this table changing with it. Then, with every command module
 * replaced by a stand-in:
 *
 *   - --read-only and QUILLTAP_READONLY refuse every line that writes
 *     (READ_ONLY, exit 2) before its module is even loaded, and let every
 *     read through;
 *   - a guarded line without --write changes nothing and exits 2
 *     (WRITE_REQUIRED, the preview in error.details); with --dry-run it exits
 *     0 with the preview marked dryRun; --write, -y and --yes apply it; on a
 *     terminal "Apply? [y/N]" decides; --write with --dry-run is refused;
 *   - a guarded command whose handler never asks the guard fails;
 *   - --no-input (on by itself when stdin is not a terminal) refuses
 *     `db repl` and any question.
 *
 * What the real commands preview and leave untouched is driven through the
 * binary in __tests__/integration/packages/quilltap/guards.integration.test.js.
 */

'use strict';

const { loadCatalogue } = require('../cli/catalogue');

const { entries } = loadCatalogue();
const RUNNABLE = entries.filter((e) => e.handler);

/**
 * Every command: [class, raises, guard]. guard: true needs --write; false
 * never does; a flag name needs it when that flag is given; 'dynamic' learns
 * its class from its input (`db sql`) and guards itself.
 */
const INVENTORY = {
  start: ['write', {}, false],
  status: ['read', {}, false],
  doctor: ['read', {}, false],
  help: ['read', {}, false],
  commands: ['read', {}, false],
  mcp: ['read', {}, false],
  instances: ['read', {}, false],
  'instances list': ['read', {}, false],
  'instances show': ['read', {}, false],
  'instances path': ['read', {}, false],
  'instances add': ['write', {}, false],
  'instances remove': ['write', {}, false],
  'instances set-passphrase': ['write', {}, false],
  'instances default': ['read', { clear: 'write', '<name>': 'write' }, false],
  'instances rename': ['write', {}, false],
  'instances restore-key': ['destructive', {}, true],
  logs: ['read', {}, false],
  'migrations status': ['read', {}, false],
  'migrations pending': ['read', {}, false],
  'migrations run': ['read', {}, false],
  'maintenance status': ['read', {}, false],
  'maintenance run': ['destructive', {}, true],
  'maintenance relink-from-backup': ['write', {}, true],
  'file-verify': ['read', {}, false],
  completion: ['read', {}, false],
  'dev memory-diff': ['write', {}, false],
  'dev recall-replay': ['read', {}, false],
  'dev anchor-probe': ['read', {}, false],
  'db sql': ['destructive', {}, 'dynamic'],
  'db tables': ['read', {}, false],
  'db count': ['read', {}, false],
  'db repl': ['read', { write: 'destructive' }, false],
  'db schema': ['read', {}, false],
  'db find': ['read', {}, false],
  'db messages': ['read', {}, false],
  'db logs': ['read', {}, false],
  'db message': ['read', {}, false],
  'db log': ['read', {}, false],
  'db memories': ['read', {}, false],
  'db optimize': ['destructive', {}, true],
  'db backup': ['write', {}, false],
  'db backups': ['read', {}, false],
  'db integrity': ['read', {}, false],
  'lock status': ['read', {}, false],
  'lock clean': ['write', {}, false],
  'lock override': ['destructive', {}, true],
  'chats ls': ['read', {}, false],
  'chats show': ['read', {}, false],
  'chats grep': ['read', {}, false],
  'chats export': ['read', { out: 'write' }, false],
  'characters ls': ['read', {}, false],
  'characters show': ['read', {}, false],
  'characters status': ['read', {}, false],
  'characters archives': ['read', {}, false],
  'characters archive': ['write', {}, true],
  'characters rehydrate': ['write', {}, true],
  'characters export': ['write', {}, false],
  'stores list': ['read', {}, false],
  'stores show': ['read', {}, false],
  'stores files': ['read', {}, false],
  'stores ls': ['read', {}, false],
  'stores tree': ['read', {}, false],
  'stores read': ['read', {}, false],
  'stores export': ['write', {}, false],
  'stores find': ['read', {}, false],
  'stores which': ['read', {}, false],
  'stores grep': ['read', {}, false],
  'stores status': ['read', {}, false],
  'stores docker-mounts': ['read', {}, false],
  'stores scan': ['write', {}, false],
  'stores reindex': ['write', {}, false],
  'stores embed': ['write', {}, false],
  'stores write': ['write', { force: 'destructive' }, 'force'],
  'stores delete': ['destructive', {}, true],
  'stores mkdir': ['write', {}, false],
  'stores move': ['write', {}, false],
  'stores copy': ['write', { force: 'destructive' }, 'force'],
  'stores link': ['write', {}, false],
  'stores rmdir': ['destructive', {}, true],
  'stores mvdir': ['write', {}, false],
  'stores sync': ['write', {}, false],
  'memories ls': ['read', {}, false],
  'memories find': ['read', {}, false],
  'memories grep': ['read', {}, false],
  'memories show': ['read', {}, false],
  'memories tree': ['read', {}, false],
  'memories status': ['read', {}, false],
  'memories validate': ['read', { repair: 'write' }, 'repair'],
  'memories keystone': ['write', {}, true],
  'memories maintain': ['write', {}, false],
  'settings get': ['read', {}, false],
  'settings set': ['write', {}, false],
  'jobs ls': ['read', {}, false],
  'jobs show': ['read', {}, false],
  'jobs retry': ['write', {}, false],
  'profiles ls': ['read', {}, false],
  'profiles test': ['read', {}, false],
  'themes list': ['read', {}, false],
  'themes install': ['write', {}, false],
  'themes uninstall': ['write', {}, false],
  'themes validate': ['read', {}, false],
  'themes export': ['write', {}, false],
  'themes create': ['write', {}, false],
  'themes search': ['read', {}, false],
  'themes update': ['write', {}, false],
  'themes registry list': ['read', {}, false],
  'themes registry add': ['write', {}, false],
  'themes registry remove': ['write', {}, false],
  'themes registry refresh': ['write', {}, false],
  'themes registry keygen': ['write', {}, false],
  'themes registry sign': ['write', {}, false],
  'plugins create': ['write', {}, false],
  'plugins validate': ['read', {}, false],
  'plugins link': ['write', { force: 'destructive' }, 'force'],
  'plugins unlink': ['write', {}, false],
  'plugins ls': ['read', {}, false],
  'plugins check': ['read', {}, false],
  'plugins upgrade': ['write', {}, true],
};

// ---------- the stand-ins ----------

/** How the stand-in handlers behave in the current test. */
let behaviour = 'plain';
const calls = [];
const applied = [];
const loaded = [];

function standIn(mod, name) {
  return async (input, ctx) => {
    calls.push(`${mod}.${name}`);
    if (behaviour === 'guard') {
      const preview = { would: name };
      if (!(await ctx.confirmWrite(preview))) return ctx.dryRun(preview);
      applied.push(ctx.command);
      return { applied: ctx.command };
    }
    if (behaviour === 'ask') {
      await require('../cli/input').askLine('Name? ');
      return {};
    }
    return {};
  };
}

const MODULES = [...new Set(RUNNABLE.map((e) => e.handler[0]))].filter((m) => m !== 'cli/help');
for (const mod of MODULES) {
  jest.doMock(`../${mod}`, () => {
    loaded.push(mod);
    return { handlers: new Proxy({}, { get: (_, name) => (typeof name === 'string' ? standIn(mod, name) : undefined) }) };
  });
}
jest.doMock('../native-modules', () => ({
  ...jest.requireActual('../native-modules'),
  ensureDatabaseNativeModule: () => {},
}));

/** Whether the terminal's "Apply? [y/N]" is answered yes; null when it must not be asked. */
let terminalAnswer = null;
jest.doMock('../cli/input', () => {
  const actual = jest.requireActual('../cli/input');
  return {
    ...actual,
    askYesNo: jest.fn(async () => {
      if (terminalAnswer === null) throw new Error('asked a question that must not be asked');
      return terminalAnswer;
    }),
  };
});

const { runLine, parse } = require('./helpers/invoke');
const { effectOf, isGuarded } = require('../cli/effects');

beforeEach(() => {
  behaviour = 'plain';
  terminalAnswer = null;
  calls.length = 0;
  applied.length = 0;
  loaded.length = 0;
  delete process.env.QUILLTAP_READONLY;
});

afterAll(() => {
  delete process.env.QUILLTAP_READONLY;
});

/** A runnable line for `entry`: its words, then 'x' for each required argument. */
function lineFor(entry, extra = []) {
  const args = (entry.args || []).filter((a) => a.required).map(() => 'x');
  return [...entry.name.split(' '), ...args, ...extra];
}

/** The flags (and '<arg>' arguments) that raise `entry` to `cls`, as a line. */
function raisedLine(entry, cls) {
  const extra = [];
  const args = (entry.args || []).filter((a) => a.required).map(() => 'x');
  for (const [key, c] of Object.entries(entry.raises || {})) {
    if (c !== cls) continue;
    if (key.startsWith('<')) {
      const name = key.slice(1, -1);
      const i = entry.args.findIndex((a) => a.name === name);
      while (args.length < i) args.push('x');
      args[i] = 'x';
    } else {
      extra.push(`--${key}`);
      // A flag that takes a value (`chats export --out <file>`) gets one.
      const flag = (entry.flags || []).find((f) => f.name === key);
      if (flag && flag.type !== 'boolean') extra.push('x');
    }
    break;
  }
  return [...entry.name.split(' '), ...args, ...extra];
}

const byClass = (cls) => RUNNABLE.filter((e) => e.effect === cls && !e.dynamicEffect);
const raisable = RUNNABLE.filter((e) => e.effect === 'read' && Object.keys(e.raises || {}).length);

// ---------- the inventory ----------

describe('the inventory matches the catalogue', () => {
  it('lists every runnable command, and only those', () => {
    expect(Object.keys(INVENTORY).sort()).toEqual(RUNNABLE.map((e) => e.name).sort());
  });

  it.each(RUNNABLE.map((e) => [e.name, e]))('%s', (name, entry) => {
    const [cls, raises, guard] = INVENTORY[name];
    expect({ effect: entry.effect, raises: entry.raises }).toEqual({ effect: cls, raises });
    const bare = { args: [], flags: {} };
    if (guard === 'dynamic') {
      expect(entry.dynamicEffect).toBe(true);
    } else if (typeof guard === 'string') {
      expect(isGuarded(entry, bare)).toBe(false);
      expect(isGuarded(entry, { args: [], flags: { [guard]: true } })).toBe(true);
    } else {
      expect(isGuarded(entry, bare)).toBe(guard);
    }
  });

  it('every command that can need --write takes --write, -y, --yes and --dry-run', () => {
    for (const [name, [, , guard]] of Object.entries(INVENTORY)) {
      if (guard === false) continue;
      const entry = RUNNABLE.find((e) => e.name === name);
      const write = entry.flags.find((f) => f.name === 'write');
      expect({ name, short: write && write.short, aliases: write && write.aliases }).toEqual({ name, short: 'y', aliases: ['yes'] });
      expect(entry.flags.some((f) => f.name === 'dry-run')).toBe(true);
    }
  });

  it('where only a flag turns the guard on, --write does not claim a preview without that flag', () => {
    for (const [name, flag] of [['stores write', 'force'], ['stores copy', 'force'], ['plugins link', 'force'], ['memories validate', 'repair']]) {
      const { summary } = RUNNABLE.find((e) => e.name === name).flags.find((f) => f.name === 'write');
      expect({ name, summary }).toEqual({ name, summary: expect.stringContaining(`with --${flag} and no --write the command previews`) });
      expect(summary).toContain(`Without --${flag} no confirmation is needed`);
      expect(summary).not.toContain('Without it the command previews');
    }
  });

  it('the §5.5 destructive list is exactly the destructive commands (and the raised forms)', () => {
    const destructive = RUNNABLE.filter((e) => e.effect === 'destructive').map((e) => e.name).sort();
    expect(destructive).toEqual([
      'db optimize', 'db sql', 'instances restore-key', 'lock override', 'maintenance run', 'stores delete', 'stores rmdir',
    ]);
    const raisedToDestructive = RUNNABLE
      .filter((e) => Object.values(e.raises || {}).includes('destructive'))
      .map((e) => `${e.name} ${Object.entries(e.raises).find(([, c]) => c === 'destructive')[0]}`)
      .sort();
    expect(raisedToDestructive).toEqual(['db repl write', 'plugins link force', 'stores copy force', 'stores write force']);
  });

  it('the guarded writes are the §5.5 four, plugins upgrade and maintenance relink-from-backup', () => {
    // `plugins upgrade` (plugin contract spec, Phase 10) installs plugin code
    // from npm into the server, and `maintenance relink-from-backup` rewrites
    // stored references, so they preview and ask like the four.
    const kept = RUNNABLE.filter((e) => e.writeGuard).map((e) => e.name).sort();
    expect(kept).toEqual([
      'characters archive', 'characters rehydrate', 'maintenance relink-from-backup', 'memories keystone', 'memories validate', 'plugins upgrade',
    ]);
  });
});

// ---------- --read-only ----------

describe('--read-only refuses every write, before the command is loaded', () => {
  const writers = [...byClass('write'), ...byClass('destructive')];

  it.each(writers.map((e) => [e.name, e]))('%s --read-only', async (_name, entry) => {
    const r = await runLine([...lineFor(entry), '--read-only', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('READ_ONLY');
    expect(calls).toEqual([]);
  });

  it.each(writers.map((e) => [e.name, e]))('%s with QUILLTAP_READONLY=1', async (_name, entry) => {
    process.env.QUILLTAP_READONLY = '1';
    const r = await runLine([...lineFor(entry), '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('READ_ONLY');
    expect(calls).toEqual([]);
  });

  it.each(raisable.map((e) => [e.name, e]))('%s raised to write is refused; its read form runs', async (_name, entry) => {
    const r = await runLine([...raisedLine(entry, Object.values(entry.raises)[0]), '--read-only', '--json']);
    expect(r.json.error.code).toBe('READ_ONLY');
    expect(calls).toEqual([]);
    // The read form is not refused for writing (`db repl` still needs a
    // terminal, which a test's stdin is not).
    const ok = await runLine([...lineFor(entry), '--read-only']);
    expect(ok.stderr).not.toMatch(/read-only/);
  });

  it.each(['stores write', 'stores copy'])('%s --force is refused as destructive', async (name) => {
    const entry = RUNNABLE.find((e) => e.name === name);
    const r = await runLine([...lineFor(entry), '--force', '--read-only']);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('removes or overwrites data');
    expect(calls).toEqual([]);
  });

  it('wins over --write', async () => {
    const r = await runLine(['lock', 'override', '--write', '--read-only', '--json']);
    expect(r.json.error.code).toBe('READ_ONLY');
    expect(calls).toEqual([]);
  });

  it.each(byClass('read').map((e) => [e.name, e]))('lets the read %s run', async (_name, entry) => {
    const r = await runLine([...lineFor(entry), '--read-only', '--json']);
    expect(r.json && r.json.error ? r.json.error.code : null).not.toBe('READ_ONLY');
  });

  it('QUILLTAP_READONLY=0 is off', async () => {
    process.env.QUILLTAP_READONLY = '0';
    const r = await runLine(['stores', 'mkdir', 'Notes', 'a', '--json']);
    expect(r.code).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('effectOf: --read-only judges the line, not the command name', () => {
    const repl = RUNNABLE.find((e) => e.name === 'db repl');
    expect(effectOf(repl, { args: [], flags: {} })).toBe('read');
    expect(effectOf(repl, { args: [], flags: { write: true } })).toBe('destructive');
    const def = RUNNABLE.find((e) => e.name === 'instances default');
    expect(effectOf(def, { args: [], flags: {} })).toBe('read');
    expect(effectOf(def, { args: ['Novel'], flags: {} })).toBe('write');
    expect(effectOf(def, { args: [], flags: { clear: true } })).toBe('write');
  });
});

// ---------- the --write guard ----------

const GUARDED = Object.entries(INVENTORY)
  .filter(([, [, , guard]]) => guard !== false && guard !== 'dynamic')
  .map(([name, [, , guard]]) => {
    const entry = RUNNABLE.find((e) => e.name === name);
    return [name, [...lineFor(entry), ...(typeof guard === 'string' ? [`--${guard}`] : [])]];
  });

describe('a guarded command without --write changes nothing', () => {
  beforeEach(() => { behaviour = 'guard'; });

  it.each(GUARDED)('%s: exit 2, WRITE_REQUIRED, the preview in error.details', async (_name, line) => {
    const r = await runLine([...line, '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('WRITE_REQUIRED');
    expect(r.json.error.details).toEqual(expect.objectContaining({ would: expect.any(String) }));
    expect(applied).toEqual([]);
  });

  it.each(GUARDED)('%s: the hint gives the reason its class does', async (name, line) => {
    const r = await runLine([...line, '--json']);
    const entry = RUNNABLE.find((e) => e.name === name);
    const parsed = parse(line);
    const destructive = effectOf(entry, { args: parsed.args, flags: parsed.flags }) === 'destructive';
    expect(r.json.error.hint).toMatch(destructive ? /removes, overwrites or rewrites data/ : /^"quilltap [^"]+" changes data/);
  });

  it.each(GUARDED)('%s in text mode: Error on stderr, exit 2', async (_name, line) => {
    const r = await runLine(line);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/^Error: Nothing was changed; add --write to apply, or --dry-run to preview\./m);
    expect(applied).toEqual([]);
  });

  it.each(GUARDED)('%s --dry-run: exit 0, the preview marked dryRun', async (_name, line) => {
    const r = await runLine([...line, '--dry-run', '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data).toEqual(expect.objectContaining({ dryRun: true, would: expect.any(String) }));
    expect(applied).toEqual([]);
  });

  it.each(GUARDED.flatMap(([name, line]) => ['--write', '-y', '--yes'].map((f) => [name, f, line])))(
    '%s %s applies it',
    async (name, flag, line) => {
      const r = await runLine([...line, flag, '--json']);
      expect(r.code).toBe(0);
      expect(applied).toEqual([name]);
    },
  );

  it.each(GUARDED)('%s --write --dry-run is a usage error', async (_name, line) => {
    const r = await runLine([...line, '--write', '--dry-run', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('FLAG_CONFLICT');
    expect(calls).toEqual([]);
  });

  it('memories validate without --repair takes no --write guard', async () => {
    behaviour = 'plain';
    const r = await runLine(['memories', 'validate', '--json']);
    expect(r.code).toBe(0);
    expect(applied).toEqual([]);
  });
});

describe('on a terminal the guard asks "Apply? [y/N]"', () => {
  const saved = {};
  beforeEach(() => {
    behaviour = 'guard';
    saved.in = process.stdin.isTTY;
    saved.out = process.stdout.isTTY;
    process.stdin.isTTY = true;
    process.stdout.isTTY = true;
  });
  afterEach(() => {
    process.stdin.isTTY = saved.in;
    process.stdout.isTTY = saved.out;
  });

  it('y applies it', async () => {
    terminalAnswer = true;
    const r = await runLine(['lock', 'override']);
    expect(r.code).toBe(0);
    expect(applied).toEqual(['lock override']);
  });

  it('anything else changes nothing and exits 2', async () => {
    terminalAnswer = false;
    const r = await runLine(['lock', 'override']);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/^Error: Nothing was changed\./m);
    expect(applied).toEqual([]);
  });

  it('is not asked under --json, --no-input, or with --dry-run', async () => {
    terminalAnswer = null;
    expect((await runLine(['lock', 'override', '--json'])).code).toBe(2);
    expect((await runLine(['lock', 'override', '--no-input'])).code).toBe(2);
    expect((await runLine(['lock', 'override', '--dry-run'])).code).toBe(0);
    expect(applied).toEqual([]);
  });
});

describe('a guarded command whose handler never asks the guard fails', () => {
  it.each(GUARDED)('%s', async (_name, line) => {
    behaviour = 'plain';
    const r = await runLine([...line, '--json']);
    expect(r.code).toBe(1);
    expect(r.json.error.message).toMatch(/ran without its --write guard/);
  });

  it('an unguarded write needs no --write', async () => {
    behaviour = 'plain';
    const r = await runLine(['stores', 'mkdir', 'Notes', 'a', '--json']);
    expect(r.code).toBe(0);
  });
});

// ---------- --no-input ----------

describe('--no-input', () => {
  it('refuses db repl, which needs a person at the keyboard', async () => {
    const r = await runLine(['db', 'repl', '--no-input', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('INPUT_REQUIRED');
    expect(calls).toEqual([]);
  });

  it('is on by itself when stdin is not a terminal', async () => {
    const saved = process.stdin.isTTY;
    process.stdin.isTTY = undefined;
    try {
      const r = await runLine(['db', 'repl', '--json']);
      expect(r.json.error.code).toBe('INPUT_REQUIRED');
    } finally {
      process.stdin.isTTY = saved;
    }
  });

  it('turns a question into INPUT_REQUIRED (2)', async () => {
    behaviour = 'ask';
    const r = await runLine(['instances', 'add', '--no-input', '--json']);
    expect(r.code).toBe(2);
    expect(r.json.error.code).toBe('INPUT_REQUIRED');
  });
});
