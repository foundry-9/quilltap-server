/**
 * Characters Repository
 *
 * A character is one slim row plus one vault. The store-backed base
 * (`store-backed.repository.ts`) owns everything that split implies — overlay
 * on read, route-and-strip on write, provision on create, the raw readers —
 * through the vault's binding (`lib/characters/vault/binding.ts`). What is
 * here is only what is particular to characters: the archive guard and the
 * store-name reconcile as hooks, the user-owned and tag queries,
 * favourites, control, Carina, the fact-sheet key patch, and the
 * per-item prompt and scenario operations.
 */

import {
  Character,
  CharacterInput,
  CharacterRow,
  CharacterSystemPrompt,
  CharacterScenario,
} from '@/lib/schemas/types';
import { CreateOptions } from './base.repository';
import { rawQuery } from '../manager';
import { unitOfWork } from '../unit-of-work';
import { withConnectionTurn } from '../connection-turn';
import { countRowsByTagIds } from './tag-counts';
import { AbstractStoreBackedRepository, type StoreOverlayBinding } from './store-backed.repository';
import { withStrictRepositoryFailures } from './strict-failures';
import { loggedUnreadable } from '../log-unreadable';
import { InvalidRowError } from '../repository-errors';
import { logger } from '@/lib/logger';
import { TypedQueryFilter, UpdateSpec } from '../interfaces';
import { characterVaultBinding } from '@/lib/characters/vault/binding';
import { CHARACTER_VAULT_LAYOUT, type VaultContext } from '@/lib/characters/vault/layout';
import { resolveDefaultSystemPromptId } from '@/lib/schemas/default-system-prompt';
import {
  addFolderItem,
  guardItemRewrites,
  listFolderItems,
  removeFolderItem,
  rewriteFolderItem,
  type LocatedItem,
} from '@/lib/characters/vault/items';
import { ensureCharacterVault } from '@/lib/mount-index/character-vault';
import { createKeyedLock } from '@/lib/utils/keyed-lock';
import { parseJsonOr } from '@/lib/utils/safe-json';
import { idsInText } from '@/lib/utils/ids-in-text';
import { sqlInList } from '../backends/sqlite/in-list';
import { readCharacterVaultMetadataForWrite } from '@/lib/characters/vault/readers';

// The archive guard lives with the character domain so non-repository code
// (the shared item-folder ops) can raise it without importing a repository.
export { CharacterArchivedError, validateCharacterArchivePatch } from '@/lib/characters/archive-guard';
import { CharacterArchivedError, validateCharacterArchivePatch } from '@/lib/characters/archive-guard';
import { getErrorMessage } from '@/lib/error-utils';
import { publishRealtime } from '@/lib/realtime/bus';
import { characters } from '../tables/characters';

/**
 * What `update()` takes: any field of the character except the two
 * sub-collections, which are written one item at a time (`addSystemPrompt`,
 * `updateScenario`, …) and never as a whole array (D6).
 */
export type CharacterUpdate = Partial<Omit<Character, 'systemPrompts' | 'scenarios'>>;

/**
 * One write chain per key, process-wide. Run `fn` after every earlier write
 * queued on `key`; never re-enter the same key from `fn`.
 */
const runSerialized = createKeyedLock('characters.repository.writeChains');

/**
 * Tell every open window that the set of characters changed, so a character
 * list re-reads (#786). Every way a character is made or removed ends in this
 * repository (the API, an import, a restore, the wizard, a cascade delete), so
 * the hint is published here and not by each caller. Collection-wide: a hint
 * that carries an id reaches that character's own queries and the lists; a
 * created or deleted character also changes pickers and counts under the
 * namespace. In the job child publishing is a no-op.
 */
function publishCharacterListChanged(change: 'created' | 'deleted', characterId: string): void {
  logger.debug('Publishing a characters hint: the set of characters changed', { change, characterId });
  publishRealtime('characters');
}

/**
 * A key-level fact-sheet patch found `metadata.json` present but not a JSON
 * object. Merging into `{}` would erase the user's sheet, so the patch is
 * refused until the file is repaired.
 */
export class CharacterMetadataUnreadableError extends Error {
  constructor(characterId: string) {
    super(`Character ${characterId}'s metadata.json is not a JSON object; repair it before patching keys`);
    this.name = 'CharacterMetadataUnreadableError';
  }
}

/** One use of a stored picture by a character. */
export interface CharacterPictureUse {
  /** The picture's link id, as the character's row holds it. */
  linkId: string;
  characterId: string;
  name: string;
  /** Its portrait (`defaultImageId`), or its avatar in one or more chats (`avatarOverrides`). */
  usage: 'default' | 'override';
}

/** What the delete of a character needs of its row. */
export interface CharacterForDelete {
  id: string;
  name: string;
  /** The pictures its row names, as link ids: its portrait and its avatars in chats. */
  pictureIds: string[];
  /** Its list of chat avatars is damaged, so `pictureIds` may lack some. No picture may be deleted on such a list. */
  picturesUnreadable: boolean;
  /** Its vault, whether or not that can be read. */
  vaultMountPointId: string | null;
}

/**
 * The pictures a stored `avatarOverrides` names, each once; null when it is not
 * a JSON list. `odd` holds every id in an entry that has no `imageId` to read:
 * one of them may be a picture, so no picture among them is unused.
 */
