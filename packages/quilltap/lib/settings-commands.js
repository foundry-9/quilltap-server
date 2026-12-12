'use strict';

/**
 * `quilltap settings get [key]`: an instance's settings as `{ key, value,
 * source }` rows, read on a read-only connection (spec 4.17 CLI surface,
 * §5.8).
 *
 * Every setting is an `instance_settings` key (key and JSON value) since
 * 4.17 folded the `chat_settings` row into keys (refactor 4.17 spec 6, §5.3);
 * the frozen table is not read. A key that was never saved is not listed:
 * the server reads it as its default. `source` is always `instance_settings`.
 *
 * `settings set` is catalogued but not available yet: it needs a server
 * route the settings spec adds (`notAvailable`).
 */

const { openReadContext, closeQuietly } = require('./db-helpers');
const { out } = require('./cli/output');
const { CliError, CliUsageError } = require('./cli/errors');

/** A stored value as JSON data when it is JSON, else as it is. */
function parseValue(raw) {
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Every `instance_settings` row as an entry, in key order. */
function allSettings(db) {
  return db.prepare('SELECT "key", "value" FROM "instance_settings" ORDER BY "key"').all()
    .map((r) => ({ key: r.key, value: parseValue(r.value), source: 'instance_settings' }));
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
    const settings = allSettings(db);
    if (args[0] !== undefined) {
      const key = String(args[0]);
      const entry = settings.find((e) => e.key === key);
      if (!entry) {
        throw new CliError('NOT_FOUND', `No setting "${key}".`, { hint: 'Run "quilltap settings get" for every key.' });
      }
      // The value alone, for piping.
      o.line(valueText(entry.value, true));
      return entry;
    }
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
};
