'use strict';

const fs = require('fs');
const path = require('path');
const {
  openMainDb,
  openLlmLogsDb,
  openMountIndexDb,
  openEncryptedDb,
  UUID_RE,
  ambiguous,
  resolveCharacter,
  resolveCharactersByAlias,
  readVaultAliases,
  matchByName,
  resolveChat,
  decodeText,
  cliCore,
  printDefaultInstanceHint,
  loadDbKey,
} = require('./db-helpers');
const { getLockStatus, heldByCliCommand, acquireWriteLock, releaseWriteLock } = require('./lock-helpers');
const { LONG_TIMEOUT_MS } = require('./cli/server-client');
const { out, result, makePage, listBounds, pageOf } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');

// The schema reference, as a link that resolves outside a source checkout.
// GitHub heading anchors: lowercase, spaces → dashes, most punctuation dropped.
// Underscores are preserved, so `### chat_messages` → `#chat_messages`.
const DDL_URL = 'https://github.com/foundry-9/quilltap-server/blob/main/docs/developer/DDL.md';

function ddlAnchor(tableName) {
  return `${DDL_URL}#${tableName.toLowerCase()}`;
}

// ---------- the server ----------

/**
 * The running server's client for a verb that calls it (lib/cli/server-client.js
 * through the dispatcher's `ctx.server`): found from --server-url,
 * QUILLTAP_URL, --port or the instance's lock, and checked against that lock.
 * `need` is 'always' for a form that cannot run without it. `ctx.cli` is the
 * dispatcher's context.
 */
function serverFor(ctx, need = null) {
  return ctx.cli.server(need ? { need } : {});
}

/** SQL LIMIT for a list bound: -1 (no limit) under --all. */
function sqlLimit(limit) {
  return limit === null ? -1 : limit;
}

/** A list result whose total is known. */
function listResult(data, rows, { limit, offset, total }) {
  return result(data, { page: makePage({ limit, offset, returned: rows.length, total }) });
}

function asInt(v, dflt) {
  if (v === undefined || v === true) return dflt;
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : dflt;
}

function asBool(v) {
  return v === true || v === 'true' || v === '1';
}

// ---------- output ----------

/** A line of the text result (through the sink). */
function say(...parts) {
  out().line(...parts);
}

function printTable(rows) {
  if (!rows || rows.length === 0) {
    say('(no results)');
    return;
  }
  out().table(rows);
}

function truncate(s, n) {
  if (s == null) return '';
  const str = String(s);
  if (str.length <= n) return str;
  return str.slice(0, n) + `… (+${str.length - n} chars)`;
}

function printRecord(label, row) {
  say(`── ${label} ──`);
  for (const [k, v] of Object.entries(row)) {
    if (v == null) continue;
    if (typeof v === 'string' && v.length > 80) {
      say(`  ${k}:`);
      for (const line of v.split('\n')) say(`    ${line}`);
    } else {
      say(`  ${k}: ${v}`);
    }
  }
}

// ---------- verb: schema ----------

function cmdSchema(input, ctx) {
  const { flags, args: positional } = input;
  const json = out().json;

  if (flags.grep) {
    return schemaGrep(String(flags.grep), { json, ctx });
  }

  const table = positional[0];
  if (!table) {
    return schemaOverview({ json, ctx });
  }
  return schemaForTable(table, { json, ctx });
}

const DB_ORDER = ['main', 'logs', 'mount'];

function getAllTables(db) {
  return db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r => r.name);
}

/**
 * Each database's tables, from `sqlite_master`, sorted, `sqlite_*` left out.
 * A database that cannot be opened is absent from the answer.
 */
function listTables(ctx) {
  const openers = { main: ctx.openMain, logs: ctx.openLogs, mount: ctx.openMounts };
  const out = {};
  for (const which of DB_ORDER) {
    let db;
    try { db = openers[which](); } catch { continue; }
    try {
      out[which] = getAllTables(db).filter(t => !t.startsWith('sqlite_'));
    } finally {
      try { db.close(); } catch {}
    }
  }
  return out;
}

function getTableInfo(db, table) {
  return db.prepare(`PRAGMA table_info("${table.replace(/"/g, '""')}")`).all();
}

function getForeignKeys(db, table) {
  return db.prepare(`PRAGMA foreign_key_list("${table.replace(/"/g, '""')}")`).all();
}

function getIndexes(db, table) {
  return db.prepare(`PRAGMA index_list("${table.replace(/"/g, '""')}")`).all();
}

function schemaForTable(table, { json, ctx }) {
  // Main, then the LLM logs, then the mount index: the first that holds the
  // table answers. A database that cannot be opened is skipped.
  for (const which of DB_ORDER) {
    const opener = which === 'logs' ? ctx.openLogs : which === 'mount' ? ctx.openMounts : ctx.openMain;
    let db;
    try { db = opener(); } catch { continue; }
    try {
      const tables = new Set(getAllTables(db));
      if (!tables.has(table)) continue;
      const cols = getTableInfo(db, table);
      const fks = getForeignKeys(db, table);
      const idxs = getIndexes(db, table);

      const data = { database: which, table, columns: cols, foreignKeys: fks, indexes: idxs };
      if (json) return data;

      say(`Table: ${table}  (database: ${which})`);
      say('');
      say('Columns:');
      const rows = cols.map(c => ({
        name: c.name,
        type: c.type,
        notNull: c.notnull ? 'NOT NULL' : '',
        default: c.dflt_value === null ? '' : c.dflt_value,
        pk: c.pk ? `pk${c.pk > 1 ? '(' + c.pk + ')' : ''}` : '',
      }));
      out().table(rows);
      if (fks.length) {
        say('Foreign keys:');
        out().table(fks.map(f => ({ from: f.from, to: `${f.table}.${f.to}`, onDelete: f.on_delete, onUpdate: f.on_update })));
      }
      if (idxs.length) {
        say('Indexes:');
        for (const idx of idxs) {
          const cols = db.prepare(`PRAGMA index_info("${idx.name.replace(/"/g, '""')}")`).all().map(c => c.name).join(', ');
          say(`  ${idx.unique ? 'UNIQUE ' : ''}${idx.name} (${cols})`);
        }
      }
      say('');
      say(`Schema reference: ${ddlAnchor(table)}`);
      return data;
    } finally {
      try { db.close(); } catch {}
    }
  }
  throw new CliError('NOT_FOUND', `Table '${table}' not found in any database.`);
}

function schemaOverview({ json, ctx }) {
  const databases = listTables(ctx);
  const data = { databases };
  if (json) return data;

  for (const [which, tables] of Object.entries(databases)) {
    say(`── ${which} database (${tables.length} tables) ──`);
    for (const t of tables) say(`  ${t}`);
    say('');
  }
  say("Use `quilltap db schema <table>` for column details, or `quilltap db schema --grep <text>` to search.");
  return data;
}

function schemaGrep(needle, { json, ctx }) {
  const lc = needle.toLowerCase();
  const matches = [];
  for (const [which, opener] of [['main', ctx.openMain], ['logs', ctx.openLogs], ['mount', ctx.openMounts]]) {
    let db;
    try { db = opener(); } catch { continue; }
    try {
      const tables = getAllTables(db);
      for (const t of tables) {
        const tableHit = t.toLowerCase().includes(lc);
        const cols = getTableInfo(db, t);
        const colHits = cols.filter(c => c.name.toLowerCase().includes(lc));
        if (tableHit || colHits.length) {
          matches.push({
            database: which,
            table: t,
            tableMatch: tableHit,
            columns: tableHit && colHits.length === 0 ? cols.map(c => c.name) : colHits.map(c => c.name),
          });
        }
      }
    } finally {
      try { db.close(); } catch {}
    }
  }

  const data = { query: needle, matches };
  if (json) return data;

  if (matches.length === 0) {
    say(`No tables or columns matching '${needle}'.`);
    return data;
  }
  for (const m of matches) {
    const flag = m.tableMatch ? '*' : ' ';
    say(`${flag} ${m.database}: ${m.table}`);
    for (const c of m.columns) say(`      .${c}`);
  }
  say('');
  say('(* = table name matched; columns shown are matched columns, or all columns if the whole table matched)');
  return data;
}

// ---------- verb: find ----------

function cmdFind(input, ctx) {
  const { flags, args: positional } = input;
  const [kind, ...words] = positional;
  if (!kind) throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap db find <character|chat|project> [query]');
  const json = out().json;
  const bounds = listBounds(flags);
  const query = words.join(' ');

  if (kind === 'character') return findCharacters(query, { json, bounds, ctx });
  if (kind === 'chat') return findChats(query, { json, bounds, ctx });
  if (kind === 'project') return findProjects(query, { json, bounds, ctx });
  throw new CliUsageError('BAD_VALUE', `Unknown find kind: ${kind}. Try character|chat|project.`);
}

