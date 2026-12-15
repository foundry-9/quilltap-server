/**
 * The API contract: every route, its verbs and the `?action=` names each verb
 * answers, as one map.
 *
 * - `API` is every resource's routes merged; `API['/api/v1/tags/[id]'].PUT` is
 *   the verb's entry. The dispatch primitives (`lib/api/middleware/actions.ts`)
 *   take it, so a handler table that disagrees with it does not compile.
 * - `matchRoute(pathname)` finds the route a URL belongs to, in Next.js's order
 *   (a static segment before `[param]` before `[...rest]`).
 * - `checkDeclaredAction` (`./check.ts`, imported from there) is the 400 the request wrappers give an
 *   undeclared action, before any handler runs.
 *
 * - `buildApiSchema(version)` is the whole registry as JSON: what
 *   `GET /api/v1/system/api-schema` answers and what
 *   `scripts/generate-api-reference.ts` writes `API.md`'s reference from.
 *
 * Every v1 `route.ts`, and `/api/health`, has exactly one entry here;
 * `__tests__/unit/lib/api/contract/registry-completeness.test.ts` holds it.
 * Design: docs/developer/features/complete/refactor-4-17-api-contract.md §5.1–§5.3, §5.5.
 */
import { createHash } from 'node:crypto';
import { z, type ZodType } from 'zod';
import type { ErrorResponse } from './errors';
import { VERBS, type Effect, type OperationSpec, type ResourceSpec, type Returns, type RouteSpec, type Verb, type VerbSpec } from './define';
import { apiKeys } from './resources/api-keys';
import { atlas } from './resources/atlas';
import { brahmaConsole } from './resources/brahma-console';
import { calliope } from './resources/calliope';
import { characters } from './resources/characters';
import { chatFiles } from './resources/chat-files';
import { chats } from './resources/chats';
import { connectionProfiles } from './resources/connection-profiles';
import { customTools } from './resources/custom-tools';
import { disguises } from './resources/disguises';
import { documents } from './resources/documents';
import { embeddingProfiles } from './resources/embedding-profiles';
import { files } from './resources/files';
import { groups } from './resources/groups';
import { health } from './resources/health';
import { helpChats } from './resources/help-chats';
import { helpDocs } from './resources/help-docs';
import { imageProfiles } from './resources/image-profiles';
import { images } from './resources/images';
import { inventory } from './resources/inventory';
import { llmLogs } from './resources/llm-logs';
import { memories } from './resources/memories';
import { messages } from './resources/messages';
import { modelClasses } from './resources/model-classes';
import { models } from './resources/models';
import { mountPoints } from './resources/mount-points';
import { photos } from './resources/photos';
import { plugins } from './resources/plugins';
import { projects } from './resources/projects';
import { promptTemplates } from './resources/prompt-templates';
import { providers } from './resources/providers';
import { roleplayTemplates } from './resources/roleplay-templates';
import { scenarioBuilder } from './resources/scenario-builder';
import { scenarios } from './resources/scenarios';
import { searchReplace } from './resources/search-replace';
import { session } from './resources/session';
import { settings } from './resources/settings';
import { system } from './resources/system';
import { tags } from './resources/tags';
import { terminals } from './resources/terminals';
import { themeDrafts } from './resources/theme-drafts';
import { themes } from './resources/themes';
import { tools } from './resources/tools';
import { ui } from './resources/ui';
import { user } from './resources/user';
import { wardrobe } from './resources/wardrobe';

/** Every resource, in name order. */
export const RESOURCES = [
  apiKeys,
  atlas,
  brahmaConsole,
  calliope,
  characters,
  chatFiles,
  chats,
  connectionProfiles,
  customTools,
  disguises,
  documents,
  embeddingProfiles,
  files,
  groups,
  health,
  helpChats,
  helpDocs,
  imageProfiles,
  images,
  inventory,
  llmLogs,
  memories,
  messages,
  modelClasses,
  models,
  mountPoints,
  photos,
  plugins,
  projects,
  promptTemplates,
  providers,
  roleplayTemplates,
  scenarioBuilder,
  scenarios,
  searchReplace,
  session,
  settings,
  system,
  tags,
  terminals,
  themeDrafts,
  themes,
  tools,
  ui,
  user,
  wardrobe,
] as const;

