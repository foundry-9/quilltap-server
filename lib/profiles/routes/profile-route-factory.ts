/**
 * Profile route factory — one implementation of the profile routes for all
 * three kinds (refactor 4.17 profile kernel, §5.1 and §5.4):
 *
 *   - `/api/v1/connection-profiles` (+ `/[id]`) — chat models
 *   - `/api/v1/image-profiles`      (+ `/[id]`) — The Lantern's image providers
 *   - `/api/v1/embedding-profiles`  (+ `/[id]`) — the embedders
 *
 * Each route file is one call: `createProfileCollectionRoutes(descriptor)`
 * returns `{ GET, POST }`, `createProfileItemRoutes(descriptor)` returns
 * `{ GET, PUT, DELETE, POST }`. The factory owns the shared steps, in this
 * order:
 *
 *  - **list**: read every row, enrich each through the middleware's
 *    `enrichProfile` (key and tags), sort with the kind's `listOrder`, then
 *    the kind's `listView` (filters and per-row extras), answering
 *    `{ profiles, count }`;
 *  - **create**: parse, the kind's checks in the kind's order (below), the
 *    kind's `prepareCreate`, write, `makeDefault` when the new row is the
 *    default, then `afterWrite`; 201 with the row and its key;
 *  - **update**: load (404), parse, the checks, write, `makeDefault` when the
 *    body sets the flag, then `afterWrite`; the row with its key and tags;
 *  - **item GET** and **DELETE**, and action dispatch with the kind's tables,
 *    which the registry declares (`lib/api/contract/families/profiles.ts`) and
 *    the dispatch primitives check.
 *
 * Everything that differs by kind is the descriptor's — data or a hook. The
 * factory never asks which kind it is serving.
 *
 * **The checks.** `servedProvider` asks the kind's `providerRefusal` (image and
 * embedding: an installed plugin must provide the provider; connection has
 * none, so a profile for a removed plugin stays editable, decision 12);
 * `references` is the kind's own `checkReferences` (connection: the fallback
 * target); `apiKey` is the shared rule (`lib/profiles/key-reference.ts`): a
 * named key exists and was saved for the profile's provider, skipped for a
 * row the kind calls `keyless` (a Courier connection profile); `baseUrl`
 * refuses a provider whose plugin requires an address when none is given,
 * also skipped for a keyless row (a Courier request reaches no provider
 * either); `name` is the one name rule (409). Each kind lists the checks it
 * runs, in the order it has always run them, so a request with two faults is
 * answered as before.
 *
 * Server-only: it reads the repositories and the plugin registry.
 *
 * @module lib/profiles/routes/profile-route-factory
 */

import { z } from 'zod';
import {
  createContextHandler,
  createContextParamsHandler,
  dispatchAction,
  enrichProfile,
  enrichWithApiKey,
  type RequestContext,
} from '@/lib/api/middleware';
import type { VerbSpec } from '@/lib/api/contract/define';
import type { ActionsOf } from '@/lib/api/contract/define';
import { conflict, created, errorResponse, notFound, serverError, successResponse, badRequest, type ApiResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { requiresBaseUrl } from '@/lib/plugins/provider-validation';
import { ensurePluginsLoaded } from '@/lib/plugins/ensure-loaded';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DefaultableProfile, DefaultableProfileRepository } from '@/lib/database/repositories/defaultable-profile.repository';
import { PROFILE_KIND_INFO, type ProfileKind } from '@/lib/profiles/kinds';
import { profileNameTakenMessage } from '@/lib/profiles/names';
import { checkProfileKeyReference, type ProfileSaveRefusal } from '@/lib/profiles/key-reference';
import type { ProfileKeyRule } from '@/lib/profiles/usability';
import type { ProfileListResponse } from '@/lib/api/contract/responses/profiles';

// ============================================================================
// The descriptor
// ============================================================================

/** One of the checks a create or update runs before it writes; see the module comment. */
export type ProfileCheck = 'servedProvider' | 'references' | 'apiKey' | 'baseUrl' | 'name';

/** The fields every profile kind's request body may carry. */
export interface ProfileInputBase {
  name?: string;
  provider?: string;
  apiKeyId?: string | null;
  baseUrl?: string | null;
  isDefault?: boolean;
}