function namedOverrideImageIds(row: { id: string; avatarOverrides: string | null }): { named: Set<string>; odd: Set<string> } | null {
  const stored = row.avatarOverrides ? parseJsonOr<unknown>(row.avatarOverrides, undefined) : null;
  if (stored === null) return { named: new Set(), odd: new Set() };
  if (!Array.isArray(stored)) return null;
  const imageIdOf = (entry: unknown) => (entry as { imageId?: unknown } | null)?.imageId;
  const oddEntries = stored.filter((entry) => typeof imageIdOf(entry) !== 'string');
  if (oddEntries.length > 0) {
    logger.warn('A character\'s list of chat avatars has entries of an odd form; every id in them counts as a picture in use', {
      characterId: row.id, entries: stored.length, odd: oddEntries.length,
    });
  }
  return {
    named: new Set(stored.map(imageIdOf).filter((id): id is string => typeof id === 'string')),
    odd: idsInText(JSON.stringify(oddEntries)),
  };
}

/**
 * The pictures a stored `avatarOverrides` names, each once.
 *
 * @throws InvalidRowError when it is not a JSON list: which pictures the
 *   character uses is not known then, and until it is repaired no picture can
 *   be called unused
 */
function overrideImageIds(row: { id: string; avatarOverrides: string | null }): Set<string> {
  const ids = namedOverrideImageIds(row);
  if (!ids) {
    throw loggedUnreadable(
      new InvalidRowError('characters', row.id, ['avatarOverrides: the list of chat avatars is not a JSON list']),
      'A character\'s list of chat avatars is damaged, so the pictures in use cannot be told',
      { characterId: row.id },
    );
  }
  return new Set([...ids.named, ...ids.odd]);
}

/** A row's `avatarOverrides` as a list, whether the column arrived parsed or as JSON text. */
function parseAvatarOverrides(stored: unknown): CharacterRow['avatarOverrides'] {
  const value = typeof stored === 'string' ? parseJsonOr<unknown>(stored, []) : stored;
  return Array.isArray(value) ? (value as CharacterRow['avatarOverrides']) : [];
}

/**
 * Characters Repository
 * Implements CRUD operations for characters with support for tags, personas, favorites, and physical descriptions.
 */

/**
 * Bring store names into line after a change to a character's name or vault
 * (`lib/mount-index/reconcile-store-names.ts`). Never fails the caller's
 * write: a naming miss is repaired at the next boot. Imported lazily, since
 * the reconcile reads through the repository factory.
 */
async function reconcileVaultNames(trigger: string, characterId: string): Promise<void> {
  try {
    const { reconcileStoreNames } = await import('@/lib/mount-index/reconcile-store-names');
    await reconcileStoreNames(trigger);
  } catch (error) {
    logger.warn('Store-name reconcile after a character change failed', {
      trigger,
      characterId,
      error: getErrorMessage(error),
    });
  }
}

/**
 * The repository's generic is the slim row (`CharacterRow`): that is what the
 * `characters` table holds and what every base read validates against, so a
 * raw read is honestly typed. The hydrated `Character` — row plus vault — is
 * what every non-raw read returns.
 */
export class CharactersRepository extends AbstractStoreBackedRepository<CharacterRow, Character> {
  constructor() {
    super(characters);
  }

  protected readonly store: StoreOverlayBinding<CharacterRow, Character> = characterVaultBinding;
  protected readonly pointerField = 'characterDocumentMountPointId' as const;
  protected override readonly archivedField = 'archivedAt' as const;

  // ============================================================================
  // HOOKS
  // ============================================================================

  /** The tombstone guard: only unarchive may touch an archived character. */
  protected guardUpdate(existing: CharacterRow | null, patch: Partial<Character>): void {
    if ('systemPrompts' in patch || 'scenarios' in patch) {
      // Never a whole-array write (D6): it re-projected the folder and swept
      // anything it did not recognise. The per-item operations are the only
      // writers of either sub-collection.
      throw new Error('update() does not take systemPrompts or scenarios; use the per-item prompt and scenario operations');
    }
    validateCharacterArchivePatch(existing, patch);
    if (existing?.archivedAt && patch.archivedAt === null) {
      logger.info('Rehydrating archived character', { characterId: existing.id });
    }
  }

  /**
   * An old vault left by a namesake may hold "<Name> Character Vault", in
   * which case the new one was provisioned as "… (2)": retire the old one and
   * hand the new vault its plain name.
   */
  protected async afterCreate(character: Character): Promise<void> {
    await reconcileVaultNames('character-created', character.id);
    publishCharacterListChanged('created', character.id);
  }

  /** The vault is named after the character, so a rename renames it. */
  protected async afterRename(id: string): Promise<void> {
    await reconcileVaultNames('character-renamed', id);
  }

  /** The vault outlives its character; retire its name. */
  protected async afterDelete(id: string): Promise<void> {
    await reconcileVaultNames('character-deleted', id);
    publishCharacterListChanged('deleted', id);
  }

  /** The create-time defaults for the row's own columns. */
  protected prepareCreateData(
    data: Omit<Character, 'id' | 'createdAt' | 'updatedAt'>,
  ): Omit<Character, 'id' | 'createdAt' | 'updatedAt'> {
    return {
      ...data,
      tags: data.tags ?? [],
      isFavorite: data.isFavorite ?? false,
      partnerLinks: data.partnerLinks ?? [],
      avatarOverrides: data.avatarOverrides ?? [],
    };
  }

  /** `update()` takes everything but the two sub-collections (see {@link CharacterUpdate}). */
  async update(id: string, data: CharacterUpdate): Promise<Character | null> {
    return super.update(id, data);
  }

  /** Create a character; the input type allows fields with defaults to be omitted. */
  async create(
    data: Omit<CharacterInput, 'id' | 'createdAt' | 'updatedAt'>,
    options?: CreateOptions,
  ): Promise<Character> {
    return super.create(data as Omit<Character, 'id' | 'createdAt' | 'updatedAt'>, options);
  }

