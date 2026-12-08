'use strict';

const {
  printDefaultInstanceHint,
  loadDbKey,
  openMainDb,
  openMountIndexDb,
  UUID_RE,
  resolveCharacter,
  resolveChat,
  resolveProject,
} = require('./db-helpers');
const {
  scanDanglingEdges,
  scanDigestIntegrity,
  loadMemoryIds,
  memoryColumns,
} = require('./graph-integrity');
const { cmdMaintain } = require('./memories-maintain-command');
const { postMemoriesAction, putMemory, resolveMemoriesServerPort, unreachableError } = require('./memories-server');
const { palette, colourEnabled } = require('./cli/colour');
const { parseTimeArg } = require('./cli/time');
const { out, result, makePage, listBounds } = require('./cli/output');
const { CliError, CliUsageError, codeForHttpStatus } = require('./cli/errors');

// ---------- colour & marker helpers ----------

// Escapes for stdout; each is empty when stdout may not carry colour.
const C = palette(process.stdout);

function isTty() {
  return colourEnabled(process.stdout);
}

function colorize(text, color) {
  if (!isTty()) return text;
  return `${color}${text}${C.reset}`;
}

function importanceColor(v) {
  if (v == null) return C.dim;
  if (v >= 0.7) return C.green;
  if (v >= 0.4) return C.yellow;
  return C.dim + C.red;
}

function formatImportance(v) {
  if (v == null) return '   -';
  const s = Number(v).toFixed(2);
  return s.padStart(4);
}

// ---------- argument parsing ----------

const SORT_FIELDS = new Set([
  'reinforced', 'importance', 'created', 'accessed', 'reinforcement-count', 'links',
]);

/**
 * The options a memories verb reads, from what the parser read
 * (`input.flags`, keyed by long flag name; `--since`/`--until` already
 * checked by the parser, #497). Values arrive as typed; the coercions and
 * defaults are the verbs' own. `limit` and `offset` are the list bounds
 * (`--limit`, `--offset`, `--all`; `limit` is null under `--all`).
 */
function options(input) {
  const f = input.flags;
  const str = (v) => (v === undefined ? '' : v);
  const bounds = listBounds(f);
  const opts = {
    // shared filters
    character: str(f.character),
    about: str(f.about),
    source: str(f.source),
    chat: str(f.chat),
    project: str(f.project),
    since: str(f.since),
    until: str(f.until),
    minImportance: f['min-importance'] === undefined ? null : parseFloat(f['min-importance']),
    minReinforced: f['min-reinforced'] === undefined ? null : parseFloat(f['min-reinforced']),
    hasEmbedding: f['no-embedding'] ? false : (f['has-embedding'] ? true : null),
    // ls / find / grep
    sort: str(f.sort),
    reverse: Boolean(f.reverse),
    limit: bounds.limit,
    offset: bounds.offset,
    fullTitles: Boolean(f['full-titles']),
    // find
    findIn: str(f.in),
    // grep
    ignoreCase: Boolean(f['ignore-case']),
    pathsOnly: Boolean(f['paths-only']),
    max: parseInt(f.max, 10) || 0,
    context: parseInt(f.context, 10) || 0,
    // show / tree
    depth: f.depth === undefined ? -1 : parseInt(f.depth, 10),
    maxNodes: parseInt(f['max-nodes'], 10) || 0,
    noRelated: Boolean(f['no-related']),
    // validate
    list: Boolean(f.list),
    repair: Boolean(f.repair),
    write: Boolean(f.write),
    // semantic search
    semantic: Boolean(f.semantic),
    top: parseInt(f.top, 10) || 0,
    threshold: f.threshold === undefined ? -1 : parseFloat(f.threshold),
    // maintain
    dryRun: Boolean(f['dry-run']),
    phases: f.phases || '',
    cap: f.cap === undefined ? null : Number(f.cap),
  };
  if (f.tier !== undefined) opts.tier = f.tier;
  if (f.keystone) opts.keystone = true;
  if (f.off) opts.off = true;
  return opts;
}

// ---------- db open ----------

async function openDb(flags) {
  const resolved = flags.ctx.instance();
  printDefaultInstanceHint(resolved);
  const { dataDir, passphrase } = resolved;
  const pepper = await loadDbKey(dataDir, passphrase);
  const db = openMainDb(dataDir, pepper, { readonly: true });
  // Lazy opener for the mount-index DB so `resolveCharacter` can match
  // vault-stored aliases (4.6 cutover moved them out of the `characters` row).
  const openMounts = () => openMountIndexDb(dataDir, pepper, { readonly: true });
  return { db, dataDir, openMounts };
}

// ---------- filter / sort builders ----------

// Build a SQL WHERE clause + parameters from parsed flags. Returns
// `{ where: 'WHERE m.x = ? AND ...', params: [...], meta: { characterId, ... } }`.
// `meta` exposes resolved IDs so callers can decide e.g. whether to show a
// per-row holder column.
function buildWhereClause(db, flags, openMounts = null) {
  const clauses = [];
  const params = [];
  const meta = { characterId: null, aboutId: null, chatId: null, projectId: null, allCharacters: true };

  if (flags.character && flags.character !== 'all') {
    const c = resolveCharacter(db, flags.character, openMounts);
    clauses.push('m.characterId = ?');
    params.push(c.id);
    meta.characterId = c.id;
    meta.allCharacters = false;
  }

  if (flags.about) {
    if (flags.about === 'self') {
      clauses.push('m.aboutCharacterId = m.characterId');
    } else if (flags.about === 'none') {
      clauses.push('m.aboutCharacterId IS NULL');
    } else {
      const a = resolveCharacter(db, flags.about, openMounts);
      clauses.push('m.aboutCharacterId = ?');
      params.push(a.id);
      meta.aboutId = a.id;
    }
  }

  if (flags.source) {
    const s = String(flags.source).toUpperCase();
    if (s !== 'AUTO' && s !== 'MANUAL' && s !== 'CONSOLIDATED') {
      throw new CliUsageError('BAD_VALUE', `--source must be AUTO, MANUAL or CONSOLIDATED (got '${flags.source}')`);
    }
    clauses.push('m.source = ?');
    params.push(s);
  }

  if (flags.keystone) {
    // Instances that haven't run add-memory-keystone-v1 have no keystones.
    clauses.push(hasMemoryColumn(db, 'keystone') ? 'm.keystone = 1' : '0');
  }

  if (flags.tier) {
    const t = String(flags.tier).toLowerCase();
    if (t !== 'hot' && t !== 'cold') {
      throw new CliUsageError('BAD_VALUE', `--tier must be hot or cold (got '${flags.tier}')`);
    }
    // Legacy instances without the column read every row as hot.
    clauses.push(t === 'hot' ? "COALESCE(m.tier, 'hot') = 'hot'" : "m.tier = 'cold'");
  }

  if (flags.chat) {
    if (flags.chat === 'none') {
      clauses.push('m.chatId IS NULL');
    } else {
      const ch = resolveChat(db, flags.chat);
      clauses.push('m.chatId = ?');
      params.push(ch.id);
      meta.chatId = ch.id;
    }
  }

  if (flags.project) {
    const p = resolveProject(db, flags.project);
    clauses.push('m.projectId = ?');
    params.push(p.id);
    meta.projectId = p.id;
  }

  if (flags.since) {
    clauses.push('m.createdAt >= ?');
    params.push(parseTimeArg(flags.since, { flag: '--since' }));
  }
  if (flags.until) {
    clauses.push('m.createdAt <= ?');
    params.push(parseTimeArg(flags.until, { flag: '--until' }));
  }

  if (flags.minImportance != null && !Number.isNaN(flags.minImportance)) {
    clauses.push('m.importance >= ?');
    params.push(flags.minImportance);
  }
  if (flags.minReinforced != null && !Number.isNaN(flags.minReinforced)) {
    clauses.push('m.reinforcedImportance >= ?');
    params.push(flags.minReinforced);
  }

  if (flags.hasEmbedding === true) {
    clauses.push('m.embedding IS NOT NULL');
  } else if (flags.hasEmbedding === false) {
    clauses.push('m.embedding IS NULL');
  }

  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return { where, params, meta };
}