/** A profile row as the list and the item answers give it: the row with its key and tags. */
export type EnrichedProfileRow<P> = Omit<P, 'tags'> & Awaited<ReturnType<typeof enrichProfile>>;

/** A collection action: the request and its context. */
export type ProfileCollectionAction = (req: Request, ctx: RequestContext) => Promise<ApiResponse>;

/** An item action on a profile the factory has already loaded (404 before the action runs). */
export type ProfileLoadedItemAction<P> = (req: Request, ctx: RequestContext, profile: P) => Promise<ApiResponse>;

/** An item action given the id alone, which loads the profile itself. */
export type ProfileIdItemAction = (req: Request, ctx: RequestContext, id: string) => Promise<ApiResponse>;

/** A handler for every action a verb's registry entry declares, and no other. */
export type ProfileActionTable<S, H> = { readonly [K in ActionsOf<S>]: H };

/** The two route specs of a kind, as the registry declares them. */
export interface ProfileContract {
  collection: { readonly GET: VerbSpec; readonly POST: VerbSpec };
  item: { readonly GET: VerbSpec; readonly POST: VerbSpec; readonly PUT: VerbSpec; readonly DELETE: VerbSpec };
}

/**
 * How the item route's POST reaches its actions. `loadFirst`: the factory
 * loads the profile and answers 404 before anything else, a request without
 * an action included, and hands the action the row. Otherwise the action
 * table is dispatched first and each action loads the profile itself.
 */
export type ProfileItemPostActions<P> =
  | { loadFirst: true; handlers: Readonly<Record<string, ProfileLoadedItemAction<P>>> }
  | { loadFirst: false; handlers: Readonly<Record<string, ProfileIdItemAction>> };

/**
 * A profile kind, as the factory serves it (§5.1). `C` and `U` are the parsed
 * create and update bodies.
 */
export interface ProfileKindDescriptor<P extends DefaultableProfile, C extends ProfileInputBase, U extends ProfileInputBase>
  extends ProfileKeyRule<P> {
  kind: ProfileKind;
  /** The registry's two route specs for the kind (`API['/api/v1/<kind>-profiles']` and `…/[id]`). */
  contract: ProfileContract;
  /** The prefix of the kind's log lines. */
  logPrefix: string;
  repo: (repos: RepositoryContainer) => DefaultableProfileRepository<P>;
  createSchema: z.ZodType<C>;
  updateSchema: z.ZodType<U>;
  /** Reshape an update body right after it parses (connection: a `null` counter means "not sent"). */
  normalizeUpdate?: (patch: U) => U;
  /** The checks a create and an update run, in order (see the module comment). */
  checks: { create: readonly ProfileCheck[]; update: readonly ProfileCheck[] };
  /** The `servedProvider` check: the 400 sentence for a provider no installed plugin provides for the kind, else null. */
  providerRefusal?: (provider: string) => string | null;
  /** The `references` check: the kind's own rules (connection: the fallback target). `existing` is the row being updated. */
  checkReferences?: (input: C | U, ctx: RequestContext, existing?: P) => Promise<ProfileSaveRefusal | null>;
  /** The row to create (connection: sort index, counters, Courier forcing, prefill and vision defaults). */
  prepareCreate: (input: C, ctx: RequestContext) => Promise<Omit<P, 'id' | 'createdAt' | 'updatedAt'>>;
  /** The patch to write (connection: Courier forcing). Absent: the parsed body as it is. */
  prepareUpdate?: (patch: U, existing: P) => Partial<P>;
  /**
   * Side effects after a write, once the default is settled and the answer
   * built; anything it returns is added to the answer (embedding:
   * re-embedding, `reembeddingTriggered`). `before` is null on create.
   */
  afterWrite?: (write: { profile: P; before: P | null; input: C | U; ctx: RequestContext }) => Promise<Record<string, unknown> | void>;
  /** Side effects after a delete (embedding: the profile's status rows, #624). A failure is logged; the delete stands. */
  afterDelete?: (deleted: { profile: P; ctx: RequestContext }) => Promise<void>;
  /** The list's order. */
  listOrder: (a: EnrichedProfileRow<P>, b: EnrichedProfileRow<P>) => number;
  /** After the sort: query-string filters and per-row extras (image `sortByCharacter`; embedding stats). */
  listView?: (rows: EnrichedProfileRow<P>[], req: Request, ctx: RequestContext) => Promise<unknown[]>;
  /** The answers' shapes (§5.4): a profile alone or under `profile`, and what a delete answers. */
  shapes: { single: 'wrapped' | 'flat'; deleted: Record<string, unknown> };
  /** The 500 sentences. `updateFailed`: the update catches its own errors (a validation failure still a 400); absent, they reach the request wrapper. */
  failures: { list: string; get: string; delete: string; updateReturnedNothing: string; updateFailed?: string };
  /** The kind's own actions, matching the registry's tables. */
  actions: {
    collection: { GET?: Readonly<Record<string, ProfileCollectionAction>>; POST: Readonly<Record<string, ProfileCollectionAction>> };
    item: { GET?: Readonly<Record<string, ProfileLoadedItemAction<P>>>; POST: ProfileItemPostActions<P> };
  };
}

