#!/usr/bin/env tsx
/**
 * Writes the generated endpoint reference in docs/developer/API.md, the region
 * between `<!-- api-reference:start -->` and `<!-- api-reference:end -->`, from
 * the API registry (`buildApiSchema()` in lib/api/contract/).
 *
 *   npx tsx scripts/generate-api-reference.ts           # rewrite the region
 *   npx tsx scripts/generate-api-reference.ts --check   # `npm run lint`
 *
 * `--check` writes nothing and fails when:
 * - the region differs from what this script would write, or
 * - hand-written text (API.md outside the region, and help/*.md) names a
 *   `VERB /api/v1/…` path that is not a registry route (or a verb that route
 *   does not export), or an `?action=` that the route's verb does not declare.
 *
 * Design: docs/developer/features/complete/refactor-4-17-api-contract.md §5.6.
 */

import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildApiSchema,
  matchRoute,
  verbSpecOf,
  type ApiSchema,
  type ApiSchemaOperation,
  type JsonSchema,
} from '../lib/api/contract';
import { VERBS, type Verb } from '../lib/api/contract/define';
import packageJson from '../package.json';

const ROOT = path.resolve(__dirname, '..');
export const API_MD_PATH = 'docs/developer/API.md';
const HELP_DIR = 'help';

export const REGION_START = '<!-- api-reference:start -->';
export const REGION_END = '<!-- api-reference:end -->';

/**
 * `/api/v1/` paths the prose may name that are not route files, so not in the
 * registry: WebSocket upgrades `server/main.ts` hands to its own handlers.
 */
export const OUTSIDE_REGISTRY: ReadonlyArray<{ path: string; why: string }> = [
  { path: '/api/v1/system/realtime/stream', why: 'the realtime WebSocket (lib/realtime/ws.ts)' },
  { path: '/api/v1/terminals/[id]/stream', why: 'the terminal WebSocket (lib/terminal/ws.ts)' },
];

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/** A table cell: one line, pipes escaped. */
function cell(text: string): string {
  return text.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');
}

function literal(value: unknown): string {
  return typeof value === 'string' ? `'${value}'` : JSON.stringify(value);
}

/** A JSON Schema's type, compactly: `string (uuid)`, `'a' \| 'b'`, `number[]`, `object`. */
export function typeOf(schema: JsonSchema | undefined): string {
  if (!schema || Object.keys(schema).filter((k) => k !== 'description' && k !== '$schema').length === 0) return 'any';
  // `z.never()`: a field the route refuses (a 400 naming it), e.g. a retired `fileId`.
  if (schema.not && typeof schema.not === 'object' && Object.keys(schema.not as object).length === 0) return 'refused (400)';
  if ('const' in schema) return literal(schema.const);
  if (Array.isArray(schema.enum)) return (schema.enum as unknown[]).map(literal).join(' | ');
  const variants = (schema.anyOf ?? schema.oneOf ?? schema.allOf) as JsonSchema[] | undefined;
  if (Array.isArray(variants)) {
    const joiner = schema.allOf ? ' & ' : ' | ';
    return [...new Set(variants.map((v) => typeOf(v)))].join(joiner);
  }
  if (typeof schema.$ref === 'string') return schema.$ref === '#' ? 'self' : schema.$ref.split('/').pop() ?? 'object';
  const type = schema.type;
  if (Array.isArray(type)) return (type as string[]).join(' | ');
  if (type === 'array') {
    const items = schema.items as JsonSchema | undefined;
    const inner = typeOf(items);
    return inner.includes(' ') ? `(${inner})[]` : `${inner}[]`;
  }
  if (type === 'string' && typeof schema.format === 'string') return `string (${schema.format})`;
  if (type === 'object' && !schema.properties && schema.additionalProperties && typeof schema.additionalProperties === 'object') {
    return `Record<string, ${typeOf(schema.additionalProperties as JsonSchema)}>`;
  }
  return typeof type === 'string' ? type : 'any';
}

/** An object schema's top-level fields: `` `name` string, required``. */
function fieldList(schema: JsonSchema): string {
  const properties = schema.properties as Record<string, JsonSchema> | undefined;
  if (!properties) return typeOf(schema);
  const required = new Set((schema.required as string[] | undefined) ?? []);
  const names = Object.keys(properties);
  if (names.length === 0) return '(no fields)';
  return names
    .map((name) => `\`${name}\` ${typeOf(properties[name]).replace(/\r?\n/g, ' ')}${required.has(name) ? ', required' : ''}`)
    .join('; ');
}

