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

/**
 * The migrations this CLI's list holds that the instance has not recorded as
 * applied, and the applied ones the list no longer holds. `status`, `pending`
 * and `doctor` all count them this way.
 */
function migrationState(db) {
  const applied = getAppliedMigrations(db);
  const source = loadMigrationList();
  const appliedIds = new Set(applied.map(m => m.id));
  const sourceIds = new Set(source.map(m => m.id));
  return {
    applied,
    source,
    pending: source.filter(m => !appliedIds.has(m.id)),
    retired: applied.filter(m => !sourceIds.has(m.id)),
  };
}

/**
 * The server records a migration only when it runs one. A migration whose own
 * check found nothing to do on this instance is never recorded, so it stays on
 * the not-yet-recorded list after every start; the CLI cannot run that check,
 * so it says so rather than call the list "what will run".
 */
const PENDING_NOTE =
  'Not recorded as applied. Some of these may have been checked at a server start and had nothing to do; ' +
  'they stay on this list. Any with work to do runs at the next start.';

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

  const { applied, source, pending, retired } = migrationState(db);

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
      (pending.length > 0 ? '  (some may have been checked at a start and had nothing to do)' : ''));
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

  const { pending } = migrationState(db);

  const o = out();
  if (!o.json) {
    if (pending.length === 0) {
      o.line('No pending migrations.');
    } else {
      o.line(PENDING_NOTE);
      o.line('');
      pending.forEach(m => {
        o.line(`${m.id.padEnd(50)} ${m.description}`);
      });
    }
  }

  db.close();
  return pending;
}

/**
 * `migrations run`: the CLI never runs migrations (they run at server start,
 * where the loading screen reports them). With --dry-run it is the old
 * spelling of `migrations pending` (lib/cli/aliases.js); without, it refuses.
 */
async function handleRun() {
  throw new CliUsageError('UNKNOWN_COMMAND', 'The CLI does not run migrations; they run when the server starts.', {
    hint: 'To see what would run at the next start: quilltap migrations pending',
  });
}

// ---------- handlers ----------

/** The options a migrations verb reads, with the dispatcher's context. */
function options(input, ctx) {
  return { ctx };
}

const handlers = {
  status: (input, ctx) => handleStatus(options(input, ctx)),
  pending: (input, ctx) => handlePending(options(input, ctx)),
  run: () => handleRun(),
};

module.exports = {
  handlers,
  extractMigrationId,
  migrationState,
};
