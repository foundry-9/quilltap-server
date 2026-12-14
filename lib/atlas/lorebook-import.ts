/**
 * SillyTavern lorebooks in and out of the Atlas — the one place a lorebook
 * becomes Atlas entries, and an Atlas tier becomes a World Info file.
 *
 *   - {@link importLorebookIntoAtlas}: a parsed lorebook (`lib/sillytavern/lorebook.ts`)
 *     mapped by `planLorebookImport` and filed in one tier through
 *     `createAtlasEntries` (one write; the name rule held per entry). Names
 *     already in the tier, live or archived, are skipped, so importing a book
 *     twice adds nothing the second time. A disabled entry is filed archived,
 *     and a `constant` one always on.
 *   - {@link cardLorebookOf}: the `character_book` a character's imported card
 *     carried, kept in `sillyTavernData` since card import.
 *   - {@link exportAtlasLorebook}: a tier's entries (optionally one folder and
 *     those under it) as a World Info file.
 *   - {@link characterCardAtlasEntries}: the entries a character's exported
 *     card writes into its `character_book` — the character's own vault tier,
 *     archived included.
 *
 * Server-only.
 *
 * @module lib/atlas/lorebook-import
 */

import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { AtlasRecord } from '@/lib/schemas/atlas.types';
import { resolveAtlasLocation, type AtlasLocation } from '@/lib/atlas/location';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { createAtlasEntries } from '@/lib/atlas/item-mutations';
import { AtlasNameTakenError } from '@/lib/atlas/errors';
import { normalizeAtlasFolderPathOrRoot } from '@/lib/atlas/folders';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
import { compareTitles } from '@/lib/utils/title-sort';
import {
  buildWorldInfoFromAtlas,
  lorebookFolderName,
  parseLorebook,
  planLorebookImport,
  type LorebookImportResult,
  type LorebookSkip,
  type ParsedLorebook,
  type WorldInfoFile,
} from '@/lib/sillytavern/lorebook';

/** What an import filed, and what it left out. */
export type AtlasLorebookImportResult = LorebookImportResult;

export interface ImportLorebookOptions {
  /** The book's name when it carries none (a World Info file's file name). */
  bookName?: string | null;
  /** Where to file the entries; absent: a folder named after the book; `''`: the top level. */
  folder?: string | null;
}

/** File a parsed lorebook's entries in one Atlas tier. */
export async function importLorebookIntoAtlas(
  location: AtlasLocation,
  book: ParsedLorebook,
  opts: ImportLorebookOptions = {},
): Promise<AtlasLorebookImportResult> {
  const meta = { scope: location.scope, mountPointId: location.mountPointId, format: book.format, context: 'atlas' };
  const existing = await location.readEntries(true);
  const plan = planLorebookImport(book, { existingNames: existing.map((entry) => entry.name) });
  const folder =
    opts.folder !== undefined && opts.folder !== null
      ? await location.resolveFolder(opts.folder)
      : await location.resolveFolder(lorebookFolderName(book.name ?? opts.bookName));
  logger.debug('[AtlasLorebook] Planned import', {
    ...meta,
    entries: book.entries.length,
    toCreate: plan.items.length,
    skipped: plan.skipped.length,
    folder,
  });

  const result = await createAtlasEntries(
    location,
    plan.items.map((item) => ({
      body: {
        name: item.name,
        aliases: item.aliases,
        alwaysOn: item.alwaysOn,
        knowledge: item.knowledge,
        graphicPrompt: null,
        emoji: null,
        svg: null,
        metadata: item.metadata,
        folder,
      },
      archived: item.archived,
    })),
  );

  const skipped = [...plan.skipped];
  for (const { index, error } of result.refused) {
    const item = plan.items[index];
    if (error instanceof AtlasNameTakenError) {
      skipped.push({ sourceId: item.sourceId, label: item.name, reason: 'name-taken' });
    } else {
      logger.warn('[AtlasLorebook] An entry was refused', { ...meta, name: item.name, error: getErrorMessage(error) });
      skipped.push({ sourceId: item.sourceId, label: item.name, reason: 'no-name' });
    }
  }

  const outcome: AtlasLorebookImportResult = {
    folder,
    created: result.created.length,
    archived: result.created.filter((record) => !!record.archivedAt).length,
    alwaysOn: result.created.filter((record) => record.alwaysOn).length,
    names: result.created.map((record) => record.name),
    skipped,
    losses: plan.losses,
  };
  logger.info('[AtlasLorebook] Imported lorebook', {
    ...meta,
    folder,
    created: outcome.created,
    archived: outcome.archived,
    alwaysOn: outcome.alwaysOn,
    skipped: skipped.length,
    losses: plan.losses,
  });
  return outcome;
}

