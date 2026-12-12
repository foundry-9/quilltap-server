/**
 * Inventory route factory — one implementation of the Inventory endpoints for
 * all four tiers, each route file a config:
 *
 *   - `/api/v1/characters/[id]/inventory` (+ `/[itemId]`) — a character's vault
 *   - `/api/v1/groups/[id]/inventory`     (+ `/[itemId]`) — a group's store
 *   - `/api/v1/projects/[id]/inventory`   (+ `/[itemId]`) — a project's store
 *   - `/api/v1/inventory`                 (+ `/[itemId]`) — Quilltap General
 *
 * Collection: `GET` lists the tier's objects resolved (`?includeArchived`;
 * the character tier's `?shared=true` lists the whole reachable pool, each
 * object tagged with its tier), `?action=folders`, `?action=archetypes` (the
 * archetypes reachable from this tier, for the instantiate picker; a
 * character takes `?projectId=` / `?chatId=` for the project tier). `POST`
 * creates; `?action=instantiate`, `duplicate`, `create-folder`,
 * `rename-folder`, `delete-folder`, `move-items`, `copy-items`.
 *
 * Item: `GET` one resolved object, `?action=dependents`; `PUT` an edit
 * (`archived` archives), `?action=clear-override`, `?action=detach`;
 * `DELETE` (`?force=true` bakes an archetype's instances first).
 *
 * The config shape, the per-tier labels, the resolver, the read probe,
 * `?action=folders` and the error mapping are the shared item-route preamble
 * (`lib/mount-index/item-folder-routes.ts`), which the wardrobe's factory
 * uses too. Every writing handler is wrapped in the preamble's `withErrors`,
 * so a refusal answers through the Inventory's mapping (a `409` with its
 * `code`, or a `400`); an archived character's vault answers `409`. No GET
 * provisions a store.
 *
 * @module lib/inventory/routes/inventory-route-factory
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextParamsHandler, withActionDispatch } from '@/lib/api/middleware';
import type { RequestContext } from '@/lib/api/middleware/context';
import { logger } from '@/lib/logger';
import { created, notFound, successResponse } from '@/lib/api/responses';
import { readIncludeArchived } from '@/lib/api/query-params';
import {
  clearInventoryOverrideSchema,
  createInventorySchema,
  duplicateInventorySchema,
  fileInventoryItemsSchema,
  instantiateInventorySchema,
  inventoryFolderPathBodySchema,
  renameInventoryFolderSchema,
  updateInventorySchema,
  type InventoryRecord,
  type InventoryScope,
  type ResolvedInventoryItem,
} from '@/lib/schemas/inventory.types';
import { findDependents } from '@/lib/inventory/dependents';
import { dropCarriedByEveryone } from '@/lib/inventory/equip';
import {
  itemRoutePreamble,
  type ItemCollectionRouteConfig,
  type ItemRouteActionHandler,
  type ItemRouteConfig,
  type ItemRouteKind,
} from '@/lib/mount-index/item-folder-routes';
import type { InventoryCollectionRoute, InventoryItemRoute } from '@/lib/api/contract/families/inventory';
import { assertInventoryImageChoice } from '@/lib/inventory/item-images';
import {
  clearOverrides,
  copyInventoryItemsToFolder,
  duplicateInventoryItem,
  createInventoryItem,
  deleteInventoryItem,
  detach,
  instantiate,
  moveInventoryItemsToFolder,
  INVENTORY_FOLDER_KIND,
  updateInventoryItem,
} from '@/lib/inventory/item-mutations';
import { resolveInventoryLocation, type InventoryLocation } from '@/lib/inventory/location';
import { loadInventoryPool, loadPoolForLocation, type InventoryPool } from '@/lib/inventory/pool';
import { INVENTORY_ITEM_ERRORS } from '@/lib/inventory/routes/responses';

type Params = Record<string, string>;

/** An Inventory collection route's config: the shared item-route shape and its registry entry, built by `inventoryCollectionRoute`. */
export type InventoryCollectionRouteConfig<P extends Params, G extends string, Po extends string> = ItemCollectionRouteConfig<
  P,
  InventoryScope,
  InventoryCollectionRoute<G, Po>,
  G,
  Po
>;

/** An Inventory item route's config: the shared item-route shape and its registry entry. */
export type InventoryItemRouteConfig<P extends Params> = ItemRouteConfig<P, InventoryScope> & { contract: InventoryItemRoute };

