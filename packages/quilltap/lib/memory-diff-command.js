'use strict';

const { resolveServerPort } = require('./lock-helpers');
const { palette } = require('./cli/colour');
const { out } = require('./cli/output');
const { CliError, CliUsageError, codeForHttpStatus } = require('./cli/errors');

// Escapes for each stream; each is empty when that stream may not carry colour.
const C = palette(process.stdout);
const E = palette(process.stderr);

/**
 * `quilltap dev memory-diff <chatId>` — dump existing memories for a chat and
 * stream a dry-run re-extraction from the running server, writing both to
 * JSON files for diffing.
 *
 * Read-only against the encrypted SQLite (memories table). The dry-run
 * extraction is performed by the running server via
 * POST /api/v1/chats/<chatId>?action=extract-memories-dry-run, which streams
 * NDJSON progress events. Nothing is persisted server-side.
 *
 * Its data (under --json) is a summary of what it wrote: the two files, their
 * counts, and the turns the server re-extracted. A fatal error the server
 * reports mid-run still writes the partial files, then fails with
 * SERVER_ERROR carrying that summary as its details.
 */

const path = require('path');
const fs = require('fs');
const {
  printDefaultInstanceHint,
  loadDbKey,
  openMainDb,
} = require('./db-helpers');

/** The options memory-diff reads, from what the parser read (`input.flags`). */
function options(input) {
  const f = input.flags;
  return {
    out: f.out !== undefined ? f.out : process.cwd(),
    concurrency: f.concurrency !== undefined ? parseInt(f.concurrency, 10) : 4,
  };
}

function tryParseJsonColumn(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * Open quilltap.db read-only and return all memories for a chat. JSON
 * columns are parsed; the binary `embedding` column is dropped from output.
 */
async function readExistingMemories(ctx, chatId) {
  const resolved = ctx.instance();
  printDefaultInstanceHint(resolved);
  const { dataDir, passphrase } = resolved;
  const dbPath = path.join(dataDir, 'quilltap.db');
  if (!fs.existsSync(dbPath)) {
    throw new CliError('NOT_FOUND', `Database not found: ${dbPath}`);
  }

  const pepper = await loadDbKey(dataDir, passphrase);
  const db = openMainDb(dataDir, pepper, { readonly: true });

  let rows;
  try {
    rows = db.prepare(`
      SELECT id, characterId, aboutCharacterId, chatId, source, sourceMessageId,
             content, summary, keywords, tags, importance, reinforcementCount,
             lastReinforcedAt, relatedMemoryIds, reinforcedImportance,
             createdAt, updatedAt
      FROM memories
      WHERE chatId = ?
      ORDER BY createdAt
    `).all(chatId);
  } finally {
    db.close();
  }

  return rows.map(row => ({
    ...row,
    keywords: tryParseJsonColumn(row.keywords, []),
    tags: tryParseJsonColumn(row.tags, []),
    relatedMemoryIds: tryParseJsonColumn(row.relatedMemoryIds, []),
  }));
}

/**
 * Read NDJSON from a Response body, calling `onEvent` for every parsed line.
 * Tolerates split lines across chunks.
 */
async function streamNdjson(res, onEvent) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch (err) {
        out().warn('UNPARSEABLE_SERVER_LINE', `could not parse server line: ${line.slice(0, 200)}`, {
          text: `${E.yellow}[warn] could not parse server line: ${line.slice(0, 200)}${E.reset}`,
        });
        continue;
      }
      onEvent(event);
    }
  }
  // Flush any trailing partial line
  const tail = buffer.trim();
  if (tail) {
    try {
      onEvent(JSON.parse(tail));
    } catch {
      /* swallow */
    }
  }
}

