/**
 * The instance-wide preferences as stored rows, and back.
 *
 * The preferences are 25 `instance_settings` keys (refactor 4.17 spec 6,
 * §5.1): a one-column key holds one field of the flat settings object as
 * JSON, and a group key (`display`, `composer`, `pascal`) holds an object of
 * several fields. {@link assembleInstanceSettings} turns stored rows into the
 * flat object every reader gets; {@link preferenceRowsOfPatch} turns a write
 * into the rows it touches.
 *
 * A stored value that fails its schema reads as that key's default (for a
 * group, field by field), with a warning, as `readJsonSetting` does for the
 * other keys: a corrupted row degrades to the default rather than taking the
 * reader down.
 *
 * Pure apart from the logger: no database.
 *
 * @module instance-settings/preference-rows
 */

import { getErrorMessage } from '@/lib/error-utils';
import { logger } from '@/lib/logger';
import {
  INSTANCE_SETTING_KEYS,
  InstanceSettingsSchema,
  PREFERENCE_GROUP_FIELDS,
  PREFERENCE_GROUP_KEYS,
  PREFERENCE_KEY_OF_FIELD,
  PREFERENCE_VALUE_KEYS,
  defaultInstanceSettings,
  type InstanceSettings,
  type InstanceSettingsField,
  type InstanceSettingsPatch,
  type PreferenceGroupKey,
  type PreferenceKey,
} from './keys';

/** One stored `instance_settings` row: the key and its value as stored. */
export interface StoredSettingRow {
  key: string;
  value: string;
}

const GROUP_KEYS: ReadonlySet<string> = new Set(PREFERENCE_GROUP_KEYS);

/** Whether a key is one of the three group keys. */
export function isPreferenceGroupKey(key: string): key is PreferenceGroupKey {
  return GROUP_KEYS.has(key);
}

function parseStored(key: string, value: string): { ok: true; value: unknown } | { ok: false } {
  try {
    return { ok: true, value: JSON.parse(value) };
  } catch (error) {
    logger.warn('[InstanceSettings] A stored preference is not valid JSON; reading its default', {
      key,
      error: getErrorMessage(error),
    });
    return { ok: false };
  }
}

const FIELD_SCHEMAS = InstanceSettingsSchema.shape as Record<
  string,
  { safeParse(value: unknown): { success: true; data: unknown } | { success: false; error: { message: string } } }
>;

/**
 * A group key's stored object read field by field: a field it holds that its
 * schema accepts is kept; one it lacks or that is refused is left out (and
 * reads as the field's default). Never throws.
 */
export function readGroupFields(group: PreferenceGroupKey, stored: unknown): Partial<InstanceSettings> {
  const out: Record<string, unknown> = {};
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    if (stored !== undefined) {
      logger.warn('[InstanceSettings] A stored preference group is not an object; reading its defaults', { key: group });
    }
    return out;
  }
  const record = stored as Record<string, unknown>;
  for (const field of PREFERENCE_GROUP_FIELDS[group]) {
    if (!(field in record) || record[field] === undefined) continue;
    const parsed = FIELD_SCHEMAS[field].safeParse(record[field]);
    if (parsed.success) {
      out[field] = parsed.data;
    } else {
      logger.warn('[InstanceSettings] A stored preference field failed its schema; reading its default', {
        key: group,
        field,
        error: parsed.error.message,
      });
    }
  }
  return out as Partial<InstanceSettings>;
}

/**
 * The flat settings object from the stored rows. Rows for keys that are not
 * preferences are ignored; a preference with no row reads as its default.
 */
export function assembleInstanceSettings(rows: readonly StoredSettingRow[]): InstanceSettings {
  const settings = defaultInstanceSettings() as Record<string, unknown>;
  const byKey = new Map(rows.map((row) => [row.key, row.value]));

  for (const key of PREFERENCE_VALUE_KEYS) {
    const raw = byKey.get(key);
    if (raw === undefined) continue;
    const decoded = parseStored(key, raw);
    if (!decoded.ok) continue;
    const parsed = INSTANCE_SETTING_KEYS[key].schema.safeParse(decoded.value);
    if (parsed.success) {
      settings[key] = parsed.data;
    } else {
      logger.warn('[InstanceSettings] A stored preference failed its schema; reading its default', {
        key,
        error: parsed.error.message,
      });
    }
  }

  for (const group of PREFERENCE_GROUP_KEYS) {
    const raw = byKey.get(group);
    if (raw === undefined) continue;
    const decoded = parseStored(group, raw);
    if (!decoded.ok) continue;
    Object.assign(settings, readGroupFields(group, decoded.value));
  }

  return settings as InstanceSettings;
}

/**
 * Whether a field's stored value is damaged: not JSON, or refused by its
 * schema, so that {@link assembleInstanceSettings} answers the default in its
 * place. A field that is not stored, or is stored as `null` ("unset"), is not
 * damaged.
 */
export function isPreferenceDamaged(rows: readonly StoredSettingRow[], field: InstanceSettingsField): boolean {
  const key = PREFERENCE_KEY_OF_FIELD[field];
  const raw = rows.find((row) => row.key === key)?.value;
  if (raw === undefined) return false;
  const decoded = parseStored(key, raw);
  if (!decoded.ok) return true;
  let value = decoded.value;
  if (value !== null && isPreferenceGroupKey(key)) {
    if (typeof value !== 'object' || Array.isArray(value)) return true;
    value = (value as Record<string, unknown>)[field];
  }
  if (value === undefined || value === null) return false;
  return !FIELD_SCHEMAS[field].safeParse(value).success;
}

/**
 * The keys a validated patch touches, with the value each should hold:
 * a one-column field replaces its key whole; the fields of a group key are
 * laid over `currentGroups` (the group objects as stored now, read leniently),
 * so a write of one composer switch keeps the others. A field whose patch
 * value is `undefined` is not a write.
 */
export function preferenceValuesOfPatch(
  patch: InstanceSettingsPatch,
  currentGroups: Partial<Record<PreferenceGroupKey, Partial<InstanceSettings>>>,
): Map<PreferenceKey, unknown> {
  const values = new Map<PreferenceKey, unknown>();
  for (const [field, value] of Object.entries(patch) as Array<[InstanceSettingsField, unknown]>) {
    if (value === undefined) continue;
    const key = PREFERENCE_KEY_OF_FIELD[field];
    if (!key) continue;
    if (isPreferenceGroupKey(key)) {
      const group = (values.get(key) as Record<string, unknown> | undefined) ?? { ...(currentGroups[key] ?? {}) };
      group[field] = value;
      values.set(key, group);
    } else {
      values.set(key, value);
    }
  }
  return values;
}

/**
 * The stored JSON of a preference value. `null` stands for "unset" (a
 * cleared optional field), which reads back as the field's default.
 */
export function encodePreferenceValue(value: unknown): string {
  return JSON.stringify(value === undefined ? null : value);
}