  /** Throw what {@link create} would throw for a payload its schema refuses (see the base). Takes what `create` takes. */
  assertCreatable(data: Omit<CharacterInput, 'id' | 'createdAt' | 'updatedAt'>, options?: CreateOptions): void {
    super.assertCreatable(data as Omit<Character, 'id' | 'createdAt' | 'updatedAt'>, options);
  }

  /**
   * Replace a character wholesale, keeping its id (an overwriting import; an
   * `update()` cannot take the prompt and scenario collections).
   *
   * The new character is built beside the old one, under an id of its own and
   * with its own vault, and only then takes the old one's id, in one
   * transaction with the old row's removal. The vault lives in another
   * database, so no transaction could cover the build; this way every failure
   * up to the swap, a stopped server included, leaves the old character, its
   * plugin data and its vault as they were (#1020). What cascades from the old
   * row goes with it, and its vault is left behind unowned, as on a delete.
   *
   * @throws whatever refused the build or the swap
   */
  async replaceWith(
    existingId: string,
    data: Omit<CharacterInput, 'id' | 'createdAt' | 'updatedAt'>,
  ): Promise<Character> {
    return this.safeWrite(
      async () => {
        const buildId = this.generateId();
        logger.debug('Building a replacement beside an existing character', { characterId: existingId, buildId });
        let built: Character;
        try {
          built = await this.create(data, { id: buildId });
          unitOfWork('main', 'Character replacement', ({ db }) => {
            const removed = db.prepare('DELETE FROM "characters" WHERE "id" = ?').run(existingId).changes;
            // Nothing refers to the new row yet, so its key is free to change.
            const moved = db.prepare('UPDATE "characters" SET "id" = ? WHERE "id" = ?').run(existingId, buildId).changes;
            if (removed !== 1 || moved !== 1) {
              throw new Error(`Character ${existingId} could not be replaced (removed ${removed}, moved ${moved})`);
            }
          });
        } catch (error) {
          await this.discardReplacement(buildId, existingId);
          throw error;
        }
        logger.info('Character replaced', { characterId: existingId });
        await reconcileVaultNames('character-replaced', existingId);
        publishCharacterListChanged('created', existingId);

        // Not re-read: the swap has committed, so nothing after it may fail the call.
        return { ...built, id: existingId };
      },
      'Error replacing character',
      { characterId: existingId },
    );
  }

  /** Take out a replacement that never took its character's place. Never throws. */
  private async discardReplacement(buildId: string, characterId: string): Promise<void> {
    try {
      // `create` takes its own row out when the vault could not be provisioned.
      if (await this.findByIdRaw(buildId)) await this.delete(buildId);
      logger.debug('Discarded an unfinished character replacement', { characterId, buildId });
    } catch (error) {
      logger.error('Could not remove an unfinished character replacement', {
        characterId,
        buildId,
        error: getErrorMessage(error),
      });
    }
  }

  /** Restore a character row bound to its archived vault (see the base). */
  async createBoundToStore(
    data: Omit<CharacterInput, 'id' | 'createdAt' | 'updatedAt'>,
    mountPointId: string,
    options?: CreateOptions,
  ): Promise<CharacterRow> {
    return super.createBoundToStore(data as Omit<Character, 'id' | 'createdAt' | 'updatedAt'>, mountPointId, options);
  }

  // ============================================================================
  // CHARACTER QUERIES
  // ============================================================================

  /** User-controlled characters. */
  async findUserControlled(): Promise<Character[]> {
    return this.safeQuery(
      async () => this.hydrate(await this.findByFilter({ controlledBy: 'user' })),
      'Error finding user-controlled characters',
      {},
      [],
    );
  }

  /** Characters carrying a tag. */
  async findByTag(tagId: string): Promise<Character[]> {
    return this.hydrate(await this.findByFilter({ tags: { $in: [tagId] } } as TypedQueryFilter<CharacterRow>));
  }

  /**
   * How many characters carry each tag, **without the vault**: `tags` is a
   * column. A tag no character carries is absent from the map.
   *
   * @throws when the characters cannot be read
   */
  async countByTagIds(tagIds: readonly string[]): Promise<Map<string, number>> {
    return countRowsByTagIds('characters', tagIds);
  }

