'use strict';

const { resolveServerPort } = require('./lock-helpers');
const { palette } = require('./cli/colour');

// Escapes for each stream; each is empty when that stream may not carry colour.
const C = palette(process.stdout);
const E = palette(process.stderr);

/**
 * `quilltap recall-replay <chatId>` — replay a turn's memory recall against
 * the running server and print the candidate table, old path (episodic
 * signals inert) vs. new path (retrospective flip + time window + entity
 * anchors + multi-probe) side by side.
 *
 * Then the text fallback's table and the stage trace (query, gather, hydrate,
 * score, select, assemble): what the archive removed, what the budget cut, what
 * the inter-character section took.
 *
 * Thin wrapper over POST /api/v1/chats/<chatId>?action=recall-replay.
 * Read-only; nothing is persisted server-side.
 */

/** The options recall-replay reads, from what the parser read (`input.flags`). */
function options(input) {
  const f = input.flags;
  const int = (v) => (v === undefined ? undefined : parseInt(v, 10));
  return {
    turn: int(f.turn),
    char: f.char,
    limit: int(f.limit),
    memoryBudget: f['memory-budget'] === undefined ? undefined : Number(f['memory-budget']),
    tuning: f.tuning,
    tuningFile: f['tuning-file'],
    signalsFrom: f['signals-from'],
    asOf: Boolean(f['as-of']),
    json: Boolean(f.json),
  };
}

function fmt(n, digits = 3) {
  if (n === null || n === undefined) return C.dim + '—' + C.reset;
  return n.toFixed(digits);
}

function printPath(label, rows, headSize) {
  const head = typeof headSize === 'number' ? `, head ${headSize}` : '';
  console.log(`\n${C.bold}${label}${C.reset} (${rows.length} candidates${head})`);
  if (rows.length === 0) {
    console.log(`  ${C.dim}(none)${C.reset}`);
    return;
  }
  const header = ['sel', 'cosine', 'blend', '×mult', 'after', 'kind', 'occurredAt', 'fired', 'summary'];
  console.log(
    `  ${C.dim}${header[0].padEnd(4)}${header[1].padEnd(8)}${header[2].padEnd(8)}${header[3].padEnd(7)}${header[4].padEnd(8)}${header[5].padEnd(9)}${header[6].padEnd(12)}${header[7].padEnd(24)}${header[8]}${C.reset}`
  );
  for (const row of rows) {
    const sel = row.selected ? `${C.green}✓${C.reset}  ` : '   ';
    const occurred = row.occurredAt ? row.occurredAt.slice(0, 10) : '—';
    const fired = (row.fired || []).join(' ') || '—';
    const summary = (row.summary || '').slice(0, 60);
    console.log(
      `  ${sel} ${fmt(row.cosine).padEnd(8)}${fmt(row.blendedBefore).padEnd(8)}${fmt(row.multiplier, 2).padEnd(7)}${fmt(row.blendedAfter).padEnd(8)}${(row.kind || 'semantic').padEnd(9)}${occurred.padEnd(12)}${fired.padEnd(24).slice(0, 24)}${summary}`
    );
  }
}

/** The stage trace: one line per stage entry (query → gather → … → assemble). */
function printTrace(trace) {
  if (!Array.isArray(trace) || trace.length === 0) return;
  console.log(`\n${C.bold}STAGE TRACE${C.reset}`);
  for (const entry of trace) {
    const label = entry.label ? `${C.dim}(${entry.label})${C.reset} ` : '';
    const detail = Object.entries(entry.detail || {})
      .map(([k, v]) => `${k}=${typeof v === 'object' && v !== null ? JSON.stringify(v) : v}`)
      .join(' ');
    console.log(`  ${C.cyan}${String(entry.stage).padEnd(9)}${C.reset}${label}${detail}`);
  }
}

function readJson(text, what) {
  try {
    return JSON.parse(text);
  } catch (err) {
    console.error(`${E.red}Could not parse ${what} as JSON: ${err.message}${E.reset}`);
    process.exit(1);
  }
}

function readJsonFile(path, what) {
  const fs = require('fs');
  let text;
  try {
    text = fs.readFileSync(path, 'utf8');
  } catch (err) {
    console.error(`${E.red}Could not read ${what} ${path}: ${err.message}${E.reset}`);
    process.exit(1);
  }
  return readJson(text, `${what} ${path}`);
}

/** The tuning object from --tuning or --tuning-file (never both). */
function loadTuning(flags) {
  if (flags.tuning !== undefined && flags.tuningFile !== undefined) {
    console.error('Error: pass --tuning or --tuning-file, not both');
    process.exit(1);
  }
  if (flags.tuning !== undefined) return readJson(flags.tuning, '--tuning');
  if (flags.tuningFile !== undefined) return readJsonFile(flags.tuningFile, '--tuning-file');
  return undefined;
}

/**
 * The signals saved in a previous --json replay. Refuses a file from another
 * chat or turn — reusing its signals would replay a different question.
 */
function loadSignals(path, chatId, turn) {
  const saved = readJsonFile(path, '--signals-from');
  const result = saved.data ?? saved;
  if (!result.signals) {
    console.error(`${E.red}${path} has no saved signals (its distillation failed); replay without --signals-from${E.reset}`);
    process.exit(1);
  }
  if (result.chatId && result.chatId !== chatId) {
    console.error(`${E.red}${path} is a replay of chat ${result.chatId}, not ${chatId}${E.reset}`);
    process.exit(1);
  }
  if (turn !== undefined && result.turnIndex !== undefined && result.turnIndex !== turn) {
    console.error(`${E.red}${path} is a replay of turn ${result.turnIndex}, not ${turn}${E.reset}`);
    process.exit(1);
  }
  return result.signals;
}