/** Every route in the registry, by path. */
export const API = {
  ...apiKeys.routes,
  ...atlas.routes,
  ...brahmaConsole.routes,
  ...calliope.routes,
  ...characters.routes,
  ...chatFiles.routes,
  ...chats.routes,
  ...connectionProfiles.routes,
  ...customTools.routes,
  ...disguises.routes,
  ...documents.routes,
  ...embeddingProfiles.routes,
  ...files.routes,
  ...groups.routes,
  ...health.routes,
  ...helpChats.routes,
  ...helpDocs.routes,
  ...imageProfiles.routes,
  ...images.routes,
  ...inventory.routes,
  ...llmLogs.routes,
  ...memories.routes,
  ...messages.routes,
  ...modelClasses.routes,
  ...models.routes,
  ...mountPoints.routes,
  ...photos.routes,
  ...plugins.routes,
  ...projects.routes,
  ...promptTemplates.routes,
  ...providers.routes,
  ...roleplayTemplates.routes,
  ...scenarioBuilder.routes,
  ...scenarios.routes,
  ...searchReplace.routes,
  ...session.routes,
  ...settings.routes,
  ...system.routes,
  ...tags.routes,
  ...terminals.routes,
  ...themeDrafts.routes,
  ...themes.routes,
  ...tools.routes,
  ...ui.routes,
  ...user.routes,
  ...wardrobe.routes,
};

/** A path in the registry. */
export type ApiPath = keyof typeof API;

type Segment = { kind: 'static'; value: string } | { kind: 'param' } | { kind: 'rest' } | { kind: 'optional-rest' };

/** How specific a segment is: Next.js tries a static segment first, then `[param]`, then a catch-all. */
const SEGMENT_RANK: Record<Segment['kind'], number> = { static: 0, param: 1, rest: 2, 'optional-rest': 3 };

function compile(routePath: string): Segment[] {
  return routePath
    .split('/')
    .filter(Boolean)
    .map((part): Segment => {
      if (part.startsWith('[[...') && part.endsWith(']]')) return { kind: 'optional-rest' };
      if (part.startsWith('[...') && part.endsWith(']')) return { kind: 'rest' };
      if (part.startsWith('[') && part.endsWith(']')) return { kind: 'param' };
      return { kind: 'static', value: part };
    });
}

const COMPILED: ReadonlyArray<{ path: ApiPath; segments: Segment[] }> = (Object.keys(API) as ApiPath[]).map((path) => ({
  path,
  segments: compile(path),
}));

function matches(segments: Segment[], parts: string[]): boolean {
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i];
    if (segment.kind === 'optional-rest') return true;
    if (segment.kind === 'rest') return parts.length > i;
    if (i >= parts.length) return false;
    if (segment.kind === 'static' && segment.value !== parts[i]) return false;
  }
  return parts.length === segments.length;
}

/** Negative when `a` is the more specific route, segment by segment. */
function compareSpecificity(a: Segment[], b: Segment[]): number {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const rankA = a[i] ? SEGMENT_RANK[a[i].kind] : -1;
    const rankB = b[i] ? SEGMENT_RANK[b[i].kind] : -1;
    if (rankA !== rankB) return rankA - rankB;
  }
  return 0;
}

/**
 * The registry route a request path belongs to, or null when none matches.
 * `pathname` is the URL's path, without the query.
 */
export function matchRoute(pathname: string): ApiPath | null {
  const parts = pathname.split('/').filter(Boolean);
  let best: { path: ApiPath; segments: Segment[] } | null = null;
  for (const candidate of COMPILED) {
    if (!matches(candidate.segments, parts)) continue;
    if (!best || compareSpecificity(candidate.segments, best.segments) < 0) best = candidate;
  }
  return best ? best.path : null;
}

/** A route's entry for one verb, or undefined when its `route.ts` does not export that verb. */
export function verbSpecOf(path: ApiPath, verb: string): VerbSpec | undefined {
  return (API[path] as RouteSpec)[verb as Verb];
}

// ---------------------------------------------------------------------------
// The API's shape as JSON (§5.5)
// ---------------------------------------------------------------------------

/** A JSON Schema (draft 7) object, as `z.toJSONSchema` writes it. */
export type JsonSchema = { readonly [key: string]: unknown };

/** One operation, as `buildApiSchema` describes it. */
export interface ApiSchemaOperation {
  summary: string;
  effect: Effect;
  agentOnly: boolean;
  returns: Returns;
  /** The JSON body's schema, or null when the route declares none. */
  input: JsonSchema | null;
  /** The query parameters other than `action`, or null when the route declares none. */
  query: JsonSchema | null;
  /** The name of the shared type in `lib/api/contract/responses/` the operation answers with; null when it declares none. */
  response: string | null;
}

export interface ApiSchemaVerb {
  /** What the verb does with no `?action=`; null when it takes only actions. */
  default: ApiSchemaOperation | null;
  /** The `?action=` names the verb answers, in name order. */
  actions: Record<string, ApiSchemaOperation>;
}

export interface ApiSchemaRoute {
  path: string;
  verbs: Partial<Record<Verb, ApiSchemaVerb>>;
}

export interface ApiSchemaResource {
  name: string;
  houseName: string | null;
  summary: string;
  routes: ApiSchemaRoute[];
}

