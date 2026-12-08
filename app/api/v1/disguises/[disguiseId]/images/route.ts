/**
 * Disguise Portraits API v1 — the shared item images route
 * (`createItemImagesRoute`, `lib/mount-index/item-images-route.ts`); this
 * file is the Disguises' adapter. One route for every shelf; the container
 * rides in the query.
 *
 * GET  /api/v1/disguises/[disguiseId]/images?scope=<scope>&id=<containerId>
 *   → { current, images: [{ fileId, url, thumbnailUrl, source, createdAt, prompt?, model? }] }
 * POST …?action=generate      body { imageProfileId? } → { image, current, prompt, profile, rerouted, trail }
 * POST …?action=upload        multipart `file` (+ `kind`)  → { image, current }
 * POST …?action=set-current   body { fileId }          → { current }
 * POST …?action=delete-image  body { fileId }          → { current }
 * GET  …?action=save-targets                           → { albums }
 * POST …?action=save-to-store body { fileId, mountPointId, caption? }
 *
 * A write against an archived character's disguise answers 409. A generated
 * portrait is drawn from the disguise's own physical description.
 */

import { toWardrobeImageSummary } from '@/lib/wardrobe/item-images';
import {
  addDisguiseImage,
  deleteDisguiseImage,
  listDisguiseImageSummaries,
  resolveDisguiseHome,
  setCurrentDisguiseImage,
  type DisguiseHome,
} from '@/lib/disguises/item-images';
import {
  DisguiseImageGenerationError,
  NoDisguiseImageProfileError,
  generateDisguiseImage,
} from '@/lib/disguises/item-image-generation';
import { disguiseErrorResponse } from '@/lib/disguises/routes/responses';
import type { NextRequest } from 'next/server';
import { createItemImagesRoute } from '@/lib/mount-index/item-images-route';
import { API } from '@/lib/api/contract';

const route = createItemImagesRoute<DisguiseHome>({
  contract: API['/api/v1/disguises/[disguiseId]/images'],
  logTag: '[Disguise Images v1]',
  context: 'disguises',
  messages: {
    itemNotFound: 'Disguise',
    foreignPicture: 'That portrait does not belong to this disguise',
    invalidJson: 'Request body is not valid JSON',
    refusedSubject: 'this disguise',
  },
  resolveHome: resolveDisguiseHome,
  listImages: (repos, home) => listDisguiseImageSummaries(repos, home.record.id),
  captionOf: (home) => home.record.name,
  summarize: toWardrobeImageSummary,
  generate: async (repos, { userId, home, imageProfileId }) => {
    const { fileId, prompt, profile, rerouted, trail } = await generateDisguiseImage(repos, { userId, home, imageProfileId });
    return { fileId, extras: { prompt, profile, rerouted, trail } };
  },
  noProfileError: NoDisguiseImageProfileError,
  generationError: DisguiseImageGenerationError,
  addImage: addDisguiseImage,
  setCurrent: setCurrentDisguiseImage,
  deleteImage: deleteDisguiseImage,
  errorResponse: (error) => disguiseErrorResponse(error),
});

/**
 * The shared route reads its item from an `itemId` param; this folder names
 * it `[disguiseId]` (beside the item route), so the param is renamed here.
 */
type DisguiseParams = { params: Promise<{ disguiseId: string }> };
const asItem = ({ params }: DisguiseParams) => ({ params: params.then(({ disguiseId }) => ({ itemId: disguiseId })) });

export const GET = (req: NextRequest, ctx: DisguiseParams) => route.GET(req, asItem(ctx));
export const POST = (req: NextRequest, ctx: DisguiseParams) => route.POST(req, asItem(ctx));