/** The lorebook a character's imported card carried, or null when it carried none (or an empty one). */
export function cardLorebookOf(character: { name: string; sillyTavernData?: unknown }): ParsedLorebook | null {
  const data = character.sillyTavernData;
  if (!data || typeof data !== 'object' || !('character_book' in data)) return null;
  try {
    const book = parseLorebook(data);
    if (book.entries.length === 0) return null;
    return { ...book, name: book.name ?? character.name };
  } catch (error) {
    logger.debug('[AtlasLorebook] Stored card data holds no readable lorebook', {
      characterName: character.name,
      error: getErrorMessage(error),
      context: 'atlas',
    });
    return null;
  }
}

/** True when `record` is in `folder` or a folder under it (`''`: everything). */
function inFolder(record: AtlasRecord, folder: string): boolean {
  if (!folder) return true;
  const own = foldStorePath(record.folder ?? '');
  const want = foldStorePath(folder);
  return own === want || own.startsWith(`${want}/`);
}

/** A tier's entries (one folder and those under it, when named) as a World Info file. */
export async function exportAtlasLorebook(
  location: AtlasLocation,
  opts: { folder?: string | null; includeArchived?: boolean } = {},
): Promise<{ fileName: string; lorebook: WorldInfoFile; count: number }> {
  const folder = opts.folder ? normalizeAtlasFolderPathOrRoot(opts.folder) : '';
  const records = (await location.readEntries(opts.includeArchived === true))
    .filter((record) => inFolder(record, folder))
    .sort((a, b) => compareTitles(a.folder ?? '', b.folder ?? '') || compareTitles(a.name, b.name));
  const lorebook = buildWorldInfoFromAtlas(records);
  const base = folder ? folder.slice(folder.lastIndexOf('/') + 1) : location.origin.name;
  const fileName = `${lorebookFolderName(base) || 'Atlas'}.json`;
  logger.info('[AtlasLorebook] Exported lorebook', {
    scope: location.scope,
    mountPointId: location.mountPointId,
    folder,
    count: records.length,
    context: 'atlas',
  });
  return { fileName, lorebook, count: records.length };
}

/**
 * The entries a character's SillyTavern card export writes into its
 * `character_book`: the character's own vault tier only (project, group and
 * General entries belong to other characters too), archived included (they
 * go out disabled), by name. `[]` when the tier is empty or cannot be read,
 * so the card keeps the book it was imported with.
 */
export async function characterCardAtlasEntries(repos: RepositoryContainer, characterId: string): Promise<AtlasRecord[]> {
  try {
    const location = await resolveAtlasLocation('character', characterId, repos);
    if (!location) return [];
    const entries = (await location.readEntries(true)).sort((a, b) => compareTitles(a.name, b.name));
    logger.debug('[AtlasLorebook] Character Atlas entries for the card', { characterId, count: entries.length, context: 'atlas' });
    return entries;
  } catch (error) {
    logger.warn('[AtlasLorebook] Could not read the character\'s Atlas for the card; the stored lorebook is kept', {
      characterId,
      error: getErrorMessage(error),
      context: 'atlas',
    });
    return [];
  }
}