function findCharacters(query, { json, bounds, ctx }) {
  const { limit, offset } = bounds;
  // Aliases live in each character's vault `properties.json` post-4.6, not on
  // the `characters` row, so name matching comes from the main DB and alias
  // matching/display comes from the mount-index DB.
  const db = ctx.openMain();
  let mounts = null;
  try {
    mounts = ctx.openMounts();
  } catch {
    mounts = null; // mount-index DB absent — name-only matching, no aliases
  }
  try {
    const SELECT_COLS =
      'SELECT id, name, npc, isFavorite, controlledBy, characterDocumentMountPointId AS mp FROM characters';
    let rows;
    let page;
    if (!query) {
      rows = db.prepare(`${SELECT_COLS} ORDER BY name LIMIT ? OFFSET ?`).all(sqlLimit(limit), offset);
      const total = db.prepare('SELECT count(*) AS n FROM characters').get().n;
      page = makePage({ limit, offset, returned: rows.length, total });
    } else if (UUID_RE.test(query)) {
      ({ rows, page } = pageOf(db.prepare(`${SELECT_COLS} WHERE id = ?`).all(query), bounds));
    } else {
      // Names are compared under the server's fold in JavaScript: SQLite's
      // LOWER() folds ASCII only, so "élodie" missed "Élodie" (#561).
      const byName = matchByName(db.prepare(`${SELECT_COLS} ORDER BY name`).all(), 'name', query).partial;
      const seen = new Set(byName.map((r) => r.id));
      const all = [...byName];
      // Fold in alias matches from the vault, then re-fetch their rows so the
      // output columns stay uniform.
      for (const m of resolveCharactersByAlias(db, mounts, query)) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        const r = db.prepare(`${SELECT_COLS} WHERE id = ?`).get(m.id);
        if (r) all.push(r);
      }
      ({ rows, page } = pageOf(all, bounds));
    }

    // Attach vault-sourced aliases for display and drop the internal mount id.
    const enriched = rows.map(({ mp, ...rest }) => ({
      ...rest,
      aliases: readVaultAliases(mounts, mp),
    }));

    if (!json) {
      printTable(
        enriched.map((r) => ({
          ...r,
          aliases: r.aliases.length ? r.aliases.join(', ') : '',
        })),
      );
    }
    return result(enriched, { page });
  } finally {
    if (mounts) { try { mounts.close(); } catch {} }
    db.close();
  }
}

/**
 * One kind of `find` over a single table: everything (newest or by name), one
 * id, or the rows of `listed` whose `field` contains the query under the
 * server's name fold (SQLite's LOWER() folds ASCII only, #561), a page at a
 * time.
 */
function findInTable(db, { json, bounds, query, all, byId, listed, field, count }) {
  const { limit, offset } = bounds;
  let rows;
  let page;
  if (!query) {
    rows = db.prepare(`${all} LIMIT ? OFFSET ?`).all(sqlLimit(limit), offset);
    page = makePage({ limit, offset, returned: rows.length, total: db.prepare(count).get().n });
  } else if (UUID_RE.test(query)) {
    ({ rows, page } = pageOf(db.prepare(byId).all(query), bounds));
  } else {
    ({ rows, page } = pageOf(matchByName(db.prepare(listed).all(), field, query).partial, bounds));
  }
  if (!json) printTable(rows);
  return result(rows, { page });
}

function findChats(query, { json, bounds, ctx }) {
  const db = ctx.openMain();
  try {
    return findInTable(db, {
      json, bounds, query,
      all: 'SELECT id, title, chatType, messageCount, lastMessageAt FROM chats ORDER BY lastMessageAt DESC',
      byId: 'SELECT id, title, chatType, projectId, messageCount, lastMessageAt FROM chats WHERE id = ?',
      listed: 'SELECT id, title, chatType, projectId, messageCount, lastMessageAt FROM chats ORDER BY lastMessageAt DESC',
      field: 'title',
      count: 'SELECT count(*) AS n FROM chats',
    });
  } finally {
    db.close();
  }
}

function findProjects(query, { json, bounds, ctx }) {
  const db = ctx.openMain();
  try {
    return findInTable(db, {
      json, bounds, query,
      all: 'SELECT id, name, createdAt FROM projects ORDER BY name',
      byId: 'SELECT id, name, description, createdAt FROM projects WHERE id = ?',
      listed: 'SELECT id, name, createdAt FROM projects ORDER BY name',
      field: 'name',
      count: 'SELECT count(*) AS n FROM projects',
    });
  } finally {
    db.close();
  }
}

// ---------- verb: messages ----------

function cmdMessages(input, ctx) {
  const { flags } = input;
  const json = out().json;
  const last = asInt(flags.last, 20);
  if (!flags.chat) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap db messages --chat <id|title> [--last N] [--full] [--from <participant>] [--type <type>]');
  }

  const db = ctx.openMain();
  try {
    const chat = resolveChat(db, String(flags.chat));
    const conditions = ['chatId = ?'];
    const params = [chat.id];
    if (flags.from) { conditions.push('participantId = ?'); params.push(String(flags.from)); }
    if (flags.type) { conditions.push('type = ?'); params.push(String(flags.type)); }

    const totalRow = db.prepare(`SELECT count(*) AS n FROM chat_messages WHERE ${conditions.join(' AND ')}`).get(...params);
    const sql = `
      SELECT id, createdAt, role, type, systemSender, participantId, content
      FROM chat_messages WHERE ${conditions.join(' AND ')}
      ORDER BY createdAt DESC LIMIT ?
    `;
    params.push(last);
    const rows = db.prepare(sql).all(...params).reverse(); // oldest first

    // `content` may be a brotli BLOB (see decodeText in lib/db-helpers.js). Decode before
    // anything prints or JSON-serializes it — a raw BLOB prints as binary and
    // JSON.stringify turns it into a byte array.
    for (const r of rows) r.content = decodeText(r.content);

    const data = { chat, total: totalRow.n, returned: rows.length, messages: rows };
    if (json) return data;

    say(`Chat: ${chat.title} (${chat.id}) — showing ${rows.length} of ${totalRow.n} matching messages`);
    // The table cuts each cell at 120 characters; the global --full lifts it.
    const summary = rows.map(r => ({
      createdAt: r.createdAt,
      id: r.id,
      role: r.role,
      type: r.type,
      from: r.systemSender || r.participantId || '',
      content: r.content,
    }));
    printTable(summary);
    return data;
  } finally {
    db.close();
  }
}

// ---------- verb: logs ----------

function cmdLogs(input, ctx) {
  const { flags } = input;
  const json = out().json;
  // `--tail N` is the most recent N logs: N is that mode's limit, and --limit
  // and --all do not apply to it (as --limit did not before).
  const tailMode = !flags.message && !flags.chat && !flags.character && Boolean(flags.tail);
  const bounds = tailMode
    ? { limit: asInt(flags.tail, 20), offset: flags.offset !== undefined ? Number(flags.offset) : 0 }
    : listBounds(flags);
  const { limit, offset } = bounds;

  const logsDb = ctx.openLogs();
  try {
    let where;
    let param;
    let cols;
    if (flags.message) {
      where = 'messageId = ?';
      param = String(flags.message);
      cols = 'id, createdAt, type, provider, modelName, chatId, characterId, durationMs';
    } else if (flags.chat) {
      // need to resolve chat from main DB if a name was given
      let chatId = String(flags.chat);
      if (!UUID_RE.test(chatId)) {
        const main = ctx.openMain();
        try {
          chatId = resolveChat(main, chatId).id;
        } finally {
          main.close();
        }
      }
      where = 'chatId = ?';
      param = chatId;
      cols = 'id, createdAt, type, provider, modelName, messageId, characterId, durationMs';
    } else if (flags.character) {
      const main = ctx.openMain();
      let c;
      try { c = resolveCharacter(main, String(flags.character), ctx.openMounts); } finally { main.close(); }
      where = 'characterId = ?';
      param = c.id;
      cols = 'id, createdAt, type, provider, modelName, chatId, messageId, durationMs';
    } else if (tailMode) {
      where = null;
      cols = 'id, createdAt, type, provider, modelName, chatId, messageId, characterId, durationMs';
    } else {
      throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap db logs (--chat <id|title> | --message <id> | --character <id|name> | --tail N) [--limit N]');
    }
    const whereSql = where ? `WHERE ${where}` : '';
    const params = where ? [param] : [];
    const rows = logsDb.prepare(
      `SELECT ${cols} FROM llm_logs ${whereSql} ORDER BY createdAt DESC LIMIT ? OFFSET ?`
    ).all(...params, sqlLimit(limit), offset);
    const total = logsDb.prepare(`SELECT count(*) AS n FROM llm_logs ${whereSql}`).get(...params).n;
    if (!json) printTable(rows);
    return listResult(rows, rows, { limit, offset, total });
  } finally {
    logsDb.close();
  }
}

// ---------- verb: message (single record) ----------

function cmdMessage(input, ctx) {
  const { flags, args: positional } = input;
  const id = positional[0];
  if (!id) throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap db message <id> [--rendered]');
  const json = out().json;
  const rendered = asBool(flags.rendered);

  const db = ctx.openMain();
  try {
    const row = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(id);
    if (!row) throw new CliError('NOT_FOUND', `No chat_message with id ${id}`);

    // The three large text columns may be brotli BLOBs (see decodeText in lib/db-helpers.js).
    // Decode before anything prints or JSON-serializes them. (`context` held
    // only the retired context-summary rows, which 4.17 deleted.)
    for (const col of ['content', 'opaqueContent', 'description']) {
      if (col in row) row[col] = decodeText(row[col]);
    }

    if (json) return row;

    printRecord(`Message ${row.id}`, {
      chatId: row.chatId,
      createdAt: row.createdAt,
      role: row.role,
      type: row.type,
      systemSender: row.systemSender,
      participantId: row.participantId,
      provider: row.provider,
      modelName: row.modelName,
      tokenCount: row.tokenCount,
    });
    say('');
    say('── Content ──');
    say(row.content || '(empty)');
    if (rendered && row.renderedHtml) {
      say('');
      say('── Rendered HTML ──');
      say(row.renderedHtml);
    }
    return row;
  } finally {
    db.close();
  }
}

// ---------- verb: log (single record) ----------

