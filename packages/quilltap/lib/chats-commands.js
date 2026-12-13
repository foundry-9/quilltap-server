'use strict';

/**
 * `quilltap chats ls | show | grep | export`: the chats of an instance, read
 * from the main database on a read-only connection, with or without the
 * server running (spec 4.17 CLI surface, §5.8).
 *
 * Which messages count is the server's rule, `chatMessageVisibilitySql`
 * (lib/database/backends/sqlite/chat-message-visibility.ts, through the core
 * bundle), with three levels: the conversation (what a character said: the
 * search index's eligibility), `--staff` (also the Staff's lines and
 * announcements) and `--all-rows` (every row, tool results and bookkeeping
 * events included). `chats grep` asks the full-text index at the default
 * level with the server's own query plan (`buildFtsMatchExpression`) and
 * re-applies the rule to the joined row, as the Salon's search does; the
 * wider levels, and a query the index cannot serve, scan the decoded text.
 *
 * A regenerated line keeps every variant of its swipe group; the Salon shows
 * the newest. By default these commands read that one too, through the
 * server's swipe rule (`chatMessageLiveSwipeSql`, beside the visibility rule);
 * `--all-swipes` reads every stored variant (#584).
 *
 * `chat_messages.content` is a compressed text column: SQL reads it only
 * through `qt_text()`, and only for the rows that survive `ORDER BY … LIMIT`
 * (the sorter would otherwise decode every match).
 */

const fs = require('fs');
const path = require('path');
const {
  cliCore,
  openReadContext,
  resolveCharacter,
  resolveChat,
  resolveProject,
  foldName,
  closeQuietly,
} = require('./db-helpers');
const { out, result, makePage, listBounds, pageOf } = require('./cli/output');
const { CliUsageError } = require('./cli/errors');
const { parseTimeArg } = require('./cli/time');

// ---------- shared pieces ----------

/** The visibility level the flags ask for: 'conversation', 'staff' or 'all'. */
function levelOf(flags) {
  if (flags.staff && flags['all-rows']) {
    throw new CliUsageError('FLAG_CONFLICT', '--staff and --all-rows choose different rows; give one (--all-rows includes the Staff).');
  }
  if (flags['all-rows']) return 'all';
  if (flags.staff) return 'staff';
  return 'conversation';
}

/**
 * Which rows a command reads: the visibility `level` and whether every swipe
 * variant counts ('--all-swipes') or only the one the Salon shows.
 */
function rowsOf(flags) {
  return { level: levelOf(flags), allSwipes: Boolean(flags['all-swipes']) };
}

/** The rules' SQL for `alias` (the server's, from the core bundle). */
function visibility(alias, rows) {
  const core = cliCore();
  const sql = core.chatMessageVisibilitySql(alias, rows.level);
  return rows.allSwipes ? sql : `${sql} AND ${core.chatMessageLiveSwipeSql(alias)}`;
}

/** SQL LIMIT for a list bound: -1 (no limit) under --all. */
function sqlLimit(limit) {
  return limit === null ? -1 : limit;
}

/** A time flag as an ISO string, or null when it was not given. */
function timeFlag(flags, name) {
  return flags[name] === undefined ? null : parseTimeArg(String(flags[name]), { flag: `--${name}` });
}