/** What the shared preamble needs to know about the Inventory. */
const INVENTORY_ROUTE_KIND: ItemRouteKind<InventoryLocation> = {
  folderKind: INVENTORY_FOLDER_KIND,
  itemLabels: {
    character: 'Inventory object',
    group: 'Group inventory object',
    project: 'Project inventory object',
    general: 'General inventory object',
  },
  resolve: resolveInventoryLocation,
  errors: INVENTORY_ITEM_ERRORS,
  folderSchemas: { path: inventoryFolderPathBodySchema, rename: renameInventoryFolderSchema },
};

/** The project context a character's request names, for the project tier. */
function projectContextOf(req: NextRequest): { projectId: string | null; chatId: string | null } {
  const params = new URL(req.url).searchParams;
  return { projectId: params.get('projectId'), chatId: params.get('chatId') };
}

/** Resolve one record for the wire: its archetype filled in, its tier tagged. */
function serialize(pool: InventoryPool, location: InventoryLocation, record: InventoryRecord): ResolvedInventoryItem {
  return pool.resolve({ ...record, origin: location.origin, mountPointId: location.mountPointId });
}

// ============================================================================
// Collection
// ============================================================================

export function createInventoryCollectionHandlers<
  P extends Params = Record<string, never>,
  G extends string = never,
  Po extends string = never,
