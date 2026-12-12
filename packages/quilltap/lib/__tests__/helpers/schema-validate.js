'use strict';

/**
 * A small JSON Schema validator for the CLI's output schemas
 * (lib/cli/catalogue/schemas.js). It knows the subset those schemas use:
 * `type` (a name or a list of names; 'integer' is a whole number),
 * `properties`, `required`, `additionalProperties` (false or a schema),
 * `items`, `enum`, `const`, `anyOf`. Returns a list of problems, each
 * "<path>: <what>"; an empty list means the value matches.
 */

function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}

function typeMatches(want, value) {
  const got = typeOf(value);
  return want === got || (want === 'number' && got === 'integer');
}

function validate(schema, value, at = '$') {
  if (!schema || schema === true) return [];
  const problems = [];
  if (schema.anyOf) {
    const ok = schema.anyOf.some((s) => validate(s, value, at).length === 0);
    if (!ok) problems.push(`${at}: matches none of anyOf`);
    return problems;
  }
  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(t, value))) {
      return [`${at}: expected ${types.join('|')}, got ${typeOf(value)}`];
    }
  }
  if (schema.enum && !schema.enum.some((e) => e === value)) {
    problems.push(`${at}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  }
  if ('const' in schema && schema.const !== value) {
    problems.push(`${at}: expected ${JSON.stringify(schema.const)}`);
  }
  if (typeOf(value) === 'object') {
    for (const key of schema.required || []) {
      if (!(key in value)) problems.push(`${at}: missing "${key}"`);
    }
    const props = schema.properties || {};
    for (const [key, inner] of Object.entries(value)) {
      if (props[key]) problems.push(...validate(props[key], inner, `${at}.${key}`));
      else if (schema.additionalProperties === false) problems.push(`${at}: unexpected "${key}"`);
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        problems.push(...validate(schema.additionalProperties, inner, `${at}.${key}`));
      }
    }
  }
  if (typeOf(value) === 'array' && schema.items) {
    value.forEach((item, i) => problems.push(...validate(schema.items, item, `${at}[${i}]`)));
  }
  return problems;
}

module.exports = { validate, typeOf };
