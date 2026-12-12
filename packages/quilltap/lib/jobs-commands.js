'use strict';

/**
 * `quilltap jobs ls | show`: the background job queue (`background_jobs`),
 * read on a read-only connection, with or without the server running (spec
 * 4.17 CLI surface, §5.8). `jobs retry` is catalogued but not available yet:
 * the server has no retry action (`notAvailable`).
 */

const { openReadContext, closeQuietly, ambiguous } = require('./db-helpers');
const { out, result, makePage, listBounds } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');
const { parseTimeArg } = require('./cli/time');
const { notAvailable } = require('./settings-commands');

/** The job states (BackgroundJobStatusEnum, lib/schemas/job.types.ts). */
const JOB_STATUSES = ['PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'DEAD', 'PAUSED', 'HELD'];

/** The --status filter as a list of states, or null for every state. */
function statusFilter(raw) {
  if (raw === undefined) return JOB_STATUSES.filter((s) => s !== 'COMPLETED');
  const words = String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  if (words.length === 1 && words[0].toLowerCase() === 'all') return null;
  const states = words.map((w) => w.toUpperCase());
  const bad = states.filter((s) => !JOB_STATUSES.includes(s));
  if (bad.length > 0 || states.length === 0) {
    throw new CliUsageError('BAD_VALUE', `--status takes all, or states separated by commas: ${JOB_STATUSES.join(', ')} (got '${raw}').`);
  }
  return [...new Set(states)];
}

const LIST_COLUMNS = '"id", "type", "status", "attempts", "maxAttempts", "lastError", "createdAt", "completedAt"';

async function cmdLs(input, cli) {
  const { flags } = input;
  const o = out();
  const bounds = listBounds(flags);
  const states = statusFilter(flags.status);
  const where = [];
  const params = [];
  if (states) {
    where.push(`"status" IN (${states.map(() => '?').join(', ')})`);
    params.push(...states);
  }
  if (flags.type !== undefined) {
    where.push('"type" = ?');
    params.push(String(flags.type).toUpperCase());
  }
  if (flags.since !== undefined) {
    where.push('"createdAt" >= ?');
    params.push(parseTimeArg(String(flags.since), { flag: '--since' }));
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rc = await openReadContext(cli);
  const db = rc.openMain();
  try {
    const rows = db.prepare(`SELECT ${LIST_COLUMNS} FROM "background_jobs" ${whereSql}
                              ORDER BY "createdAt" DESC, "id" LIMIT ? OFFSET ?`)
      .all(...params, bounds.limit === null ? -1 : bounds.limit, bounds.offset);
    const total = db.prepare(`SELECT count(*) AS n FROM "background_jobs" ${whereSql}`).get(...params).n;
    const data = rows.map((r) => ({
      id: r.id,
      type: r.type,
      status: r.status,
      attempts: r.attempts == null ? 0 : r.attempts,
      maxAttempts: r.maxAttempts == null ? null : r.maxAttempts,
      lastError: r.lastError == null ? null : r.lastError,
      createdAt: r.createdAt,
      completedAt: r.completedAt == null ? null : r.completedAt,
    }));
    if (!o.json) {
      if (data.length === 0) o.line(states ? `(no ${states.join(', ')} jobs)` : '(no jobs)');
      else {
        o.table(data.map((j) => ({
          createdAt: j.createdAt,
          id: j.id,
          type: j.type,
          status: j.status,
          attempts: `${j.attempts}/${j.maxAttempts === null ? '?' : j.maxAttempts}`,
          lastError: j.lastError || '',
        })));
      }
    }
    return result(data, { page: makePage({ limit: bounds.limit, offset: bounds.offset, returned: data.length, total }) });
  } finally {
    closeQuietly(db);
  }
}

async function cmdShow(input, cli) {
  const o = out();
  const ref = String(input.args[0]);
  const rc = await openReadContext(cli);
  const db = rc.openMain();
  try {
    let rows = db.prepare('SELECT * FROM "background_jobs" WHERE "id" = ?').all(ref);
    if (rows.length === 0) {
      // A prefix of the id, as `memories show` takes one. The prefix is
      // matched literally (substr, not LIKE: an id may hold `_`).
      rows = db.prepare('SELECT * FROM "background_jobs" WHERE substr("id", 1, ?) = ? ORDER BY "createdAt" DESC').all(ref.length, ref);
    }
    if (rows.length === 0) throw new CliError('NOT_FOUND', `No background job with id or id prefix "${ref}".`);
    if (rows.length > 1) throw ambiguous('job', rows.map((r) => ({ id: r.id, name: `${r.type} ${r.status}` })));
    const job = { ...rows[0] };
    if (typeof job.payload === 'string') {
      try {
        job.payload = JSON.parse(job.payload);
      } catch {
        // Left as stored text when it is not JSON.
      }
    }
    if (!o.json) {
      o.line(`Job ${job.id}`);
      for (const [k, v] of Object.entries(job)) {
        if (k === 'id' || k === 'payload' || v === null || v === undefined) continue;
        o.line(`  ${k}: ${v}`);
      }
      o.line('  payload:');
      for (const line of JSON.stringify(job.payload, null, 2).split('\n')) o.line(`    ${line}`);
    }
    return job;
  } finally {
    closeQuietly(db);
  }
}

module.exports = {
  handlers: {
    ls: cmdLs,
    show: cmdShow,
    retry: notAvailable('jobs retry', 'The server has no retry action for a job yet; a failed job is retried by the queue itself until its attempts run out.'),
  },
  JOB_STATUSES,
  statusFilter,
};
