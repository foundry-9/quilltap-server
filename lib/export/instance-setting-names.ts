/**
 * The names behind the ids inside instance settings, for the Instance
 * Settings export and its import (refactor 4.17 spec 6, §5.5).
 *
 * A setting that names a connection profile, an image profile, a roleplay
 * template, a tag or a character holds that row's id, which means nothing on
 * another instance. The export writes the name beside it (`refs`), and the
 * import finds the receiving instance's row of that name. Both sides read the
 * rows through {@link createInstanceSettingNameIndex}, which loads each kind
 * only when a setting names one, once per export or import.
 *
 * Names compare trimmed and case-insensitively (`normalizeProfileName`), as
 * connection-profile names are kept unique; a tag's by `tagNameKey`, as
 * everywhere.
 *
 * @module export/instance-setting-names
 */

import { logger } from '@/lib/logger';
import { getRepositories } from '@/lib/repositories/factory';
import { normalizeProfileName } from '@/lib/profiles/names';
import { tagNameKey } from '@/lib/tags/name';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { instanceSettingIdOccurrences } from '@/lib/instance-settings/portable';
import type { InstanceSettingIdKind } from '@/lib/instance-settings/keys';
import { unlessDamaged } from './left-out';
import type { InstanceSettingRef } from './types';

const moduleLogger = logger.child({ module: 'export:instance-setting-names' });

interface NamedRow {
  id: string;
  name: string;
}

interface KindRows {
  byId: Map<string, string>;
  /** Normalized name → the first row's id with that name. */
  byName: Map<string, string>;
}

/** What two names of one kind are compared by. */
const nameKey = (kind: InstanceSettingIdKind, name: string): string =>
  kind === 'tag' ? tagNameKey(name) : normalizeProfileName(name);

/** The rows of one instance that settings can name, looked up lazily. */
export interface InstanceSettingNameIndex {
  /** The name of the row of `kind` with this id, or null when there is none. */
  nameOf(kind: InstanceSettingIdKind, id: string): Promise<string | null>;
  /** The id of the row of `kind` with this name (trimmed, any case), or null. */
  idOfName(kind: InstanceSettingIdKind, name: string): Promise<string | null>;
  /** Whether a row of `kind` with this id exists. */
  has(kind: InstanceSettingIdKind, id: string): Promise<boolean>;
}

/**
 * Read the rows settings can name, for one user's view of the instance. Each
 * kind is read the first time it is asked about. Characters are read one id
 * at a time, as the bare row (a name needs no vault, and one that cannot be read
 * must not fail the export), and are never looked up by name: a per-character
 * cap override is kept only for a character the instance has (spec §8 item
 * 11), and reading every character hydrates every vault. Inside the import's
 * strict-failure scope a failed read throws, so it is reported against the
 * setting rather than read as "not on this instance".
 */
export function createInstanceSettingNameIndex(): InstanceSettingNameIndex {
  const loaded = new Map<Exclude<InstanceSettingIdKind, 'character'>, Promise<KindRows>>();
  const characters = new Map<string, Promise<string | null>>();

  const loadRows = async (kind: Exclude<InstanceSettingIdKind, 'character'>): Promise<NamedRow[]> => {
    switch (kind) {
      case 'connectionProfile':
        return getRepositories().connections.findAll();
      case 'imageProfile':
        return getRepositories().imageProfiles.findAll();
      case 'tag':
        return getRepositories().tags.findAll();
      case 'roleplayTemplate':
        return getRepositories().roleplayTemplates.findAll();
    }
  };

  const rowsOf = (kind: Exclude<InstanceSettingIdKind, 'character'>): Promise<KindRows> => {
    let rows = loaded.get(kind);
    if (!rows) {
      rows = loadRows(kind).then((list) => {
        const byId = new Map<string, string>();
        const byName = new Map<string, string>();
        for (const row of list) {
          byId.set(row.id, row.name);
          const normalized = nameKey(kind, row.name ?? '');
          if (normalized && !byName.has(normalized)) byName.set(normalized, row.id);
        }
        moduleLogger.debug('Loaded rows instance settings can name', { kind, count: list.length });
        return { byId, byName };
      });
      loaded.set(kind, rows);
    }
    return rows;
  };

  const characterName = (id: string): Promise<string | null> => {
    let name = characters.get(id);
    if (!name) {
      name = getRepositories().characters.findByIdRaw(id).then((character) => character?.name ?? null);
      characters.set(id, name);
    }
    return name;
  };

  return {
    async nameOf(kind, id) {
      if (kind === 'character') return characterName(id);
      return (await rowsOf(kind)).byId.get(id) ?? null;
    },
    async idOfName(kind, name) {
      if (kind === 'character') return null;
      return (await rowsOf(kind)).byName.get(nameKey(kind, name)) ?? null;
    },
    async has(kind, id) {
      if (kind === 'character') return (await characterName(id)) !== null;
      return (await rowsOf(kind)).byId.has(id);
    },
  };
}

/**
 * The `refs` of one exported setting: for every id its value holds, the name
 * of the row it names on this instance. An id that names nothing here gets
 * no entry (the importer then keeps it only if the receiving instance has a
 * row with that id). A value that is not JSON names nothing.
 */
export async function instanceSettingRefs(
  key: string,
  rawValue: string,
  names: InstanceSettingNameIndex,
): Promise<InstanceSettingRef[]> {
  const value = parseJsonOr<unknown>(rawValue, undefined);
  const refs: InstanceSettingRef[] = [];
  for (const occurrence of instanceSettingIdOccurrences(key, value)) {
    const name = await unlessDamaged(() => names.nameOf(occurrence.kind, occurrence.id));
    if (name === null) {
      moduleLogger.debug('An id inside an exported setting names nothing on this instance', {
        key,
        path: occurrence.path,
        kind: occurrence.kind,
      });
      continue;
    }
    refs.push({ path: occurrence.path, kind: occurrence.kind, name });
  }
  return refs;
}
