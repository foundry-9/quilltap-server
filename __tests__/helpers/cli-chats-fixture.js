'use strict';

/**
 * An instance for the CLI's read verbs (`chats`, `characters`, `settings`,
 * `jobs`, `profiles`, `logs`), built in a temporary directory on the real
 * driver with unencrypted databases (no `.dbkey`), for tests that spawn the
 * binary with `--data-dir`.
 *
 * The tables come from DDL.md (cli-fixture-instance.js's `ddlFor`). The
 * message search index comes from the server's own
 * `ensureChatMessageFtsSchema`, never a copy, with the server's `qt_text`
 * registered on the connection first, so the index triggers fill the index as
 * the rows go in, exactly as on a live instance. One message is stored
 * compressed (`textToBlob`), as long messages are.
 *
 * Every name and line is invented.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const { ddlFor, loadDriver, insert, MAIN_TABLES, LOG_TABLES, MOUNT_TABLES } = require('./cli-fixture-instance');
const { ensureChatMessageFtsSchema } = require('../../lib/database/backends/sqlite/chat-message-fts');
const { registerTextCodecFunction } = require('../../lib/database/backends/sqlite/text-codec-function');
const { textToBlob } = require('../../lib/database/text-compression');
const { SINGLE_USER_ID } = require('../../lib/auth/single-user-id');

const id = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;

const IDS = {
  tobias: id(101),
  emeraude: id(102),
  pell: id(103),
  project: id(201),
  watch: id(301),
  market: id(302),
  seatTobias: id(401),
  seatEmeraude: id(402),
  seatTobias2: id(403),
  profile: id(501),
  imageProfile: id(502),
  embeddingProfile: id(503),
  vault: id(601),
  vaultFile: id(602),
  vaultLink: id(603),
  jobDead: 'dead0001-0000-4000-8000-000000000000',
  jobFailed: 'fa110001-0000-4000-8000-000000000000',
  jobDone: 'd0e00001-0000-4000-8000-000000000000',
  jobPending: 'fa120002-0000-4000-8000-000000000000',
  m: (n) => id(700 + n),
};

const T = (day, hour = 9, minute = 0) =>
  `2026-11-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00.000Z`;

/** A long line, long enough that the repository would store it compressed. */
const LONG_LINE =
  'The lamp room smelled of brass polish and café au lait. ' +
  'Tobias checked every gear of the old mechanism, one by one, and wrote each reading in the ledger. '.repeat(8);

function seat(seatId, characterId, controlledBy, extra = {}) {
  return {
    id: seatId, type: 'CHARACTER', characterId, controlledBy, displayOrder: 0, isActive: true,
    status: 'active', hasHistoryAccess: false, createdAt: T(1), updatedAt: T(1), ...extra,
  };
}

