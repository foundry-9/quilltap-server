/**
 * Resolves the parts of JSON Schema that say what shape a value takes but that
 * Gemini's own Schema has no direct equivalent for: `allOf`, `oneOf`, a `null`
 * branch or type, and `const`. The keyword cleaner (`sanitizeSchemaForGoogle`)
 * runs this on every schema before it strips keywords, so a parameter's shape
 * is not stripped along with them (#1081). `fitValuesToGemini` then drops the
 * values that Gemini refuses inside the keywords it does take.
 */

import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';

const logger = createPluginLogger('qtap-plugin-google');

type Json = Record<string, any>;

/** The `format` values Gemini takes, by type; it refuses a declaration with another. */
const FORMATS: Record<string, string[]> = {
  string: ['enum', 'date-time'],
  integer: ['int32', 'int64'],
  number: ['float', 'double'],
};

/** What stays beside a union; everything else moves into its branches. */
const BESIDE_UNION = ['title', 'description', 'nullable', 'anyOf'];

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNullType(type: unknown): boolean {
  return typeof type === 'string' && type.toLowerCase() === 'null';
}

/** The JSON Schema types of a list of values, each once. */
function typesOf(values: unknown[]): string[] {
  const types = values.map((value) => {
    if (Array.isArray(value)) return 'array';
    return typeof value === 'number' && Number.isInteger(value) ? 'integer' : typeof value;
  });
  return [...new Set(types)];
}

/**
 * A `const` is an `enum` of one. The values say the type when nothing else
 * does, and `null` among them is `nullable`, or the `null` type when alone.
 */
function resolveValues(schema: Json): Json {
  const { const: only, enum: listed, ...shape } = schema;
  const values = only !== undefined ? [only] : listed;
  if (!Array.isArray(values) || values.length === 0) return shape;

  const stated = values.filter((value) => value !== null);
  if (stated.length === 0) return { ...shape, type: 'null' };
  const types = typesOf(stated);
  if (shape.type !== undefined) return { ...shape, type: commonType(shape.type, types), enum: stated };
  return {
    ...shape,
    ...(stated.length < values.length ? { nullable: true } : {}),
    type: types.length === 1 ? types[0] : types,
    enum: stated,
  };
}

/** A property of both sides must satisfy both; each is resolved when it is cleaned. */
function bothSchemas(first: unknown, second: unknown): unknown {
  return isObject(first) && isObject(second) ? { allOf: [first, second] } : first;
}

/** The types both sides allow, or the first side's when they share none. */
function commonType(first: unknown, second: unknown): unknown {
  const wanted = [first].flat();
  const allowed = [second].flat().map((type) => String(type).toLowerCase());
  const common = wanted.flatMap((type) => {
    const name = String(type).toLowerCase();
    if (allowed.includes(name) || (name === 'integer' && allowed.includes('number'))) return [type];
    return name === 'number' && allowed.includes('integer') ? ['integer'] : [];
  });
  if (common.length === 0) return first;
  return common.length === 1 ? common[0] : common;
}

/** One schema that says what two resolved ones say together. `first` wins a conflict. */
function mergeShapes(first: Json, second: Json): Json {
  const merged: Json = { ...second, ...first };
  if (first.type !== undefined && second.type !== undefined) {
    merged.type = commonType(first.type, second.type);
  }
  if (isObject(first.properties) && isObject(second.properties)) {
    const own = first.properties;
    const other = second.properties;
    merged.properties = {
      ...other,
      ...Object.fromEntries(
        Object.entries(own).map(([name, schema]) => [
          name,
          Object.hasOwn(other, name) ? bothSchemas(schema, other[name]) : schema,
        ])
      ),
    };
  }
  if (first.items !== undefined && second.items !== undefined) {
    merged.items = bothSchemas(first.items, second.items);
  }
  if (Array.isArray(first.required) && Array.isArray(second.required)) {
    merged.required = [...new Set([...first.required, ...second.required])];
  }
  if (Array.isArray(first.enum) && Array.isArray(second.enum)) {
    const common = first.enum.filter((value: unknown) => second.enum.includes(value));
    merged.enum = common.length > 0 ? common : first.enum;
  }
  if (first.anyOf && second.anyOf) {
    logger.debug('Tool schema combines two unions; only the first is sent to Gemini', {
      context: 'schema-shape.mergeShapes',
      kept: first.anyOf.length,
      dropped: second.anyOf.length,
    });
  }
  return moveShapeIntoUnion(merged);
}

/**
 * A schema with a union keeps only its title, description and nullability; the
 * rest goes into every branch, because Gemini takes `type` or `anyOf`, not both.
 */
