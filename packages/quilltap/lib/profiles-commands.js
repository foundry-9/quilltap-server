'use strict';

/**
 * `quilltap profiles ls`: the connection, image and embedding profiles of an
 * instance, read on a read-only connection, with or without the server
 * running (spec 4.17 CLI surface, §5.8). Whether a profile has an API key is
 * read from `apiKeyId`; no key is ever read or printed. `profiles test` is
 * catalogued but not available yet (`notAvailable`).
 */

const { openReadContext, closeQuietly } = require('./db-helpers');
const { out, result, pageOf, listBounds } = require('./cli/output');
const { notAvailable } = require('./settings-commands');

/** Each kind and its table, in the order they are listed. */
const KINDS = [
  { kind: 'chat', table: 'connection_profiles' },
  { kind: 'image', table: 'image_profiles' },
  { kind: 'embedding', table: 'embedding_profiles' },
];

async function cmdLs(input, cli) {
  const { flags } = input;
  const o = out();
  const bounds = listBounds(flags);
  const kinds = flags.kind === undefined ? KINDS : KINDS.filter((k) => k.kind === flags.kind);
  const rc = await openReadContext(cli);
  const db = rc.openMain();
  try {
    const present = new Set(db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all().map((r) => r.name));
    const all = [];
    for (const { kind, table } of kinds) {
      // A database from before a profile table simply has none of that kind.
      if (!present.has(table)) continue;
      const rows = db.prepare(
        `SELECT "id", "name", "provider", "modelName", "isDefault", "apiKeyId" IS NOT NULL AS hasKey
           FROM "${table}" ORDER BY "name" COLLATE NOCASE, "id"`,
      ).all();
      for (const r of rows) {
        all.push({
          id: r.id,
          kind,
          name: r.name,
          provider: r.provider,
          modelName: r.modelName,
          isDefault: Boolean(r.isDefault),
          hasKey: Boolean(r.hasKey),
        });
      }
    }
    const { rows: data, page } = pageOf(all, bounds);
    if (!o.json) {
      if (data.length === 0) o.line('(no profiles)');
      else {
        o.table(data.map((p) => ({
          kind: p.kind,
          name: p.name,
          provider: p.provider,
          model: p.modelName,
          default: p.isDefault ? 'yes' : '',
          key: p.hasKey ? 'yes' : '',
          id: p.id,
        })));
      }
    }
    return result(data, { page });
  } finally {
    closeQuietly(db);
  }
}

module.exports = {
  handlers: {
    ls: cmdLs,
    test: notAvailable('profiles test', 'It waits for the server\'s connection probe; open the profile in The Foundry (/settings) and use Connect and Test Message there for now.'),
  },
  KINDS,
};