function seedMain(db) {
  insert(db, 'projects', { id: IDS.project, name: 'Clockwork Garden', createdAt: T(1), updatedAt: T(1) });
  insert(db, 'characters', {
    id: IDS.tobias, userId: SINGLE_USER_ID, name: 'Tobias Nettlefold', controlledBy: 'llm',
    defaultConnectionProfileId: IDS.profile, characterDocumentMountPointId: IDS.vault, createdAt: T(1), updatedAt: T(1),
  });
  insert(db, 'characters', { id: IDS.emeraude, userId: SINGLE_USER_ID, name: 'Émeraude Vashti', controlledBy: 'user', createdAt: T(1), updatedAt: T(1) });
  insert(db, 'characters', { id: IDS.pell, userId: SINGLE_USER_ID, name: 'Pell Ashgrove', archivedAt: T(3), createdAt: T(1), updatedAt: T(3) });

  insert(db, 'connection_profiles', {
    id: IDS.profile, userId: SINGLE_USER_ID, name: 'Brass Engine', provider: 'ANTHROPIC', apiKeyId: 'key-1',
    modelName: 'model-a', isDefault: 1, createdAt: T(1), updatedAt: T(1),
  });
  insert(db, 'image_profiles', { id: IDS.imageProfile, userId: SINGLE_USER_ID, name: 'Lamplight', provider: 'OPENAI', modelName: 'image-b', createdAt: T(1), updatedAt: T(1) });
  insert(db, 'embedding_profiles', { id: IDS.embeddingProfile, userId: SINGLE_USER_ID, name: 'Index Weaver', provider: 'OLLAMA', modelName: 'embed-c', createdAt: T(1), updatedAt: T(1) });

  insert(db, 'chats', {
    id: IDS.watch, userId: SINGLE_USER_ID, title: 'Lighthouse Watch', chatType: 'salon', projectId: IDS.project,
    participants: JSON.stringify([
      seat(IDS.seatTobias, IDS.tobias, 'llm', { connectionProfileId: IDS.profile }),
      seat(IDS.seatEmeraude, IDS.emeraude, 'user'),
      seat(id(404), IDS.pell, 'llm', { status: 'removed' }),
    ]),
    messageCount: 7, lastMessageAt: T(20, 12), createdAt: T(10), updatedAt: T(20, 12),
  });
  insert(db, 'chats', {
    id: IDS.market, userId: SINGLE_USER_ID, title: 'Harbor Market', chatType: 'brahma',
    participants: JSON.stringify([seat(IDS.seatTobias2, IDS.tobias, 'llm')]),
    messageCount: 2, lastMessageAt: T(5), createdAt: T(4), updatedAt: T(5),
  });

  const msg = (n, row) => insert(db, 'chat_messages', { id: IDS.m(n), type: 'message', ...row });
  msg(1, { chatId: IDS.watch, role: 'USER', participantId: IDS.seatEmeraude, content: 'Did you wind the chronometer before the storm?', createdAt: T(20, 8) });
  msg(2, { chatId: IDS.watch, role: 'ASSISTANT', participantId: IDS.seatTobias, content: 'I wound the brass chronometer twice, as always.', createdAt: T(20, 9) });
  msg(3, { chatId: IDS.watch, role: 'ASSISTANT', systemSender: 'host', content: 'The chronometer chimes the hour for everyone.', createdAt: T(20, 10) });
  msg(4, { chatId: IDS.watch, role: 'TOOL', content: '{"tool":"chronometer_check","ok":true}', createdAt: T(20, 10) });
  msg(5, { chatId: IDS.watch, type: 'system', role: 'SYSTEM', systemEventType: 'MEMORY_EXTRACTION', content: 'Memory extraction looked at the chronometer talk.', createdAt: T(20, 11) });
  msg(6, { chatId: IDS.watch, role: 'ASSISTANT', participantId: IDS.seatTobias, content: textToBlob(LONG_LINE), createdAt: T(20, 12) });
  msg(7, {
    chatId: IDS.watch, role: 'ASSISTANT', customAnnouncer: JSON.stringify({ kind: 'custom', displayName: 'Town Crier' }),
    content: 'Hear ye: the café on the quay opens at dawn.', createdAt: T(20, 12, 30),
  });
  msg(8, { chatId: IDS.market, role: 'ASSISTANT', participantId: IDS.seatTobias2, content: 'The walking tour of the market leaves at noon.', createdAt: T(5, 8) });
  msg(9, { chatId: IDS.market, role: 'USER', content: 'a b c', createdAt: T(5, 9) });

  insert(db, 'memories', { id: id(801), characterId: IDS.tobias, content: 'Tobias winds the chronometer.', summary: 'Winds the chronometer', createdAt: T(20), updatedAt: T(20) });

  const job = (jobId, type, status, createdAt, extra = {}) => insert(db, 'background_jobs', {
    id: jobId, userId: SINGLE_USER_ID, type, status, scheduledAt: createdAt, createdAt, updatedAt: createdAt,
    payload: JSON.stringify({ chatId: IDS.watch }), ...extra,
  });
  job(IDS.jobDone, 'TITLE_UPDATE', 'COMPLETED', T(20, 14), { completedAt: T(20, 14), attempts: 1 });
  job(IDS.jobDead, 'MEMORY_EXTRACTION', 'DEAD', T(20, 13), { attempts: 3, lastError: 'The provider refused the request.' });
  job(IDS.jobFailed, 'CONTEXT_SUMMARY', 'FAILED', T(20, 12), { attempts: 1, lastError: 'Timed out.' });
  job(IDS.jobPending, 'MEMORY_EXTRACTION', 'PENDING', T(20, 11));

  insert(db, 'instance_settings', { key: 'dataRetention', value: JSON.stringify({ staleChatDays: 45 }) });
  insert(db, 'instance_settings', { key: 'highest_app_version', value: '4.17.0' });
  insert(db, 'instance_settings', { key: 'timezone', value: JSON.stringify('Europe/Lisbon') });
  // The chat_settings table, frozen since the 4.17 fold: `settings get` never reads it.
  insert(db, 'chat_settings', {
    id: id(901), userId: SINGLE_USER_ID, timezone: 'America/Halifax', tagStyles: JSON.stringify({ quest: { color: 'teal' } }),
    autoDetectRng: 1, createdAt: T(1), updatedAt: T(2),
  });
  // A row left by a retired user id: newer, and never the one read.
  insert(db, 'chat_settings', {
    id: id(902), userId: 'retired-user', timezone: 'Pacific/Fiji', avatarDisplayMode: 'NEVER', createdAt: T(1), updatedAt: T(25),
  });
}