function cmdLog(input, ctx) {
  const { flags, args: positional } = input;
  const id = positional[0];
  if (!id) throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap db log <id> [--field request|response|both]');
  const json = out().json;
  const field = flags.field || 'both';

  const db = ctx.openLogs();
  try {
    const row = db.prepare('SELECT * FROM llm_logs WHERE id = ?').get(id);
    if (!row) throw new CliError('NOT_FOUND', `No llm_log with id ${id}`);

    // request/response may be brotli BLOBs (see decodeText in lib/db-helpers.js). Decode
    // before anything reads, prints or JSON-serializes them — a raw BLOB
    // would print as binary and JSON.stringify as a byte array.
    row.request = decodeText(row.request);
    row.response = decodeText(row.response);

    if (json) return row;

    let finishReason = null;
    try {
      const parsed = typeof row.response === 'string' ? JSON.parse(row.response) : row.response;
      if (parsed && typeof parsed.finishReason === 'string') finishReason = parsed.finishReason;
    } catch { /* leave null */ }

    printRecord(`LLM log ${row.id}`, {
      createdAt: row.createdAt,
      type: row.type,
      provider: row.provider,
      modelName: row.modelName,
      chatId: row.chatId,
      messageId: row.messageId,
      characterId: row.characterId,
      durationMs: row.durationMs,
      finishReason,
      usage: row.usage,
      cacheUsage: row.cacheUsage,
    });
    if (field === 'request' || field === 'both') {
      say('');
      say('── Request ──');
      say(row.request);
    }
    if (field === 'response' || field === 'both') {
      say('');
      say('── Response ──');
      say(row.response);
    }
    return row;
  } finally {
    db.close();
  }
}

// ---------- verb: memories ----------

function cmdMemories(input, ctx) {
  const { flags } = input;
  const json = out().json;
  if (!flags.character) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: quilltap db memories --character <id|name> [--about <id|name>] [--source AUTO|MANUAL|CONSOLIDATED] [--tier hot|cold] [--limit N]');
  }
  const tier = flags.tier === undefined ? null : String(flags.tier).toLowerCase();
  if (tier !== null && tier !== 'hot' && tier !== 'cold') {
    throw new CliUsageError('BAD_VALUE', `--tier must be hot or cold (got '${flags.tier === true ? '' : flags.tier}')`);
  }
  const { limit, offset } = listBounds(flags);
  // The fuller tool for the same rows (spec 4.17 CLI surface, §5.7): one line
  // on stderr, nothing under --quiet.
  out().note(`Hint: "quilltap memories ls --character ${flags.character}" lists memories with more filters and sorts.`);

  const db = ctx.openMain();
  try {
    // Instances that predate the memory tiers have no `tier` column: every
    // row reads as hot there.
    let hasTier = false;
    try {
      hasTier = db.prepare("PRAGMA table_info('memories')").all().some((c) => c.name === 'tier');
    } catch { /* treat as absent */ }
    const holder = resolveCharacter(db, String(flags.character), ctx.openMounts);
    const conditions = ['characterId = ?'];
    const params = [holder.id];
    if (flags.about) {
      const a = resolveCharacter(db, String(flags.about), ctx.openMounts);
      conditions.push('aboutCharacterId = ?');
      params.push(a.id);
    }
    if (flags.source) {
      conditions.push('source = ?');
      params.push(String(flags.source).toUpperCase());
    }
    if (tier) {
      if (hasTier) conditions.push(tier === 'hot' ? "COALESCE(tier, 'hot') = 'hot'" : "tier = 'cold'");
      else if (tier === 'cold') conditions.push('0');
    }
    const tierSelect = hasTier ? "COALESCE(tier, 'hot') AS tier" : "'hot' AS tier";
    const rows = db.prepare(`
      SELECT id, createdAt, source, ${tierSelect}, importance, reinforcementCount,
             aboutCharacterId, chatId, summary
      FROM memories WHERE ${conditions.join(' AND ')}
      ORDER BY createdAt DESC LIMIT ? OFFSET ?
    `).all(...params, sqlLimit(limit), offset);

    const totalRow = db.prepare(`SELECT count(*) AS n FROM memories WHERE ${conditions.join(' AND ')}`).get(...params);

    const data = { holder, total: totalRow.n, returned: rows.length, memories: rows };
    const res = listResult(data, rows, { limit, offset, total: totalRow.n });
    if (json) return res;

    say(`Memories held by ${holder.name} (${holder.id})${tier ? ` [${tier}]` : ''} — ${rows.length} of ${totalRow.n}`);
    printTable(rows.map(r => ({
      createdAt: r.createdAt,
      id: r.id,
      src: r.source,
      tier: r.tier,
      imp: r.importance,
      rein: r.reinforcementCount,
      about: r.aboutCharacterId === holder.id ? 'self' : (r.aboutCharacterId || ''),
      summary: truncate(r.summary, 100),
    })));
    return res;
  } finally {
    db.close();
  }
}

// ---------- verb: characters ----------

// Single-file vault documents the character-properties overlay manages. Must
// stay in sync with `CHARACTER_VAULT_DESCRIPTORS` in
// lib/database/repositories/vault-overlay/. Post-4.6-cutover the vault is the
// only home for these fields.
//
// REQUIRED files are written unconditionally by `writeCharacterVaultManagedFields`
// (empty string when the field is blank), so a healthy character always has all
// of them. The physical-* pair is OPTIONAL: the writer skips both when the
// character has no physicalDescription. It writes them as a pair, so having
// exactly one of the two is an inconsistency worth flagging.
const REQUIRED_VAULT_SINGLE_FILES = [
  'properties.json',
  'identity.md',
  'description.md',
  'personality.md',
  'example-dialogues.md',
];
// manifesto is nullable/optional. The full-projection writer writes an empty
// manifesto.md when the field is blank, but the patch-level write overlay only
// writes it when a patch carries a `manifesto` key — so a perfectly valid
// character can simply lack the file. On read, absent == empty == null, so we
// report manifesto's presence but never count its absence as "missing" or let
// it block. (Treated like the physical-* pair: optional, surfaced, not required.)
const OPTIONAL_VAULT_SINGLE_FILES = [
  'manifesto.md',
];
const PHYSICAL_VAULT_FILES = [
  'physical-description.md',
  'physical-prompts.json',
];

