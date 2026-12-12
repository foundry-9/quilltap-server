'use strict';

/**
 * The old spellings of 4.16, kept as hidden aliases through 4.18.x and
 * removed in 4.19.0 (spec 4.17 CLI surface, §5.7). The parser
 * (`lib/cli/args.js`) calls `resolveAliases` on every line it reads, so an old
 * spelling runs its new command, with that command's guards; the dispatcher
 * prints the notice: `"<old>" is now "<new>"` on stderr, a DEPRECATED_ALIAS
 * warning under --json, nothing under --quiet.
 *
 * Two kinds:
 *  - a word spelling (`sync`, `memory-diff`, `db characters archive`) is a
 *    hidden node of the command tree, built by the catalogue from its
 *    target's `aliases: [{ spelling, inject }]`; it runs the target with the
 *    `inject` flags set (`db --lock-override` → `lock override --write`).
 *  - a flag spelling (`db "<SQL>"`, `db --tables`, `db --count T`, `db --repl`,
 *    the `db --lock-*` flags, `--llm-logs`/`--mount-points`,
 *    `migrations run --dry-run`, `--format json`) is turned into its new
 *    command by one function below, keyed by the entry that reads it.
 */

const { CliUsageError } = require('./errors');
const { nearest } = require('./nearest');

/** Single words that are SQL on their own; anything with a space is SQL too. */
const SQL_WORDS = new Set([
  'VACUUM', 'ANALYZE', 'REINDEX', 'BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SELECT', 'INSERT', 'UPDATE',
  'DELETE', 'REPLACE', 'WITH', 'CREATE', 'DROP', 'ALTER', 'PRAGMA', 'EXPLAIN', 'SAVEPOINT', 'RELEASE',
  'ATTACH', 'DETACH', 'VALUES',
]);

/** Whether a word after `db` is a SQL statement rather than a mistyped verb. */
function isSql(word) {
  const w = String(word).trim();
  return /\s/.test(w) || SQL_WORDS.has(w.replace(/;+$/, '').toUpperCase());
}

/** A notice: what was typed, what to type now. */
function notice(from, to) {
  return { from, to };
}

/** `--database` from `--llm-logs` / `--mount-points` (hidden aliases of it). */
function legacyDatabase(flags) {
  const logs = Boolean(flags['llm-logs']);
  const mounts = Boolean(flags['mount-points']);
  if (logs && mounts) {
    throw new CliUsageError('FLAG_CONFLICT', '--llm-logs and --mount-points are mutually exclusive.');
  }
  if (!logs && !mounts) return null;
  if (flags.database !== undefined) {
    throw new CliUsageError('FLAG_CONFLICT', `--${logs ? 'llm-logs' : 'mount-points'} and --database name the database twice; give --database alone.`);
  }
  return { database: logs ? 'logs' : 'mounts', spelled: logs ? '--llm-logs' : '--mount-points' };
}

function withoutLegacyDatabaseFlags(flags) {
  const rest = { ...flags };
  delete rest['llm-logs'];
  delete rest['mount-points'];
  return rest;
}

/** The parse of `entryName` run with these args and flags. */
function retarget(parsed, catalogue, entryName, { args = [], flags = {}, globals = parsed.globals } = {}) {
  const entry = catalogue.byName.get(entryName);
  if (!entry) throw new Error(`aliases: no command "${entryName}"`);
  return { ...parsed, entry, path: entry.name.split(' '), args, flags, globals };
}

const LOCK_FLAGS = [
  ['lock-status', 'lock status', {}],
  ['lock-clean', 'lock clean', {}],
  ['lock-override', 'lock override', { write: true }],
];

/**
 * `--dry-run` given to an old `db` spelling goes to the command it maps to,
 * when that command takes it; otherwise it is the usage mistake it would be
 * there. Returns the flag to pass on ({} without it) and its spelling.
 */
function passDryRun(parsed, catalogue, target) {
  if (!parsed.flags['dry-run']) return { flags: {}, spelled: '' };
  const entry = catalogue.byName.get(target);
  if (!(entry.flags || []).some((flag) => flag.name === 'dry-run')) {
    throw new CliUsageError('UNKNOWN_FLAG', `Unknown flag --dry-run for "quilltap ${target}".`, {
      hint: `Run "quilltap ${target} --help" for its flags.`,
    });
  }
  return { flags: { 'dry-run': true }, spelled: ' --dry-run' };
}

/**
 * `db` with the flags and the SQL argument of 4.16. Returns null when the
 * line asks for nothing (the help is shown).
 */