function buildOrderBy(sortFlag, reverse) {
  // SQL ORDER BY fragment + which column the rendered `imp` field reflects.
  // Default is `reinforced`, which is what the recall path uses.
  const field = sortFlag || 'reinforced';
  let order;
  let impField = 'reinforcedImportance';
  switch (field) {
    case 'reinforced':
      order = 'm.reinforcedImportance DESC, m.createdAt DESC';
      break;
    case 'importance':
      order = 'm.importance DESC, m.createdAt DESC';
      impField = 'importance';
      break;
    case 'created':
      order = 'm.createdAt DESC';
      break;
    case 'accessed':
      order = 'COALESCE(m.lastAccessedAt, m.createdAt) DESC';
      break;
    case 'reinforcement-count':
      order = 'm.reinforcementCount DESC, m.reinforcedImportance DESC';
      break;
    case 'links':
      // SQLite's json_array_length tolerates NULL / empty arrays.
      order = "json_array_length(COALESCE(m.relatedMemoryIds, '[]')) DESC, m.reinforcedImportance DESC";
      break;
    default:
      throw new CliUsageError('BAD_VALUE', `Unknown --sort field '${field}'. Valid: ${[...SORT_FIELDS].join(', ')}`);
  }
  if (reverse) {
    // Flip every DESC→ASC and ASC→DESC in the fragment.
    order = order.replace(/\bDESC\b/g, '__ASC__').replace(/\bASC\b/g, 'DESC').replace(/__ASC__/g, 'ASC');
  }
  return { order, impField };
}

// SELECT fragment that pulls every column the renderers need, including the
// joined-in character / chat names. `m.*` is followed by aliases for the joins
// so callers don't have to re-resolve UUIDs.
const SELECT_BASE_TEMPLATE = `
  SELECT
    m.id,
    m.characterId,
    m.aboutCharacterId,
    m.chatId,
    m.projectId,
    m.sourceMessageId,
    m.content,
    m.summary,
    m.keywords,
    m.tags,
    m.importance,
    m.reinforcedImportance,
    m.reinforcementCount,
    m.lastReinforcedAt,
    m.lastAccessedAt,
    m.source,
    __TIER_COLUMNS__
    m.relatedMemoryIds,
    m.createdAt,
    m.updatedAt,
    CASE WHEN m.embedding IS NULL THEN 0 ELSE 1 END AS hasEmbedding,
    holder.name AS holderName,
    aboutChar.name AS aboutCharName,
    chats.title AS chatTitle,
    projects.name AS projectName
  FROM memories m
  LEFT JOIN characters holder ON holder.id = m.characterId
  LEFT JOIN characters aboutChar ON aboutChar.id = m.aboutCharacterId
  LEFT JOIN chats ON chats.id = m.chatId
  LEFT JOIN projects ON projects.id = m.projectId
`;

function hasMemoryColumn(db, name) {
  try {
    return db.prepare("PRAGMA table_info('memories')").all().some((c) => c.name === name);
  } catch {
    return false; // treat as legacy
  }
}

// Instances that haven't yet run add-memory-tiers-v1 lack the tier columns (and
// those before add-memory-keystone-v1 the keystone column); substitute
// constants so the CLI still reads them (rows read as hot, not keystones).
function selectBase(db) {
  const tierCols = hasMemoryColumn(db, 'tier')
    ? 'm.tier, m.supersededById, m.consolidatedFrom, m.consolidatedAt,'
    : "'hot' AS tier, NULL AS supersededById, '[]' AS consolidatedFrom, NULL AS consolidatedAt,";
  const keystoneCol = hasMemoryColumn(db, 'keystone') ? 'm.keystone,' : '0 AS keystone,';
  return SELECT_BASE_TEMPLATE.replace('__TIER_COLUMNS__', `${tierCols} ${keystoneCol}`);
}


// ---------- output helpers ----------

function truncate(str, n) {
  if (str == null) return '';
  const s = String(str);
  if (s.length <= n) return s;
  return s.slice(0, n - 1) + '…';
}

function aboutLabel(row) {
  if (row.aboutCharacterId == null) return '(none)';
  if (row.aboutCharacterId === row.characterId) return 'self';
  return row.aboutCharName || '(unknown)';
}

function chatLabel(row, fullTitles) {
  if (row.chatId == null) return '(manual entry)';
  const t = row.chatTitle || '(untitled)';
  return fullTitles ? t : truncate(t, 32);
}

function linkCount(row) {
  if (!row.relatedMemoryIds) return 0;
  try {
    const arr = JSON.parse(row.relatedMemoryIds);
    return Array.isArray(arr) ? arr.length : 0;
  } catch {
    return 0;
  }
}

function shortId(id) {
  return id ? id.slice(0, 8) : '';
}

function summaryWidth() {
  const cols = process.stdout.columns || 120;
  // Reserve enough for the other columns; let summary take the rest.
  // Minimum 30, maximum 120.
  const reserved = 80;
  const w = cols - reserved;
  if (w < 30) return 30;
  if (w > 120) return 120;
  return w;
}

/**
 * `LIMIT ? OFFSET ?` for a list's bounds, and its parameters. Under `--all`
 * (limit null) SQLite's `LIMIT -1` means no limit. With `peek`, one row past
 * the limit is asked for, so the caller can tell whether there are more.
 */
function limitClause({ limit, offset }, { peek = false } = {}) {
  const n = limit === null ? -1 : limit + (peek ? 1 : 0);
  return { sql: 'LIMIT ? OFFSET ?', params: [n, offset || 0] };
}

// ---------- ls ----------

/** `data`: `{ sort, count, memories }` (`count` is the rows on this page); a list with `page`. */
async function cmdLs(flags) {
  const { db, openMounts } = await openDb(flags);
  try {
    const { where, params, meta } = buildWhereClause(db, flags, openMounts);
    const { order, impField } = buildOrderBy(flags.sort, flags.reverse);
    const lim = limitClause(flags);
    const sql = `${selectBase(db)} ${where} ORDER BY ${order} ${lim.sql}`;
    const rows = db.prepare(sql).all(...params, ...lim.params);
    const total = db.prepare(`SELECT COUNT(*) AS n FROM memories m ${where}`).get(...params).n;
    const page = makePage({ limit: flags.limit, offset: flags.offset, returned: rows.length, total });
    const data = {
      sort: impField,
      count: rows.length,
      memories: rows.map(rowToJson),
    };

    if (!out().json) {
      renderTable(rows, { showHolder: meta.allCharacters, impField, fullTitles: flags.fullTitles });
    }
    return result(data, { page });
  } finally {
    db.close();
  }
}

