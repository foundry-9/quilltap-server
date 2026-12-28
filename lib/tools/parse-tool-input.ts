/**
 * The one door from a model's raw tool arguments to the input a handler runs on.
 *
 * Either the arguments fit the tool's own Zod schema and the handler gets the
 * PARSED value (defaults filled in, quoted numbers converted), or the call is
 * refused with a sentence that names each field, and nothing runs. The raw
 * arguments are never a stand-in for a failed parse: a handler that trusts its
 * input type writes "undefined" into a file, or one property per character.
 *
 * One thing is forgiven first. Models fill in the options they are not using,
 * with `null` or an empty string, so a blank given for an OPTIONAL field whose
 * schema has no use for it counts as that field left out. A blank the schema
 * accepts is kept (`replace: ""` deletes; a `null` inside a record is a value),
 * and one given for a required field is refused.
 *
 * @module tools/parse-tool-input
 */

import { z } from 'zod';
import { logger } from '@/lib/logger';

export type ParsedToolInput<T> =
  | { kind: 'parsed'; input: T }
  | { kind: 'refused'; reason: string };

/** Most problems a refusal lists: enough to mend the call, short whatever was sent. */
const MAX_PROBLEMS = 5;

/** The schema under `.optional()`, `.default()`, `.nullable()` and `z.preprocess()`. */
function unwrap(schema: z.ZodType): z.ZodType {
  let inner = schema;
  for (;;) {
    if (inner instanceof z.ZodOptional || inner instanceof z.ZodDefault || inner instanceof z.ZodNullable) {
      inner = inner.unwrap() as z.ZodType;
    } else if (inner instanceof z.ZodPipe) {
      inner = inner.out as z.ZodType;
    } else {
      return inner;
    }
  }
}

/** `raw` without the blanks that stand for an optional field left out; objects are copied. */
function withoutBlanks(schema: z.ZodType, raw: unknown): unknown {
  const inner = unwrap(schema);
  if (inner instanceof z.ZodArray) {
    return Array.isArray(raw) ? raw.map((item) => withoutBlanks(inner.element as z.ZodType, item)) : raw;
  }
  if (!(inner instanceof z.ZodObject) || typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw;

  const shape = inner.shape as Record<string, z.ZodType>;
  const kept: [string, unknown][] = [];
  for (const [key, value] of Object.entries(raw)) {
    const field = Object.prototype.hasOwnProperty.call(shape, key) ? shape[key] : undefined;
    if (!field) {
      kept.push([key, value]);
      continue;
    }
    const isBlank = value === null || value === '';
    if (isBlank && field.safeParse(undefined).success && !field.safeParse(value).success) continue;
    kept.push([key, withoutBlanks(field, value)]);
  }
  return Object.fromEntries(kept);
}

function valueAt(raw: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce<unknown>(
    (at, key) => (at === null || at === undefined ? undefined : (at as Record<PropertyKey, unknown>)[key]),
    raw,
  );
}

function describeProblems(issues: readonly { path: PropertyKey[]; message: string }[], raw: unknown): string {
  const problems = issues.slice(0, MAX_PROBLEMS).map(({ path, message }) => {
    const text = message.replace(/^Invalid (input|option): /, '').replace(/\.$/, '');
    if (path.length === 0) return text;
    const field = `"${path.map(String).join('.')}"`;
    return valueAt(raw, path) === undefined ? `${field} is required` : `${field}: ${text}`;
  });
  const more = issues.length - problems.length;
  return problems.join('; ') + (more > 0 ? `; and ${more} more` : '');
}

/**
 * Parse the arguments of a call to `toolName`. Arguments that are absent
 * altogether count as an empty object.
 */
export function parseToolInput<S extends z.ZodType>(
  schema: S,
  toolName: string,
  raw: unknown,
): ParsedToolInput<z.output<S>> {
  const given = withoutBlanks(schema, raw ?? {});
  const parsed = schema.safeParse(given);
  if (parsed.success) return { kind: 'parsed', input: parsed.data };

  // Field names only: the values may be a whole document.
  logger.debug('Tool arguments refused; nothing was run', {
    context: 'tools.parse-tool-input',
    toolName,
    fields: parsed.error.issues.slice(0, MAX_PROBLEMS).map((issue) => issue.path.map(String).join('.')),
  });
  return {
    kind: 'refused',
    reason: `Invalid arguments for ${toolName}: ${describeProblems(parsed.error.issues, given)}. Nothing was run.`,
  };
}