// ============================================================================
// Shared helpers
// ============================================================================

/** A row with its key and tags, as every list and item answer carries it. */
export async function enrichProfileRow<P extends { apiKeyId?: string | null; tags?: string[] }>(
  profile: P,
  repos: RepositoryContainer,
): Promise<EnrichedProfileRow<P>> {
  return { ...profile, ...(await enrichProfile(profile, repos)) };
}

/**
 * Dispatch a verb by `?action=` through the typed primitive, with the
 * registry entry the descriptor carries. A verb the registry gives no
 * actions takes none (the request wrapper has refused any `?action=`), so
 * it goes straight to its default.
 */
function dispatchVerb(
  req: Request,
  spec: VerbSpec,
  handlers: Record<string, () => Promise<ApiResponse>>,
  fallback?: () => Promise<ApiResponse>,
): Promise<ApiResponse> {
  if (!spec.actions) {
    if (!fallback) throw new Error('A profile verb with no actions must have a default');
    return fallback();
  }
  // The table's names were checked against the registry where the descriptor
  // declares it (`ProfileActionTable`); here the entry is only data.
  type AnySpec = { readonly actions: { readonly [action: string]: object }; readonly default: object };
  type NoDefaultSpec = { readonly actions: { readonly [action: string]: object }; readonly default?: undefined };
  return fallback
    ? dispatchAction(req, spec as AnySpec, handlers as never, fallback)
    : dispatchAction(req, spec as NoDefaultSpec, handlers as never);
}

/** Bind each action of a table to this request. */
function thunks<H>(table: Readonly<Record<string, H>> | undefined, bind: (handler: H) => Promise<ApiResponse>) {
  const out: Record<string, () => Promise<ApiResponse>> = {};
  for (const [name, handler] of Object.entries(table ?? {})) out[name] = () => bind(handler);
  return out;
}

/** The answer for one profile: under `profile`, or the row itself. */
function single(shape: 'wrapped' | 'flat', row: object): object {
  return shape === 'wrapped' ? { profile: row } : row;
}

/**
 * Run the kind's checks, in its order. `effective` is the row as it will be
 * after the write (the input on create; the stored row with the patch laid
 * over it on update); `body` is what the request sent.
 */