function rowToJson(row) {
  let keywords = [];
  let tags = [];
  let relatedMemoryIds = [];
  try { keywords = JSON.parse(row.keywords || '[]'); } catch { /* ignore */ }
  try { tags = JSON.parse(row.tags || '[]'); } catch { /* ignore */ }
  try { relatedMemoryIds = JSON.parse(row.relatedMemoryIds || '[]'); } catch { /* ignore */ }
  return {
    id: row.id,
    characterId: row.characterId,
    holder: row.holderName,
    aboutCharacterId: row.aboutCharacterId,
    aboutCharacter: row.aboutCharName,
    chatId: row.chatId,
    chatTitle: row.chatTitle,
    projectId: row.projectId,
    projectName: row.projectName,
    sourceMessageId: row.sourceMessageId,
    source: row.source,
    tier: row.tier || 'hot',
    supersededById: row.supersededById || null,
    consolidatedFrom: (() => { try { return JSON.parse(row.consolidatedFrom || '[]'); } catch { return []; } })(),
    consolidatedAt: row.consolidatedAt || null,
    keystone: Number(row.keystone) === 1,
    importance: row.importance,
    reinforcedImportance: row.reinforcedImportance,
    reinforcementCount: row.reinforcementCount,
    lastReinforcedAt: row.lastReinforcedAt,
    lastAccessedAt: row.lastAccessedAt,
    hasEmbedding: Boolean(row.hasEmbedding),
    keywords,
    tags,
    relatedMemoryIds,
    summary: row.summary,
    content: row.content,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function renderTable(rows, { showHolder, impField, fullTitles }) {
  const o = out();
  if (rows.length === 0) {
    o.line('(no memories matched the filters)');
    return;
  }
  const impHeader = impField === 'importance' ? 'imp' : 'imp';
  const sumW = summaryWidth();

  const header = [
    showHolder ? 'holder'.padEnd(14) : null,
    impHeader.padStart(4),
    'rein'.padStart(4),
    'src'.padEnd(7),
    'about'.padEnd(20),
    'chat'.padEnd(fullTitles ? 24 : 32),
    'links'.padStart(5),
    'emb',
    'summary',
  ].filter(Boolean).join('  ');
  o.line(colorize(header, C.dim));
  o.line(colorize(header.replace(/[^\s]/g, '-'), C.dim));

  for (const row of rows) {
    const impVal = impField === 'importance' ? row.importance : row.reinforcedImportance;
    const impStr = colorize(formatImportance(impVal), importanceColor(impVal));
    const rein = String(row.reinforcementCount ?? 0).padStart(4);
    const src = ((row.source || '') + (row.tier === 'cold' ? '*' : '')).padEnd(7);
    const about = truncate(aboutLabel(row), 20).padEnd(20);
    const chat = truncate(chatLabel(row, fullTitles), fullTitles ? 24 : 32).padEnd(fullTitles ? 24 : 32);
    const links = String(linkCount(row)).padStart(5);
    const emb = row.hasEmbedding ? 'Y' : '-';
    // A keystone's line is marked ◆ (a standing fact; never folded or demoted).
    const summary = (Number(row.keystone) === 1 ? '◆ ' : '') + truncate(row.summary || '', sumW);

    const cells = [
      showHolder ? truncate(row.holderName || '(?)', 14).padEnd(14) : null,
      impStr,
      rein,
      src,
      about,
      chat,
      links,
      emb,
      summary,
    ].filter(c => c !== null);
    o.line(cells.join('  '));
  }
}

// ---------- find ----------

/** `data`: `{ pattern, in, count, memories }` (`count` is the rows on this page); a list with `page`. */
async function cmdFind(flags, positional) {
  const pattern = positional[0];
  if (!pattern) {
    throw new CliUsageError('MISSING_ARGUMENT', 'memories find: missing <pattern>. Usage: quilltap memories find [filters] <pattern>');
  }
  const inWhere = flags.findIn || 'summary';
  if (!['summary', 'content', 'both'].includes(inWhere)) {
    throw new CliUsageError('BAD_VALUE', `--in must be one of: summary, content, both (got '${inWhere}')`);
  }
  const { db, openMounts } = await openDb(flags);
  try {
    const { where, params, meta } = buildWhereClause(db, flags, openMounts);
    const like = `%${pattern}%`;

    const matchClauses = [];
    const matchParams = [];
    if (inWhere === 'summary' || inWhere === 'both') {
      matchClauses.push('m.summary LIKE ?');
      matchParams.push(like);
    }
    if (inWhere === 'content' || inWhere === 'both') {
      matchClauses.push('m.content LIKE ?');
      matchParams.push(like);
    }
    const matchSql = `(${matchClauses.join(' OR ')})`;

    let order;
    let orderParams = [];
    let impField = 'reinforcedImportance';
    if (flags.sort) {
      const ob = buildOrderBy(flags.sort, flags.reverse);
      order = ob.order;
      impField = ob.impField;
    } else {
      // Relevance ranking: summary-hit > content-only-hit > then reinforced + recency.
      order = `CASE WHEN m.summary LIKE ? THEN 1 ELSE 2 END,
               m.reinforcedImportance DESC,
               m.createdAt DESC`;
      orderParams = [like];
      if (flags.reverse) {
        // Reverse the relevance dimension by inverting the CASE outcome.
        order = `CASE WHEN m.summary LIKE ? THEN 2 ELSE 1 END,
                 m.reinforcedImportance ASC,
                 m.createdAt ASC`;
      }
    }

    const lim = limitClause(flags);
    const fullWhere = where ? `${where} AND ${matchSql}` : `WHERE ${matchSql}`;
    const sql = `${selectBase(db)} ${fullWhere} ORDER BY ${order} ${lim.sql}`;
    const allParams = [...params, ...matchParams, ...orderParams, ...lim.params];
    const rows = db.prepare(sql).all(...allParams);
    const total = db.prepare(`SELECT COUNT(*) AS n FROM memories m ${fullWhere}`).get(...params, ...matchParams).n;
    const page = makePage({ limit: flags.limit, offset: flags.offset, returned: rows.length, total });
    const data = {
      pattern,
      in: inWhere,
      count: rows.length,
      memories: rows.map(rowToJson),
    };

    if (!out().json) {
      renderTable(rows, { showHolder: meta.allCharacters, impField, fullTitles: flags.fullTitles });
    }
    return result(data, { page });
  } finally {
    db.close();
  }
}

// ---------- grep ----------

/**
 * `data`: the server's search answer as it came (`{ memories, usedEmbedding,
 * … }`); `page` describes the `--top` results (the server neither counts nor
 * offsets them, so `total` is null and `more` false).
 */
async function cmdSemanticGrep(flags, query) {
  const o = out();
  if (!flags.character || flags.character === 'all') {
    throw new CliUsageError('MISSING_ARGUMENT', 'memories grep --semantic requires --character <name|id>.', {
      hint: 'The server search endpoint scopes results to one holder at a time.',
    });
  }

  // Resolve character locally so the server gets a stable UUID.
  let characterId;
  {
    const { db, openMounts } = await openDb(flags);
    try {
      const resolved = resolveCharacter(db, flags.character, openMounts);
      characterId = resolved.id;
    } finally {
      db.close();
    }
  }
  // Sanity-check: the server validates `characterId` as a UUID. If the local
  // resolution returned something else (shouldn't happen), bail early with a
  // useful message rather than letting the server emit a generic "Validation
  // error".
  if (!/^[0-9a-fA-F-]{36}$/.test(characterId)) {
    throw new CliError('ERROR', `could not resolve --character to a UUID (got "${characterId}").`, {
      hint: 'Pass --character <name|id|all> against the same instance the dev server is running.',
    });
  }

  const top = flags.top > 0 ? flags.top : 20;
  const threshold = flags.threshold >= 0 ? flags.threshold : 0.5;
  const { port } = resolveMemoriesServerPort(flags);
  const url = `http://localhost:${port}/api/v1/memories?action=search`;

  const body = { characterId, query, limit: top, minScore: threshold };
  if (flags.source) body.source = flags.source;
  if (flags.minImportance != null) body.minImportance = flags.minImportance;

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw unreachableError(
      err,
      `Could not reach Quilltap server at http://localhost:${port}: ${err.message}`,
      'Semantic search requires the running server (the embedding provider lives there).\n' +
      'Start Quilltap (`quilltap`, or the desktop app) and run the command again.',
    );
  }

  let payload = null;
  try {
    const text = await res.text();
    payload = text ? JSON.parse(text) : null;
  } catch { /* leave payload null */ }

  if (!res.ok) {
    const details = { status: res.status, response: payload };
    // An embedding failure (a dimension mismatch, no provider) comes back as
    // a 400 but is no mistake in the command line: exit 1, as `docs` does.
    const code = payload && typeof payload.code === 'string' ? payload.code : '';
    if (payload && payload.error && /dimension/i.test(payload.error)) {
      throw new CliError('ERROR', payload.error, {
        hint: 'Re-apply the embedding profile, or switch the active profile back to one that matches the corpus.',
        details,
      });
    }
    if (code.startsWith('EMBEDDING_')) {
      throw new CliError('ERROR', payload.error || code, {
        hint: 'Configure an embedding provider in /settings (Embeddings tab) and try again.',
        details,
      });
    }
    const msg = (payload && payload.error) || `HTTP ${res.status}`;
    throw new CliError(codeForHttpStatus(res.status), msg, { details });
  }

  const memories = (payload && payload.memories) || [];
  const page = makePage({ limit: top, offset: 0, returned: memories.length, total: null, more: false });
  if (o.json) return result(payload, { page });

  if (memories.length === 0) {
    o.line('(no matches)');
    return result(payload, { page });
  }

  for (const m of memories) {
    const score = (m.score ?? 0).toFixed(3);
    const summary = (m.summary || '').replace(/\s+/g, ' ').trim();
    const trimmed = summary.length > 100 ? summary.slice(0, 100) + '…' : summary;
    o.line(`${score}  imp ${(m.reinforcedImportance ?? m.importance ?? 0).toFixed(2)}  ${trimmed}`);
    const content = (m.content || '').replace(/\s+/g, ' ').trim();
    const snippet = content.length > 240 ? content.slice(0, 240) + '…' : content;
    if (snippet) o.line(`        ${snippet}`);
  }
  o.line('');
  o.line(`${memories.length} match${memories.length === 1 ? '' : 'es'}` +
    (payload.usedEmbedding === false ? '  (fallback keyword search — no usable embeddings)' : ''));
  return result(payload, { page });
}

/**
 * `data`: `{ pattern, ignoreCase, count, matches }` (`count` is the memories
 * on this page); a list with `page`. The bounds count candidate rows (those
 * the SQL pre-filter passes); a candidate whose lines do not match after all
 * is dropped from the page, so `page.next` is the next candidate's offset and
 * `total` is null (a scan).
 */
async function cmdGrep(flags, positional) {
  const pattern = positional[0];
  if (!pattern) {
    throw new CliUsageError('MISSING_ARGUMENT', 'memories grep: missing <pattern>. Usage: quilltap memories grep [filters] <pattern>');
  }
  if (flags.semantic) {
    return cmdSemanticGrep(flags, pattern);
  }
  const o = out();
  const { db, openMounts } = await openDb(flags);
  try {
    const { where, params } = buildWhereClause(db, flags, openMounts);
    // Always restrict to rows whose content can match — quick pre-filter so we
    // don't read all 32k rows into JS just to drop most of them.
    const likeNeedle = flags.ignoreCase ? `%${pattern.toLowerCase()}%` : `%${pattern}%`;
    const contentClause = flags.ignoreCase
      ? 'LOWER(m.content) LIKE ?'
      : 'm.content LIKE ?';
    const fullWhere = where ? `${where} AND ${contentClause}` : `WHERE ${contentClause}`;

    // One candidate past the limit says whether there are more.
    const lim = limitClause(flags, { peek: true });
    const sql = `${selectBase(db)} ${fullWhere}
                 ORDER BY m.reinforcedImportance DESC, m.createdAt DESC
                 ${lim.sql}`;
    const fetched = db.prepare(sql).all(...params, likeNeedle, ...lim.params);
    const more = flags.limit !== null && fetched.length > flags.limit;
    const rows = more ? fetched.slice(0, flags.limit) : fetched;

    const maxPerFile = flags.max > 0 ? flags.max : 5;
    const ctxLines = flags.context > 0 ? flags.context : 0;
    const results = [];

    for (const row of rows) {
      const matches = findMatches(row.content || '', pattern, {
        ignoreCase: flags.ignoreCase,
        max: maxPerFile,
        context: ctxLines,
      });
      if (matches.length === 0) continue;
      results.push({ row, matches });
    }

    const page = makePage({ limit: flags.limit, offset: flags.offset, returned: results.length, total: null, more });
    // The next page starts after the last candidate read, matched or not.
    if (page.more) page.next = { offset: flags.offset + rows.length };
    const data = {
      pattern,
      ignoreCase: flags.ignoreCase,
      count: results.length,
      matches: results.map(({ row, matches }) => ({
        id: row.id,
        holder: row.holderName,
        aboutCharacter: row.aboutCharName,
        chatTitle: row.chatTitle,
        importance: row.reinforcedImportance,
        matches,
      })),
    };
    if (o.json) return result(data, { page });

    if (results.length === 0) {
      o.line('(no matches)');
      return result(data, { page });
    }

    if (flags.pathsOnly) {
      for (const { row } of results) {
        o.line(row.id);
      }
      return result(data, { page });
    }

    for (const { row, matches } of results) {
      const header = `${colorize(shortId(row.id), C.cyan)}  (holder: ${row.holderName || '?'}, imp ${formatImportance(row.reinforcedImportance).trim()}, chat: "${truncate(chatLabel(row, flags.fullTitles), flags.fullTitles ? 60 : 32)}"):`;
      o.line(header);
      for (const m of matches) {
        const snippetLines = m.context.map((line, idx) => {
          const isMatchLine = idx === m.matchIndexInContext;
          const lineNumPrefix = `  line ${m.line + idx - m.matchIndexInContext}:`;
          if (!isTty()) return `${lineNumPrefix}  ${line}`;
          const colored = isMatchLine
            ? highlightMatch(line, pattern, flags.ignoreCase)
            : colorize(line, C.dim);
          return `${lineNumPrefix}  ${colored}`;
        });
        o.line(snippetLines.join('\n'));
      }
      o.line('');
    }
    return result(data, { page });
  } finally {
    db.close();
  }
}

function findMatches(text, pattern, { ignoreCase, max, context }) {
  if (!text) return [];
  const lines = text.split('\n');
  const needle = ignoreCase ? pattern.toLowerCase() : pattern;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const hay = ignoreCase ? lines[i].toLowerCase() : lines[i];
    if (hay.includes(needle)) {
      const ctxStart = Math.max(0, i - context);
      const ctxEnd = Math.min(lines.length, i + context + 1);
      const slice = lines.slice(ctxStart, ctxEnd);
      out.push({
        line: i + 1,
        text: lines[i],
        context: slice,
        matchIndexInContext: i - ctxStart,
      });
      if (out.length >= max) break;
    }
  }
  return out;
}