>(config: InventoryCollectionRouteConfig<P, G, Po>) {
  const { scope, logTag, logIdKey } = config;
  const preamble = itemRoutePreamble(INVENTORY_ROUTE_KIND, config);
  // A read probe never provisions a store: a tier with no store has nothing yet.
  const { labels, resolveLocation, probe, withErrors: withInventoryErrors, folderActions } = preamble;

  async function handleList(req: NextRequest, ctx: RequestContext, params: P) {
    const probed = await probe(ctx, params);
    if (!probed.ok) return probed.response;
    const found = probed.location;
    if (!found) return successResponse({ mountPointId: null, items: [] });
    const location = found;
    const includeArchived = readIncludeArchived(req);
    const shared = scope === 'character' && new URL(req.url).searchParams.get('shared') === 'true';

    let items: ResolvedInventoryItem[];
    if (shared) {
      const pool = await loadInventoryPool(ctx.repos, { characterId: location.characterId as string, ...projectContextOf(req) });
      items = includeArchived ? Array.from(pool.byId.values()).map((r) => pool.resolve(r)) : pool.resolved();
    } else {
      const pool = await loadPoolForLocation(ctx.repos, location);
      items = (await location.readItems(includeArchived)).map((record) => serialize(pool, location, record));
    }
    logger.debug(`${logTag} Listed inventory`, {
      [logIdKey]: location.id,
      mountPointId: location.mountPointId,
      count: items.length,
      shared,
      includeArchived,
      context: 'inventory',
    });
    return successResponse({ mountPointId: location.mountPointId, items });
  }

  const handleGetFolders = preamble.getFolders;

  async function handleGetArchetypes(req: NextRequest, ctx: RequestContext, params: P) {
    const probed = await probe(ctx, params);
    if (!probed.ok) return probed.response;
    const found = probed.location;
    if (!found) return successResponse({ items: [] });
    const pool = await loadPoolForLocation(ctx.repos, found, projectContextOf(req));
    const items = pool.resolved().filter((item) => item.isArchetype);
    logger.debug(`${logTag} Listed reachable archetypes`, { [logIdKey]: found.id, count: items.length, context: 'inventory' });
    return successResponse({ items });
  }

  async function handleCreate(req: NextRequest, ctx: RequestContext, params: P) {
    // Parse before resolving: an invalid body must never provision a store.
    const body = createInventorySchema.parse(await req.json());
    const resolved = await resolveLocation(ctx, params, true);
    if (!resolved.ok) return resolved.response;
    const { location } = resolved;
    const pool = body.kind === 'kit' ? await loadPoolForLocation(ctx.repos, location, projectContextOf(req)) : undefined;
    const record = await createInventoryItem(ctx.repos, location, body, { pool });
    logger.info(`${logTag} Created inventory object`, {
      [logIdKey]: location.id,
      userId: ctx.user.id,
      mountPointId: location.mountPointId,
      itemId: record.id,
      kind: record.kind,
      context: 'inventory',
    });
    return created({ item: serialize(pool ?? (await loadPoolForLocation(ctx.repos, location)), location, record) });
  }

  async function handleInstantiate(req: NextRequest, ctx: RequestContext, params: P) {
    const body = instantiateInventorySchema.parse(await req.json());
    const resolved = await resolveLocation(ctx, params, true);
    if (!resolved.ok) return resolved.response;
    const { location } = resolved;
    const pool = await loadPoolForLocation(ctx.repos, location, {
      projectId: body.projectId ?? null,
      chatId: body.chatId ?? null,
    });
    const { record, item } = await instantiate(ctx.repos, location, body.archetypeId, {
      folder: body.folder,
      overrides: body.overrides,
      pool,
    });
    logger.info(`${logTag} Instantiated archetype`, {
      [logIdKey]: location.id,
      userId: ctx.user.id,
      itemId: record.id,
      archetypeId: body.archetypeId,
      context: 'inventory',
    });
    return created({ item: { ...item, origin: location.origin } });
  }

  async function handleFileItems(action: 'move' | 'copy', req: NextRequest, ctx: RequestContext, params: P) {
    const body = fileInventoryItemsSchema.parse(await req.json());
    const resolved = await resolveLocation(ctx, params, false);
    if (!resolved.ok) return resolved.response;
    const { location } = resolved;
    const records = action === 'move'
      ? await moveInventoryItemsToFolder(location, body.itemIds, body.folder)
      : await copyInventoryItemsToFolder(ctx.repos, location, body.itemIds, body.folder);
    const pool = await loadPoolForLocation(ctx.repos, location);
    logger.info(`${logTag} ${action === 'move' ? 'Moved' : 'Copied'} inventory objects to folder`, {
      [logIdKey]: location.id,
      userId: ctx.user.id,
      folder: body.folder,
      count: records.length,
      context: 'inventory',
    });
    return successResponse({ items: records.map((record) => serialize(pool, location, record)) });
  }

  /** `{ itemId }`: a copy beside the original, titled "(copy)"; refused when not copyable. */
  async function handleDuplicate(req: NextRequest, ctx: RequestContext, params: P) {
    const body = duplicateInventorySchema.parse(await req.json());
    const resolved = await resolveLocation(ctx, params, false);
    if (!resolved.ok) return resolved.response;
    const { location } = resolved;
    const current = await location.findItem(body.itemId);
    if (!current) return notFound(labels.item);
    const record = await duplicateInventoryItem(ctx.repos, location, current);
    logger.info(`${logTag} Duplicated inventory object`, { [logIdKey]: location.id, itemId: current.id, copyId: record.id, context: 'inventory' });
    return created({ item: serialize(await loadPoolForLocation(ctx.repos, location), location, record) });
  }

  const extraGet = (config.extraGetActions ?? {}) as Record<G, ItemRouteActionHandler<P>>;
  const extraPost = (config.extraPostActions ?? {}) as Record<Po, ItemRouteActionHandler<P>>;

  const GET = createContextParamsHandler<P>(
    withActionDispatch(config.contract.GET, { folders: handleGetFolders, archetypes: handleGetArchetypes, ...extraGet }, handleList),
  );

  const POST = createContextParamsHandler<P>(
    withActionDispatch(
      config.contract.POST,
      {
        instantiate: withInventoryErrors(handleInstantiate),
        ...folderActions,
        'move-items': withInventoryErrors((req: NextRequest, ctx: RequestContext, params: P) => handleFileItems('move', req, ctx, params)),
        'copy-items': withInventoryErrors((req: NextRequest, ctx: RequestContext, params: P) => handleFileItems('copy', req, ctx, params)),
        duplicate: withInventoryErrors(handleDuplicate),
        ...extraPost,
      },
      withInventoryErrors(handleCreate),
    ),
  );

  return { GET, POST };
}

// ============================================================================
// Item
// ============================================================================