/** A JSON column's value, or `fallback` when it is empty or not JSON. */
function parseJson(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/** A chat's seats, parsed from its `participants` column. */
function seatsOf(raw) {
  const seats = parseJson(raw, []);
  return Array.isArray(seats) ? seats.filter((s) => s && typeof s === 'object') : [];
}

/** Every character's name by id (one small read; the speaker names need it). */
function characterNames(db) {
  return new Map(db.prepare('SELECT id, name FROM characters').all().map((r) => [r.id, r.name]));
}

/** The seats still in the chat (a removed seat is history, not a participant). */
function presentSeats(seats) {
  return seats.filter((s) => s.status !== 'removed');
}

/**
 * Who spoke a row: the announcer's name for an announcement, the Staff
 * member's display name for a Staff line, the seat's character for a
 * participant, `user` for a USER row with no participant, else null.
 */
function speakerOf(row, seatsById, names) {
  if (row.customAnnouncer) {
    const a = parseJson(row.customAnnouncer, null);
    if (a && typeof a === 'object') {
      if (a.kind === 'character' && a.characterId && names.has(a.characterId)) return names.get(a.characterId);
      if (a.displayName) return a.displayName;
    }
    return 'Announcement';
  }
  if (row.systemSender) return cliCore().staffDisplayName(row.systemSender);
  if (row.participantId) {
    const seat = seatsById.get(row.participantId);
    if (seat && names.has(seat.characterId)) return names.get(seat.characterId);
  }
  if (row.role === 'USER') return 'user';
  return null;
}

/**
 * What a row is: an `event` (a bookkeeping row or a SYSTEM line), a `staff`
 * line (a Staff member or an announcer), a `tool` result, or a `message`.
 */
function kindOf(row) {
  if (row.type && row.type !== 'message') return 'event';
  if (row.systemSender || row.customAnnouncer) return 'staff';
  if (row.role === 'TOOL') return 'tool';
  if (row.role === 'USER' || row.role === 'ASSISTANT') return 'message';
  return 'event';
}

/** The chat's card: id, title, type and its participants with their profiles. */
function chatCard(db, chatRow, names) {
  const seats = presentSeats(seatsOf(chatRow.participants));
  const profileIds = [...new Set(seats.map((s) => s.connectionProfileId).filter(Boolean))];
  const profiles = new Map();
  if (profileIds.length > 0) {
    const rows = db.prepare(
      `SELECT id, name FROM connection_profiles WHERE id IN (${profileIds.map(() => '?').join(', ')})`,
    ).all(...profileIds);
    for (const r of rows) profiles.set(r.id, r.name);
  }
  return {
    id: chatRow.id,
    title: chatRow.title,
    chatType: chatRow.chatType || 'salon',
    participants: seats.map((s) => ({
      name: names.get(s.characterId) || null,
      controlledBy: s.controlledBy || 'llm',
      connectionProfile: s.connectionProfileId
        ? { id: s.connectionProfileId, name: profiles.get(s.connectionProfileId) || null }
        : null,
    })),
  };
}

/** The chat row `ref` names (id or title), with what the card needs. */
function findChatRow(db, ref) {
  const chat = resolveChat(db, String(ref));
  return db.prepare('SELECT id, title, chatType, participants FROM chats WHERE id = ?').get(chat.id);
}

/**
 * A chat's messages that `rows` chooses, newest first, `limit` of them from `offset`
 * (all of them when `limit` is null), shaped for output. The text is decoded
 * only for the rows kept.
 */
function readMessages(db, chatRow, rows, { limit, offset }, names) {
  const seatsById = new Map(seatsOf(chatRow.participants).map((s) => [s.id, s]));
  const found = db.prepare(`
    SELECT m."id" AS id, m."createdAt" AS createdAt, m."role" AS role, m."type" AS type,
           m."participantId" AS participantId, m."systemSender" AS systemSender,
           m."customAnnouncer" AS customAnnouncer, qt_text(m."content") AS content
      FROM (SELECT mm."id" AS mid, mm."createdAt" AS ca
              FROM "chat_messages" mm
             WHERE mm."chatId" = ? AND ${visibility('mm', rows)}
             ORDER BY mm."createdAt" DESC, mm."id" DESC
             LIMIT ? OFFSET ?) s
      JOIN "chat_messages" m ON m."id" = s."mid"
     ORDER BY s."ca" DESC, m."id" DESC
  `).all(chatRow.id, sqlLimit(limit), offset);
  return found.map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    speaker: speakerOf(r, seatsById, names),
    role: r.role,
    kind: kindOf(r),
    content: r.content,
  }));
}

/** How many of a chat's messages `rows` shows. */
function countMessages(db, chatId, rows) {
  return db.prepare(
    `SELECT count(*) AS n FROM "chat_messages" mm WHERE mm."chatId" = ? AND ${visibility('mm', rows)}`,
  ).get(chatId).n;
}

/** A transcript line for the text forms: `createdAt  speaker: content`. */
function transcriptLine(m) {
  return `[${m.createdAt}] ${m.speaker || m.role || m.kind}: ${m.content == null ? '' : m.content}`;
}

// ---------- chats ls ----------