function highlightMatch(line, pattern, ignoreCase) {
  if (!pattern) return line;
  try {
    const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(escaped, ignoreCase ? 'gi' : 'g');
    return line.replace(re, (m) => colorize(m, C.bold + C.yellow));
  } catch {
    return line;
  }
}

// ---------- show ----------

/** `data`: the memory (as one row of `ls`), with `related` and `graphMeta` when related memories were walked. */
async function cmdShow(flags, positional) {
  const idArg = positional[0];
  if (!idArg) {
    throw new CliUsageError('MISSING_ARGUMENT', 'memories show: missing <id>. Usage: quilltap memories show <id|prefix>');
  }
  const { db } = await openDb(flags);
  try {
    const id = resolveMemoryId(db, idArg);
    const row = db.prepare(`${selectBase(db)} WHERE m.id = ?`).get(id);
    if (!row) {
      throw new CliError('NOT_FOUND', `Memory ${id} not found`);
    }

    const depthRaw = flags.depth;
    let depth = depthRaw < 0 ? 1 : depthRaw;
    if (flags.noRelated) depth = 0;
    if (depth > 4) depth = 4;
    const maxNodes = flags.maxNodes > 0 ? flags.maxNodes : 100;

    let graph = null;
    if (depth > 0) {
      graph = traverseMemoryGraph(db, id, depth, maxNodes);
    }

    // Pull holder + about character vault IDs so the JSON view is fully resolved.
    const data = rowToJson(row);
    if (graph) data.related = graphToJson(graph.root);
    if (graph) {
      data.graphMeta = {
        visited: graph.visited,
        cycles: graph.cycles,
        truncated: graph.truncated,
      };
    }
    if (!out().json) renderShowText(row, graph, depth);
    return data;
  } finally {
    db.close();
  }
}

/**
 * A memory id from a full id or a prefix of at least 8 characters. Throws
 * NOT_FOUND (exit 3) when nothing matches, BAD_VALUE (exit 2) for a short
 * prefix, and AMBIGUOUS (exit 4) with the first ten matches as `candidates`
 * when several do.
 */
function resolveMemoryId(db, idArg) {
  if (UUID_RE.test(idArg)) {
    const row = db.prepare('SELECT id FROM memories WHERE id = ?').get(idArg);
    if (!row) throw new CliError('NOT_FOUND', `No memory with id ${idArg}`);
    return row.id;
  }
  if (idArg.length < 8) {
    throw new CliUsageError('BAD_VALUE', 'Memory id prefix must be at least 8 characters.');
  }
  const prefix = idArg.toLowerCase();
  const rows = db.prepare("SELECT id FROM memories WHERE LOWER(id) LIKE ? LIMIT 11").all(`${prefix}%`);
  if (rows.length === 0) {
    throw new CliError('NOT_FOUND', `No memory matching prefix '${idArg}'`);
  }
  if (rows.length > 1) {
    const list = rows.slice(0, 10).map(r => `  ${r.id}`).join('\n');
    throw new CliError('AMBIGUOUS', `Multiple memories match prefix '${idArg}':\n${list}${rows.length > 10 ? '\n  …' : ''}`, {
      hint: 'Pass a longer prefix or the full id.',
      candidates: rows.slice(0, 10).map((r) => ({ id: r.id })),
    });
  }
  return rows[0].id;
}

