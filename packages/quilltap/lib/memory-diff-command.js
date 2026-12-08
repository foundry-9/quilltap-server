'use strict';

const { resolveServerPort } = require('./lock-helpers');
const { palette } = require('./cli/colour');

// Escapes for each stream; each is empty when that stream may not carry colour.
const C = palette(process.stdout);
const E = palette(process.stderr);

/**
 * `quilltap memory-diff <chatId>` — dump existing memories for a chat and
 * stream a dry-run re-extraction from the running server, writing both to
 * JSON files for diffing.
 *
 * Read-only against the encrypted SQLite (memories table). The dry-run
 * extraction is performed by the running server via
 * POST /api/v1/chats/<chatId>?action=extract-memories-dry-run, which streams
 * NDJSON progress events. Nothing is persisted server-side.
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
    console.error(`Database not found: ${dbPath}`);
    process.exit(1);
  }

  let pepper;
  try {
    pepper = await loadDbKey(dataDir, passphrase);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    process.exit(1);
  }

  let db;
  try {
    db = openMainDb(dataDir, pepper, { readonly: true });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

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
        process.stderr.write(`${E.yellow}[warn] could not parse server line: ${line.slice(0, 200)}${E.reset}\n`);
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
    console.error('Usage: quilltap memory-diff <chatId> [--out <dir>] [--concurrency N]');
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

  if (!fs.existsSync(flags.out)) {
    try {
      fs.mkdirSync(flags.out, { recursive: true });
    } catch (err) {
      console.error(`Cannot create output directory ${flags.out}: ${err.message}`);
      process.exit(1);
    }
  }

  const existingPath = path.join(flags.out, `${chatId}-existing.json`);
  const extractedPath = path.join(flags.out, `${chatId}-extracted.json`);

  // -------- 1. Read existing memories from the encrypted DB ----------------
  process.stderr.write(`${E.bold}Reading existing memories${E.reset} for chat ${E.dim}${chatId}${E.reset}...\n`);
  const existing = await readExistingMemories(ctx, chatId);
  fs.writeFileSync(existingPath, JSON.stringify(existing, null, 2) + '\n');
  process.stderr.write(`  wrote ${E.green}${existing.length}${E.reset} memories to ${existingPath}\n`);

  // -------- 2. Stream dry-run re-extraction from the server ----------------
  const url =
    `http://localhost:${port}/api/v1/chats/${encodeURIComponent(chatId)}` +
    `?action=extract-memories-dry-run&concurrency=${flags.concurrency}`;
  process.stderr.write(
    `${C.bold}Streaming re-extraction${C.reset} (concurrency ${C.cyan}${flags.concurrency}${C.reset}) from ${C.dim}${url}${C.reset}\n`
  );

  let res;
  try {
    res = await fetch(url, { method: 'POST' });
  } catch (err) {
    console.error(`${E.red}Could not reach Quilltap server at http://localhost:${port}: ${err.message}${E.reset}`);
    console.error(target.hint);
    process.exit(1);
  }

  if (!res.ok) {
    let body;
    try {
      body = await res.text();
    } catch {
      body = '';
    }
    console.error(`${E.red}Server returned ${res.status}: ${body.slice(0, 500)}${E.reset}`);
    process.exit(1);
  }

  if (!res.body) {
    console.error(`${E.red}Server response had no body${E.reset}`);
    process.exit(1);
  }

  const candidates = [];
  let turnCount = 0;
  let totalCandidates = null;
  let fatal = null;

  await streamNdjson(res, (event) => {
    switch (event.type) {
      case 'start':
        turnCount = event.turnCount;
        process.stderr.write(`  re-extracting ${E.cyan}${turnCount}${E.reset} turns...\n`);
        break;
      case 'candidate':
        candidates.push(event);
        break;
      case 'turn':
        process.stderr.write(
          `  [${String(event.index + 1).padStart(String(turnCount).length)}/${turnCount}] ` +
          `turn ${C.dim}${event.sourceMessageId ?? '?'}${C.reset}: ` +
          `${C.green}${event.candidatesAdded}${C.reset} candidate(s)\n`
        );
        break;
      case 'fold':
        // The fold passes run after every turn, over the history a regenerate
        // would rebuild; their candidates arrive with turnIndex null.
        process.stderr.write(
          `  ${C.cyan}[${event.pass}]${C.reset} ${event.slices} slice(s): ` +
          `${C.green}${event.candidatesAdded}${C.reset} candidate(s)` +
          `${event.skippedReason ? ` ${C.dim}(${event.skippedReason})${C.reset}` : ''}\n`
        );
        break;
      case 'turn-error':
        process.stderr.write(
          `  ${C.red}[${event.index + 1}/${turnCount}] FAILED${C.reset}: ${event.error}\n`
        );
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
        process.stderr.write(`  ${E.yellow}[unknown event] ${JSON.stringify(event)}${E.reset}\n`);
    }
  });

  if (fatal) {
    console.error(`${E.red}Server reported fatal error: ${fatal}${E.reset}`);
    // Still write what we collected so the user can inspect partial output.
  }

  fs.writeFileSync(extractedPath, JSON.stringify(candidates, null, 2) + '\n');
  process.stderr.write(`  wrote ${E.green}${candidates.length}${E.reset} candidates to ${extractedPath}\n`);

  if (totalCandidates !== null && totalCandidates !== candidates.length) {
    process.stderr.write(
      `  ${C.yellow}note: server reported ${totalCandidates} total candidates but stream delivered ${candidates.length}${C.reset}\n`
    );
  }

  // -------- 3. Summary on stdout ------------------------------------------
  console.log(`${existing.length} existing → ${candidates.length} re-extracted`);

  if (fatal) process.exit(2);
}

module.exports = { handlers: { memoryDiff }, options };