export function createInventoryItemHandlers<P extends Params & { itemId: string }>(config: InventoryItemRouteConfig<P>) {
  const { logTag, logIdKey } = config;
  const { labels, resolveLocation, withErrors: withInventoryErrors } = itemRoutePreamble(INVENTORY_ROUTE_KIND, config);

  async function findRecord(
    ctx: RequestContext,
    params: P,
  ): Promise<{ ok: true; location: InventoryLocation; record: InventoryRecord } | { ok: false; response: NextResponse }> {
    const resolved = await resolveLocation(ctx, params, false);
    if (!resolved.ok) return resolved;
    const record = await resolved.location.findItem(params.itemId);
    if (!record) return { ok: false, response: notFound(labels.item) };
    return { ok: true, location: resolved.location, record };
  }

  async function respondWith(ctx: RequestContext, location: InventoryLocation, record: InventoryRecord | null) {
    if (!record) return notFound(labels.item);
    const pool = await loadPoolForLocation(ctx.repos, location);
    return successResponse({ item: serialize(pool, location, record) });
  }

  async function handleGetOne(_req: NextRequest, ctx: RequestContext, params: P) {
    const found = await findRecord(ctx, params);
    if (!found.ok) return found.response;
    return respondWith(ctx, found.location, found.record);
  }

  async function handleGetDependents(_req: NextRequest, ctx: RequestContext, params: P) {
    const found = await findRecord(ctx, params);
    if (!found.ok) return found.response;
    const dependents = found.record.isArchetype ? await findDependents(found.record.id) : [];
    logger.debug(`${logTag} Listed archetype dependents`, {
      [logIdKey]: found.location.id,
      itemId: found.record.id,
      count: dependents.length,
      context: 'inventory',
    });
    return successResponse({ dependents });
  }

  async function handleUpdate(req: NextRequest, ctx: RequestContext, params: P) {
    const found = await findRecord(ctx, params);
    if (!found.ok) return found.response;
    const body = updateInventorySchema.parse(await req.json());
    if (body.imageFileId !== undefined) await assertInventoryImageChoice(ctx.repos, found.record.id, body.imageFileId, found.record.imageFileId ?? null);
    const record = await updateInventoryItem(ctx.repos, found.location, found.record, body, projectContextOf(req));
    // An archive puts the object away for everyone who carries it, as the
    // inventory_archive tool does for its character: left in a carried set, a
    // later restore would quietly re-equip it. (A move between tiers keeps
    // the id carried on purpose; this is the archive alone.)
    if (body.archived === true && !found.record.archivedAt && record?.archivedAt) {
      const dropped = await dropCarriedByEveryone(ctx.repos, found.record.id);
      logger.debug(`${logTag} Archived object dropped from carried sets`, {
        itemId: found.record.id,
        dropped,
        context: 'inventory',
      });
    }
    logger.info(`${logTag} Updated inventory object`, {
      [logIdKey]: found.location.id,
      userId: ctx.user.id,
      itemId: found.record.id,
      context: 'inventory',
    });
    return respondWith(ctx, found.location, record);
  }

  async function handleClearOverride(req: NextRequest, ctx: RequestContext, params: P) {
    const found = await findRecord(ctx, params);
    if (!found.ok) return found.response;
    const body = clearInventoryOverrideSchema.parse(await req.json());
    return respondWith(ctx, found.location, await clearOverrides(found.location, found.record, body.fields));
  }

  async function handleDetach(_req: NextRequest, ctx: RequestContext, params: P) {
    const found = await findRecord(ctx, params);
    if (!found.ok) return found.response;
    const record = await detach(ctx.repos, found.location, found.record);
    logger.info(`${logTag} Detached instance`, { [logIdKey]: found.location.id, itemId: found.record.id, context: 'inventory' });
    return respondWith(ctx, found.location, record);
  }

  const GET = createContextParamsHandler<P>(withActionDispatch(config.contract.GET, { dependents: handleGetDependents }, handleGetOne));

  const PUT = createContextParamsHandler<P>(
    withActionDispatch(
      config.contract.PUT,
      { 'clear-override': withInventoryErrors(handleClearOverride), detach: withInventoryErrors(handleDetach) },
      withInventoryErrors(handleUpdate),
    ),
  );

  // No actions on DELETE: an `?action=` is the request wrapper's 400, never a deletion.
  const DELETE = createContextParamsHandler<P>(withInventoryErrors(async (req: NextRequest, ctx: RequestContext, params: P) => {
    const found = await findRecord(ctx, params);
    if (!found.ok) return found.response;
    const force = new URL(req.url).searchParams.get('force') === 'true';
    const result = await deleteInventoryItem(ctx.repos, found.location, found.record, { force });
    if (!result.deleted) return notFound(labels.item);
    logger.info(`${logTag} Deleted inventory object`, {
      [logIdKey]: found.location.id,
      userId: ctx.user.id,
      itemId: found.record.id,
      force,
      detached: result.detached,
      context: 'inventory',
    });
    return successResponse({ success: true, detached: result.detached });
  }));

  return { GET, PUT, DELETE };
}
