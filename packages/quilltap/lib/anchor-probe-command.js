'use strict';

const { resolveServerPort } = require('./lock-helpers');
const { palette, stripAnsi } = require('./cli/colour');
const { out } = require('./cli/output');
const { CliError, CliUsageError, codeForHttpStatus } = require('./cli/errors');

// Escapes for each stream; each is empty when that stream may not carry colour.
const C = palette(process.stdout);
const E = palette(process.stderr);

/**
 * `quilltap dev anchor-probe <characterId>` — measure whether the episodic anchor
 * line embedded with each memory suppresses reinforcement at admission.
 *
 * Thin wrapper over POST /api/v1/memories?action=anchor-gate-probe.
 * Read-only; nothing is persisted server-side, but it costs embedding calls.
 * Its data (under --json) is the server's probe result as the route returns it.
 */

/** The options anchor-probe reads, from what the parser read (`input.flags`). */
function options(input) {
  const f = input.flags;
  return { limit: f.limit !== undefined ? parseInt(f.limit, 10) : undefined };
}

function fmt(n, digits = 3) {
  if (n === null || n === undefined) return C.dim + '—' + C.reset;
  return n.toFixed(digits);
}

// Pad a possibly colour-wrapped string to a visible width.
function pad(s, width) {
  const visible = stripAnsi(s).length;
  return String(s) + ' '.repeat(Math.max(0, width - visible));
}

function printRows(rows, thresholds) {
  out().line(`\n${C.bold}Rows${C.reset} (${rows.length})`);
  if (rows.length === 0) {
    out().line(`  ${C.dim}(none)${C.reset}`);
    return;
  }
  out().line(
    `  ${C.dim}${'anchored'.padEnd(10)}${'free'.padEnd(10)}${'delta'.padEnd(9)}${'anchor'.padEnd(8)}summary${C.reset}`
  );
  const folds = (kind) => kind === 'reinforce' || kind === 'absorb' || kind === 'promote-and-reinforce';
  for (const row of rows) {
    const a = row.anchoredBest;
    const f = row.anchorFreeBest;
    const delta = typeof a === 'number' && typeof f === 'number' ? f - a : null;
    const onlyFree = folds(row.anchorFreeAction) && !folds(row.anchoredAction);
    const deltaStr = delta === null ? C.dim + '—' + C.reset : (delta >= 0 ? '+' : '') + delta.toFixed(3);
    const anchorStr = row.hasAnchorLine ? 'yes' : `${C.dim}no${C.reset}`;
    const summary = (row.summary || '').replace(/\s+/g, ' ').slice(0, 60);
    const line = `${pad(fmt(a), 10)}${pad(fmt(f), 10)}${pad(deltaStr, 9)}${pad(anchorStr, 8)}${summary}`;
    out().line(onlyFree ? `${C.yellow}▸ ${C.reset}${line}` : `  ${line}`);
  }
  out().line(`\n  ${C.yellow}▸${C.reset} ${C.dim}= would fold into an older row only without the anchor line (reinforce ≥ ${fmt(thresholds?.reinforce, 2)})${C.reset}`);
}

async function anchorProbe(input, ctx) {
  const flags = options(input);
  const characterId = input.args[0];
  if (!characterId) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap dev anchor-probe <characterId> [--limit N] [--json]');
  }

  const target = resolveServerPort({ port: ctx.globals.port, resolved: ctx.namedInstance() });
  const port = target.port;
  if (target.note) out().note(`${E.dim}${target.note}${E.reset}`);

  const url = `http://localhost:${port}/api/v1/memories?action=anchor-gate-probe`;
  const body = { characterId };
  if (flags.limit !== undefined) body.limit = flags.limit;

  out().note(`${E.bold}Probing anchor gate${E.reset} for character ${E.dim}${characterId}${E.reset} via ${E.dim}${url}${E.reset}`);

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw new CliError('SERVER_UNREACHABLE', `Could not reach Quilltap server at http://localhost:${port}: ${err.message}`, {
      hint: target.hint,
    });
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    throw new CliError(res.ok ? 'SERVER_ERROR' : codeForHttpStatus(res.status), `Server returned a non-JSON response (status ${res.status})`);
  }
  if (!res.ok || payload?.success === false) {
    throw new CliError(
      res.ok ? 'SERVER_ERROR' : codeForHttpStatus(res.status),
      `Probe failed (status ${res.status}): ${payload?.error || payload?.message || 'unknown error'}`,
    );
  }

  const result = payload.data ?? payload;
  if (out().json) return result;

  const t = result.thresholds || {};
  const anchored = result.anchored || {};
  const free = result.anchorFree || {};
  out().line(`\n${C.bold}Character${C.reset}  ${result.characterId}`);
  out().line(`${C.bold}Sampled${C.reset}    ${result.sampled} rows, ${result.anchoredRows} with an anchor line`);
  out().line(`${C.bold}Embeddings${C.reset} ${result.embeddingsGenerated} generated`);
  if (result.note) out().line(`${C.yellow}${result.note}${C.reset}`);
  out().line(`\n${C.dim}${''.padEnd(22)}${'anchored'.padEnd(11)}anchor-free${C.reset}`);
  out().line(`${C.bold}${'would fold'.padEnd(22)}${C.reset}${String(anchored.reinforce).padEnd(11)}${C.cyan}${free.reinforce}${C.reset}`);
  out().line(`${C.bold}${'near-dup absorbed'.padEnd(22)}${C.reset}${String(anchored.nearDuplicate).padEnd(11)}${C.cyan}${free.nearDuplicate}${C.reset}`);
  const only = result.crossedOnlyWithoutAnchors;
  out().line(`${C.bold}Fold only without anchors${C.reset}  ${only > 0 ? C.yellow : C.green}${only}${C.reset}`);

  printRows(result.rows || [], t);
  out().line('');
  return result;
}

module.exports = { handlers: { anchorProbe }, options };