/** The body of `GET /api/v1/system/api-schema`. */
export interface ApiSchema {
  schemaVersion: 1;
  quilltapVersion: string;
  /** sha256 (hex) of the canonical JSON of `resources`: equal hashes, equal API shape. */
  hash: string;
  conventions: {
    actionParameter: 'action';
    effects: Record<Effect, string>;
    /** The error body every route answers with. */
    error: JsonSchema;
  };
  resources: ApiSchemaResource[];
}

/** What each effect means (§5.1); the CLI catalogue uses the same three words. */
export const EFFECT_DEFINITIONS: Readonly<Record<Effect, string>> = {
  read: 'Changes no stored state (it may call a provider).',
  write: 'Creates or changes stored state.',
  destructive: 'Deletes, overwrites without history, restores, or cannot be undone by another call.',
};

/**
 * The error body, `ErrorResponse` (`./errors.ts`), which every route builds
 * through `errorResponse` / `categoryErrorResponse` (`lib/api/responses.ts`).
 * `error` is always present; a route may add its own keys (`unlockUrl`,
 * `pepperState`, …). A reader shows `message` when present, else `error`
 * (`errorSentence`).
 */
const errorBodySchema = z
  .object({
    error: z.string().min(1).describe('The sentence a person reads; a category label when `message` is present'),
    message: z
      .string()
      .optional()
      .describe('Present only when `error` is a category label ("Validation error", "Not Found"); then it is the sentence a person reads, and a reader shows it'),
    details: z.unknown().optional().describe('Machine data only: the Zod issues of a validation failure, or a route\'s own data'),
    code: z.string().optional().describe('A stable machine code, where a route has one'),
    availableActions: z
      .array(z.string())
      .optional()
      .describe('On the unknown-action and action-required 400s: the actions the verb declares'),
  })
  .catchall(z.unknown()) satisfies ZodType<ErrorResponse>;

/** A Zod schema as draft-7 JSON Schema; a transform or refinement never throws (`unrepresentable: 'any'`). */
export function toJsonSchema(schema: ZodType): JsonSchema {
  return z.toJSONSchema(schema, { target: 'draft-7', io: 'input', unrepresentable: 'any' }) as JsonSchema;
}

function describeOperation(op: OperationSpec): ApiSchemaOperation {
  return {
    summary: op.summary,
    effect: op.effect,
    agentOnly: op.agentOnly === true,
    returns: op.returns ?? 'json',
    input: op.input ? toJsonSchema(op.input) : null,
    query: op.query ? toJsonSchema(op.query) : null,
    response: op.response ?? null,
  };
}

function describeVerb(spec: VerbSpec): ApiSchemaVerb {
  const actions: Record<string, ApiSchemaOperation> = {};
  for (const name of Object.keys(spec.actions ?? {}).sort()) {
    actions[name] = describeOperation(spec.actions![name]);
  }
  return { default: spec.default ? describeOperation(spec.default) : null, actions };
}

function describeResource(resource: ResourceSpec): ApiSchemaResource {
  const routes = Object.keys(resource.routes)
    .sort()
    .map((path): ApiSchemaRoute => {
      const route = resource.routes[path];
      const verbs: Partial<Record<Verb, ApiSchemaVerb>> = {};
      for (const verb of VERBS) {
        const spec = route[verb];
        if (spec) verbs[verb] = describeVerb(spec);
      }
      return { path, verbs };
    });
  return { name: resource.name, houseName: resource.houseName ?? null, summary: resource.summary, routes };
}

/** JSON with every object's keys sorted, so equal values always print the same. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const sorted: Record<string, unknown> = {};
      for (const k of Object.keys(v as Record<string, unknown>).sort()) sorted[k] = (v as Record<string, unknown>)[k];
      return sorted;
    }
    return v;
  });
}

/**
 * The whole registry as JSON: every resource (in name order), route (in path
 * order), verb, default and action (in name order) with its metadata, and its
 * body and query schemas as JSON Schema. Pure: the same registry and version
 * give the same value. The version is the caller's (`package.json`'s), so the
 * contract never reads the file system.
 */
export function buildApiSchema(quilltapVersion: string): ApiSchema {
  const resources = [...(RESOURCES as readonly ResourceSpec[])]
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    .map(describeResource);
  return {
    schemaVersion: 1,
    quilltapVersion,
    hash: createHash('sha256').update(canonicalJson(resources)).digest('hex'),
    conventions: {
      actionParameter: 'action',
      effects: { ...EFFECT_DEFINITIONS },
      error: toJsonSchema(errorBodySchema),
    },
    resources,
  };
}

export type { ActionsOf, Effect, OperationSpec, Returns, RouteSpec, Verb, VerbSpec } from './define';
