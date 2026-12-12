'use strict';

/**
 * `quilltap memories maintain` — run the memory maintenance job by hand:
 * fold near-duplicates → consolidate → demote → retire → mirror, any subset.
 *
 * The CLI's database access is read-only and cannot call a model, so this
 * resolves the character locally and asks the running server
 * (POST /api/v1/memories?action=maintain). A dry run is rehearsed in the
 * server process and prints what each phase would do; a real run is queued
 * as one MEMORY_MAINTENANCE background job per character.
 */

const { LONG_TIMEOUT_MS } = require('./cli/server-client');
const { palette } = require('./cli/colour');
const { out, widest } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');

// Escapes for stdout; each is empty when stdout may not carry colour.
const C = palette(process.stdout);

// The phase names, the cap's bounds and maxClustersPerRun's bounds are the
// server's (lib/memory/maintenance/types.ts, lib/schemas/settings.types.ts).
// The CLI keeps no copy of them: the request goes as typed, and the server's
// 400 — whose message the server client reports — says what it refused.


function clip(text, n) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  return flat.length > n ? flat.slice(0, n - 1) + '…' : flat;
}

function short(id) {
  return String(id || '').slice(0, 8);
}

function bucketLabel(bucket) {
  if (!bucket) return 'about no one';
  if (bucket.kind === 'self') return 'about self';
  if (bucket.kind === 'other') return `about ${bucket.subjectName}`;
  return 'about no one';
}

/**
 * Parse `--phases a,b,…` into a list (trimmed, duplicates dropped). Empty or
 * absent means "every phase" and returns null. The server checks the names
 * and always runs them in its own order.
 */
function parsePhases(value) {
  if (value == null || value === '') return null;
  const asked = [...new Set(String(value).split(',').map((p) => p.trim()).filter(Boolean))];
  return asked.length === 0 ? null : asked;
}

/**
 * Build the `?action=maintain` request body from parsed CLI flags.
 * `characterId` null means every character the user owns.
 */
function buildMaintainBody(characterId, flags) {
  const body = {};
  if (characterId) body.characterId = characterId;
  body.dryRun = flags.dryRun === true;
  const phases = parsePhases(flags.phases);
  if (phases) body.phases = phases;

  const settings = {};
  if (flags.max > 0) settings.maxClustersPerRun = flags.max;
  if (flags.threshold >= 0) settings.consolidation = { clusterThreshold: flags.threshold };
  if (flags.cap != null) settings.cap = flags.cap;
  if (Object.keys(settings).length > 0) body.settings = settings;
  return body;
}

// ---------- rendering ----------

/** Pretty-print a ConsolidationReport as cluster → members → digests. */
function renderConsolidation(report, write) {
  const stats = report.stats || {};
  if (report.skippedReason) {
    write(`  ${C.yellow}Skipped: ${report.skippedReason}${C.reset}\n`);
    return;
  }
  const clusters = report.clusters || [];
  clusters.forEach((cluster, idx) => {
    write(`\n  ${C.bold}Cluster ${idx + 1}${C.reset} ${C.dim}(${bucketLabel(cluster.bucket)}, ${cluster.clusterKind}, ${cluster.status})${C.reset}\n`);
    if (cluster.error) write(`    ${C.yellow}${cluster.error}${C.reset}\n`);
    const standalone = new Set(cluster.keepStandalone || []);
    (cluster.memberIds || []).forEach((id, i) => {
      const tag = standalone.has(id) ? ` ${C.dim}[kept standalone]${C.reset}` : '';
      const content = (cluster.memberContents || [])[i];
      write(`    ${C.dim}-${C.reset} ${C.dim}${short(id)}${C.reset} ${clip(content, 160)}${tag}\n`);
    });
    for (const d of cluster.digests || []) {
      write(`    ${C.green}=>${C.reset} ${C.cyan}${d.action === 'update' ? 'update digest' : 'new digest'}${C.reset} ` +
        `${C.dim}(imp ${Number(d.importance).toFixed(2)}, from ${(d.memberIds || []).length})${C.reset}\n`);
      write(`       ${clip(d.content, 400)}\n`);
    }
    for (const c of cluster.contradictions || []) {
      write(`    ${C.yellow}contradiction${C.reset}: ${clip(c.note, 200)} ${C.dim}(${short(c.olderId)} -> ${short(c.newerId)})${C.reset}\n`);
    }
  });
  if (clusters.length === 0) write('  (no clusters worth folding)\n');
  write(`  ${C.dim}candidates ${stats.candidates ?? 0}, clusters found ${stats.clustersFound ?? 0}, ` +
    `attempted ${stats.clustersAttempted ?? 0}, deferred ${stats.clustersDeferred ?? 0}, ` +
    `${((stats.durationMs ?? 0) / 1000).toFixed(1)}s${stats.budgetExhausted ? ', time budget exhausted' : ''}${C.reset}\n`);
}

