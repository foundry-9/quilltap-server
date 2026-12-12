'use strict';

/**
 * `quilltap characters ls | show`: the characters of an instance, read from
 * the main database and their vaults in the mount index, on read-only
 * connections, with or without the server running (spec 4.17 CLI surface,
 * §5.8). Aliases and pronouns live in each vault's `properties.json` since the
 * 4.6 cutover, read through `readVaultProperties`; names match with the
 * server's name fold (`foldName`), so a name outside ASCII matches in any case.
 */

const {
  openReadContext,
  resolveCharacter,
  readVaultProperties,
  foldName,
  tryOpen,
  closeQuietly,
} = require('./db-helpers');
const { out, result, pageOf, listBounds } = require('./cli/output');
const { CliError } = require('./cli/errors');

/** The aliases in a vault's parsed properties, or []. */
function aliasesOf(props) {
  return props && Array.isArray(props.aliases) ? props.aliases.filter((a) => typeof a === 'string') : [];
}

async function cmdLs(input, cli) {
  const { flags, args } = input;
  const o = out();
  const query = args[0] === undefined ? '' : String(args[0]);
  const rc = await openReadContext(cli);
  const db = rc.openMain();
  const mounts = tryOpen(rc.openMounts);
  try {
    const rows = db.prepare(
      `SELECT id, name, controlledBy, archivedAt, characterDocumentMountPointId AS mp
         FROM characters ${flags.archived ? '' : 'WHERE archivedAt IS NULL'}
        ORDER BY name COLLATE NOCASE, id`,
    ).all();
    let all = rows.map((r) => ({
      id: r.id,
      name: r.name,
      aliases: aliasesOf(readVaultProperties(mounts, r.mp)),
      controlledBy: r.controlledBy || 'llm',
      archived: Boolean(r.archivedAt),
    }));
    if (query) {
      const needle = foldName(query);
      all = all.filter((c) => foldName(c.name).includes(needle) || c.aliases.some((a) => foldName(a).includes(needle)));
    }
    const { rows: data, page } = pageOf(all, listBounds(flags));
    if (!o.json) {
      if (data.length === 0) o.line('(no characters)');
      else {
        o.table(data.map((c) => ({
          name: c.name,
          id: c.id,
          aliases: c.aliases.join(', '),
          controlledBy: c.controlledBy,
          archived: c.archived ? 'yes' : '',
        })));
      }
    }
    return result(data, { page });
  } finally {
    closeQuietly(mounts);
    closeQuietly(db);
  }
}

async function cmdShow(input, cli) {
  const { flags, args } = input;
  const o = out();
  const rc = await openReadContext(cli);
  const db = rc.openMain();
  const mounts = tryOpen(rc.openMounts);
  try {
    const { id } = resolveCharacter(db, String(args[0]), rc.openMounts);
    const row = db.prepare(
      `SELECT id, name, controlledBy, archivedAt, defaultConnectionProfileId,
              characterDocumentMountPointId AS mp
         FROM characters WHERE id = ?`,
    ).get(id);
    let store = null;
    if (row.mp && mounts) {
      store = mounts.prepare('SELECT id, name FROM doc_mount_points WHERE id = ?').get(row.mp) || null;
    }
    const vault = row.mp ? { storeId: row.mp, storeName: store ? store.name : null } : null;

    if (flags.vault) {
      if (!vault || !vault.storeName) {
        throw new CliError('NOT_FOUND', `${row.name} has no vault${vault ? ` (its store ${vault.storeId} is missing)` : ''}.`);
      }
      // Only the store's name, for piping into `quilltap stores`.
      o.line(vault.storeName);
      return vault;
    }

    const props = readVaultProperties(mounts, row.mp);
    let profile = null;
    if (row.defaultConnectionProfileId) {
      const p = db.prepare('SELECT id, name FROM connection_profiles WHERE id = ?').get(row.defaultConnectionProfileId);
      profile = { id: row.defaultConnectionProfileId, name: p ? p.name : null };
    }
    const chats = db.prepare(
      `SELECT count(*) AS count, max(c."lastMessageAt") AS lastAt
         FROM "chats" c
        WHERE json_valid(c."participants") AND EXISTS (SELECT 1 FROM json_each(c."participants") p
          WHERE json_extract(p.value, '$.characterId') = ?)`,
    ).get(id);
    const memories = db.prepare('SELECT count(*) AS count FROM memories WHERE characterId = ?').get(id);

    const data = {
      id: row.id,
      name: row.name,
      aliases: aliasesOf(props),
      pronouns: props && props.pronouns !== undefined ? props.pronouns : null,
      controlledBy: row.controlledBy || 'llm',
      archived: Boolean(row.archivedAt),
      defaultConnectionProfile: profile,
      vault,
      chats: { count: chats.count, lastAt: chats.lastAt || null },
      memories: { count: memories.count },
    };

    if (!o.json) {
      const pronouns = data.pronouns && typeof data.pronouns === 'object'
        ? [data.pronouns.subject, data.pronouns.object, data.pronouns.possessive].filter(Boolean).join('/')
        : data.pronouns || '';
      o.line(`${data.name} (${data.id})${data.archived ? ' [archived]' : ''}`);
      if (data.aliases.length) o.line(`  aliases:            ${data.aliases.join(', ')}`);
      if (pronouns) o.line(`  pronouns:           ${pronouns}`);
      o.line(`  controlled by:      ${data.controlledBy}`);
      o.line(`  connection profile: ${profile ? profile.name || profile.id : '(none)'}`);
      o.line(`  vault:              ${vault ? vault.storeName || `(missing store ${vault.storeId})` : '(none)'}`);
      o.line(`  chats:              ${data.chats.count}${data.chats.lastAt ? ` (last ${data.chats.lastAt})` : ''}`);
      o.line(`  memories:           ${data.memories.count}`);
    }
    return data;
  } finally {
    closeQuietly(mounts);
    closeQuietly(db);
  }
}

module.exports = { handlers: { ls: cmdLs, show: cmdShow } };