function legacyDb(parsed, catalogue) {
  const f = parsed.flags;
  const sql = parsed.args[0];
  const db = legacyDatabase(f);
  const database = db ? { database: db.database } : {};
  const dbSpelled = db ? ` ${db.spelled}` : '';
  const dbNew = db ? ` --database ${db.database}` : '';

  const locks = LOCK_FLAGS.filter(([flag]) => f[flag]);
  const asks = [f.tables && '--tables', f.count !== undefined && '--count', f.repl && '--repl', sql !== undefined && 'SQL']
    .filter(Boolean);
  if (locks.length + asks.length > 1) {
    const given = [...locks.map(([flag]) => `--${flag}`), ...asks];
    throw new CliUsageError('FLAG_CONFLICT', `"quilltap db" was given ${given.join(' and ')}; give one at a time.`);
  }

  if (locks.length === 1) {
    const [flag, target, inject] = locks[0];
    const dry = passDryRun(parsed, catalogue, target);
    // --dry-run asks for the preview, so the --write the old spelling implied is not added.
    const flags = dry.spelled ? dry.flags : { ...inject };
    const injected = dry.spelled || (inject.write ? ' --write' : '');
    return {
      ...retarget(parsed, catalogue, target, { flags }),
      notices: [notice(`db --${flag}${dry.spelled}`, `${target}${injected}`)],
    };
  }
  const write = f.write ? { write: true } : {};
  if (f.tables) {
    passDryRun(parsed, catalogue, 'db tables');
    return {
      ...retarget(parsed, catalogue, 'db tables', { flags: database }),
      notices: [notice(`db --tables${dbSpelled}`, `db tables${dbNew}`)],
    };
  }
  if (f.count !== undefined) {
    passDryRun(parsed, catalogue, 'db count');
    return {
      ...retarget(parsed, catalogue, 'db count', { args: [f.count], flags: database }),
      notices: [notice(`db --count <table>${dbSpelled}`, `db count <table>${dbNew}`)],
    };
  }
  if (f.repl) {
    passDryRun(parsed, catalogue, 'db repl');
    return {
      ...retarget(parsed, catalogue, 'db repl', { flags: { ...database, ...write } }),
      notices: [notice(`db --repl${f.write ? ' --write' : ''}${dbSpelled}`, `db repl${f.write ? ' --write' : ''}${dbNew}`)],
    };
  }
  if (sql !== undefined) {
    if (!isSql(sql)) {
      const verbs = [...catalogue.nodes.get('db').children.values()]
        .filter((n) => !n.entry.hidden)
        .map((n) => n.path[n.path.length - 1]);
      const guess = nearest(sql, verbs);
      throw new CliUsageError(
        'UNKNOWN_COMMAND',
        `Unknown command "${sql}" under "quilltap db".${guess ? ` Did you mean "${guess}"?` : ''}`,
        { hint: `Commands here: ${verbs.join(', ')}. SQL goes to "quilltap db sql \\"<SQL>\\"".`, candidates: verbs },
      );
    }
    const dry = passDryRun(parsed, catalogue, 'db sql');
    const spelled = `${f.write ? ' --write' : ''}${dry.spelled}`;
    return {
      ...retarget(parsed, catalogue, 'db sql', { args: [sql], flags: { ...database, ...write, ...dry.flags } }),
      notices: [notice(`db <SQL>${spelled}${dbSpelled}`, `db sql <SQL>${spelled}${dbNew}`)],
    };
  }
  return null;
}

/** `--llm-logs` / `--mount-points` on the commands that now take `--database`. */
function legacyDatabaseFlags(parsed) {
  const db = legacyDatabase(parsed.flags);
  if (!db) return null;
  const name = parsed.entry.name;
  return {
    ...parsed,
    flags: { ...withoutLegacyDatabaseFlags(parsed.flags), database: db.database },
    notices: [notice(`${name} ${db.spelled}`, `${name} --database ${db.database}`)],
  };
}

/** `migrations run --dry-run` is `migrations pending`; without it, the command refuses. */
function legacyMigrationsRun(parsed, catalogue) {
  if (!parsed.flags['dry-run']) return null;
  return {
    ...retarget(parsed, catalogue, 'migrations pending'),
    notices: [notice('migrations run --dry-run', 'migrations pending')],
  };
}

/** `--format json` on docker-mounts is `--json`. */
function legacyFormatJson(parsed) {
  if (parsed.flags.format !== 'json') return null;
  const flags = { ...parsed.flags };
  delete flags.format;
  return {
    ...parsed,
    flags,
    globals: { ...parsed.globals, json: true },
    notices: [notice(`${parsed.entry.name} --format json`, `${parsed.entry.name} --json`)],
  };
}

/** The flag spellings, by the entry whose flags carry them. */
const LEGACY = {
  db: legacyDb,
  'db sql': legacyDatabaseFlags,
  'db tables': legacyDatabaseFlags,
  'db count': legacyDatabaseFlags,
  'db repl': legacyDatabaseFlags,
  'migrations run': legacyMigrationsRun,
  'stores docker-mounts': legacyFormatJson,
};

/**
 * Turn an old spelling into its new command. `parsed` is the parser's
 * answer; the result is the same shape with `entry`, `path`, `args`,
 * `flags` and `globals` those of the new command, and `notices` listing
 * `{ from, to }` for each old spelling met (empty for a current line).
 */
function resolveAliases(parsed, catalogue) {
  let r = { ...parsed, notices: [] };
  if (r.entry && r.entry.aliasOf) {
    const from = r.entry;
    const inject = from.inject || {};
    const injected = Object.keys(inject).map((k) => ` --${k}`).join('');
    r = {
      ...retarget(r, catalogue, from.aliasOf, { args: r.args, flags: { ...r.flags, ...inject } }),
      notices: [notice(from.name, `${from.aliasOf}${injected}`)],
    };
  }
  const legacy = r.entry && LEGACY[r.entry.name];
  if (legacy) {
    const next = legacy(r, catalogue);
    if (next) r = { ...next, notices: [...r.notices, ...next.notices] };
  }
  return r;
}

/** The one line a notice prints: `"<old>" is now "<new>"`, and when the old one goes. */
function noticeText({ from, to }, until) {
  return `"quilltap ${from}" is now "quilltap ${to}"; the old spelling stops working in ${until}.`;
}

module.exports = { resolveAliases, noticeText, isSql, SQL_WORDS };
