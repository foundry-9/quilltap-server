/**
 * Scenario single-item route factory.
 *
 * The General, group and project single-scenario endpoints
 * (`/api/v1/scenarios/[scenarioPath]`,
 * `/api/v1/groups/[id]/scenarios/[scenarioPath]` and
 * `/api/v1/projects/[id]/scenarios/[scenarioPath]`) are identical modulo the
 * owning scope and its labels. This factory owns the shared GET / PUT /
 * POST(?action=rename) / DELETE bodies once; every read and write goes through
 * the scope's `ScenarioLocation` (`lib/scenarios/location.ts`), so the routes
 * hold no file IO of their own.
 *
 * `[scenarioPath]` is the URL-encoded filename relative to `Scenarios/`.
 * The routes accept the bare filename (with or without `.md`) and prefix
 * `Scenarios/` server-side; `..` segments are rejected before any store is
 * looked up. PUT, POST and DELETE all honour `?includeArchived=true` on the
 * freshly-listed scenarios they return. A read never provisions: an owner
 * without a store yet is a 404 naming the remedy.
 *
 * @module mount-index/scenario-item-route-factory
 */

import { createContextParamsHandler, dispatchAction } from '@/lib/api/middleware';
import type { ScenarioItemRoute } from '@/lib/api/contract/families/scenarios';
import type { RequestContext } from '@/lib/api/middleware/context';
import { RequestBodyParseError } from '@/lib/api/request-body';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { badRequest, conflict, created, notFound, storeWriteErrorResponse, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import {
  SCENARIOS_FOLDER,
  createScenarioSchema,
  resolveScenarioPath,
  updateScenarioSchema,
  renameScenarioSchema,
} from '@/lib/mount-index/scenarios-common';
import { readIncludeArchived } from '@/lib/api/query-params';
import type { ItemRouteConfigBase } from '@/lib/mount-index/item-folder-routes';
import {
  ScenarioConflictError,
  ScenarioFilenameError,
  ScenarioNotFoundError,
  resolveScenarioLocation,
  type StoreScenarioLocation,
} from '@/lib/scenarios/location';
import { DatabaseStoreError } from '@/lib/mount-index/database-store-error';
import { FrontmatterUnreadableError } from '@/lib/doc-edit/markdown-parser';
import { isUnreadableError } from '@/lib/database/repository-errors';
import { toError } from '@/lib/error-utils';

/**
 * The tiered item routes' config shape (`ItemRouteConfigBase`: scope, log
 * tag, log id key — shared with the wardrobe and Inventory factories), over
 * the three store tiers, plus the scenario routes' own label and heal. The
 * owner id is read from `params.id`; General has none.
 */
export interface ScenarioRouteConfig extends ItemRouteConfigBase<'project' | 'group' | 'general'> {
  /** Capitalised owner label — `'Group'` / `'Project'` / `'General'`. Feeds
   *  `notFound(...)` bodies and, lower-cased, the error strings and log messages. */
  ownerLabel: 'Group' | 'Project' | 'General';
  /** Extra idempotent folder heals once the store is known for a write (the group tier's `Knowledge/`). */
  afterEnsure?: (mountPointId: string) => Promise<void>;
}

/** A single-scenario route's config: the shared shape and its registry entry, built by `scenarioItemRoute`. */
export interface ScenarioItemRouteConfig extends ScenarioRouteConfig {
  contract: ScenarioItemRoute;
}

/** `{ scenarioPath }`, plus `{ id }` for the project and group endpoints. */
type ItemParams = Record<string, string> & { scenarioPath: string };

/**
 * Map a location error onto its response, or null when it isn't one of ours.
 * A body that could not be read is thrown on, for the middleware's 400, and so is
 * a record or a store that could not be: the middleware says which.
 */
export function scenarioErrorResponse(error: unknown): ApiResponse | null {
  if (error instanceof RequestBodyParseError || isUnreadableError(error)) throw error;
  if (error instanceof ScenarioNotFoundError) return notFound('Scenario');
  if (error instanceof ScenarioConflictError || error instanceof ScenarioFilenameError) {
    return badRequest(error.message);
  }
  if (error instanceof FrontmatterUnreadableError) {
    logger.debug('A scenario was not written: its front matter cannot be read', { problem: error.problem, line: error.line });
    return conflict(error.message);
  }
  if (error instanceof z.ZodError) {
    return badRequest(`Invalid request body: ${error.issues.map(i => i.message).join('; ')}`);
  }
  if (error instanceof DatabaseStoreError && error.code === 'CONFLICT') {
    logger.debug('A scenario was not written: it was changed each time it was to be', { error: error.message });
    return conflict('Somebody else was saving this scenario at the same time. Your change was not saved. Try again.');
  }
  return storeWriteErrorResponse(error);
}

/**
 * Build the four route handlers for one scope's single-scenario endpoint.
 */
export function createScenarioItemHandlers<P extends ItemParams>(config: ScenarioItemRouteConfig) {
  const { scope, ownerLabel, logTag, logIdKey, afterEnsure } = config;
  const owner = ownerLabel.toLowerCase();

  /**
   * GET is a read probe and never provisions. PUT, rename and DELETE are
   * writes, so they heal what they write into — the store's `Scenarios/`
   * folder (and the group's `Knowledge/`) — rather than leave a deleted
   * folder missing until the next collection call or restart. An owner with
   * no store at all still answers 404 with the remedy; a write to a scenario
   * that cannot exist is no reason to mint a store.
   */
  async function loadLocation(
    ownerId: string | undefined,
    { repos }: RequestContext,
    forWrite = false,
  ): Promise<{ ok: true; location: StoreScenarioLocation } | { ok: false; response: ApiResponse }> {
    let location = await resolveScenarioLocation(scope, ownerId, repos);
    if (location && forWrite) {
      location = await resolveScenarioLocation(scope, ownerId, repos, { ensure: true });
      if (location && afterEnsure) await afterEnsure(location.mountPointId);
    }
    if (location) return { ok: true, location };

    if (scope === 'general') {
      return { ok: false, response: notFound('Quilltap General mount has not been provisioned yet') };
    }
    const row = ownerId
      ? scope === 'project'
        ? await repos.projects.findByIdRaw(ownerId)
        : await repos.groups.findByIdRaw(ownerId)
      : null;
    if (!row) return { ok: false, response: notFound(ownerLabel) };
    return {
      ok: false,
      response: notFound(`${ownerLabel} has no official document store yet — restart the server or call GET /scenarios first`),
    };
  }

  // ==========================================================================
  // GET — read one scenario
  // ==========================================================================

  const GET = createContextParamsHandler<P>(
    async (_req: Request, ctx: RequestContext, params) => {
      const { scenarioPath } = params;
      const id: string | undefined = params.id;
      try {
        const resolved = resolveScenarioPath(scenarioPath, SCENARIOS_FOLDER);
        if (!resolved.ok) return badRequest(resolved.error);

        const lookup = await loadLocation(id, ctx);
        if (!lookup.ok) return lookup.response;

        const scenario = await lookup.location.read(resolved.path);
        if (!scenario) return notFound('Scenario');

        return successResponse({ scenario });
      } catch (error) {
        const noRoom = storeWriteErrorResponse(error);
        if (noRoom) return noRoom;
        logger.error(
          `${logTag} Failed to read ${owner} scenario`,
          { [logIdKey]: id ?? null, scenarioPath },
          toError(error),
        );
        return serverError(`Failed to read ${owner} scenario`);
      }
    },
  );

  // ==========================================================================
  // PUT — change what the body names
  // ==========================================================================

  const PUT = createContextParamsHandler<P>(
    async (req: Request, ctx: RequestContext, params) => {
      const { scenarioPath } = params;
      const id: string | undefined = params.id;
      try {
        const resolved = resolveScenarioPath(scenarioPath, SCENARIOS_FOLDER);
        if (!resolved.ok) return badRequest(resolved.error);

        const lookup = await loadLocation(id, ctx, true);
        if (!lookup.ok) return lookup.response;
        const { location } = lookup;

        const includeArchived = readIncludeArchived(req);
        const validated = updateScenarioSchema.parse(await req.json());

        // 404 if the file doesn't exist (use POST on the collection to create).
        await location.update(resolved.path, validated);

        const { scenarios, warnings } = await location.list({ includeArchived });

        logger.info(`${logTag} Updated ${owner} scenario`, {
          [logIdKey]: id ?? null,
          userId: ctx.user.id,
          mountPointId: location.mountPointId,
          relativePath: resolved.path,
          isDefault: validated.isDefault === true,
        });

        return successResponse({ scenarios, warnings });
      } catch (error) {
        const mapped = scenarioErrorResponse(error);
        if (mapped) return mapped;
        logger.error(
          `${logTag} Failed to update ${owner} scenario`,
          { [logIdKey]: id ?? null, scenarioPath },
          toError(error),
        );
        return serverError(`Failed to update ${owner} scenario`);
      }
    },
  );

  // ==========================================================================
  // POST ?action=rename — rename a scenario file
  // ==========================================================================

  const POST = createContextParamsHandler<P>(
    async (req: Request, ctx: RequestContext, params) => {
      const { scenarioPath } = params;
      const id: string | undefined = params.id;
      try {
        const includeArchived = readIncludeArchived(req);
        return await dispatchAction(req, config.contract.POST, {
          rename: async () => {
            const resolved = resolveScenarioPath(scenarioPath, SCENARIOS_FOLDER);
            if (!resolved.ok) return badRequest(resolved.error);

            const lookup = await loadLocation(id, ctx, true);
            if (!lookup.ok) return lookup.response;
            const { location } = lookup;

            const validated = renameScenarioSchema.parse(await req.json());
            const renamed = await location.rename(resolved.path, validated.newFilename);

            const { scenarios, warnings } = await location.list({ includeArchived });

            logger.info(`${logTag} Renamed ${owner} scenario`, {
              [logIdKey]: id ?? null,
              userId: ctx.user.id,
              mountPointId: location.mountPointId,
              from: resolved.path,
              to: renamed.path,
            });

            return successResponse({ path: renamed.path, scenarios, warnings });
          },
        });
      } catch (error) {
        const mapped = scenarioErrorResponse(error);
        if (mapped) return mapped;
        logger.error(
          `${logTag} Failed to rename ${owner} scenario`,
          { [logIdKey]: id ?? null, scenarioPath },
          toError(error),
        );
        return serverError(`Failed to rename ${owner} scenario`);
      }
    },
  );

  // ==========================================================================
  // DELETE — delete a scenario file
  // ==========================================================================

  // No actions on DELETE: an `?action=` is the request wrapper's 400, never a deletion.
  const DELETE = createContextParamsHandler<P>(
    async (req: Request, ctx: RequestContext, params) => {
      const { scenarioPath } = params;
      const id: string | undefined = params.id;
      try {
        const includeArchived = readIncludeArchived(req);
        const resolved = resolveScenarioPath(scenarioPath, SCENARIOS_FOLDER);
        if (!resolved.ok) return badRequest(resolved.error);

        const lookup = await loadLocation(id, ctx, true);
        if (!lookup.ok) return lookup.response;
        const { location } = lookup;

        await location.delete(resolved.path);

        const { scenarios, warnings } = await location.list({ includeArchived });

        logger.info(`${logTag} Deleted ${owner} scenario`, {
          [logIdKey]: id ?? null,
          userId: ctx.user.id,
          mountPointId: location.mountPointId,
          relativePath: resolved.path,
        });

        return successResponse({ scenarios, warnings });
      } catch (error) {
        const mapped = scenarioErrorResponse(error);
        if (mapped) return mapped;
        logger.error(
          `${logTag} Failed to delete ${owner} scenario`,
          { [logIdKey]: id ?? null, scenarioPath },
          toError(error),
        );
        return serverError(`Failed to delete ${owner} scenario`);
      }
    },
  );

  return { GET, PUT, POST, DELETE };
}

// ============================================================================
// Collection endpoints — list + create
// ============================================================================

export type ScenarioCollectionRouteConfig = ScenarioRouteConfig;

/**
 * Build the list (GET) and create (POST) bodies for one scope's collection
 * endpoint. The create provisions the store and its `Scenarios/` folder first
 * (`ensure: true`), so a user needn't wait for the next startup heal; the
 * list only reads (#136) — an owner with no store yet, like General in the
 * pre-migration race, lists as empty with `mountPointId: null`. General
 * refuses writes in that window.
 *
 * The bodies are returned bare (`(req, ctx, params)`) so a route can wrap
 * them in action dispatch, as the General collection route does.
 */
export function createScenarioCollectionBodies<P extends Record<string, string>>(
  config: ScenarioCollectionRouteConfig,
) {
  const { scope, ownerLabel, logTag, logIdKey, afterEnsure } = config;
  const owner = ownerLabel.toLowerCase();

  async function ensureLocation(
    ownerId: string | undefined,
    { repos }: RequestContext,
    forWrite: boolean,
  ): Promise<{ ok: true; location: StoreScenarioLocation } | { ok: false; response: ApiResponse }> {
    if (scope !== 'general' && ownerId) {
      const row = scope === 'project'
        ? await repos.projects.findByIdRaw(ownerId)
        : await repos.groups.findByIdRaw(ownerId);
      if (!row) return { ok: false, response: notFound(ownerLabel) };
    }
    // Only a writer provisions (#136); a read probe takes the store as it is.
    const location = await resolveScenarioLocation(scope, ownerId, repos, { ensure: forWrite });
    if (!location) {
      if (!forWrite) {
        logger.debug(`${logTag} No ${owner} store yet; no scenarios`, { [logIdKey]: ownerId ?? null });
        return { ok: false, response: successResponse({ mountPointId: null, scenarios: [], warnings: [] }) };
      }
      if (scope === 'general') {
        return {
          ok: false,
          response: badRequest('Quilltap General mount has not been provisioned yet — restart the server'),
        };
      }
      return { ok: false, response: serverError(`Failed to ensure ${owner} document store`) };
    }
    if (forWrite && afterEnsure) await afterEnsure(location.mountPointId);
    return { ok: true, location };
  }

  const list = async (req: Request, ctx: RequestContext, params: P): Promise<ApiResponse> => {
    const id: string | undefined = params.id;
    try {
      const includeArchived = readIncludeArchived(req);
      const lookup = await ensureLocation(id, ctx, false);
      if (!lookup.ok) return lookup.response;
      const { scenarios, warnings } = await lookup.location.list({ includeArchived });
      return successResponse({ mountPointId: lookup.location.mountPointId, scenarios, warnings });
    } catch (error) {
      const noRoom = storeWriteErrorResponse(error);
      if (noRoom) return noRoom;
      logger.error(
        `${logTag} Failed to list ${owner} scenarios`,
        { [logIdKey]: id ?? null },
        toError(error),
      );
      return serverError(`Failed to list ${owner} scenarios`);
    }
  };

  const create = async (req: Request, ctx: RequestContext, params: P): Promise<ApiResponse> => {
    const id: string | undefined = params.id;
    try {
      const validated = createScenarioSchema.parse(await req.json());
      const lookup = await ensureLocation(id, ctx, true);
      if (!lookup.ok) return lookup.response;
      const { location } = lookup;

      const scenario = await location.create(validated);

      logger.info(`${logTag} Created ${owner} scenario`, {
        [logIdKey]: id ?? null,
        userId: ctx.user.id,
        mountPointId: location.mountPointId,
        relativePath: scenario.path,
        isDefault: validated.isDefault === true,
      });

      // Return the freshly listed scenarios so the client doesn't need a follow-up GET.
      const { scenarios, warnings } = await location.list({ includeArchived: validated.archived === true });
      return created({ mountPointId: location.mountPointId, path: scenario.path, scenarios, warnings });
    } catch (error) {
      const mapped = scenarioErrorResponse(error);
      if (mapped) return mapped;
      logger.error(
        `${logTag} Failed to create ${owner} scenario`,
        { [logIdKey]: id ?? null },
        toError(error),
      );
      return serverError(`Failed to create ${owner} scenario`);
    }
  };

  return { list, create };
}
