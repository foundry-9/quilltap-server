/**
 * Disguise route factory — one implementation of the Disguise endpoints for
 * all four shelves, each route file a config:
 *
 *   - `/api/v1/characters/[id]/disguises` (+ `/[disguiseId]`) — a character's vault
 *   - `/api/v1/groups/[id]/disguises`     (+ `/[disguiseId]`) — a group's store
 *   - `/api/v1/projects/[id]/disguises`   (+ `/[disguiseId]`) — a project's store
 *   - `/api/v1/disguises`                 (+ `/[disguiseId]`) — Quilltap General
 *
 * Collection: `GET` lists the shelf's disguises (`?includeArchived`),
 * `?action=folders`; the character collection with `reach: true` in its
 * config also answers `GET ?reach=true&projectId=&chatId=` with the wearer's
 * pool (`loadDisguisePool`; a chat's project when only the chat is named).
 * `POST` creates; `?action=duplicate`, `copy-from-character`,
 * `create-folder`, `rename-folder`, `delete-folder`, `move-items`,
 * `copy-items`.
 *
 * Item: `GET` one disguise; `PUT` an edit (`archived` archives, `imageFileId`
 * picks the current portrait); `DELETE` (portraits and the deletion hooks go
 * with it).
 *
 * The config shape, labels, resolver, read probe, `?action=folders`, the
 * folder write actions and the error mapping are the shared item-route
 * preamble (`lib/mount-index/item-folder-routes.ts`). No GET provisions a
 * store.
 *
 * @module lib/disguises/routes/disguise-route-factory
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextParamsHandler, withActionDispatch } from '@/lib/api/middleware';
import type { RequestContext } from '@/lib/api/middleware/context';
import { logger } from '@/lib/logger';
import { badRequest, created, notFound, successResponse } from '@/lib/api/responses';
import { readIncludeArchived } from '@/lib/api/query-params';
import {
  copyDisguiseFromCharacterSchema,
  createDisguiseSchema,
  disguiseFolderPathBodySchema,
  disguiseReachQuerySchema,
  duplicateDisguiseSchema,
  fileDisguisesSchema,
  renameDisguiseFolderSchema,
  updateDisguiseSchema,
  type DisguiseRecord,
  type DisguiseScope,
} from '@/lib/schemas/disguise.types';
import { itemRoutePreamble, type ItemRouteConfig, type ItemRouteKind } from '@/lib/mount-index/item-folder-routes';
import {
  DISGUISES_FOLDER_KIND,
  copyDisguiseFromCharacter,
  copyDisguisesToFolder,
  createDisguise,
  deleteDisguise,
  duplicateDisguise,
  moveDisguisesToFolder,
  updateDisguise,
} from '@/lib/disguises/item-mutations';
import { assertDisguiseImageChoice } from '@/lib/disguises/item-images';
import { resolveDisguiseLocation, type DisguiseLocation } from '@/lib/disguises/location';
import { loadDisguisePool, withOrigin } from '@/lib/disguises/pool';
import { DISGUISE_ITEM_ERRORS } from '@/lib/disguises/routes/responses';
import { registerDisguiseDeletionHook } from '@/lib/disguises/item-mutations';
import { deleteHeldMailForDisguises, discardHeldMail, findHeldMail } from '@/lib/post-office/held-mail';
import { z } from 'zod';

const discardHeldMailSchema = z.object({ ids: z.union([z.literal('all'), z.array(z.string().min(1)).max(500)]) }).strict();

// Deleting a disguise deletes the letters held for it (D70). Registered where
// the deleting routes live, so it is in place before any delete runs.
registerDisguiseDeletionHook(deleteHeldMailForDisguises);

type Params = Record<string, string>;

/** A Disguise route file's config: the shared item-route shape, plus the pool query on a character's collection. */
export type DisguiseRouteConfig<P extends Params> = ItemRouteConfig<P, DisguiseScope> & {
  /** Answer `GET ?reach=true` with the wearer's pool. The character collection only. */
  reach?: boolean;
};

const DISGUISE_ROUTE_KIND: ItemRouteKind<DisguiseLocation> = {
  folderKind: DISGUISES_FOLDER_KIND,
  itemLabels: {
    character: 'Disguise',
    group: 'Group disguise',
    project: 'Project disguise',
    general: 'General disguise',
  },
  resolve: resolveDisguiseLocation,
  errors: DISGUISE_ITEM_ERRORS,
  folderSchemas: { path: disguiseFolderPathBodySchema, rename: renameDisguiseFolderSchema },
};

// ============================================================================
// Collection
// ============================================================================

