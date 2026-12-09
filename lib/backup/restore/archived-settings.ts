/**
 * The `instance_settings` rows a restore writes, from either shape an archive
 * can carry the preferences in (refactor 4.17 spec 6, §5.4).
 *
 *  - Formats 1–4 carry them as the `chat_settings` row in
 *    `data/chat-settings.json`. The three legacy translations are applied
 *    (the pre-4.10 Concierge settings, the retired impersonated-line toggle,
 *    and — through `withMemoryMaintenanceFromLegacy` — the pre-Phase-A memory
 *    maintenance settings), the row is chosen as the fold migration chooses
 *    it (`pickArchivedSettings`: `pickInstanceRow`'s order and repair, judged
 *    on the settings alone; the single user's rows first, and since an
 *    archive holds one user's settings, otherwise all its rows), and it
 *    becomes keys (`legacyRowToKeys`).
 *  - Format 5 carries them as keys in the instance-settings dump.
 *  - An archive with both shapes (no released build writes one) prefers the
 *    dump: a one-column key in the dump replaces the row's value; a group
 *    key's fields in the dump win over the same fields from the row, and the
 *    row supplies the rest.
 *
 * Pure apart from the logger.
 *
 * @module backup/restore/archived-settings
 */

import { logger } from '@/lib/logger';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { SINGLE_USER_ID } from '@/lib/auth/single-user-id';
import { legacyRowToKeys, pickArchivedSettings } from '@/lib/instance-settings/legacy-row';
import { encodePreferenceValue, isPreferenceGroupKey } from '@/lib/instance-settings/preference-rows';
import { withMemoryMaintenanceFromLegacy } from '@/lib/memory/settings-legacy';
import {
  getConciergeState,
  withConciergeModeFromLegacy,
} from '@/lib/services/dangerous-content/chat-override';
import {
  withConciergeSettingsFromLegacy,
  type SettingsWithLegacyConcierge,
} from '@/lib/services/dangerous-content/legacy-concierge-settings';
import {
  withImpersonationVoiceModeFromLegacy,
  type SettingsWithLegacyImpersonationVoice,
} from '@/lib/chat/impersonation-voice-legacy';
import type { BackupData, InstanceSettingRow } from '../types';

const moduleLogger = logger.child({ module: 'backup:archived-settings' });

type ArchivedRow = Record<string, unknown>;

/** An archived row with the pre-4.10 Concierge and 4.10-dev voice values translated. */
function translateLegacyRow(raw: ArchivedRow, backupHasUnmoderatedChats: boolean): ArchivedRow {
  const concierge = withConciergeSettingsFromLegacy(
    raw as SettingsWithLegacyConcierge<ArchivedRow>,
    backupHasUnmoderatedChats,
  ) as ArchivedRow;
  if (concierge !== raw) {
    moduleLogger.debug('Translated pre-4.10 Concierge settings for restore', { settingsId: raw.id, backupHasUnmoderatedChats });
  }
  const voiced = withImpersonationVoiceModeFromLegacy(
    concierge as SettingsWithLegacyImpersonationVoice<ArchivedRow>,
  ) as ArchivedRow;
  if (voiced !== concierge) {
    moduleLogger.debug('Translated the retired impersonated-line voice toggle for restore', {
      settingsId: raw.id,
      impersonationVoiceMode: voiced.impersonationVoiceMode,
    });
  }
  return voiced;
}

/** The archived row's preference keys, or none when the archive holds no usable row. */
function rowPreferenceKeys(data: BackupData): Map<string, unknown> {
  const rows = (data.chatSettings ?? []) as unknown as ArchivedRow[];
  if (rows.length === 0) return new Map();
  const backupHasUnmoderatedChats = (data.chats || []).some(
    (chat) => getConciergeState(withConciergeModeFromLegacy(chat as Parameters<typeof withConciergeModeFromLegacy>[0])) === 'unmoderated',
  );
  const translated = rows.map((row) => translateLegacyRow(row, backupHasUnmoderatedChats));
  const singleUser = translated.filter((row) => row.userId === SINGLE_USER_ID);
  const row = pickArchivedSettings(singleUser.length > 0 ? singleUser : translated);
  if (!row) {
    moduleLogger.warn('The archive’s chat settings could not be read; the restore carries no preferences from them', {
      rowCount: rows.length,
    });
    return new Map();
  }
  moduleLogger.debug('Folding the archived chat settings row into preference keys', {
    fromSingleUser: singleUser.length > 0,
    rowCount: rows.length,
  });
  return new Map(Object.entries(legacyRowToKeys(row)));
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function parseObject(value: string): Record<string, unknown> | null {
  const parsed = parseJsonOr<unknown>(value, null);
  return isObject(parsed) ? parsed : null;
}

/**
 * Every `instance_settings` row the archive's settings come to: the dump's
 * rows (memory maintenance brought forward from a pre-Phase-A row, dead keys
 * left out), then the preference keys of the archived row that the dump does
 * not already settle.
 */
export function instanceSettingRowsOfArchive(data: BackupData): InstanceSettingRow[] {
  const dumped = withMemoryMaintenanceFromLegacy(data.instanceSettings || [], data.chatSettings || []);
  const fromRow = rowPreferenceKeys(data);
  if (fromRow.size === 0) return dumped;

  const out = dumped.map((row) => ({ ...row }));
  const indexOf = new Map(out.map((row, i) => [row.key, i]));
  let added = 0;
  let mergedGroups = 0;
  for (const [key, value] of fromRow) {
    const at = indexOf.get(key);
    if (at === undefined) {
      out.push({ key, value: encodePreferenceValue(value) });
      added++;
      continue;
    }
    if (isPreferenceGroupKey(key)) {
      // The dump's fields win; the row fills the fields the dump lacks.
      const dumpedFields = parseObject(out[at].value);
      if (dumpedFields) {
        out[at] = { key, value: encodePreferenceValue({ ...(value as Record<string, unknown>), ...dumpedFields }) };
        mergedGroups++;
      }
    }
  }
  moduleLogger.debug('Combined the archived settings row with the instance-settings dump', {
    dumpedRows: dumped.length,
    addedFromRow: added,
    mergedGroups,
  });
  return out;
}