async function cmdLs(input, cli) {
  const { flags, args } = input;
  const o = out();
  const bounds = listBounds(flags);
  const since = timeFlag(flags, 'since');
  const query = args[0] === undefined ? '' : String(args[0]);
  const rc = await openReadContext(cli);
  const db = rc.openMain();
  try {
    const where = [];
    const params = [];
    let heading = null;
    if (flags.character !== undefined) {
      const c = resolveCharacter(db, String(flags.character), rc.openMounts);
      where.push(`json_valid(c."participants") AND EXISTS (SELECT 1 FROM json_each(c."participants") p
        WHERE json_extract(p.value, '$.characterId') = ?)`);
      params.push(c.id);
      heading = `Chats with ${c.name}`;
    }
    if (flags.project !== undefined) {
      const p = resolveProject(db, String(flags.project));
      where.push('c."projectId" = ?');
      params.push(p.id);
      heading = heading ? `${heading} in ${p.name}` : `Chats in ${p.name}`;
    }
    if (flags.type !== undefined) {
      where.push(`COALESCE(c."chatType", 'salon') = ?`);
      params.push(String(flags.type));
    }
    if (since) {
      where.push('c."lastMessageAt" >= ?');
      params.push(since);
    }
    const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const select = `
      SELECT c."id" AS id, c."title" AS title, COALESCE(c."chatType", 'salon') AS chatType,
             c."messageCount" AS messageCount, c."lastMessageAt" AS lastMessageAt,
             c."participants" AS participants, pr."id" AS projectId, pr."name" AS projectName
        FROM "chats" c LEFT JOIN "projects" pr ON pr."id" = c."projectId"
        ${whereSql}
       ORDER BY c."lastMessageAt" DESC, c."id"`;

    let rows;
    let page;
    if (query) {
      // Titles are matched with the server's name fold, in JavaScript:
      // SQLite's LOWER() folds ASCII only (#561).
      const needle = foldName(query);
      const all = db.prepare(select).all(...params).filter((r) => foldName(r.title || '').includes(needle));
      ({ rows, page } = pageOf(all, bounds));
    } else {
      rows = db.prepare(`${select} LIMIT ? OFFSET ?`).all(...params, sqlLimit(bounds.limit), bounds.offset);
      const total = db.prepare(`SELECT count(*) AS n FROM "chats" c ${whereSql}`).get(...params).n;
      page = makePage({ limit: bounds.limit, offset: bounds.offset, returned: rows.length, total });
    }

    const names = characterNames(db);
    const data = rows.map((r) => ({
      id: r.id,
      title: r.title,
      chatType: r.chatType,
      messageCount: r.messageCount == null ? 0 : r.messageCount,
      lastMessageAt: r.lastMessageAt || null,
      project: r.projectId ? { id: r.projectId, name: r.projectName } : null,
      participants: presentSeats(seatsOf(r.participants)).map((s) => ({
        name: names.get(s.characterId) || null,
        controlledBy: s.controlledBy || 'llm',
      })),
    }));

    if (!o.json) {
      if (heading) o.line(heading);
      if (data.length === 0) o.line('(no chats)');
      else {
        o.table(data.map((c) => ({
          lastMessageAt: c.lastMessageAt || '',
          id: c.id,
          type: c.chatType,
          messages: c.messageCount,
          title: c.title,
          participants: c.participants.map((p) => p.name || '?').join(', '),
          project: c.project ? c.project.name : '',
        })));
      }
    }
    return result(data, { page });
  } finally {
    closeQuietly(db);
  }
}

// ---------- chats show ----------

async function cmdShow(input, cli) {
  const { flags, args } = input;
  const o = out();
  const rows = rowsOf(flags);
  const { level } = rows;
  // --last is the old spelling of this bound (db messages took it).
  const f = flags.last !== undefined && flags.limit === undefined ? { ...flags, limit: flags.last } : flags;
  const bounds = listBounds(f, 20);
  const rc = await openReadContext(cli);
  const db = rc.openMain();
  try {
    const chatRow = findChatRow(db, args[0]);
    const names = characterNames(db);
    const card = chatCard(db, chatRow, names);
    const total = countMessages(db, chatRow.id, rows);
    const messages = bounds.limit === 0 ? [] : readMessages(db, chatRow, rows, bounds, names).reverse();
    const page = makePage({ limit: bounds.limit, offset: bounds.offset, returned: messages.length, total });

    if (!o.json) {
      o.line(`${card.title} (${card.id}) — ${card.chatType}`);
      for (const p of card.participants) {
        o.line(`  ${p.name || '?'} (${p.controlledBy})${p.connectionProfile ? ` — ${p.connectionProfile.name || p.connectionProfile.id}` : ''}`);
      }
      o.line(`Showing ${messages.length} of ${total} messages${level === 'conversation' ? '' : ` (${level === 'staff' ? 'with the Staff' : 'every row'})`}${rows.allSwipes ? ' (every swipe)' : ''}, oldest first.`);
      if (messages.length > 0) {
        o.line('');
        o.table(messages.map((m) => ({ createdAt: m.createdAt, speaker: m.speaker || '', kind: m.kind, content: m.content })));
      }
    }
    return result({ chat: card, messages }, { page });
  } finally {
    closeQuietly(db);
  }
}