function safeJsonArray(raw) {
  if (raw == null || raw === '') return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function normalizeEmpty(v) {
  if (v == null) return '';
  return v;
}

function inspectCharacterVault(row, mounts) {
  // `flag` / `*Db` / divergence reporting only make sense before the 4.6
  // vault cutover, when the DB still carried the content columns. After
  // the cutover the columns are gone and the vault is the only source of
  // truth — `row` won't carry them. Treat them as null and skip the
  // divergence check; the file-presence count is still useful.
  const preCutover = row.identity !== undefined
    || row.description !== undefined
    || row.systemPrompts !== undefined;

  const status = {
    id: row.id,
    name: row.name,
    flag: row.readPropertiesFromDocumentStore == null
      ? null
      : Number(row.readPropertiesFromDocumentStore),
    mountPointId: row.characterDocumentMountPointId || null,
    vault: 'missing',
    presentSingleFiles: 0,
    expectedSingleFiles: REQUIRED_VAULT_SINGLE_FILES.length,
    missingSingleFiles: [],
    manifestoPresent: false,   // optional single file: present or not, both valid
    physicalFilesPresent: 0,   // 0, 1, or 2 of the optional physical-* pair
    physicalInconsistent: false,
    promptsVault: 0,
    promptsDb: 0,
    scenariosVault: 0,
    scenariosDb: 0,
    wardrobeVault: 0,
    diverged: [],
    issue: null,
    preCutover,
  };

  if (preCutover) {
    status.promptsDb = safeJsonArray(row.systemPrompts).length;
    status.scenariosDb = safeJsonArray(row.scenarios).length;
  }

  if (!row.characterDocumentMountPointId) {
    status.issue = 'no vault';
    return status;
  }

  status.vault = 'present';
  const mountPointId = row.characterDocumentMountPointId;

  // One-shot listing of every link for this vault; the rest is just lookups.
  const links = mounts.prepare(
    'SELECT relativePath, fileId FROM doc_mount_file_links WHERE mountPointId = ?'
  ).all(mountPointId);
  const byPath = new Map();
  for (const link of links) {
    byPath.set(link.relativePath.toLowerCase(), link);
  }

  for (const p of REQUIRED_VAULT_SINGLE_FILES) {
    if (byPath.has(p)) {
      status.presentSingleFiles++;
    } else {
      status.missingSingleFiles.push(p);
    }
  }

  // Manifesto is optional: report presence, never require it.
  status.manifestoPresent = OPTIONAL_VAULT_SINGLE_FILES.every((p) => byPath.has(p));

  // Physical-* files are optional (a character may legitimately have no
  // physical description). Both-or-neither is healthy; exactly one is not.
  status.physicalFilesPresent = PHYSICAL_VAULT_FILES.filter((p) => byPath.has(p)).length;
  status.physicalInconsistent = status.physicalFilesPresent === 1;

  for (const [p] of byPath) {
    if (p.startsWith('prompts/') && p.endsWith('.md')) status.promptsVault++;
    else if (p.startsWith('scenarios/') && p.endsWith('.md')) status.scenariosVault++;
    else if (p.startsWith('wardrobe/') && p.endsWith('.md')) status.wardrobeVault++;
  }

  // Compare vault contents to DB row for each managed field where the
  // corresponding file is actually present. Only meaningful pre-cutover;
  // post-cutover the DB no longer carries the columns to compare against.
  if (preCutover) {
    const docStmt = mounts.prepare(
      'SELECT content FROM doc_mount_documents WHERE fileId = ?'
    );
    const readVault = (relPath) => {
      const link = byPath.get(relPath);
      if (!link) return null;
      const doc = docStmt.get(link.fileId);
      return doc ? doc.content : null;
    };

    const mdFields = [
      ['identity.md', 'identity'],
      ['description.md', 'description'],
      ['manifesto.md', 'manifesto'],
      ['personality.md', 'personality'],
      ['example-dialogues.md', 'exampleDialogues'],
    ];
    for (const [vaultPath, dbField] of mdFields) {
      const vault = readVault(vaultPath);
      if (vault === null) continue;
      const db = row[dbField] ?? '';
      if (vault !== db) status.diverged.push(dbField);
    }

    const propsRaw = readVault('properties.json');
    if (propsRaw !== null) {
      try {
        const props = JSON.parse(propsRaw);
        const scalarChecks = [
          ['pronouns', row.pronouns],
          ['title', row.title],
          ['firstMessage', row.firstMessage],
          ['talkativeness', row.talkativeness],
        ];
        for (const [k, dbVal] of scalarChecks) {
          if (normalizeEmpty(props[k]) !== normalizeEmpty(dbVal)) {
            status.diverged.push(k);
          }
        }
        const vaultAliases = JSON.stringify(Array.isArray(props.aliases) ? props.aliases : []);
        const dbAliases = JSON.stringify(safeJsonArray(row.aliases));
        if (vaultAliases !== dbAliases) status.diverged.push('aliases');
        // systemTransparency: tristate (0 / 1 / null), only reported if vault has it
        if (props.systemTransparency !== undefined) {
          if ((props.systemTransparency ?? null) !== (row.systemTransparency ?? null)) {
            status.diverged.push('systemTransparency');
          }
        }
      } catch {
        status.diverged.push('properties.json:unparseable');
      }
    }

    const physArr = safeJsonArray(row.physicalDescriptions);
    const primary = physArr[0] || null;
    const physMd = readVault('physical-description.md');
    if (physMd !== null) {
      const dbVal = primary && primary.fullDescription != null ? primary.fullDescription : '';
      if (physMd !== dbVal) status.diverged.push('physicalDescription.fullDescription');
    }
    const physJsonRaw = readVault('physical-prompts.json');
    if (physJsonRaw !== null) {
      try {
        const physJson = JSON.parse(physJsonRaw);
        const promptChecks = [
          ['short', primary?.shortPrompt],
          ['medium', primary?.mediumPrompt],
          ['long', primary?.longPrompt],
          ['complete', primary?.completePrompt],
        ];
        for (const [k, dbVal] of promptChecks) {
          if (normalizeEmpty(physJson[k]) !== normalizeEmpty(dbVal)) {
            status.diverged.push(`physical.${k}Prompt`);
          }
        }
      } catch {
        status.diverged.push('physical-prompts.json:unparseable');
      }
    }

    if (status.promptsVault !== status.promptsDb) {
      status.diverged.push(`systemPrompts:count(vault=${status.promptsVault},db=${status.promptsDb})`);
    }
    if (status.scenariosVault !== status.scenariosDb) {
      status.diverged.push(`scenarios:count(vault=${status.scenariosVault},db=${status.scenariosDb})`);
    }
  }

  const anyContent = status.presentSingleFiles > 0
    || status.manifestoPresent
    || status.physicalFilesPresent > 0
    || status.promptsVault > 0
    || status.scenariosVault > 0
    || status.wardrobeVault > 0;
  if (!anyContent) {
    status.issue = 'vault empty';
  } else if (status.missingSingleFiles.length > 0) {
    status.issue = `${status.missingSingleFiles.length} required files missing`;
  } else if (status.physicalInconsistent) {
    status.issue = 'physical files incomplete (1 of 2)';
  } else if (status.diverged.length > 0) {
    status.issue = `diverged (${status.diverged.length})`;
  } else if (!preCutover) {
    status.issue = 'ok (post-cutover, vault is canonical)';
  } else if (status.flag === 1) {
    status.issue = 'ok (vault authoritative)';
  } else {
    status.issue = 'ok (db matches vault)';
  }
  return status;
}

function cmdCharactersStatus(flags, ctx) {
  const json = out().json;
  // The bound pages the characters listed, after --diverged / --blocked; the
  // summary counts every character scanned.
  const bounds = listBounds(flags);
  const onlyDiverged = asBool(flags.diverged);
  const onlyBlocked = asBool(flags.blocked);
  const idQuery = flags.id ? String(flags.id) : null;

  const main = ctx.openMain();
  const mounts = ctx.openMounts();
  try {
    // Probe the schema so this verb works both pre- and post-cutover: after
    // the 4.6 migration the content columns are gone, so we can only ask
    // for what's there.
    const existing = new Set(
      main.prepare('PRAGMA table_info(characters)')
        .all()
        .map(r => r.name)
    );
    const wanted = [
      'id', 'name', 'characterDocumentMountPointId', 'systemTransparency',
      'readPropertiesFromDocumentStore',
      'identity', 'description', 'manifesto', 'personality', 'exampleDialogues',
      'pronouns', 'aliases', 'title', 'firstMessage', 'talkativeness',
      'physicalDescriptions', 'systemPrompts', 'scenarios',
    ];
    const cols = wanted.filter(c => existing.has(c));
    let sql = `SELECT ${cols.join(', ')} FROM characters`;
    const params = [];
    if (idQuery) {
      const c = resolveCharacter(main, idQuery, ctx.openMounts);
      sql += ' WHERE id = ?';
      params.push(c.id);
    } else {
      sql += ' ORDER BY name';
    }
    const rows = main.prepare(sql).all(...params);

    const all = rows.map(r => inspectCharacterVault(r, mounts));
    const filtered = all.filter(s => {
      if (onlyBlocked && !(s.issue && (s.issue === 'no vault' || s.issue === 'vault empty' || s.issue.endsWith(' files missing')))) {
        return false;
      }
      if (onlyDiverged && s.diverged.length === 0 && (!s.missingSingleFiles || s.missingSingleFiles.length === 0)) {
        return false;
      }
      return true;
    });

    const { rows: shown, page } = pageOf(filtered, bounds);
    const res = result({
      totalScanned: all.length,
      returned: shown.length,
      counts: summarizeCharacterStatuses(all),
      characters: shown,
    }, { page });
    if (json) return res;

    const summary = summarizeCharacterStatuses(all);
    let headline = `Scanned ${all.length} character${all.length === 1 ? '' : 's'}: ` +
      `${summary.ok} ok, ${summary.diverged} diverged, ${summary.missingFiles} with missing files, ` +
      `${summary.noVault} with no vault, ${summary.empty} empty`;
    if (summary.physIncomplete > 0) headline += `, ${summary.physIncomplete} with incomplete physical files`;
    headline += '.';
    say(headline);
    say('');
    // The readPropertiesFromDocumentStore flag and the DB side of the
    // prompts/scenarios counts only exist before the 4.6 cutover. Post-cutover
    // (the normal case now) the vault is canonical, so drop the dead `flag`
    // column and show vault-only counts instead of misleading `vault/db`.
    const anyPreCutover = all.some(s => s.preCutover);
    printTable(shown.map(s => {
      const missing = s.vault === 'missing';
      const row = { id: s.id.slice(0, 8), name: truncate(s.name, 28) };
      if (anyPreCutover) row.flag = s.flag == null ? '-' : s.flag;
      row.vault = s.vault;
      row.files = missing ? '-' : `${s.presentSingleFiles}/${s.expectedSingleFiles}`;
      row.manifesto = missing ? '-' : (s.manifestoPresent ? 'yes' : 'no');
      row.phys = missing ? '-' : `${s.physicalFilesPresent}/2`;
      row.prompts = missing ? '-' : (anyPreCutover ? `${s.promptsVault}/${s.promptsDb}` : String(s.promptsVault));
      row.scenarios = missing ? '-' : (anyPreCutover ? `${s.scenariosVault}/${s.scenariosDb}` : String(s.scenariosVault));
      row.wardrobe = missing ? '-' : s.wardrobeVault;
      row.status = truncate(s.issue, 60);
      return row;
    }));

    if (shown.length > 0 && shown.some(s => s.diverged.length > 0)) {
      say('');
      say('Run with --json to see the full diverged-field list per character.');
    }
    return res;
  } finally {
    try { mounts.close(); } catch {}
    try { main.close(); } catch {}
  }
}

function summarizeCharacterStatuses(all) {
  let ok = 0, diverged = 0, missingFiles = 0, noVault = 0, empty = 0, physIncomplete = 0;
  for (const s of all) {
    if (!s.issue) continue;
    if (s.issue.startsWith('ok')) ok++;
    else if (s.issue === 'no vault') noVault++;
    else if (s.issue === 'vault empty') empty++;
    else if (s.issue.endsWith(' files missing')) missingFiles++;
    else if (s.issue.startsWith('physical files incomplete')) physIncomplete++;
    else if (s.issue.startsWith('diverged')) diverged++;
  }
  return { ok, diverged, missingFiles, noVault, empty, physIncomplete };
}

// ---------- characters: archive shelf ----------

/*
 * Archive bundles on disk. An archived character's bundle is
 * `<instance>/files/<archiveFileId>/character-archive.qtap`, described by the
 * sidecar `bundle.json` beside it ({ id, sha256 (of the plaintext), size (of
 * the encrypted bytes), originalFilename, mimeType, createdAt, updatedAt }).
 * The server's one module for these paths and that shape is
 * `lib/characters/archive-bundles.ts`; the CLI is plain JS and cannot import
 * it, so this is its reader, and the names below must stay in step with it.
 */
const ARCHIVE_BUNDLE_FILENAME = 'character-archive.qtap';
const ARCHIVE_SIDECAR_FILENAME = 'bundle.json';
const ARCHIVE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The instance's `files/` directory (beside `data/`). */
function archiveFilesDir(ctx) {
  return path.join(ctx.dataDir, '..', 'files');
}

/** Where a bundle's bytes and sidecar are. */
function archiveBundlePaths(filesDir, id) {
  return {
    bundlePath: path.join(filesDir, id, ARCHIVE_BUNDLE_FILENAME),
    sidecarPath: path.join(filesDir, id, ARCHIVE_SIDECAR_FILENAME),
  };
}

/** A bundle's sidecar, or null when it is missing, unreadable or not this bundle's. */
function readArchiveSidecar(filesDir, id) {
  if (!ARCHIVE_ID_RE.test(String(id || ''))) return null;
  const { sidecarPath } = archiveBundlePaths(filesDir, id);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(sidecarPath, 'utf8'));
  } catch {
    return null;
  }
  if (!parsed || parsed.id !== id || typeof parsed.originalFilename !== 'string') return null;
  return parsed;
}