function renderShowText(row, graph, depth) {
  const o = out();
  const sep = '─'.repeat(77);
  o.line(`Memory ${row.id}`);
  o.line(sep);
  const holderName = row.holderName || '?';
  const aboutName = row.aboutCharacterId == null
    ? '(none)'
    : row.aboutCharacterId === row.characterId
      ? 'self'
      : row.aboutCharName || '(unknown)';
  o.line(`  Holder:        ${holderName}    (${shortId(row.characterId)})`);
  o.line(`  About:         ${aboutName}${row.aboutCharacterId && row.aboutCharacterId !== row.characterId ? `    (${shortId(row.aboutCharacterId)})` : ''}`);
  o.line(`  Source:        ${row.source || '(?)'}`);
  o.line(`  Tier:          ${row.tier || 'hot'}${row.supersededById ? `    (superseded by ${shortId(row.supersededById)})` : ''}`);
  o.line(`  Keystone:      ${Number(row.keystone) === 1 ? 'yes (standing fact)' : 'no'}`);
  const reinf = row.reinforcedImportance != null ? Number(row.reinforcedImportance).toFixed(2) : '?';
  const baseImp = row.importance != null ? Number(row.importance).toFixed(2) : '?';
  o.line(`  Importance:    ${reinf} (reinforced from ${baseImp}, count: ${row.reinforcementCount ?? 0})`);
  if (row.createdAt) o.line(`  Created:       ${row.createdAt}`);
  if (row.lastAccessedAt) o.line(`  Last access:   ${row.lastAccessedAt}`);
  if (row.lastReinforcedAt) o.line(`  Last reinf.:   ${row.lastReinforcedAt}`);
  o.line(`  Embedding:     ${row.hasEmbedding ? 'present' : '(none)'}`);
  if (row.chatId) {
    o.line(`  Chat:          "${row.chatTitle || '(untitled)'}"    (${shortId(row.chatId)})`);
    if (row.sourceMessageId) {
      o.line(`  Source msg:    ${shortId(row.sourceMessageId)}    (in chat above)`);
    }
  } else {
    o.line(`  Chat:          (manual entry)`);
  }
  if (row.projectId) {
    o.line(`  Project:       ${row.projectName || '(?)'}    (${shortId(row.projectId)})`);
  } else {
    o.line(`  Project:       (none)`);
  }

  try {
    const kw = JSON.parse(row.keywords || '[]');
    if (kw.length) o.line(`  Keywords:      [${kw.join(', ')}]`);
  } catch { /* ignore */ }
  try {
    const tags = JSON.parse(row.tags || '[]');
    if (tags.length) o.line(`  Tags:          [${tags.join(', ')}]`);
  } catch { /* ignore */ }

  o.line('');
  o.line('Summary:');
  o.line(`  ${row.summary || '(no summary)'}`);
  o.line('');
  o.line('Content:');
  for (const line of (row.content || '').split('\n')) {
    o.line(`  ${line}`);
  }

  if (depth > 0 && graph && graph.root) {
    const direct = (graph.root.children || []).filter(c => c && !c.cycle && !c.missing);
    o.line('');
    o.line(`Related (${direct.length} direct, --depth ${depth}):`);
    for (const child of graph.root.children || []) {
      if (!child) continue;
      if (child.cycle) {
        o.line(`  ↺ ${shortId(child.id)}  (already shown)`);
        continue;
      }
      if (child.missing) {
        o.line(`  ✗ ${shortId(child.id)}  (deleted or missing)`);
        continue;
      }
      const imp = child.reinforcedImportance != null ? Number(child.reinforcedImportance).toFixed(2) : '?';
      const sum = truncate(child.summary || '', 80);
      o.line(`  ▸ ${shortId(child.id)}  (imp ${imp})  "${sum}"`);
    }
  }
}

// ---------- tree ----------

/** `data`: `{ root, visited, cycles, truncated, depth, maxNodes }`, `root` the nested graph. */
async function cmdTree(flags, positional) {
  const idArg = positional[0];
  if (!idArg) {
    throw new CliUsageError('MISSING_ARGUMENT', 'memories tree: missing <id>. Usage: quilltap memories tree <id|prefix>');
  }
  const { db } = await openDb(flags);
  try {
    const id = resolveMemoryId(db, idArg);
    let depth = flags.depth >= 0 ? flags.depth : 2;
    if (depth > 4) depth = 4;
    const maxNodes = flags.maxNodes > 0 ? Math.min(flags.maxNodes, 1000) : 100;

    const graph = traverseMemoryGraph(db, id, depth, maxNodes);

    const data = {
      root: graphToJson(graph.root),
      visited: graph.visited,
      cycles: graph.cycles,
      truncated: graph.truncated,
      depth,
      maxNodes,
    };
    const o = out();
    if (o.json) return data;

    if (!graph.root) {
      o.line('(no nodes — max-nodes cap hit before root could render)');
      return data;
    }

    renderTreeNode(graph.root, '', true, true);
    o.line('');
    const depthSuffix = graph.truncated ? `, depth ${depth} reached (max-nodes ${maxNodes} hit)` : `, depth ${depth} reached`;
    o.line(`${graph.visited} nodes visited, ${graph.cycles} cycles detected${depthSuffix}.`);
    return data;
  } finally {
    db.close();
  }
}

function renderTreeNode(node, prefix, isLast, isRoot) {
  if (!node) return;
  if (node.cycle) {
    out().line(`${prefix}${isLast ? '└─' : '├─'} ↺ ${shortId(node.id)}  (already shown)`);
    return;
  }
  if (node.missing) {
    out().line(`${prefix}${isLast ? '└─' : '├─'} ✗ ${shortId(node.id)}  (deleted or missing)`);
    return;
  }
  const imp = node.reinforcedImportance != null ? Number(node.reinforcedImportance).toFixed(2) : '?';
  const sum = truncate(node.summary || '', 80);
  if (isRoot) {
    out().line(`${shortId(node.id)}  (imp ${imp})  "${sum}"`);
  } else {
    out().line(`${prefix}${isLast ? '└─' : '├─'} ${shortId(node.id)}  (imp ${imp})  "${sum}"`);
  }
  const children = node.children || [];
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    const last = i === children.length - 1;
    const childPrefix = isRoot ? '' : prefix + (isLast ? '   ' : '│  ');
    renderTreeNode(child, childPrefix, last, false);
  }
}

// Walk the related-memory graph rooted at `rootId`. Maintains a visited-set
// for cycle handling; renders dangling edges as { missing: true } leaves;
// halts early when the visit count would exceed `maxNodes`.
function traverseMemoryGraph(db, rootId, maxDepth, maxNodes) {
  const visited = new Set();
  let cycleCount = 0;
  let truncated = false;
  const stmt = db.prepare(
    'SELECT id, summary, reinforcedImportance, relatedMemoryIds FROM memories WHERE id = ?'
  );

  function walk(id, depth) {
    if (visited.size >= maxNodes) { truncated = true; return null; }
    if (visited.has(id)) { cycleCount++; return { id, cycle: true }; }
    visited.add(id);
    const row = stmt.get(id);
    if (!row) return { id, missing: true };
    if (depth >= maxDepth) return { ...row, children: [] };
    let childIds = [];
    try { childIds = JSON.parse(row.relatedMemoryIds || '[]'); } catch { childIds = []; }
    const children = childIds.map(cid => walk(cid, depth + 1)).filter(Boolean);
    return { ...row, children };
  }

  return { root: walk(rootId, 0), visited: visited.size, cycles: cycleCount, truncated };
}

function graphToJson(node) {
  if (!node) return null;
  if (node.cycle) return { id: node.id, cycle: true };
  if (node.missing) return { id: node.id, missing: true };
  return {
    id: node.id,
    summary: node.summary,
    reinforcedImportance: node.reinforcedImportance,
    children: (node.children || []).map(graphToJson),
  };
}

// ---------- status ----------

/**
 * With --character (a name or id): `data` is `{ holders: [{ holder, counts,
 * tiers, aboutDistribution, embeddings, graph, top, maintenance }] }`, the
 * holder in full, and text mode prints its block. Without it (or with
 * `all`): one summary row per holder, the same in text and JSON (§5.4,
 * settled item 6): `{ holders: [{ holder, total, auto, manual, hot, cold,
 * digests, missingEmbeddings, danglingEdges, lastJob }] }`.
 */