async function runChecks<P extends DefaultableProfile, C extends ProfileInputBase, U extends ProfileInputBase>(
  d: ProfileKindDescriptor<P, C, U>,
  steps: readonly ProfileCheck[],
  body: C | U,
  effective: P,
  ctx: RequestContext,
  existing?: P,
): Promise<ApiResponse | null> {
  const noun = PROFILE_KIND_INFO[d.kind].noun;
  for (const step of steps) {
    switch (step) {
      case 'servedProvider': {
        // On update, only a provider the body names: a profile whose plugin
        // was removed can still be renamed.
        if (!d.providerRefusal || body.provider === undefined) break;
        await ensurePluginsLoaded();
        const refusal = d.providerRefusal(body.provider);
        if (refusal) return badRequest(refusal);
        break;
      }
      case 'references': {
        const refusal = d.checkReferences ? await d.checkReferences(body, ctx, existing) : null;
        if (refusal) return errorResponse(refusal.message, refusal.status);
        break;
      }
      case 'apiKey': {
        if (d.keyless?.(effective)) break;
        const refusal = await checkProfileKeyReference(ctx.repos, body.apiKeyId, effective.provider);
        if (refusal) return errorResponse(refusal.message, refusal.status);
        break;
      }
      case 'baseUrl': {
        if (d.keyless?.(effective)) break;
        if (requiresBaseUrl(effective.provider) && !body.baseUrl) {
          return badRequest(`Base URL is required for ${effective.provider}`);
        }
        break;
      }
      case 'name': {
        if (body.name === undefined) break;
        if (await d.repo(ctx.repos).isNameTaken(body.name, existing?.id)) {
          logger.debug(`${d.logPrefix} Rejected a taken name`, { profileId: existing?.id ?? null, name: body.name });
          return conflict(profileNameTakenMessage(noun, body.name));
        }
        break;
      }
    }
  }
  logger.debug(`${d.logPrefix} Save checks passed`, { steps, profileId: existing?.id ?? null });
  return null;
}

// ============================================================================
// Collection: GET (list and actions), POST (create and actions)
// ============================================================================

export function createProfileCollectionRoutes<P extends DefaultableProfile, C extends ProfileInputBase, U extends ProfileInputBase>(
  d: ProfileKindDescriptor<P, C, U>,
) {
  async function list(req: Request, ctx: RequestContext): Promise<ApiResponse> {
    try {
      const rows = await d.repo(ctx.repos).findAll();
      const enriched = await Promise.all(rows.map((row) => enrichProfileRow(row, ctx.repos)));
      enriched.sort(d.listOrder);
      const profiles = d.listView ? await d.listView(enriched, req, ctx) : enriched;
      logger.debug(`${d.logPrefix} Listed profiles`, { count: profiles.length });
      return successResponse<ProfileListResponse>({ profiles, count: profiles.length });
    } catch (error) {
      logger.error(`${d.logPrefix} Error listing profiles`, {}, toError(error));
      return serverError(d.failures.list);
    }
  }

  async function create(req: Request, ctx: RequestContext): Promise<ApiResponse> {
    const repo = d.repo(ctx.repos);
    // A malformed body is the request wrapper's 400.
    const input = d.createSchema.parse(await req.json());
    logger.debug(`${d.logPrefix} Create requested`, { provider: input.provider });

    const refused = await runChecks(d, d.checks.create, input, input as unknown as P, ctx);
    if (refused) return refused;

    const profile = await repo.create(await d.prepareCreate(input, ctx));

    // A new default stands alone: the others lose the flag in one statement.
    if (profile.isDefault) {
      await repo.makeDefault(profile.id);
    }

    const apiKey = await enrichWithApiKey((profile as { apiKeyId?: string | null }).apiKeyId, ctx.repos);
    logger.info(`${d.logPrefix} Profile created`, { profileId: profile.id, provider: profile.provider });
    const extra = await d.afterWrite?.({ profile, before: null, input, ctx });

    return created({ ...single(d.shapes.single, { ...profile, apiKey }), ...(extra ?? {}) });
  }

  const GET = createContextHandler(async (req, ctx) =>
    dispatchVerb(req, d.contract.collection.GET, thunks(d.actions.collection.GET, (h) => h(req, ctx)), () => list(req, ctx)),
  );

  const POST = createContextHandler(async (req, ctx) =>
    dispatchVerb(req, d.contract.collection.POST, thunks(d.actions.collection.POST, (h) => h(req, ctx)), () => create(req, ctx)),
  );

  return { GET, POST };
}

// ============================================================================
// Item: GET (and actions), PUT, DELETE, POST (actions)
// ============================================================================