function moveShapeIntoUnion(shape: Json): Json {
  if (!shape.anyOf) return shape;
  const entries = Object.entries(shape);
  const rest = Object.fromEntries(entries.filter(([key]) => !BESIDE_UNION.includes(key)));
  if (Object.keys(rest).length === 0) return shape;
  return {
    ...Object.fromEntries(entries.filter(([key]) => BESIDE_UNION.includes(key))),
    anyOf: shape.anyOf.map((branch: Json) => mergeShapes(branch, rest)),
  };
}

function saysShape(branch: Json): boolean {
  return ['type', 'properties', 'items', 'enum', 'anyOf'].some((key) => branch[key] !== undefined);
}

/** `shape`, narrowed to a union of `alternatives` (the value of an `anyOf` or `oneOf`). */
function applyUnion(shape: Json, alternatives: unknown): Json {
  if (!Array.isArray(alternatives)) return shape;
  const resolved = alternatives.filter(isObject).map(resolveSchemaShape);
  const branches = resolved.filter((branch) => !isNullType(branch.type));
  const holder = branches.length < resolved.length ? { ...shape, nullable: true } : shape;

  if (branches.length === 1) return mergeShapes(holder, branches[0]);
  if (!branches.some(saysShape)) {
    // Alternatives that only differ in `required`, say: nothing Gemini can use.
    if (branches.length > 0) {
      logger.debug('Tool schema union says nothing about the shape; leaving it out for Gemini', {
        context: 'schema-shape.applyUnion',
        branches: branches.length,
      });
    }
    return holder;
  }
  return mergeShapes(holder, { anyOf: branches });
}

/**
 * A schema that says the same without `allOf`, `oneOf` or a `null` type:
 *
 * - the parts of an `allOf` are merged into the schema that holds it;
 * - `oneOf` becomes `anyOf`; a `null` branch, or `null` in a list of types,
 *   becomes `nullable: true`; a union left with one branch becomes that branch,
 *   under the holder's own title and description;
 * - an `anyOf` that stays has two or more branches and no shape beside it;
 * - a `const` becomes an `enum` of one, and the values of an `enum` say its
 *   type when nothing else does.
 *
 * Works on the schema itself, not on the schemas in its `properties` or
 * `items`. Never changes its input: tool definitions are shared.
 */
export function resolveSchemaShape(schema: Json): Json {
  const { allOf, anyOf, oneOf, ...own } = schema;
  let shape: Json = own;

  if (Array.isArray(shape.type)) {
    const types = shape.type.filter((type: unknown) => !isNullType(type));
    if (types.length < shape.type.length) {
      shape = types.length > 0 ? { ...shape, nullable: true } : { ...shape, type: 'null' };
    }
    if (types.length > 0) shape = { ...shape, type: types.length === 1 ? types[0] : types };
  }
  shape = resolveValues(shape);

  if (Array.isArray(allOf)) {
    for (const part of allOf.filter(isObject)) shape = mergeShapes(shape, resolveSchemaShape(part));
  }
  return applyUnion(applyUnion(shape, anyOf), oneOf);
}

/** What an array holds. Gemini has no tuples, so a tuple's members become alternatives. */
function arrayItems(shape: Json): Json {
  const { items, prefixItems } = shape;
  const members = Array.isArray(items) ? items : Array.isArray(prefixItems) ? [...prefixItems, items] : undefined;
  const distinct = members && [...new Map(members.filter(isObject).map((m) => [JSON.stringify(m), m])).values()];
  const element = resolveSchemaShape(distinct ? { anyOf: distinct } : isObject(items) ? items : {});
  if (saysShape(element)) return element;
  logger.debug('Tool schema array does not say what it holds; sending its items to Gemini as strings', {
    context: 'schema-shape.arrayItems',
  });
  return { ...element, type: 'string' };
}

/**
 * A resolved schema without the values Gemini refuses, any one of which fails
 * the whole request: an `enum` of anything but non-empty strings, a `format`
 * it does not know for the type, and an array with no single `items` schema.
 * The type always stays. Never changes its input.
 */
export function fitValuesToGemini(shape: Json): Json {
  const fitted = { ...shape };
  const type = typeof shape.type === 'string' ? shape.type.toLowerCase() : '';

  const isStringEnum =
    type === 'string' &&
    Array.isArray(shape.enum) &&
    shape.enum.every((value: unknown) => typeof value === 'string' && value !== '');
  if (!isStringEnum) delete fitted.enum;
  if (!FORMATS[type]?.includes(shape.format)) delete fitted.format;
  const dropped = ['enum', 'format'].filter((key) => shape[key] !== undefined && !(key in fitted));
  if (dropped.length > 0) {
    logger.debug('Tool schema has values Gemini refuses; leaving them out', {
      context: 'schema-shape.fitValuesToGemini',
      type: shape.type,
      dropped,
    });
  }

  if (type === 'array') fitted.items = arrayItems(shape);
  return fitted;
}