function seedMounts(db) {
  insert(db, 'doc_mount_points', {
    id: IDS.vault, name: 'Tobias Nettlefold Character Vault', basePath: '', mountType: 'database', storeType: 'character',
    createdAt: T(1), updatedAt: T(1),
  });
  const props = JSON.stringify({ aliases: ['Toby', 'the Keeper'], pronouns: { subject: 'he', object: 'him', possessive: 'his' } });
  insert(db, 'doc_mount_files', { id: IDS.vaultFile, sha256: 'a'.repeat(64), fileType: 'json', source: 'database', fileSizeBytes: props.length, createdAt: T(1), updatedAt: T(1) });
  insert(db, 'doc_mount_file_links', {
    id: IDS.vaultLink, fileId: IDS.vaultFile, mountPointId: IDS.vault, relativePath: 'properties.json', fileName: 'properties.json',
    lastModified: T(1), createdAt: T(1), updatedAt: T(1),
  });
  insert(db, 'doc_mount_documents', {
    id: id(604), fileId: IDS.vaultFile, content: props, contentSha256: 'b'.repeat(64), plainTextLength: props.length,
    createdAt: T(1), updatedAt: T(1),
  });
}

/** One log line as the logger writes it. */
function logLine(at, level, message) {
  return JSON.stringify({ timestamp: at.toISOString(), level, message, context: { service: 'quilltap' } });
}

/**
 * The log folder: the active combined.log (today's lines), and two rolled
 * files, combined.0.log (yesterday) and combined.1.log (a week ago), each
 * with its modification time set to its last line, as the logger leaves them.
 */
function writeLogs(logsDir, now) {
  const hoursAgo = (h) => new Date(now.getTime() - h * 3_600_000);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  // Lines today, after local midnight (at least a minute in).
  const todayAt = (min) => new Date(Math.max(today.getTime() + 60_000, now.getTime() - min * 60_000));
  const files = [
    ['combined.1.log', [logLine(hoursAgo(24 * 7), 'error', 'A week-old failure'), logLine(hoursAgo(24 * 7 - 1), 'info', 'Old start')], hoursAgo(24 * 7 - 1)],
    ['combined.0.log', [logLine(hoursAgo(30), 'error', 'Yesterday the index stalled'), logLine(hoursAgo(29), 'debug', 'Yesterday detail')], hoursAgo(29)],
    ['combined.log', [
      logLine(todayAt(3), 'info', 'Server ready'),
      'plain text line',
      logLine(todayAt(2), 'error', 'Today the provider refused'),
      logLine(todayAt(1), 'warn', 'Today a slow request'),
    ], null],
  ];
  for (const [name, lines, mtime] of files) {
    const file = path.join(logsDir, name);
    fs.writeFileSync(file, `${lines.join('\n')}\n`);
    if (mtime) fs.utimesSync(file, mtime, mtime);
  }
}

/** Build the instance. Returns `{ root, ids, cleanup() }`. */
function buildChatsFixture({ now = new Date() } = {}) {
  const Database = loadDriver();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-chats-fixture-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir);
  fs.mkdirSync(path.join(root, 'logs'));
  writeLogs(path.join(root, 'logs'), now);

  const main = new Database(path.join(dataDir, 'quilltap.db'));
  registerTextCodecFunction(main);
  for (const t of MAIN_TABLES) main.exec(ddlFor(t));
  ensureChatMessageFtsSchema(main);
  seedMain(main);
  main.close();

  const logs = new Database(path.join(dataDir, 'quilltap-llm-logs.db'));
  for (const t of LOG_TABLES) logs.exec(ddlFor(t));
  logs.close();

  const mounts = new Database(path.join(dataDir, 'quilltap-mount-index.db'));
  for (const t of MOUNT_TABLES) mounts.exec(ddlFor(t));
  seedMounts(mounts);
  mounts.close();

  return { root, ids: IDS, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

module.exports = { buildChatsFixture, IDS, LONG_LINE };