// ---------- chats grep ----------

/**
 * The scope the filters give, as SQL on the message alias `mm`: one chat, the
 * chats a character takes part in, the chats of a project, and a time window.
 */
function grepScope(db, flags, rc) {
  const where = [];
  const params = [];
  if (flags.chat !== undefined) {
    where.push('mm."chatId" = ?');
    params.push(resolveChat(db, String(flags.chat)).id);
  }
  if (flags.character !== undefined) {
    const c = resolveCharacter(db, String(flags.character), rc.openMounts);
    where.push(`mm."chatId" IN (SELECT c."id" FROM "chats" c
      WHERE json_valid(c."participants") AND EXISTS (SELECT 1 FROM json_each(c."participants") p
        WHERE json_extract(p.value, '$.characterId') = ?))`);
    params.push(c.id);
  }
  if (flags.project !== undefined) {
    where.push('mm."chatId" IN (SELECT c."id" FROM "chats" c WHERE c."projectId" = ?)');
    params.push(resolveProject(db, String(flags.project)).id);
  }
  const since = timeFlag(flags, 'since');
  const until = timeFlag(flags, 'until');
  if (since) {
    where.push('mm."createdAt" >= ?');
    params.push(since);
  }
  if (until) {
    where.push('mm."createdAt" <= ?');
    params.push(until);
  }
  return { sql: where.map((w) => ` AND ${w}`).join(''), params };
}

/**
 * The matching rows as a subquery of `mid` (message id), `cid` (chat id) and
 * `ca` (createdAt), and its parameters. The index at the default level (its
 * eligibility re-applied to the joined row, as the server's search does, so
 * an index built under an older rule never shows a row the rule excludes);
 * otherwise a scan of the decoded text with `LIKE … ESCAPE '\'`.
 */
function matchSource(plan, rows, scope, phrase) {
  if (plan.kind === 'fts' && rows.level === 'conversation') {
    return {
      scan: false,
      sql: `SELECT x."messageId" AS mid, mm."chatId" AS cid, mm."createdAt" AS ca
              FROM "chat_messages_fts" f
              JOIN "chat_messages_fts_map" x ON x."ftsId" = f.rowid
              JOIN "chat_messages" mm ON mm."id" = x."messageId"
             WHERE "chat_messages_fts" MATCH ?
               AND ${visibility('mm', rows)}${scope.sql}`,
      params: [plan.match, ...scope.params],
    };
  }
  const like = plan.kind === 'fallback' ? plan.likePattern : `%${cliCore().escapeLikeLiteral(phrase)}%`;
  return {
    scan: true,
    sql: `SELECT mm."id" AS mid, mm."chatId" AS cid, mm."createdAt" AS ca
            FROM "chat_messages" mm
           WHERE ${visibility('mm', rows)}${scope.sql}
             AND qt_text(mm."content") LIKE ? ESCAPE '\\'`,
    params: [...scope.params, like],
  };
}

/** How many rows a scan of `rows` reads (for its SCAN warning). */
function scannedRows(db, rows, scope) {
  return db.prepare(
    `SELECT count(*) AS n FROM "chat_messages" mm WHERE ${visibility('mm', rows)}${scope.sql}`,
  ).get(...scope.params).n;
}

/** Whether the full-text index exists on this database. */
function hasIndex(db) {
  const n = db.prepare(
    `SELECT count(*) AS n FROM sqlite_master WHERE name IN ('chat_messages_fts', 'chat_messages_fts_map')`,
  ).get().n;
  return n === 2;
}