async function memoryDiff(input, ctx) {
  const flags = options(input);
  const chatId = input.args[0];
  if (!chatId) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap dev memory-diff <chatId> [--out <dir>] [--concurrency N]');
  }

  const target = resolveServerPort({ port: ctx.globals.port, resolved: ctx.namedInstance() });
  const port = target.port;
  if (target.note) out().note(`${E.dim}${target.note}${E.reset}`);

  if (!fs.existsSync(flags.out)) {
    try {
      fs.mkdirSync(flags.out, { recursive: true });
    } catch (err) {
      throw new CliError('ERROR', `Cannot create output directory ${flags.out}: ${err.message}`);
    }
  }

  const existingPath = path.join(flags.out, `${chatId}-existing.json`);
  const extractedPath = path.join(flags.out, `${chatId}-extracted.json`);

  // -------- 1. Read existing memories from the encrypted DB ----------------
  out().note(`${E.bold}Reading existing memories${E.reset} for chat ${E.dim}${chatId}${E.reset}...`);
  const existing = await readExistingMemories(ctx, chatId);
  fs.writeFileSync(existingPath, JSON.stringify(existing, null, 2) + '\n');
  out().note(`  wrote ${E.green}${existing.length}${E.reset} memories to ${existingPath}`);

  // -------- 2. Stream dry-run re-extraction from the server ----------------
  const url =
    `http://localhost:${port}/api/v1/chats/${encodeURIComponent(chatId)}` +
    `?action=extract-memories-dry-run&concurrency=${flags.concurrency}`;
  out().note(
    `${C.bold}Streaming re-extraction${C.reset} (concurrency ${C.cyan}${flags.concurrency}${C.reset}) from ${C.dim}${url}${C.reset}`
  );

  let res;
  try {
    res = await fetch(url, { method: 'POST' });
  } catch (err) {
    throw new CliError('SERVER_UNREACHABLE', `Could not reach Quilltap server at http://localhost:${port}: ${err.message}`, {
      hint: target.hint,
    });
  }

  if (!res.ok) {
    let body;
    try {
      body = await res.text();
    } catch {
      body = '';
    }
    throw new CliError(codeForHttpStatus(res.status), `Server returned ${res.status}: ${body.slice(0, 500)}`);
  }

  if (!res.body) {
    throw new CliError('SERVER_ERROR', 'Server response had no body');
  }

  const candidates = [];
  let turnCount = 0;
  let totalCandidates = null;
  let fatal = null;
  let failedTurns = 0;

  await streamNdjson(res, (event) => {
    switch (event.type) {
      case 'start':
        turnCount = event.turnCount;
        out().note(`  re-extracting ${E.cyan}${turnCount}${E.reset} turns...`);
        break;
      case 'candidate':
        candidates.push(event);
        break;
      case 'turn':
        out().note(
          `  [${String(event.index + 1).padStart(String(turnCount).length)}/${turnCount}] ` +
          `turn ${C.dim}${event.sourceMessageId ?? '?'}${C.reset}: ` +
          `${C.green}${event.candidatesAdded}${C.reset} candidate(s)`
        );
        break;
      case 'fold':
        // The fold passes run after every turn, over the history a regenerate
        // would rebuild; their candidates arrive with turnIndex null.
        out().note(
          `  ${C.cyan}[${event.pass}]${C.reset} ${event.slices} slice(s): ` +
          `${C.green}${event.candidatesAdded}${C.reset} candidate(s)` +
          `${event.skippedReason ? ` ${C.dim}(${event.skippedReason})${C.reset}` : ''}`
        );
        break;
      case 'turn-error':
        // One turn failed; the run carries on with the rest.
        failedTurns++;
        out().errorLine(`  ${C.red}[${event.index + 1}/${turnCount}] FAILED${C.reset}: ${event.error}`);
        break;
      case 'ping':
        // Server-side heartbeat keeping the connection warm during long
        // first-turn LLM passes; nothing to display.
        break;
      case 'done':
        totalCandidates = event.totalCandidates;
        break;
      case 'fatal':
        fatal = event.error;
        break;
      default:
        out().warn('UNKNOWN_SERVER_EVENT', `unknown event from the server: ${JSON.stringify(event)}`, {
          text: `  ${E.yellow}[unknown event] ${JSON.stringify(event)}${E.reset}`,
        });
    }
  });

  // On a fatal error, still write what we collected so the user can inspect
  // partial output; the command fails below, once the files are written.
  fs.writeFileSync(extractedPath, JSON.stringify(candidates, null, 2) + '\n');
  out().note(`  wrote ${E.green}${candidates.length}${E.reset} candidates to ${extractedPath}`);

  if (totalCandidates !== null && totalCandidates !== candidates.length) {
    out().warn(
      'CANDIDATE_COUNT_MISMATCH',
      `server reported ${totalCandidates} total candidates but stream delivered ${candidates.length}`,
      { text: `  ${C.yellow}note: server reported ${totalCandidates} total candidates but stream delivered ${candidates.length}${C.reset}` },
    );
  }

  // -------- 3. Summary on stdout ------------------------------------------
  out().line(`${existing.length} existing → ${candidates.length} re-extracted`);

  const summary = {
    chatId,
    existingFile: existingPath,
    existingCount: existing.length,
    extractedFile: extractedPath,
    extractedCount: candidates.length,
    serverReportedCount: totalCandidates,
    turns: turnCount,
    failedTurns,
  };
  if (fatal) {
    throw new CliError('SERVER_ERROR', `Server reported fatal error: ${fatal}`, {
      details: summary,
    });
  }
  return summary;
}

module.exports = { handlers: { memoryDiff }, options };