async function cmdStatus(flags) {
  const { db, openMounts } = await openDb(flags);
  try {
    const oneHolder = Boolean(flags.character && flags.character !== 'all');
    let holderRows;
    if (oneHolder) {
      const c = resolveCharacter(db, flags.character, openMounts);
      holderRows = [{ id: c.id, name: c.name }];
    } else {
      holderRows = db.prepare(`
        SELECT c.id, c.name, COUNT(m.id) AS cnt
        FROM characters c
        LEFT JOIN memories m ON m.characterId = c.id
        GROUP BY c.id
        HAVING cnt > 0
        ORDER BY cnt DESC, c.name
      `).all();
    }

    // The parent's maintenance ledger (last run per phase, last demotion's
    // effectiveness) lives in the running server; ask it, briefly. Without a
    // server the job rows still say when maintenance last ran.
    // The summary (no --character) needs neither: it is the counts and the
    // newest job only, so it asks no server and reads no top memories.
    let ledger = null;
    if (oneHolder) {
      let ledgerPort = 3000;
      try {
        ledgerPort = resolveMemoriesServerPort(flags, { quiet: true }).port;
      } catch { /* openDb already validated the instance; fall back to the default */ }
      ledger = await fetchMaintenanceLedger(ledgerPort);
    }

    const report = [];
    for (const holder of holderRows) {
      const stats = computeHolderStats(db, holder.id, { summary: !oneHolder });
      stats.maintenance = {
        recentJobs: recentMaintenanceJobs(db, holder.id, oneHolder ? 3 : 1),
        ledger: ledger ? ledger.find((e) => e.characterId === holder.id) || null : null,
        ledgerReachable: !!ledger,
      };
      report.push({ holder, stats });
    }

    const data = {
      holders: oneHolder
        ? report.map(({ holder, stats }) => ({ holder: { id: holder.id, name: holder.name }, ...stats }))
        : report.map(statusSummaryRow),
    };
    const o = out();

    if (!o.json) {
      if (oneHolder) {
        for (const { holder, stats } of report) {
          renderStatusBlock(holder, stats);
          o.line('');
        }
      } else {
        renderStatusSummary(data.holders);
      }
    }

    // After the holders, report any dangling edges on stderr so the user
    // notices the inconsistency without it cluttering the structured output.
    const danglingTotal = report.reduce((sum, r) => sum + r.stats.graph.danglingEdges, 0);
    if (danglingTotal > 0) {
      o.warn(
        'DANGLING_EDGES',
        `${danglingTotal} dangling related-memory edges across all holders. ` +
        `These are JSON UUIDs in relatedMemoryIds that no longer resolve to a memory.`
      );
    }
    return data;
  } finally {
    db.close();
  }
}

