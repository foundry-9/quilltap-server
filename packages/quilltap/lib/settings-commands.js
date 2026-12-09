'use strict';

/**
 * `quilltap settings get [key]`: an instance's settings as `{ key, value,
 * source }` rows, read on a read-only connection (spec 4.17 CLI surface,
 * §5.8).
 *
 * Two places hold settings until the settings spec folds them into one:
 * `instance_settings` (key and JSON value) and the instance's `chat_settings`
 * row, whose columns are read as keys (`id`, `userId`, `createdAt` and
 * `updatedAt` skipped; JSON columns parsed). When both name a key,
 * `instance_settings` wins and a SETTING_SHADOWED warning says so.
 * `chatSettingsEntries` is the whole of the second source, so retiring it
 * (refactor 4.17 S6.P3) is one deletion.
 *
 * The `chat_settings` row is the one the server reads for the instance
 * (`chatSettings.findForInstance()`): the single user's row, the newest by
 * `updatedAt`. Rows left under retired user ids are never read.
 *
 * `settings set` is catalogued but not available yet: it needs a server
 * route the settings spec adds (`notAvailable`).
 */

const { cliCore, openReadContext, closeQuietly } = require('./db-helpers');
const { out } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');

/** The `chat_settings` columns that are bookkeeping, not settings. */
const SKIPPED_COLUMNS = new Set(['id', 'userId', 'createdAt', 'updatedAt']);

/** A stored value as JSON data when it is JSON, else as it is. */
function parseValue(raw) {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** A `chat_settings` column's value: a JSON object or array parsed, anything else as stored. */
function parseColumn(raw) {
  if (typeof raw !== 'string') return raw;
  const t = raw.trim();
  if (!(t.startsWith('{') || t.startsWith('['))) return raw;
  try {
    return JSON.parse(t);
  } catch {
    return raw;
  }
}

/** Every `instance_settings` row as an entry. */
function instanceEntries(db) {
  return db.prepare('SELECT "key", "value" FROM "instance_settings" ORDER BY "key"').all()
    .map((r) => ({ key: r.key, value: parseValue(r.value), source: 'instance_settings' }));
}

/**
 * The instance's `chat_settings` row, column by column, as entries; [] when
 * there is no table or no row. The row is the single user's, newest first, as
 * `chatSettings.findForInstance()` reads it.
 */
function chatSettingsEntries(db) {
  const table = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'chat_settings'`).get();
  if (!table) return [];
  const row = db.prepare('SELECT * FROM "chat_settings" WHERE "userId" = ? ORDER BY "updatedAt" DESC LIMIT 1')
    .get(cliCore().SINGLE_USER_ID);
  if (!row) return [];
  return Object.keys(row)
    .filter((k) => !SKIPPED_COLUMNS.has(k))
    .map((k) => ({ key: k, value: parseColumn(row[k]), source: 'chat_settings' }));
}

/**
 * Both sources merged by key, sorted, and the keys both hold:
 * `{ settings, shadowed }`. `instance_settings` wins a clash.
 */
function allSettings(db) {
  const byKey = new Map();
  const shadowed = [];
  for (const e of chatSettingsEntries(db)) byKey.set(e.key, e);
  for (const e of instanceEntries(db)) {
    if (byKey.has(e.key)) shadowed.push(e.key);
    byKey.set(e.key, e);
  }
  const settings = [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { settings, shadowed };
}

/** The SETTING_SHADOWED warning for a key both sources hold. */
function warnShadowed(o, key) {
  o.warn('SETTING_SHADOWED', `"${key}" is in both instance_settings and chat_settings; the instance_settings value is shown.`);
}

/** A value for the text form: a string as it is, anything else as JSON. */
function valueText(value, pretty) {
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, pretty ? 2 : 0);
}

async function cmdGet(input, cli) {
  const { args } = input;
  const o = out();
  const rc = await openReadContext(cli);
  const db = rc.openMain();
  try {
    const { settings, shadowed } = allSettings(db);
    if (args[0] !== undefined) {
      const key = String(args[0]);
      const entry = settings.find((e) => e.key === key);
      if (!entry) {
        throw new CliError('NOT_FOUND', `No setting "${key}".`, { hint: 'Run "quilltap settings get" for every key.' });
      }
      if (shadowed.includes(key)) warnShadowed(o, key);
      // The value alone, for piping.
      o.line(valueText(entry.value, true));
      return entry;
    }
    for (const key of shadowed) warnShadowed(o, key);
    if (!o.json) {
      if (settings.length === 0) o.line('(no settings)');
      else o.table(settings.map((e) => ({ key: e.key, source: e.source, value: valueText(e.value, false) })));
    }
    return settings;
  } finally {
    closeQuietly(db);
  }
}

/**
 * A catalogued command whose server route does not exist yet: it refuses
 * (NOT_AVAILABLE, exit 2) and changes nothing.
 */
function notAvailable(command, needs) {
  return async () => {
    throw new CliUsageError('NOT_AVAILABLE', `"quilltap ${command}" is not available yet; nothing was changed.`, { hint: needs });
  };
}

module.exports = {
  handlers: {
    get: cmdGet,
    set: notAvailable('settings set', 'It needs a settings route the server does not have yet. Change settings in The Foundry (/settings) for now.'),
  },
  notAvailable,
  chatSettingsEntries,
};