async function cmdGrep(input, cli) {
  const { flags, args } = input;
  const o = out();
  const phrase = String(args[0] === undefined ? '' : args[0]);
  if (!phrase.trim()) throw new CliUsageError('BAD_VALUE', 'Give a phrase to find.');
  const rows = rowsOf(flags);
  const { level } = rows;
  const bounds = listBounds(flags);
  const rc = await openReadContext(cli);
  const db = rc.openMain();
  try {
    const scope = grepScope(db, flags, rc);
    let plan = cliCore().buildFtsMatchExpression(phrase);
    if (plan.kind === 'fts' && level === 'conversation' && !hasIndex(db)) {
      o.warn('NO_INDEX', 'This instance has no message search index yet; the messages were scanned instead.');
      plan = { kind: 'fallback', likePattern: `%${cliCore().escapeLikeLiteral(phrase)}%`, tokens: plan.tokens, reason: 'no-index' };
    }
    const source = matchSource(plan, rows, scope, phrase);
    if (source.scan) {
      const n = scannedRows(db, rows, scope);
      const why = level !== 'conversation'
        ? `--${level === 'staff' ? 'staff' : 'all-rows'} reaches rows the search index does not hold`
        : 'the phrase has no word of two or more letters for the search index';
      o.warn('SCAN', `Scanned the text of ${n} message${n === 1 ? '' : 's'} (substring match), because ${why}.`);
    }

    const chatTitles = (ids) => {
      const map = new Map();
      if (ids.length === 0) return map;
      const rows = db.prepare(`SELECT id, title FROM "chats" WHERE id IN (${ids.map(() => '?').join(', ')})`).all(...ids);
      for (const r of rows) map.set(r.id, r.title);
      return map;
    };

    if (flags['by-chat']) {
      const grouped = `SELECT s."cid" AS chatId, count(*) AS hits, max(s."ca") AS lastHitAt
                         FROM (${source.sql}) s GROUP BY s."cid"`;
      const rows = db.prepare(`${grouped} ORDER BY lastHitAt DESC, chatId LIMIT ? OFFSET ?`)
        .all(...source.params, sqlLimit(bounds.limit), bounds.offset);
      const total = db.prepare(`SELECT count(*) AS n FROM (${grouped})`).get(...source.params).n;
      const titles = chatTitles(rows.map((r) => r.chatId));
      const data = rows.map((r) => ({ chat: { id: r.chatId, title: titles.get(r.chatId) || null }, hits: r.hits, lastHitAt: r.lastHitAt }));
      if (!o.json) {
        if (data.length === 0) o.line('(no matches)');
        else o.table(data.map((d) => ({ lastHitAt: d.lastHitAt, hits: d.hits, id: d.chat.id, title: d.chat.title || '' })));
      }
      return result(data, { page: makePage({ limit: bounds.limit, offset: bounds.offset, returned: data.length, total }) });
    }

    // One row past the limit says whether there is more; an index search is
    // also counted (cheap), a scan is not (it would read the text twice).
    const fetch = bounds.limit === null ? -1 : bounds.limit + (source.scan ? 1 : 0);
    const ids = db.prepare(`SELECT s."mid" AS mid, s."cid" AS cid, s."ca" AS ca FROM (${source.sql}) s
                            ORDER BY s."ca" DESC, s."mid" DESC LIMIT ? OFFSET ?`)
      .all(...source.params, fetch, bounds.offset);
    let more;
    let total = null;
    if (source.scan) {
      more = bounds.limit !== null && ids.length > bounds.limit;
      if (more) ids.length = bounds.limit;
    } else {
      total = db.prepare(`SELECT count(*) AS n FROM (${source.sql})`).get(...source.params).n;
    }

    // Decode only the rows kept.
    const detail = db.prepare(`SELECT m."id" AS id, m."chatId" AS chatId, m."createdAt" AS createdAt, m."role" AS role,
                                      m."type" AS type, m."participantId" AS participantId, m."systemSender" AS systemSender,
                                      m."customAnnouncer" AS customAnnouncer, qt_text(m."content") AS content
                                 FROM "chat_messages" m WHERE m."id" = ?`);
    const names = characterNames(db);
    const chatIds = [...new Set(ids.map((r) => r.cid))];
    const chats = new Map();
    if (chatIds.length > 0) {
      const rows = db.prepare(`SELECT id, title, participants FROM "chats" WHERE id IN (${chatIds.map(() => '?').join(', ')})`).all(...chatIds);
      for (const r of rows) chats.set(r.id, { title: r.title, seats: new Map(seatsOf(r.participants).map((s) => [s.id, s])) });
    }
    const { createSnippet } = cliCore();
    const data = ids.map(({ mid }) => {
      const m = detail.get(mid);
      const chat = chats.get(m.chatId) || { title: null, seats: new Map() };
      return {
        chat: { id: m.chatId, title: chat.title },
        message: { id: m.id, createdAt: m.createdAt, speaker: speakerOf(m, chat.seats, names), role: m.role, kind: kindOf(m) },
        snippet: createSnippet(m.content || '', phrase, 120),
      };
    });
    if (!o.json) {
      if (data.length === 0) o.line('(no matches)');
      else {
        o.table(data.map((d) => ({
          createdAt: d.message.createdAt,
          chat: d.chat.title || d.chat.id,
          speaker: d.message.speaker || '',
          snippet: d.snippet,
        })));
      }
    }
    const page = makePage({ limit: bounds.limit, offset: bounds.offset, returned: data.length, total, more });
    return result(data, { page });
  } finally {
    closeQuietly(db);
  }
}

