/**
 * Schema Reference Inliner
 *
 * An MCP server may describe a nested parameter by reference
 * (`{ "$ref": "#/$defs/Item" }`, with `Item` under the schema's `$defs`). A
 * tool definition carries only `properties` and `required` to a provider, so
 * the definitions never arrive and the model cannot see the parameter's shape.
 * This replaces every reference with a copy of what it points at.
 */

import type { MCPToolDefinition } from './types';

type JsonObject = Record<string, unknown>;

/**
 * How many schema nodes references may add to one tool. References that repeat
 * can grow exponentially, and every node is sent with every turn; past this,
 * a reference becomes a value without its details.
 */
export const MAX_INLINED_NODES = 2_000;

/** Keywords whose value is a schema, or a list of schemas. */
const SCHEMA_KEYWORDS = new Set([
  'items',
  'prefixItems',
  'additionalItems',
  'unevaluatedItems',
  'contains',
  'additionalProperties',
  'unevaluatedProperties',
  'propertyNames',
  'contentSchema',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
  'if',
  'then',
  'else',
]);

/** Keywords whose value maps names to schemas. The names are never keywords. */
const SCHEMA_MAP_KEYWORDS = new Set(['properties', 'patternProperties', 'dependentSchemas', 'dependencies']);

/** Keywords that only hold definitions for references to point at. */
const DEFINITION_KEYWORDS = new Set(['$defs', 'definitions']);

/** Keywords that say what a value is. */
const SHAPE_KEYWORDS = ['type', 'properties', 'items', 'enum', 'const', 'anyOf', 'oneOf', 'allOf'];

export interface InlinedSchema {
  properties: Record<string, unknown>;
  required: string[];
  /** References replaced with what they point at */
  inlined: number;
  /** References cut short: recursive, or past `MAX_INLINED_NODES` */
  cut: number;
  /** References to something this schema does not hold */
  unresolved: number;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** What a local JSON pointer (`#`, `#/$defs/Item`) points at, or undefined. */
function resolvePointer(root: JsonObject, ref: string): unknown {
  if (!ref.startsWith('#')) return undefined;
  let pointer: string;
  try {
    pointer = decodeURIComponent(ref.slice(1));
  } catch {
    return undefined;
  }
  if (pointer === '') return root;
  if (!pointer.startsWith('/')) return undefined;

  let current: unknown = root;
  for (const token of pointer.slice(1).split('/')) {
    const key = token.replace(/~1/g, '/').replace(/~0/g, '~');
    if (typeof current !== 'object' || current === null || !Object.hasOwn(current, key)) return undefined;
    current = (current as JsonObject)[key];
  }
  return current;
}

/** Stands in for a reference that is not expanded: what kind of value it is, without its details. */
function outline(target: unknown, ref: string): JsonObject {
  const name = ref.split('/').pop();
  const description = name && name !== '#' ? `A nested ${name} value` : 'A nested value of the same shape as the whole input';
  if (isObject(target)) {
    if (target.type === 'array') return { type: 'array', items: {}, description };
    if (target.type !== undefined) return { type: structuredClone(target.type), description };
    // A union, or a constant without a type, is not claimed to be an object.
    if (!target.properties && SHAPE_KEYWORDS.some((key) => key in target)) return { description };
  }
  return { type: 'object', description };
}

/** A reference's target with the keywords written beside the reference laid over it. */
function mergeSiblings(target: JsonObject, siblings: JsonObject): JsonObject {
  const merged = { ...target, ...siblings };
  if (isObject(target.properties) && isObject(siblings.properties)) {
    merged.properties = { ...target.properties, ...siblings.properties };
  }
  if (Array.isArray(target.required) && Array.isArray(siblings.required)) {
    merged.required = [...new Set([...target.required, ...siblings.required])];
  }
  return merged;
}

/**
 * A tool's `properties` and `required` with every `$ref` replaced by a copy of
 * what it points at. The given schema is not changed.
 *
 * - A recursive reference, and any past `MAX_INLINED_NODES`, becomes a value of
 *   the right type without its details.
 * - A reference to something outside the schema is dropped; the value is an
 *   object unless the keywords beside the reference say otherwise.
 */
export function inlineSchemaRefs(inputSchema: MCPToolDefinition['inputSchema']): InlinedSchema {
  const root = inputSchema as JsonObject;
  /** The nodes being copied now; a reference to one of them is recursive. */
  const active = new Set<unknown>([root]);
  const counts = { inlined: 0, cut: 0, unresolved: 0 };
  let expansionDepth = 0;
  let inlinedNodes = 0;

  function copyMap(map: JsonObject): JsonObject {
    return Object.fromEntries(Object.entries(map).map(([name, schema]) => [name, copySchema(schema)]));
  }

  function copyKeywords(node: JsonObject): JsonObject {
    const copy: JsonObject = {};
    for (const [key, value] of Object.entries(node)) {
      if (DEFINITION_KEYWORDS.has(key) || (key === '$ref' && typeof value === 'string')) continue;
      if (SCHEMA_MAP_KEYWORDS.has(key) && isObject(value)) {
        copy[key] = copyMap(value);
      } else if (SCHEMA_KEYWORDS.has(key)) {
        copy[key] = copySchema(value);
      } else if (key === 'discriminator' && isObject(value)) {
        // Its `mapping` names definitions that are no longer there.
        const { mapping: _mapping, ...rest } = value;
        copy[key] = structuredClone(rest);
      } else {
        copy[key] = structuredClone(value);
      }
    }
    return copy;
  }

  function expandRef(node: JsonObject, ref: string): JsonObject {
    const siblings = copyKeywords(node);
    const target = resolvePointer(root, ref);

    if (!isObject(target) && typeof target !== 'boolean') {
      counts.unresolved++;
      return SHAPE_KEYWORDS.some((key) => key in siblings) ? siblings : { type: 'object', ...siblings };
    }
    if (active.has(target) || inlinedNodes >= MAX_INLINED_NODES) {
      counts.cut++;
      return { ...outline(target, ref), ...siblings };
    }

    counts.inlined++;
    if (typeof target === 'boolean') return target ? siblings : { not: {}, ...siblings };
    expansionDepth++;
    const expanded = copySchema(target) as JsonObject;
    expansionDepth--;
    return mergeSiblings(expanded, siblings);
  }

  function copySchema(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(copySchema);
    if (!isObject(node)) return node;

    if (expansionDepth > 0) inlinedNodes++;
    active.add(node);
    const copy = typeof node.$ref === 'string' ? expandRef(node, node.$ref) : copyKeywords(node);
    active.delete(node);
    return copy;
  }

  // The whole input may itself be a reference to a definition.
  const source = typeof root.$ref === 'string' ? expandRef(root, root.$ref) : undefined;
  const properties = source ? source.properties : isObject(root.properties) ? copyMap(root.properties) : undefined;
  const required = source ? source.required : root.required;

  return {
    properties: isObject(properties) ? properties : {},
    required: Array.isArray(required) ? [...required] : [],
    ...counts,
  };
}
