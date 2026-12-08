'use strict';

const {
  printDefaultInstanceHint,
  openMainDb,
  loadDbKey,
} = require('./db-helpers');
const { extractMigrationId, loadMigrationList } = require('./migrations-source');
const { out } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');

// ---------- database access ----------

function getAppliedMigrations(db) {
  try {
    const rows = db.prepare(`
      SELECT id, completedAt, quilltapVersion, itemsAffected, message
      FROM migrations_state
      ORDER BY completedAt ASC
    `).all();
    return rows || [];
  } catch (err) {
    // Table may not exist in brand-new instances
    return [];
  }
}

// ---------- command handlers ----------

/**
 * The instance's main database, read-only. A CliError from the instance or
 * database doors passes through (NOT_FOUND, INPUT_REQUIRED, DB_OPEN_FAILED…);
 * anything else is DB_OPEN_FAILED.
 */
async function openResolvedMainDb(flags) {
  try {
    const resolved = flags.ctx.instance();
    printDefaultInstanceHint(resolved);
    const pepper = await loadDbKey(resolved.dataDir, resolved.passphrase);
    return openMainDb(resolved.dataDir, pepper, { readonly: true });
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw new CliError('DB_OPEN_FAILED', `Cannot open the database: ${err.message}`);
  }
}

/** `data`: `{ sourceTotal, recordedApplied, pending, retired, pendingList, retiredList, mostRecent }`. */
async function handleStatus(flags) {
  const db = await openResolvedMainDb(flags);

  const applied = getAppliedMigrations(db);
  const source = loadMigrationList();

  const appliedIds = new Set(applied.map(m => m.id));
  const sourceIds = new Set(source.map(m => m.id));
  const pending = source.filter(m => !appliedIds.has(m.id));
  const retired = applied.filter(m => !sourceIds.has(m.id));

  const data = {
    sourceTotal: source.length,
    recordedApplied: applied.length,
    pending: pending.length,
    retired: retired.length,
    pendingList: pending,
    retiredList: retired.map(m => ({ id: m.id, completedAt: m.completedAt })),
    mostRecent: applied.length > 0 ? applied[applied.length - 1] : null,
  };
  const o = out();
  if (!o.json) {
    o.line(`Migrations in source:     ${source.length}`);
    o.line(`Recorded as applied:      ${applied.length}` +
      (retired.length > 0 ? ` (${retired.length} retired from active list)` : ''));
    o.line(`Not yet recorded:         ${pending.length}` +
      (pending.length > 0 ? '  (may include migrations whose shouldRun() returns false on this instance)' : ''));
    if (applied.length > 0) {
      const latest = applied[applied.length - 1];
      o.line(`Most recent applied:      ${latest.id} at ${latest.completedAt}`);
    }
    if (pending.length > 0) {
      o.line('');
      o.line('Not yet recorded as applied:');
      pending.forEach(m => {
        o.line(`  ${m.id.padEnd(50)} ${m.description}`);
      });
    }
  }

  db.close();
  return data;
}

/** `data`: the pending migrations, `[{ id, description, … }]`. */
async function handlePending(flags) {
  const db = await openResolvedMainDb(flags);

  const applied = getAppliedMigrations(db);
  const source = loadMigrationList();

  const appliedIds = new Set(applied.map(m => m.id));
  const pending = source.filter(m => !appliedIds.has(m.id));

  const o = out();
  if (!o.json) {
    if (pending.length === 0) {
      o.line('No pending migrations.');
    } else {
      pending.forEach(m => {
        o.line(`${m.id.padEnd(50)} ${m.description}`);
      });
    }
  }

  db.close();
  return pending;
}

/** `data` (with --dry-run): `{ pending, migrations: [{ id, description, note }] }`. */
async function handleRun(flags) {
  if (!flags.dryRun) {
    throw new CliUsageError('MISSING_ARGUMENT', 'migrations run requires --dry-run flag.', {
      hint:
        'Actual migration execution happens at server startup, where the loading screen\n' +
        'and progress reporting are available. To see what would run on the next startup,\n' +
        'use: quilltap migrations run --dry-run',
    });
  }

  const db = await openResolvedMainDb(flags);

  const applied = getAppliedMigrations(db);
  const source = loadMigrationList();

  const appliedIds = new Set(applied.map(m => m.id));
  const pending = source.filter(m => !appliedIds.has(m.id));

  const data = {
    pending: pending.length,
    migrations: pending.map(m => ({
      id: m.id,
      description: m.description,
      note: 'shouldRun() predicate is evaluated at startup; inspect migration source for details',
    })),
  };
  const o = out();
  if (!o.json) {
    o.line(`Dry run: ${pending.length} migrations would run on next startup`);
    if (pending.length > 0) {
      o.line('');
      pending.forEach(m => {
        o.line(`  ${m.id.padEnd(50)} ${m.description}`);
      });
      o.line('');
      o.line('Note: shouldRun() predicate is evaluated at startup.');
      o.line('Inspect the migration source in migrations/scripts/ for conditional logic.');
    } else {
      o.line('');
      o.line('All migrations have been applied.');
    }
  }

  db.close();
  return data;
}

// ---------- handlers ----------

/** The options a migrations verb reads, with the dispatcher's context. */
function options(input, ctx) {
  return { dryRun: Boolean(input.flags['dry-run']), ctx };
}

const handlers = {
  status: (input, ctx) => handleStatus(options(input, ctx)),
  pending: (input, ctx) => handlePending(options(input, ctx)),
  run: (input, ctx) => handleRun(options(input, ctx)),
};

module.exports = {
  handlers,
  extractMigrationId,
};