/** The server's maintenance ledger, or null when the server cannot be reached. */
async function fetchMaintenanceLedger(port) {
  try {
    const res = await fetch(`http://localhost:${port}/api/v1/memories?action=maintenance-status`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return null;
    const payload = await res.json();
    return Array.isArray(payload && payload.ledger) ? payload.ledger : null;
  } catch {
    return null;
  }
}

/** The character's most recent MEMORY_MAINTENANCE job rows, newest first. */
function recentMaintenanceJobs(db, characterId, limit = 3) {
  try {
    return db.prepare(`
      SELECT id, status, updatedAt, lastError,
             json_extract(payload, '$.reason') AS reason,
             json_extract(payload, '$.phases') AS phases
      FROM background_jobs
      WHERE type = 'MEMORY_MAINTENANCE'
        AND json_extract(payload, '$.characterId') = ?
      ORDER BY updatedAt DESC
      LIMIT ?
    `).all(characterId, limit).map((row) => ({
      ...row,
      phases: row.phases ? JSON.parse(row.phases) : null,
    }));
  } catch {
    return [];
  }
}

/**
 * One holder's statistics. `summary` (the no-filter `status`) skips the top
 * memories, which only the full report prints.
 */
function computeHolderStats(db, characterId, { summary = false } = {}) {
  const counts = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN source = 'AUTO' THEN 1 ELSE 0 END) AS auto,
      SUM(CASE WHEN source = 'MANUAL' THEN 1 ELSE 0 END) AS manual,
      SUM(CASE WHEN aboutCharacterId = characterId THEN 1 ELSE 0 END) AS selfRef,
      SUM(CASE WHEN aboutCharacterId IS NOT NULL AND aboutCharacterId != characterId THEN 1 ELSE 0 END) AS aboutOthers,
      SUM(CASE WHEN aboutCharacterId IS NULL THEN 1 ELSE 0 END) AS legacy,
      SUM(CASE WHEN embedding IS NOT NULL THEN 1 ELSE 0 END) AS withEmbedding,
      SUM(CASE WHEN embedding IS NULL THEN 1 ELSE 0 END) AS withoutEmbedding
    FROM memories
    WHERE characterId = ?
  `).get(characterId);

  // Tier rollup — guarded so pre-tier instances still report.
  let tiers = { hot: counts.total || 0, cold: 0, consolidated: 0 };
  try {
    const t = db.prepare(`
      SELECT
        SUM(CASE WHEN COALESCE(tier, 'hot') = 'hot' THEN 1 ELSE 0 END) AS hot,
        SUM(CASE WHEN tier = 'cold' THEN 1 ELSE 0 END) AS cold,
        SUM(CASE WHEN source = 'CONSOLIDATED' THEN 1 ELSE 0 END) AS consolidated
      FROM memories WHERE characterId = ?
    `).get(characterId);
    tiers = { hot: t.hot || 0, cold: t.cold || 0, consolidated: t.consolidated || 0 };
  } catch { /* tier column absent: everything is hot */ }

  const graph = scanDanglingEdges(db, { characterId });

  const topMemories = summary ? [] : db.prepare(`
    SELECT id, summary, reinforcedImportance
    FROM memories
    WHERE characterId = ?
    ORDER BY reinforcedImportance DESC, createdAt DESC
    LIMIT 5
  `).all(characterId);

  return {
    counts: {
      total: counts.total || 0,
      auto: counts.auto || 0,
      manual: counts.manual || 0,
    },
    tiers,
    aboutDistribution: {
      selfReferential: counts.selfRef || 0,
      aboutOthers: counts.aboutOthers || 0,
      legacy: counts.legacy || 0,
    },
    embeddings: {
      present: counts.withEmbedding || 0,
      missing: counts.withoutEmbedding || 0,
    },
    graph: {
      withLinks: graph.withLinks,
      isolated: graph.isolated,
      avgDegree: graph.avgDegree,
      maxDegree: graph.maxDegree,
      danglingEdges: graph.danglingEdges,
    },
    top: topMemories,
  };
}

/**
 * One holder's summary row (`memories status` without --character): the
 * counts of each block of the full report, and the newest maintenance job.
 * The per-holder detail (top memories, every job, the ledger) needs
 * --character.
 */
function statusSummaryRow({ holder, stats }) {
  const job = stats.maintenance && stats.maintenance.recentJobs[0];
  return {
    holder: { id: holder.id, name: holder.name },
    total: stats.counts.total,
    auto: stats.counts.auto,
    manual: stats.counts.manual,
    hot: stats.tiers.hot,
    cold: stats.tiers.cold,
    digests: stats.tiers.consolidated,
    missingEmbeddings: stats.embeddings.missing,
    danglingEdges: stats.graph.danglingEdges,
    lastJob: job ? { id: job.id, status: job.status, updatedAt: job.updatedAt } : null,
  };
}

function renderStatusSummary(rows) {
  const o = out();
  if (rows.length === 0) return;
  o.table(rows.map((r) => ({
    holder: r.holder.name,
    id: shortId(r.holder.id),
    total: r.total,
    auto: r.auto,
    manual: r.manual,
    hot: r.hot,
    cold: r.cold,
    digests: r.digests,
    'no-emb': r.missingEmbeddings,
    dangling: r.danglingEdges,
    'last job': r.lastJob ? `${r.lastJob.status} ${r.lastJob.updatedAt}` : '-',
  })));
  o.note('(One row per holder; --character <name|id> for the full report.)');
}

function renderStatusBlock(holder, stats) {
  const o = out();
  o.line(`Holder: ${holder.name}   (${shortId(holder.id)})`);
  o.line(`  Total memories:        ${stats.counts.total}`);
  o.line(`    AUTO:                ${stats.counts.auto}`);
  o.line(`    MANUAL:              ${stats.counts.manual}`);
  o.line(`  Tiers:`);
  o.line(`    hot:                 ${stats.tiers.hot}`);
  o.line(`    cold:                ${stats.tiers.cold}`);
  o.line(`    digests (CONSOLIDATED): ${stats.tiers.consolidated}`);
  o.line(`  About-distribution:`);
  o.line(`    self-referential:    ${stats.aboutDistribution.selfReferential}`);
  o.line(`    about-others:        ${stats.aboutDistribution.aboutOthers}`);
  const legacySuffix = stats.aboutDistribution.legacy > 0 ? '   ⚠ run alignment migration?' : '';
  o.line(`    legacy (NULL):       ${stats.aboutDistribution.legacy}${legacySuffix}`);
  o.line(`  Embeddings:`);
  o.line(`    present:             ${stats.embeddings.present}`);
  const missingSuffix = stats.embeddings.missing > 0 ? '   ⚠ may not be recallable' : '';
  o.line(`    missing:             ${stats.embeddings.missing}${missingSuffix}`);
  o.line(`  Graph:`);
  o.line(`    nodes with links:    ${stats.graph.withLinks}`);
  o.line(`    isolated (0 links):  ${stats.graph.isolated}`);
  o.line(`    avg degree:          ${stats.graph.avgDegree}`);
  o.line(`    max degree:          ${stats.graph.maxDegree}`);
  const danglingSuffix = stats.graph.danglingEdges > 0 ? '   ⚠ JSON UUIDs that no longer resolve' : '';
  o.line(`    dangling edges:      ${stats.graph.danglingEdges}${danglingSuffix}`);
  if (stats.maintenance) renderMaintenance(stats.maintenance);
  if (stats.top.length) {
    o.line(`  Top by reinforcedImportance:`);
    for (const t of stats.top) {
      const imp = t.reinforcedImportance != null ? Number(t.reinforcedImportance).toFixed(2) : '?';
      o.line(`    ${shortId(t.id)}  (imp ${imp})  "${truncate(t.summary || '', 80)}"`);
    }
  }
}

function renderMaintenance(m) {
  const o = out();
  o.line(`  Maintenance:`);
  if (m.ledger) {
    // The phases are the server's; print the ones it reports a run for.
    const runs = Object.entries(m.ledger.lastRun || {});
    if (runs.length === 0) o.line('    no phase has run since the server started');
    for (const [phase, run] of runs) {
      o.line(`    ${(phase + ':').padEnd(22)}${run.at} (${run.reason})`);
    }
    const d = m.ledger.lastDemotion;
    if (d) {
      if (d.excess === 0) {
        o.line(`    last demotion:       within the cap${d.effective ? '' : '; automatic demotion looks again in an hour'}`);
      } else {
        o.line(`    last demotion:       ${d.demoted} of ${d.excess} over the cap${d.effective ? '' : '   ⚠ ineffective; watermark backing off'}`);
      }
    }
  } else if (!m.ledgerReachable) {
    o.line(`    ledger:              (server not reachable; job history only)`);
  }
  if (m.recentJobs.length === 0) {
    o.line(`    jobs:                none recorded`);
  }
  for (const job of m.recentJobs) {
    const phases = Array.isArray(job.phases) ? job.phases.join(',') : 'all';
    const err = job.lastError ? `  ⚠ ${truncate(job.lastError, 60)}` : '';
    o.line(`    job ${shortId(job.id)}  ${job.status.padEnd(10)} ${job.updatedAt}  ${job.reason || '?'}  [${phases}]${err}`);
  }
}

// ---------- validate ----------

/**
 * `data`: `{ scanned, characterIds, totals, holders, repair? }`. While a
 * dangling link remains (always after a read-only validate or a rehearsal;
 * after a --write repair only if the server reported nothing repaired), the
 * command fails with PROBLEMS_FOUND (exit 8) and that report as
 * `error.details`. A memory without an embedding alone is a warning
 * (MISSING_EMBEDDINGS), never a failure.
 */
async function cmdValidate(flags) {
  const o = out();
  let characterId = null;
  let local;
  const { db, openMounts } = await openDb(flags);
  try {
    let holderRows;
    if (flags.character && flags.character !== 'all') {
      const c = resolveCharacter(db, flags.character, openMounts);
      holderRows = [{ id: c.id, name: c.name }];
      characterId = c.id;
    } else {
      // Every holder in the memories table — including one whose character
      // row is gone — so the local scan covers the same rows the server's
      // unscoped repair scans and scrubs (review of PR 98).
      holderRows = db.prepare(`
        SELECT h.characterId AS id, COALESCE(c.name, '(missing character ' || substr(h.characterId, 1, 8) || ')') AS name
          FROM (SELECT DISTINCT characterId FROM memories) h
          LEFT JOIN characters c ON c.id = h.characterId
         ORDER BY c.name IS NULL, c.name
      `).all();
    }
    local = scanForValidate(db, holderRows, Boolean(flags.list));
  } finally {
    db.close();
  }

  const t = local.totals;
  if (t.missingEmbeddings > 0) {
    const Y = o.palette('stderr');
    const message = `${t.missingEmbeddings} memories have no embedding and cannot be recalled by meaning.`;
    o.warn('MISSING_EMBEDDINGS', message, { text: `${Y.yellow}Warning: ${message}${Y.reset}` });
  }
  if (!o.json) renderValidateText(local, characterId, flags);

  // --repair hands the fix (or its rehearsal) to the running server, which is
  // the only database writer. It is a guarded write (§5.5): without --write
  // the server rehearses it, and the guard decides whether to apply it.
  let repair = null;
  let rehearsed = null;
  if (flags.repair) {
    const ask = async (dryRun) => {
      const body = { dryRun };
      if (characterId) body.characterId = characterId;
      const payload = await postMemoriesAction(flags, 'repair', body, {
        why: 'The repair runs inside the server (it is the only database writer, and it queues the embedding jobs).',
        announce: o.json ? undefined : (url) => o.note(
          `${body.dryRun ? 'Rehearsing' : 'Running'} graph repair via ${url}`
        ),
      });
      return (payload && payload.report) || null;
    };
    if (!flags.write) {
      rehearsed = await ask(true);
      if (!o.json) renderRepairText(rehearsed);
      if (!repairFindsAnything(rehearsed)) {
        flags.ctx.nothingToChange();
        repair = rehearsed;
      } else if (await flags.ctx.confirmWrite({ totals: local.totals, repair: rehearsed })) {
        repair = await ask(false);
        if (!o.json) renderRepairText(repair);
      } else {
        repair = rehearsed;
      }
    } else {
      repair = await ask(false);
      if (!o.json) renderRepairText(repair);
    }
  }

  const data = {
    scanned: characterId ? 'single' : 'all',
    characterIds: local.perHolder.map(({ holder }) => holder.id),
    totals: local.totals,
    holders: local.perHolder.map(({ holder, stats, digests }) => ({
      holder: { id: holder.id, name: holder.name },
      ...stats,
      ...digests,
    })),
    ...(flags.repair ? { repair } : {}),
  };

  // A --dry-run of the repair is a preview: it exits 0 with the rehearsal.
  if (flags.repair && rehearsed && repair === rehearsed && repairFindsAnything(rehearsed)) {
    return flags.ctx.dryRun(data);
  }

  // Problems found while dangling links remain: always after a read-only
  // validate; after a repair only if the server reported nothing repaired (a
  // missing embedding alone is a warning, never a failure).
  const dangling = t.danglingEdges + t.danglingConsolidatedFrom + t.danglingSupersededBy;
  const repaired = Boolean(flags.repair && repair && !repair.dryRun && repair.repaired);
  if (dangling > 0 && !repaired) {
    throw new CliError(
      'PROBLEMS_FOUND',
      `${dangling} dangling memory link${dangling === 1 ? '' : 's'} (${t.danglingEdges} related, ` +
      `${t.danglingConsolidatedFrom} consolidatedFrom, ${t.danglingSupersededBy} supersededById).`,
      { details: data },
    );
  }
  return data;
}

/** Run every read-only integrity scan over the holders. */
function scanForValidate(db, holderRows, includePairs) {
  const allIds = loadMemoryIds(db);
  const columns = memoryColumns(db);
  const totals = {
    nodes: 0,
    edges: 0,
    danglingEdges: 0,
    danglingConsolidatedFrom: 0,
    digestsWithDanglingMembers: 0,
    danglingSupersededBy: 0,
    missingEmbeddings: 0,
  };
  const perHolder = [];
  for (const holder of holderRows) {
    const stats = scanDanglingEdges(db, { characterId: holder.id, includePairs, allIds });
    const digests = scanDigestIntegrity(db, { characterId: holder.id, includePairs, allIds, columns });
    totals.nodes += stats.nodes;
    totals.edges += stats.totalEdges;
    totals.danglingEdges += stats.danglingEdges;
    totals.danglingConsolidatedFrom += digests.consolidatedFrom.links;
    totals.digestsWithDanglingMembers += digests.consolidatedFrom.digests;
    totals.danglingSupersededBy += digests.supersededBy;
    totals.missingEmbeddings += digests.missingEmbeddings;
    perHolder.push({ holder, stats, digests });
  }
  return { totals, perHolder };
}

function renderValidateText(local, characterId, flags) {
  const o = out();
  const { totals: t, perHolder } = local;
  const scope = characterId ? `holder ${perHolder[0].holder.name}` : `${perHolder.length} holders`;
  const drift = t.edges > 0 ? ((t.danglingEdges / t.edges) * 100).toFixed(2) : '0.00';
  o.line(`Scanned ${scope}: ${t.nodes} memories, ${t.edges} edges, ${t.danglingEdges} dangling (${drift}%).`);
  o.line(`Digests: ${t.danglingConsolidatedFrom} dangling consolidatedFrom member(s) across ` +
    `${t.digestsWithDanglingMembers} digest(s); ${t.danglingSupersededBy} dangling supersededById.`);
  // The missing-embedding warning is cmdValidate's (on stderr, and in the envelope).

  const dangling = t.danglingEdges + t.danglingConsolidatedFrom + t.danglingSupersededBy;
  if (dangling === 0) {
    o.line(colorize('Graph is clean.', C.green));
  } else if (flags.list) {
    o.line('');
    for (const { holder, stats, digests } of perHolder) {
      const related = stats.danglingPairs || [];
      const members = digests.consolidatedFromPairs || [];
      const superseded = digests.supersededByPairs || [];
      if (related.length + members.length + superseded.length === 0) continue;
      o.line(colorize(`${holder.name}  (${shortId(holder.id)})`, C.bold));
      for (const pair of related) {
        o.line(`  related     ${shortId(pair.sourceId)}  →  ${pair.targetIds.map(shortId).join(', ')}`);
      }
      for (const pair of members) {
        o.line(`  digest      ${shortId(pair.digestId)}  ⊃  ${pair.memberIds.map(shortId).join(', ')}`);
      }
      for (const pair of superseded) {
        o.line(`  superseded  ${shortId(pair.memberId)}  →  ${shortId(pair.digestId)}`);
      }
    }
  } else {
    o.line(colorize('Run with --list to see the offending memory IDs and dangling targets.', C.yellow));
  }
  if ((dangling > 0 || t.missingEmbeddings > 0) && !flags.repair) {
    o.line(colorize('Run with --repair to rehearse the fix on the running server (add --write to apply it).', C.yellow));
  }
}

/** Whether a repair report (a rehearsal) found anything to repair. */
function repairFindsAnything(report) {
  if (!report) return false;
  const f = report.found || {};
  const related = f.related || { links: 0 };
  const cf = f.consolidatedFrom || { links: 0 };
  return related.links + cf.links + (f.supersededBy || 0) + (f.missingEmbeddings || 0) > 0;
}

function renderRepairText(report) {
  const o = out();
  if (!report) {
    o.line(colorize('The server returned no repair report.', C.yellow));
    return;
  }
  const f = report.found || {};
  const related = f.related || { links: 0, rows: 0 };
  const cf = f.consolidatedFrom || { links: 0, digests: 0 };
  o.line('');
  o.line(colorize(`Server graph repair (${report.dryRun ? 'dry run' : 'applied'}${report.characterId ? '' : ', every memory'}):`, C.bold));
  o.line(`  found: ${related.links} dangling related link(s) on ${related.rows} row(s); ` +
    `${cf.links} dangling consolidatedFrom member(s) on ${cf.digests} digest(s); ` +
    `${f.supersededBy || 0} dangling supersededById; ${f.missingEmbeddings || 0} row(s) without an embedding.`);
  if (report.dryRun) {
    o.line(repairFindsAnything(report)
      ? colorize('  Nothing was changed. Add --write to scrub the links and queue the embedding jobs.', C.yellow)
      : colorize('  Nothing to repair.', C.green));
    return;
  }
  const r = report.repaired || {};
  o.line(`  repaired: ${r.relatedRowsTouched || 0} row(s) relinked, ${r.digestsTouched || 0} digest(s) touched, ` +
    `${r.membersCut || 0} member(s) cut loose, ${r.charactersAffected || 0} character(s) affected; ` +
    `${r.embeddingJobsQueued || 0} embedding job(s) queued.`);
  if (r.embeddingSkippedReason) {
    o.line(colorize(`  Embedding jobs not queued: ${r.embeddingSkippedReason} (set a default embedding profile, then run again).`, C.yellow));
  }
}

// ---------- keystone ----------

/**
 * Mark or unmark a keystone. The id resolves locally (read-only); the change
 * itself goes to the running server's memory PUT, through the edit chokepoint
 * that enforces the per-subject limit and invalidates the frozen archive.
 */
/**
 * `data`: `{ id, keystone, changed }`, or with --dry-run `{ id, keystone,
 * wouldBe, changed: false, dryRun: true }`. Without --write or --dry-run the
 * guard asks on a terminal, or fails with WRITE_REQUIRED and that preview.
 */
async function cmdKeystone(flags, positional) {
  const idArg = positional[0];
  if (!idArg) {
    throw new CliUsageError('MISSING_ARGUMENT', 'memories keystone: missing <id>. Usage: quilltap memories keystone <id|prefix> [--off] [--write]');
  }
  const o = out();
  const want = !flags.off;
  const { db } = await openDb(flags);
  let row;
  try {
    const id = resolveMemoryId(db, idArg);
    row = db.prepare(`${selectBase(db)} WHERE m.id = ?`).get(id);
    if (!row) throw new CliError('NOT_FOUND', `Memory ${id} not found`);
  } finally {
    db.close();
  }
  const is = Number(row.keystone) === 1;
  const label = `${shortId(row.id)} (${truncate(row.summary || '', 60)})`;
  const guard = flags.ctx;
  if (is === want) {
    const msg = `${label} is ${want ? 'already' : 'not'} a keystone; nothing to do.`;
    if (!o.json) o.line(msg);
    guard.nothingToChange();
    return { id: row.id, keystone: is, changed: false };
  }
  // A guarded write (§5.5): say what would change, then ask the guard.
  const preview = { id: row.id, keystone: is, wouldBe: want, changed: false };
  if (!flags.write && !o.json) o.line(`Would ${want ? 'mark' : 'unmark'} ${label} as a keystone.`);
  if (!(await guard.confirmWrite(preview))) return guard.dryRun(preview);
  const payload = await putMemory(flags, row.id, { keystone: want }, {
    why: 'Changing a keystone needs the running server (the only database writer).',
  });
  const now = Boolean(payload && payload.memory && payload.memory.keystone);
  if (!o.json) o.line(`${want ? 'Marked' : 'Unmarked'} ${label} as a keystone.`);
  return { id: row.id, keystone: now, changed: now === want };
}

// ---------- help ----------

// ---------- dispatcher ----------

/** Resolve --character locally to a UUID, for verbs that call the running server. */
async function resolveCharacterIdForServer(flags) {
  const { db, openMounts } = await openDb(flags);
  try {
    return resolveCharacter(db, flags.character, openMounts).id;
  } finally {
    db.close();
  }
}

/** Run one memories verb, as the dispatcher calls it. */
async function runVerb(verb, input, ctx) {
  const flags = { ...options(input), port: ctx.globals.port, ctx };
  const positional = input.args;
  if ((flags.write || flags.dryRun) && verb === 'validate' && !flags.repair) {
    throw new CliUsageError('FLAG_CONFLICT', '--write and --dry-run apply to memories validate only with --repair.');
  }
  switch (verb) {
    case 'ls': return cmdLs(flags);
    case 'find': return cmdFind(flags, positional);
    case 'grep': return cmdGrep(flags, positional);
    case 'show': return cmdShow(flags, positional);
    case 'tree': return cmdTree(flags, positional);
    case 'status': return cmdStatus(flags);
    case 'validate': return cmdValidate(flags);
    case 'keystone': return cmdKeystone(flags, positional);
    case 'maintain': return cmdMaintain(flags, resolveCharacterIdForServer);
    default: throw new CliError('ERROR', `Unknown memories subcommand: ${verb}`);
  }
}

const handlers = Object.fromEntries(
  ['ls', 'find', 'grep', 'show', 'tree', 'status', 'validate', 'keystone', 'maintain']
    .map((verb) => [verb, (input, ctx) => runVerb(verb, input, ctx)]),
);

module.exports = {
  handlers,
  options,
  // Exported for unit tests:
  resolveCharacterIdForServer,
  renderRepairText,
  buildWhereClause,
  buildOrderBy,
  traverseMemoryGraph,
  findMatches,
  resolveMemoryId,
};
