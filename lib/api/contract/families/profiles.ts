/**
 * Route shapes for the three profile kinds' routes, built by
 * `lib/profiles/routes/profile-route-factory.ts` (refactor 4.17 profile
 * kernel §5.4; API contract §5.11).
 *
 * `profileRoutes(kind, extra)` returns the two route specs of a kind,
 * `/api/v1/<kind>-profiles` and `/api/v1/<kind>-profiles/[id]`: the shared
 * verbs with their defaults (list, create, get, update, delete), worded from
 * the kind's noun, plus the kind's own actions passed in as `extra`. The three
 * resource files spread its result into their `routes`, and the factory takes
 * the two specs from the registry and dispatches with them, so a kind's action
 * names are declared once, here, and checked by `tsc` against its handlers.
 */
import type { ZodType } from 'zod';
import { PROFILE_KIND_INFO, type ProfileKind } from '@/lib/profiles/kinds';
import { destructive, read, write, type ActionSet, type OperationSpec } from '../define';
import type { ResponseName } from '../responses';

/**
 * What each kind's shared verbs answer (`../responses/profiles.ts`): the
 * shapes differ by kind on purpose, so each kind names its own.
 */
const PROFILE_RESPONSES: {
  readonly [K in ProfileKind]: { list: ResponseName; created: ResponseName; item: ResponseName; updated: ResponseName; deleted: ResponseName };
} = {
  connection: {
    list: 'ConnectionProfileListResponse',
    created: 'ConnectionProfileCreatedResponse',
    item: 'ConnectionProfileResponse',
    updated: 'ConnectionProfileResponse',
    deleted: 'ConnectionProfileDeletedResponse',
  },
  image: {
    list: 'ImageProfileListResponse',
    created: 'ImageProfileCreatedResponse',
    item: 'ImageProfileResponse',
    updated: 'ImageProfileResponse',
    deleted: 'ProfileDeletedMessageResponse',
  },
  embedding: {
    list: 'EmbeddingProfileListResponse',
    created: 'EmbeddingProfileCreatedResponse',
    item: 'EmbeddingProfileResponse',
    updated: 'EmbeddingProfileUpdatedResponse',
    deleted: 'ProfileDeletedMessageResponse',
  },
};

/** What a kind adds to the shared shape. */
export interface ProfileRouteExtras<CG extends string, CP extends string, IG extends string, IP extends string> {
  collection: { GET?: ActionSet<CG>; POST?: ActionSet<CP> };
  /** The item route's POST takes only actions, so a kind declares at least one. */
  item: { GET?: ActionSet<IG>; POST: ActionSet<IP> };
  /** Said after the shared list summary, and the list's query parameters. */
  list?: { note?: string; query?: ZodType };
  /** Said after the shared update summary. */
  updateNote?: string;
}

/** A verb with a default, and its actions when the kind declares any. */
type DefaultVerb<A extends string> = [A] extends [never]
  ? { readonly default: OperationSpec }
  : { readonly default: OperationSpec; readonly actions: ActionSet<A> };

export type ProfileCollectionRoute<CG extends string, CP extends string> = {
  readonly GET: DefaultVerb<CG>;
  readonly POST: DefaultVerb<CP>;
};

export type ProfileItemRoute<IG extends string, IP extends string> = {
  readonly GET: DefaultVerb<IG>;
  readonly POST: { readonly actions: ActionSet<IP> };
  readonly PUT: { readonly default: OperationSpec };
  readonly DELETE: { readonly default: OperationSpec };
};

export type ProfileRoutes<K extends ProfileKind, CG extends string, CP extends string, IG extends string, IP extends string> = {
  readonly [P in `/api/v1/${K}-profiles`]: ProfileCollectionRoute<CG, CP>;
} & {
  readonly [P in `/api/v1/${K}-profiles/[id]`]: ProfileItemRoute<IG, IP>;
};

function verb(defaultOp: OperationSpec, actions: ActionSet<string> | undefined) {
  return actions && Object.keys(actions).length > 0 ? { default: defaultOp, actions } : { default: defaultOp };
}

/** The two route specs of a profile kind: the shared verbs and the kind's own actions. */
export function profileRoutes<
  K extends ProfileKind,
  CG extends string = never,
  CP extends string = never,
  IG extends string = never,
  IP extends string = never,
>(kind: K, extra: ProfileRouteExtras<CG, CP, IG, IP>): ProfileRoutes<K, CG, CP, IG, IP> {
  const info = PROFILE_KIND_INFO[kind];
  const listSummary = `List ${info.noun}s with their keys and tags${extra.list?.note ? `; ${extra.list.note}` : ''}`;
  const updateSummary =
    `Update ${info.withArticle}; any subset of fields, \`null\` clears one; 409 when the new name is taken; ` +
    `400 when a named key was saved for another provider${extra.updateNote ? `; ${extra.updateNote}` : ''}`;

  const responses = PROFILE_RESPONSES[kind];

  const collection = {
    GET: verb(
      read(listSummary, { ...(extra.list?.query ? { query: extra.list.query } : {}), response: responses.list }),
      extra.collection.GET,
    ),
    POST: verb(
      write(`Create ${info.withArticle}; 409 when the name is taken; 400 when a named key was saved for another provider`, {
        response: responses.created,
      }),
      extra.collection.POST,
    ),
  };
  const item = {
    GET: verb(read(`Get one ${info.noun} with its key information and tags`, { response: responses.item }), extra.item.GET),
    POST: { actions: extra.item.POST },
    PUT: { default: write(updateSummary, { response: responses.updated }) },
    DELETE: { default: destructive(`Delete ${info.withArticle}`, { response: responses.deleted }) },
  };
  return { [info.apiPath]: collection, [`${info.apiPath}/[id]`]: item } as unknown as ProfileRoutes<K, CG, CP, IG, IP>;
}