/** A body or query: its fields, or each alternative's fields for a union of objects. */
function describeSchema(schema: JsonSchema): string {
  const variants = (schema.anyOf ?? schema.oneOf) as JsonSchema[] | undefined;
  if (!schema.properties && Array.isArray(variants) && variants.every((v) => v.properties)) {
    return 'one of: ' + variants.map((v, i) => `(${i + 1}) ${fieldList(v)}`).join(' · ');
  }
  return fieldList(schema);
}

function operationRows(verb: Verb, action: string | null, op: ApiSchemaOperation): string {
  return `| ${verb} | ${action === null ? '—' : `\`${action}\``} | ${op.effect} | ${cell(op.summary)} | ${op.agentOnly ? 'yes' : ''} | ${op.returns} |`;
}

function operationFields(verb: Verb, action: string | null, op: ApiSchemaOperation): string[] {
  const label = action === null ? `\`${verb}\`` : `\`${verb} ?action=${action}\``;
  const lines: string[] = [];
  if (op.input) lines.push(`- ${label} body: ${describeSchema(op.input)}`);
  if (op.query) lines.push(`- ${label} query: ${describeSchema(op.query)}`);
  if (op.response) lines.push(`- ${label} response: \`${op.response}\``);
  return lines;
}

/** The whole region, markers included. Deterministic: the schema's order, no dates. */
export function renderReference(schema: ApiSchema): string {
  const out: string[] = [
    REGION_START,
    '<!-- Generated by scripts/generate-api-reference.ts from the registry in lib/api/contract/. Do not edit by hand: run `npm run generate:api-reference`. -->',
    '',
    '## Endpoint reference',
    '',
    `Generated from the API registry (\`lib/api/contract/\`), the same data \`GET /api/v1/system/api-schema\` serves. Registry hash: \`${schema.hash}\`.`,
    '',
    'Each route lists its verbs. A row with no action (—) is what the verb does without `?action=`; a verb with only action rows takes only actions, and a request without one is a `400`. Effects: `read` ' +
      schema.conventions.effects.read.replace(/\.$/, '').replace(/^C/, 'c') +
      '; `write` ' +
      schema.conventions.effects.write.replace(/\.$/, '').replace(/^C/, 'c') +
      '; `destructive` ' +
      schema.conventions.effects.destructive.replace(/\.$/, '').replace(/^D/, 'd') +
      '. "Agent-only" marks an operation kept for scripts and agents that the web client never calls. Under each table, the body and query fields an operation declares (top-level fields only; an operation whose route reads its body another way declares none).',
    '',
    '### Resources',
    '',
    '| Resource | House name | What it is | Routes |',
    '|---|---|---|---|',
  ];
  for (const resource of schema.resources) {
    out.push(`| [\`${resource.name}\`](#${resource.name}) | ${resource.houseName ?? ''} | ${cell(resource.summary)} | ${resource.routes.length} |`);
  }
  for (const resource of schema.resources) {
    out.push('', `### \`${resource.name}\``, '');
    const summary = resource.summary.replace(/\.$/, '');
    out.push(resource.houseName ? `**${resource.houseName}.** ${summary}.` : `${summary}.`);
    for (const route of resource.routes) {
      out.push('', `#### \`${route.path}\``, '', '| Verb | Action | Effect | Summary | Agent-only | Returns |', '|---|---|---|---|---|---|');
      const fields: string[] = [];
      for (const verb of VERBS) {
        const spec = route.verbs[verb];
        if (!spec) continue;
        if (spec.default) {
          out.push(operationRows(verb, null, spec.default));
          fields.push(...operationFields(verb, null, spec.default));
        }
        for (const [action, op] of Object.entries(spec.actions)) {
          out.push(operationRows(verb, action, op));
          fields.push(...operationFields(verb, action, op));
        }
      }
      if (fields.length > 0) out.push('', ...fields);
    }
  }
  out.push('', REGION_END);
  return out.join('\n');
}

/** Split a document around its region; null when the markers are missing or out of order. */
export function splitRegion(text: string): { before: string; region: string; after: string } | null {
  const start = text.indexOf(REGION_START);
  const end = text.indexOf(REGION_END);
  if (start < 0 || end < 0 || end < start || text.indexOf(REGION_START, start + 1) >= 0) return null;
  return {
    before: text.slice(0, start),
    region: text.slice(start, end + REGION_END.length),
    after: text.slice(end + REGION_END.length),
  };
}

// ---------------------------------------------------------------------------
// The prose check
// ---------------------------------------------------------------------------

export interface ProseProblem {
  file: string;
  line: number;
  text: string;
  problem: string;
}