function renderFold(fold, write) {
  write(`  eligible ${fold.eligible ?? 0}, groups ${(fold.groups || []).length}, folded ${fold.folded ?? 0}` +
    `${fold.deferred ? `, ${fold.deferred} rows deferred` : ''}` +
    `${fold.groupsDeferred ? `, ${fold.groupsDeferred} groups deferred` : ''}` +
    `${fold.groupsFailed ? `, ${C.yellow}${fold.groupsFailed} groups failed${C.reset}` : ''}\n`);
  for (const g of fold.groups || []) {
    const absorbed = (g.absorbedIds || []).map(short).join(', ');
    write(`    ${short(g.survivorId)} ${C.green}<=${C.reset} ${absorbed} ${C.dim}(min cosine ${Number(g.minCosine).toFixed(3)})${C.reset}\n`);
  }
}

function renderDemote(d, write) {
  write(`  cap ${d.cap}, hot ${d.hotTotal} (demotable ${d.demotable}, exempt ${d.protected}), ` +
    `excess ${d.excess}, demoted ${d.demoted}` +
    `${d.highestScoreDemoted != null ? ` ${C.dim}(highest score demoted ${Number(d.highestScoreDemoted).toFixed(3)})${C.reset}` : ''}\n`);
}

function renderRetire(r, write) {
  write(`  retention ${r.retentionDays} days, retired ${r.retired}\n`);
}

function renderMirror(m, write) {
  const subjects = m.subjects || [];
  write(`  ${subjects.length} subject${subjects.length === 1 ? '' : 's'}${subjects.length ? `: ${subjects.join(', ')}` : ''}` +
    `, files written ${m.filesWritten ?? 0}${m.deferredToCommit ? ' (deferred to the parent commit)' : ''}\n`);
}

/** Pretty-print one character's MaintenanceReport: phase lines, then per-phase detail. */
function renderMaintenanceReport(report, write = (s) => out().write(s)) {
  const who = report.characterName || short(report.characterId);
  write(`${C.bold}Maintenance ${report.dryRun ? 'dry run' : 'report'}${C.reset}${who ? ` for ${who}` : ''}\n`);
  if (report.skippedReason) {
    write(`${C.yellow}Skipped: ${report.skippedReason}${C.reset}\n`);
    return;
  }
  for (const p of report.phases || []) {
    const status = p.status === 'ran' ? `${C.green}ran${C.reset}    ` : `${C.dim}skipped${C.reset}`;
    const why = p.skippedBecause ? ` ${C.dim}(${p.skippedBecause})${C.reset}` : '';
    write(`  ${p.phase.padEnd(22)} ${status}${why} ${C.dim}${p.durationMs ?? 0}ms${C.reset}\n`);
  }
  if (report.fold) { write(`\n${C.bold}Fold near-duplicates${C.reset}\n`); renderFold(report.fold, write); }
  if (report.consolidation) { write(`\n${C.bold}Consolidate${C.reset}\n`); renderConsolidation(report.consolidation, write); }
  if (report.demote) { write(`\n${C.bold}Demote${C.reset}\n`); renderDemote(report.demote, write); }
  if (report.retire) { write(`\n${C.bold}Retire${C.reset}\n`); renderRetire(report.retire, write); }
  if (report.mirror) { write(`\n${C.bold}Mirror${C.reset}\n`); renderMirror(report.mirror, write); }
  if (report.durationMs != null) write(`\n${C.dim}${(report.durationMs / 1000).toFixed(1)}s${C.reset}\n`);
}

