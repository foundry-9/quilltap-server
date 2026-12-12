'use strict';

/**
 * `quilltap maintenance relink-from-backup <backup>`: a thin client of
 * `POST /api/v1/files?action=relink-from-backup` (`lib/backup/relink-from-backup.ts`).
 *
 * The repair runs inside the server: it rewrites references through the
 * same doors the 4.17 retarget migration uses, and the server is the only
 * database writer. It is a guarded write (spec §5.5): without --write the
 * server rehearses it (`dryRun: true`), and the guard decides whether to
 * apply it. The CLI keeps no copy of the server's checks: a bad backup name
 * is the server's 400, with the backups it has in `details`.
 */

const { LONG_TIMEOUT_MS } = require('./cli/server-client');
const { out } = require('./cli/output');

const ROUTE = '/api/v1/files?action=relink-from-backup';

/** Print a plan or a result in text mode. */
function renderText(o, report, list) {
  const lines = [
    `Backup ${report.backup}: ${report.backupRows} file records with a content hash.`,
    `${report.goneRows} are gone from this instance; ${report.referenced} of those are still named by a reference.`,
    `${report.matched} can be relinked to a stored copy; ${report.unmatched} have no stored copy and are left alone.`,
  ];
  if (!report.dryRun) {
    lines.push(`Recorded ${report.aliasesWritten} aliases and rewrote ${report.referencesRewritten} references.`);
    for (const h of report.holders || []) {
      if (h.rewritten > 0) lines.push(`  ${h.holder}: ${h.rewritten}`);
    }
    if (report.storeHeld) {
      lines.push(`Project backgrounds updated: ${report.storeHeld.projectsUpdated}; item pictures updated: ${report.storeHeld.itemsUpdated}.`);
      if (report.storeHeld.errors > 0) lines.push(`${report.storeHeld.errors} store-held updates failed; see the server log.`);
    }
  }
  if (list) {
    for (const m of report.matches || []) lines.push(`  ${m.fileId} -> ${m.linkId} (${m.relativePath})`);
    for (const id of report.unmatchedIds || []) lines.push(`  ${id} (no stored copy)`);
  }
  o.write(`${lines.join('\n')}\n`);
}

async function relinkFromBackup(input, ctx) {
  const o = out();
  const [backup] = input.args;
  const list = Boolean(input.flags.list);
  const client = await ctx.server({ need: 'always' });

  const ask = async (dryRun) => {
    if (!o.json) o.note(`${dryRun ? 'Rehearsing' : 'Running'} the relink via ${client.url(ROUTE)}`);
    const payload = await client.request('POST', ROUTE, {
      body: { backup, dryRun },
      why: 'The relink runs inside the server (it is the only database writer).',
      action: 'relink-from-backup',
      timeoutMs: LONG_TIMEOUT_MS,
    });
    return (payload && payload.data) || null;
  };

  if (input.flags.write) {
    const report = await ask(false);
    if (!o.json) renderText(o, report, list);
    return report;
  }

  const rehearsed = await ask(true);
  if (!o.json) renderText(o, rehearsed, list);
  if (!rehearsed || rehearsed.matched === 0) {
    ctx.nothingToChange();
    return rehearsed;
  }
  if (await ctx.confirmWrite(rehearsed)) {
    const report = await ask(false);
    if (!o.json) renderText(o, report, list);
    return report;
  }
  return ctx.dryRun(rehearsed);
}

const handlers = { relinkFromBackup };

module.exports = { handlers, renderText };