// ---------- chats export ----------

/**
 * The transcript as Markdown: a title, its participants, one section per
 * message. A plain dump of the rows `--staff` / `--all-rows` choose, stamped
 * with their stored times. It is deliberately not the Salon's Export Markdown
 * (`buildMarkdownTranscript`), which picks its own rows, collapses swipes and
 * stamps the chat's story time; the help says the two differ (#585).
 */
function toMarkdown({ chat, messages }) {
  const lines = [`# ${chat.title || 'Untitled chat'}`, ''];
  if (chat.participants.length > 0) {
    lines.push(`Participants: ${chat.participants.map((p) => p.name || '?').join(', ')}`, '');
  }
  for (const m of messages) {
    const who = (m.speaker || m.role || m.kind || '').replace(/\s+/g, ' ').trim();
    lines.push(`## ${who}${m.kind === 'message' ? '' : ` (${m.kind})`} — ${m.createdAt}`, '');
    const body = (m.content || '').trim();
    if (body) lines.push(body, '');
  }
  return lines.join('\n').replace(/\n*$/, '\n');
}

/** The transcript as plain text: one `[createdAt] speaker: content` line per message. */
function toText({ chat, messages }) {
  return [`${chat.title || 'Untitled chat'}`, '', ...messages.map(transcriptLine)].join('\n') + '\n';
}

const EXPORT_FORMATS = { md: toMarkdown, txt: toText, json: (transcript) => `${JSON.stringify(transcript, null, 2)}\n` };

async function cmdExport(input, cli) {
  const { flags, args } = input;
  const o = out();
  const rows = rowsOf(flags);
  const format = flags.format === undefined ? 'md' : String(flags.format);
  const rc = await openReadContext(cli);
  const db = rc.openMain();
  let transcript;
  try {
    const chatRow = findChatRow(db, args[0]);
    const names = characterNames(db);
    transcript = {
      chat: chatCard(db, chatRow, names),
      messages: readMessages(db, chatRow, rows, { limit: null, offset: 0 }, names).reverse(),
    };
  } finally {
    closeQuietly(db);
  }
  const text = EXPORT_FORMATS[format](transcript);

  if (flags.out !== undefined) {
    const target = path.resolve(String(flags.out));
    fs.writeFileSync(target, text);
    const written = { out: target, format, bytes: Buffer.byteLength(text), messages: transcript.messages.length };
    o.line(`Wrote ${written.messages} message${written.messages === 1 ? '' : 's'} to ${target} (${format}, ${written.bytes} bytes).`);
    return written;
  }
  // The transcript is the result: printed whole, never cut.
  o.write(text);
  return transcript;
}

module.exports = {
  handlers: { ls: cmdLs, show: cmdShow, grep: cmdGrep, export: cmdExport },
  levelOf,
  rowsOf,
  speakerOf,
  kindOf,
  EXPORT_FORMATS,
};
