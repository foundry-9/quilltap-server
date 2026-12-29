/**
 * What can be kept of a stored setting that its schema refuses.
 *
 * A change to one field of a setting is made on the value that is stored. When
 * that value has a bad field (a range tightened by a release, a row a restore
 * brought in, an edit by hand), falling back to the defaults would throw the
 * good fields away with it, and refusing would leave a card that cannot be
 * saved at all. {@link salvageSetting} keeps what is good, and is the one
 * repair: the patch door (`patchJsonSetting`) and the writer of the
 * preferences both start from it.
 *
 * No database: the stored text in, a valid value out.
 *
 * @module instance-settings/salvage
 */

import type { z } from 'zod';
import { logger } from '@/lib/logger';

interface SchemaDef {
  type: string;
  innerType?: z.ZodType;
  shape?: Record<string, z.ZodType>;
}

/** Nothing of the value could be kept. */
const NOTHING = Symbol('nothing kept');

/** The schema under its `.default()`, `.prefault()`, `.optional()` and `.nullable()` wrappers. */
function definitionOf(schema: z.ZodType): SchemaDef {
  let def = (schema as unknown as { _zod: { def: SchemaDef } })._zod.def;
  while (def.innerType && ['default', 'prefault', 'optional', 'nullable'].includes(def.type)) {
    def = (def.innerType as unknown as { _zod: { def: SchemaDef } })._zod.def;
  }
  return def;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * The part of `value` that `schema` accepts: all of it; or an object's good
 * fields, each missing one at its default; or a map's or a list's good
 * entries. `badFields` collects the paths of what was refused, by field name:
 * a map's keys are data, so a bad entry is reported under the map's own name.
 */
function keepWhatParses(schema: z.ZodType, value: unknown, defaults: unknown, path: string, badFields: Set<string>): unknown {
  const whole = schema.safeParse(value);
  if (whole.success) return whole.data;

  const def = definitionOf(schema);
  let kept: unknown = NOTHING;
  if (def.type === 'object' && def.shape && isRecord(value)) {
    const fallback = isRecord(defaults) ? defaults : {};
    const fields: Record<string, unknown> = { ...fallback };
    for (const [name, fieldSchema] of Object.entries(def.shape)) {
      if (!Object.prototype.hasOwnProperty.call(value, name)) {
        if (!fieldSchema.safeParse(undefined).success) badFields.add(path ? `${path}.${name}` : name);
        continue;
      }
      const field = keepWhatParses(fieldSchema, value[name], fallback[name], path ? `${path}.${name}` : name, badFields);
      if (field !== NOTHING) fields[name] = field;
    }
    kept = fields;
  } else if (def.type === 'record' && isRecord(value)) {
    // fromEntries and a computed key define own properties, `__proto__` included.
    kept = Object.fromEntries(Object.entries(value).filter(([key, entry]) => schema.safeParse({ [key]: entry }).success));
    badFields.add(path || '(entries)');
  } else if (def.type === 'array' && Array.isArray(value)) {
    kept = value.filter((entry) => schema.safeParse([entry]).success);
    badFields.add(path || '(entries)');
  }

  const parsed = kept === NOTHING ? null : schema.safeParse(kept);
  if (parsed?.success) return parsed.data;
  badFields.add(path || '(whole value)');
  return NOTHING;
}

/** What can be kept of a stored text, and the names of what cannot. */
function sift(schema: z.ZodType, defaults: unknown, raw: string): { kept: unknown; badFields: string[] } {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    // The parser's message quotes the text, so it goes no further.
    return { kept: NOTHING, badFields: ['(not JSON)'] };
  }
  const badFields = new Set<string>();
  const kept = keepWhatParses(schema, value, defaults, '', badFields);
  return { kept, badFields: [...badFields] };
}

/** The names of the fields of a stored text that its schema refuses; never what they hold. */
export function badFieldsOf(schema: z.ZodType, defaults: unknown, raw: string): string[] {
  return sift(schema, defaults, raw).badFields;
}

/**
 * The value of setting `key` to change, from its stored text: the value itself
 * when its schema accepts it, otherwise what {@link keepWhatParses} keeps, and
 * a copy of `defaults` when nothing can be. Never throws. A repair is logged
 * with the names of the bad fields and the length of the text, never the
 * contents: the log is a file people share.
 */
export function salvageSetting<T>(key: string, schema: z.ZodType<T>, defaults: T, raw: string): T {
  const { kept, badFields } = sift(schema, defaults, raw);
  if (badFields.length > 0) {
    logger.warn('[InstanceSettings] A stored setting is damaged; keeping its good fields', {
      key,
      storedLength: raw.length,
      badFields,
      keptAny: kept !== NOTHING,
    });
  }
  return kept === NOTHING ? structuredClone(defaults) : (kept as T);
}