/** Every bundle with a readable sidecar, newest first. */
function listArchiveSidecars(filesDir) {
  let entries;
  try {
    entries = fs.readdirSync(filesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !ARCHIVE_ID_RE.test(entry.name)) continue;
    const sidecar = readArchiveSidecar(filesDir, entry.name);
    if (sidecar) out.push(sidecar);
  }
  return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

/**
 * List archived characters and the archive bundles on the shelf (read from
 * their `bundle.json` sidecars), including loose bundles (bundles no
 * character points at — the survivors of a "keep archived bundles" wipe) and
 * the ids an archived character holds whose sidecar is missing. Read-only.
 */
function cmdCharactersArchives(flags, ctx) {
  const json = out().json;
  const main = ctx.openMain();
  try {
    const cols = new Set(main.prepare('PRAGMA table_info(characters)').all().map(r => r.name));
    if (!cols.has('archivedAt')) {
      // An empty shelf, said in words in text mode and as a warning beside the
      // (empty) data under --json.
      const message = 'This database predates character archiving (no archivedAt column).';
      if (json) out().warn('NO_ARCHIVING', message, { text: false });
      else say(message);
      return { archivedCharacters: [], bundles: [], looseBundles: [], missingBundles: [] };
    }
    const archived = main.prepare(
      'SELECT id, name, archivedAt, archiveFileId FROM characters WHERE archivedAt IS NOT NULL ORDER BY archivedAt DESC'
    ).all();
    const bundles = listArchiveSidecars(archiveFilesDir(ctx)).map(b => ({
      id: b.id,
      originalFilename: b.originalFilename,
      storageKey: `${b.id}/${ARCHIVE_BUNDLE_FILENAME}`,
      size: b.size,
      createdAt: b.createdAt,
    }));

    const referenced = new Set(archived.map(c => c.archiveFileId).filter(Boolean));
    const listed = new Set(bundles.map(b => b.id));
    const looseBundles = bundles.filter(b => !referenced.has(b.id));
    const missingBundles = [...referenced].filter(id => !listed.has(id));

    const data = { archivedCharacters: archived, bundles, looseBundles, missingBundles };
    if (json && missingBundles.length > 0) {
      out().warn('ARCHIVE_SIDECAR_MISSING',
        `${missingBundles.length} archived character(s) name a bundle with no readable ${ARCHIVE_SIDECAR_FILENAME} under files/.`,
        { text: false });
    }
    if (json) return data;

    if (archived.length === 0 && bundles.length === 0) {
      say('The archive shelf stands empty — no archived characters, no bundles.');
      return data;
    }

    if (archived.length > 0) {
      say(`Archived characters (${archived.length}):`);
      printTable(archived.map(c => ({
        id: c.id.slice(0, 8),
        name: truncate(c.name, 28),
        archivedAt: c.archivedAt,
        bundle: !c.archiveFileId
          ? '(none — pre-bundle tombstone)'
          : listed.has(c.archiveFileId)
            ? c.archiveFileId.slice(0, 8)
            : `${c.archiveFileId.slice(0, 8)} (no ${ARCHIVE_SIDECAR_FILENAME})`,
      })));
      if (missingBundles.length > 0) {
        say(`${missingBundles.length} of them name a bundle with no readable ${ARCHIVE_SIDECAR_FILENAME} under files/; ` +
          'its bytes may be gone, or the instance has not finished upgrading.');
      }
    }
    if (bundles.length > 0) {
      say('');
      say(`Archive bundles (${bundles.length}${looseBundles.length > 0 ? `, ${looseBundles.length} loose` : ''}):`);
      printTable(bundles.map(b => ({
        id: b.id.slice(0, 8),
        file: truncate(b.originalFilename, 44),
        bytes: b.size,
        createdAt: b.createdAt,
        state: referenced.has(b.id) ? 'held by character' : 'loose (importable only)',
      })));
    }
    return data;
  } finally {
    try { main.close(); } catch {}
  }
}

/**
 * Archive or rehydrate a character through the RUNNING server's API. The
 * archive pipeline (export, encryption, prune) and the passphrase cache live
 * in the server process — the CLI cannot run them against the raw database —
 * so the server must be up, and it is the server that holds the instance
 * lock. Both are guarded writes (spec §5.5): the character is found offline
 * and the command says what would happen; the dispatcher's guard
 * (`confirmWrite`) then decides whether the server is asked.
 */
async function cmdCharactersArchiveVerb(verb, query, flags, ctx) {
  if (!query) {
    throw new CliUsageError('MISSING_ARGUMENT', `Usage: characters ${verb} <name|id> --write`);
  }

  const main = ctx.openMain();
  let character;
  let archivedAt = null;
  try {
    character = resolveCharacter(main, String(query), ctx.openMounts);
    const cols = new Set(main.prepare('PRAGMA table_info(characters)').all().map(r => r.name));
    if (cols.has('archivedAt')) {
      const row = main.prepare('SELECT archivedAt FROM characters WHERE id = ?').get(character.id);
      archivedAt = (row && row.archivedAt) || null;
    }
  } finally {
    try { main.close(); } catch {}
  }

  const preview = {
    action: verb,
    character: { id: character.id, name: character.name, archivedAt },
  };
  if (!flags.write) say(verb === 'archive'
    ? `Would archive ${character.name} (${character.id}): the running server packs the character into an archive bundle.${archivedAt ? ` (They were archived at ${archivedAt}; the server decides what a second archive does.)` : ''}`
    : `Would rehydrate ${character.name} (${character.id}) from their archive bundle.${archivedAt ? '' : ' (They are not archived; the server decides what that does.)'}`);
  if (!(await ctx.cli.confirmWrite(preview))) return ctx.cli.dryRun(preview);

  const client = await serverFor(ctx);
  const body = await client.request('POST', `/api/v1/characters/${encodeURIComponent(character.id)}?action=${verb}`, {
    why: `The ${verb} operation runs inside the server (it needs the export pipeline and the ` +
      'unlocked passphrase), so start the server first.',
    action: verb,
    prefix: `${verb} failed`,
    timeoutMs: LONG_TIMEOUT_MS,
  }) || {};

  // The server's warnings are warnings here too (stderr in text mode).
  if (verb !== 'archive') {
    for (const w of body.warnings || []) out().warn('SERVER_WARNING', String(w), { text: `warning: ${w}` });
  }
  if (out().json) return body;
  if (verb === 'archive') {
    say(
      body.pruneComplete === false
        ? `${character.name} is archived, but the prune did not finish — run the same command again to complete it.`
        : `${character.name} rests in the archive. Bundle file: ${body.archiveFileId || '(none)'}.`
    );
  } else {
    const r = body.restored;
    say(
      r
        ? `${character.name} is awake again — ${r.memories} memories, ${r.documents} documents, ${r.blobs} blobs restored.`
        : `${character.name} is awake again.`
    );
    if (body.archiveBundleFileId) {
      say(`The archive bundle stays on disk as a spare copy (bundle ${body.archiveBundleFileId}); the character page offers to delete it.`);
    }
  }
  return body;
}

/**
 * Parse + decrypt a QTAPARC1 bundle with the server's own `decryptArchive`
 * (`lib/characters/archive-format.ts`, through the core bundle). Returns null
 * on a wrong passphrase; a damaged or unreadable bundle throws the core's
 * `ArchiveFormatError` or `ArchiveIntegrityError`.
 */
function tryDecryptArchiveBundle(data, passphrase) {
  const { decryptArchive, ArchivePassphraseMismatchError } = cliCore();
  try {
    return decryptArchive(data, passphrase);
  } catch (err) {
    if (err instanceof ArchivePassphraseMismatchError) return null;
    throw err;
  }
}

/**
 * Export a character as a plaintext `.qtap` — the interchange escape hatch.
 *
 * Archived characters: decrypt their bundle straight off the disk (offline;
 * prompts for the passphrase on protected instances). This is the only way to
 * reach an archived character's packed-away material — mail, photographs,
 * summaries — without rehydrating. Live characters: proxy to the running
 * server's export pipeline. Read-only either way.
 */
async function cmdCharactersExport(query, flags, ctx) {
  if (!query) {
    throw new CliUsageError('MISSING_ARGUMENT', 'Usage: characters export <name|id> [--out <path>] [--port N]');
  }

  const main = ctx.openMain();
  let character;
  let archiveBundle = null;
  try {
    character = resolveCharacter(main, String(query), ctx.openMounts);
    const cols = new Set(main.prepare('PRAGMA table_info(characters)').all().map(r => r.name));
    if (cols.has('archivedAt')) {
      const row = main.prepare('SELECT archivedAt, archiveFileId FROM characters WHERE id = ?').get(character.id);
      if (row && row.archivedAt && row.archiveFileId) {
        const filesDir = archiveFilesDir(ctx);
        const sidecar = readArchiveSidecar(filesDir, row.archiveFileId);
        if (!sidecar) {
          throw new Error(
            `${character.name} is archived but their bundle's record ` +
            `(files/${row.archiveFileId}/${ARCHIVE_SIDECAR_FILENAME}) is missing or unreadable.`
          );
        }
        archiveBundle = { sidecar, ...archiveBundlePaths(filesDir, row.archiveFileId) };
      } else if (row && row.archivedAt) {
        throw new Error(`${character.name} is a pre-bundle tombstone (no archive bundle exists to export).`);
      }
    }
  } finally {
    try { main.close(); } catch {}
  }

  const safeName = String(character.name || character.id).replace(/[\\/:*?"<>|]/g, '_');
  const outPath = path.resolve(flags.out ? String(flags.out) : `${safeName}.qtap`);

  let plaintext;
  if (archiveBundle) {
    const { bundlePath } = archiveBundle;
    if (!fs.existsSync(bundlePath)) {
      throw new Error(`Bundle bytes not found on disk: ${bundlePath}`);
    }
    const data = fs.readFileSync(bundlePath);

    const { isEncryptedArchive, INTERNAL_PASSPHRASE } = cliCore();
    if (!isEncryptedArchive(data)) {
      // Pre-encryption plaintext bundle — pass it through untouched.
      plaintext = data;
    } else {
      plaintext = tryDecryptArchiveBundle(data, INTERNAL_PASSPHRASE);
      if (plaintext === null && process.env.QUILLTAP_DB_PASSPHRASE) {
        plaintext = tryDecryptArchiveBundle(data, process.env.QUILLTAP_DB_PASSPHRASE);
      }
      if (plaintext === null) {
        const { promptPassphrase } = require('./db-helpers');
        const pass = await promptPassphrase('Archive passphrase: ');
        if (pass) plaintext = tryDecryptArchiveBundle(data, pass);
      }
      if (plaintext === null) {
        throw new Error(
          'That passphrase does not open this archive. If you changed your passphrase and this ' +
          'bundle was reported left behind, it still wants the old one.'
        );
      }
    }
  } else {
    // Live character: the export pipeline lives in the server.
    // Live character: the export pipeline lives in the server, which this
    // form needs ('optional' covers the archived form, which does not).
    const client = await serverFor(ctx, 'always');
    plaintext = await client.request('POST', '/api/v1/system/tools?action=export', {
      body: {
        type: 'characters',
        scope: 'selected',
        selectedIds: [character.id],
        includeMemories: true,
      },
      as: 'buffer',
      why: 'Exporting a live character runs the server\'s export pipeline, so start the server first. ' +
        '(Archived characters export offline from their bundle.)',
      prefix: 'Export failed',
      timeoutMs: LONG_TIMEOUT_MS,
    });
  }

  fs.writeFileSync(outPath, plaintext);
  if (!out().json) {
    say(`Wrote ${plaintext.length} bytes to ${outPath}`);
    if (archiveBundle) {
      say('This is the decrypted archive bundle — a plaintext .qtap. Guard it accordingly.');
    }
  }
  return { character: { id: character.id, name: character.name }, path: outPath, bytes: plaintext.length, source: archiveBundle ? 'archive' : 'server' };
}

// ---------- verb: optimize ----------

const OPTIMIZE_TARGETS = {
  'main':         { filename: 'quilltap.db',              label: 'main' },
  'llm-logs':     { filename: 'quilltap-llm-logs.db',     label: 'llm-logs' },
  'mount-points': { filename: 'quilltap-mount-index.db',  label: 'mount-points' },
};

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatDuration(ms) {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  return `${(ms / 60_000).toFixed(2)} min`;
}

function fileSize(filePath) {
  try {
    return fs.statSync(filePath).size;
  } catch {
    return 0;
  }
}

async function cmdOptimize(input, ctx) {
  const { args: positional } = input;
  const json = out().json;

  // Resolve target list
  let targets;
  if (positional.length === 0 || (positional.length === 1 && positional[0] === 'all')) {
    targets = Object.keys(OPTIMIZE_TARGETS);
  } else {
    targets = positional.map(p => {
      if (!OPTIMIZE_TARGETS[p]) {
        const allowed = Object.keys(OPTIMIZE_TARGETS).join(' | ');
        throw new CliUsageError('BAD_VALUE', `Unknown optimize target '${p}'. Allowed: ${allowed} | all`);
      }
      return p;
    });
  }

  // VACUUM rewrites each database file, so optimize is destructive (§5.5):
  // without --write it lists what it would rewrite and asks the guard.
  const preview = {
    targets: targets.map((key) => {
      const target = OPTIMIZE_TARGETS[key];
      const dbPath = path.join(ctx.dataDir, target.filename);
      const exists = fs.existsSync(dbPath);
      return { target: target.label, path: dbPath, exists, sizeBytes: exists ? fileSize(dbPath) : null };
    }),
  };
  if (!json && !input.flags.write) {
    say('Would VACUUM, ANALYZE and PRAGMA optimize:');
    for (const t of preview.targets) {
      say(`  ${t.target.padEnd(13)} ${t.exists ? formatBytes(t.sizeBytes) : '(not found; skipped)'}  ${t.path}`);
    }
  }
  if (!(await ctx.cli.confirmWrite(preview))) return ctx.cli.dryRun(preview);

  // With --write it claims the instance lock for the whole run (a server
  // starting mid-VACUUM then refuses to open), refusing while a live instance
  // holds it, and releases it after, as `maintenance run` does. Checking the
  // lock without taking it left a window in which a server could start beside
  // the VACUUM.
  acquireWriteLock(ctx.dataDir);
  try {
    return optimizeTargets(targets, ctx, json);
  } finally {
    releaseWriteLock(ctx.dataDir);
  }
}

function optimizeTargets(targets, ctx, json) {
  const results = [];
  for (const key of targets) {
    const target = OPTIMIZE_TARGETS[key];
    const dbPath = path.join(ctx.dataDir, target.filename);
    if (!fs.existsSync(dbPath)) {
      if (!json) say(`Skipping ${target.label}: ${dbPath} not found.`);
      results.push({ target: target.label, skipped: true, reason: 'not found' });
      continue;
    }
    const result = optimizeOneDb(key, dbPath, ctx, json);
    results.push(result);
  }

  if (!json) {
    // Final summary
    const totalSaved = results
      .filter(r => !r.skipped && r.sizeBefore != null && r.sizeAfter != null)
      .reduce((acc, r) => acc + (r.sizeBefore - r.sizeAfter), 0);
    if (totalSaved > 0) {
      say('');
      say(`Total reclaimed: ${formatBytes(totalSaved)}`);
    }
  }

  const failedCount = results.filter(r => r.ok === false).length;
  if (failedCount > 0) {
    // A target that could not be opened, or whose step failed, fails the run
    // (exit 1) so a script can tell, as `db backup` does; the rest were still
    // optimized, and the whole report is the error's details (#564).
    throw new CliError('ERROR', `${failedCount} of ${results.length} database${results.length === 1 ? '' : 's'} could not be optimized`, { details: { results } });
  }
  return { results };
}

/** A line of the text result, or nothing under --json: the envelope is all stdout carries (#493). */
function progressPrinter(json) {
  return json ? () => {} : say;
}

function optimizeOneDb(key, dbPath, ctx, json = false) {
  const target = OPTIMIZE_TARGETS[key];
  const opener = key === 'main' ? openMainDb : key === 'llm-logs' ? openLlmLogsDb : openMountIndexDb;
  const say = progressPrinter(json);

  say('');
  say(`── ${target.label}  (${dbPath}) ──`);
  const sizeBefore = fileSize(dbPath);
  say(`  size before: ${formatBytes(sizeBefore)}`);

  let db;
  try {
    db = opener(ctx.dataDir, ctx.pepper, { readonly: false });
  } catch (err) {
    say(`  open failed: ${err.message}`);
    // An open that fails is a failed target, not a skip: only a database the
    // instance never had is skipped (#564).
    return { target: target.label, skipped: false, ok: false, step: 'open', error: err.message };
  }

  const steps = [];
  function runStep(name, fn) {
    const t0 = Date.now();
    let info = '';
    try {
      info = fn() || '';
    } catch (err) {
      const elapsed = Date.now() - t0;
      say(`  ${name}: FAILED after ${formatDuration(elapsed)} — ${err.message}`);
      steps.push({ name, ok: false, ms: elapsed, error: err.message });
      throw err;
    }
    const elapsed = Date.now() - t0;
    say(`  ${name}: ${formatDuration(elapsed)}${info ? ` (${info})` : ''}`);
    steps.push({ name, ok: true, ms: elapsed });
  }

  try {
    runStep('VACUUM',          () => { db.exec('VACUUM'); });
    runStep('ANALYZE',         () => { db.exec('ANALYZE'); });
    runStep('PRAGMA optimize', () => { db.pragma('optimize'); });
  } catch {
    try { db.close(); } catch {}
    const failedStep = steps.find(st => !st.ok);
    return {
      target: target.label, skipped: false, ok: false,
      step: failedStep.name, error: failedStep.error,
      sizeBefore, sizeAfter: fileSize(dbPath), steps,
    };
  } finally {
    try { db.close(); } catch {}
  }

  const sizeAfter = fileSize(dbPath);
  const delta = sizeBefore - sizeAfter;
  const deltaStr = delta === 0
    ? 'no change'
    : delta > 0
      ? `reclaimed ${formatBytes(delta)}`
      : `grew by ${formatBytes(-delta)}`;
  say(`  size after:  ${formatBytes(sizeAfter)}  (${deltaStr})`);
  return { target: target.label, skipped: false, sizeBefore, sizeAfter, steps };
}

// ---------- verb: backup ----------

// Targets mirror OPTIMIZE_TARGETS but live separately so the verb can grow
// its own per-target metadata (e.g. exclude logs) without disturbing optimize.
const BACKUP_TARGETS = OPTIMIZE_TARGETS;
const INTEGRITY_TARGETS = OPTIMIZE_TARGETS;

// The running server's action, and its names for the databases.
const SNAPSHOT_ROUTE = '/api/v1/system/backup?action=snapshot';
const SERVER_DATABASES = { main: 'main', 'llm-logs': 'llm-logs', 'mount-points': 'mount-index' };
const SNAPSHOT_WHY = 'A running Quilltap makes the backup itself, because copying its files from outside would hold up ' +
  'its reads and saves. If it does not answer, stop it and run the command again.';
/** How long the server may take over all the copies. Node's fetch waits no longer than this for an answer. */
const SNAPSHOT_TIMEOUT_MS = 5 * 60 * 1000;
/** A snapshot folder's name (UTC): the only folder name taken from an answer. */
const SNAPSHOT_FOLDER = /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}$/;
/** What a copy is called until it is whole. */
const PARTIAL_SUFFIX = '.partial';

function isoTimestampForDir() {
  // 2026-05-20T14-32-07
  return new Date().toISOString().replace(/[:.]/g, '-').replace(/Z$/, '').slice(0, 19);
}

function resolveBackupTargets(positional) {
  if (positional.length === 0 || (positional.length === 1 && positional[0] === 'all')) {
    return Object.keys(BACKUP_TARGETS);
  }
  return positional.map(p => {
    if (!BACKUP_TARGETS[p]) {
      const allowed = Object.keys(BACKUP_TARGETS).join(' | ');
      throw new CliUsageError('BAD_VALUE', `Unknown backup target '${p}'. Allowed: ${allowed} | all`);
    }
    return p;
  });
}

/**
 * Beside a running server the server makes the copies (docs/developer/CLI.md):
 * with a rollback journal no two processes can copy and save at once without
 * one of them losing. With none running the copies are made here, under the
 * instance lock. A server that holds the lock and does not answer fails the
 * command (exit 6); it never falls back to copying from outside.
 */
async function cmdBackup(input, ctx) {
  const { flags, args: positional } = input;
  const outDir = typeof flags.out === 'string' && flags.out
    ? path.resolve(flags.out.startsWith('~') ? path.join(require('os').homedir(), flags.out.slice(1)) : flags.out)
    : null;
  const targets = [...new Set(resolveBackupTargets(positional))];

  const lock = getLockStatus(ctx.dataDir);
  if (lock.state === 'active' && !heldByCliCommand(lock)) {
    return backupReport(await snapshotFromServer(targets, outDir, ctx));
  }
  // Refuses (exit 5) while another command holds the lock, and one that cannot be read.
  acquireWriteLock(ctx.dataDir);
  try {
    return backupReport(snapshotOffline(targets, outDir, ctx));
  } finally {
    releaseWriteLock(ctx.dataDir);
  }
}

/** The command's data, from `{ destDir, results }`; a snapshot that failed or was skipped fails the run. */
function backupReport({ destDir, results }) {
  const okCount = results.filter(r => r.ok).length;
  const totalBytes = results.filter(r => r.ok && r.destSize != null).reduce((acc, r) => acc + r.destSize, 0);

  const data = { destDir, results, summary: { ok: okCount, total: results.length, totalBytes } };
  if (!out().json) {
    say('');
    say(`Snapshot complete: ${okCount}/${results.length} target${results.length === 1 ? '' : 's'} (${formatBytes(totalBytes)} written).`);
  }

  if (okCount !== results.length) {
    // Exit 1, so a script can tell; the report is the error's details.
    throw new CliError('ERROR', `${results.length - okCount} of ${results.length} snapshots failed`, { details: data });
  }
  return data;
}

/** The result of a target whose database file the instance does not have, else null. */
function missingSource(target, sourcePath) {
  if (fs.existsSync(sourcePath)) return null;
  progressPrinter(out().json)(`Skipping ${target.label}: ${sourcePath} not found.`);
  return { target: target.label, source: sourcePath, skipped: true, ok: false, reason: 'not found' };
}

/** Ask the running server for the copies, then check them, and move them to `outDir` when one is given. */
async function snapshotFromServer(targets, outDir, ctx) {
  const say = progressPrinter(out().json);
  const client = await ctx.cli.server({ need: 'always', why: SNAPSHOT_WHY });

  // Settled without asking: a file that is not there, or a place that is taken.
  const settled = new Map();
  for (const key of targets) {
    const target = BACKUP_TARGETS[key];
    const source = path.join(ctx.dataDir, target.filename);
    const dest = outDir && path.join(outDir, target.filename);
    const missing = missingSource(target, source);
    if (missing) settled.set(key, missing);
    else if (dest && fs.existsSync(dest)) {
      say(`Refusing ${target.label}: destination ${dest} already exists.`);
      settled.set(key, { target: target.label, source, sourceSize: fileSize(source), dest, ok: false, error: 'destination exists' });
    }
  }

  const wanted = targets.filter(key => !settled.has(key));
  let serverDir = null;
  if (wanted.length > 0) {
    say('Quilltap is running, so it makes the snapshot. It answers nothing else while it copies a database.');
    const answer = await client.request('POST', SNAPSHOT_ROUTE, {
      body: { databases: wanted.map(key => SERVER_DATABASES[key]) },
      action: 'snapshot',
      timeoutMs: SNAPSHOT_TIMEOUT_MS,
      why: SNAPSHOT_WHY,
    });
    if (!answer || typeof answer.folder !== 'string' || !SNAPSHOT_FOLDER.test(answer.folder) || !Array.isArray(answer.copies)) {
      throw new CliError('SERVER_ERROR', 'The server did not say where it wrote the snapshot.', {
        hint: `Look in ${path.join(ctx.dataDir, 'backups')} and in the server's log.`,
        details: { response: answer ?? null },
      });
    }
    // The server names a folder and no path. It is looked for in this
    // instance: another instance's server would have written it elsewhere.
    serverDir = path.join(ctx.dataDir, 'backups', answer.folder);
    const destDir = outDir || serverDir;
    say(`Destination: ${destDir}`);
    for (const key of wanted) {
      const copy = answer.copies.find(c => c && c.database === SERVER_DATABASES[key]);
      settled.set(key, receiveServerCopy(key, copy, serverDir, destDir, ctx));
    }
    if (outDir) {
      // Empty once every copy has moved; a copy that could not be moved keeps it.
      try { fs.rmdirSync(serverDir); } catch {}
    }
  }
  return { destDir: outDir || serverDir || path.join(ctx.dataDir, 'backups'), results: targets.map(key => settled.get(key)) };
}

/** One copy the server says it made: moved to its place, and checked there. */
function receiveServerCopy(key, copy, serverDir, destDir, ctx) {
  const target = BACKUP_TARGETS[key];
  const say = progressPrinter(out().json);
  const source = path.join(ctx.dataDir, target.filename);
  const written = path.join(serverDir, target.filename);
  const dest = path.join(destDir, target.filename);
  const base = { target: target.label, source, sourceSize: fileSize(source), dest };

  say('');
  say(`── ${target.label}  (${source}) ──`);
  const fail = (error, extra = {}) => {
    say(`  backup failed: ${error}`);
    return { ...base, ...extra, ok: false, error };
  };
  if (!copy || copy.error) return fail(copy ? String(copy.error) : 'the server did not report on it');
  if (!fs.existsSync(written)) {
    return fail(`the server says it wrote the copy, but it is not in this instance's backups folder (${written})`);
  }
  if (dest !== written) {
    try {
      fs.mkdirSync(destDir, { recursive: true });
      moveFile(written, dest);
    } catch (err) {
      return fail(`the copy was made but could not be moved; it is at ${written}: ${err.message}`);
    }
  }
  return verifiedCopy(key, { ...base, durationMs: copy.durationMs }, ctx);
}

/** Move a file, across disks too; what is at `dest` is whole or not there. */
function moveFile(from, dest) {
  try {
    fs.renameSync(from, dest);
    return;
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
  }
  copyWhole(partial => fs.copyFileSync(from, partial), dest);
  fs.unlinkSync(from);
}

/** Let `write` fill a file beside `dest`, then give it its name; a failure leaves neither. */
function copyWhole(write, dest) {
  const partial = `${dest}${PARTIAL_SUFFIX}`;
  const clear = () => {
    // SQLite may leave the journal of a `VACUUM INTO` that failed.
    for (const file of [partial, `${partial}-journal`]) fs.rmSync(file, { force: true });
  };
  try {
    clear();
    write(partial);
    fs.renameSync(partial, dest);
  } catch (err) {
    try { clear(); } catch {}
    throw err;
  }
}

/** With no server running and the instance lock held: the copies, made here. */
function snapshotOffline(targets, outDir, ctx) {
  const say = progressPrinter(out().json);
  // Default: <dataDir>/backups/<timestamp>/
  const destDir = outDir || path.join(ctx.dataDir, 'backups', isoTimestampForDir());
  fs.mkdirSync(destDir, { recursive: true });
  say(`Destination: ${destDir}`);
  const results = targets.map((key) => {
    const target = BACKUP_TARGETS[key];
    const sourcePath = path.join(ctx.dataDir, target.filename);
    return missingSource(target, sourcePath) || backupOneDb(key, sourcePath, destDir, ctx);
  });
  return { destDir, results };
}

function backupOneDb(key, sourcePath, destDir, ctx) {
  const target = BACKUP_TARGETS[key];
  const say = progressPrinter(out().json);
  const opener = key === 'main' ? openMainDb : key === 'llm-logs' ? openLlmLogsDb : openMountIndexDb;
  const destPath = path.join(destDir, target.filename);

  say('');
  say(`── ${target.label}  (${sourcePath}) ──`);
  const sourceSize = fileSize(sourcePath);
  say(`  source size: ${formatBytes(sourceSize)}`);
  const base = { target: target.label, source: sourcePath, sourceSize, dest: destPath };

  if (fs.existsSync(destPath)) {
    say(`  refusing: destination ${destPath} already exists`);
    return { ...base, ok: false, error: 'destination exists' };
  }

  // Open source RW: `BEGIN IMMEDIATE` needs it, and so does rolling back what
  // a server that crashed left half-written.
  let src;
  try {
    src = opener(ctx.dataDir, ctx.pepper, { readonly: false });
  } catch (err) {
    say(`  open failed: ${err.message}`);
    return { ...base, ok: false, error: err.message };
  }

  // The SQLite3 Multiple Ciphers build in this driver does not expose `sqlcipher_export`
  // and the SQLite online-backup API refuses cross-cipher copies. Two ways
  // are left, and the journal decides:
  //
  //  - With a rollback journal (the default) every commit is in the .db file.
  //    The instance lock keeps Quilltap out and `BEGIN IMMEDIATE` any other
  //    writer, and the file is copied at the byte level (cloned, where the
  //    disk can): the pages are already encrypted, so the copy has the key.
  //  - With a write-ahead log (SQLITE_WAL_MODE=true) recent commits are in the
  //    log and not in the .db file, and no checkpoint can run inside the
  //    transaction. `VACUUM INTO`, which the server's own copies use, reads
  //    through the log and keeps the key.
  const t0 = Date.now();
  let inTxn = false;
  try {
    if (String(src.pragma('journal_mode', { simple: true })).toLowerCase() === 'wal') {
      say('  write-ahead log in use: copying through SQLite, so that it is included');
      copyWhole(partial => src.exec(`VACUUM INTO '${partial.replace(/'/g, "''")}'`), destPath);
    } else {
      src.exec('BEGIN IMMEDIATE');
      inTxn = true;
      const wholeSize = src.pragma('page_count', { simple: true }) * src.pragma('page_size', { simple: true });
      copyWhole((partial) => {
        fs.copyFileSync(sourcePath, partial, fs.constants.COPYFILE_FICLONE);
        if (fileSize(partial) < wholeSize) {
          throw new Error(`the copy is ${fileSize(partial)} bytes and the database is ${wholeSize}`);
        }
      }, destPath);
      src.exec('COMMIT');
      inTxn = false;
    }
  } catch (err) {
    if (inTxn) { try { src.exec('ROLLBACK'); } catch {} }
    say(`  backup failed: ${err.message}`);
    return { ...base, ok: false, error: err.message, durationMs: Date.now() - t0 };
  } finally {
    try { src.close(); } catch {}
  }
  return verifiedCopy(key, { ...base, durationMs: Date.now() - t0 }, ctx);
}

/** Open a finished copy with the instance's key and run quick_check: the target's result, from `base`. */
function verifiedCopy(key, base, ctx) {
  const target = BACKUP_TARGETS[key];
  const say = progressPrinter(out().json);
  const destSize = fileSize(base.dest);
  const made = { ...base, destSize };
  say(`  dest: ${base.dest}`);
  say(`  dest size:   ${formatBytes(destSize)}  (${formatDuration(base.durationMs)})`);

  let verifyDb;
  try {
    verifyDb = openEncryptedDb(base.dest, ctx.pepper, {
      readonly: true,
      friendlyName: `snapshot of ${target.label}`,
      connection: SERVER_DATABASES[key],
    });
  } catch (err) {
    say(`  verify failed: ${err.message}`);
    return { ...made, ok: false, error: `verify open failed: ${err.message}` };
  }
  try {
    const rows = verifyDb.pragma('quick_check');
    const verdict = rows && rows[0] ? (rows[0].integrity_check || rows[0].quick_check || Object.values(rows[0])[0]) : 'unknown';
    if (verdict !== 'ok') {
      say(`  verify failed: quick_check returned ${verdict}`);
      return { ...made, ok: false, error: `quick_check: ${verdict}` };
    }
    say(`  verify: ok`);
  } catch (err) {
    say(`  verify failed: ${err.message}`);
    return { ...made, ok: false, error: err.message };
  } finally {
    try { verifyDb.close(); } catch {}
  }

  return { ...made, ok: true };
}

// ---------- verb: integrity ----------

function cmdIntegrity(input, ctx) {
  const { args: positional } = input;
  const json = out().json;

  let targets;
  if (positional.length === 0 || (positional.length === 1 && positional[0] === 'all')) {
    targets = Object.keys(INTEGRITY_TARGETS);
  } else {
    targets = positional.map(p => {
      if (!INTEGRITY_TARGETS[p]) {
        const allowed = Object.keys(INTEGRITY_TARGETS).join(' | ');
        throw new CliUsageError('BAD_VALUE', `Unknown integrity target '${p}'. Allowed: ${allowed} | all`);
      }
      return p;
    });
  }

  // Read-only — safe alongside a running instance. Log it once if active.
  const lockStatus = getLockStatus(ctx.dataDir);
  if (!json && (lockStatus.state === 'active' || lockStatus.state === 'suspect')) {
    const pidPart = lockStatus.lock && lockStatus.lock.pid ? ` (PID ${lockStatus.lock.pid})` : '';
    say(`Live instance detected${pidPart} — running read-only checks.`);
  }

  const results = [];
  for (const key of targets) {
    const target = INTEGRITY_TARGETS[key];
    const dbPath = path.join(ctx.dataDir, target.filename);
    if (!fs.existsSync(dbPath)) {
      if (!json) say(`Skipping ${target.label}: ${dbPath} not found.`);
      results.push({ target: target.label, ok: false, openable: false, issues: [], reason: 'not found' });
      continue;
    }
    const result = integrityOneDb(key, dbPath, ctx, json);
    results.push(result);
  }

  const anyOpenFailed = results.some(r => r.openable === false && r.reason !== 'not found');
  const anyIssues = results.some(r => r.openable !== false && !r.ok);

  if (!json) {
    say('');
    if (!anyIssues && !anyOpenFailed) {
      say('All databases reported ok.');
    } else if (anyOpenFailed) {
      say('One or more databases could not be opened.');
    } else {
      say('One or more databases reported integrity issues — see above.');
    }
  }

  // The report goes with the failure: error.details under --json.
  const data = { results };
  if (anyOpenFailed) {
    const n = results.filter(r => r.openable === false && r.reason !== 'not found').length;
    throw new CliError('DB_OPEN_FAILED', `${n} database${n === 1 ? '' : 's'} could not be opened`, { details: data });
  }
  if (anyIssues) {
    const n = results.filter(r => r.openable !== false && !r.ok).length;
    throw new CliError('PROBLEMS_FOUND', `${n} database${n === 1 ? '' : 's'} reported integrity issues`, { details: data });
  }
  return data;
}

function integrityOneDb(key, dbPath, ctx, json = false) {
  const target = INTEGRITY_TARGETS[key];
  const say = progressPrinter(json);
  const opener = key === 'main' ? openMainDb : key === 'llm-logs' ? openLlmLogsDb : openMountIndexDb;

  say('');
  say(`── ${target.label}  (${dbPath}) ──`);

  let db;
  try {
    db = opener(ctx.dataDir, ctx.pepper, { readonly: true });
  } catch (err) {
    say(`  open failed: ${err.message}`);
    return { target: target.label, ok: false, openable: false, issues: [], reason: err.message };
  }

  // SQLite3 Multiple Ciphers (ChaCha20-Poly1305) has no SQLCipher-style
  // `cipher_integrity_check` pragma — an unknown pragma returns no rows, so
  // asking for it reported "ok" without checking anything. The page-level
  // check is integrity_check itself: every page it reads must decrypt and
  // pass its Poly1305 tag, and a page that fails throws (SQLITE_CORRUPT /
  // SQLITE_NOTADB) rather than returning a row, so that is caught as an issue.
  const issues = [];
  let integrityCheck = null;
  const t0 = Date.now();
  try {
    let lines;
    try {
      const integRows = db.pragma('integrity_check');
      lines = integRows.map(r => (r.integrity_check || Object.values(r)[0] || '')).filter(Boolean);
    } catch (err) {
      lines = [`page read failed (${err.code || 'error'}): ${err.message}`];
    }
    if (lines.length === 1 && lines[0] === 'ok') {
      integrityCheck = 'ok';
      say('  integrity_check: ok');
    } else {
      integrityCheck = lines.join('; ');
      for (const line of lines) {
        say(`  integrity_check: ${line}`);
        issues.push({ pragma: 'integrity_check', message: line });
      }
    }
  } finally {
    try { db.close(); } catch {}
  }
  const durationMs = Date.now() - t0;
  say(`  duration: ${formatDuration(durationMs)}`);

  return {
    target: target.label,
    ok: integrityCheck === 'ok',
    openable: true,
    integrityCheck,
    issues,
    durationMs,
  };
}

// ---------- dispatch ----------

/** Each verb: `(input, ctx)`, `input` as the parser read it, `ctx` from makeCtx. */
const VERBS = {
  schema: cmdSchema,
  find: cmdFind,
  messages: cmdMessages,
  logs: cmdLogs,
  message: cmdMessage,
  log: cmdLog,
  memories: cmdMemories,
  charactersStatus: (input, ctx) => cmdCharactersStatus(input.flags, ctx),
  charactersArchives: (input, ctx) => cmdCharactersArchives(input.flags, ctx),
  charactersArchive: (input, ctx) => cmdCharactersArchiveVerb('archive', input.args[0], input.flags, ctx),
  charactersRehydrate: (input, ctx) => cmdCharactersArchiveVerb('rehydrate', input.args[0], input.flags, ctx),
  charactersExport: (input, ctx) => cmdCharactersExport(input.args[0], input.flags, ctx),
  optimize: cmdOptimize,
  backup: cmdBackup,
  integrity: cmdIntegrity,
};

/**
 * @param {string} dataDir  the instance's data/ directory
 * @param {string|null} pepper
 * @param {object|null} [cli]  the dispatcher's context (lib/cli/dispatch.js),
 *   for the verbs that call the running server; null in tests that call none.
 */
function makeCtx(dataDir, pepper, cli = null) {
  return {
    dataDir,
    pepper,
    cli,
    openMain:   () => openMainDb(dataDir, pepper, { readonly: true }),
    openLogs:   () => openLlmLogsDb(dataDir, pepper, { readonly: true }),
    openMounts: () => openMountIndexDb(dataDir, pepper, { readonly: true }),
  };
}

/** Run one verb against a ready context (a rejected promise on failure). */
async function runVerb(verb, input, ctx) {
  return VERBS[verb](input, ctx);
}

/** A verb as the dispatcher calls it: resolve the instance, load the key, run. */
function verbHandler(verb) {
  return async (input, cli) => {
    const resolved = cli.instance();
    printDefaultInstanceHint(resolved);
    const pepper = await loadDbKey(resolved.dataDir, resolved.passphrase);
    return runVerb(verb, input, makeCtx(resolved.dataDir, pepper, cli));
  };
}

const handlers = Object.fromEntries(Object.keys(VERBS).map((verb) => [verb, verbHandler(verb)]));

module.exports = {
  handlers,
  VERBS,
  runVerb,
  makeCtx,
  ddlAnchor,
  listTables,
  schemaForTable,
  schemaOverview,
  tryDecryptArchiveBundle,
};
