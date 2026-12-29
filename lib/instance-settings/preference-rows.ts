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
 * group, field by field), with a warning: one damaged preference does not take
 * every reader down. A reader it would mislead asks {@link preferenceDamage}
 * first, and a card is shown its good fields (`'good-fields'`). What is logged
 * names the key, the bad fields and the length, never the stored text, which a
 * parser's message quotes.
 *
 * Pure apart from the logger: no database.
 *
 * @module instance-settings/preference-rows
 */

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
import { badFieldsOf, salvageSetting } from './salvage';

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

/** A stored text as JSON; null when it is not JSON. */
function parseStored(raw: string): { value: unknown } | null {
  try {
    return { value: JSON.parse(raw) };
  } catch {
    return null;
  }
}

const FIELD_SCHEMAS = InstanceSettingsSchema.shape as Record<
  string,
  { safeParse(value: unknown): { success: true; data: unknown } | { success: false } }
>;

/** What is wrong with a stored preference: enough to name it, and nothing it holds. */
export interface PreferenceDamage {
  key: PreferenceKey;
  storedLength: number;
  badFields: string[];
}

function damageOf(key: PreferenceKey, raw: string): PreferenceDamage {
  const { schema, default: defaults } = INSTANCE_SETTING_KEYS[key];
  return { key, storedLength: raw.length, badFields: badFieldsOf(schema, defaults, raw) };
}

function warnOfDefault(key: PreferenceKey, raw: string): void {
  logger.warn('[InstanceSettings] A stored preference is damaged; reading the default in its place', {
    ...damageOf(key, raw),
  });
}

/**
 * A group key's stored text read field by field: a field it holds that its
 * schema accepts is kept; one it lacks or that is refused is left out (and
 * reads as the field's default). Never throws.
 */
export function readStoredGroup(group: PreferenceGroupKey, raw: string): Partial<InstanceSettings> {
  const stored = parseStored(raw)?.value;
  const out: Record<string, unknown> = {};
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) {
    if (stored !== null) warnOfDefault(group, raw);
    return out;
  }
  const record = stored as Record<string, unknown>;
  let damaged = false;
  for (const field of PREFERENCE_GROUP_FIELDS[group]) {
    if (record[field] === undefined) continue;
    const parsed = FIELD_SCHEMAS[field].safeParse(record[field]);
    if (parsed.success) out[field] = parsed.data;
    else damaged = true;
  }
  if (damaged) warnOfDefault(group, raw);
  return out as Partial<InstanceSettings>;
}

/**
 * The flat settings object from the stored rows. Rows for keys that are not
 * preferences are ignored; a preference with no row reads as its default, and
 * so does one stored as `null` ("unset").
 *
 * @param damaged what a damaged one-column value reads as: its default, or
 *   what a save would keep of it ({@link salvageSetting}). A group is read
 *   field by field either way
 */
export function assembleInstanceSettings(
  rows: readonly StoredSettingRow[],
  damaged: 'defaults' | 'good-fields' = 'defaults',
): InstanceSettings {
  const settings = defaultInstanceSettings() as Record<string, unknown>;
  const byKey = new Map(rows.map((row) => [row.key, row.value]));

  for (const key of PREFERENCE_VALUE_KEYS) {
    const raw = byKey.get(key);
    if (raw === undefined) continue;
    const entry = INSTANCE_SETTING_KEYS[key];
    const stored = parseStored(raw);
    const parsed = stored ? entry.schema.safeParse(stored.value) : null;
    if (parsed?.success) settings[key] = parsed.data;
    else if (stored?.value === null) continue;
    else if (damaged === 'good-fields') settings[key] = salvageSetting(key, entry.schema, entry.default, raw);
    else warnOfDefault(key, raw);
  }

  for (const group of PREFERENCE_GROUP_KEYS) {
    const raw = byKey.get(group);
    if (raw !== undefined) Object.assign(settings, readStoredGroup(group, raw));
  }

  return settings as InstanceSettings;
}

/**
 * What is wrong with a field's stored value, when it is not JSON or its schema
 * refuses it, so that {@link assembleInstanceSettings} answers the default in
 * its place. Null when nothing is: a field that is not stored, or is stored as
 * `null` ("unset"), is not damaged.
 */
export function preferenceDamage(rows: readonly StoredSettingRow[], field: InstanceSettingsField): PreferenceDamage | null {
  const key = PREFERENCE_KEY_OF_FIELD[field];
  const raw = rows.find((row) => row.key === key)?.value;
  if (raw === undefined) return null;
  const stored = parseStored(raw);
  if (!stored) return damageOf(key, raw);
  let value = stored.value;
  if (value !== null && isPreferenceGroupKey(key)) {
    if (typeof value !== 'object' || Array.isArray(value)) return damageOf(key, raw);
    value = (value as Record<string, unknown>)[field];
  }
  if (value === undefined || value === null) return null;
  return FIELD_SCHEMAS[field].safeParse(value).success ? null : damageOf(key, raw);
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
