/**
 * Which instance settings move between instances, and where the ids inside
 * them sit (refactor 4.17 spec 6, §5.5).
 *
 * Portability is by declaration: a key of class `preference` or `setting` in
 * the registry (`./keys.ts`) travels in an Instance Settings export; a
 * `state` key, and any key the registry does not name, never does. The ids a
 * setting holds are the registry's `idFields`: a field whose value names a
 * row, or (`mapKeys`) an object whose keys do.
 *
 * Pure: no database, no logger.
 *
 * @module instance-settings/portable
 */

import {
  INSTANCE_SETTING_KEYS,
  classOfInstanceSettingKey,
  type InstanceSettingIdField,
  type InstanceSettingIdKind,
  type InstanceSettingKey,
} from './keys';

/** Whether a stored key travels in an Instance Settings export. */
export function isPortableInstanceSettingKey(key: string): key is InstanceSettingKey {
  const keyClass = classOfInstanceSettingKey(key);
  return keyClass === 'preference' || keyClass === 'setting';
}

/** One id inside a setting's value. */
export interface InstanceSettingIdOccurrence {
  /** The registry's declaration of the field. */
  readonly field: InstanceSettingIdField;
  /**
   * Where the id sits in the value: the field's path, or for a map-keyed
   * field the path of its entry (`<path>.<id>`, or `<id>` when the value is
   * the map itself). The `path` of an exported `refs` entry.
   */
  readonly path: string;
  readonly kind: InstanceSettingIdKind;
  readonly id: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The value at a dotted path; `''` is the value itself. */
export function readAtPath(value: unknown, path: string): unknown {
  if (path === '') return value;
  let current: unknown = value;
  for (const segment of path.split('.')) {
    if (!isRecord(current)) return undefined;
    current = current[segment];
  }
  return current;
}

/**
 * A copy of `value` with `next` at a dotted path (`''` replaces the value).
 * Objects along the path are copied, never changed in place.
 */
export function writeAtPath(value: unknown, path: string, next: unknown): unknown {
  if (path === '') return next;
  const [head, ...rest] = path.split('.');
  const base = isRecord(value) ? value : {};
  return { ...base, [head]: writeAtPath(base[head], rest.join('.'), next) };
}

/** The path of one entry of a map-keyed id field. */
export function mapEntryPath(fieldPath: string, id: string): string {
  return fieldPath ? `${fieldPath}.${id}` : id;
}

/**
 * Every id a key's (parsed) value holds, in registry order: a field with a
 * non-empty string value, and each key of a map-keyed field's object.
 */
export function instanceSettingIdOccurrences(key: string, value: unknown): InstanceSettingIdOccurrence[] {
  if (!Object.prototype.hasOwnProperty.call(INSTANCE_SETTING_KEYS, key)) return [];
  const occurrences: InstanceSettingIdOccurrence[] = [];
  for (const field of INSTANCE_SETTING_KEYS[key as InstanceSettingKey].idFields ?? []) {
    const at = readAtPath(value, field.path);
    if (field.mapKeys) {
      if (!isRecord(at)) continue;
      for (const id of Object.keys(at)) {
        occurrences.push({ field, path: mapEntryPath(field.path, id), kind: field.kind, id });
      }
    } else if (typeof at === 'string' && at.length > 0) {
      occurrences.push({ field, path: field.path, kind: field.kind, id: at });
    }
  }
  return occurrences;
}

/** A portable key's archived value, decoded and checked against its schema. */
export type DecodedPortableInstanceSetting =
  | { ok: true; key: InstanceSettingKey; value: unknown }
  | { ok: false; reason: string };

/**
 * Decode an archived value of a portable key: parse its JSON and validate it
 * with the key's schema (which fills the schema's defaults and drops fields
 * the schema does not declare).
 */
export function decodePortableInstanceSetting(key: string, raw: string): DecodedPortableInstanceSetting {
  if (!isPortableInstanceSettingKey(key)) {
    return { ok: false, reason: 'it is not a setting that moves between instances' };
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'its value is not valid JSON' };
  }
  const parsed = INSTANCE_SETTING_KEYS[key].schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue?.path?.length ? ` at ${issue.path.join('.')}` : '';
    return { ok: false, reason: `its value does not fit this setting${where}: ${issue?.message ?? 'invalid'}` };
  }
  return { ok: true, key, value: parsed.data };
}