export function createDisguiseCollectionHandlers<P extends Params>(config: DisguiseRouteConfig<P>) {
  const { logTag, logIdKey } = config;
  const preamble = itemRoutePreamble(DISGUISE_ROUTE_KIND, config);
  const { labels, resolveLocation, probe, withErrors, folderActions } = preamble;

  /** `GET ?reach=true&projectId=&chatId=`: what this character can be given. */
  async function handleReach(req: NextRequest, ctx: RequestContext, params: P) {
    const url = new URL(req.url);
    const parsed = disguiseReachQuerySchema.safeParse({
      reach: url.searchParams.get('reach') ?? undefined,
      projectId: url.searchParams.get('projectId') || undefined,
      chatId: url.searchParams.get('chatId') || undefined,
    });
    if (!parsed.success) return badRequest('reach takes `true`, and optionally a projectId and a chatId');
    const characterId = config.paramsToId(params);
    if (!characterId) return notFound(labels.owner);
    const character = await ctx.repos.characters.findByIdRaw(characterId);
    if (!character || (character.userId && character.userId !== ctx.user.id)) return notFound(labels.owner);

    let projectId = parsed.data.projectId ?? null;
    if (!projectId && parsed.data.chatId) {
      const chat = await ctx.repos.chats.findById(parsed.data.chatId);
      if (!chat) return notFound('Chat');
      projectId = chat.projectId ?? null;
    }
    const pool = await loadDisguisePool(characterId, { projectId, repos: ctx.repos });
    logger.debug(`${logTag} Listed the disguises a character can be given`, {
      [logIdKey]: characterId,
      projectId,
      chatId: parsed.data.chatId ?? null,
      count: pool.disguises.length,
      unread: pool.unread.length,
      context: 'disguises',
    });
    return successResponse({ characterId, projectId, disguises: pool.disguises, unread: pool.unread });
  }

  async function handleList(req: NextRequest, ctx: RequestContext, params: P) {
    if (config.reach && new URL(req.url).searchParams.has('reach')) return handleReach(req, ctx, params);
    const probed = await probe(ctx, params);
    if (!probed.ok) return probed.response;
    const location = probed.location;
    if (!location) return successResponse({ mountPointId: null, disguises: [] });
    const includeArchived = readIncludeArchived(req);
    const disguises = (await location.readDisguises(includeArchived)).map((record) => withOrigin(location, record));
    logger.debug(`${logTag} Listed disguises`, {
      [logIdKey]: location.id,
      mountPointId: location.mountPointId,
      count: disguises.length,
      includeArchived,
      context: 'disguises',
    });
    return successResponse({ mountPointId: location.mountPointId, disguises });
  }

  async function handleCreate(req: NextRequest, ctx: RequestContext, params: P) {
    // Parse before resolving: an invalid body must never provision a store.
    const body = createDisguiseSchema.parse(await req.json());
    const resolved = await resolveLocation(ctx, params, true);
    if (!resolved.ok) return resolved.response;
    const { location } = resolved;
    const record = await createDisguise(location, body);
    logger.info(`${logTag} Created disguise`, {
      [logIdKey]: location.id,
      userId: ctx.user.id,
      mountPointId: location.mountPointId,
      disguiseId: record.id,
      context: 'disguises',
    });
    return created({ disguise: withOrigin(location, record) });
  }

  async function handleCopyFromCharacter(req: NextRequest, ctx: RequestContext, params: P) {
    const body = copyDisguiseFromCharacterSchema.parse(await req.json());
    const source = await ctx.repos.characters.findByIdRaw(body.characterId);
    if (!source || (source.userId && source.userId !== ctx.user.id)) return notFound('Character');
    const resolved = await resolveLocation(ctx, params, true);
    if (!resolved.ok) return resolved.response;
    const { location } = resolved;
    const record = await copyDisguiseFromCharacter(ctx.repos, location, {
      characterId: body.characterId,
      userId: ctx.user.id,
      name: body.name,
      folder: body.folder,
    });
    if (!record) return notFound('Character');
    logger.info(`${logTag} Copied a disguise from a character`, {
      [logIdKey]: location.id,
      userId: ctx.user.id,
      characterId: body.characterId,
      disguiseId: record.id,
      context: 'disguises',
    });
    return created({ disguise: withOrigin(location, record) });
  }

  async function handleFileDisguises(action: 'move' | 'copy', req: NextRequest, ctx: RequestContext, params: P) {
    const body = fileDisguisesSchema.parse(await req.json());
    const resolved = await resolveLocation(ctx, params, false);
    if (!resolved.ok) return resolved.response;
    const { location } = resolved;
    const records = action === 'move'
      ? await moveDisguisesToFolder(location, body.disguiseIds, body.folder)
      : await copyDisguisesToFolder(location, body.disguiseIds, body.folder);
    logger.info(`${logTag} ${action === 'move' ? 'Moved' : 'Copied'} disguises to folder`, {
      [logIdKey]: location.id,
      userId: ctx.user.id,
      folder: body.folder,
      count: records.length,
      context: 'disguises',
    });
    return successResponse({ disguises: records.map((record) => withOrigin(location, record)) });
  }

  async function handleDuplicate(req: NextRequest, ctx: RequestContext, params: P) {
    const body = duplicateDisguiseSchema.parse(await req.json());
    const resolved = await resolveLocation(ctx, params, false);
    if (!resolved.ok) return resolved.response;
    const { location } = resolved;
    const current = await location.findDisguise(body.disguiseId);
    if (!current) return notFound(labels.item);
    const record = await duplicateDisguise(location, current);
    logger.info(`${logTag} Duplicated disguise`, { [logIdKey]: location.id, disguiseId: current.id, copyId: record.id, context: 'disguises' });
    return created({ disguise: withOrigin(location, record) });
  }

  const GET = createContextParamsHandler<P>(
    withActionDispatch<P>({ folders: preamble.getFolders, ...config.extraGetActions }, handleList),
  );

  const POST = createContextParamsHandler<P>(
    withActionDispatch<P>(
      {
        ...folderActions,
        'move-items': withErrors((req: NextRequest, ctx: RequestContext, params: P) => handleFileDisguises('move', req, ctx, params)),
        'copy-items': withErrors((req: NextRequest, ctx: RequestContext, params: P) => handleFileDisguises('copy', req, ctx, params)),
        duplicate: withErrors(handleDuplicate),
        'copy-from-character': withErrors(handleCopyFromCharacter),
        ...config.extraPostActions,
      },
      withErrors(handleCreate),
    ),
  );

  return { GET, POST };
}