/** One table row per character for a user-wide dry run. */
function renderReportsTable(reports, write = (s) => out().write(s)) {
  const dash = '-';
  const rows = (reports || []).map((r) => {
    if (r.skippedReason) {
      return [r.characterName || short(r.characterId), `skipped: ${r.skippedReason}`, '', '', '', ''];
    }
    const ran = (r.phases || []).filter((p) => p.status === 'ran').map((p) => p.phase).join(',') || 'none';
    return [
      r.characterName || short(r.characterId),
      ran,
      r.fold ? `${(r.fold.groups || []).length}/${r.fold.folded ?? 0}` : dash,
      r.demote ? `${r.demote.demotable}/${r.demote.cap} -${r.demote.demoted}` : dash,
      r.retire ? String(r.retire.retired) : dash,
      r.mirror ? String((r.mirror.subjects || []).length) : dash,
    ];
  });
  const header = ['character', 'phases ran', 'fold grp/folded', 'demote demotable/cap -n', 'retire', 'mirror subj'];
  const widths = header.map((h, i) => widest(h.length, rows, (row) => String(row[i]).length));
  const line = (cells) => cells.map((c, i) => String(c).padEnd(widths[i])).join('  ').trimEnd() + '\n';
  write(`${C.bold}Maintenance dry run across ${rows.length} character${rows.length === 1 ? '' : 's'}${C.reset}\n`);
  write(line(header));
  write(line(widths.map((w) => '-'.repeat(w))));
  for (const row of rows) write(line(row));
  if (rows.length === 0) write('(no characters)\n');
}

// ---------- command ----------

/**
 * `data`: the server's answer as it came (`{ report }` for a one-character
 * dry run, `{ reports }` for 'all', `{ jobId }` / `{ jobIds }` for a real run).
 *
 * @param {object} flags parsed memories flags
 * @param {(flags: object) => Promise<string>} resolveCharacterId resolves --character to a UUID
 */
async function cmdMaintain(flags, resolveCharacterId) {
  const o = out();
  if (!flags.character) {
    throw new CliUsageError('MISSING_ARGUMENT', "memories maintain requires --character <name|id|all> ('all' for every character).");
  }
  let characterId = null;
  if (flags.character !== 'all') {
    characterId = await resolveCharacterId(flags);
    if (!/^[0-9a-fA-F-]{36}$/.test(characterId)) {
      throw new CliError('ERROR', `could not resolve --character to a UUID (got "${characterId}").`);
    }
  }
  const body = buildMaintainBody(characterId, flags);

  const client = await flags.ctx.server();
  const route = '/api/v1/memories?action=maintain';
  if (!o.json) {
    const E = o.palette('stderr');
    o.note(
      `${E.bold}${body.dryRun ? 'Rehearsing' : 'Queuing'} maintenance${E.reset}` +
      `${body.phases ? ` [${body.phases.join(',')}]` : ''} via ${E.dim}${client.url(route)}${E.reset}`
    );
  }
  const payload = await client.request('POST', route, {
    body,
    why: 'Maintenance runs inside the server (the model, the embeddings and the only database writer live there).',
    action: 'maintain',
    timeoutMs: LONG_TIMEOUT_MS,
  });

  if (o.json) return payload;

  if (body.dryRun) {
    if (payload && payload.report) renderMaintenanceReport(payload.report);
    else renderReportsTable(payload && payload.reports);
    return payload;
  }

  const jobIds = (payload && payload.jobIds) || (payload && payload.jobId ? [payload.jobId] : []);
  if (jobIds.length === 0) {
    o.line('No maintenance jobs were queued (no characters to maintain).');
    return payload;
  }
  o.line(`Maintenance queued as ${jobIds.length} job${jobIds.length === 1 ? '' : 's'}:`);
  for (const id of jobIds) o.line(`  ${id}`);
  o.line("They run in the background; watch logs/combined.log or 'quilltap memories status'.");
  return payload;
}

module.exports = {
  cmdMaintain,
  parsePhases,
  buildMaintainBody,
  renderMaintenanceReport,
  renderReportsTable,
  renderConsolidation,
};