/** `VERB /api/v1/…` with its query, up to whitespace, a backtick, a quote or a closing bracket. */
const VERB_PATH = /\b(GET|POST|PUT|PATCH|DELETE)\s+`?(\/api\/v1\/[^\s`'"()<>,;]*)/g;
/** An action name we can check: a literal, not a placeholder or a wildcard. */
const LITERAL_ACTION = /^[A-Za-z0-9_-]+$/;

function isOutsideRegistry(pathname: string): boolean {
  return OUTSIDE_REGISTRY.some((entry) => matchRoute(pathname) === null && samePattern(entry.path, pathname));
}

/** Whether a written path fits a route pattern (any text fills a `[param]`). */
function samePattern(pattern: string, pathname: string): boolean {
  const a = pattern.split('/').filter(Boolean);
  const b = pathname.split('/').filter(Boolean);
  return a.length === b.length && a.every((seg, i) => (seg.startsWith('[') ? true : seg === b[i]));
}

/**
 * Every `VERB /api/v1/…` in `text` that names no registry route, a verb the
 * route does not export, or an `?action=` the verb does not declare. A path
 * parameter may be written any way (`[id]`, `{id}`, `:id`, a real id); an
 * action written `a|b` checks each; a placeholder (`<name>`, `turn-*`) is skipped.
 */
export function checkProse(text: string, file: string): ProseProblem[] {
  const problems: ProseProblem[] = [];
  const lines = text.split('\n');
  lines.forEach((lineText, index) => {
    for (const match of lineText.matchAll(VERB_PATH)) {
      const verb = match[1] as Verb;
      const raw = match[2].split('[?')[0].replace(/[.:\]*]+$/, '');
      const [rawPath, query = ''] = raw.split('?');
      const pathname = rawPath.replace(/\/+$/, '').replace(/\.{3}$|…$/, '').replace(/\/+$/, '');
      const where = { file, line: index + 1, text: match[0] };
      if (isOutsideRegistry(pathname)) continue;
      const route = matchRoute(pathname);
      if (route === null) {
        problems.push({ ...where, problem: `${pathname} is not a route in the API registry` });
        continue;
      }
      const spec = verbSpecOf(route, verb);
      if (!spec) {
        problems.push({ ...where, problem: `${route} has no ${verb}` });
        continue;
      }
      const actionParam = new URLSearchParams(query).get('action');
      if (actionParam === null) continue;
      for (const action of actionParam.split('|')) {
        if (!LITERAL_ACTION.test(action)) continue;
        if (!Object.prototype.hasOwnProperty.call(spec.actions ?? {}, action)) {
          problems.push({ ...where, problem: `${verb} ${route} does not declare ?action=${action}` });
        }
      }
    }
  });
  return problems;
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

function helpFiles(): string[] {
  return readdirSync(path.join(ROOT, HELP_DIR))
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => `${HELP_DIR}/${name}`);
}

function main(argv: string[]): number {
  const check = argv.includes('--check');
  const apiMd = readFileSync(path.join(ROOT, API_MD_PATH), 'utf8');
  const parts = splitRegion(apiMd);
  if (!parts) {
    console.error(`generate-api-reference: ${API_MD_PATH} needs exactly one ${REGION_START} … ${REGION_END} region.`);
    return 1;
  }
  const region = renderReference(buildApiSchema(packageJson.version));

  if (!check) {
    if (parts.region !== region) {
      writeFileSync(path.join(ROOT, API_MD_PATH), parts.before + region + parts.after, 'utf8');
      console.log(`generate-api-reference: wrote the reference in ${API_MD_PATH}.`);
    } else {
      console.log(`generate-api-reference: ${API_MD_PATH} is current.`);
    }
    return 0;
  }

  let failed = false;
  if (parts.region !== region) {
    console.error(`generate-api-reference: the reference in ${API_MD_PATH} is stale: run \`npm run generate:api-reference\`.`);
    failed = true;
  }
  const problems = [
    ...checkProse(parts.before + parts.after, API_MD_PATH),
    ...helpFiles().flatMap((file) => checkProse(readFileSync(path.join(ROOT, file), 'utf8'), file)),
  ];
  for (const p of problems) console.error(`${p.file}:${p.line}: ${p.text} — ${p.problem}`);
  if (problems.length > 0) {
    console.error(`generate-api-reference: ${problems.length} hand-written API reference(s) name a route, verb or action the registry does not have.`);
    failed = true;
  }
  if (failed) return 1;
  console.log(`generate-api-reference: ${API_MD_PATH}'s reference is current and the hand-written API references match the registry.`);
  return 0;
}

if (/generate-api-reference\.ts$/.test(process.argv[1] ?? '')) {
  process.exitCode = main(process.argv.slice(2));
}