// ============================================================================
// Item
// ============================================================================

export function createDisguiseItemHandlers<P extends Params & { disguiseId: string }>(config: DisguiseRouteConfig<P>) {
  const { logTag, logIdKey } = config;
  const { labels, resolveLocation, withErrors } = itemRoutePreamble(DISGUISE_ROUTE_KIND, config);

  async function findRecord(
    ctx: RequestContext,
    params: P,
  ): Promise<{ ok: true; location: DisguiseLocation; record: DisguiseRecord } | { ok: false; response: NextResponse }> {
    const resolved = await resolveLocation(ctx, params, false);
    if (!resolved.ok) return resolved;
    const record = await resolved.location.findDisguise(params.disguiseId);
    if (!record) return { ok: false, response: notFound(labels.item) };
    return { ok: true, location: resolved.location, record };
  }

  // The letters waiting for this disguise (held mail).
  async function handleHeldMail(_req: NextRequest, ctx: RequestContext, params: P) {
    const found = await findRecord(ctx, params);
    if (!found.ok) return found.response;
    const letters = await findHeldMail(found.record.id);
    logger.debug(`${logTag} Read held mail`, { disguiseId: found.record.id, letters: letters.length, context: 'disguises' });
    return successResponse({
      letters: letters.map((l) => ({ id: l.id, fromName: l.fromName, sentAt: l.sentAt, body: l.body })),
    });
  }

  async function handleDiscardHeldMail(req: NextRequest, ctx: RequestContext, params: P) {
    const found = await findRecord(ctx, params);
    if (!found.ok) return found.response;
    const body = discardHeldMailSchema.parse(await req.json());
    const discarded = await discardHeldMail(found.record.id, body.ids);
    logger.info(`${logTag} Discarded held mail`, { disguiseId: found.record.id, discarded, context: 'disguises' });
    return successResponse({ discarded });
  }

  const GET = createContextParamsHandler<P>(
    withActionDispatch<P>({ 'held-mail': handleHeldMail }, async (_req: NextRequest, ctx: RequestContext, params: P) => {
      const found = await findRecord(ctx, params);
      if (!found.ok) return found.response;
      logger.debug(`${logTag} Read disguise`, { [logIdKey]: found.location.id, disguiseId: found.record.id, context: 'disguises' });
      return successResponse({ disguise: withOrigin(found.location, found.record) });
    }),
  );

  const PUT = createContextParamsHandler<P>(
    withActionDispatch<P>({}, withErrors(async (req: NextRequest, ctx: RequestContext, params: P) => {
      const found = await findRecord(ctx, params);
      if (!found.ok) return found.response;
      const body = updateDisguiseSchema.parse(await req.json());
      if (body.imageFileId !== undefined) await assertDisguiseImageChoice(ctx.repos, found.record.id, body.imageFileId);
      const record = await updateDisguise(found.location, found.record, body);
      if (!record) return notFound(labels.item);
      logger.info(`${logTag} Updated disguise`, {
        [logIdKey]: found.location.id,
        userId: ctx.user.id,
        disguiseId: found.record.id,
        context: 'disguises',
      });
      return successResponse({ disguise: withOrigin(found.location, record) });
    })),
  );

  const DELETE = createContextParamsHandler<P>(
    withActionDispatch<P>({}, withErrors(async (_req: NextRequest, ctx: RequestContext, params: P) => {
      const found = await findRecord(ctx, params);
      if (!found.ok) return found.response;
      const result = await deleteDisguise(ctx.repos, found.location, found.record);
      if (!result.deleted) return notFound(labels.item);
      logger.info(`${logTag} Deleted disguise`, {
        [logIdKey]: found.location.id,
        userId: ctx.user.id,
        disguiseId: found.record.id,
        context: 'disguises',
      });
      return successResponse({ success: true });
    })),
  );

  const POST = createContextParamsHandler<P>(
    withActionDispatch<P>({ 'discard-held-mail': withErrors(handleDiscardHeldMail) }),
  );

  return { GET, PUT, DELETE, POST };
}
