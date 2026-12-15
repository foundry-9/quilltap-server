/**
 * A character card's lorebook — the handlers behind
 *
 *   GET  /api/v1/characters/[id]/atlas?action=card-lorebook
 *        `{ lorebook: null | { name, entryCount, toFile } }`: whether the
 *        SillyTavern card the character was imported from carried a
 *        `character_book`, and how many of its entries are not yet in the
 *        character's Atlas tier (so the offer goes away once it is filed).
 *   POST /api/v1/characters/[id]/atlas?action=import-card-lorebook
 *        files that book in the character's own tier through
 *        `importLorebookIntoAtlas`.
 *
 * The book is read from `sillyTavernData`, where card import has always kept
 * the card's original data.
 *
 * Server-only.
 *
 * @module lib/atlas/routes/card-lorebook
 */

import type { NextRequest, NextResponse } from 'next/server';
import type { RequestContext } from '@/lib/api/middleware/context';
import { logger } from '@/lib/logger';
import { notFound, successResponse } from '@/lib/api/responses';
import { importCardLorebookSchema } from '@/lib/api/contract/schemas/item-families';
import { resolveAtlasLocation } from '@/lib/atlas/location';
import { cardLorebookOf, importLorebookIntoAtlas } from '@/lib/atlas/lorebook-import';
import { withAtlasErrors } from '@/lib/atlas/routes/responses';
import { planLorebookImport } from '@/lib/sillytavern/lorebook';

type Params = { id: string };

/** GET `?action=card-lorebook`. */
export async function handleCardLorebookSummary(_req: NextRequest, ctx: RequestContext, params: Params): Promise<NextResponse> {
  const character = await ctx.repos.characters.findById(params.id);
  if (!character) return notFound('Character');
  const book = cardLorebookOf(character);
  if (!book) {
    logger.debug('[Characters Atlas v1] Card carries no lorebook', { characterId: params.id, context: 'atlas' });
    return successResponse({ lorebook: null });
  }
  const location = await resolveAtlasLocation('character', params.id, ctx.repos);
  const existing = location ? (await location.readEntries(true)).map((entry) => entry.name) : [];
  const plan = planLorebookImport(book, { existingNames: existing });
  const summary = { name: book.name, entryCount: book.entries.length, toFile: plan.items.length };
  logger.debug('[Characters Atlas v1] Card lorebook summary', { characterId: params.id, ...summary, context: 'atlas' });
  return successResponse({ lorebook: summary });
}

/** POST `?action=import-card-lorebook`. */
export const handleImportCardLorebook = withAtlasErrors(
  async (req: NextRequest, ctx: RequestContext, params: Params): Promise<NextResponse> => {
    const body = importCardLorebookSchema.parse(await req.json().catch(() => ({})));
    const character = await ctx.repos.characters.findById(params.id);
    if (!character) return notFound('Character');
    const book = cardLorebookOf(character);
    if (!book) return notFound('Card lorebook');
    const location = await resolveAtlasLocation('character', params.id, ctx.repos, { ensure: true });
    if (!location) return notFound('Character');
    const result = await importLorebookIntoAtlas(location, book, { folder: body.folder });
    logger.info('[Characters Atlas v1] Imported card lorebook', {
      characterId: params.id,
      created: result.created,
      skipped: result.skipped.length,
      context: 'atlas',
    });
    return successResponse({ result });
  },
);