export function createProfileItemRoutes<P extends DefaultableProfile, C extends ProfileInputBase, U extends ProfileInputBase>(
  d: ProfileKindDescriptor<P, C, U>,
) {
  const label = PROFILE_KIND_INFO[d.kind].label;

  const GET = createContextParamsHandler<{ id: string }>(async (req, ctx, { id }) => {
    try {
      const profile = await d.repo(ctx.repos).findById(id);
      if (!profile) {
        return notFound(label);
      }
      // An unrecognised action never quietly serves the whole profile: the
      // request wrapper refuses it, and the dispatch is the registry's.
      return await dispatchVerb(
        req,
        d.contract.item.GET,
        thunks(d.actions.item.GET, (h) => h(req, ctx, profile)),
        async () => successResponse(single(d.shapes.single, await enrichProfileRow(profile, ctx.repos))),
      );
    } catch (error) {
      logger.error(`${d.logPrefix} Error fetching profile`, { profileId: id }, toError(error));
      return serverError(d.failures.get);
    }
  });

  async function update(req: Request, ctx: RequestContext, id: string): Promise<ApiResponse> {
    const repo = d.repo(ctx.repos);
    const existing = await repo.findById(id);
    if (!existing) {
      return notFound(label);
    }

    // A malformed body is the request wrapper's 400.
    const parsed = d.updateSchema.parse(await req.json());
    const patch = d.normalizeUpdate ? d.normalizeUpdate(parsed) : parsed;
    logger.debug(`${d.logPrefix} Update requested`, { profileId: id, keys: Object.keys(patch) });

    // The row after the write: a field the body sends, else the stored one.
    const sent = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
    const effective = { ...existing, ...sent } as P;
    const refused = await runChecks(d, d.checks.update, patch, effective, ctx, existing);
    if (refused) return refused;

    const updated = await repo.update(id, d.prepareUpdate ? d.prepareUpdate(patch, existing) : (patch as unknown as Partial<P>));
    if (!updated) {
      return serverError(d.failures.updateReturnedNothing);
    }

    // A new default stands alone: the others lose the flag in one statement.
    if (patch.isDefault) {
      await repo.makeDefault(id);
    }

    const enriched = await enrichProfileRow(updated, ctx.repos);
    logger.info(`${d.logPrefix} Profile updated`, { profileId: id, keys: Object.keys(patch) });
    const extra = await d.afterWrite?.({ profile: updated, before: existing, input: patch, ctx });

    return successResponse({ ...single(d.shapes.single, enriched), ...(extra ?? {}) });
  }

  const PUT = createContextParamsHandler<{ id: string }>(async (req, ctx, { id }) => {
    const updateFailed = d.failures.updateFailed;
    if (!updateFailed) return update(req, ctx, id);
    try {
      return await update(req, ctx, id);
    } catch (error) {
      // A validation failure is the request wrapper's 400, not a 500 (#166).
      if (error instanceof z.ZodError) throw error;
      logger.error(`${d.logPrefix} Error updating profile`, { profileId: id }, toError(error));
      return serverError(updateFailed);
    }
  });

  // No actions on DELETE: an unknown `?action=` is the wrapper's 400, never a deletion.
  const DELETE = createContextParamsHandler<{ id: string }>(async (req, ctx, { id }) => {
    try {
      const repo = d.repo(ctx.repos);
      const existing = await repo.findById(id);
      if (!existing) {
        return notFound(label);
      }
      await repo.delete(id);
      logger.info(`${d.logPrefix} Profile deleted`, { profileId: id, wasDefault: existing.isDefault });
      if (d.afterDelete) {
        try {
          await d.afterDelete({ profile: existing, ctx });
        } catch (error) {
          logger.warn(`${d.logPrefix} After-delete step failed`, { profileId: id, error: getErrorMessage(error) });
        }
      }
      return successResponse(d.shapes.deleted);
    } catch (error) {
      logger.error(`${d.logPrefix} Error deleting profile`, { profileId: id }, toError(error));
      return serverError(d.failures.delete);
    }
  });

  const POST = createContextParamsHandler<{ id: string }>(async (req, ctx, { id }) => {
    const actions = d.actions.item.POST;
    if (actions.loadFirst) {
      const profile = await d.repo(ctx.repos).findById(id);
      if (!profile) {
        return notFound(label);
      }
      return dispatchVerb(req, d.contract.item.POST, thunks(actions.handlers, (h) => h(req, ctx, profile)));
    }
    return dispatchVerb(req, d.contract.item.POST, thunks(actions.handlers, (h) => h(req, ctx, id)));
  });

  return { GET, PUT, DELETE, POST };
}