  /**
   * Resolve character IDs to display names — **without the vault**.
   *
   * `name` is a column, so the vault has nothing to add, and skipping it is the
   * point: this runs on the per-turn context path, where a character whose
   * vault is unreadable must cost the caller a *name*, not the whole turn.
   * IDs with no row, or with a blank name, are absent from the returned map.
   */
  async findNamesByIds(
    ids: string[],
    options: { excludeArchived?: boolean } = {}
  ): Promise<Map<string, string>> {
    const unique = Array.from(
      new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))
    );
    if (unique.length === 0) return new Map();

    return this.safeQuery(
      async () => {
        const rows = await this.selectColumns(['id', 'name', 'archivedAt'], { id: { $in: unique } });
        const names = new Map<string, string>();
        for (const row of rows) {
          if (options.excludeArchived && row.archivedAt) continue;
          const name = row.name.trim();
          if (name.length > 0) names.set(row.id, name);
        }
        return names;
      },
      'Error resolving character names',
      { count: unique.length },
      new Map<string, string>()
    );
  }

  /**
   * Which characters use any of these stored pictures, as their portrait or as
   * their avatar in a chat: one entry for each picture, character and usage.
   * One scan of the table, however many pictures.
   *
   * The one lookup of its kind, and what a delete asks before it takes a
   * picture. So it reads the columns alone: a character whose vault cannot be
   * read, or whose row does not validate, uses its pictures like any other.
   *
   * @throws when the characters cannot be read, and an `InvalidRowError`
   *   for one whose list of avatars does not parse: any picture may be in it
   */
  async findPictureUsers(linkIds: readonly string[]): Promise<CharacterPictureUse[]> {
    const wanted = new Set(linkIds.filter(Boolean));
    if (wanted.size === 0) return [];
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<Array<{ id: string; name: string; defaultImageId: string | null; avatarOverrides: string | null }>>(
          `SELECT "id", "name", "defaultImageId", "avatarOverrides" FROM "characters"
            WHERE "defaultImageId" IS NOT NULL OR COALESCE("avatarOverrides", '') NOT IN ('', '[]')`,
        );
        const uses: CharacterPictureUse[] = [];
        for (const row of rows) {
          const add = (linkId: string, usage: CharacterPictureUse['usage']) =>
            uses.push({ linkId, characterId: row.id, name: row.name, usage });
          if (row.defaultImageId && wanted.has(row.defaultImageId)) add(row.defaultImageId, 'default');
          for (const imageId of overrideImageIds(row)) if (wanted.has(imageId)) add(imageId, 'override');
        }
        logger.debug('Looked up which characters use some pictures', {
          pictures: wanted.size, characters: rows.length, uses: uses.length,
        });
        return uses;
      },
      'Error finding the characters that use some pictures',
      { pictures: wanted.size, firstLinkId: linkIds[0] },
    );
  }

  /**
   * What a delete needs of a character. Raw, from the columns alone, so that
   * one whose vault cannot be read, or whose row does not validate, can still
   * be previewed and deleted.
   *
   * @throws when the row cannot be read; null means only that there is none
   */
  async findForDelete(id: string): Promise<CharacterForDelete | null> {
    return this.safeQuery(async () => {
      const [row] = await rawQuery<Array<{
        id: string;
        name: string;
        defaultImageId: string | null;
        avatarOverrides: string | null;
        characterDocumentMountPointId: string | null;
      }>>('SELECT "id", "name", "defaultImageId", "avatarOverrides", "characterDocumentMountPointId" FROM "characters" WHERE "id" = ?', [id]);
      const overrides = row ? namedOverrideImageIds(row) : null;
      // An entry of an odd form lists no picture of its own: what it means is not known, so nothing goes by it.
      const pictureIds = new Set(overrides?.named ?? []);
      if (row?.defaultImageId) pictureIds.add(row.defaultImageId);
      const picturesUnreadable = !!row && !overrides;
      logger.debug('Read a character for its delete', {
        characterId: id, found: !!row, pictures: pictureIds.size, picturesUnreadable,
      });
      return row
        ? { id: row.id, name: row.name, pictureIds: [...pictureIds], picturesUnreadable, vaultMountPointId: row.characterDocumentMountPointId }
        : null;
    }, 'Error reading a character for its delete', { characterId: id });
  }

  /**
   * The character whose archive bundle this is, or null when it is nobody's:
   * what a delete asks before it takes the bundle. From the columns alone, so
   * one whose vault cannot be read, or whose row does not validate, holds its
   * bundle all the same. The case of the id does not matter, because it names a
   * directory, and on many disks that does not either.
   *
   * @throws when the characters cannot be read
   */
  async findArchiveHolder(archiveFileId: string): Promise<{ id: string; name: string } | null> {
    return this.safeQuery(async () => {
      const [holder] = await rawQuery<Array<{ id: string; name: string }>>(
        'SELECT "id", "name" FROM "characters" WHERE "archiveFileId" = ? COLLATE NOCASE LIMIT 1',
        [archiveFileId],
      );
      logger.debug('Looked up who holds an archive bundle', { archiveFileId, characterId: holder?.id ?? null });
      return holder ?? null;
    }, 'Error finding who holds an archive bundle', { archiveFileId });
  }

  /**
   * The vaults of every archived character, from the columns alone, like
   * {@link findHoldersOfStores} and with the same reading of `archivedAt`.
   *
   * @throws when the characters cannot be read
   */
  async findArchivedVaultIds(): Promise<string[]> {
    return this.safeQuery(async () => {
      const rows = await rawQuery<Array<{ id: string }>>(
        `SELECT DISTINCT "characterDocumentMountPointId" AS id FROM "characters"
          WHERE "archivedAt" IS NOT NULL AND "archivedAt" <> '' AND "characterDocumentMountPointId" IS NOT NULL`,
      );
      logger.debug('Read the vaults of archived characters', { vaults: rows.length });
      return rows.map((row) => row.id);
    }, 'Error reading the vaults of archived characters');
  }

  /**
   * Which of these ids are characters, from the column alone: one whose vault
   * cannot be read, or whose row does not validate, is a character all the same.
   *
   * @throws when the characters cannot be read
   */
  async findIdsAmong(ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    return this.safeQuery(async () => {
      const list = sqlInList([...new Set(ids)]);
      const rows = await rawQuery<Array<{ id: string }>>(`SELECT "id" FROM "characters" WHERE "id" IN ${list.sql}`, list.params);
      logger.debug('Looked up which ids are characters', { asked: ids.length, characters: rows.length });
      return new Set(rows.map((row) => row.id));
    }, 'Error looking up which ids are characters', { asked: ids.length });
  }

  // ============================================================================
  // TAG OPERATIONS
  // ============================================================================

  /** Add a tag; returns the hydrated character. */
  async addTag(characterId: string, tagId: string): Promise<Character | null> {
    const row = await this.readValidForUpdate(characterId);
    if (!row) {
      logger.warn('Character not found for tag addition', { characterId });
      return null;
    }
    if (row.tags.includes(tagId)) return this.store.applyOverlayOne(row);
    return this.update(characterId, { tags: [...row.tags, tagId] });
  }

  /** Remove a tag; returns the hydrated character. */
  async removeTag(characterId: string, tagId: string): Promise<Character | null> {
    const row = await this.readValidForUpdate(characterId);
    if (!row) {
      logger.warn('Character not found for tag removal', { characterId });
      return null;
    }
    if (!row.tags.includes(tagId)) return this.store.applyOverlayOne(row);
    return this.update(characterId, { tags: row.tags.filter((id) => id !== tagId) });
  }

  /**
   * Take a tag that is being deleted off every character that carries it.
   * Returns how many rows changed.
   *
   * The one tag write an archived character accepts (#911): it drops a
   * reference to a tag that is about to stop existing, writes no vault file,
   * and is not an edit of the character. So it reads slim rows (archived ones,
   * and ones whose vault cannot be read, included) and writes the one column,
   * going round `update()`, its archive guard and its hydration. Everything
   * else about a character's tags goes through {@link addTag} and
   * {@link removeTag}, which still refuse an archived one.
   *
   * @throws when the characters cannot be read, rather than answering 0
   */
  async removeTagFromAll(tagId: string): Promise<number> {
    return this.safeWrite(
      async () => {
        const tagged = (await this.findAllRawOrThrow()).filter((row) => row.tags.includes(tagId));
        const collection = await this.getCollection();
        for (const row of tagged) {
          await collection.updateOne(
            { id: row.id } as TypedQueryFilter<CharacterRow>,
            {
              $set: { tags: row.tags.filter((id) => id !== tagId), updatedAt: this.getCurrentTimestamp() },
            } as UpdateSpec<CharacterRow>,
          );
        }
        logger.debug('Removed a tag from every character', {
          tagId,
          characters: tagged.length,
          archived: tagged.filter((row) => row.archivedAt).length,
        });
        return tagged.length;
      },
      'Error removing a tag from every character',
      { tagId },
    );
  }

  // ============================================================================
  // PARTNERS
  // ============================================================================

  /**
   * Take a character that has been deleted out of every other one's partner
   * fields (`defaultPartnerId`, `partnerLinks`). Returns how many rows changed.
   *
   * Like {@link removeTagFromAll} it goes round `update()` and its archive
   * guard: it drops a reference to a row that is gone, touches no vault file and
   * is no edit, so `updatedAt` stays. It goes by the columns, so a row that does
   * not validate is cleared too. A `partnerLinks` that is not a JSON list is
   * left alone and logged. One transaction, in a turn of its own, so that it is
   * not undone with other work that was open meanwhile.
   *
   * @throws when the characters cannot be read or written; none has changed then
   */
  async removePartnerFromAll(partnerId: string): Promise<number> {
    const who = 'Partner fields of a deleted character';
    return this.safeWrite(
      () => withConnectionTurn('main', who, async () => unitOfWork('main', who, (tx) => {
        const changed = new Set<string>();
        const defaults = tx.db.prepare('SELECT "id" FROM "characters" WHERE "defaultPartnerId" = ?').all(partnerId) as Array<{ id: string }>;
        for (const { id } of defaults) changed.add(id);
        tx.db.prepare('UPDATE "characters" SET "defaultPartnerId" = NULL WHERE "defaultPartnerId" = ?').run(partnerId);

        const linked = tx.db.prepare('SELECT "id", "partnerLinks" FROM "characters" WHERE instr("partnerLinks", ?) > 0')
          .all(partnerId) as Array<{ id: string; partnerLinks: string }>;
        const write = tx.db.prepare('UPDATE "characters" SET "partnerLinks" = ? WHERE "id" = ?');
        for (const { id, partnerLinks } of linked) {
          const links = parseJsonOr<unknown>(partnerLinks, undefined);
          if (!Array.isArray(links)) {
            logger.warn('A character\'s list of partners is damaged, so a deleted one stays in it', { characterId: id, partnerId });
            continue;
          }
          const kept = links.filter((link) => (link as { partnerId?: unknown } | null)?.partnerId !== partnerId);
          if (kept.length === links.length) continue;
          write.run(JSON.stringify(kept), id);
          changed.add(id);
        }
        tx.afterCommit(() => { if (changed.size > 0) publishRealtime('characters'); });
        logger.debug('Took a deleted character out of the partner fields of others', { partnerId, characters: changed.size });
        return changed.size;
      })),
      'Error taking a deleted character out of the partner fields of others',
      { partnerId },
    );
  }

  // ============================================================================
  // PER-CHAT AVATARS
  // ============================================================================

  /**
   * Set (or with `null` remove) a character's avatar in one chat: read the
   * row's `avatarOverrides` and replace that chat's entry, leaving every other
   * chat's as stored. An avatar job holds its character for as long as the
   * image call takes, so a whole-list `update` from its copy put back the face
   * another chat had before (#900). Returns whether a row was written; a list
   * that already says this is left alone.
   *
   * In the forked job child this is a buffered write (`set*` prefix),
   * replayed in the parent against the live row.
   *
   * @throws CharacterArchivedError when the write would change an archived
   *   character, as `update()` does
   */
  async setChatAvatarOverride(characterId: string, chatId: string, imageId: string | null): Promise<boolean> {
    const written = await this.safeWrite(
      async () => {
        const collection = await this.getCollection();
        const row = await collection.findOne({ id: characterId } as TypedQueryFilter<CharacterRow>);
        if (!row) {
          logger.warn('Character not found for a chat avatar', { characterId, chatId });
          return false;
        }
        const current = parseAvatarOverrides(row.avatarOverrides);
        const next = current.filter((entry) => entry.chatId !== chatId);
        if (imageId !== null) next.push({ chatId, imageId });

        const own = current.filter((entry) => entry.chatId === chatId);
        const unchanged = imageId === null ? own.length === 0 : own.length === 1 && own[0].imageId === imageId;
        if (unchanged) return false;
        this.guardUpdate(row, { avatarOverrides: next });

        const result = await collection.updateOne(
          { id: characterId } as TypedQueryFilter<CharacterRow>,
          { $set: { avatarOverrides: next, updatedAt: this.getCurrentTimestamp() } } as UpdateSpec<CharacterRow>,
        );
        return result.matchedCount > 0;
      },
      'Error setting a chat avatar',
      { characterId, chatId },
    );
    logger.debug('Chat avatar override set', { characterId, chatId, imageId, written });
    return written;
  }

  // ============================================================================
  // FAVORITE OPERATIONS
  // ============================================================================

  /**
   * Set favorite status for a character
   * @param characterId The character ID
   * @param isFavorite Whether the character is marked as favorite
   * @returns Promise<Character | null> The updated character if found, null otherwise
   */
  async setFavorite(characterId: string, isFavorite: boolean): Promise<Character | null> {
    return this.update(characterId, { isFavorite });
  }

  /**
   * Set controlled-by status for a character
   * @param characterId The character ID
   * @param controlledBy Who controls the character: 'llm' or 'user'
   * @returns Promise<Character | null> The updated character if found, null otherwise
   */
  async setControlledBy(characterId: string, controlledBy: 'llm' | 'user'): Promise<Character | null> {
    return this.update(characterId, { controlledBy });
  }

  /**
   * Set Carina (inline @-query answerer) eligibility for a character
   * @param characterId The character ID
   * @param canBeCarina Whether this character may answer inline @-queries
   * @returns Promise<Character | null> The updated character if found, null otherwise
   */
  async setCanBeCarina(characterId: string, canBeCarina: boolean): Promise<Character | null> {
    return this.update(characterId, { canBeCarina });
  }

  // ============================================================================
  // FACT SHEET (metadata.json) KEY PATCH
  // ============================================================================

  /**
   * Set and unset fact-sheet keys, merged here under one write chain per
   * character so two editors never race a read-merge-replace (D11). The HTTP
   * route's `?action=patch-metadata` is the caller; `update({ metadata })`
   * stays whole-object replace for every other writer (Pascal's effects in the
   * job child depend on it).
   */
  async patchMetadata(
    characterId: string,
    patch: { set: Record<string, unknown>; unset: string[] },
  ): Promise<Character | null> {
    return runSerialized(`character-metadata:${characterId}`, async () => {
      const row = await this.readValidForUpdate(characterId);
      if (!row) return null;
      const mountPointId = row.characterDocumentMountPointId;
      let current: Record<string, unknown> = {};
      if (mountPointId) {
        const sheet = await readCharacterVaultMetadataForWrite(mountPointId, characterId);
        if (!sheet) throw new CharacterMetadataUnreadableError(characterId);
        current = sheet;
      }
      const next: Record<string, unknown> = { ...current, ...patch.set };
      for (const key of patch.unset) delete next[key];
      logger.debug('Patching character metadata keys', {
        characterId,
        set: Object.keys(patch.set),
        unset: patch.unset,
      });
      return this.update(characterId, { metadata: next });
    });
  }

  // ============================================================================
  // SUB-COLLECTIONS: SYSTEM PROMPTS AND SCENARIOS
  //
  // Per item (D6): each operation finds its item by id and writes, renames or
  // deletes that one file (`lib/characters/vault/items.ts`). Ids are stable
  // (frontmatter `id:`, D5), so the id an add returns is the id every later
  // read returns, and a rename keeps it. Neither array is ever written whole
  // through `update()`.
  // ============================================================================

  /**
   * The row and vault context a sub-collection write needs, or null when the
   * character does not exist. Refuses an archived character (the archive guard
   * `update()` applies, for writes that bypass `update()`).
   */
  private async subCollectionContext(
    characterId: string,
  ): Promise<{ row: CharacterRow; ctx: VaultContext } | null> {
    const row = await this.readValidForUpdate(characterId);
    if (!row) {
      logger.warn('Character not found for a prompt or scenario write', { characterId });
      return null;
    }
    if (row.archivedAt) {
      throw new CharacterArchivedError(characterId);
    }
    let mountPointId = row.characterDocumentMountPointId;
    if (!mountPointId) {
      logger.error('Character has no vault for a prompt or scenario write; provisioning the scaffold', { characterId });
      mountPointId = (await ensureCharacterVault(row)).mountPointId;
    }
    return { row, ctx: { characterId, mountPointId } };
  }

  /**
   * Keep `defaultSystemPromptId` in step with the prompts' `isDefault` flags.
   *
   * The default prompt is recorded twice — the flag inside the prompt and this
   * column — and every consumer reads the column first (bug 154). Ids are
   * stable now, so the column names the effective default after every write
   * and never goes stale.
   *
   * Writes the one column. `row` was read before the vault writes that led
   * here, and a change made in between (a rename, `archivedAt`) must stand.
   */
  private async syncDefaultPromptColumn(row: CharacterRow, prompts: CharacterSystemPrompt[]): Promise<void> {
    const defaultId = prompts.find((p) => p.isDefault)?.id ?? null;
    if ((row.defaultSystemPromptId ?? null) !== defaultId) {
      const collection = await this.getCollection();
      await collection.updateOne(
        { id: row.id } as TypedQueryFilter<CharacterRow>,
        { $set: { defaultSystemPromptId: defaultId, updatedAt: this.getCurrentTimestamp() } } as UpdateSpec<CharacterRow>,
      );
      logger.debug('Default system prompt column moved', { characterId: row.id, defaultSystemPromptId: defaultId });
    }
  }

  /**
   * The prompts on disk with `item.isDefault` settled the way every reader
   * settles it: the row's column first, then the flag, then the first prompt
   * (`resolveDefaultSystemPromptId`). A hand-edited file can flag a prompt the
   * column does not name; judged by the flags alone, a write to any other
   * prompt moved the column to the flagged one (#913). `onDisk` stays as the
   * file says, so {@link writeDefaultFlags} still sees a stale flag.
   */
  private async listSettledPrompts(
    row: CharacterRow,
    ctx: VaultContext,
  ): Promise<{ located: LocatedItem<CharacterSystemPrompt>[]; defaultId: string | null }> {
    const located = await listFolderItems(CHARACTER_VAULT_LAYOUT.prompts, ctx);
    const defaultId = resolveDefaultSystemPromptId({
      systemPrompts: located.map((l) => l.item),
      defaultSystemPromptId: row.defaultSystemPromptId,
    });
    return {
      defaultId,
      located: located.map((l) => ({ ...l, item: { ...l.item, isDefault: l.item.id === defaultId } })),
    };
  }

  /** The prompts whose on-disk `isDefault` flag disagrees with `defaultId`, each as it is to be. */
  private flagRewrites(located: LocatedItem<CharacterSystemPrompt>[], defaultId: string | null, skipId?: string) {
    return located
      .filter((entry) => entry.item.id !== skipId && entry.onDisk.isDefault !== (entry.item.id === defaultId))
      .map((entry) => ({ located: entry, next: { ...entry.onDisk, isDefault: entry.item.id === defaultId } }));
  }

  /** Rewrite every prompt whose on-disk `isDefault` flag disagrees with `defaultId`, or none. */
  private async writeDefaultFlags(
    ctx: VaultContext,
    located: LocatedItem<CharacterSystemPrompt>[],
    defaultId: string | null,
    skipId?: string,
  ): Promise<void> {
    const prompts = CHARACTER_VAULT_LAYOUT.prompts;
    const rewrites = this.flagRewrites(located, defaultId, skipId);
    await guardItemRewrites(prompts, ctx, rewrites);
    for (const rewrite of rewrites) await rewriteFolderItem(prompts, ctx, rewrite.located, rewrite.next);
  }

  /** Add a system prompt. The first prompt, or one added as default, becomes the default. */
  async addSystemPrompt(
    characterId: string,
    data: Omit<CharacterSystemPrompt, 'id' | 'createdAt' | 'updatedAt'>
  ): Promise<CharacterSystemPrompt | null> {
    return this.safeWrite(
      async () => {
        const target = await this.subCollectionContext(characterId);
        if (!target) return null;
        const { row, ctx } = target;
        const prompts = CHARACTER_VAULT_LAYOUT.prompts;
        const { located } = await this.listSettledPrompts(row, ctx);
        const now = this.getCurrentTimestamp();
        const added: CharacterSystemPrompt = {
          ...data,
          id: this.generateId(),
          isDefault: !!data.isDefault || located.length === 0,
          createdAt: now,
          updatedAt: now,
        };
        if (added.isDefault) await this.writeDefaultFlags(ctx, located, added.id);
        await addFolderItem(prompts, ctx, added);
        const after = added.isDefault
          ? [...located.map((l) => ({ ...l.item, isDefault: false })), added]
          : [...located.map((l) => l.item), added];
        await this.syncDefaultPromptColumn(row, after);
        return added;
      },
      'Error adding system prompt',
      { characterId, promptName: data.name }
    );
  }

  /** Update a system prompt; a name change renames its file and keeps its id. */
  async updateSystemPrompt(
    characterId: string,
    promptId: string,
    data: Partial<Omit<CharacterSystemPrompt, 'id' | 'createdAt' | 'updatedAt'>>
  ): Promise<CharacterSystemPrompt | null> {
    return this.safeWrite(
      async () => {
        const target = await this.subCollectionContext(characterId);
        if (!target) return null;
        const { row, ctx } = target;
        const prompts = CHARACTER_VAULT_LAYOUT.prompts;
        const { located } = await this.listSettledPrompts(row, ctx);
        const current = located.find((l) => l.item.id === promptId);
        if (!current) {
          logger.warn('System prompt not found for update', { characterId, promptId });
          return null;
        }
        const updated: CharacterSystemPrompt = {
          ...current.item,
          ...data,
          id: current.item.id,
          createdAt: current.item.createdAt,
          updatedAt: this.getCurrentTimestamp(),
        };
        // This prompt's file first: refused after the flags, it would leave the character with no default.
        await guardItemRewrites(prompts, ctx, [{ located: current, next: updated }]);
        if (data.isDefault) await this.writeDefaultFlags(ctx, located, promptId, promptId);
        await rewriteFolderItem(prompts, ctx, current, updated);
        const after = located.map((l) =>
          l.item.id === promptId ? updated : data.isDefault ? { ...l.item, isDefault: false } : l.item,
        );
        await this.syncDefaultPromptColumn(row, CHARACTER_VAULT_LAYOUT.prompts.normalize(after));
        return updated;
      },
      'Error updating system prompt',
      { characterId, promptId }
    );
  }

  /** Delete a system prompt; if it was the default, a remaining flagged prompt takes over, else the first. */
  async deleteSystemPrompt(characterId: string, promptId: string): Promise<boolean> {
    return this.safeWrite(
      async () => {
        const target = await this.subCollectionContext(characterId);
        if (!target) return false;
        const { row, ctx } = target;
        const prompts = CHARACTER_VAULT_LAYOUT.prompts;
        const { located, defaultId } = await this.listSettledPrompts(row, ctx);
        const doomed = located.find((l) => l.item.id === promptId);
        if (!doomed) {
          logger.warn('System prompt not found for removal', { characterId, promptId });
          return false;
        }
        const remaining = located.filter((l) => l !== doomed);
        const flagged = remaining.find((l) => l.onDisk.isDefault);
        const nextDefaultId = doomed.item.id === defaultId ? (flagged ?? remaining[0])?.item.id ?? null : defaultId;
        const passesOn = doomed.item.id === defaultId && !flagged;
        // Before the delete, which cannot be taken back.
        if (passesOn) await guardItemRewrites(prompts, ctx, this.flagRewrites(remaining, nextDefaultId));
        await removeFolderItem(prompts, ctx, doomed);
        if (passesOn) await this.writeDefaultFlags(ctx, remaining, nextDefaultId);
        await this.syncDefaultPromptColumn(
          row,
          remaining.map((l) => ({ ...l.item, isDefault: l.item.id === nextDefaultId })),
        );
        return true;
      },
      'Error deleting system prompt',
      { characterId, promptId }
    );
  }

  /**
   * Whether the prompt is one of the character's: what
   * {@link setDefaultSystemPrompt} asks, for a caller that must know before it
   * saves anything else. A failed read throws; an archived character is refused
   * as it is for the write.
   */
  async hasSystemPrompt(characterId: string, promptId: string): Promise<boolean> {
    return withStrictRepositoryFailures(() => this.safeQuery(
      async () => {
        const target = await this.subCollectionContext(characterId);
        if (!target) return false;
        const located = await listFolderItems(CHARACTER_VAULT_LAYOUT.prompts, target.ctx);
        const found = located.some((l) => l.item.id === promptId);
        logger.debug('Looked for a system prompt', { characterId, promptId, found });
        return found;
      },
      'Error looking for a system prompt',
      { characterId, promptId }
    ));
  }

  /**
   * Set a system prompt as default, or clear the default entirely with `null`.
   *
   * The one chokepoint for "which prompt does this character start with": it
   * moves the `isDefault` flags and the `defaultSystemPromptId` column
   * together. Anything that changes the default — the star in the prompts
   * editor, the picker on the character's Profiles tab — goes through here.
   */
  async setDefaultSystemPrompt(characterId: string, promptId: string | null): Promise<Character | null> {
    return this.safeWrite(
      async () => {
        const target = await this.subCollectionContext(characterId);
        if (!target) return null;
        const { row, ctx } = target;
        const located = await listFolderItems(CHARACTER_VAULT_LAYOUT.prompts, ctx);
        if (promptId !== null && !located.some((l) => l.item.id === promptId)) {
          logger.warn('System prompt not found', { characterId, promptId });
          return null;
        }
        await this.writeDefaultFlags(ctx, located, promptId);
        await this.syncDefaultPromptColumn(
          row,
          located.map((l) => ({ ...l.item, isDefault: l.item.id === promptId })),
        );
        // Null here would say that the prompt has gone, and it has just been set.
        return this.store.applyOverlayOne(await this.readValidForUpdate(characterId));
      },
      'Error setting default system prompt',
      { characterId, promptId }
    );
  }

  /** Add a scenario. Its id is real from the start (D5). */
  async addScenario(
    characterId: string,
    data: { title: string; content: string; description?: string; archived?: boolean }
  ): Promise<CharacterScenario | null> {
    return this.safeWrite(
      async () => {
        const target = await this.subCollectionContext(characterId);
        if (!target) return null;
        const now = this.getCurrentTimestamp();
        const added: CharacterScenario = {
          id: this.generateId(),
          title: data.title,
          content: data.content,
          ...(data.description !== undefined && data.description.trim().length > 0 && { description: data.description }),
          // Omission means active; never persist an explicit `archived: false`.
          ...(data.archived === true && { archived: true }),
          createdAt: now,
          updatedAt: now,
        };
        await addFolderItem(CHARACTER_VAULT_LAYOUT.scenarios, target.ctx, added);
        return added;
      },
      'Error adding scenario',
      { characterId, title: data.title }
    );
  }

  /** Update a scenario; a title change renames its file and keeps its id. */
  async updateScenario(
    characterId: string,
    scenarioId: string,
    data: { title?: string; content?: string; description?: string; archived?: boolean }
  ): Promise<CharacterScenario | null> {
    return this.safeWrite(
      async () => {
        const target = await this.subCollectionContext(characterId);
        if (!target) return null;
        const scenarios = CHARACTER_VAULT_LAYOUT.scenarios;
        const located = await listFolderItems(scenarios, target.ctx);
        const current = located.find((l) => l.item.id === scenarioId);
        if (!current) {
          logger.warn('Scenario not found for update', { characterId, scenarioId });
          return null;
        }
        const { archived: _archived, description: _description, ...rest } = current.item;
        const archived = data.archived ?? current.item.archived;
        const description = data.description ?? current.item.description;
        const updated: CharacterScenario = {
          ...rest,
          ...(data.title !== undefined && { title: data.title }),
          ...(data.content !== undefined && { content: data.content }),
          ...(description !== undefined && description.trim().length > 0 && { description }),
          // Omission means active; drop the key rather than writing `false`.
          ...(archived === true && { archived: true }),
          id: current.item.id,
          createdAt: current.item.createdAt,
          updatedAt: this.getCurrentTimestamp(),
        };
        await rewriteFolderItem(scenarios, target.ctx, current, updated);
        return updated;
      },
      'Error updating scenario',
      { characterId, scenarioId }
    );
  }

  /** Remove a scenario. */
  async removeScenario(characterId: string, scenarioId: string): Promise<boolean> {
    return this.safeWrite(
      async () => {
        const target = await this.subCollectionContext(characterId);
        if (!target) return false;
        const scenarios = CHARACTER_VAULT_LAYOUT.scenarios;
        const located = await listFolderItems(scenarios, target.ctx);
        const doomed = located.find((l) => l.item.id === scenarioId);
        if (!doomed) {
          logger.warn('Scenario not found for removal', { characterId, scenarioId });
          return false;
        }
        await removeFolderItem(scenarios, target.ctx, doomed);
        return true;
      },
      'Error removing scenario',
      { characterId, scenarioId }
    );
  }
}