async function recallReplay(input, ctx) {
  const flags = options(input);
  const chatId = input.args[0];
  if (!chatId) {
    console.error('Usage: quilltap recall-replay <chatId> [options]');
    process.exit(1);
  }

  let target;
  try {
    target = resolveServerPort({ port: ctx.globals.port, resolved: ctx.namedInstance() });
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }
  const port = target.port;
  if (target.note) process.stderr.write(`${E.dim}${target.note}${E.reset}\n`);

  const url = `http://localhost:${port}/api/v1/chats/${encodeURIComponent(chatId)}?action=recall-replay`;
  const body = {};
  if (flags.turn !== undefined) body.turnIndex = flags.turn;
  if (flags.char) body.characterId = flags.char;
  if (flags.limit !== undefined) body.limit = flags.limit;
  if (flags.memoryBudget !== undefined) body.memoryBudget = flags.memoryBudget;
  const tuning = loadTuning(flags);
  if (tuning !== undefined) body.tuning = tuning;
  if (flags.signalsFrom !== undefined) body.signals = loadSignals(flags.signalsFrom, chatId, flags.turn);
  if (flags.asOf) body.asOf = true;

  process.stderr.write(`${E.bold}Replaying recall${E.reset} for chat ${E.dim}${chatId}${E.reset} via ${E.dim}${url}${E.reset}\n`);

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    console.error(`${E.red}Could not reach Quilltap server at http://localhost:${port}: ${err.message}${E.reset}`);
    console.error(target.hint);
    process.exit(1);
  }

  let payload;
  try {
    payload = await res.json();
  } catch {
    console.error(`${E.red}Server returned a non-JSON response (status ${res.status})${E.reset}`);
    process.exit(1);
  }
  if (!res.ok || payload?.success === false) {
    console.error(`${E.red}Replay failed (status ${res.status}): ${payload?.error || payload?.message || 'unknown error'}${E.reset}`);
    if (Array.isArray(payload?.details)) {
      for (const issue of payload.details) {
        console.error(`  ${(issue.path || []).join('.') || '(body)'}: ${issue.message}`);
      }
    }
    process.exit(1);
  }

  const result = payload.data ?? payload;
  if (flags.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  console.log(`\n${C.bold}Chat${C.reset}      ${result.chatId}`);
  console.log(`${C.bold}Character${C.reset} ${result.characterName} ${C.dim}(${result.characterId})${C.reset}`);
  console.log(`${C.bold}Turn${C.reset}      ${result.turnIndex} of ${result.totalTurns}  ${C.dim}(clock ${result.clockIso})${C.reset}`);
  console.log(`${C.bold}Query${C.reset}     ${result.query}`);
  const s = result.signals;
  if (s) {
    const retro = s.retrospective ? `${C.green}retrospective${C.reset}` : `${C.dim}not retrospective${C.reset}`;
    const range = s.timeRange ? `${s.timeRange.from.slice(0, 10)} → ${s.timeRange.to.slice(0, 10)}` : '—';
    const entities = (s.entities || []).join(', ') || '—';
    console.log(`${C.bold}Signals${C.reset}   ${retro} · timeRange ${C.cyan}${range}${C.reset} · entities ${C.cyan}${entities}${C.reset}`);
  } else {
    console.log(`${C.bold}Signals${C.reset}   ${C.yellow}distillation failed — new path ran inert${C.reset}`);
  }

  const pinned = result.signalsPinned ? `${C.cyan}pinned${C.reset}` : `${C.dim}fresh distillation${C.reset}`;
  const asOf = result.asOf
    ? `${C.cyan}as of ${result.asOf}${C.reset} ${C.dim}(${result.excludedAfterAsOf} later memories left out)${C.reset}`
    : `${C.dim}whole corpus${C.reset}`;
  console.log(`${C.bold}Harness${C.reset}   signals ${pinned} · ${asOf}`);
  console.log(`${C.bold}Tuning${C.reset}    ${result.tuning === 'defaults' || !result.tuning ? `${C.dim}defaults${C.reset}` : `${C.yellow}${result.tuning}${C.reset}`} ${C.dim}(new path only)${C.reset}`);
  if (result.ringSource) {
    const source = result.ringSource === 'debug-log'
      ? `${C.dim}as of the turn, from its recall records${C.reset}`
      : `${C.yellow}the chat's current ring (no recall records that early)${C.reset}`;
    console.log(`${C.bold}Ring${C.reset}      ${(result.ring || []).length} recently whispered · ${source}`);
  }

  printPath('OLD PATH (episodic signals inert)', result.oldPath || [], result.oldHeadSize);
  printPath('NEW PATH (retrospective/window/entities live)', result.newPath || [], result.newHeadSize);
  if (Array.isArray(result.fallbackPath)) {
    printPath('TEXT FALLBACK (what the new path returns with no usable vector)', result.fallbackPath, result.newHeadSize);
  }
  printTrace(result.trace);
  console.log('');
}

module.exports = { handlers: { recallReplay }, options };
