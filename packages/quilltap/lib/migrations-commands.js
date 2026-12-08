'use strict';

const {
  printDefaultInstanceHint,
  openMainDb,
  loadDbKey,
} = require('./db-helpers');
const { extractMigrationId, loadMigrationList } = require('./migrations-source');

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

async function openResolvedMainDb(flags) {
  const resolved = flags.ctx.instance();
  printDefaultInstanceHint(resolved);
  const pepper = await loadDbKey(resolved.dataDir, resolved.passphrase);
  return openMainDb(resolved.dataDir, pepper, { readonly: true });
}

async function handleStatus(flags) {
  let db;
  try {
    db = await openResolvedMainDb(flags);
  } catch (err) {
    console.error(`Error opening database: ${err.message}`);
    process.exit(1);
  }

  const applied = getAppliedMigrations(db);
  const source = loadMigrationList();

  const appliedIds = new Set(applied.map(m => m.id));
  const sourceIds = new Set(source.map(m => m.id));
  const pending = source.filter(m => !appliedIds.has(m.id));
  const retired = applied.filter(m => !sourceIds.has(m.id));

  if (flags.json) {
    console.log(JSON.stringify({
      sourceTotal: source.length,
      recordedApplied: applied.length,
      pending: pending.length,
      retired: retired.length,
      pendingList: pending,
      retiredList: retired.map(m => ({ id: m.id, completedAt: m.completedAt })),
      mostRecent: applied.length > 0 ? applied[applied.length - 1] : null,
    }, null, 2));
  } else {
    console.log(`Migrations in source:     ${source.length}`);
    console.log(`Recorded as applied:      ${applied.length}` +
      (retired.length > 0 ? ` (${retired.length} retired from active list)` : ''));
    console.log(`Not yet recorded:         ${pending.length}` +
      (pending.length > 0 ? '  (may include migrations whose shouldRun() returns false on this instance)' : ''));
    if (applied.length > 0) {
      const latest = applied[applied.length - 1];
      console.log(`Most recent applied:      ${latest.id} at ${latest.completedAt}`);
    }
    if (pending.length > 0) {
      console.log('');
      console.log('Not yet recorded as applied:');
      pending.forEach(m => {
        console.log(`  ${m.id.padEnd(50)} ${m.description}`);
      });
    }
  }

  db.close();
}

async function handlePending(flags) {
  let db;
  try {
    db = await openResolvedMainDb(flags);
  } catch (err) {
    console.error(`Error opening database: ${err.message}`);
    process.exit(1);
  }

  const applied = getAppliedMigrations(db);
  const source = loadMigrationList();

  const appliedIds = new Set(applied.map(m => m.id));
  const pending = source.filter(m => !appliedIds.has(m.id));

  if (flags.json) {
    console.log(JSON.stringify(pending, null, 2));
  } else {
    if (pending.length === 0) {
      console.log('No pending migrations.');
    } else {
      pending.forEach(m => {
        console.log(`${m.id.padEnd(50)} ${m.description}`);
      });
    }
  }

  db.close();
}

async function handleRun(flags) {
  if (!flags.dryRun) {
    console.error('Error: migrations run requires --dry-run flag.');
    console.error('Actual migration execution happens at server startup, where the loading screen');
    console.error('and progress reporting are available. To see what would run on the next startup,');
    console.error('use: quilltap migrations run --dry-run');
    process.exit(1);
  }

  let db;
  try {
    db = await openResolvedMainDb(flags);
  } catch (err) {
    console.error(`Error opening database: ${err.message}`);
    process.exit(1);
  }

  const applied = getAppliedMigrations(db);
  const source = loadMigrationList();

  const appliedIds = new Set(applied.map(m => m.id));
  const pending = source.filter(m => !appliedIds.has(m.id));

  if (flags.json) {
    console.log(JSON.stringify({
      pending: pending.length,
      migrations: pending.map(m => ({
        id: m.id,
        description: m.description,
        note: 'shouldRun() predicate is evaluated at startup; inspect migration source for details',
      })),
    }, null, 2));
  } else {
    console.log(`Dry run: ${pending.length} migrations would run on next startup`);
    if (pending.length > 0) {
      console.log('');
      pending.forEach(m => {
        console.log(`  ${m.id.padEnd(50)} ${m.description}`);
      });
      console.log('');
      console.log('Note: shouldRun() predicate is evaluated at startup.');
      console.log('Inspect the migration source in migrations/scripts/ for conditional logic.');
    } else {
      console.log('');
      console.log('All migrations have been applied.');
    }
  }

  db.close();
}

// ---------- handlers ----------

/** The options a migrations verb reads, with the dispatcher's context. */
function options(input, ctx) {
  return { json: Boolean(input.flags.json), dryRun: Boolean(input.flags['dry-run']), ctx };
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
